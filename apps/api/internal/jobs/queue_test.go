package jobs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
)

type fakeRenderer func(ctx context.Context, job Job) (Result, error)

func (f fakeRenderer) Render(ctx context.Context, job Job) (Result, error) { return f(ctx, job) }

func newQ(t *testing.T, r Renderer, conc int) *Queue {
	t.Helper()
	q, err := NewQueue(context.Background(), Config{StoreDir: t.TempDir(), Concurrency: conc, Renderer: r, RetryDelay: 10 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(q.Close)
	return q
}

func job(id string, d time.Duration) Job {
	return Job{ID: id, ObjectKey: "renders/u/" + id + ".png", Options: map[string]any{"url": "https://example.com"}, Deadline: time.Now().Add(d)}
}

func submit(q *Queue, j Job) (Result, error) {
	ctx, cancel := context.WithDeadline(context.Background(), j.Deadline.Add(2*time.Second))
	defer cancel()
	return q.Submit(ctx, j)
}

func TestSubmitReturnsWorkerResult(t *testing.T) {
	q := newQ(t, fakeRenderer(func(_ context.Context, j Job) (Result, error) {
		return Result{Key: j.ObjectKey, Size: 42, Mime: "image/png"}, nil
	}), 2)
	res, err := submit(q, job("a", 5*time.Second))
	if err != nil || res.Size != 42 || res.Key != "renders/u/a.png" {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestRetriesWhileBusyThenSucceeds(t *testing.T) {
	var n atomic.Int32
	q := newQ(t, fakeRenderer(func(context.Context, Job) (Result, error) {
		if n.Add(1) < 4 {
			return Result{}, ErrBusy
		}
		return Result{Key: "k"}, nil
	}), 1)
	if _, err := submit(q, job("b", 5*time.Second)); err != nil || n.Load() != 4 {
		t.Fatalf("err=%v attempts=%d", err, n.Load())
	}
}

func TestTerminalErrorKeepsCode(t *testing.T) {
	q := newQ(t, fakeRenderer(func(context.Context, Job) (Result, error) {
		return Result{}, &RenderError{Code: "blocked_destination", Message: "nope"}
	}), 1)
	_, err := submit(q, job("c", 5*time.Second))
	var re *RenderError
	if !errors.As(err, &re) || re.Code != "blocked_destination" {
		t.Fatalf("got %v", err)
	}
}

func TestBusyUntilDeadlineIsCapacityExceeded(t *testing.T) {
	q := newQ(t, fakeRenderer(func(context.Context, Job) (Result, error) { return Result{}, ErrBusy }), 1)
	_, err := submit(q, job("d", 200*time.Millisecond))
	var re *RenderError
	if !errors.As(err, &re) || re.Code != "render_capacity_exceeded" {
		t.Fatalf("got %v", err)
	}
}

func TestSlowRenderHitsDeadlineAsTimeout(t *testing.T) {
	q := newQ(t, fakeRenderer(func(ctx context.Context, _ Job) (Result, error) {
		<-ctx.Done()
		return Result{}, ctx.Err()
	}), 1)
	_, err := submit(q, job("e", 200*time.Millisecond))
	var re *RenderError
	if !errors.As(err, &re) || re.Code != "render_timeout" {
		t.Fatalf("got %v", err)
	}
}

func TestConcurrencyIsBounded(t *testing.T) {
	var cur, peak atomic.Int32
	q := newQ(t, fakeRenderer(func(context.Context, Job) (Result, error) {
		c := cur.Add(1)
		for p := peak.Load(); c > p && !peak.CompareAndSwap(p, c); p = peak.Load() {
		}
		time.Sleep(50 * time.Millisecond)
		cur.Add(-1)
		return Result{Key: "k"}, nil
	}), 2)
	done := make(chan error, 6)
	for i := range 6 {
		go func() { _, err := submit(q, job(string(rune('f'+i)), 10*time.Second)); done <- err }()
	}
	for range 6 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if peak.Load() > 2 {
		t.Fatalf("peak concurrency %d exceeds 2", peak.Load())
	}
}

func TestHTTPRenderer(t *testing.T) {
	var status atomic.Int32
	status.Store(200)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/render" || r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch status.Load() {
		case 429:
			w.WriteHeader(429)
		case 422:
			w.WriteHeader(422)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "navigation_failed", "message": "dns"}})
		default:
			_ = json.NewEncoder(w).Encode(Result{Key: "renders/u/x.png", Size: 7, Mime: "image/png"})
		}
	}))
	defer srv.Close()
	r := &HTTPRenderer{BaseURL: srv.URL, Token: "tok"}
	ctx := context.Background()

	if res, err := r.Render(ctx, job("x", time.Minute)); err != nil || res.Size != 7 {
		t.Fatalf("%+v %v", res, err)
	}
	status.Store(429)
	if _, err := r.Render(ctx, job("x", time.Minute)); !errors.Is(err, ErrBusy) {
		t.Fatalf("want ErrBusy, got %v", err)
	}
	status.Store(422)
	var re *RenderError
	if _, err := r.Render(ctx, job("x", time.Minute)); !errors.As(err, &re) || re.Code != "navigation_failed" {
		t.Fatalf("got %v", err)
	}
	bad := &HTTPRenderer{BaseURL: srv.URL, Token: "wrong"}
	if _, err := bad.Render(ctx, job("x", time.Minute)); !errors.As(err, &re) || re.Code != "internal_error" {
		t.Fatalf("a rejected token must not be retried forever: %v", err)
	}
}

func TestReady(t *testing.T) {
	q := newQ(t, fakeRenderer(func(context.Context, Job) (Result, error) { return Result{}, nil }), 1)
	if !q.Ready() {
		t.Fatal("a started queue must report ready")
	}
	q.Close()
	if q.Ready() {
		t.Fatal("a closed queue must not report ready")
	}
}

func TestLargeInlineInputSurvivesTheQueue(t *testing.T) {
	big := strings.Repeat("x", 3<<20) // above NATS's 1 MiB default payload limit
	var got atomic.Int64
	q := newQ(t, fakeRenderer(func(_ context.Context, j Job) (Result, error) {
		got.Store(int64(len(j.Options["html"].(string))))
		return Result{Key: "k"}, nil
	}), 1)
	j := job("big", 10*time.Second)
	j.Options = map[string]any{"html": big}
	if _, err := submit(q, j); err != nil {
		t.Fatal(err)
	}
	if got.Load() != int64(len(big)) {
		t.Fatalf("worker saw %d bytes, want %d", got.Load(), len(big))
	}
}

func TestResetConnectionRetriesAreCapped(t *testing.T) {
	var n atomic.Int32
	q := newQ(t, fakeRenderer(func(context.Context, Job) (Result, error) {
		n.Add(1)
		return Result{}, fmt.Errorf("%w: reset", ErrConnectionLost)
	}), 1)
	_, err := submit(q, job("crash", 10*time.Second))
	var re *RenderError
	if !errors.As(err, &re) || re.Code != "internal_error" {
		t.Fatalf("got %v", err)
	}
	if n.Load() != maxConnectionLosses {
		t.Fatalf("attempts = %d, want %d", n.Load(), maxConnectionLosses)
	}
}

func TestLargeHTMLJobFitsPayload(t *testing.T) {
	// 2 Mi `<` characters: 12.6 MB when HTML-escaped, 2 MiB as sent.
	big := strings.Repeat("<", 2<<20)
	var got atomic.Int64
	q := newQ(t, fakeRenderer(func(_ context.Context, j Job) (Result, error) {
		got.Store(int64(len(j.Options["html"].(string))))
		return Result{Key: "k"}, nil
	}), 1)
	j := job("lt", 10*time.Second)
	j.Options = map[string]any{"html": big}
	if _, err := submit(q, j); err != nil {
		t.Fatal(err)
	}
	if got.Load() != int64(len(big)) {
		t.Fatalf("worker saw %d, want %d", got.Load(), len(big))
	}
}

func TestOversizedJobIsRejectedAsInvalid(t *testing.T) {
	q := newQ(t, fakeRenderer(func(context.Context, Job) (Result, error) { return Result{Key: "k"}, nil }), 1)
	j := job("huge", 10*time.Second)
	j.Options = map[string]any{"html": strings.Repeat("x", maxPayload)}
	_, err := submit(q, j)
	var re *RenderError
	if !errors.As(err, &re) || re.Code != "invalid_options" {
		t.Fatalf("got %v, want invalid_options", err)
	}
}

func TestJobWithNoWaiterIsNotRendered(t *testing.T) {
	var n atomic.Int32
	q := newQ(t, fakeRenderer(func(context.Context, Job) (Result, error) {
		n.Add(1)
		return Result{Key: "k"}, nil
	}), 1)
	// Publish straight to the stream, as a message left over from before a restart would be.
	data, _ := encodeJob(job("orphan", 10*time.Second))
	if _, err := q.js.PublishMsg(context.Background(), &nats.Msg{Subject: subject, Data: data, Header: nats.Header{}}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(500 * time.Millisecond)
	if n.Load() != 0 {
		t.Fatalf("renderer called %d times for a job nobody waits for", n.Load())
	}
}
