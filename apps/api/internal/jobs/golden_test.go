package jobs

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"testing"
	"time"
)

var update = flag.Bool("update", false, "rewrite testdata/render-job.json")

// TestJobGolden pins the Go↔worker wire format. The worker's server.test.ts parses the same file with the
// Zod RenderJob, RenderResult and WorkerError, so a rename on either side fails a test instead of every render.
func TestJobGolden(t *testing.T) {
	golden := map[string]any{
		"job": Job{
			ID: "job_1", UserID: "user_1", CacheKey: "ck", ObjectKey: "renders/user_1/ck.png",
			Options:    map[string]any{"url": "https://example.com", "format": "png", "full_page": true, "headers": map[string]any{"X-Test": "1"}},
			TTLSeconds: 3600,
			Deadline:   time.Date(2030, 1, 2, 3, 4, 5, 123456789, time.UTC),
		},
		"result": Result{Key: "renders/user_1/ck.png", Size: 1234, Mime: "image/png", Timings: map[string]float64{"navigate_ms": 120, "total_ms": 900}},
		"error":  map[string]any{"error": &RenderError{Code: "render_timeout", Message: "The render did not finish in time."}},
	}
	got, err := json.MarshalIndent(golden, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	got = append(got, '\n')
	path := "../../../../testdata/render-job.json"
	if *update {
		if err := os.WriteFile(path, got, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("testdata/render-job.json is stale: run `go test ./internal/jobs -run TestJobGolden -update`\n got: %s", got)
	}
}
