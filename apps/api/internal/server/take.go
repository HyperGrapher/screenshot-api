package server

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/jobs"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/limits"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/options"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/telemetry"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
)

// maxBodyBytes bounds POST /v1/take: html/markdown up to 2 MiB plus injected CSS/JS and JSON overhead.
const maxBodyBytes = 6 << 20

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
