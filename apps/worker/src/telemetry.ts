/**
 * OpenTelemetry for the worker. Exporter choice follows the standard env vars:
 * OTEL_EXPORTER_OTLP_ENDPOINT -> OTLP/HTTP traces + metrics; OTEL_TRACES_EXPORTER=console -> JSON
 * spans on stderr; neither -> no-op (the API calls stay traced by the API alone).
 */
import {
  type Context,
  context,
  metrics,
  type Span,
  SpanStatusCode,
  type Tracer,
  trace,
} from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  type ReadableSpan,
  SimpleSpanProcessor,
  type SpanExporter,
} from '@opentelemetry/sdk-trace-base';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';

const propagator = new W3CTraceContextPropagator();

const toMs = (t: [number, number]) => t[0] * 1e3 + t[1] / 1e6;

/** One JSON object per finished span on stderr; `scripts/trace-waterfall.mjs` reads these. */
export class JsonLinesExporter implements SpanExporter {
  constructor(private readonly write: (line: string) => void = (l) => process.stderr.write(l)) {}
  export(spans: ReadableSpan[], done: (r: { code: 0 }) => void): void {
    for (const s of spans) {
      this.write(
        `${JSON.stringify({
          service: 'screenshot-worker',
          traceId: s.spanContext().traceId,
          spanId: s.spanContext().spanId,
          parentSpanId: s.parentSpanContext?.spanId ?? null,
          name: s.name,
          startMs: toMs(s.startTime),
          endMs: toMs(s.endTime),
          error: s.status.code === 2 ? (s.status.message ?? 'error') : undefined,
        })}\n`,
      );
    }
    done({ code: 0 });
  }
  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
const TRACER = 'screenshot-worker';

export const tracer = (): Tracer => trace.getTracer(TRACER);

/** Install providers; returns a flush/shutdown function. */
export function setupTelemetry(
  service = 'screenshot-worker',
  env: NodeJS.ProcessEnv = process.env,
): () => Promise<void> {
  const resource = resourceFromAttributes({ [ATTR_SERVICE_NAME]: service });
  const shutdowns: Array<() => Promise<void>> = [];

  if (env.OTEL_EXPORTER_OTLP_ENDPOINT && env.OTEL_TRACES_EXPORTER !== 'none') {
    const tp = new BasicTracerProvider({
      resource,
      spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter())],
    });
    trace.setGlobalTracerProvider(tp);
    shutdowns.push(() => tp.shutdown());

    const mp = new MeterProvider({
      resource,
      readers: [
        new PeriodicExportingMetricReader({
          exporter: new OTLPMetricExporter(),
          exportIntervalMillis: 15_000,
        }),
      ],
    });
    metrics.setGlobalMeterProvider(mp);
    shutdowns.push(() => mp.shutdown());
  } else if (env.OTEL_TRACES_EXPORTER === 'console') {
    const tp = new BasicTracerProvider({
      resource,
      spanProcessors: [new SimpleSpanProcessor(new JsonLinesExporter())],
    });
    trace.setGlobalTracerProvider(tp);
    shutdowns.push(() => tp.shutdown());
  }
  return async () => {
    await Promise.allSettled(shutdowns.map((f) => f()));
  };
}

/** The span context carried by an incoming `traceparent` header. */
export function extractContext(headers: Record<string, string | string[] | undefined>): Context {
  return propagator.extract(context.active(), headers, {
    get: (carrier, key) => {
      const v = carrier[key];
      return Array.isArray(v) ? v[0] : v;
    },
    keys: (carrier) => Object.keys(carrier),
  });
}

export const traceIdOf = (ctx: Context = context.active()): string | undefined => {
  const sc = trace.getSpan(ctx)?.spanContext();
  return sc && trace.isSpanContextValid(sc) ? sc.traceId : undefined;
};

/** Step durations the capture pipeline measured, in the order the pipeline ran them. */
export const STEPS = [
  ['browser.setup', 'setup_ms'],
  ['navigate', 'navigate_ms'],
  ['prepare', 'prepare_ms'],
  ['settle', 'settle_ms'],
  ['capture', 'screenshot_ms'],
  ['upload', 'upload_ms'],
] as const;

/**
 * Child spans for each pipeline step. The pipeline is sequential and reports durations, so spans
 * are laid end to end from `startMs`. `setup_ms` is what is left of the total after the named steps
 * (context creation, routes, blocker). Call after the render, with the worker span as parent.
 */
export function recordSteps(parent: Span, startMs: number, timings: Record<string, number>): void {
  const named = ['navigate_ms', 'prepare_ms', 'settle_ms', 'screenshot_ms', 'upload_ms'];
  const total = timings.total_ms ?? 0;
  const setup = Math.max(0, total - named.reduce((n, k) => n + (timings[k] ?? 0), 0));
  const durations: Record<string, number> = { ...timings, setup_ms: setup };
  const ctx = trace.setSpan(context.active(), parent);
  let at = startMs;
  for (const [name, key] of STEPS) {
    const d = durations[key];
    if (d === undefined) continue;
    const span = tracer().startSpan(name, { startTime: at }, ctx);
    span.end(at + d);
    at += d;
  }
}

export function failSpan(span: Span, code: string): void {
  span.setAttribute('error.code', code);
  span.setStatus({ code: SpanStatusCode.ERROR, message: code });
}

// --- metrics ---------------------------------------------------------------------------------

const meter = () => metrics.getMeter(TRACER);

export function recordRender(outcome: string, totalMs: number): void {
  const attrs = { outcome };
  meter().createCounter('screenshot.worker.renders').add(1, attrs);
  meter()
    .createHistogram('screenshot.worker.render.duration', { unit: 'ms' })
    .record(totalMs, attrs);
}

export function recordStep(step: string, ms: number): void {
  meter().createHistogram('screenshot.worker.step.duration', { unit: 'ms' }).record(ms, { step });
}
