package webhook

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/async"
)

type memLog struct {
	mu       sync.Mutex
	attempts []Attempt
}

func (m *memLog) Record(_ context.Context, a Attempt) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.attempts = append(m.attempts, a)
	return nil
}

func (m *memLog) Pending(context.Context) ([]Pending, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	latest := map[string]Attempt{}
	for _, a := range m.attempts {
		latest[a.JobID] = a
	}
	var out []Pending
	for id, a := range latest {
		if !a.NextAt.IsZero() {
			out = append(out, Pending{JobID: id, NextN: a.N + 1, At: a.NextAt})
		}
	}
	return out, nil
}

func (m *memLog) all() []Attempt {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]Attempt(nil), m.attempts...)
}

var now0 = time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

// newSender uses a virtual clock: Wait records the requested delay and advances time.
func newSender(log Log, allowPrivate bool) (*Sender, *[]time.Duration) {
	s := New(log, allowPrivate)
	clock := now0
	var waits []time.Duration
	var mu sync.Mutex
	s.Now = func() time.Time { mu.Lock(); defer mu.Unlock(); return clock }
	s.Wait = func(_ context.Context, d time.Duration) error {
		mu.Lock()
		defer mu.Unlock()
		waits = append(waits, d)
		clock = clock.Add(d)
		return nil
	}
	s.Presign = func(_ context.Context, key string) (string, time.Time, error) {
		return "https://bucket.example/" + key + "?sig=x", now0.Add(15 * time.Minute), nil
	}
	return s, &waits
}

func job(url string) async.Job {
	return async.Job{ID: "job-1", Status: async.Succeeded, ResultKey: "renders/u/k.png", WebhookURL: url, FinishedAt: now0}
}

func TestDeliversSignedPayload(t *testing.T) {
	var gotBody []byte
	var gotHdr http.Header
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotBody, _ = io.ReadAll(r.Body)
		gotHdr = r.Header.Clone()
		w.WriteHeader(204)
	}))
	defer srv.Close()
	log := &memLog{}
	s, waits := newSender(log, true)
	s.Notify(job(srv.URL), "whsec")
	s.Drain()

	if len(*waits) != 0 || len(log.all()) != 1 || log.all()[0].Status != 204 || !log.all()[0].NextAt.IsZero() {
		t.Fatalf("waits=%v attempts=%+v", *waits, log.all())
	}
	if want := Sign("whsec", now0, gotBody); gotHdr.Get("X-Signature") != want {
		t.Fatalf("signature %q, want %q", gotHdr.Get("X-Signature"), want)
	}
	if !strings.HasPrefix(gotHdr.Get("X-Signature"), "t=1796644800,v1=") {
		t.Fatalf("header format: %s", gotHdr.Get("X-Signature"))
	}
	var p map[string]any
	if err := json.Unmarshal(gotBody, &p); err != nil {
		t.Fatal(err)
	}
	res, _ := p["result"].(map[string]any)
	if p["event"] != "job.completed" || p["job_id"] != "job-1" || res["url"] != "https://bucket.example/renders/u/k.png?sig=x" {
		t.Fatalf("payload %s", gotBody)
	}
}

func TestFailedJobPayload(t *testing.T) {
	var body []byte
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { body, _ = io.ReadAll(r.Body) }))
	defer srv.Close()
	s, _ := newSender(&memLog{}, true)
	j := job(srv.URL)
	j.Status, j.ErrorCode, j.ResultKey = async.Failed, "navigation_failed", ""
	s.Notify(j, "k")
	s.Drain()
	var p map[string]any
	_ = json.Unmarshal(body, &p)
	e, _ := p["error"].(map[string]any)
	if msg, _ := e["message"].(string); msg == "" {
		t.Fatalf("failure payload has no error.message: %v", p)
	}
	if p["event"] != "job.failed" || e["code"] != "navigation_failed" || p["result"] != nil {
		t.Fatalf("payload %s", body)
	}
}

func TestRetriesWithBackoffThenSucceeds(t *testing.T) {
	var calls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		if calls < 3 {
			w.WriteHeader(500)
			return
		}
		w.WriteHeader(200)
	}))
	defer srv.Close()
	log := &memLog{}
	s, waits := newSender(log, true)
	s.Notify(job(srv.URL), "k")
	s.Drain()

	if calls != 3 {
		t.Fatalf("calls = %d", calls)
	}
	if len(*waits) != 2 || (*waits)[0] != time.Minute || (*waits)[1] != 5*time.Minute {
		t.Fatalf("backoff waits %v", *waits)
	}
	at := log.all()
	if len(at) != 3 || at[0].Status != 500 || at[0].NextAt.IsZero() || at[2].Status != 200 || !at[2].NextAt.IsZero() {
		t.Fatalf("attempt log %+v", at)
	}
	if at[0].N != 1 || at[2].N != 3 {
		t.Fatalf("attempt numbers %+v", at)
	}
}

func TestGivesUpAfterFiveAttemptsAndLogsEach(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) }))
	defer srv.Close()
	log := &memLog{}
	s, waits := newSender(log, true)
	s.Notify(job(srv.URL), "k")
	s.Drain()
	want := []time.Duration{time.Minute, 5 * time.Minute, 30 * time.Minute, 2 * time.Hour}
	if len(*waits) != 4 {
		t.Fatalf("waits %v", *waits)
	}
	for i, w := range want {
		if (*waits)[i] != w {
			t.Fatalf("waits %v, want %v", *waits, want)
		}
	}
	at := log.all()
	if len(at) != 5 || !at[4].NextAt.IsZero() || at[4].Err == "" {
		t.Fatalf("want 5 logged attempts, the last without a retry: %+v", at)
	}
}

func TestRedirectIsAFailureNotFollowed(t *testing.T) {
	var hit bool
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hit = true }))
	defer target.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusFound)
	}))
	defer srv.Close()
	log := &memLog{}
	s, _ := newSender(log, true)
	s.Notify(job(srv.URL), "k")
	s.Drain()
	if hit {
		t.Fatal("redirect was followed")
	}
	if a := log.all()[0]; a.Status != 302 || a.Err == "" {
		t.Fatalf("%+v", a)
	}
}

func TestPrivateDestinationsAreRefused(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hit = true }))
	defer srv.Close()
	log := &memLog{}
	s, _ := newSender(log, false) // production setting
	s.Backoff = nil               // one attempt is enough to see the refusal
	s.Notify(job(srv.URL), "k")
	s.Drain()
	if hit {
		t.Fatal("request reached a loopback receiver")
	}
	if a := log.all()[0]; a.Err != "destination is not a public address" || a.Status != 0 {
		t.Fatalf("%+v", a)
	}
}

func TestResumeContinuesWhereItStopped(t *testing.T) {
	var calls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("X-Webhook-Attempt") != "2" {
			t.Errorf("resumed delivery should be attempt 2, got %s", r.Header.Get("X-Webhook-Attempt"))
		}
	}))
	defer srv.Close()
	log := &memLog{}
	_ = log.Record(context.Background(), Attempt{JobID: "job-1", N: 1, Status: 500, NextAt: now0.Add(time.Minute)})
	s, waits := newSender(log, true)
	s.Resolve = func(context.Context, string) (async.Job, string, error) { return job(srv.URL), "k", nil }
	s.Resume(context.Background())
	s.Drain()
	if calls != 1 || len(*waits) != 1 || (*waits)[0] != time.Minute {
		t.Fatalf("calls=%d waits=%v", calls, *waits)
	}
	if at := log.all(); len(at) != 2 || at[1].N != 2 || at[1].Status != 200 {
		t.Fatalf("%+v", at)
	}
}

func TestDrainReturnsWhenShutdownDuringBackoff(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer srv.Close()
	log := &memLog{}
	s := New(log, true) // the real Wait: the first backoff is a minute
	s.Presign = func(context.Context, string) (string, time.Time, error) { return "https://b/x", now0, nil }
	ctx, cancel := context.WithCancel(context.Background())
	s.Lifecycle = ctx
	s.Notify(job(srv.URL), "sk")
	time.Sleep(200 * time.Millisecond) // first attempt fails, the sender starts waiting
	cancel()
	done := make(chan struct{})
	go func() { s.Drain(); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Drain is still blocked by the retry backoff after shutdown")
	}
	got := log.all()
	if len(got) != 1 || got[0].NextAt.IsZero() {
		t.Fatalf("the failed attempt must be logged with its next_attempt_at so Resume can continue: %+v", got)
	}
}

func TestRetryCarriesFreshPresignedURL(t *testing.T) {
	var mu sync.Mutex
	var bodies []string
	var sigs []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, string(b))
		sigs = append(sigs, r.Header.Get("X-Signature"))
		n := len(bodies)
		mu.Unlock()
		if n == 1 {
			w.WriteHeader(500)
		}
	}))
	defer srv.Close()
	s, _ := newSender(&memLog{}, true)
	calls := 0
	s.Presign = func(context.Context, string) (string, time.Time, error) {
		calls++
		return "https://bucket.example/r.png?sig=" + strings.Repeat("x", calls), now0.Add(15 * time.Minute), nil
	}
	s.Notify(job(srv.URL), "sk")
	s.Drain()
	if len(bodies) != 2 || bodies[0] == bodies[1] {
		t.Fatalf("each attempt must carry its own presigned URL: %v", bodies)
	}
	for i, b := range bodies {
		ts := strings.TrimPrefix(strings.SplitN(sigs[i], ",", 2)[0], "t=")
		unix, _ := strconv.ParseInt(ts, 10, 64)
		if sigs[i] != Sign("sk", time.Unix(unix, 0), []byte(b)) {
			t.Fatalf("signature %d does not verify", i)
		}
	}
}

// The header format is pinned by vectors generated independently (testdata/gen-signing-vectors.mjs).
func TestSignMatchesSharedVectors(t *testing.T) {
	raw, err := os.ReadFile("../../../../testdata/signing-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Secret  string `json:"webhook_secret"`
		Vectors []struct {
			Name   string `json:"name"`
			T      int64  `json:"t"`
			Body   string `json:"body"`
			Header string `json:"header"`
		} `json:"webhook_vectors"`
	}
	if err := json.Unmarshal(raw, &f); err != nil || len(f.Vectors) == 0 {
		t.Fatalf("no webhook vectors: %v", err)
	}
	for _, v := range f.Vectors {
		if got := Sign(f.Secret, time.Unix(v.T, 0), []byte(v.Body)); got != v.Header {
			t.Errorf("%s: got %s want %s", v.Name, got, v.Header)
		}
	}
}
