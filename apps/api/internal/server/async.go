package server

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	neturl "net/url"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/async"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/jobs"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/limits"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/options"
)

// asyncSlack is how long a queued async job may wait for a concurrency slot beyond its own timeout.
const asyncSlack = 5 * time.Minute

var failureMessages = map[string]string{
	"navigation_failed":        "The page could not be loaded.",
	"selector_not_found":       "The selector did not match any element.",
	"blocked_destination":      "The destination is not allowed.",
	"render_timeout":           "The render did not finish in time.",
	"storage_upload_failed":    "The render could not be copied to your storage target.",
	"render_capacity_exceeded": "No render capacity was available in time.",
	"quota_exceeded":           "The monthly render quota was used up before the job started.",
}

// accept stores the job, answers 202 and renders in the background. Quota and rate limit were
// already checked; the concurrency slot is taken by the background run.
func (s *server) accept(w http.ResponseWriter, reqID string, key auth.Key, opts options.Options, log *slog.Logger) {
	if s.Async == nil {
		writeError(w, reqID, "internal_error", "Async jobs are not available.", nil)
		return
	}
	release := func() {}
	if s.Limits != nil {
		r, ok := s.Limits.QueueAsync(key.UserID, key.Plan)
		if !ok {
			writeErrorAfter(w, reqID, "rate_limited", "Too many async jobs are queued. Wait for some to finish.", nil, 5*time.Second)
			return
		}
		release = r
	}
	job, err := s.Async.Create(context.Background(), async.Job{
		UserID: key.UserID, APIKeyID: key.ID, Options: opts, WebhookURL: opts.String("webhook_url"),
	})
	if err != nil {
		release()
		log.Error("create job", "err", err)
		writeError(w, reqID, "internal_error", "Could not create the job.", nil)
		return
	}
	log.Info("job accepted", "job_id", job.ID)
	s.bg.Add(1)
	go func() {
		defer s.bg.Done()
		defer release()
		s.runAsync(job, key)
	}()
	w.Header().Set("X-Request-Id", reqID)
	writeJSON(w, http.StatusAccepted, map[string]any{
		"job_id": job.ID, "status": async.Queued, "status_url": "/v1/jobs/" + job.ID,
	})
}

// runAsync renders a job to completion, records usage, stores the outcome and sends the webhook.
func (s *server) runAsync(job async.Job, key auth.Key) {
	opts := options.Options(job.Options)
	log := slog.With("job_id", job.ID, "user_id", job.UserID)
	timeout := time.Duration(opts.Float("timeout") * float64(time.Second))
	ctx, cancel := context.WithTimeout(context.Background(), timeout+asyncSlack)
	defer cancel()

	if s.Limits != nil {
		release, ok := s.acquireSlot(ctx, key)
		if !ok {
			s.finishAsync(ctx, job, key, "", "render_capacity_exceeded", limits.Failure)
			return
		}
		defer release()
		// The quota was checked when the job was accepted, but it may have waited for a slot while
		// other renders used it up.
		if left, err := s.Limits.QuotaLeft(ctx, key.UserID, key.Plan); err == nil && !left {
			s.finishAsync(ctx, job, key, "", "quota_exceeded", limits.Failure)
			return
		}
	}
	if err := s.Async.Update(ctx, job.ID, async.Running, "", ""); err != nil {
		log.Warn("mark running", "err", err)
	}

	cacheKey, err := opts.CacheKey()
	if err != nil {
		s.finishAsync(ctx, job, key, "", "internal_error", limits.Failure)
		return
	}
	out, err := s.render(ctx, key, opts, cacheKey, objectKeyFor(job.UserID, cacheKey, opts))
	if err != nil {
		code := "internal_error"
		var re *jobs.RenderError
		if errors.As(err, &re) {
			code = re.Code
		} else {
			log.Error("render", "err", err)
		}
		s.finishAsync(ctx, job, key, "", code, limits.Failure)
		return
	}
	kind := limits.Render
	if out.cached {
		kind = limits.CacheHit
	}
	if target, err := s.lookupTarget(ctx, key, opts); err != nil || target != nil {
		if err == nil {
			_, err = s.copyToTarget(ctx, *target, opts, cacheKey, out)
		}
		if err != nil {
			log.Error("storage upload", "err", err)
			s.finishAsync(ctx, job, key, "", "storage_upload_failed", kind)
			return
		}
	}
	s.finishAsync(ctx, job, key, out.key, "", kind)
}

func (s *server) acquireSlot(ctx context.Context, key auth.Key) (func(), bool) {
	for {
		if release, ok := s.Limits.Acquire(key.UserID, key.Plan); ok {
			return release, true
		}
		select {
		case <-ctx.Done():
			return nil, false
		case <-time.After(250 * time.Millisecond):
		}
	}
}

func (s *server) finishAsync(ctx context.Context, job async.Job, key auth.Key, resultKey, code string, kind limits.Kind) {
	status := async.Succeeded
	if code != "" {
		status = async.Failed
	}
	s.record(ctx, key, kind)
	// The outcome must be stored even if the render context already expired.
	if err := s.Async.Update(context.WithoutCancel(ctx), job.ID, status, resultKey, code); err != nil {
		slog.Error("store job outcome", "err", err, "job_id", job.ID)
	}
	// The stored options may hold headers, cookies, scripts and URL secrets: keep only what GET /v1/jobs needs.
	if err := s.Async.Scrub(context.WithoutCancel(ctx), job.ID, scrubbedOptions(options.Options(job.Options))); err != nil {
		slog.Error("scrub job options", "err", err, "job_id", job.ID)
	}
	slog.Info("job finished", "job_id", job.ID, "status", status, "error_code", code)
	if job.WebhookURL != "" && s.Webhooks != nil {
		job.Status, job.ResultKey, job.ErrorCode, job.FinishedAt = status, resultKey, code, s.Now()
		s.Webhooks.Notify(job, key.Secret)
	}
}

// scrubbedOptions is what a finished job keeps: the storage target, format, the host of the URL and the
// cache key (so GET /v1/jobs can still name the stored object).
func scrubbedOptions(opts options.Options) map[string]any {
	keep := map[string]any{}
	for _, k := range []string{"storage", "storage_path", "format", "_cache_key"} {
		if v, ok := opts[k]; ok {
			keep[k] = v
		}
	}
	if ck, err := opts.CacheKey(); err == nil {
		keep["_cache_key"] = ck
	}
	if u, err := neturl.Parse(opts.String("url")); err == nil && u.Host != "" {
		keep["url"] = u.Scheme + "://" + u.Host
	}
	return keep
}

// getJob handles GET /v1/jobs/{id}.
func (s *server) getJob(w http.ResponseWriter, r *http.Request) {
	reqID := newRequestID()
	log := slog.With("request_id", reqID)
	key, ok := s.authenticate(w, r, reqID, log, authHeaderOnly)
	if !ok {
		return
	}
	if s.Limits != nil {
		if ok, wait := s.Limits.Allow(key.UserID, key.Plan); !ok {
			writeErrorAfter(w, reqID, "rate_limited", "Too many requests. Slow down and retry.", nil, wait)
			return
		}
	}
	if s.Async == nil {
		writeError(w, reqID, "internal_error", "Async jobs are not available.", nil)
		return
	}
	job, err := s.Async.Get(r.Context(), r.PathValue("id"), key.UserID)
	if errors.Is(err, async.ErrNotFound) {
		writeError(w, reqID, "job_not_found", "No job with that ID.", nil)
		return
	}
	if err != nil {
		log.Error("get job", "err", err)
		writeError(w, reqID, "internal_error", "Could not read the job.", nil)
		return
	}
	body := map[string]any{
		"job_id": job.ID, "status": job.Status, "created_at": job.CreatedAt.UTC().Format(time.RFC3339),
	}
	if !job.FinishedAt.IsZero() {
		body["finished_at"] = job.FinishedAt.UTC().Format(time.RFC3339)
	}
	switch job.Status {
	case async.Succeeded:
		url, err := s.Store.Presign(r.Context(), job.ResultKey, s.PresignTTL)
		if err != nil {
			log.Error("presign", "err", err)
			writeError(w, reqID, "internal_error", "Could not create a download URL.", nil)
			return
		}
		body["result"] = map[string]any{
			"url": url, "expires_at": s.Now().Add(s.PresignTTL).UTC().Format(time.RFC3339),
		}
		if target, err := s.lookupTarget(r.Context(), key, options.Options(job.Options)); err == nil && target != nil {
			ck, err := options.Options(job.Options).CacheKey()
			if v, ok := job.Options["_cache_key"].(string); ok {
				ck, err = v, nil
			}
			if err == nil {
				body["stored"] = stored{Bucket: target.Bucket, Key: targetKey(options.Options(job.Options), ck)}.json()
			}
		}
	case async.Failed:
		msg := failureMessages[job.ErrorCode]
		if msg == "" {
			msg = "The render failed."
		}
		body["error"] = map[string]any{"code": job.ErrorCode, "message": msg}
	}
	w.Header().Set("X-Request-Id", reqID)
	writeJSON(w, http.StatusOK, body)
}

// Resume restarts jobs that were queued or running when the API stopped. Call once at startup.
func (a *API) Resume(ctx context.Context) {
	s := a.s
	if s.Async == nil || s.KeyByID == nil {
		return
	}
	// Jobs left unfinished for over an hour will never resume: fail them and tell their webhooks.
	if stale, err := s.Async.FailStale(ctx); err != nil {
		slog.Error("fail stale jobs", "err", err)
	} else {
		for _, job := range stale {
			slog.Warn("failing stale job", "job_id", job.ID)
			if job.WebhookURL == "" || s.Webhooks == nil || s.KeyByID == nil {
				continue
			}
			if key, err := s.KeyByID(ctx, job.APIKeyID); err == nil {
				s.Webhooks.Notify(job, key.Secret)
			}
		}
	}
	pending, err := s.Async.Unfinished(ctx)
	if err != nil {
		slog.Error("resume jobs", "err", err)
		return
	}
	for _, job := range pending {
		s.bg.Add(1)
		go func() {
			defer s.bg.Done()
			key, ok := s.resumeKey(ctx, job)
			if !ok {
				return
			}
			slog.Info("resuming job", "job_id", job.ID)
			s.runAsync(job, key)
		}()
	}
}

// resumeKey looks up the key of an unfinished job. A key that is gone or revoked fails the job; any
// other error (the database is briefly unavailable at startup) is retried with a backoff, and the job
// stays queued if it never succeeds, so the next start picks it up again.
func (s *server) resumeKey(ctx context.Context, job async.Job) (auth.Key, bool) {
	delay := resumeRetryDelay
	for attempt := 0; attempt < 5; attempt++ {
		key, err := s.KeyByID(ctx, job.APIKeyID)
		if err == nil {
			return key, true
		}
		if errors.Is(err, auth.ErrNotFound) {
			slog.Warn("resume: key is gone or revoked", "job_id", job.ID)
			_ = s.Async.Update(ctx, job.ID, async.Failed, "", "invalid_access_key")
			return auth.Key{}, false
		}
		slog.Error("resume: key lookup", "err", err, "job_id", job.ID, "attempt", attempt+1)
		select {
		case <-time.After(delay):
			delay *= 2
		case <-ctx.Done():
			return auth.Key{}, false
		}
	}
	return auth.Key{}, false
}

// resumeRetryDelay is the first backoff between key lookups of a resumed job.
var resumeRetryDelay = time.Second

// Wait blocks until background jobs finish (used at shutdown).
func (a *API) Wait() { a.s.bg.Wait() }

// getUsage handles GET /v1/usage: the current period's usage against the plan's limits.
func (s *server) getUsage(w http.ResponseWriter, r *http.Request) {
	reqID := newRequestID()
	log := slog.With("request_id", reqID)
	key, ok := s.authenticate(w, r, reqID, log, authHeaderOnly)
	if !ok {
		return
	}
	if s.Limits == nil {
		writeError(w, reqID, "internal_error", "Usage is not available.", nil)
		return
	}
	if ok, wait := s.Limits.Allow(key.UserID, key.Plan); !ok {
		writeErrorAfter(w, reqID, "rate_limited", "Too many requests. Slow down and retry.", nil, wait)
		return
	}
	u, err := s.Limits.Snapshot(r.Context(), key.UserID, key.Plan)
	if err != nil {
		log.Error("usage snapshot", "err", err)
		writeError(w, reqID, "internal_error", "Could not read usage.", nil)
		return
	}
	remaining := key.Plan.MonthlyQuota - u.Renders
	if remaining < 0 {
		remaining = 0
	}
	w.Header().Set("X-Request-Id", reqID)
	writeJSON(w, http.StatusOK, map[string]any{
		"period": map[string]any{
			"start": key.Plan.PeriodStart.UTC().Format(time.RFC3339),
			"end":   key.Plan.PeriodEnd.UTC().Format(time.RFC3339),
		},
		"limits": map[string]any{
			"monthly_quota": key.Plan.MonthlyQuota, "rate_per_minute": key.Plan.RatePerMinute,
			"max_concurrency": key.Plan.MaxConcurrency,
		},
		"usage": map[string]any{
			"renders": u.Renders, "cache_hits": u.CacheHits, "failures": u.Failures, "remaining": remaining,
		},
	})
}
