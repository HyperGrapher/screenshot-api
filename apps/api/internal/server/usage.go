package server

import (
	"log/slog"
	"net/http"
	"time"
)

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
