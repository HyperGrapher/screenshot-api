package auth

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestKeyCacheHitsMissesAndExpiry(t *testing.T) {
	var calls atomic.Int32
	load := func(_ context.Context, ak string) (Key, error) {
		calls.Add(1)
		if ak == "good" {
			return Key{ID: "1", UserID: "u"}, nil
		}
		return Key{}, ErrNotFound
	}
	c := NewKeyCache(load, time.Minute)
	now := time.Unix(1000, 0)
	c.now = func() time.Time { return now }
	ctx := context.Background()

	for range 3 {
		if k, err := c.Lookup(ctx, "good"); err != nil || k.UserID != "u" {
			t.Fatalf("good: %v %v", k, err)
		}
		if _, err := c.Lookup(ctx, "bad"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("bad: %v", err)
		}
	}
	if calls.Load() != 2 {
		t.Fatalf("want 2 loads (one per key), got %d", calls.Load())
	}
	now = now.Add(2 * time.Minute)
	_, _ = c.Lookup(ctx, "good")
	if calls.Load() != 3 {
		t.Fatalf("want reload after expiry, got %d loads", calls.Load())
	}
}

func TestKeyCacheDoesNotCacheErrors(t *testing.T) {
	var calls atomic.Int32
	boom := errors.New("db down")
	c := NewKeyCache(func(context.Context, string) (Key, error) { calls.Add(1); return Key{}, boom }, time.Minute)
	for range 2 {
		if _, err := c.Lookup(context.Background(), "k"); !errors.Is(err, boom) {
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
		go func() { defer wg.Done(); _, _ = c.Lookup(context.Background(), "k") }()
	}
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("want 1 load, got %d", calls.Load())
	}
}
