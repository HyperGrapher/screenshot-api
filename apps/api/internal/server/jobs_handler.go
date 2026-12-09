package server

import (
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/async"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/options"
)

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
		body["error"] = map[string]any{"code": job.ErrorCode, "message": async.FailureMessage(job.ErrorCode)}
	}
	w.Header().Set("X-Request-Id", reqID)
	writeJSON(w, http.StatusOK, body)
}
