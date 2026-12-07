package server

import (
	"bytes"
	"context"
	"encoding/json"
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

	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/jobs"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/limits"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/signing"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/storage"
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
	err   error
	last  atomic.Pointer[jobs.Job]
}

func (f *fakeJobs) Submit(_ context.Context, j jobs.Job) (jobs.Result, error) {
	f.calls.Add(1)
	f.last.Store(&j)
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
	if rec := get(h, "/v1/take?url=https://example.com&access_key=nope"); rec.Code != 401 || errCode(t, rec) != "invalid_access_key" {
		t.Fatalf("invalid: %d %s", rec.Code, rec.Body)
	}
	if fj.calls.Load() != 0 {
		t.Fatal("unauthenticated requests must not reach the queue")
	}
	if rec := get(h, "/v1/take?url=https://example.com", "X-Access-Key", "ak_demo"); rec.Code != 200 {
		t.Fatalf("header auth: %d %s", rec.Code, rec.Body)
	}
	if rec := get(h, "/v1/take?url=https://example.com&access_key=ak_demo"); rec.Code != 200 {
		t.Fatalf("query auth: %d %s", rec.Code, rec.Body)
	}
}

func TestInvalidOptionsListFields(t *testing.T) {
	h, _, fj := setup(t)
	rec := get(h, "/v1/take?access_key=ak_demo&url=file:///etc/passwd&viewport_width=99999")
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
	first := get(h, "/v1/take?access_key=ak_demo&url=https://example.com")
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
	if job.Options["engine"] != "chromium" || job.TTLSeconds != 3600 || time.Until(job.Deadline) > 31*time.Second {
		t.Fatalf("job %+v", job)
	}
	second := get(h, "/v1/take?access_key=ak_demo&url=https://example.com&format=png&response_type=binary")
	if second.Header().Get("X-Cache") != "HIT" || fj.calls.Load() != 1 || second.Body.String() != first.Body.String() {
		t.Fatalf("hit: %v calls=%d", second.Header(), fj.calls.Load())
	}
}

func TestStaleCacheRenders(t *testing.T) {
	h, store, fj := setup(t)
	get(h, "/v1/take?access_key=ak_demo&url=https://example.com")
	key := fj.last.Load().ObjectKey
	store.put(key, []byte("old"), time.Now().Add(-2*time.Hour)) // older than the 1h TTL
	rec := get(h, "/v1/take?access_key=ak_demo&url=https://example.com")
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
	get(h, "/v1/take?access_key=a&url=https://example.com")
	get(h, "/v1/take?access_key=b&url=https://example.com")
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
			recs <- get(h, "/v1/take?access_key=ak_demo&url=https://example.com")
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
			rec := get(h, "/v1/take?access_key=ak_demo&url=https://example.com")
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
	if rec := get(h, "/v1/take?access_key=ak_demo&url=https://example.com"); rec.Code != 500 || errCode(t, rec) != "internal_error" {
		t.Fatalf("unknown worker codes must become internal_error: %d %s", rec.Code, rec.Body)
	}
}

func TestResponseTypes(t *testing.T) {
	h, _, _ := setup(t)
	rec := get(h, "/v1/take?access_key=ak_demo&url=https://example.com&response_type=json")
	var body struct {
		URL         string `json:"url"`
		ContentType string `json:"content_type"`
		ExpiresAt   string `json:"expires_at"`
	}
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &body) != nil || !strings.HasPrefix(body.URL, "https://bucket.example/renders/u1/") || body.ContentType != "image/png" || body.ExpiresAt == "" {
		t.Fatalf("json: %d %s", rec.Code, rec.Body)
	}
	rec = get(h, "/v1/take?access_key=ak_demo&url=https://example.com&response_type=redirect")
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
	get(h, "/v1/take?access_key=ak_demo&url=https://example.com&selector=%23a")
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
	const base = "/v1/take?access_key=ak_demo&url=https%3A%2F%2Fexample.com"
	if rec := get(h, base); rec.Header().Get("X-Cache") != "MISS" {
		t.Fatal("first request should miss")
	}
	if rec := get(h, base); rec.Header().Get("X-Cache") != "HIT" {
		t.Fatal("second request should hit")
	}
	// cache=false renders again even though a fresh object exists, and the cache key is unchanged.
	if rec := get(h, base+"&cache=false"); rec.Header().Get("X-Cache") != "MISS" {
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
	if rec := get(h, base+"&cache_ttl=60"); rec.Header().Get("X-Cache") != "MISS" {
		t.Fatal("10-minute-old object is stale for cache_ttl=60")
	}
	if got := fj.last.Load().TTLSeconds; got != 60 {
		t.Fatalf("worker should store ttl 60, got %d", got)
	}
	if rec := get(h, base+"&cache_ttl=3600"); rec.Header().Get("X-Cache") != "HIT" {
		t.Fatal("fresh render is within a 1 h cache_ttl")
	}
	if rec := get(h, base+"&cache_ttl=5"); rec.Code != 400 {
		t.Fatalf("cache_ttl below 60 must be rejected, got %d", rec.Code)
	}
}
