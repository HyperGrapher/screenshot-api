// Command api serves the public screenshot REST API.
package main

import (
	"context"
	"errors"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/telemetry"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/async"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/config"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/db"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/jobs"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/limits"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/netguard"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/reqlog"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/server"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/storage"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/userstore"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/webhook"
)

func main() {
	logger := slog.New(telemetry.LogHandler{Handler: slog.NewJSONHandler(os.Stdout, nil)})
	slog.SetDefault(logger)
	if err := run(logger); err != nil {
		logger.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run(logger *slog.Logger) error {
	if f := config.LoadDotEnv(); f != "" {
		logger.Info("loaded env file", "path", f)
	}
	cfg, err := config.FromEnv()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	shutdownTelemetry, err := telemetry.Setup(ctx, "screenshot-api")
	if err != nil {
		return err
	}
	defer func() {
		fctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := shutdownTelemetry(fctx); err != nil {
			logger.Warn("telemetry flush", "err", err)
		}
	}()

	poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return errors.New("DATABASE_URL is not a valid connection string")
	}
	// Unnamed prepared statements keep this safe behind Neon's pooler (PgBouncer, transaction mode).
	poolCfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeExec
	poolCfg.MaxConns = 4
	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	queries := db.New(pool)
	// assemble builds the cached key view: decrypted secret plus the user's plan.
	assemble := func(ctx context.Context, id, userID, secretEnc string) (auth.Key, error) {
		plan, err := queries.GetUserPlan(ctx, userID)
		if err != nil {
			return auth.Key{}, err
		}
		secret, err := auth.Decrypt(secretEnc, cfg.EncryptionKey)
		if err != nil {
			return auth.Key{}, err
		}
		// The stored period is only an anchor: derive the one that contains now.
		periodStart, periodEnd := auth.CurrentPeriod(plan.PeriodStart.Time, plan.PeriodEnd.Time, time.Now())
		return auth.Key{ID: id, UserID: userID, SecretEnc: secretEnc, Secret: secret,
			Plan: auth.Plan{
				RatePerMinute: int(plan.RatePerMinute), MonthlyQuota: int(plan.MonthlyQuota), MaxConcurrency: int(plan.MaxConcurrency),
				PeriodStart: periodStart, PeriodEnd: periodEnd,
			}}, nil
	}
	keys := auth.NewKeyCache(func(ctx context.Context, accessKey string) (auth.Key, error) {
		row, err := queries.GetAPIKeyByAccessKey(ctx, accessKey)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && row.RevokedAt.Valid) {
			return auth.Key{}, auth.ErrNotFound
		}
		if err != nil {
			return auth.Key{}, err
		}
		return assemble(ctx, row.ID.String(), row.UserID, row.SecretKeyEnc)
	}, cfg.KeyCacheTTL)
	keyByID := func(ctx context.Context, id string) (auth.Key, error) {
		var u pgtype.UUID
		if err := u.Scan(id); err != nil || !u.Valid {
			return auth.Key{}, auth.ErrNotFound
		}
		row, err := queries.GetAPIKeyByID(ctx, u)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && row.RevokedAt.Valid) {
			return auth.Key{}, auth.ErrNotFound
		}
		if err != nil {
			return auth.Key{}, err
		}
		return assemble(ctx, row.ID.String(), row.UserID, row.SecretKeyEnc)
	}

	// The batchers outlive the signal context: async jobs and webhooks keep recording usage and
	// request rows while the server drains, and only after that does the final flush happen.
	batchCtx, stopBatchers := context.WithCancel(context.Background())
	defer stopBatchers()
	reqs := reqlog.New(reqlog.PGSink{Q: queries}, 200)
	reqsDone := make(chan struct{})
	go func() { reqs.Run(batchCtx, cfg.UsageFlushInterval); close(reqsDone) }()

	lim := limits.New(limits.PGStore{Q: queries})
	lim.ReloadAfter = cfg.UsageReloadInterval
	flushed := make(chan struct{})
	go func() { lim.Run(batchCtx, cfg.UsageFlushInterval); close(flushed) }()

	store, err := storage.New(storage.Config{
		Endpoint: cfg.R2Endpoint, AccessKey: cfg.R2AccessKeyID, Secret: cfg.R2Secret,
		Bucket: cfg.R2Bucket, Region: cfg.R2Region,
	})
	if err != nil {
		return err
	}

	concurrency, _ := strconv.Atoi(os.Getenv("WORKER_CONCURRENCY"))
	queue, err := jobs.NewQueue(ctx, jobs.Config{
		StoreDir:    cfg.NATSStoreDir,
		Concurrency: concurrency,
		Renderer:    &jobs.HTTPRenderer{BaseURL: cfg.WorkerURL, Token: cfg.WorkerToken, Client: &http.Client{}},
	})
	if err != nil {
		return err
	}
	defer queue.Close()

	hooks := webhook.New(webhook.PGLog{Q: queries}, cfg.OutboundAllowPrivate)
	hooks.Lifecycle = ctx
	hooks.Presign = func(ctx context.Context, key string) (string, time.Time, error) {
		u, err := store.Presign(ctx, key, cfg.PresignTTL)
		return u, time.Now().Add(cfg.PresignTTL), err
	}
	hooks.Resolve = func(ctx context.Context, jobID string) (async.Job, string, error) {
		var u pgtype.UUID
		if err := u.Scan(jobID); err != nil {
			return async.Job{}, "", err
		}
		row, err := queries.GetJobByID(ctx, u)
		if err != nil {
			return async.Job{}, "", err
		}
		job, err := async.JobFromRow(row.ID, row.UserID, row.ApiKeyID, row.Status, row.Options, row.ResultKey, row.ErrorCode, row.WebhookUrl, row.CreatedAt, row.FinishedAt)
		if err != nil {
			return async.Job{}, "", err
		}
		key, err := keyByID(ctx, job.APIKeyID)
		return job, key.Secret, err
	}
	var checkHook func(context.Context, string) error
	if !cfg.OutboundAllowPrivate {
		checkHook = func(ctx context.Context, raw string) error { return netguard.CheckURL(ctx, raw, nil) }
	}
	api := server.NewAPI(server.Deps{
		Requests: reqs, Webhooks: hooks, CheckWebhookURL: checkHook,
		Targets:  userstore.PGTargets{Q: queries, EncryptionKey: cfg.EncryptionKey},
		Uploader: userstore.MinioUploader{AllowPrivate: cfg.OutboundAllowPrivate},
		Keys:     keys, Store: store, Jobs: queue, Limits: lim,
		Async: async.PGStore{Q: queries}, KeyByID: keyByID,
		Ready: func() bool {
			pctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			return queue.Ready() && pool.Ping(pctx) == nil
		},
		CacheTTL: cfg.CacheTTL, PresignTTL: cfg.PresignTTL,
	})
	api.Resume(ctx) // restart jobs that were queued or running when the API last stopped
	hooks.Resume(ctx)

	srv := &http.Server{Addr: ":" + cfg.Port, Handler: api,
		ReadHeaderTimeout: 10 * time.Second,
		// A client may not trickle a large body or hold an idle keep-alive connection for ever.
		// There is no WriteTimeout: a render can legitimately take close to a minute.
		ReadTimeout: 30 * time.Second,
		IdleTimeout: 120 * time.Second,
	}
	go func() {
		logger.Info("api listening", "addr", srv.Addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("listen", "err", err)
			stop()
		}
	}()

	<-ctx.Done()
	// Each stage gets its own budget: a slow HTTP drain must not eat the time the others need.
	stage := func(name string, d time.Duration, fn func()) {
		done := make(chan struct{})
		go func() { fn(); close(done) }()
		select {
		case <-done:
		case <-time.After(d):
			logger.Warn("shutdown stage timed out", "stage", name, "after", d.String())
		}
	}
	var shutdownErr error
	stage("http", 15*time.Second, func() {
		sctx, cancel := context.WithTimeout(context.Background(), 14*time.Second)
		defer cancel()
		// Renders that outlive the budget are cut off; that is a normal SIGTERM, not a failure.
		if e := srv.Shutdown(sctx); e != nil && !errors.Is(e, context.DeadlineExceeded) {
			shutdownErr = e
		}
	})
	// Give running async jobs a moment to store their outcome; anything left is resumed on next start.
	stage("async jobs", 10*time.Second, api.Wait)
	// Webhook retry sleeps already ended with ctx; bound the wait for attempts still on the wire.
	stage("webhooks", 5*time.Second, hooks.Drain)
	stopBatchers() // now that nothing else records, flush usage and request rows one last time
	<-flushed
	<-reqsDone
	return shutdownErr
}
