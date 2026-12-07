package server

import (
	"context"
	"errors"
	"io"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/options"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/userstore"
)

// stored says where a copy of the render was written in the user's own bucket.
type stored struct{ Bucket, Key string }

func (s stored) json() map[string]any { return map[string]any{"bucket": s.Bucket, "key": s.Key} }

// targetKey is the object key inside the user's bucket.
func targetKey(opts options.Options, cacheKey string) string {
	if p := opts.String("storage_path"); p != "" {
		return p
	}
	return "screenshots/" + cacheKey + "." + extensions[opts.String("format")]
}

// lookupTarget resolves the `storage` option. A nil target with a nil error means none was requested.
func (s *server) lookupTarget(ctx context.Context, key auth.Key, opts options.Options) (*userstore.Target, error) {
	id := opts.String("storage")
	if id == "" {
		return nil, nil
	}
	if s.Targets == nil {
		return nil, errors.New("storage targets are not available")
	}
	t, err := s.Targets.Get(ctx, id, key.UserID)
	if errors.Is(err, userstore.ErrNotFound) {
		return nil, errNoTarget
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

var errNoTarget = errors.New("unknown storage target")

// copyToTarget copies the rendered object into the user's bucket.
func (s *server) copyToTarget(ctx context.Context, t userstore.Target, opts options.Options, cacheKey string, out rendered) (stored, error) {
	if s.Uploader == nil {
		return stored{}, errors.New("uploader is not configured")
	}
	body, info, err := s.Store.Get(ctx, out.key)
	if err != nil {
		return stored{}, err
	}
	defer func() { _ = body.Close() }()
	mime := info.ContentType
	if mime == "" {
		mime = out.mime
	}
	dst := stored{Bucket: t.Bucket, Key: targetKey(opts, cacheKey)}
	err = s.Uploader.Put(ctx, t, dst.Key, mime, io.Reader(body), info.Size)
	return dst, err
}
