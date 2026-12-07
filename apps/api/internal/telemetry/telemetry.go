// Package telemetry wires OpenTelemetry traces and metrics.
//
// Exporter choice follows the standard environment variables:
//   - OTEL_EXPORTER_OTLP_ENDPOINT set: OTLP over HTTP (traces and metrics), headers from
//     OTEL_EXPORTER_OTLP_HEADERS.
//   - OTEL_TRACES_EXPORTER=console: finished spans as JSON lines on stderr (local debugging).
//   - neither: everything is a no-op.
package telemetry

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetrichttp"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/exporters/stdout/stdouttrace"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/propagation"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.40.0"
	"go.opentelemetry.io/otel/trace"
)

const scope = "github.com/hypergrapher/screenshot-api/apps/api"

// Setup installs the global providers and returns a shutdown function that flushes them.
func Setup(ctx context.Context, service string) (func(context.Context) error, error) {
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(propagation.TraceContext{}, propagation.Baggage{}))
	res, err := resource.Merge(resource.Default(), resource.NewSchemaless(semconv.ServiceName(service)))
	if err != nil {
		return nil, err
	}
	var shutdowns []func(context.Context) error

	switch {
	case os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT") != "" && os.Getenv("OTEL_TRACES_EXPORTER") != "none":
		exp, err := otlptracehttp.New(ctx)
		if err != nil {
			return nil, err
		}
		tp := sdktrace.NewTracerProvider(sdktrace.WithBatcher(exp), sdktrace.WithResource(res))
		otel.SetTracerProvider(tp)
		shutdowns = append(shutdowns, tp.Shutdown)

		mexp, err := otlpmetrichttp.New(ctx)
		if err != nil {
			return nil, err
		}
		mp := sdkmetric.NewMeterProvider(
			sdkmetric.WithReader(sdkmetric.NewPeriodicReader(mexp, sdkmetric.WithInterval(15*time.Second))),
			sdkmetric.WithResource(res),
		)
		otel.SetMeterProvider(mp)
		shutdowns = append(shutdowns, mp.Shutdown)
	case os.Getenv("OTEL_TRACES_EXPORTER") == "console":
		exp, err := stdouttrace.New(stdouttrace.WithWriter(os.Stderr))
		if err != nil {
			return nil, err
		}
		tp := sdktrace.NewTracerProvider(sdktrace.WithSyncer(exp), sdktrace.WithResource(res))
		otel.SetTracerProvider(tp)
		shutdowns = append(shutdowns, tp.Shutdown)
	}

	return func(ctx context.Context) error {
		var errs []error
		for _, f := range shutdowns {
			errs = append(errs, f(ctx))
		}
		return errors.Join(errs...)
	}, nil
}

// Tracer is the API's tracer (a no-op until Setup installs a provider).
func Tracer() trace.Tracer { return otel.Tracer(scope) }

// Start opens a child span of ctx.
func Start(ctx context.Context, name string, attrs ...attribute.KeyValue) (context.Context, trace.Span) {
	return Tracer().Start(ctx, name, trace.WithAttributes(attrs...))
}

// Fail marks the span as failed.
func Fail(span trace.Span, err error) {
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, err.Error())
	}
}

// Inject writes the span context of ctx into h (traceparent).
func Inject(ctx context.Context, h http.Header) {
	otel.GetTextMapPropagator().Inject(ctx, propagation.HeaderCarrier(h))
}

// Extract reads a span context from h into ctx.
func Extract(ctx context.Context, h http.Header) context.Context {
	return otel.GetTextMapPropagator().Extract(ctx, propagation.HeaderCarrier(h))
}

// --- metrics ----------------------------------------------------------------------------------

func meter() metric.Meter { return otel.Meter(scope) }

func must[T any](v T, err error) T {
	if err != nil {
		slog.Error("telemetry instrument", "err", err)
	}
	return v
}

// RecordRequest counts a finished HTTP request and records its latency.
func RecordRequest(ctx context.Context, route string, status int, d time.Duration) {
	attrs := metric.WithAttributes(attribute.String("route", route), attribute.String("status", strconv.Itoa(status)))
	must(meter().Int64Counter("screenshot.requests", metric.WithDescription("HTTP requests"))).Add(ctx, 1, attrs)
	must(meter().Float64Histogram("screenshot.request.duration", metric.WithUnit("ms"))).
		Record(ctx, float64(d)/float64(time.Millisecond), attrs)
}

// RecordRender records an uncached render's outcome and duration.
func RecordRender(ctx context.Context, engine, outcome string, d time.Duration) {
	attrs := metric.WithAttributes(attribute.String("engine", engine), attribute.String("outcome", outcome))
	must(meter().Int64Counter("screenshot.renders", metric.WithDescription("Uncached renders"))).Add(ctx, 1, attrs)
	must(meter().Float64Histogram("screenshot.render.duration", metric.WithUnit("ms"))).
		Record(ctx, float64(d)/float64(time.Millisecond), attrs)
}

// RecordCache counts a cache lookup that ended as a hit or a miss.
func RecordCache(ctx context.Context, hit bool) {
	result := "miss"
	if hit {
		result = "hit"
	}
	must(meter().Int64Counter("screenshot.cache.lookups")).Add(ctx, 1, metric.WithAttributes(attribute.String("result", result)))
}

// RecordQueueWait records how long a job sat in the queue before dispatch began.
func RecordQueueWait(ctx context.Context, d time.Duration) {
	must(meter().Float64Histogram("screenshot.queue.wait", metric.WithUnit("ms"))).
		Record(ctx, float64(d)/float64(time.Millisecond))
}

// --- logging ----------------------------------------------------------------------------------

// LogHandler adds trace_id and span_id to every record logged with a context that carries a span.
type LogHandler struct{ slog.Handler }

func (h LogHandler) Handle(ctx context.Context, r slog.Record) error {
	if sc := trace.SpanContextFromContext(ctx); sc.IsValid() {
		r.AddAttrs(slog.String("trace_id", sc.TraceID().String()), slog.String("span_id", sc.SpanID().String()))
	}
	return h.Handler.Handle(ctx, r)
}

func (h LogHandler) WithAttrs(a []slog.Attr) slog.Handler { return LogHandler{h.Handler.WithAttrs(a)} }
func (h LogHandler) WithGroup(n string) slog.Handler      { return LogHandler{h.Handler.WithGroup(n)} }
