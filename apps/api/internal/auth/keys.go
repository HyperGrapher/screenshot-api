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

const (
	// maxCachedHits and maxCachedMisses bound memory: unknown keys are attacker-controlled input.
	maxCachedHits   = 10_000
	maxCachedMisses = 10_000
	maxKeyLen       = 64
	loadTimeout     = 5 * time.Second
)

// ValidAccessKey reports whether s is plausibly an access key: 1 to maxKeyLen characters from
// [A-Za-z0-9_-]. Dashboard keys look like `ak_<hex>`, but seeded keys are free-form
// (demo_live_ab12cd34, demo_access_key), so only the character set and length are checked. Anything
// else is rejected without a database lookup.
func ValidAccessKey(s string) bool {
	if len(s) == 0 || len(s) > maxKeyLen {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

// KeyCache caches lookups (including misses) for ttl and collapses concurrent loads. Hits and
// misses live in separate size-capped maps.
type KeyCache struct {
	load    Loader
	ttl     time.Duration
	now     func() time.Time
	mu      sync.RWMutex
	items   map[string]entry
	misses  map[string]entry
	maxHits int
	maxMiss int
	group   singleflight.Group
}

// NewKeyCache returns a cache backed by load.
func NewKeyCache(load Loader, ttl time.Duration) *KeyCache {
	return &KeyCache{
		load: load, ttl: ttl, now: time.Now,
		items: map[string]entry{}, misses: map[string]entry{},
		maxHits: maxCachedHits, maxMiss: maxCachedMisses,
	}
}

// Lookup returns the key for accessKey, or ErrNotFound.
func (c *KeyCache) Lookup(ctx context.Context, accessKey string) (Key, error) {
	if !ValidAccessKey(accessKey) {
		return Key{}, ErrNotFound
	}
	c.mu.RLock()
	e, ok := c.items[accessKey]
	m, missed := c.misses[accessKey]
	c.mu.RUnlock()
	now := c.now()
	if ok && now.Before(e.expires) {
		return e.key, nil
	}
	if missed && now.Before(m.expires) {
		return Key{}, ErrNotFound
	}

	v, err, _ := c.group.Do(accessKey, func() (any, error) {
		// Detached from the first caller: if it disconnects, the others still need the answer.
		lctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), loadTimeout)
		defer cancel()
		k, err := c.load(lctx, accessKey)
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
	now := c.now()
	e.expires = now.Add(c.ttl)
	c.mu.Lock()
	defer c.mu.Unlock()
	if e.missing {
		delete(c.items, accessKey)
		insertBounded(c.misses, accessKey, e, c.maxMiss, now)
		return
	}
	delete(c.misses, accessKey)
	insertBounded(c.items, accessKey, e, c.maxHits, now)
}

// insertBounded adds to m. When m is full it drops expired entries and, if that is not enough, a tenth
// of the rest at random, so the cost of eviction is amortised over many inserts.
func insertBounded(m map[string]entry, k string, e entry, limit int, now time.Time) {
	if _, exists := m[k]; !exists && len(m) >= limit {
		for key, old := range m {
			if !now.Before(old.expires) {
				delete(m, key)
			}
		}
		drop := len(m) - limit + max(limit/10, 1)
		for key := range m {
			if drop <= 0 {
				break
			}
			delete(m, key)
			drop--
		}
	}
	m[k] = e
}
