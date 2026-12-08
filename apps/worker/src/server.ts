import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { SpanKind } from '@opentelemetry/api';
import { ERROR_STATUS, type ErrorCode, RenderJob, type RenderResult } from '@repo/schema';
import { Effect } from 'effect';
import type { RenderEngine } from './engine';
import { RenderError } from './errors';
import type { NetworkGuard } from './guard';
import type { ObjectStore } from './storage';
import {
  extractContext,
  failSpan,
  recordRender,
  recordStep,
  recordSteps,
  tracer,
} from './telemetry';

export interface ServerDeps {
  readonly token: string;
  readonly concurrency: number;
  readonly engine: RenderEngine;
  readonly guard: NetworkGuard;
  readonly store: ObjectStore;
  readonly log?: (msg: string, extra?: Record<string, unknown>) => void;
}

// html/markdown up to 2 Mi characters, plus injected CSS/JS and JSON overhead (the API sends up to ~6 MiB).
const MAX_BODY_BYTES = 8 * 1024 * 1024;

const digest = (s: string) => createHash('sha256').update(s).digest();

/** Constant-time bearer check (hashing first makes both inputs the same length). */
function authorized(header: string | undefined, token: string): boolean {
  const presented = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  return timingSafeEqual(digest(presented), digest(token));
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(json),
  });
  res.end(json);
}

function fail(res: ServerResponse, code: ErrorCode, message: string): void {
  send(res, ERROR_STATUS[code], { error: { code, message } });
}

async function readBody(req: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The HTTP server plus a way to stop accepting work and wait for what is running. */
export type WorkerServer = Server & {
  /** Refuse new renders (429) and resolve when none is running, or after `timeoutMs`. */
  drain(timeoutMs: number): Promise<void>;
};

export function createWorkerServer(deps: ServerDeps): WorkerServer {
  const log = deps.log ?? (() => {});
  let inFlight = 0;
  let draining = false;
  let idle: (() => void) | undefined;

  const render = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!authorized(req.headers.authorization, deps.token)) {
      return send(res, 401, { error: { code: 'internal_error', message: 'unauthorized' } });
    }
    const raw = await readBody(req);
    if (raw === undefined) return fail(res, 'invalid_options', 'The job is too large.');
    let parsed: ReturnType<typeof RenderJob.safeParse>;
    try {
      parsed = RenderJob.safeParse(JSON.parse(raw));
    } catch {
      return fail(res, 'invalid_options', 'The job is not valid JSON.');
    }
    if (!parsed.success) {
      const why = parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.') || '(job)'}: ${i.message}`)
        .join('; ');
      return fail(res, 'invalid_options', `The job is invalid. ${why}`);
    }
    const job = parsed.data;

    const remainingMs = Date.parse(job.deadline) - Date.now();
    if (remainingMs <= 0) return fail(res, 'render_timeout', 'The job deadline has passed.');

    // Capacity: refuse instead of queueing; the API's dispatcher retries until the deadline.
    if (draining || inFlight >= deps.concurrency)
      return send(res, 429, { error: { code: 'render_capacity_exceeded', message: 'busy' } });
    inFlight++;
    const started = performance.now();
    const startedAt = Date.now();
    // Continues the API's trace: the dispatcher sent a `traceparent` header with the job.
    const span = tracer().startSpan(
      'worker.render',
      {
        kind: SpanKind.SERVER,
        startTime: startedAt,
        attributes: { job_id: job.job_id, format: job.options.format },
      },
      extractContext(req.headers),
    );
    // All zeros means tracing is off; leave trace_id out of the logs then.
    const rawTraceId = span.spanContext().traceId;
    const traceId = /^0+$/.test(rawTraceId) ? undefined : rawTraceId;
    try {
      const out = await Effect.runPromise(
        deps.engine.render(job, deps.guard).pipe(Effect.timeout(remainingMs)),
      ).catch((e: unknown) => {
        // Effect.timeout fails with a TimeoutError; anything else is already a RenderError.
        if (e instanceof RenderError) throw e;
        if (
          typeof e === 'object' &&
          e !== null &&
          (e as { _tag?: string })._tag === 'TimeoutError'
        ) {
          throw new RenderError('render_timeout', 'The render did not finish in time.');
        }
        throw e;
      });
      const uploadStart = performance.now();
      try {
        await deps.store.put(job.object_key, out.bytes, {
          contentType: out.mime,
          // ttl=0 marks a render cut short by its time budget: the API never serves it from cache.
          ttlSeconds: out.truncated ? 0 : job.ttl_seconds,
          // Bounded by the job's own deadline (plus grace), so a stalled store cannot pin the slot.
          signal: AbortSignal.timeout(
            Math.max(5_000, Date.parse(job.deadline) - Date.now() + 5_000),
          ),
        });
      } catch (e) {
        // Not the customer's fault and not final: a 503 without an error code is retried by the API.
        failSpan(span, 'storage_unavailable');
        span.end();
        recordRender('error', performance.now() - started);
        log('upload failed', { job_id: job.job_id, trace_id: traceId, err: String(e) });
        return send(res, 503, { status: 'storage_unavailable' });
      }
      const result: RenderResult = {
        key: job.object_key,
        size: out.bytes.length,
        mime: out.mime,
        timings: {
          ...out.timings,
          upload_ms: Math.round(performance.now() - uploadStart),
          total_ms: Math.round(performance.now() - started),
        },
      };
      recordSteps(span, startedAt, result.timings ?? {});
      span.setAttribute('bytes', result.size);
      span.end(startedAt + (result.timings?.total_ms ?? 0));
      recordRender('ok', result.timings?.total_ms ?? 0);
      for (const [step, ms] of Object.entries(result.timings ?? {})) recordStep(step, ms);
      log('rendered', {
        job_id: job.job_id,
        trace_id: traceId,
        size: result.size,
        ...result.timings,
      });
      return send(res, 200, result);
    } catch (e) {
      const code = e instanceof RenderError ? e.code : 'internal_error';
      failSpan(span, code);
      span.end();
      recordRender('error', performance.now() - started);
      if (e instanceof RenderError) {
        log('render failed', { job_id: job.job_id, trace_id: traceId, code: e.code });
        return fail(res, e.code, e.message);
      }
      log('render crashed', { job_id: job.job_id, trace_id: traceId, err: String(e) });
      return fail(res, 'internal_error', 'The render failed.');
    } finally {
      inFlight--;
      if (inFlight === 0) idle?.();
    }
  };

  const server = createServer((req, res) => {
    const url = req.url?.split('?')[0];
    if (req.method === 'GET' && url === '/healthz') {
      const healthy = deps.engine.healthy() && !draining;
      return send(res, healthy ? 200 : 503, {
        status: healthy ? 'ok' : draining ? 'draining' : 'unhealthy',
      });
    }
    if (req.method === 'POST' && url === '/render') {
      render(req, res).catch((e) => {
        log('unhandled', { err: String(e) });
        if (!res.headersSent) fail(res, 'internal_error', 'The render failed.');
      });
      return;
    }
    send(res, 404, { error: { code: 'internal_error', message: 'not found' } });
  });
  return Object.assign(server, {
    drain(timeoutMs: number): Promise<void> {
      draining = true;
      if (inFlight === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        idle = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    },
  });
}
