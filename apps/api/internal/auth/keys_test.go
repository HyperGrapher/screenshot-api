package auth

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestKeyCacheHitsMissesAndExpiry(t *testing.T) {
	var calls atomic.Int32
	load := func(_ context.Context, ak string) (Key, error) {
		calls.Add(1)
		if ak == "ak_good" {
			return Key{ID: "1", UserID: "u"}, nil
		}
		return Key{}, ErrNotFound
	}
	c := NewKeyCache(load, time.Minute)
	now := time.Unix(1000, 0)
	c.now = func() time.Time { return now }
	ctx := context.Background()

	for range 3 {
		if k, err := c.Lookup(ctx, "ak_good"); err != nil || k.UserID != "u" {
			t.Fatalf("good: %v %v", k, err)
		}
		if _, err := c.Lookup(ctx, "ak_bad"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("bad: %v", err)
		}
	}
	if calls.Load() != 2 {
		t.Fatalf("want 2 loads (one per key), got %d", calls.Load())
	}
	now = now.Add(2 * time.Minute)
	_, _ = c.Lookup(ctx, "ak_good")
	if calls.Load() != 3 {
		t.Fatalf("want reload after expiry, got %d loads", calls.Load())
	}
}

func TestKeyCacheDoesNotCacheErrors(t *testing.T) {
	var calls atomic.Int32
	boom := errors.New("db down")
	c := NewKeyCache(func(context.Context, string) (Key, error) { calls.Add(1); return Key{}, boom }, time.Minute)
	for range 2 {
		if _, err := c.Lookup(context.Background(), "ak_k"); !errors.Is(err, boom) {
			t.Fatalf("want db error, got %v", err)
		}
	}
	if calls.Load() != 2 {
		t.Fatalf("errors must not be cached, got %d loads", calls.Load())
	}
}

func TestKeyCacheCollapsesConcurrentLoads(t *testing.T) {
	var calls atomic.Int32
	release := make(chan struct{})
	c := NewKeyCache(func(context.Context, string) (Key, error) {
		calls.Add(1)
		<-release
		return Key{ID: "1"}, nil
	}, time.Minute)
	var wg sync.WaitGroup
	for range 10 {
		wg.Add(1)
		go func() { defer wg.Done(); _, _ = c.Lookup(context.Background(), "ak_k") }()
	}
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("want 1 load, got %d", calls.Load())
	}
}

func TestMalformedKeyNeverHitsLoader(t *testing.T) {
	var calls atomic.Int32
	c := NewKeyCache(func(context.Context, string) (Key, error) {
		calls.Add(1)
		return Key{}, ErrNotFound
	}, time.Minute)
	for _, k := range []string{"", "ak_a b", "demo key", "demo/key", "k?x=1", "ak_é", strings.Repeat("a", 5000), "ak_" + strings.Repeat("a", 100)} {
		if _, err := c.Lookup(context.Background(), k); !errors.Is(err, ErrNotFound) {
			t.Fatalf("%q: %v", k, err)
		}
	}
	if calls.Load() != 0 {
		t.Fatalf("loader called %d times for malformed keys", calls.Load())
	}
	if !ValidAccessKey("ak_demo") || !ValidAccessKey("demo_live_ab12cd34") || !ValidAccessKey("demo_access_key") || !ValidAccessKey("ak_0123456789abcdef01234567") {
		t.Fatal("generated and seeded keys must be valid")
	}
}

func TestMissCacheIsBounded(t *testing.T) {
	c := NewKeyCache(func(context.Context, string) (Key, error) { return Key{}, ErrNotFound }, time.Hour)
	for i := range 100_000 {
		_, _ = c.Lookup(context.Background(), "ak_"+strconv.Itoa(i))
	}
	if len(c.misses) > c.maxMiss || len(c.items) != 0 {
		t.Fatalf("misses=%d (cap %d) items=%d", len(c.misses), c.maxMiss, len(c.items))
	}
}

func TestFirstCallerCancelDoesNotFailOthers(t *testing.T) {
	release := make(chan struct{})
	c := NewKeyCache(func(ctx context.Context, _ string) (Key, error) {
		select {
		case <-release:
			return Key{ID: "1"}, nil
		case <-ctx.Done():
			return Key{}, ctx.Err()
		}
	}, time.Minute)
	first, cancel := context.WithCancel(context.Background())
	errs := make(chan error, 2)
	go func() { _, err := c.Lookup(first, "ak_x"); errs <- err }()
	time.Sleep(30 * time.Millisecond)
	go func() { _, err := c.Lookup(context.Background(), "ak_x"); errs <- err }()
	time.Sleep(30 * time.Millisecond)
	cancel()
	time.Sleep(30 * time.Millisecond)
	close(release)
	for range 2 {
		if err := <-errs; err != nil {
			t.Fatalf("lookup failed after the first caller cancelled: %v", err)
		}
	}
}
