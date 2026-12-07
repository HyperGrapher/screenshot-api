import type { AddressInfo } from 'node:net';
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
    name: 'chromium',
    start: async () => {},
    stop: async () => {},
    healthy: () => true,
    render: behaviour,
  };
}

const ok = () => Effect.succeed({ bytes: png, mime: 'image/png', timings: { navigate_ms: 5 } });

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
