package apierr

import (
	"bytes"
	"os"
	"testing"
)

func TestStatus(t *testing.T) {
	cases := map[string]int{
		"invalid_options": 400, "missing_access_key": 401, "invalid_signature": 403,
		"blocked_destination": 422, "rate_limited": 429, "render_timeout": 503, "internal_error": 500,
		"something_new": 500,
	}
	for code, want := range cases {
		if got := Status(code); got != want {
			t.Errorf("%s: want %d got %d", code, want, got)
		}
	}
}

func TestEmbeddedTableMatchesPackagesSchema(t *testing.T) {
	src, err := os.ReadFile("../../../../packages/schema/generated/error-codes.json")
	if err != nil {
		t.Skipf("packages/schema not available: %v", err)
	}
	if !bytes.Equal(src, codesJSON) {
		t.Fatal("error-codes.json drifted: run `go generate ./internal/apierr`")
	}
}
