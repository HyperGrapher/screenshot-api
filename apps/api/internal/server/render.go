package server

import (
	"context"
	"errors"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/jobs"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/limits"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/options"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/storage"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/telemetry"
	"go.opentelemetry.io/otel/attribute"
	"golang.org/x/sync/singleflight"
)

var extensions = map[string]string{"png": "png", "jpeg": "jpg", "webp": "webp", "pdf": "pdf"}

type rendered struct {
	key     string
	cached  bool
	size    int64
	mime    string
	timings map[string]float64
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
