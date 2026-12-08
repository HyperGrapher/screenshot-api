// Package limits enforces per-account rate limits (token bucket), concurrency and monthly quota.
// Everything is in memory so Postgres stays off the hot path; usage is flushed in batches.
package limits

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
)

// Usage is a batch of counter increments for one user and billing period.
type Usage struct {
	UserID      string
	PeriodStart time.Time
	Renders     int
	CacheHits   int
	Failures    int
}

// Store persists usage. Load returns the counts already persisted for the period.
type Store interface {
	Load(ctx context.Context, userID string, periodStart time.Time) (Usage, error)
	Add(ctx context.Context, u Usage) error
}

type bucket struct {
	tokens   float64
	last     time.Time
	inflight int
}

type counter struct {
	loaded   bool
	loadedAt time.Time
	base     Usage // persisted in the database when first seen
	local    Usage // counted here since (flushed or not)
	// pending is what Flush still has to write.
	pending Usage
}

// Limits is safe for concurrent use.
type Limits struct {
	store Store
	now   func() time.Time
	// ReloadAfter re-reads a user's persisted usage this long after it was loaded (only once
	// everything counted here is flushed), so an external reset reaches the running process.
	// Zero disables it.
	ReloadAfter time.Duration

	mu       sync.Mutex
	queued   map[string]int
	buckets  map[string]*bucket
	counters map[string]*counter
}

// New returns a Limits backed by store. store may be nil (counts stay in memory).
func New(store Store) *Limits {
	return &Limits{store: store, now: time.Now, queued: map[string]int{}, buckets: map[string]*bucket{}, counters: map[string]*counter{}}
}

// Allow takes one token from the user's bucket. The bucket holds one minute's worth of requests and
// refills continuously, so a burst up to the plan's rate is fine. On refusal it returns how long to wait.
func (l *Limits) Allow(userID string, p auth.Plan) (ok bool, retryAfter time.Duration) {
	if p.RatePerMinute <= 0 {
		return true, 0
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	b := l.buckets[userID]
	capacity := float64(p.RatePerMinute)
	perSecond := capacity / 60
	if b == nil {
		b = &bucket{tokens: capacity, last: now}
		l.buckets[userID] = b
	}
	b.tokens += now.Sub(b.last).Seconds() * perSecond
	if b.tokens > capacity {
		b.tokens = capacity
	}
	b.last = now
	if b.tokens >= 1 {
		b.tokens--
		return true, 0
	}
	wait := time.Duration((1 - b.tokens) / perSecond * float64(time.Second))
	return false, wait
}

// Acquire reserves a concurrent-render slot; call the returned func exactly once when done.
func (l *Limits) Acquire(userID string, p auth.Plan) (release func(), ok bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b := l.buckets[userID]
	if b == nil {
		b = &bucket{tokens: float64(p.RatePerMinute), last: l.now()}
		l.buckets[userID] = b
	}
	if p.MaxConcurrency > 0 && b.inflight >= p.MaxConcurrency {
		return nil, false
	}
	b.inflight++
	var once sync.Once
	return func() {
		once.Do(func() {
			l.mu.Lock()
			b.inflight--
			l.mu.Unlock()
		})
	}, true
}

// asyncQueueFactor bounds the async jobs a user may have accepted and not yet finished, as a
// multiple of their concurrency: every one of them is a goroutine waiting for a slot.
const asyncQueueFactor = 4

// QueueAsync reserves a place for an accepted async job; call the returned func once when the job
// has finished. It refuses beyond 4 x max concurrency queued or running jobs per user.
func (l *Limits) QueueAsync(userID string, p auth.Plan) (release func(), ok bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if p.MaxConcurrency > 0 && l.queued[userID] >= asyncQueueFactor*p.MaxConcurrency {
		return nil, false
	}
	l.queued[userID]++
	var once sync.Once
	return func() {
		once.Do(func() {
			l.mu.Lock()
			if l.queued[userID]--; l.queued[userID] <= 0 {
				delete(l.queued, userID)
			}
			l.mu.Unlock()
		})
	}, true
}

func counterKey(userID string, period time.Time) string {
	return userID + "|" + period.UTC().Format(time.RFC3339)
}

// counterFor returns the user's counter for the plan period, loading the persisted base on first
// use and re-reading it every ReloadAfter once nothing is waiting to be flushed.
func (l *Limits) counterFor(ctx context.Context, userID string, p auth.Plan) (*counter, error) {
	k := counterKey(userID, p.PeriodStart)
	l.mu.Lock()
	c := l.counters[k]
	if c == nil {
		c = &counter{pending: Usage{UserID: userID, PeriodStart: p.PeriodStart}}
		l.counters[k] = c
	}
	stale := c.loaded && l.ReloadAfter > 0 && l.now().Sub(c.loadedAt) > l.ReloadAfter &&
		c.pending.Renders+c.pending.CacheHits+c.pending.Failures == 0
	need := !c.loaded || stale
	l.mu.Unlock()
	if !need || l.store == nil {
		return c, nil
	}
	n, err := l.store.Load(ctx, userID, p.PeriodStart)
	if err != nil {
		if stale {
			return c, nil // keep counting on what is already in memory
		}
		return nil, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	switch {
	case !c.loaded:
		c.loaded, c.base, c.loadedAt = true, n, l.now()
	case c.pending.Renders+c.pending.CacheHits+c.pending.Failures == 0:
		// Everything counted here is in the database, so the database's number is the whole truth.
		c.base, c.local, c.loadedAt = n, Usage{}, l.now()
	}
	return c, nil
}

// QuotaLeft reports whether the user may start another render this period.
func (l *Limits) QuotaLeft(ctx context.Context, userID string, p auth.Plan) (bool, error) {
	if p.MonthlyQuota <= 0 {
		return true, nil
	}
	c, err := l.counterFor(ctx, userID, p)
	if err != nil {
		return false, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return c.base.Renders+c.local.Renders < p.MonthlyQuota, nil
}

// Snapshot returns the user's totals for the plan period (persisted plus not yet flushed).
func (l *Limits) Snapshot(ctx context.Context, userID string, p auth.Plan) (Usage, error) {
	c, err := l.counterFor(ctx, userID, p)
	if err != nil {
		return Usage{}, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return Usage{
		UserID: userID, PeriodStart: p.PeriodStart,
		Renders:   c.base.Renders + c.local.Renders,
		CacheHits: c.base.CacheHits + c.local.CacheHits,
		Failures:  c.base.Failures + c.local.Failures,
	}, nil
}

// Kind of metered outcome.
type Kind int

// Outcomes: only a successful uncached render consumes quota.
const (
	Render Kind = iota
	CacheHit
	Failure
)

// Record counts an outcome. Cache hits and failures never consume quota.
func (l *Limits) Record(ctx context.Context, userID string, p auth.Plan, k Kind) {
	c, err := l.counterFor(ctx, userID, p)
	if err != nil {
		// Quota stays enforceable from memory; the batch still counts the render.
		slog.Warn("usage load failed", "err", err)
		l.mu.Lock()
		c = l.counters[counterKey(userID, p.PeriodStart)]
		l.mu.Unlock()
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	switch k {
	case Render:
		c.local.Renders++
		c.pending.Renders++
	case CacheHit:
		c.local.CacheHits++
		c.pending.CacheHits++
	case Failure:
		c.local.Failures++
		c.pending.Failures++
	}
}

// Flush writes pending increments. Failed writes are kept for the next flush.
func (l *Limits) Flush(ctx context.Context) {
	if l.store == nil {
		return
	}
	l.mu.Lock()
	var batch []*counter
	var sums []Usage
	for _, c := range l.counters {
		// A counter whose first load failed keeps its increments: the base read later will not
		// include them, and writing them now would count them twice.
		if !c.loaded || c.pending.Renders+c.pending.CacheHits+c.pending.Failures == 0 {
			continue
		}
		batch = append(batch, c)
		sums = append(sums, c.pending)
		c.pending.Renders, c.pending.CacheHits, c.pending.Failures = 0, 0, 0
	}
	l.mu.Unlock()
	for i, u := range sums {
		if err := l.store.Add(ctx, u); err != nil {
			slog.Error("usage flush failed; will retry", "err", err)
			l.mu.Lock()
			batch[i].pending.Renders += u.Renders
			batch[i].pending.CacheHits += u.CacheHits
			batch[i].pending.Failures += u.Failures
			l.mu.Unlock()
		}
	}
}

// finalFlushTimeout bounds the last flush at shutdown.
const finalFlushTimeout = 5 * time.Second

// Run flushes every interval until ctx ends, then once more.
func (l *Limits) Run(ctx context.Context, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			// The caller's context is gone; a database that is down must not hang the exit.
			fctx, cancel := context.WithTimeout(context.Background(), finalFlushTimeout)
			l.Flush(fctx)
			cancel()
			return
		case <-t.C:
			l.Flush(ctx)
		}
	}
}
