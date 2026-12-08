package limits

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
)

type fakeStore struct {
	mu      sync.Mutex
	base    int
	added   []Usage
	failAdd bool
}

func (f *fakeStore) Load(context.Context, string, time.Time) (Usage, error) {
	return Usage{Renders: f.base, CacheHits: 5, Failures: 2}, nil
}
func (f *fakeStore) Add(_ context.Context, u Usage) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.failAdd {
		return errors.New("db down")
	}
	f.added = append(f.added, u)
	return nil
}

var period = time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)

func TestTokenBucket(t *testing.T) {
	l := New(nil)
	now := time.Unix(1000, 0)
	l.now = func() time.Time { return now }
	p := auth.Plan{RatePerMinute: 6}
	for i := 0; i < 6; i++ {
		if ok, _ := l.Allow("u", p); !ok {
			t.Fatalf("request %d refused inside the burst", i)
		}
	}
	ok, wait := l.Allow("u", p)
	if ok || wait < 9*time.Second || wait > 11*time.Second {
		t.Fatalf("want refusal with ~10s wait, got ok=%v wait=%v", ok, wait)
	}
	now = now.Add(10 * time.Second) // one token back
	if ok, _ := l.Allow("u", p); !ok {
		t.Fatal("token should have refilled")
	}
	if ok, _ := l.Allow("other", p); !ok {
		t.Fatal("buckets must be per user")
	}
}

func TestConcurrency(t *testing.T) {
	l := New(nil)
	p := auth.Plan{RatePerMinute: 60, MaxConcurrency: 2}
	r1, ok1 := l.Acquire("u", p)
	r2, ok2 := l.Acquire("u", p)
	if !ok1 || !ok2 {
		t.Fatal("two slots expected")
	}
	if _, ok := l.Acquire("u", p); ok {
		t.Fatal("third slot should be refused")
	}
	r1()
	r1() // double release must not free a second slot
	if _, ok := l.Acquire("u", p); !ok {
		t.Fatal("slot should be free after release")
	}
	if _, ok := l.Acquire("u", p); ok {
		t.Fatal("double release freed an extra slot")
	}
	r2()
}

func TestQuotaCountsOnlyRendersAndStartsFromTheDatabase(t *testing.T) {
	st := &fakeStore{base: 8}
	l := New(st)
	ctx := context.Background()
	p := auth.Plan{MonthlyQuota: 10, PeriodStart: period}

	if ok, err := l.QuotaLeft(ctx, "u", p); err != nil || !ok {
		t.Fatalf("8/10 should have quota: %v %v", ok, err)
	}
	l.Record(ctx, "u", p, CacheHit)
	l.Record(ctx, "u", p, Failure)
	if ok, _ := l.QuotaLeft(ctx, "u", p); !ok {
		t.Fatal("cache hits and failures must not consume quota")
	}
	l.Record(ctx, "u", p, Render)
	l.Record(ctx, "u", p, Render)
	if ok, _ := l.QuotaLeft(ctx, "u", p); ok {
		t.Fatal("10/10 should be exhausted")
	}
	// A new period starts clean (base is reloaded; fake returns 8 again, so use a fresh plan period with base 0).
	st.base = 0
	p2 := p
	p2.PeriodStart = period.AddDate(0, 1, 0)
	if ok, _ := l.QuotaLeft(ctx, "u", p2); !ok {
		t.Fatal("new period should have quota")
	}
}

func TestFlushBatchesAndRetries(t *testing.T) {
	st := &fakeStore{}
	l := New(st)
	ctx := context.Background()
	p := auth.Plan{MonthlyQuota: 100, PeriodStart: period}
	for i := 0; i < 3; i++ {
		l.Record(ctx, "u", p, Render)
	}
	l.Record(ctx, "u", p, CacheHit)
	l.Record(ctx, "u", p, Failure)

	st.failAdd = true
	l.Flush(ctx) // fails: nothing may be lost
	st.failAdd = false
	l.Flush(ctx)
	l.Flush(ctx) // nothing pending: no empty writes

	if len(st.added) != 1 {
		t.Fatalf("want one batched write, got %d", len(st.added))
	}
	if u := st.added[0]; u.Renders != 3 || u.CacheHits != 1 || u.Failures != 1 || u.UserID != "u" {
		t.Fatalf("got %+v", u)
	}
}

func TestSnapshotAddsUnflushedUsageToThePersistedBase(t *testing.T) {
	st := &fakeStore{base: 8}
	l := New(st)
	ctx := context.Background()
	p := auth.Plan{MonthlyQuota: 100, PeriodStart: period}
	l.Record(ctx, "u", p, Render)
	l.Record(ctx, "u", p, CacheHit)
	l.Record(ctx, "u", p, CacheHit)
	l.Record(ctx, "u", p, Failure)
	got, err := l.Snapshot(ctx, "u", p)
	if err != nil || got.Renders != 9 || got.CacheHits != 7 || got.Failures != 3 {
		t.Fatalf("got %+v err %v", got, err)
	}
	l.Flush(ctx) // flushing must not change the totals
	if again, _ := l.Snapshot(ctx, "u", p); again.Renders != 9 || again.CacheHits != 7 || again.Failures != 3 {
		t.Fatalf("after flush %+v", again)
	}
}

func TestRunFlushesWhenItsOwnContextEnds(t *testing.T) {
	st := &fakeStore{}
	l := New(st)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { l.Run(ctx, time.Hour); close(done) }() // only shutdown can flush
	p := auth.Plan{MonthlyQuota: 10, PeriodStart: period}
	// Records made while the server drains (after SIGTERM, before the batcher's own context ends).
	l.Record(context.Background(), "u", p, Render)
	l.Record(context.Background(), "u", p, Render)
	cancel()
	<-done
	st.mu.Lock()
	defer st.mu.Unlock()
	total := 0
	for _, u := range st.added {
		total += u.Renders
	}
	if total != 2 {
		t.Fatalf("flushed %d renders, want 2", total)
	}
}
