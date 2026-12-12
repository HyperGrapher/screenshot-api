package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/async"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/jobs"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/limits"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/reqlog"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/signing"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/storage"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/userstore"
)

type fakeKeys map[string]auth.Key

func (f fakeKeys) Lookup(_ context.Context, ak string) (auth.Key, error) {
	if k, ok := f[ak]; ok {
		return k, nil
	}
	return auth.Key{}, auth.ErrNotFound
}

type memStore struct {
	mu      sync.Mutex
	objects map[string][]byte
	info    map[string]storage.Info
}

func newMem() *memStore {
	return &memStore{objects: map[string][]byte{}, info: map[string]storage.Info{}}
}

func (m *memStore) put(key string, data []byte, created time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.objects[key] = data
	m.info[key] = storage.Info{Size: int64(len(data)), ContentType: "image/png", CreatedAt: created}
}

func (m *memStore) Head(_ context.Context, key string) (storage.Info, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if i, ok := m.info[key]; ok {
		return i, nil
	}
	return storage.Info{}, storage.ErrNotFound
}

func (m *memStore) Get(_ context.Context, key string) (io.ReadCloser, storage.Info, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.objects[key]
	if !ok {
		return nil, storage.Info{}, storage.ErrNotFound
	}
	return io.NopCloser(bytes.NewReader(d)), m.info[key], nil
}

func (m *memStore) Presign(_ context.Context, key string, _ time.Duration) (string, error) {
	return "https://bucket.example/" + key + "?sig=x", nil
}

// fakeJobs "renders" by writing a PNG-ish payload to the store, like the worker would.
type fakeJobs struct {
	store *memStore
	calls atomic.Int32
	delay time.Duration
	// budgeted makes Submit fail with render_timeout when delay exceeds the job's deadline.
	budgeted bool
	err      error
	last     atomic.Pointer[jobs.Job]
}

func (f *fakeJobs) Submit(_ context.Context, j jobs.Job) (jobs.Result, error) {
	f.calls.Add(1)
	f.last.Store(&j)
	if f.budgeted {
		// Honour the job's own deadline like the real dispatcher.
		if wait := time.Until(j.Deadline); wait < f.delay {
			time.Sleep(wait)
			return jobs.Result{}, &jobs.RenderError{Code: "render_timeout", Message: "render deadline exceeded"}
		}
	}
	time.Sleep(f.delay)
	if f.err != nil {
		return jobs.Result{}, f.err
	}
	data := []byte("\x89PNG-fake-" + j.ID)
	f.store.put(j.ObjectKey, data, time.Now())
	return jobs.Result{Key: j.ObjectKey, Size: int64(len(data)), Mime: "image/png"}, nil
}

func setup(t *testing.T) (http.Handler, *memStore, *fakeJobs) {
	t.Helper()
	store := newMem()
	fj := &fakeJobs{store: store}
	h := New(Deps{
		Keys:  fakeKeys{"ak_demo": {ID: "k1", UserID: "u1", Secret: "sk_demo"}},
		Store: store, Jobs: fj, CacheTTL: time.Hour, PresignTTL: 15 * time.Minute,
	})
	return h, store, fj
}

func get(h http.Handler, path string, hdr ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func errCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var b struct {
		Error struct {
			Code      string `json:"code"`
			RequestID string `json:"request_id"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &b); err != nil || b.Error.RequestID == "" {
		t.Fatalf("bad error body %q: %v", rec.Body.String(), err)
	}
	return b.Error.Code
}

func TestHealth(t *testing.T) {
	h, _, _ := setup(t)
	if rec := get(h, "/healthz"); rec.Code != 200 {
		t.Fatalf("healthz %d", rec.Code)
	}
	if rec := get(h, "/readyz"); rec.Code != 200 {
		t.Fatalf("readyz %d", rec.Code)
	}
	notReady := New(Deps{Ready: func() bool { return false }})
	if rec := get(notReady, "/readyz"); rec.Code != 503 {
		t.Fatalf("want 503 when not ready, got %d", rec.Code)
	}
}

func TestAuth(t *testing.T) {
	h, _, fj := setup(t)
	if rec := get(h, "/v1/take?url=https://example.com"); rec.Code != 401 || errCode(t, rec) != "missing_access_key" {
		t.Fatalf("missing: %d %s", rec.Code, rec.Body)
	}
	if rec := get(h, "/v1/take?url=https://example.com", "X-Access-Key", "nope"); rec.Code != 401 || errCode(t, rec) != "invalid_access_key" {
		t.Fatalf("invalid: %d %s", rec.Code, rec.Body)
	}
	if fj.calls.Load() != 0 {
		t.Fatal("unauthenticated requests must not reach the queue")
	}
	if rec := get(h, "/v1/take?url=https://example.com", "X-Access-Key", "ak_demo"); rec.Code != 200 {
		t.Fatalf("header auth: %d %s", rec.Code, rec.Body)
	}
	if rec := get(h, "/v1/take?url=https://example.com&access_key=ak_demo"); rec.Code != 403 || errCode(t, rec) != "invalid_signature" {
		t.Fatalf("an unsigned query-string key must be refused: %d %s", rec.Code, rec.Body)
	}
}

func TestInvalidOptionsListFields(t *testing.T) {
	h, _, fj := setup(t)
	rec := get(h, "/v1/take?url=file:///etc/passwd&viewport_width=99999", "X-Access-Key", "ak_demo")
	if rec.Code != 400 || errCode(t, rec) != "invalid_options" {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if !strings.Contains(rec.Body.String(), "viewport_width") || !strings.Contains(rec.Body.String(), "url") {
		t.Fatalf("details should name both fields: %s", rec.Body)
	}
	if fj.calls.Load() != 0 {
		t.Fatal("invalid options must not reach the queue")
	}
}

func TestMissThenHit(t *testing.T) {
	h, _, fj := setup(t)
	first := get(h, "/v1/take?url=https://example.com", "X-Access-Key", "ak_demo")
	if first.Code != 200 || first.Header().Get("X-Cache") != "MISS" || first.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("miss: %d %v", first.Code, first.Header())
	}
	if !strings.HasPrefix(first.Body.String(), "\x89PNG") || first.Header().Get("X-Request-Id") == "" {
		t.Fatalf("body/headers: %q", first.Body.String())
	}
	job := fj.last.Load()
	if !strings.HasPrefix(job.ObjectKey, "renders/u1/") || !strings.HasSuffix(job.ObjectKey, ".png") {
		t.Fatalf("object key %q", job.ObjectKey)
	}
	if job.TTLSeconds != 3600 || time.Until(job.Deadline) > 31*time.Second {
		t.Fatalf("job %+v", job)
	}
	second := get(h, "/v1/take?url=https://example.com&format=png&response_type=binary", "X-Access-Key", "ak_demo")
	if second.Header().Get("X-Cache") != "HIT" || fj.calls.Load() != 1 || second.Body.String() != first.Body.String() {
		t.Fatalf("hit: %v calls=%d", second.Header(), fj.calls.Load())
	}
}

func TestStaleCacheRenders(t *testing.T) {
	h, store, fj := setup(t)
	get(h, "/v1/take?url=https://example.com", "X-Access-Key", "ak_demo")
	key := fj.last.Load().ObjectKey
	store.put(key, []byte("old"), time.Now().Add(-2*time.Hour)) // older than the 1h TTL
	rec := get(h, "/v1/take?url=https://example.com", "X-Access-Key", "ak_demo")
	if rec.Header().Get("X-Cache") != "MISS" || fj.calls.Load() != 2 {
		t.Fatalf("stale object must re-render: %v calls=%d", rec.Header(), fj.calls.Load())
	}
}

func TestCacheIsPerAccount(t *testing.T) {
	store := newMem()
	fj := &fakeJobs{store: store}
	h := New(Deps{
		Keys:  fakeKeys{"a": {UserID: "u1"}, "b": {UserID: "u2"}},
		Store: store, Jobs: fj, CacheTTL: time.Hour,
	})
	get(h, "/v1/take?url=https://example.com", "X-Access-Key", "a")
	get(h, "/v1/take?url=https://example.com", "X-Access-Key", "b")
	if fj.calls.Load() != 2 {
		t.Fatalf("accounts must not share cache entries, got %d renders", fj.calls.Load())
	}
}

func TestSingleflightSharesOneRender(t *testing.T) {
	h, _, fj := setup(t)
	fj.delay = 150 * time.Millisecond
	var wg sync.WaitGroup
	recs := make(chan *httptest.ResponseRecorder, 20)
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			recs <- get(h, "/v1/take?url=https://example.com", "X-Access-Key", "ak_demo")
		}()
	}
	wg.Wait()
	close(recs)
	misses := 0
	for rec := range recs {
		if rec.Code != 200 {
			t.Fatalf("got %d", rec.Code)
		}
		if rec.Header().Get("X-Cache") == "MISS" {
			misses++
		}
	}
	if fj.calls.Load() != 1 {
		t.Fatalf("want 1 render for 20 identical requests, got %d", fj.calls.Load())
	}
	if misses != 1 {
		t.Fatalf("exactly one request (the one that rendered) should be a MISS, got %d", misses)
	}
}

func TestFollowerWithLongerTimeoutIsNotFailedByShortLeader(t *testing.T) {
	h, _, fj := setup(t)
	fj.budgeted = true
	fj.delay = 1500 * time.Millisecond // longer than the leader's 1 s budget, shorter than the follower's
	leader := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		leader <- get(h, "/v1/take?url=https://example.com&timeout=1", "X-Access-Key", "ak_demo")
	}()
	time.Sleep(50 * time.Millisecond)
	rec := get(h, "/v1/take?url=https://example.com&timeout=30", "X-Access-Key", "ak_demo")
	if rec.Code != 200 {
		t.Fatalf("follower got %d: %s", rec.Code, rec.Body.String())
	}
	if l := <-leader; l.Code != 503 {
		t.Fatalf("the short leader should time out, got %d", l.Code)
	}
}

func TestFollowerReturnsAtItsOwnDeadline(t *testing.T) {
	h, _, fj := setup(t)
	fj.delay = 3 * time.Second
	go get(h, "/v1/take?url=https://example.com&timeout=30", "X-Access-Key", "ak_demo")
	time.Sleep(50 * time.Millisecond)
	began := time.Now()
	rec := get(h, "/v1/take?url=https://example.com&timeout=1", "X-Access-Key", "ak_demo")
	if rec.Code != 503 {
		t.Fatalf("want 503 render_timeout, got %d: %s", rec.Code, rec.Body.String())
	}
	if d := time.Since(began); d > 2*time.Second {
		t.Fatalf("follower waited %s, longer than its own 1s budget", d)
	}
}

func TestRenderErrorsMapToHTTP(t *testing.T) {
	cases := []struct {
		code   string
		status int
		retry  bool
	}{
		{"blocked_destination", 422, false},
		{"navigation_failed", 422, false},
		{"selector_not_found", 422, false},
		{"render_timeout", 503, true},
		{"render_capacity_exceeded", 503, true},
	}
	for _, c := range cases {
		t.Run(c.code, func(t *testing.T) {
			h, _, fj := setup(t)
			fj.err = &jobs.RenderError{Code: c.code, Message: "x"}
			rec := get(h, "/v1/take?url=https://example.com", "X-Access-Key", "ak_demo")
			if rec.Code != c.status || errCode(t, rec) != c.code {
				t.Fatalf("%d %s", rec.Code, rec.Body)
			}
			if (rec.Header().Get("Retry-After") != "") != c.retry {
				t.Fatalf("Retry-After = %q", rec.Header().Get("Retry-After"))
			}
		})
	}
	h, _, fj := setup(t)
	fj.err = &jobs.RenderError{Code: "made_up", Message: "x"}
	if rec := get(h, "/v1/take?url=https://example.com", "X-Access-Key", "ak_demo"); rec.Code != 500 || errCode(t, rec) != "internal_error" {
		t.Fatalf("unknown worker codes must become internal_error: %d %s", rec.Code, rec.Body)
	}
}

func TestResponseTypes(t *testing.T) {
	h, _, _ := setup(t)
	rec := get(h, "/v1/take?url=https://example.com&response_type=json", "X-Access-Key", "ak_demo")
	var body struct {
		URL         string `json:"url"`
		ContentType string `json:"content_type"`
		ExpiresAt   string `json:"expires_at"`
	}
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &body) != nil || !strings.HasPrefix(body.URL, "https://bucket.example/renders/u1/") || body.ContentType != "image/png" || body.ExpiresAt == "" {
		t.Fatalf("json: %d %s", rec.Code, rec.Body)
	}
	rec = get(h, "/v1/take?url=https://example.com&response_type=redirect", "X-Access-Key", "ak_demo")
	if rec.Code != http.StatusFound || !strings.HasPrefix(rec.Header().Get("Location"), "https://bucket.example/renders/u1/") {
		t.Fatalf("redirect: %d %v", rec.Code, rec.Header())
	}
}

func post(h http.Handler, path, body string, hdr ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestPostRendersHTMLAndPassesObjectOptions(t *testing.T) {
	h, _, fj := setup(t)
	rec := post(h, "/v1/take", `{"html":"<h1>hi</h1>","format":"pdf","headers":{"X-A":"1"},"cookies":[{"name":"a","value":"b","domain":"example.com"}]}`, "X-Access-Key", "ak_demo")
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	job := fj.last.Load()
	if !strings.HasSuffix(job.ObjectKey, ".pdf") || job.Options["html"] != "<h1>hi</h1>" {
		t.Fatalf("job %+v", job)
	}
	if _, ok := job.Options["headers"].(map[string]any); !ok {
		t.Fatalf("headers must reach the worker as an object: %#v", job.Options["headers"])
	}
	if _, ok := job.Options["url"]; ok {
		t.Fatal("no url was sent")
	}
}

func TestPostAuthAndBodyErrors(t *testing.T) {
	h, _, fj := setup(t)
	if rec := post(h, "/v1/take", `{"html":"x"}`); rec.Code != 401 || errCode(t, rec) != "missing_access_key" {
		t.Fatalf("no key: %d %s", rec.Code, rec.Body)
	}
	for name, body := range map[string]string{
		"not json":      `{nope`,
		"array":         `[1]`,
		"null":          `null`,
		"both inputs":   `{"html":"x","url":"https://example.com"}`,
		"unknown field": `{"html":"x","nope":1}`,
	} {
		rec := post(h, "/v1/take", body, "X-Access-Key", "ak_demo")
		if rec.Code != 400 || errCode(t, rec) != "invalid_options" {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
	huge := `{"html":"` + strings.Repeat("a", 7<<20) + `"}`
	if rec := post(h, "/v1/take", huge, "X-Access-Key", "ak_demo"); rec.Code != 400 || !strings.Contains(rec.Body.String(), "too large") {
		t.Fatalf("oversized body: %d %.200s", rec.Code, rec.Body)
	}
	if fj.calls.Load() != 0 {
		t.Fatal("rejected requests must not reach the queue")
	}
}

func TestPostAndGetShareCacheEntries(t *testing.T) {
	h, _, fj := setup(t)
	get(h, "/v1/take?url=https://example.com&selector=%23a", "X-Access-Key", "ak_demo")
	rec := post(h, "/v1/take", `{"url":"https://example.com","selector":"#a"}`, "X-Access-Key", "ak_demo")
	if rec.Header().Get("X-Cache") != "HIT" || fj.calls.Load() != 1 {
		t.Fatalf("equivalent GET and POST must share one render: %v calls=%d", rec.Header(), fj.calls.Load())
	}
}

func signedPath(secret string, params url.Values) string {
	params.Set("signature", signing.Sign(secret, params))
	return "/v1/take?" + params.Encode()
}

func TestSignedURLs(t *testing.T) {
	h, _, fj := setup(t)
	base := func() url.Values {
		return url.Values{"url": {"https://example.com"}, "access_key": {"ak_demo"}}
	}

	if rec := get(h, signedPath("sk_demo", base())); rec.Code != 200 {
		t.Fatalf("valid signature: %d %s", rec.Code, rec.Body)
	}
	if fj.calls.Load() != 1 {
		t.Fatal("expected one render")
	}

	cases := map[string]struct {
		path string
		code string
		want int
	}{
		"wrong secret":                 {signedPath("nope", base()), "invalid_signature", 403},
		"tampered":                     {strings.Replace(signedPath("sk_demo", base()), "example.com", "evil.example", 1), "invalid_signature", 403},
		"expired":                      {signedPath("sk_demo", func() url.Values { v := base(); v.Set("expires", "1"); return v }()), "signature_expired", 403},
		"bad expires":                  {signedPath("sk_demo", func() url.Values { v := base(); v.Set("expires", "soon"); return v }()), "signature_expired", 403},
		"signature without access_key": {"/v1/take?url=https%3A%2F%2Fexample.com&signature=ab", "missing_access_key", 401},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			rec := get(h, c.path)
			if rec.Code != c.want || errCode(t, rec) != c.code {
				t.Fatalf("got %d %s", rec.Code, rec.Body)
			}
		})
	}

	future := base()
	future.Set("expires", strconv.FormatInt(time.Now().Add(time.Hour).Unix(), 10))
	if rec := get(h, signedPath("sk_demo", future)); rec.Code != 200 {
		t.Fatalf("unexpired: %d %s", rec.Code, rec.Body)
	}
	// A signature for one key must not unlock another key via the header.
	rec := get(h, signedPath("sk_demo", base()), "X-Access-Key", "ak_other")
	if rec.Code != 403 {
		t.Fatalf("header/query key mismatch: %d", rec.Code)
	}
}

func limitedSetup(t *testing.T, plan auth.Plan) (http.Handler, *fakeJobs) {
	t.Helper()
	store := newMem()
	fj := &fakeJobs{store: store}
	h := New(Deps{
		Keys:  fakeKeys{"ak_demo": {ID: "k1", UserID: "u1", Secret: "sk_demo", Plan: plan}},
		Store: store, Jobs: fj, CacheTTL: time.Hour, PresignTTL: time.Minute,
		Limits: limits.New(nil),
	})
	return h, fj
}

func TestRateLimit(t *testing.T) {
	h, _ := limitedSetup(t, auth.Plan{RatePerMinute: 2})
	for i := 0; i < 2; i++ {
		if rec := get(h, "/v1/take?url=https%3A%2F%2Fexample.com", "X-Access-Key", "ak_demo"); rec.Code != 200 {
			t.Fatalf("request %d: %d", i, rec.Code)
		}
	}
	rec := get(h, "/v1/take?url=https%3A%2F%2Fexample.com", "X-Access-Key", "ak_demo")
	if rec.Code != 429 || errCode(t, rec) != "rate_limited" {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
	if n, err := strconv.Atoi(rec.Header().Get("Retry-After")); err != nil || n < 1 || n > 60 {
		t.Fatalf("Retry-After %q", rec.Header().Get("Retry-After"))
	}
}

func TestQuotaOnlyCountsUncachedRenders(t *testing.T) {
	now := time.Now()
	h, fj := limitedSetup(t, auth.Plan{
		MonthlyQuota: 2, PeriodStart: now.Add(-24 * time.Hour), PeriodEnd: now.Add(48 * time.Hour),
	})
	call := func(u string) *httptest.ResponseRecorder {
		return get(h, "/v1/take?url="+url.QueryEscape(u), "X-Access-Key", "ak_demo")
	}
	if call("https://a.example").Code != 200 || call("https://a.example").Code != 200 { // second is a cache hit
		t.Fatal("first two requests should succeed")
	}
	if call("https://b.example").Code != 200 { // second real render: quota now 2/2
		t.Fatal("second distinct render should succeed")
	}
	rec := call("https://c.example")
	if rec.Code != 429 || errCode(t, rec) != "quota_exceeded" {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
	if n, _ := strconv.Atoi(rec.Header().Get("Retry-After")); n < 47*3600 || n > 48*3600+5 {
		t.Fatalf("Retry-After should point at the period end, got %d", n)
	}
	if fj.calls.Load() != 2 {
		t.Fatalf("renders = %d, want 2", fj.calls.Load())
	}
}

func TestConcurrencyLimit(t *testing.T) {
	h, fj := limitedSetup(t, auth.Plan{MaxConcurrency: 1})
	fj.delay = 300 * time.Millisecond
	done := make(chan int)
	go func() { done <- get(h, "/v1/take?url=https%3A%2F%2Fa.example", "X-Access-Key", "ak_demo").Code }()
	time.Sleep(100 * time.Millisecond)
	rec := get(h, "/v1/take?url=https%3A%2F%2Fb.example", "X-Access-Key", "ak_demo")
	if rec.Code != 429 || errCode(t, rec) != "rate_limited" {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
	if code := <-done; code != 200 {
		t.Fatalf("first request: %d", code)
	}
}

func TestCacheAndCacheTTLOptions(t *testing.T) {
	h, store, fj := setup(t)
	const base = "/v1/take?url=https%3A%2F%2Fexample.com"
	if rec := get(h, base, "X-Access-Key", "ak_demo"); rec.Header().Get("X-Cache") != "MISS" {
		t.Fatal("first request should miss")
	}
	if rec := get(h, base, "X-Access-Key", "ak_demo"); rec.Header().Get("X-Cache") != "HIT" {
		t.Fatal("second request should hit")
	}
	// cache=false renders again even though a fresh object exists, and the cache key is unchanged.
	if rec := get(h, base+"&cache=false", "X-Access-Key", "ak_demo"); rec.Header().Get("X-Cache") != "MISS" {
		t.Fatalf("cache=false should re-render, got %q", rec.Header().Get("X-Cache"))
	}
	if fj.calls.Load() != 2 {
		t.Fatalf("renders = %d, want 2", fj.calls.Load())
	}
	if len(store.objects) != 1 {
		t.Fatalf("cache=false must overwrite the same object, got %d objects", len(store.objects))
	}
	// cache_ttl is the age the caller accepts: age the object, then compare 60 s against a long TTL.
	for k := range store.info {
		i := store.info[k]
		i.CreatedAt = time.Now().Add(-10 * time.Minute)
		store.info[k] = i
	}
	if rec := get(h, base+"&cache_ttl=60", "X-Access-Key", "ak_demo"); rec.Header().Get("X-Cache") != "MISS" {
		t.Fatal("10-minute-old object is stale for cache_ttl=60")
	}
	if got := fj.last.Load().TTLSeconds; got != 60 {
		t.Fatalf("worker should store ttl 60, got %d", got)
	}
	if rec := get(h, base+"&cache_ttl=3600", "X-Access-Key", "ak_demo"); rec.Header().Get("X-Cache") != "HIT" {
		t.Fatal("fresh render is within a 1 h cache_ttl")
	}
	if rec := get(h, base+"&cache_ttl=5", "X-Access-Key", "ak_demo"); rec.Code != 400 {
		t.Fatalf("cache_ttl below 60 must be rejected, got %d", rec.Code)
	}
}

// ---- async jobs ----

type memJobs struct {
	mu   sync.Mutex
	jobs map[string]*async.Job
	n    int
}

func newMemJobs() *memJobs { return &memJobs{jobs: map[string]*async.Job{}} }

func (m *memJobs) Create(_ context.Context, j async.Job) (async.Job, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.n++
	j.ID, j.Status, j.CreatedAt = fmt.Sprintf("job-%d", m.n), async.Queued, time.Now()
	c := j
	m.jobs[j.ID] = &c
	return j, nil
}

func (m *memJobs) Update(_ context.Context, id, status, result, code string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	j := m.jobs[id]
	j.Status = status
	if result != "" {
		j.ResultKey = result
	}
	if code != "" {
		j.ErrorCode = code
	}
	if status == async.Succeeded || status == async.Failed {
		j.FinishedAt = time.Now()
	}
	return nil
}

func (m *memJobs) Get(_ context.Context, id, userID string) (async.Job, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if j, ok := m.jobs[id]; ok && j.UserID == userID {
		return *j, nil
	}
	return async.Job{}, async.ErrNotFound
}

func (m *memJobs) Scrub(_ context.Context, id string, keep map[string]any) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.jobs[id].Options = keep
	return nil
}

// FailStale fails queued/running jobs created before staleBefore (zero value: none).
func (m *memJobs) FailStale(context.Context) ([]async.Job, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []async.Job
	for _, j := range m.jobs {
		if (j.Status == async.Queued || j.Status == async.Running) && j.CreatedAt.Before(time.Now().Add(-time.Hour)) {
			j.Status, j.ErrorCode, j.FinishedAt, j.Options = async.Failed, "render_timeout", time.Now(), map[string]any{}
			out = append(out, *j)
		}
	}
	return out, nil
}

func (m *memJobs) Unfinished(context.Context) ([]async.Job, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []async.Job
	for _, j := range m.jobs {
		if j.Status == async.Queued || j.Status == async.Running {
			out = append(out, *j)
		}
	}
	return out, nil
}

type notified struct {
	job    async.Job
	secret string
}
type fakeNotifier struct {
	mu  sync.Mutex
	got []notified
}

func (f *fakeNotifier) Notify(j async.Job, secret string) {
	f.mu.Lock()
	f.got = append(f.got, notified{j, secret})
	f.mu.Unlock()
}

func asyncSetup(t *testing.T) (*API, *memJobs, *fakeJobs, *fakeNotifier) {
	t.Helper()
	store := newMem()
	fj := &fakeJobs{store: store}
	mj, nt := newMemJobs(), &fakeNotifier{}
	api := NewAPI(Deps{
		Keys: fakeKeys{
			"ak_demo":  {ID: "k1", UserID: "u1", Secret: "sk_demo"},
			"ak_other": {ID: "k2", UserID: "u2", Secret: "sk_other"},
		},
		Store: store, Jobs: fj, CacheTTL: time.Hour, PresignTTL: time.Minute,
		Limits: limits.New(nil), Async: mj, Webhooks: nt,
		KeyByID: func(_ context.Context, id string) (auth.Key, error) {
			return auth.Key{ID: id, UserID: "u1", Secret: "sk_demo"}, nil
		},
	})
	return api, mj, fj, nt
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func jobBody(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var b map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &b); err != nil {
		t.Fatalf("bad json %q", rec.Body.String())
	}
	return b
}

func TestAsyncJobLifecycle(t *testing.T) {
	api, _, fj, nt := asyncSetup(t)
	fj.delay = 50 * time.Millisecond
	rec := get(api, "/v1/take?url=https%3A%2F%2Fexample.com&async=true&webhook_url=https%3A%2F%2Fhooks.example%2Fx", "X-Access-Key", "ak_demo")
	if rec.Code != 202 {
		t.Fatalf("want 202, got %d %s", rec.Code, rec.Body)
	}
	b := jobBody(t, rec)
	id, _ := b["job_id"].(string)
	if id == "" || b["status"] != "queued" || b["status_url"] != "/v1/jobs/"+id {
		t.Fatalf("bad accept body %v", b)
	}

	waitFor(t, "job to succeed", func() bool {
		return jobBody(t, get(api, "/v1/jobs/"+id, "X-Access-Key", "ak_demo"))["status"] == "succeeded"
	})
	done := jobBody(t, get(api, "/v1/jobs/"+id, "X-Access-Key", "ak_demo"))
	res, _ := done["result"].(map[string]any)
	if res == nil || res["url"] == "" || done["finished_at"] == nil {
		t.Fatalf("succeeded job needs a result url and finished_at: %v", done)
	}

	waitFor(t, "webhook", func() bool { nt.mu.Lock(); defer nt.mu.Unlock(); return len(nt.got) == 1 })
	if n := nt.got[0]; n.job.ID != id || n.job.Status != async.Succeeded || n.secret != "sk_demo" || n.job.WebhookURL != "https://hooks.example/x" {
		t.Fatalf("webhook got %+v", n)
	}

	// Another account must not see the job.
	if rec := get(api, "/v1/jobs/"+id, "X-Access-Key", "ak_other"); rec.Code != 404 || errCode(t, rec) != "job_not_found" {
		t.Fatalf("cross-account read: %d %s", rec.Code, rec.Body)
	}
	if rec := get(api, "/v1/jobs/nope", "X-Access-Key", "ak_demo"); rec.Code != 404 {
		t.Fatalf("unknown job: %d", rec.Code)
	}
	if rec := get(api, "/v1/jobs/"+id); rec.Code != 401 {
		t.Fatalf("unauthenticated: %d", rec.Code)
	}
}

func TestAsyncFailureIsReported(t *testing.T) {
	api, _, fj, nt := asyncSetup(t)
	fj.err = &jobs.RenderError{Code: "navigation_failed", Message: "boom"}
	rec := get(api, "/v1/take?url=https%3A%2F%2Fexample.com&async=true&webhook_url=https%3A%2F%2Fhooks.example%2Fx", "X-Access-Key", "ak_demo")
	id, _ := jobBody(t, rec)["job_id"].(string)
	waitFor(t, "job to fail", func() bool {
		return jobBody(t, get(api, "/v1/jobs/"+id, "X-Access-Key", "ak_demo"))["status"] == "failed"
	})
	e, _ := jobBody(t, get(api, "/v1/jobs/"+id, "X-Access-Key", "ak_demo"))["error"].(map[string]any)
	if e["code"] != "navigation_failed" {
		t.Fatalf("error %v", e)
	}
	waitFor(t, "failure webhook", func() bool { nt.mu.Lock(); defer nt.mu.Unlock(); return len(nt.got) == 1 })
	if nt.got[0].job.Status != async.Failed || nt.got[0].job.ErrorCode != "navigation_failed" {
		t.Fatalf("webhook %+v", nt.got[0])
	}
}

func TestAsyncSharesCacheAndRejectsBadInput(t *testing.T) {
	api, mj, fj, _ := asyncSetup(t)
	for range 2 {
		rec := get(api, "/v1/take?url=https%3A%2F%2Fexample.com&async=true", "X-Access-Key", "ak_demo")
		id, _ := jobBody(t, rec)["job_id"].(string)
		waitFor(t, "job", func() bool { j, _ := mj.Get(context.Background(), id, "u1"); return j.Status == async.Succeeded })
	}
	if fj.calls.Load() != 1 {
		t.Fatalf("second identical async job must hit the cache, renders = %d", fj.calls.Load())
	}
	// webhook without async and an unreachable-by-validation scheme are rejected before any job exists.
	for _, q := range []string{"webhook_url=https%3A%2F%2Fh.example", "async=true&webhook_url=ftp%3A%2F%2Fh.example"} {
		if rec := get(api, "/v1/take?url=https%3A%2F%2Fexample.com&"+q, "X-Access-Key", "ak_demo"); rec.Code != 400 {
			t.Fatalf("%s: got %d", q, rec.Code)
		}
	}
	if len(mj.jobs) != 2 {
		t.Fatalf("rejected requests must not create jobs, have %d", len(mj.jobs))
	}
}

func TestResumeRestartsUnfinishedJobs(t *testing.T) {
	api, mj, fj, nt := asyncSetup(t)
	j, _ := mj.Create(context.Background(), async.Job{
		UserID: "u1", APIKeyID: "k1", WebhookURL: "https://hooks.example/x",
		Options: map[string]any{"url": "https://example.com", "format": "png", "timeout": float64(5), "cache": true},
	})
	api.Resume(context.Background())
	api.Wait()
	got, _ := mj.Get(context.Background(), j.ID, "u1")
	if got.Status != async.Succeeded || fj.calls.Load() != 1 {
		t.Fatalf("job %+v, renders %d", got, fj.calls.Load())
	}
	if len(nt.got) != 1 {
		t.Fatal("resumed job should still notify its webhook")
	}
}

func TestWebhookURLIsVettedBeforeAJobExists(t *testing.T) {
	api, mj, _, _ := asyncSetup(t)
	api.s.CheckWebhookURL = func(_ context.Context, raw string) error {
		if strings.Contains(raw, "internal") {
			return errors.New("must point to a public address")
		}
		return nil
	}
	rec := get(api, "/v1/take?url=https%3A%2F%2Fexample.com&async=true&webhook_url=http%3A%2F%2Finternal.example%2Fx", "X-Access-Key", "ak_demo")
	if rec.Code != 400 || errCode(t, rec) != "invalid_options" || !strings.Contains(rec.Body.String(), "public address") {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
	if len(mj.jobs) != 0 {
		t.Fatal("no job may be created for a rejected webhook URL")
	}
}

// ---- storage targets ----

type fakeTargets map[string]userstore.Target // key: userID + "/" + id

func (f fakeTargets) Get(_ context.Context, id, userID string) (userstore.Target, error) {
	if t, ok := f[userID+"/"+id]; ok {
		return t, nil
	}
	return userstore.Target{}, userstore.ErrNotFound
}

type fakeUploader struct {
	mu   sync.Mutex
	puts []struct{ Target, Key, Mime, Body string }
	err  error
}

func (f *fakeUploader) Put(_ context.Context, t userstore.Target, key, mime string, body io.Reader, size int64) error {
	b, _ := io.ReadAll(body)
	if int64(len(b)) != size {
		return fmt.Errorf("size %d != %d", len(b), size)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return f.err
	}
	f.puts = append(f.puts, struct{ Target, Key, Mime, Body string }{t.Bucket, key, mime, string(b)})
	return nil
}

const tid = "3f1c0f0e-8d2b-4a52-9c57-0b7f6c7d9a11"

func storageSetup(t *testing.T) (*API, *memJobs, *fakeUploader) {
	t.Helper()
	api, mj, _, _ := asyncSetup(t)
	up := &fakeUploader{}
	api.s.Targets = fakeTargets{"u1/" + tid: {Kind: "r2", Bucket: "my-bucket", AccessKeyID: "a", Secret: "b"}}
	api.s.Uploader = up
	return api, mj, up
}

func TestStorageCopiesRenderToUserBucket(t *testing.T) {
	api, _, up := storageSetup(t)
	base := "/v1/take?url=https%3A%2F%2Fexample.com&storage=" + tid

	rec := get(api, base+"&response_type=json", "X-Access-Key", "ak_demo")
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	st, _ := jobBody(t, rec)["stored"].(map[string]any)
	if st["bucket"] != "my-bucket" || !strings.HasPrefix(st["key"].(string), "screenshots/") || !strings.HasSuffix(st["key"].(string), ".png") {
		t.Fatalf("stored %v", st)
	}
	if len(up.puts) != 1 || up.puts[0].Mime != "image/png" || !strings.HasPrefix(up.puts[0].Body, "\x89PNG-fake-") {
		t.Fatalf("uploads %+v", up.puts)
	}

	// Binary response: same bytes plus headers, custom path, and the cached render is copied again.
	rec = get(api, base+"&storage_path=shots%2Fhome.png", "X-Access-Key", "ak_demo")
	if rec.Code != 200 || rec.Header().Get("X-Stored-Key") != "shots/home.png" || rec.Header().Get("X-Stored-Bucket") != "my-bucket" {
		t.Fatalf("%d %v", rec.Code, rec.Header())
	}
	if len(up.puts) != 2 || up.puts[1].Key != "shots/home.png" {
		t.Fatalf("uploads %+v", up.puts)
	}
}

func TestStorageRejectsUnknownOrForeignTargetsAndReportsUploadFailure(t *testing.T) {
	api, _, up := storageSetup(t)
	// A target that belongs to someone else is indistinguishable from a missing one.
	for _, id := range []string{"00000000-0000-4000-8000-000000000000", tid} {
		hdr := "ak_demo"
		if id == tid {
			hdr = "ak_other"
		}
		rec := get(api, "/v1/take?url=https%3A%2F%2Fexample.com&storage="+id, "X-Access-Key", hdr)
		if rec.Code != 400 || !strings.Contains(rec.Body.String(), "unknown storage target") {
			t.Fatalf("%s: %d %s", id, rec.Code, rec.Body)
		}
	}
	up.err = errors.New("AccessDenied: secret-detail")
	rec := get(api, "/v1/take?url=https%3A%2F%2Fexample.com&storage="+tid, "X-Access-Key", "ak_demo")
	if rec.Code != 502 || errCode(t, rec) != "storage_upload_failed" || strings.Contains(rec.Body.String(), "secret-detail") {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
}

func TestStorageWithAsyncJobs(t *testing.T) {
	api, mj, up := storageSetup(t)
	rec := get(api, "/v1/take?url=https%3A%2F%2Fexample.com&async=true&storage="+tid+"&storage_path=a%2Fb.png", "X-Access-Key", "ak_demo")
	id, _ := jobBody(t, rec)["job_id"].(string)
	waitFor(t, "job", func() bool { j, _ := mj.Get(context.Background(), id, "u1"); return j.Status == async.Succeeded })
	st, _ := jobBody(t, get(api, "/v1/jobs/"+id, "X-Access-Key", "ak_demo"))["stored"].(map[string]any)
	if st["bucket"] != "my-bucket" || st["key"] != "a/b.png" || len(up.puts) != 1 {
		t.Fatalf("stored %v, puts %+v", st, up.puts)
	}

	up.err = errors.New("boom")
	rec = get(api, "/v1/take?url=https%3A%2F%2Fother.example&async=true&storage="+tid, "X-Access-Key", "ak_demo")
	id, _ = jobBody(t, rec)["job_id"].(string)
	waitFor(t, "failed job", func() bool { j, _ := mj.Get(context.Background(), id, "u1"); return j.Status == async.Failed })
	if j, _ := mj.Get(context.Background(), id, "u1"); j.ErrorCode != "storage_upload_failed" {
		t.Fatalf("job %+v", j)
	}
}

// ---- request log and usage ----

type logSink struct {
	mu   sync.Mutex
	rows []reqlog.Entry
}

func (l *logSink) WriteBatch(_ context.Context, b []reqlog.Entry) error {
	l.mu.Lock()
	l.rows = append(l.rows, b...)
	l.mu.Unlock()
	return nil
}

func TestRequestLogRecordsAuthenticatedRequests(t *testing.T) {
	api, _, fj, _ := asyncSetup(t)
	sink := &logSink{}
	w := reqlog.New(sink, 100)
	_ = fj
	d := api.s.Deps
	d.Requests = w
	h := NewAPI(d)

	get(h, "/v1/take?url=https%3A%2F%2Fexample.com%2Fsecret-path%3Ftoken%3Dabc", "X-Access-Key", "ak_demo") // miss
	get(h, "/v1/take?url=https%3A%2F%2Fexample.com%2Fsecret-path%3Ftoken%3Dabc", "X-Access-Key", "ak_demo") // hit
	get(h, "/v1/take?url=ftp%3A%2F%2Fexample.com", "X-Access-Key", "ak_demo")                               // invalid
	get(h, "/v1/take?url=https%3A%2F%2Fexample.com")                                                        // unauthenticated
	w.Flush(context.Background())

	if len(sink.rows) != 3 {
		t.Fatalf("want 3 rows (the unauthenticated request has no owner), got %+v", sink.rows)
	}
	miss, hit, bad := sink.rows[0], sink.rows[1], sink.rows[2]
	if miss.Status != 200 || miss.CacheHit || miss.Source != "url" || miss.TargetHost != "example.com" || miss.UserID != "u1" || miss.APIKeyID != "k1" || miss.Bytes == 0 || miss.ObjectKey == "" {
		t.Fatalf("miss row %+v", miss)
	}
	if strings.Contains(miss.TargetHost, "secret") || strings.Contains(miss.ObjectKey, "secret") {
		t.Fatal("the URL path and query must not be logged")
	}
	if !hit.CacheHit || hit.Status != 200 {
		t.Fatalf("hit row %+v", hit)
	}
	if bad.Status != 400 || bad.ErrorCode != "invalid_options" {
		t.Fatalf("invalid row %+v", bad)
	}
}

func TestUsageEndpoint(t *testing.T) {
	now := time.Now()
	h, _ := limitedSetup(t, auth.Plan{
		RatePerMinute: 60, MonthlyQuota: 10, MaxConcurrency: 2, PeriodStart: now.Add(-time.Hour), PeriodEnd: now.Add(time.Hour),
	})
	get(h, "/v1/take?url=https%3A%2F%2Fa.example", "X-Access-Key", "ak_demo")
	get(h, "/v1/take?url=https%3A%2F%2Fa.example", "X-Access-Key", "ak_demo") // cache hit
	rec := get(h, "/v1/usage", "X-Access-Key", "ak_demo")
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	b := jobBody(t, rec)
	u, _ := b["usage"].(map[string]any)
	l, _ := b["limits"].(map[string]any)
	if u["renders"] != float64(1) || u["cache_hits"] != float64(1) || u["remaining"] != float64(9) || l["monthly_quota"] != float64(10) || l["max_concurrency"] != float64(2) {
		t.Fatalf("body %v", b)
	}
	if rec := get(h, "/v1/usage"); rec.Code != 401 {
		t.Fatalf("unauthenticated: %d", rec.Code)
	}
}

// ---- what a signed URL protects (ADR 0009) ----

func TestStrippedSignatureIsRejected(t *testing.T) {
	h, _, fj := setup(t)
	params := url.Values{"url": {"https://example.com"}, "access_key": {"ak_demo"}, "expires": {"1"}}
	signed := signedPath("sk_demo", params) // long expired
	if rec := get(h, signed); rec.Code != 403 || errCode(t, rec) != "signature_expired" {
		t.Fatalf("expired link: %d %s", rec.Code, rec.Body)
	}
	// Drop signature and expires and aim the link somewhere else: the key alone must not render.
	stripped := "/v1/take?access_key=ak_demo&url=https%3A%2F%2Fevil.example"
	if rec := get(h, stripped); rec.Code != 403 || errCode(t, rec) != "invalid_signature" {
		t.Fatalf("stripped signature: %d %s", rec.Code, rec.Body)
	}
	if fj.calls.Load() != 0 {
		t.Fatal("nothing may render for an unsigned query-string key")
	}
}

func TestSignedQueryCannotAuthorizePOST(t *testing.T) {
	h, _, fj := setup(t)
	signed := signedPath("sk_demo", url.Values{"url": {"https://example.com"}, "access_key": {"ak_demo"}})
	rec := post(h, signed, `{"html":"<h1>other</h1>","format":"pdf"}`)
	if rec.Code != 400 || errCode(t, rec) != "invalid_options" {
		t.Fatalf("signed POST: %d %s", rec.Code, rec.Body)
	}
	// Even with a header the signature is refused: the body would not be covered by it.
	rec = post(h, signed, `{"html":"<h1>other</h1>"}`, "X-Access-Key", "ak_demo")
	if rec.Code != 400 || errCode(t, rec) != "invalid_options" {
		t.Fatalf("signed POST with header: %d %s", rec.Code, rec.Body)
	}
	// A key only in the query string cannot POST either.
	rec = post(h, "/v1/take?access_key=ak_demo", `{"html":"x"}`)
	if rec.Code != 401 || errCode(t, rec) != "missing_access_key" {
		t.Fatalf("query key POST: %d %s", rec.Code, rec.Body)
	}
	if fj.calls.Load() != 0 {
		t.Fatal("none of these may render")
	}
}

func TestQueryKeyCannotReadUsageOrJobs(t *testing.T) {
	h, _, _ := setup(t)
	signed := func(path string) string {
		v := url.Values{"access_key": {"ak_demo"}}
		v.Set("signature", signing.Sign("sk_demo", v))
		return path + "?" + v.Encode()
	}
	for _, path := range []string{"/v1/usage", "/v1/jobs/anything"} {
		if rec := get(h, path+"?access_key=ak_demo"); rec.Code != 401 || errCode(t, rec) != "missing_access_key" {
			t.Fatalf("%s with a query key: %d %s", path, rec.Code, rec.Body)
		}
		if rec := get(h, signed(path)); rec.Code != 400 || errCode(t, rec) != "invalid_options" {
			t.Fatalf("%s with a signed query: %d %s", path, rec.Code, rec.Body)
		}
	}
}

func TestHeaderAuthStillWorks(t *testing.T) {
	h, _, _ := setup(t)
	if rec := get(h, "/v1/take?url=https%3A%2F%2Fexample.com", "X-Access-Key", "ak_demo"); rec.Code != 200 {
		t.Fatalf("GET: %d %s", rec.Code, rec.Body)
	}
	if rec := post(h, "/v1/take", `{"url":"https://example.com"}`, "X-Access-Key", "ak_demo"); rec.Code != 200 {
		t.Fatalf("POST: %d %s", rec.Code, rec.Body)
	}
	// A valid signed link still works on its own.
	if rec := get(h, signedPath("sk_demo", url.Values{"url": {"https://example.com"}, "access_key": {"ak_demo"}})); rec.Code != 200 {
		t.Fatalf("signed GET: %d %s", rec.Code, rec.Body)
	}
}

func quotaAsyncSetup(t *testing.T, plan auth.Plan) (*API, *memJobs, *fakeJobs) {
	t.Helper()
	key := auth.Key{ID: "k1", UserID: "u1", Secret: "sk_demo", Plan: plan}
	store := newMem()
	fj := &fakeJobs{store: store, delay: 80 * time.Millisecond}
	mj := newMemJobs()
	api := NewAPI(Deps{
		Keys:  fakeKeys{"ak_demo": {ID: "k1", UserID: "u1", Secret: "sk_demo", Plan: plan}},
		Store: store, Jobs: fj, CacheTTL: time.Hour, PresignTTL: time.Minute,
		Limits: limits.New(nil), Async: mj, Webhooks: &fakeNotifier{},
		KeyByID: func(context.Context, string) (auth.Key, error) { return key, nil },
	})
	t.Cleanup(api.Wait)
	return api, mj, fj
}

func TestAsyncJobsRespectQuotaWhenTheyStart(t *testing.T) {
	api, _, fj := quotaAsyncSetup(t, auth.Plan{RatePerMinute: 100000, MonthlyQuota: 1, MaxConcurrency: 1})
	var ids []string
	for i := 0; i < 3; i++ {
		// distinct urls: three real renders, not three cache hits
		rec := get(api, "/v1/take?async=true&url=https%3A%2F%2Fexample.com%2F"+strconv.Itoa(i), "X-Access-Key", "ak_demo")
		if rec.Code != 202 {
			t.Fatalf("job %d: %d %s", i, rec.Code, rec.Body)
		}
		ids = append(ids, jobBody(t, rec)["job_id"].(string))
	}
	waitFor(t, "all jobs to finish", func() bool {
		for _, id := range ids {
			if st := jobBody(t, get(api, "/v1/jobs/"+id, "X-Access-Key", "ak_demo"))["status"]; st != "succeeded" && st != "failed" {
				return false
			}
		}
		return true
	})
	ok, quota := 0, 0
	for _, id := range ids {
		b := jobBody(t, get(api, "/v1/jobs/"+id, "X-Access-Key", "ak_demo"))
		if b["status"] == "succeeded" {
			ok++
		} else if e, _ := b["error"].(map[string]any); e["code"] == "quota_exceeded" {
			quota++
		}
	}
	if ok != 1 || quota != 2 || fj.calls.Load() != 1 {
		t.Fatalf("succeeded=%d quota_exceeded=%d renders=%d, want 1/2/1", ok, quota, fj.calls.Load())
	}
}

func TestQueuedAsyncJobsAreCapped(t *testing.T) {
	api, _, fj := quotaAsyncSetup(t, auth.Plan{RatePerMinute: 1000, MaxConcurrency: 1})
	fj.delay = 300 * time.Millisecond
	accepted, refused := 0, 0
	for i := 0; i < 8; i++ {
		rec := get(api, "/v1/take?async=true&url=https%3A%2F%2Fexample.com%2F"+strconv.Itoa(i), "X-Access-Key", "ak_demo")
		switch {
		case rec.Code == 202:
			accepted++
		case rec.Code == 429 && errCode(t, rec) == "rate_limited":
			refused++
		default:
			t.Fatalf("job %d: %d %s", i, rec.Code, rec.Body)
		}
	}
	if accepted != 4 || refused != 4 {
		t.Fatalf("accepted=%d refused=%d, want 4/4 (4 x max_concurrency)", accepted, refused)
	}
}

func TestFinishedJobDropsSensitiveOptions(t *testing.T) {
	api, mj, _ := quotaAsyncSetup(t, auth.Plan{RatePerMinute: 100000, MonthlyQuota: 100, MaxConcurrency: 2})
	rec := post(api, "/v1/take", `{"async":true,"url":"https://example.com/path?token=secret","headers":{"Authorization":"Bearer xyz"}}`, "X-Access-Key", "ak_demo")
	if rec.Code != 202 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	id := jobBody(t, rec)["job_id"].(string)
	waitFor(t, "job to finish", func() bool {
		mj.mu.Lock()
		defer mj.mu.Unlock()
		return mj.jobs[id].Status == async.Succeeded
	})
	waitFor(t, "options to be scrubbed", func() bool {
		mj.mu.Lock()
		defer mj.mu.Unlock()
		_, ok := mj.jobs[id].Options["_cache_key"]
		return ok
	})
	mj.mu.Lock()
	raw, _ := json.Marshal(mj.jobs[id].Options)
	mj.mu.Unlock()
	for _, leak := range []string{"secret", "Bearer", "headers", "/path"} {
		if strings.Contains(string(raw), leak) {
			t.Fatalf("scrubbed options still contain %q: %s", leak, raw)
		}
	}
	if b := jobBody(t, get(api, "/v1/jobs/"+id, "X-Access-Key", "ak_demo")); b["status"] != "succeeded" {
		t.Fatalf("job unreadable after scrubbing: %v", b)
	}
}

func TestResumeFailsStaleJobs(t *testing.T) {
	api, mj, fj := quotaAsyncSetup(t, auth.Plan{RatePerMinute: 100000, MonthlyQuota: 100, MaxConcurrency: 2})
	mj.mu.Lock()
	mj.jobs["old"] = &async.Job{ID: "old", UserID: "u1", APIKeyID: "k1", Status: async.Running, CreatedAt: time.Now().Add(-2 * time.Hour), Options: map[string]any{"url": "https://example.com"}}
	mj.mu.Unlock()
	api.Resume(context.Background())
	api.Wait()
	b := jobBody(t, get(api, "/v1/jobs/old", "X-Access-Key", "ak_demo"))
	e, _ := b["error"].(map[string]any)
	if b["status"] != "failed" || e["code"] != "render_timeout" || fj.calls.Load() != 0 {
		t.Fatalf("stale job: %v (renders=%d)", b, fj.calls.Load())
	}
}

func resumeSetup(t *testing.T, byID func(context.Context, string) (auth.Key, error)) (*API, *memJobs, *fakeJobs) {
	t.Helper()
	store := newMem()
	fj := &fakeJobs{store: store}
	mj := newMemJobs()
	api := NewAPI(Deps{
		Keys:  fakeKeys{"ak_demo": {ID: "k1", UserID: "u1", Secret: "sk_demo"}},
		Store: store, Jobs: fj, CacheTTL: time.Hour, PresignTTL: time.Minute,
		Limits: limits.New(nil), Async: mj, Webhooks: &fakeNotifier{}, KeyByID: byID,
	})
	t.Cleanup(api.Wait)
	mj.mu.Lock()
	mj.jobs["j1"] = &async.Job{ID: "j1", UserID: "u1", APIKeyID: "k1", Status: async.Queued, CreatedAt: time.Now(), Options: map[string]any{"url": "https://example.com", "timeout": 30.0, "format": "png", "cache": true}}
	mj.mu.Unlock()
	return api, mj, fj
}

func TestResumeRetriesATransientKeyLookupError(t *testing.T) {
	old := resumeRetryDelay
	resumeRetryDelay = 5 * time.Millisecond
	t.Cleanup(func() { resumeRetryDelay = old })
	var calls atomic.Int32
	api, _, _ := resumeSetup(t, func(context.Context, string) (auth.Key, error) {
		if calls.Add(1) == 1 {
			return auth.Key{}, errors.New("database unavailable")
		}
		return auth.Key{ID: "k1", UserID: "u1", Secret: "sk_demo"}, nil
	})
	api.Resume(context.Background())
	waitFor(t, "the job to finish", func() bool {
		return jobBody(t, get(api, "/v1/jobs/j1", "X-Access-Key", "ak_demo"))["status"] == "succeeded"
	})
}

func TestResumeFailsJobsOfRevokedKeys(t *testing.T) {
	api, _, fj := resumeSetup(t, func(context.Context, string) (auth.Key, error) {
		return auth.Key{}, auth.ErrNotFound
	})
	api.Resume(context.Background())
	api.Wait()
	b := jobBody(t, get(api, "/v1/jobs/j1", "X-Access-Key", "ak_demo"))
	e, _ := b["error"].(map[string]any)
	if b["status"] != "failed" || e["code"] != "invalid_access_key" || fj.calls.Load() != 0 {
		t.Fatalf("job of a revoked key: %v (renders=%d)", b, fj.calls.Load())
	}
}
