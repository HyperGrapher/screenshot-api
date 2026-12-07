import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { RenderJob } from '@repo/schema';
import { Effect } from 'effect';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RenderError } from '../errors';
import { createGuard, type NetworkGuard } from '../guard';
import { createChromiumEngine } from './chromium';

const chromePath = process.env.CHROME_PATH;
const open: NetworkGuard = { check: async () => ({ ok: true }) };

describe.skipIf(!chromePath)('chromium engine (CHROME_PATH)', () => {
  const engine = createChromiumEngine({ executablePath: chromePath as string, blocking: false });
  let fixture: Server;
  let base: string;
  const hits: string[] = [];

  beforeAll(async () => {
    fixture = createServer((req, res) => {
      hits.push(req.url ?? '');
      if (req.url === '/tall') {
        res.setHeader('Content-Type', 'text/html');
        return res.end(
          '<body style="margin:0"><div style="height:3000px;background:linear-gradient(red,blue)"></div></body>',
        );
      }
      if (req.url === '/missing') {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/html');
        return res.end('<h1>not found page</h1>');
      }
      if (req.url === '/slow') return void setTimeout(() => res.end('late'), 10_000);
      if (req.url === '/dark') {
        res.setHeader('Content-Type', 'text/html');
        return res.end(
          '<style>body{margin:0;background:white}@media (prefers-color-scheme:dark){body{background:black}}</style><div style="height:100px"></div>',
        );
      }
      res.setHeader('Content-Type', 'text/html');
      res.end('<body style="margin:0;background:#c00"><h1>hi</h1></body>');
    }).listen(0, '127.0.0.1');
    await new Promise((r) => fixture.once('listening', r));
    base = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;
    await engine.start();
  }, 30_000);

  afterAll(async () => {
    fixture?.closeAllConnections();
    fixture?.close();
    await engine.stop();
  });

  const job = (path: string, options: Record<string, unknown> = {}, deadlineMs = 25_000) =>
    RenderJob.parse({
      job_id: 'j',
      user_id: 'u',
      cache_key: 'k',
      object_key: 'renders/u/k.png',
      options: { url: `${base}${path}`, ...options },
      ttl_seconds: 60,
      deadline: new Date(Date.now() + deadlineMs).toISOString(),
    });
  const run = (j: ReturnType<typeof job>, guard: NetworkGuard = open) =>
    Effect.runPromise(engine.render(j, guard));

  // PNG header: width at bytes 16-19, height at 20-23.
  const dims = (png: Buffer) => ({ w: png.readUInt32BE(16), h: png.readUInt32BE(20) });

  it('renders a PNG at the requested viewport', async () => {
    const out = await run(job('/', { viewport_width: 640, viewport_height: 480 }));
    expect(out.mime).toBe('image/png');
    expect(out.bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(dims(out.bytes)).toEqual({ w: 640, h: 480 });
    expect(out.timings.navigate_ms).toBeGreaterThanOrEqual(0);
  }, 30_000);

  it('applies device_scale_factor', async () => {
    const out = await run(
      job('/', { viewport_width: 300, viewport_height: 200, device_scale_factor: 2 }),
    );
    expect(dims(out.bytes)).toEqual({ w: 600, h: 400 });
  }, 30_000);

  it('captures the whole page when full_page is set', async () => {
    const out = await run(
      job('/tall', { viewport_width: 400, viewport_height: 300, full_page: true }),
    );
    expect(dims(out.bytes)).toEqual({ w: 400, h: 3000 });
    const short = await run(job('/tall', { viewport_width: 400, viewport_height: 300 }));
    expect(dims(short.bytes).h).toBe(300);
  }, 30_000);

  it('emits jpeg and webp', async () => {
    const jpeg = await run(job('/', { format: 'jpeg' }));
    expect(jpeg.mime).toBe('image/jpeg');
    expect([jpeg.bytes[0], jpeg.bytes[1]]).toEqual([0xff, 0xd8]);
    const webp = await run(job('/', { format: 'webp' }));
    expect(webp.mime).toBe('image/webp');
    expect(webp.bytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(webp.bytes.subarray(8, 12).toString('ascii')).toBe('WEBP');
  }, 30_000);

  it('honours dark_mode', async () => {
    const light = await run(job('/dark', { viewport_width: 100, viewport_height: 100 }));
    const dark = await run(
      job('/dark', { viewport_width: 100, viewport_height: 100, dark_mode: true }),
    );
    expect(dark.bytes.equals(light.bytes)).toBe(false);
  }, 30_000);

  it('still renders pages that answer 4xx (metering rule)', async () => {
    const out = await run(job('/missing'));
    expect(out.bytes.length).toBeGreaterThan(100);
  }, 30_000);

  it('maps a dead host to navigation_failed without leaking details', async () => {
    const dead = RenderJob.parse({ ...job('/'), options: { url: 'http://127.0.0.1:1/' } });
    const e = await run(dead).catch((x) => x);
    expect(e).toBeInstanceOf(RenderError);
    expect((e as RenderError).code).toBe('navigation_failed');
    expect((e as RenderError).message).not.toMatch(/127\.0\.0\.1/);
  }, 30_000);

  it('reports an unresolvable public host as navigation_failed, not blocked_destination', async () => {
    const guard = createGuard(async () => {
      throw new Error('NXDOMAIN');
    });
    const dead = RenderJob.parse({
      ...job('/'),
      options: { url: 'https://no-such-host.example/' },
    });
    const e = await run(dead, guard).catch((x) => x);
    expect(e).toBeInstanceOf(RenderError);
    expect((e as RenderError).code).toBe('navigation_failed');
    expect((e as RenderError).message).toMatch(/could not be resolved/);
  }, 30_000);

  it('maps a page that never finishes to render_timeout', async () => {
    const e = await run(job('/slow', {}, 2_500)).catch((x) => x);
    expect(e).toBeInstanceOf(RenderError);
    expect((e as RenderError).code).toBe('render_timeout');
  }, 30_000);

  it('blocks private destinations with the real guard and never contacts them', async () => {
    hits.length = 0;
    const e = await run(job('/secret'), createGuard()).catch((x) => x);
    expect(e).toBeInstanceOf(RenderError);
    expect((e as RenderError).code).toBe('blocked_destination');
    expect(hits).toEqual([]); // loopback fixture was never fetched
  }, 30_000);

  it('blocks private subresources but still renders the page', async () => {
    const publicish: NetworkGuard = {
      check: async (u) =>
        u.includes('/leak') ? { ok: false, kind: 'blocked', reason: 'blocked' } : { ok: true },
    };
    hits.length = 0;
    const html = encodeURIComponent('<img src="/leak"><h1>ok</h1>');
    const out = await run(job(`/?${html}`), publicish);
    expect(out.bytes.length).toBeGreaterThan(100);
    expect(hits).not.toContain('/leak');
  }, 30_000);

  it('recovers when the browser has crashed', async () => {
    await engine.stop();
    expect(engine.healthy()).toBe(false);
    const out = await run(job('/'));
    expect(out.bytes.length).toBeGreaterThan(100);
    expect(engine.healthy()).toBe(true);
  }, 30_000);
});
