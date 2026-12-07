package server

import (
	"log/slog"
	"net/http"
	"net/url"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/reqlog"
)

// recorder wraps the ResponseWriter to learn the status and error code, and carries the request-log
// entry that handlers fill in as they learn things.
type recorder struct {
	http.ResponseWriter
	status int
	code   string
	e      reqlog.Entry
}

func (r *recorder) WriteHeader(c int) {
	if r.status == 0 {
		r.status = c
	}
	r.ResponseWriter.WriteHeader(c)
}

func (r *recorder) Write(b []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return r.ResponseWriter.Write(b)
}

// note returns the request-log entry for this request (a scratch value when not being logged).
func note(w http.ResponseWriter) *reqlog.Entry {
	if r, ok := w.(*recorder); ok {
		return &r.e
	}
	return &reqlog.Entry{}
}

// logged writes one request-log row per authenticated request.
func (s *server) logged(h http.HandlerFunc) http.HandlerFunc {
	if s.Requests == nil {
		return h
	}
	return func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &recorder{ResponseWriter: w}
		h(rec, r)
		e := rec.e
		if e.UserID == "" {
			return // never authenticated: nothing to attribute the request to
		}
		e.At, e.Status, e.ErrorCode = start, rec.status, rec.code
		if e.Status == 0 {
			e.Status = http.StatusOK
		}
		e.DurationMs = int(time.Since(start) / time.Millisecond)
		for _, f := range []*string{&e.Source, &e.Engine, &e.Format} {
			if *f == "" {
				*f = "unknown"
			}
		}
		s.Requests.Add(e)
	}
}

// sourceOf names the input kind and the target host (never the full URL, which may carry secrets).
func sourceOf(opts map[string]any) (source, host string) {
	switch {
	case opts["url"] != nil:
		source = "url"
		if raw, _ := opts["url"].(string); raw != "" {
			if u, err := url.Parse(raw); err == nil {
				host = u.Hostname()
			} else {
				slog.Debug("unparseable url in options")
			}
		}
	case opts["html"] != nil:
		source = "html"
	default:
		source = "markdown"
	}
	return source, host
}
