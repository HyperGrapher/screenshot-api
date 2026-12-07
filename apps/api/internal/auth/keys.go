// Package auth resolves access keys from an in-memory cache so Postgres stays off the hot path.
package auth

import (
	"context"
	"errors"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"
)

// Plan is the user's subscription limits, cached with the key.
type Plan struct {
	RatePerMinute  int
	MonthlyQuota   int
	MaxConcurrency int
	PeriodStart    time.Time
	PeriodEnd      time.Time
}

// Key is the cached view of an api_keys row.
type Key struct {
	ID        string
	UserID    string
	SecretEnc string
	// Secret is the decrypted secret key, kept in memory only; used to verify signed URLs.
	Secret string
	Plan   Plan
}

// ErrNotFound means the access key does not exist or has been revoked.
var ErrNotFound = errors.New("access key not found")

// Loader fetches a key from the source of truth. It must return ErrNotFound for unknown or revoked keys.
type Loader func(ctx context.Context, accessKey string) (Key, error)

type entry struct {
	key     Key
	missing bool
	expires time.Time
}

// KeyCache caches lookups (including misses) for ttl and collapses concurrent loads.
type KeyCache struct {
	load  Loader
	ttl   time.Duration
	now   func() time.Time
	mu    sync.RWMutex
	items map[string]entry
	group singleflight.Group
}

// NewKeyCache returns a cache backed by load.
func NewKeyCache(load Loader, ttl time.Duration) *KeyCache {
	return &KeyCache{load: load, ttl: ttl, now: time.Now, items: map[string]entry{}}
}

// Lookup returns the key for accessKey, or ErrNotFound.
func (c *KeyCache) Lookup(ctx context.Context, accessKey string) (Key, error) {
	c.mu.RLock()
	e, ok := c.items[accessKey]
	c.mu.RUnlock()
	if ok && c.now().Before(e.expires) {
		if e.missing {
			return Key{}, ErrNotFound
		}
		return e.key, nil
	}

	v, err, _ := c.group.Do(accessKey, func() (any, error) {
		k, err := c.load(ctx, accessKey)
		switch {
		case errors.Is(err, ErrNotFound):
			c.store(accessKey, entry{missing: true})
			return nil, ErrNotFound
		case err != nil:
			return nil, err // do not cache infrastructure errors
		}
		c.store(accessKey, entry{key: k})
		return k, nil
	})
	if err != nil {
		return Key{}, err
	}
	return v.(Key), nil
}

func (c *KeyCache) store(accessKey string, e entry) {
	e.expires = c.now().Add(c.ttl)
	c.mu.Lock()
	c.items[accessKey] = e
	c.mu.Unlock()
}
