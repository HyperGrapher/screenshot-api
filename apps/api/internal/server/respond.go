package server

import (
	"encoding/json"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/apierr"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"time"
)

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
	if rc, ok := w.(*recorder); ok {
		rc.code = code
	}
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
