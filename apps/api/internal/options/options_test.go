package options

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func q(s string) url.Values {
	v, err := url.ParseQuery(s)
	if err != nil {
		panic(err)
	}
	return v
}

func TestEmbeddedSchemaMatchesPackagesSchema(t *testing.T) {
	src, err := os.ReadFile("../../../../packages/schema/generated/render-options.schema.json")
	if err != nil {
		t.Skipf("packages/schema not available: %v", err)
	}
	if !bytes.Equal(src, schemaJSON) {
		t.Fatal("embedded schema drifted: run `go generate ./internal/options` after `pnpm --filter @repo/schema build`")
	}
}

func TestDefaultsAndCoercion(t *testing.T) {
	o, err := FromQuery(q("url=https://example.com&full_page=true&viewport_width=800&access_key=k&signature=s"))
	if err != nil {
		t.Fatal(err)
	}
	if o.String("format") != "png" || o.Float("viewport_height") != 800 {
		t.Fatalf("defaults missing: %v", o)
	}
	if !o.Bool("full_page") || o.Float("viewport_width") != 800 || !o.Bool("block_ads") {
		t.Fatalf("coercion wrong: %v", o)
	}
	if _, ok := o["access_key"]; ok {
		t.Fatal("auth params must be dropped")
	}
}

func TestRejections(t *testing.T) {
	cases := map[string]string{
		"missing url":         "format=png",
		"file scheme":         "url=file:///etc/passwd",
		"ftp scheme":          "url=ftp://example.com",
		"width over limit":    "url=https://example.com&viewport_width=3841",
		"width zero":          "url=https://example.com&viewport_width=0",
		"bad enum":            "url=https://example.com&format=gif",
		"bad bool":            "url=https://example.com&full_page=yes",
		"bad number":          "url=https://example.com&delay=abc",
		"unknown option":      "url=https://example.com&nope=1",
		"duplicate parameter": "url=https://example.com&format=png&format=jpeg",
		"timeout over max":    "url=https://example.com&timeout=61",
		"url and html":        "url=https://example.com&html=%3Cp%3Ex%3C/p%3E",
		"selector with pdf":   "url=https://example.com&selector=%23a&format=pdf",
		"empty selector":      "url=https://example.com&selector=",
		"too many selectors":  "url=https://example.com&" + strings.Repeat("hide_selectors=.a&", 51),
		"headers via query":   "url=https://example.com&headers=x",
		"bad paper format":    "url=https://example.com&format=pdf&pdf_paper_format=B5",
	}
	for name, qs := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := FromQuery(q(qs))
			var ve *ValidationError
			if !errors.As(err, &ve) || len(ve.Details) == 0 {
				t.Fatalf("want ValidationError, got %v", err)
			}
		})
	}
}

func TestValidationErrorNamesTheField(t *testing.T) {
	_, err := FromQuery(q("url=https://example.com&viewport_width=99999"))
	var ve *ValidationError
	if !errors.As(err, &ve) || !strings.Contains(ve.Details[0].Field, "viewport_width") {
		t.Fatalf("want field viewport_width, got %v", err)
	}
}

func TestRepeatedKeysBuildArrays(t *testing.T) {
	o, err := FromQuery(q("url=https://example.com&hide_selectors=.a&hide_selectors=%23b%2C.c"))
	if err != nil {
		t.Fatal(err)
	}
	got, _ := o["hide_selectors"].([]any)
	if len(got) != 2 || got[0] != ".a" || got[1] != "#b,.c" {
		t.Fatalf("hide_selectors = %v", o["hide_selectors"])
	}
	one, err := FromQuery(q("url=https://example.com&hide_selectors=.a"))
	if err != nil || len(one["hide_selectors"].([]any)) != 1 {
		t.Fatalf("single value must become a one-element array: %v %v", one, err)
	}
}

func TestInputSources(t *testing.T) {
	for _, in := range []map[string]any{
		{"html": "<p>hi</p>"},
		{"markdown": "# hi"},
		{"url": "https://example.com", "format": "pdf", "pdf_paper_format": "Letter", "pdf_landscape": true},
		{"url": "https://example.com", "selector": "#a", "hide_selectors": []any{".x"}, "styles": "a{}", "scripts": "1", "user_agent": "t"},
		{"url": "https://example.com", "headers": map[string]any{"X-Test": "1"}, "cookies": []any{map[string]any{"name": "a", "value": "b", "same_site": "Lax"}}},
	} {
		if _, err := FromJSON(in); err != nil {
			t.Errorf("%v: %v", in, err)
		}
	}
	for name, in := range map[string]map[string]any{
		"none":              {},
		"html and markdown": {"html": "<p>x</p>", "markdown": "x"},
		"empty html":        {"html": ""},
		"bad header name":   {"url": "https://example.com", "headers": map[string]any{"bad name": "1"}},
		"bad cookie":        {"url": "https://example.com", "cookies": []any{map[string]any{"name": "a"}}},
		"styles too big":    {"url": "https://example.com", "styles": strings.Repeat("a", 102401)},
	} {
		if _, err := FromJSON(in); err == nil {
			t.Errorf("%s: want error", name)
		}
	}
}

func TestCacheKeyCoversNewOptions(t *testing.T) {
	key := func(in map[string]any) string {
		o, err := FromJSON(in)
		if err != nil {
			t.Fatal(err)
		}
		k, _ := o.CacheKey()
		return k
	}
	base := key(map[string]any{"url": "https://example.com"})
	for name, in := range map[string]map[string]any{
		"html":     {"html": "<p>a</p>"},
		"html2":    {"html": "<p>b</p>"},
		"selector": {"url": "https://example.com", "selector": "#a"},
		"hide":     {"url": "https://example.com", "hide_selectors": []any{".a"}},
		"styles":   {"url": "https://example.com", "styles": "a{}"},
		"cookies":  {"url": "https://example.com", "cookies": []any{map[string]any{"name": "a", "value": "b"}}},
		"pdf":      {"url": "https://example.com", "format": "pdf"},
		"banners":  {"url": "https://example.com", "block_cookie_banners": true},
	} {
		if key(in) == base {
			t.Errorf("%s must change the cache key", name)
		}
	}
	if key(map[string]any{"url": "https://example.com", "block_cookie_banners": false, "pdf_paper_format": "A4"}) != base {
		t.Error("explicit defaults must not change the cache key")
	}
}

func TestCrossFieldRulesHaveReadableMessages(t *testing.T) {
	cases := map[string]struct {
		in    map[string]any
		field string
		text  string
	}{
		"no input":     {map[string]any{}, "url", "exactly one of url, html or markdown"},
		"two inputs":   {map[string]any{"url": "https://example.com", "html": "x"}, "url", "exactly one of url, html or markdown"},
		"selector+pdf": {map[string]any{"url": "https://example.com", "selector": "#a", "format": "pdf"}, "selector", "selector cannot be combined with format=pdf"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := FromJSON(c.in)
			var ve *ValidationError
			if !errors.As(err, &ve) || len(ve.Details) != 1 {
				t.Fatalf("want exactly one detail, got %v", err)
			}
			d := ve.Details[0]
			if d.Field != c.field || !strings.Contains(d.Message, c.text) || strings.Contains(d.Message, "failed") {
				t.Fatalf("got %+v", d)
			}
		})
	}
}

func TestFromJSON(t *testing.T) {
	o, err := FromJSON(map[string]any{"url": "https://example.com", "viewport_width": 640})
	if err != nil || o.Float("viewport_width") != 640 {
		t.Fatalf("%v %v", o, err)
	}
}

func TestCacheKey(t *testing.T) {
	key := func(qs string) string {
		o, err := FromQuery(q(qs))
		if err != nil {
			t.Fatal(err)
		}
		k, err := o.CacheKey()
		if err != nil {
			t.Fatal(err)
		}
		return k
	}
	base := key("url=https://example.com")
	if len(base) != 64 {
		t.Fatalf("want sha256 hex, got %q", base)
	}
	same := []string{
		"url=https://example.com&format=png&viewport_width=1280",        // explicit defaults
		"viewport_width=1280&url=https://example.com",                   // order
		"url=https://example.com&response_type=json&timeout=10&delay=0", // non-visual
		"url=https://example.com&access_key=a&signature=b&expires=9",    // auth
	}
	for _, s := range same {
		if key(s) != base {
			t.Errorf("%q should share the base cache key", s)
		}
	}
	different := []string{
		"url=https://example.com&full_page=true",
		"url=https://example.com&viewport_width=1281",
		"url=https://example.org",
		"url=https://example.com&format=jpeg",
	}
	seen := map[string]string{base: "base"}
	for _, s := range different {
		k := key(s)
		if prev, dup := seen[k]; dup {
			t.Errorf("%q collides with %q", s, prev)
		}
		seen[k] = s
	}
}

func TestWebhookRequiresAsync(t *testing.T) {
	ok := map[string]any{"url": "https://example.com", "async": true, "webhook_url": "https://hooks.example/x"}
	if _, err := FromJSON(ok); err != nil {
		t.Fatalf("valid async+webhook rejected: %v", err)
	}
	for name, in := range map[string]map[string]any{
		"missing async": {"url": "https://example.com", "webhook_url": "https://hooks.example/x"},
		"async false":   {"url": "https://example.com", "async": false, "webhook_url": "https://hooks.example/x"},
		"bad scheme":    {"url": "https://example.com", "async": true, "webhook_url": "ftp://hooks.example/x"},
	} {
		_, err := FromJSON(in)
		var ve *ValidationError
		if !errors.As(err, &ve) {
			t.Fatalf("%s: want validation error, got %v", name, err)
		}
	}
	_, err := FromJSON(map[string]any{"url": "https://example.com", "webhook_url": "https://hooks.example/x"})
	var ve *ValidationError
	if errors.As(err, &ve) && (len(ve.Details) != 1 || ve.Details[0].Message != "webhook_url requires async=true.") {
		t.Fatalf("want the readable message, got %+v", ve.Details)
	}
}

func TestStoragePathRules(t *testing.T) {
	id := "3f1c0f0e-8d2b-4a52-9c57-0b7f6c7d9a11"
	for path, ok := range map[string]bool{"shots/home.png": true, "a b/c.png": true, "/abs.png": false, "../up.png": false, "a/../b.png": false, "a/..": false, "..hidden/x.png": true} {
		_, err := FromJSON(map[string]any{"url": "https://example.com", "storage": id, "storage_path": path})
		if (err == nil) != ok {
			t.Errorf("%q: err=%v, want ok=%v", path, err, ok)
		}
	}
	if _, err := FromJSON(map[string]any{"url": "https://example.com", "storage_path": "x.png"}); err == nil {
		t.Error("storage_path without storage must be rejected")
	}
}

// TestSharedOptionCases runs testdata/option-cases.json, which the Zod schema test also runs.
func TestSharedOptionCases(t *testing.T) {
	raw, err := os.ReadFile("../../../../testdata/option-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name  string         `json:"name"`
		Input map[string]any `json:"input"`
		Valid bool           `json:"valid"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	longRe := regexp.MustCompile(`\{\{long:(\d+)\}\}`)
	headersRe := regexp.MustCompile(`^\{\{headers:(\d+)\}\}$`)
	for _, c := range cases {
		t.Run(c.Name, func(t *testing.T) {
			in := map[string]any{}
			for k, v := range c.Input {
				if s, ok := v.(string); ok {
					if m := headersRe.FindStringSubmatch(s); m != nil {
						n, _ := strconv.Atoi(m[1])
						h := map[string]any{}
						for i := range n {
							h["X-H"+strconv.Itoa(i)] = "v"
						}
						v = h
					} else if m := longRe.FindStringSubmatch(s); m != nil {
						n, _ := strconv.Atoi(m[1])
						v = longRe.ReplaceAllString(s, strings.Repeat("a", n))
					}
				}
				in[k] = v
			}
			_, err := FromJSON(in)
			if (err == nil) != c.Valid {
				t.Fatalf("valid=%v but FromJSON returned %v", c.Valid, err)
			}
		})
	}
}

func TestNonFiniteNumbersAreInvalid(t *testing.T) {
	for _, v := range []string{"NaN", "Inf", "-Infinity", "+Inf"} {
		_, err := FromQuery(url.Values{"url": {"https://example.com"}, "delay": {v}})
		var ve *ValidationError
		if !errors.As(err, &ve) {
			t.Fatalf("delay=%s: want ValidationError, got %v", v, err)
		}
	}
}
