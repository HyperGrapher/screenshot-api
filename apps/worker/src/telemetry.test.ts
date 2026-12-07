import { context, trace } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractContext, recordSteps, traceIdOf, tracer } from './telemetry';

const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
beforeAll(() => {
  trace.setGlobalTracerProvider(provider);
});
afterAll(() => provider.shutdown());

describe('worker tracing', () => {
  it('continues the trace from an incoming traceparent', () => {
    const ctx = extractContext({
      traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
    });
    expect(traceIdOf(ctx)).toBe('0af7651916cd43dd8448eb211c80319c');
    const span = tracer().startSpan('worker.render', {}, ctx);
    expect(span.spanContext().traceId).toBe('0af7651916cd43dd8448eb211c80319c');
    span.end();
    expect(exporter.getFinishedSpans().at(-1)?.parentSpanContext?.spanId).toBe('b7ad6b7169203331');
  });

  it('starts a fresh trace without a header', () => {
    expect(traceIdOf(extractContext({}))).toBeUndefined();
  });

  it('lays step spans end to end under the worker span, setup being the remainder', () => {
    exporter.reset();
    const root = tracer().startSpan('worker.render', { startTime: 1_000 });
    recordSteps(root, 1_000, {
      navigate_ms: 300,
      prepare_ms: 50,
      screenshot_ms: 100,
      upload_ms: 40,
      total_ms: 600,
    });
    root.end(1_600);
    const spans = exporter.getFinishedSpans();
    const steps = spans.filter((s) => s.name !== 'worker.render');
    expect(steps.map((s) => s.name)).toEqual([
      'browser.setup',
      'navigate',
      'prepare',
      'capture',
      'upload',
    ]);
    const ms = (s: (typeof spans)[number]) =>
      Math.round(
        s.endTime[0] * 1e3 + s.endTime[1] / 1e6 - (s.startTime[0] * 1e3 + s.startTime[1] / 1e6),
      );
    expect(steps.map(ms)).toEqual([110, 300, 50, 100, 40]);
    for (const s of steps) {
      expect(s.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
      expect(s.spanContext().traceId).toBe(root.spanContext().traceId);
    }
    expect(context.active()).toBeDefined();
  });
});
