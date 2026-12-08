import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { RenderJob, RenderResult, WorkerError } from '@repo/schema';
import { Effect } from 'effect';
import { afterEach, describe, expect, it } from 'vitest';
import type { RenderEngine } from './engine';
import { RenderError } from './errors';
import { createWorkerServer } from './server';
import type { ObjectStore, PutOptions } from './storage';

interface Body {
  error: { code: string };
  key: string;
  size: number;
  mime: string;
  timings: Record<string, number>;
}
const json = async (res: Response) => (await res.json()) as Body;

const png = Buffer.from('\x89PNG-test');
const job = (over: Record<string, unknown> = {}) => ({
  job_id: 'j1',
  user_id: 'u1',
  cache_key: 'ck',
  object_key: 'renders/u1/ck.png',
  options: { url: 'https://example.com' },
  ttl_seconds: 3600,
  deadline: new Date(Date.now() + 20_000).toISOString(),
  ...over,
});

function fakeEngine(
  behaviour: () => Effect.Effect<
    { bytes: Buffer; mime: string; timings: Record<string, number> },
    RenderError
  >,
): RenderEngine {
  return {
    start: async () => {},
    stop: async () => {},
    healthy: () => true,
    render: behaviour,
  };
}

const okOutput = { bytes: png, mime: 'image/png', timings: { navigate_ms: 5 } };
const ok = () => Effect.succeed(okOutput);

describe('worker server', () => {
  const stops: Array<() => void> = [];
  afterEach(() => {
    for (const s of stops.splice(0)) s();
  });

  async function start(engine: RenderEngine, concurrency = 1) {
    const puts: Array<{ key: string; body: Buffer; opts: PutOptions }> = [];
    const store: ObjectStore = {
      put: async (key, body, opts) => void puts.push({ key, body, opts }),
    };
    const server = createWorkerServer({
      token: 'secret',
      concurrency,
      engine,
      guard: { check: async () => ({ ok: true }) },
      store,
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    stops.push(() => server.closeAllConnections?.() ?? server.close());
    stops.push(() => server.close());
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (body: unknown, token: string | null = 'secret') =>
      fetch(`${base}/render`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });
    return { base, post, puts };
  }

  it('renders, uploads with ttl metadata and returns the result', async () => {
    const { post, puts } = await start(fakeEngine(ok));
    const res = await post(job());
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ key: 'renders/u1/ck.png', size: png.length, mime: 'image/png' });
    expect(body.timings.navigate_ms).toBe(5);
    expect(body.timings.total_ms).toBeGreaterThanOrEqual(0);
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({
      key: 'renders/u1/ck.png',
      opts: { contentType: 'image/png', ttlSeconds: 3600 },
    });
  });

  it('uploads a budget-truncated render with ttl=0 so it is never served from cache', async () => {
    const { post, puts } = await start(
      fakeEngine(() => Effect.succeed({ ...okOutput, truncated: true })),
    );
    expect((await post(job())).status).toBe(200);
    expect(puts[0]?.opts).toMatchObject({ ttlSeconds: 0 });
  });

  it('rejects missing and wrong tokens before doing any work', async () => {
    let rendered = 0;
    const { post } = await start(
      fakeEngine(() => {
        rendered++;
        return ok();
      }),
    );
    expect((await post(job(), null)).status).toBe(401);
    expect((await post(job(), 'wrong')).status).toBe(401);
    expect((await post(job(), 'secre')).status).toBe(401);
    expect(rendered).toBe(0);
  });

  it('rejects invalid jobs with 400 invalid_options', async () => {
    const { post } = await start(fakeEngine(ok));
    for (const bad of [
      '{nope',
      JSON.stringify(job({ options: { url: 'file:///etc/passwd' } })),
      JSON.stringify({}),
    ]) {
      const res = await post(bad);
      expect(res.status).toBe(400);
      expect((await json(res)).error.code).toBe('invalid_options');
    }
  });

  it('drops jobs whose deadline has passed', async () => {
    let rendered = 0;
    const { post } = await start(
      fakeEngine(() => {
        rendered++;
        return ok();
      }),
    );
    const res = await post(job({ deadline: new Date(Date.now() - 1_000).toISOString() }));
    expect(res.status).toBe(503);
    expect((await json(res)).error.code).toBe('render_timeout');
    expect(rendered).toBe(0);
  });

  it('answers 429 when at capacity and recovers afterwards', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { post } = await start(
      fakeEngine(() => Effect.promise(() => gate).pipe(Effect.flatMap(ok))),
      1,
    );
    const first = post(job());
    await new Promise((r) => setTimeout(r, 50));
    const second = await post(job({ job_id: 'j2' }));
    expect(second.status).toBe(429);
    release();
    expect((await first).status).toBe(200);
    expect((await post(job({ job_id: 'j3' }))).status).toBe(200);
  });

  it('maps RenderError codes to their HTTP status', async () => {
    for (const [code, status] of [
      ['blocked_destination', 422],
      ['navigation_failed', 422],
      ['render_timeout', 503],
    ] as const) {
      const { post } = await start(fakeEngine(() => Effect.fail(new RenderError(code, 'x'))));
      const res = await post(job());
      expect(res.status).toBe(status);
      expect((await json(res)).error.code).toBe(code);
    }
  });

  it('turns an engine that outlives the deadline into render_timeout', async () => {
    const { post } = await start(fakeEngine(() => Effect.never));
    const res = await post(job({ deadline: new Date(Date.now() + 300).toISOString() }));
    expect(res.status).toBe(503);
    expect((await json(res)).error.code).toBe('render_timeout');
  });

  it('hides crash details behind internal_error', async () => {
    const { post } = await start(fakeEngine(() => Effect.die(new Error('secret stack /srv/app'))));
    const res = await post(job());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await json(res))).not.toContain('/srv/app');
  });

  it('serves /healthz and 404s everything else', async () => {
    const { base } = await start(fakeEngine(ok));
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    expect((await fetch(`${base}/nope`)).status).toBe(404);
    expect((await fetch(`${base}/render`)).status).toBe(404);
  });
});

describe('worker server lifecycle', () => {
  const stops: Array<() => void> = [];
  afterEach(() => {
    for (const s of stops.splice(0)) s();
  });
  const body = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      job_id: 'j1',
      user_id: 'u1',
      cache_key: 'ck',
      object_key: 'renders/u1/ck.png',
      options: { url: 'https://example.com' },
      ttl_seconds: 3600,
      deadline: new Date(Date.now() + 20_000).toISOString(),
      ...over,
    });
  async function boot(engine: RenderEngine, store: ObjectStore) {
    const server = createWorkerServer({
      token: 'secret',
      concurrency: 1,
      engine,
      guard: { check: async () => ({ ok: true }) },
      store,
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    stops.push(() => server.closeAllConnections());
    stops.push(() => server.close());
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (b: string) =>
      fetch(`${base}/render`, {
        method: 'POST',
        headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' },
        body: b,
      });
    return { server, base, post };
  }
  const slow = (ms: number): RenderEngine => ({
    start: async () => {},
    stop: async () => {},
    healthy: () => true,
    render: () =>
      Effect.promise(
        () =>
          new Promise<{ bytes: Buffer; mime: string; timings: Record<string, number> }>((r) =>
            setTimeout(() => r({ bytes: png, mime: 'image/png', timings: {} }), ms),
          ),
      ),
  });
  const okStore: ObjectStore = { put: async () => {} };

  it('drains in-flight renders on shutdown', async () => {
    const { server, base, post } = await boot(slow(300), okStore);
    const first = post(body());
    await new Promise((r) => setTimeout(r, 50));
    const draining = server.drain(5_000);
    expect((await post(body())).status).toBe(429); // new work is refused...
    expect((await fetch(`${base}/healthz`)).status).toBe(503); // ...and the instance says so
    let finished = false;
    void draining.then(() => {
      finished = true;
    });
    expect((await first).status).toBe(200); // the running render completes
    await draining;
    expect(finished).toBe(true);
  });

  it('drain gives up after its timeout', async () => {
    const { server, post } = await boot(slow(2_000), okStore);
    post(body()).catch(() => {}); // torn down with the server
    await new Promise((r) => setTimeout(r, 50));
    const t = Date.now();
    await server.drain(150);
    expect(Date.now() - t).toBeLessThan(1_000);
  });

  it('bounds the upload and frees the slot', async () => {
    const stuck: ObjectStore = {
      put: (_k, _b, o) =>
        new Promise((_res, rej) => {
          o.signal?.addEventListener('abort', () => rej(new Error('aborted')));
        }),
    };
    const { post } = await boot(slow(0), stuck);
    // deadline 1 s away: the upload is aborted 5 s after it (grace), the test only needs the abort wiring
    const started = Date.now();
    const res = await post(body({ deadline: new Date(Date.now() + 1_000).toISOString() }));
    expect(res.status).toBe(503);
    expect(Date.now() - started).toBeLessThan(9_000);
    // The slot was released: the next job is accepted (it stalls and is aborted the same way)
    const next = await post(body({ deadline: new Date(Date.now() + 1_000).toISOString() }));
    expect(next.status).toBe(503);
  }, 30_000);

  it('says why a job is invalid', async () => {
    const { post } = await boot(slow(0), okStore);
    const res = await post(JSON.stringify({ job_id: 'x' }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(
      /options|object_key/,
    );
  });
});

describe('Go↔worker wire format', () => {
  // Written by apps/api/internal/jobs TestJobGolden; fails here when either side renames a field.
  const golden = JSON.parse(
    readFileSync(new URL('../../../testdata/render-job.json', import.meta.url), 'utf8'),
  );
  it('parses the job the Go API sends', () => {
    const parsed = RenderJob.parse(golden.job);
    expect(parsed).toMatchObject({
      job_id: 'job_1',
      ttl_seconds: 3600,
      options: { full_page: true },
    });
  });
  it('parses the result and error envelopes', () => {
    expect(RenderResult.parse(golden.result).timings?.total_ms).toBe(900);
    expect(WorkerError.parse(golden.error).error.code).toBe('render_timeout');
  });
});
