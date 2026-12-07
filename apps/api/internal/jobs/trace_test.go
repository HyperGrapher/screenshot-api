package jobs

import (
	"context"
	"testing"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/telemetry"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

// The trace context must survive the hop through JetStream and reach the renderer, so the worker's
// spans join the API request's trace.
func TestTraceContextCrossesTheQueue(t *testing.T) {
	rec := tracetest.NewSpanRecorder()
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec)))
	otel.SetTextMapPropagator(propagation.TraceContext{})

	var seen string
	q := newQ(t, fakeRenderer(func(ctx context.Context, j Job) (Result, error) {
		h := map[string][]string{}
		telemetry.Inject(ctx, h)
		seen = h["Traceparent"][0]
		return Result{Key: j.ObjectKey}, nil
	}), 1)

	ctx, root := telemetry.Start(context.Background(), "request")
	j := job("t", 5*time.Second)
	if _, err := q.Submit(ctx, j); err != nil {
		t.Fatal(err)
	}
	root.End()

	want := root.SpanContext().TraceID().String()
	if len(seen) < 36 || seen[3:35] != want {
		t.Fatalf("renderer saw traceparent %q, want trace %s", seen, want)
	}
	names := map[string]string{}
	for _, s := range rec.Ended() {
		names[s.Name()] = s.SpanContext().TraceID().String()
	}
	for _, n := range []string{"queue.wait", "worker.dispatch"} {
		if names[n] != want {
			t.Errorf("span %s trace = %q, want %s (spans: %v)", n, names[n], want, names)
		}
	}
}
