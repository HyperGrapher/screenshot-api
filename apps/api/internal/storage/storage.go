// Package storage wraps the private R2/MinIO bucket: cache lookups, reads and presigned URLs.
package storage

import (
	"context"
	"errors"
	"io"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// ErrNotFound means the object does not exist.
var ErrNotFound = errors.New("object not found")

// Info describes a stored render.
type Info struct {
	Size        int64
	ContentType string
	// CreatedAt is the object's last-modified time; renders are written once, so it is the render time.
	CreatedAt time.Time
	// TTL is the freshness window the worker recorded in the object's `ttl` metadata (0 if absent).
	TTL time.Duration
	// NoCache is set when the worker wrote an explicit `ttl=0`: the render was cut short by its time
	// budget (settle or lazy loading), so only the caller who asked for it should ever see it.
	NoCache bool
}

// Fresh reports whether the object may still be served from cache. defaultTTL applies when the
// object carries no ttl metadata.
func (i Info) Fresh(now time.Time, defaultTTL time.Duration) bool {
	if i.NoCache {
		return false
	}
	ttl := i.TTL
	if ttl <= 0 {
		ttl = defaultTTL
	}
	return now.Before(i.CreatedAt.Add(ttl))
}

// Store is the object-store surface the API needs.
type Store interface {
	Head(ctx context.Context, key string) (Info, error)
	Get(ctx context.Context, key string) (io.ReadCloser, Info, error)
	Presign(ctx context.Context, key string, ttl time.Duration) (string, error)
}

// Config selects the S3-compatible endpoint.
type Config struct {
	Endpoint  string // e.g. http://localhost:9000 or https://<account>.r2.cloudflarestorage.com
	AccessKey string
	Secret    string
	Bucket    string
	Region    string
}

type minioStore struct {
	c      *minio.Client
	bucket string
}

// New connects to an S3-compatible bucket.
func New(cfg Config) (Store, error) {
	u, err := url.Parse(cfg.Endpoint)
	if err != nil || u.Host == "" {
		return nil, errors.New("storage: R2_ENDPOINT must be a URL like http://localhost:9000")
	}
	c, err := minio.New(u.Host, &minio.Options{
		Creds:  credentials.NewStaticV4(cfg.AccessKey, cfg.Secret, ""),
		Secure: u.Scheme == "https",
		Region: cfg.Region,
	})
	if err != nil {
		return nil, err
	}
	return &minioStore{c: c, bucket: cfg.Bucket}, nil
}

func (s *minioStore) Head(ctx context.Context, key string) (Info, error) {
	st, err := s.c.StatObject(ctx, s.bucket, key, minio.StatObjectOptions{})
	if err != nil {
		return Info{}, mapErr(err)
	}
	return toInfo(st), nil
}

func (s *minioStore) Get(ctx context.Context, key string) (io.ReadCloser, Info, error) {
	obj, err := s.c.GetObject(ctx, s.bucket, key, minio.GetObjectOptions{})
	if err != nil {
		return nil, Info{}, mapErr(err)
	}
	st, err := obj.Stat() // GetObject is lazy; Stat surfaces a missing key here
	if err != nil {
		_ = obj.Close()
		return nil, Info{}, mapErr(err)
	}
	return obj, toInfo(st), nil
}

func (s *minioStore) Presign(ctx context.Context, key string, ttl time.Duration) (string, error) {
	u, err := s.c.PresignedGetObject(ctx, s.bucket, key, ttl, nil)
	if err != nil {
		return "", err
	}
	return u.String(), nil
}

func toInfo(st minio.ObjectInfo) Info {
	info := Info{Size: st.Size, ContentType: st.ContentType, CreatedAt: st.LastModified}
	for k, v := range st.UserMetadata {
		if strings.EqualFold(k, "ttl") {
			if n, err := strconv.Atoi(v); err == nil {
				info.TTL = time.Duration(n) * time.Second
				info.NoCache = n == 0
			}
		}
	}
	return info
}

func mapErr(err error) error {
	if minio.ToErrorResponse(err).Code == "NoSuchKey" {
		return ErrNotFound
	}
	return err
}
