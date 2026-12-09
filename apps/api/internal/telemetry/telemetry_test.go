package telemetry

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

func setup(t *testing.T) *tracetest.SpanRecorder {
	t.Helper()
	rec := tracetest.NewSpanRecorder()
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec)))
	otel.SetTextMapPropagator(propagation.TraceContext{})
	return rec
}

func TestMiddlewareContinuesIncomingTraceAndExposesTraceID(t *testing.T) {
	rec := setup(t)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/take", func(w http.ResponseWriter, r *http.Request) {
		_, child := Start(r.Context(), "auth")
		child.End()
		w.WriteHeader(http.StatusTeapot)
	})
	h := Middleware(mux)
	req := httptest.NewRequest("GET", "/v1/take", nil)
	req.Header.Set("traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)

	if got := w.Header().Get("X-Trace-Id"); got != "0af7651916cd43dd8448eb211c80319c" {
		t.Fatalf("X-Trace-Id = %q", got)
	}
	spans := rec.Ended()
	if len(spans) != 2 {
		t.Fatalf("got %d spans", len(spans))
	}
	server := spans[1]
	if server.Name() != "GET /v1/take" || server.Parent().SpanID().String() != "b7ad6b7169203331" {
		t.Fatalf("server span %q parent %s", server.Name(), server.Parent().SpanID())
	}
	if spans[0].Parent().SpanID() != server.SpanContext().SpanID() {
		t.Fatal("child span is not under the request span")
	}
}

func TestRouteNameHasLowCardinality(t *testing.T) {
	rec := setup(t)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/jobs/{id}", func(http.ResponseWriter, *http.Request) {})
	h := Middleware(mux)
	for _, path := range []string{"/v1/jobs/abc123", "/random/123", "/wp-login.php"} {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", path, nil))
	}
	var names []string
	for _, sp := range rec.Ended() {
		names = append(names, sp.Name())
	}
	want := []string{"GET /v1/jobs/{id}", "GET other", "GET other"}
	if strings.Join(names, "|") != strings.Join(want, "|") {
		t.Fatalf("span names %v, want %v", names, want)
	}
}

func TestLogHandlerAddsTraceID(t *testing.T) {
	setup(t)
	var buf bytes.Buffer
	log := slog.New(LogHandler{slog.NewJSONHandler(&buf, nil)})
	ctx, span := Start(context.Background(), "x")
	defer span.End()
	log.InfoContext(ctx, "hello")
	if !strings.Contains(buf.String(), `"trace_id":"`+span.SpanContext().TraceID().String()+`"`) {
		t.Fatalf("no trace_id in %s", buf.String())
	}
	buf.Reset()
	log.Info("no span")
	if strings.Contains(buf.String(), "trace_id") {
		t.Fatalf("unexpected trace_id in %s", buf.String())
	}
}
