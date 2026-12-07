// Package server wires the public HTTP API.
package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"golang.org/x/sync/singleflight"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/apierr"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/jobs"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/limits"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/storage"
)

// KeyLookup resolves an access key (satisfied by *auth.KeyCache).
type KeyLookup interface {
	Lookup(ctx context.Context, accessKey string) (auth.Key, error)
}

// Submitter runs a render job to completion (satisfied by *jobs.Queue).
type Submitter interface {
	Submit(ctx context.Context, job jobs.Job) (jobs.Result, error)
}

// Deps are the server's collaborators.
type Deps struct {
	Keys       KeyLookup
	Store      storage.Store
	Jobs       Submitter
	Ready      func() bool // extra readiness checks (queue, database); nil means always ready
	CacheTTL   time.Duration
	PresignTTL time.Duration
	Now        func() time.Time
	// Limits enforces rate limits, concurrency and quota; nil disables them.
	Limits *limits.Limits
}

type server struct {
	Deps
	flight singleflight.Group
}

// New returns the API's root handler.
func New(d Deps) http.Handler {
	if d.Now == nil {
		d.Now = time.Now
	}
	s := &server{Deps: d}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, _ *http.Request) {
		if s.Ready != nil && !s.Ready() {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "not ready"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ready"})
	})
	mux.HandleFunc("GET /v1/take", s.takeGET)
	mux.HandleFunc("POST /v1/take", s.takePOST)
	return mux
}

func newRequestID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return "req_" + hex.EncodeToString(b)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, requestID, code, message string, details any) {
	writeErrorAfter(w, requestID, code, message, details, 5*time.Second)
}

// writeErrorAfter is writeError with an explicit Retry-After for codes that carry one.
func writeErrorAfter(w http.ResponseWriter, requestID, code, message string, details any, retry time.Duration) {
	if !apierr.Known(code) {
		slog.Error("unknown error code", "code", code, "request_id", requestID)
		code = "internal_error"
	}
	w.Header().Set("X-Request-Id", requestID)
	if apierr.RetryAfter(code) {
		secs := int64((retry + time.Second - 1) / time.Second)
		if secs < 1 {
			secs = 1
		}
		w.Header().Set("Retry-After", strconv.FormatInt(secs, 10))
	}
	writeJSON(w, apierr.Status(code), apierr.Body{Error: apierr.Inner{
		Code: code, Message: message, Details: details, RequestID: requestID,
	}})
}
