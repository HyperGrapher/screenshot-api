package options

import (
	"bytes"
	"errors"
	"net/url"
	"os"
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
	if o.String("engine") != "chromium" || o.String("format") != "png" || o.Float("viewport_height") != 800 {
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
		"url=https://example.com&engine=obscura",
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
