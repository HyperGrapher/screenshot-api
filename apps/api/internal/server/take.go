package server

import (
	"context"
	"encoding/json"
	"errors"
	"golang.org/x/sync/singleflight"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/jobs"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/limits"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/options"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/signing"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/storage"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/telemetry"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
)

var extensions = map[string]string{"png": "png", "jpeg": "jpg", "webp": "webp", "pdf": "pdf"}

type rendered struct {
	key     string
	cached  bool
	size    int64
	mime    string
	timings map[string]float64
}

// maxBodyBytes bounds POST /v1/take: html/markdown up to 2 MiB plus injected CSS/JS and JSON overhead.
const maxBodyBytes = 6 << 20

// authMode says where an access key may come from (ADR 0009).
type authMode int

const (
	// authTake is GET /v1/take: the key may ride in the query string, but only inside a signed URL.
	authTake authMode = iota
	// authHeaderOnly is everything else (POST /v1/take, jobs, usage): the key must be in the
	// X-Access-Key header. A signature cannot authorize these, because a signed link would then be
	// able to read the owner's usage and jobs, or carry a body the signature does not cover.
	authHeaderOnly
)

func (s *server) authenticate(w http.ResponseWriter, r *http.Request, reqID string, log *slog.Logger, mode authMode) (auth.Key, bool) {
	q := r.URL.Query()
	signed := q.Has("signature")
	accessKey := r.Header.Get("X-Access-Key")
	if mode == authHeaderOnly {
		if signed {
			writeError(w, reqID, "invalid_options", "This endpoint does not accept signed URLs. Send the access key in the X-Access-Key header.", nil)
			return auth.Key{}, false
		}
		if accessKey == "" {
			writeError(w, reqID, "missing_access_key", "Provide the access key in the X-Access-Key header.", nil)
			return auth.Key{}, false
		}
	} else {
		if accessKey == "" {
			accessKey = q.Get("access_key")
		}
		if accessKey == "" {
			writeError(w, reqID, "missing_access_key", "Provide an access key via the X-Access-Key header, or a signed URL.", nil)
			return auth.Key{}, false
		}
		// The access key is public (it sits in shared links), so in the query string it proves
		// nothing without the signature.
		if r.Header.Get("X-Access-Key") == "" && !signed {
			writeError(w, reqID, "invalid_signature", "A request that carries the access key in the query string must be signed.", nil)
			return auth.Key{}, false
		}
		// A signed URL must name its key inside the signed parameters.
		if signed && q.Get("access_key") != accessKey {
			writeError(w, reqID, "invalid_signature", "The signature does not match the request.", nil)
			return auth.Key{}, false
		}
	}
	key, err := s.Keys.Lookup(r.Context(), accessKey)
	if errors.Is(err, auth.ErrNotFound) {
		writeError(w, reqID, "invalid_access_key", "The access key is unknown or revoked.", nil)
		return auth.Key{}, false
	}
	if err != nil {
		log.Error("key lookup", "err", err)
		writeError(w, reqID, "internal_error", "Could not verify the access key.", nil)
		return auth.Key{}, false
	}
	if mode == authTake && signed {
		if !signing.Verify(key.Secret, q) {
			writeError(w, reqID, "invalid_signature", "The signature does not match the request.", nil)
			return auth.Key{}, false
		}
		if e := q.Get("expires"); e != "" {
			exp, err := strconv.ParseInt(e, 10, 64)
			if err != nil || s.Now().Unix() > exp {
				writeError(w, reqID, "signature_expired", "The signed URL has expired.", nil)
				return auth.Key{}, false
			}
		}
	}
	return key, true
}

// takeGET handles GET /v1/take: options come from the query string.
func (s *server) takeGET(w http.ResponseWriter, r *http.Request) {
	s.take(w, r, authTake, func() (options.Options, error) { return options.FromQuery(r.URL.Query()) })
}

// takePOST handles POST /v1/take: options come from a JSON body (html, markdown, headers, cookies, long CSS/JS).
func (s *server) takePOST(w http.ResponseWriter, r *http.Request) {
	s.take(w, r, authHeaderOnly, func() (options.Options, error) {
		var in map[string]any
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodyBytes))
		if err := dec.Decode(&in); err != nil {
			var tooBig *http.MaxBytesError
			if errors.As(err, &tooBig) {
				return nil, &options.ValidationError{Details: []options.Detail{{Field: "", Message: "request body is too large"}}}
			}
			return nil, &options.ValidationError{Details: []options.Detail{{Field: "", Message: "body must be a JSON object"}}}
		}
		if in == nil {
			return nil, &options.ValidationError{Details: []options.Detail{{Field: "", Message: "body must be a JSON object"}}}
		}
		return options.FromJSON(in)
	})
}

// take authenticates, validates, checks the cache, renders (sharing identical in-flight renders) and responds.
func (s *server) take(w http.ResponseWriter, r *http.Request, mode authMode, parse func() (options.Options, error)) {
	reqID := newRequestID()
	log := slog.With("request_id", reqID)

	ctx := r.Context()
	_, authSpan := telemetry.Start(ctx, "auth")
	key, ok := s.authenticate(w, r, reqID, log, mode)
	authSpan.End()
	if !ok {
		return
	}
	trace.SpanFromContext(ctx).SetAttributes(attribute.String("request_id", reqID), attribute.String("user_id", key.UserID))
	entry := note(w)
	entry.UserID, entry.APIKeyID = key.UserID, key.ID
	if s.Limits != nil {
		if ok, wait := s.Limits.Allow(key.UserID, key.Plan); !ok {
			writeErrorAfter(w, reqID, "rate_limited", "Too many requests. Slow down and retry.", nil, wait)
			return
		}
		left, err := s.Limits.QuotaLeft(r.Context(), key.UserID, key.Plan)
		if err != nil {
			log.Error("quota lookup; failing open", "err", err)
			left = true
		}
		if !left {
			writeErrorAfter(w, reqID, "quota_exceeded", "The monthly render quota is used up.", nil,
				key.Plan.PeriodEnd.Sub(s.Now()))
			return
		}
	}
	_, valSpan := telemetry.Start(ctx, "validate")
	opts, err := parse()
	valSpan.End()
	var ve *options.ValidationError
	if errors.As(err, &ve) {
		writeError(w, reqID, "invalid_options", "One or more options are invalid.", ve.Details)
		return
	}
	if err != nil {
		log.Error("options", "err", err)
		writeError(w, reqID, "internal_error", "Could not validate options.", nil)
		return
	}
	entry.Source, entry.TargetHost = sourceOf(opts)
	entry.Format = opts.String("format")
	cacheKey, err := opts.CacheKey()
	if err != nil {
		log.Error("cache key", "err", err)
		writeError(w, reqID, "internal_error", "Could not compute the cache key.", nil)
		return
	}
	if hook := opts.String("webhook_url"); hook != "" && s.CheckWebhookURL != nil {
		if err := s.CheckWebhookURL(r.Context(), hook); err != nil {
			writeError(w, reqID, "invalid_options", "One or more options are invalid.",
				[]options.Detail{{Field: "webhook_url", Message: err.Error()}})
			return
		}
	}
	target, err := s.lookupTarget(r.Context(), key, opts)
	switch {
	case errors.Is(err, errNoTarget):
		writeError(w, reqID, "invalid_options", "One or more options are invalid.",
			[]options.Detail{{Field: "storage", Message: "unknown storage target."}})
		return
	case err != nil:
		log.Error("storage target", "err", err)
		writeError(w, reqID, "internal_error", "Could not load the storage target.", nil)
		return
	}
	objectKey := objectKeyFor(key.UserID, cacheKey, opts)
	log = log.With("trace_id", trace.SpanContextFromContext(ctx).TraceID().String(), "user_id", key.UserID, "cache_key", cacheKey)

	if opts.Bool("async") {
		s.accept(w, reqID, key, opts, log)
		return
	}
	if s.Limits != nil {
		release, ok := s.Limits.Acquire(key.UserID, key.Plan)
		if !ok {
			writeError(w, reqID, "rate_limited", "Too many concurrent renders for this plan.", nil)
			return
		}
		defer release()
	}

	out, err := s.render(ctx, key, opts, cacheKey, objectKey)
	if err != nil {
		var re *jobs.RenderError
		// A job the worker calls invalid is a contract gap, not the caller's failed render.
		if !errors.As(err, &re) || re.Code != "invalid_options" {
			s.record(r.Context(), key, limits.Failure)
		}
		if errors.As(err, &re) {
			log.Info("render failed", "code", re.Code)
			writeError(w, reqID, re.Code, re.Message, nil)
			return
		}
		log.Error("render", "err", err)
		writeError(w, reqID, "internal_error", "The render failed.", nil)
		return
	}
	if out.cached {
		s.record(r.Context(), key, limits.CacheHit)
	} else {
		s.record(r.Context(), key, limits.Render)
	}
	entry.CacheHit, entry.Bytes, entry.ObjectKey = out.cached, out.size, out.key
	var copied *stored
	if target != nil {
		cctx, copySpan := telemetry.Start(ctx, "storage.copy")
		dst, err := s.copyToTarget(cctx, *target, opts, cacheKey, out)
		copySpan.End()
		if err != nil {
			log.Error("storage upload", "err", err)
			writeError(w, reqID, "storage_upload_failed", "The render could not be copied to your storage target.", nil)
			return
		}
		copied = &dst
	}
	log.Info("take", "cache_hit", out.cached, "bytes", out.size)
	_, respSpan := telemetry.Start(ctx, "respond")
	s.respond(w, r, reqID, opts.String("response_type"), out, copied)
	respSpan.End()
}

func objectKeyFor(userID, cacheKey string, opts options.Options) string {
	return "renders/" + userID + "/" + cacheKey + "." + extensions[opts.String("format")]
}

func (s *server) record(ctx context.Context, key auth.Key, k limits.Kind) {
	if s.Limits != nil {
		s.Limits.Record(context.WithoutCancel(ctx), key.UserID, key.Plan, k)
	}
}

// render returns a fresh cached object or renders it, sharing one render among identical requests.
func (s *server) render(ctx context.Context, key auth.Key, opts options.Options, cacheKey, objectKey string) (rendered, error) {
	// cache=false skips the lookup but still stores the new render. cache_ttl is the age the caller
	// accepts; without it the object's own ttl (set when it was rendered) applies.
	ttl := s.CacheTTL
	requested := opts.Float("cache_ttl")
	if requested > 0 {
		ttl = time.Duration(requested) * time.Second
	}
	if opts.Bool("cache") {
		lctx, lookup := telemetry.Start(ctx, "cache.lookup")
		info, err := s.Store.Head(lctx, objectKey)
		lookup.End()
		switch {
		case err == nil && !info.NoCache && requested > 0 && s.Now().Before(info.CreatedAt.Add(ttl)),
			err == nil && requested == 0 && info.Fresh(s.Now(), s.CacheTTL):
			telemetry.RecordCache(ctx, true)
			return rendered{key: objectKey, cached: true, size: info.Size, mime: info.ContentType}, nil
		case err != nil && !errors.Is(err, storage.ErrNotFound):
			return rendered{}, err
		}
	}

	fctx, flightSpan := telemetry.Start(ctx, "render", attribute.String("format", opts.String("format")))
	defer flightSpan.End()

	// A caller waits for the shared render only as long as its own timeout allows. A follower whose
	// budget is longer than the leader's retries once as a new flight when the leader ran out of time.
	timeout := time.Duration(opts.Float("timeout") * float64(time.Second))
	own := time.NewTimer(timeout)
	defer own.Stop()
	for attempt := 0; ; attempt++ {
		led := false
		ch := s.flight.DoChan(objectKey, func() (any, error) {
			led = true
			return s.submit(fctx, key, opts, cacheKey, objectKey, ttl, timeout)
		})
		var res singleflight.Result
		select {
		case res = <-ch:
		case <-own.C:
			s.recordMiss(ctx, opts)
			return rendered{}, &jobs.RenderError{Code: "render_timeout", Message: "render deadline exceeded"}
		case <-ctx.Done():
			return rendered{}, ctx.Err()
		}
		if res.Err != nil {
			var re *jobs.RenderError
			if attempt == 0 && !led && errors.As(res.Err, &re) &&
				(re.Code == "render_timeout" || re.Code == "render_capacity_exceeded") {
				continue
			}
			s.recordMiss(ctx, opts)
			return rendered{}, res.Err
		}
		out := res.Val.(rendered)
		flightSpan.SetAttributes(attribute.Bool("shared", !led))
		out.cached = !led // singleflight's shared flag is also true for the leader, so track leadership ourselves
		// Same answer as the X-Cache header: a follower that shared a render is a hit. cache=false
		// callers never looked, so they are not counted.
		if opts.Bool("cache") {
			telemetry.RecordCache(ctx, out.cached)
		}
		return out, nil
	}
}

// recordMiss counts a lookup that ended without a cached answer (callers that skip the cache are not counted).
func (s *server) recordMiss(ctx context.Context, opts options.Options) {
	if opts.Bool("cache") {
		telemetry.RecordCache(ctx, false)
	}
}

// submit runs one render job for the flight leader.
func (s *server) submit(fctx context.Context, key auth.Key, opts options.Options, cacheKey, objectKey string, ttl, timeout time.Duration) (any, error) {
	began := time.Now()
	// Detached from the first caller: if it disconnects, the others still need the render.
	jctx, cancel := context.WithTimeout(context.WithoutCancel(fctx), timeout+5*time.Second)
	defer cancel()
	res, err := s.Jobs.Submit(jctx, jobs.Job{
		ID:         newRequestID(),
		UserID:     key.UserID,
		CacheKey:   cacheKey,
		ObjectKey:  objectKey,
		Options:    opts,
		TTLSeconds: int(ttl / time.Second),
		Deadline:   s.Now().Add(timeout),
	})
	if err != nil {
		telemetry.RecordRender(fctx, "error", time.Since(began))
		return nil, err
	}
	telemetry.RecordRender(fctx, "ok", time.Since(began))
	return rendered{key: res.Key, size: res.Size, mime: res.Mime, timings: res.Timings}, nil
}

func (s *server) respond(w http.ResponseWriter, r *http.Request, reqID, responseType string, out rendered, copied *stored) {
	w.Header().Set("X-Request-Id", reqID)
	cacheHdr := "MISS"
	if out.cached {
		cacheHdr = "HIT"
	}
	w.Header().Set("X-Cache", cacheHdr)
	if copied != nil {
		w.Header().Set("X-Stored-Bucket", copied.Bucket)
		w.Header().Set("X-Stored-Key", copied.Key)
	}

	switch responseType {
	case "json", "redirect":
		url, err := s.Store.Presign(r.Context(), out.key, s.PresignTTL)
		if err != nil {
			slog.Error("presign", "err", err, "request_id", reqID)
			writeError(w, reqID, "internal_error", "Could not create a download URL.", nil)
			return
		}
		if responseType == "redirect" {
			http.Redirect(w, r, url, http.StatusFound)
			return
		}
		body := map[string]any{
			"url":          url,
			"expires_at":   s.Now().Add(s.PresignTTL).UTC().Format(time.RFC3339),
			"content_type": out.mime,
			"size":         out.size,
			"cache_hit":    out.cached,
		}
		if copied != nil {
			body["stored"] = copied.json()
		}
		writeJSON(w, http.StatusOK, body)
	default:
		body, info, err := s.Store.Get(r.Context(), out.key)
		if err != nil {
			slog.Error("read render", "err", err, "request_id", reqID)
			writeError(w, reqID, "internal_error", "Could not read the render.", nil)
			return
		}
		defer func() { _ = body.Close() }()
		mime := info.ContentType
		if mime == "" {
			mime = out.mime
		}
		w.Header().Set("Content-Type", mime)
		w.Header().Set("Content-Length", strconv.FormatInt(info.Size, 10))
		w.Header().Set("Cache-Control", "private, max-age=0")
		w.WriteHeader(http.StatusOK)
		_, _ = io.Copy(w, body)
	}
}
