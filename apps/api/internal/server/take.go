package server

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/jobs"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/options"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/storage"
)

var extensions = map[string]string{"png": "png", "jpeg": "jpg", "webp": "webp"}

type rendered struct {
	key     string
	cached  bool
	size    int64
	mime    string
	timings map[string]float64
}

// take handles GET /v1/take: auth, validate, cache lookup, singleflight render, respond.
func (s *server) take(w http.ResponseWriter, r *http.Request) {
	reqID := newRequestID()
	log := slog.With("request_id", reqID)

	// Auth. Signed URLs (signature/expires) arrive in Phase 3; today the access key is the credential.
	accessKey := r.Header.Get("X-Access-Key")
	if accessKey == "" {
		accessKey = r.URL.Query().Get("access_key")
	}
	if accessKey == "" {
		writeError(w, reqID, "missing_access_key", "Provide an access key via the X-Access-Key header or access_key parameter.", nil)
		return
	}
	key, err := s.Keys.Lookup(r.Context(), accessKey)
	if errors.Is(err, auth.ErrNotFound) {
		writeError(w, reqID, "invalid_access_key", "The access key is unknown or revoked.", nil)
		return
	}
	if err != nil {
		log.Error("key lookup", "err", err)
		writeError(w, reqID, "internal_error", "Could not verify the access key.", nil)
		return
	}

	opts, err := options.FromQuery(r.URL.Query())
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
	cacheKey, err := opts.CacheKey()
	if err != nil {
		log.Error("cache key", "err", err)
		writeError(w, reqID, "internal_error", "Could not compute the cache key.", nil)
		return
	}
	objectKey := "renders/" + key.UserID + "/" + cacheKey + "." + extensions[opts.String("format")]
	log = log.With("user_id", key.UserID, "engine", opts.String("engine"), "cache_key", cacheKey)

	out, err := s.render(r.Context(), key, opts, cacheKey, objectKey)
	if err != nil {
		var re *jobs.RenderError
		if errors.As(err, &re) {
			log.Info("render failed", "code", re.Code)
			writeError(w, reqID, re.Code, re.Message, nil)
			return
		}
		log.Error("render", "err", err)
		writeError(w, reqID, "internal_error", "The render failed.", nil)
		return
	}
	log.Info("take", "cache_hit", out.cached, "bytes", out.size)
	s.respond(w, r, reqID, opts.String("response_type"), out)
}

// render returns a fresh cached object or renders it, sharing one render among identical requests.
func (s *server) render(ctx context.Context, key auth.Key, opts options.Options, cacheKey, objectKey string) (rendered, error) {
	if info, err := s.Store.Head(ctx, objectKey); err == nil && info.Fresh(s.Now(), s.CacheTTL) {
		return rendered{key: objectKey, cached: true, size: info.Size, mime: info.ContentType}, nil
	} else if err != nil && !errors.Is(err, storage.ErrNotFound) {
		return rendered{}, err
	}

	led := false
	v, err, _ := s.flight.Do(objectKey, func() (any, error) {
		led = true
		timeout := time.Duration(opts.Float("timeout") * float64(time.Second))
		// Detached from the first caller: if it disconnects, the others still need the render.
		jctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), timeout+5*time.Second)
		defer cancel()
		res, err := s.Jobs.Submit(jctx, jobs.Job{
			ID:         newRequestID(),
			UserID:     key.UserID,
			CacheKey:   cacheKey,
			ObjectKey:  objectKey,
			Options:    opts,
			TTLSeconds: int(s.CacheTTL / time.Second),
			Deadline:   s.Now().Add(timeout),
		})
		if err != nil {
			return nil, err
		}
		return rendered{key: res.Key, size: res.Size, mime: res.Mime, timings: res.Timings}, nil
	})
	if err != nil {
		return rendered{}, err
	}
	out := v.(rendered)
	out.cached = !led // singleflight's shared flag is also true for the leader, so track leadership ourselves
	return out, nil
}

func (s *server) respond(w http.ResponseWriter, r *http.Request, reqID, responseType string, out rendered) {
	w.Header().Set("X-Request-Id", reqID)
	cacheHdr := "MISS"
	if out.cached {
		cacheHdr = "HIT"
	}
	w.Header().Set("X-Cache", cacheHdr)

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
		writeJSON(w, http.StatusOK, map[string]any{
			"url":          url,
			"expires_at":   s.Now().Add(s.PresignTTL).UTC().Format(time.RFC3339),
			"content_type": out.mime,
			"size":         out.size,
			"cache_hit":    out.cached,
		})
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
