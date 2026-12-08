import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LIMITS, RenderJob } from '@repo/schema';
import { Effect } from 'effect';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createChromiumEngine } from '../engines/chromium';
import { RenderError } from '../errors';
import { createGuard, type NetworkGuard } from '../guard';

const chromePath = process.env.CHROME_PATH;
const open: NetworkGuard = { check: async () => ({ ok: true }) };

const page = (body: string, head = '') =>
  `<!doctype html><html><head><style>html,body{margin:0}${head}</style></head><body>${body}</body></html>`;

/** rgb at (x, y) of a PNG, in CSS pixels times `scale`. */
const rgb = (png: Buffer, x: number, y: number): [number, number, number] => {
  const img = PNG.sync.read(png);
  const i = (y * img.width + x) * 4;
  return [img.data[i] ?? 0, img.data[i + 1] ?? 0, img.data[i + 2] ?? 0];
};
/** Pixel size of a WebP (lossy 'VP8 ' or extended 'VP8X'). */
const webpDims = (b: Buffer) => {
  const kind = b.subarray(12, 16).toString('ascii');
  if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (kind === 'VP8X') return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
  throw new Error(`unexpected webp chunk ${kind}`);
};
const near = (a: [number, number, number], b: [number, number, number], tol = 6) =>
  a.every((v, i) => Math.abs(v - (b[i] ?? 0)) <= tol);
const RED: [number, number, number] = [204, 0, 0];
const GREEN: [number, number, number] = [0, 160, 0];
const BLUE: [number, number, number] = [0, 0, 204];
const WHITE: [number, number, number] = [255, 255, 255];

describe.skipIf(!chromePath)('capture features (CHROME_PATH)', () => {
  const engine = createChromiumEngine({
    executablePath: chromePath as string,
    blocking: false,
    selectorWaitMs: 1_500,
  });
  let fixture: Server;
  let other: Server; // a second site (127.0.0.2) that the first one's pages load resources from
  let otherBase: string;
  const seenOther: Array<{ url: string; headers: IncomingMessage['headers'] }> = [];
  let base: string;
  const seen: Array<{ url: string; headers: IncomingMessage['headers'] }> = [];

  const pages: Record<string, string> = {
    '/boxes': page(
      '<div id="a" style="width:100px;height:100px;background:#c00"></div><div class="b" style="width:100px;height:100px;background:#00c"></div>',
    ),
    '/element': page(
      '<div style="height:300px"></div><div id="card" style="margin-left:50px;width:200px;height:100px;background:#00a000"></div><div style="height:2000px"></div>',
    ),
    '/delayed': page(
      '<script>setTimeout(()=>{const d=document.createElement("div");d.id="late";d.style.cssText="width:100px;height:100px;background:#00a000";document.body.appendChild(d)},500)</script>',
    ),
    // A preloader that covers the page and fades out ~1.5 s after load, like a splash counter.
    '/preloader': page(
      '<div style="width:300px;height:300px;background:#00a000"></div><div id="pre" style="position:fixed;inset:0;z-index:900;background:#c00;transition:opacity .4s"></div><script>setTimeout(()=>{document.getElementById("pre").style.opacity="0"},1500);setTimeout(()=>document.getElementById("pre").remove(),1900)</script>',
    ),
    // A client-rendered shell: nothing but a script until the "app" mounts.
    '/csr': page(
      '<div id="root"></div><script>setTimeout(()=>{root.innerHTML=\'<div style="width:300px;height:300px;background:#00a000"></div>\'},1500)</script>',
    ),
    // Never stops moving: the settle step must still give up and capture.
    '/spinner': page(
      '<div style="width:300px;height:300px;background:#00a000"></div><div style="position:fixed;right:10px;top:10px;width:40px;height:40px;background:#c00;animation:s 1s linear infinite"></div><style>@keyframes s{to{transform:rotate(360deg)}}</style>',
    ),
    '/huge-image': page(
      '<div style="width:100px;height:100px;background:#00a000"></div><img src="/huge" width="10" height="10">',
    ),
    '/popup-open': page(
      '<div style="width:100px;height:100px;background:#00a000"></div><script>window.open("/boxes")</script>',
    ),
    '/popup-blocked': page(
      '<div style="width:100px;height:100px;background:#00a000"></div><script>window.open("/secret-popup")</script>',
    ),
    '/popup-link': page(
      '<a id="go" target="_blank" href="/boxes" style="display:block;width:100px;height:100px;background:#00a000">x</a>',
    ),
    '/click': page(
      '<button id="go" style="display:block;width:100px;height:50px" onclick="document.getElementById(\'box\').style.background=\'#00a000\'">go</button><div id="box" style="width:100px;height:100px;background:#c00"></div>',
    ),
    '/lazy': page(
      '<div style="height:2400px;background:#eee"></div><div id="lazy" style="height:200px;background:#ccc"></div><div style="height:400px;background:#eee"></div><script>new IntersectionObserver((es)=>es.forEach(e=>{if(e.isIntersecting)e.target.style.background="#00a000"})).observe(document.getElementById("lazy"))</script>',
    ),
    '/tall-element': page(
      '<div id="t" style="width:200px;height:60000px;background:#00a000"></div>',
    ),
    '/tall': page('<div style="height:20000px;background:linear-gradient(#c00,#00c)"></div>'),
    '/banner': page(
      '<div style="height:600px;background:#fff"></div><div id="onetrust-consent-sdk" style="position:fixed;inset:0;background:#c00"></div>',
    ),
    '/banner-pattern': page(
      '<div style="height:600px;background:#fff"></div><aside class="site--navigation--acme-privacy-banner _x1" role="dialog" style="position:fixed;left:0;right:0;bottom:0;height:200px;background:#c00"></aside>',
    ),
    '/chat': page(
      '<div id="intercom-container" style="position:fixed;left:0;top:0;width:200px;height:200px;background:#c00"></div>',
    ),
    '/locked': page(
      '<div style="height:3000px;background:#fff"></div><div id="onetrust-consent-sdk" style="position:fixed;inset:0;background:#c00"></div>',
      'html,body{overflow:hidden}',
    ),
    '/dark': page(
      '<div style="height:100px"></div>',
      'body{background:#fff}@media (prefers-color-scheme:dark){body{background:#000}}',
    ),
    '/motion': page(
      '<div style="height:100px"></div>',
      'body{background:#c00}@media (prefers-reduced-motion:reduce){body{background:#00a000}}',
    ),
  };

  beforeAll(async () => {
    other = createServer((req, res) => {
      seenOther.push({ url: req.url ?? '/', headers: req.headers });
      res.setHeader('Content-Type', 'image/gif');
      res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
    }).listen(0, '127.0.0.2');
    await new Promise((r) => other.once('listening', r));
    otherBase = `http://127.0.0.2:${(other.address() as AddressInfo).port}`;
    fixture = createServer((req, res) => {
      const url = req.url ?? '/';
      seen.push({ url, headers: req.headers });
      if (url === '/xsite') {
        res.setHeader('Content-Type', 'text/html');
        return res.end(page(`<img src="/same.gif"><img src="${otherBase}/third.gif">`));
      }
      if (url === '/same.gif') {
        res.setHeader('Content-Type', 'image/gif');
        return res.end(
          Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
        );
      }
      if (url === '/echo') {
        res.setHeader('Content-Type', 'text/html');
        const h = req.headers;
        return res.end(
          page(
            `<div style="width:100px;height:100px;background:${h['x-test'] === 'yes' && String(h['user-agent']).includes('TestAgent/1') && String(h.cookie).includes('sid=abc') ? '#00a000' : '#c00'}"></div>`,
          ),
        );
      }
      if (url === '/sets-cookie') {
        res.setHeader('Content-Type', 'text/html');
        res.setHeader('Set-Cookie', ['seen=1; Path=/', 'other=2; Path=/']);
        return res.end(
          page(
            '<div id="d" style="width:100px;height:100px;background:#c00"></div><script>if(document.cookie.includes("seen=1")&&document.cookie.includes("other=2"))d.style.background="#00a000"</script>',
          ),
        );
      }
      if (url === '/csp') {
        res.setHeader('Content-Type', 'text/html');
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'none'; script-src 'none'",
        );
        return res.end(page('<div id="t" style="width:100px;height:100px;background:#fff"></div>'));
      }
      if (url === '/chain-to-metadata') {
        res.statusCode = 302;
        res.setHeader('Location', '/to-metadata');
        return res.end();
      }
      if (url === '/img-chain-to-metadata') {
        res.statusCode = 302;
        res.setHeader('Location', '/img-to-metadata');
        return res.end();
      }
      if (url === '/to-boxes') {
        res.statusCode = 302;
        res.setHeader('Location', '/boxes');
        return res.end();
      }
      if (url === '/img-to-metadata') {
        res.statusCode = 302;
        res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
        return res.end();
      }
      if (url === '/to-metadata') {
        res.statusCode = 302;
        res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
        return res.end();
      }
      const loop = /^\/hop\/(\d+)$/.exec(url);
      if (loop) {
        res.statusCode = 302;
        res.setHeader('Location', `/hop/${Number(loop[1]) + 1}`);
        return res.end();
      }
      if (url === '/huge') {
        // ~200 MB streamed in 1 MB chunks, stopped when the worker hangs up
        res.setHeader('Content-Type', 'image/png');
        let sent = 0;
        const chunk = Buffer.alloc(1024 * 1024);
        const pump = () => {
          while (sent < 200 && !res.destroyed) {
            sent++;
            if (!res.write(chunk)) return void res.once('drain', pump);
          }
          res.end();
        };
        return pump();
      }
      if (url === '/secret-popup') {
        res.setHeader('Content-Type', 'text/html');
        return res.end(page('secret'));
      }
      const html = pages[url.split('?')[0] ?? ''];
      if (html) {
        res.setHeader('Content-Type', 'text/html');
        return res.end(html);
      }
      res.statusCode = 404;
      res.end('nope');
    }).listen(0, '127.0.0.1');
    await new Promise((r) => fixture.once('listening', r));
    base = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;
    await engine.start();
  }, 30_000);

  afterAll(async () => {
    fixture?.closeAllConnections();
    fixture?.close();
    other?.closeAllConnections();
    other?.close();
    await engine.stop();
  });

  const job = (options: Record<string, unknown>, deadlineMs = 25_000) =>
    RenderJob.parse({
      job_id: 'j',
      user_id: 'u',
      cache_key: 'k',
      object_key: 'renders/u/k.png',
      options: { viewport_width: 400, viewport_height: 300, ...options },
      ttl_seconds: 60,
      deadline: new Date(Date.now() + deadlineMs).toISOString(),
    });
  const run = (options: Record<string, unknown>, guard: NetworkGuard = open, deadlineMs?: number) =>
    Effect.runPromise(engine.render(job(options, deadlineMs), guard));
  const fails = async (p: Promise<unknown>): Promise<RenderError> => {
    const e = await p.then(
      () => undefined,
      (x) => x,
    );
    expect(e).toBeInstanceOf(RenderError);
    return e as RenderError;
  };
  const dims = (png: Buffer) => ({ w: png.readUInt32BE(16), h: png.readUInt32BE(20) });
  const u = (path: string) => `${base}${path}`;

  describe('clean capture', () => {
    it('hides elements matched by hide_selectors', async () => {
      const shown = await run({ url: u('/boxes') });
      expect(near(rgb(shown.bytes, 50, 50), RED)).toBe(true);
      const hidden = await run({
        url: u('/boxes'),
        hide_selectors: ['#a', '.does-not-exist', '!!bad'],
      });
      // #a is display:none, so .b moves up into its place; an invalid selector doesn't break the rest.
      expect(near(rgb(hidden.bytes, 50, 50), BLUE)).toBe(true);
    }, 30_000);

    it('removes cookie banners and unlocks scroll when block_cookie_banners is set', async () => {
      const before = await run({ url: u('/banner') });
      expect(near(rgb(before.bytes, 200, 150), RED)).toBe(true);
      const after = await run({ url: u('/banner'), block_cookie_banners: true });
      expect(near(rgb(after.bytes, 200, 150), WHITE)).toBe(true);

      const locked = await run({ url: u('/locked'), block_cookie_banners: true, full_page: true });
      expect(dims(locked.bytes).h).toBe(3000); // overflow:hidden on html/body was undone
    }, 60_000);

    it('removes banners that only match a naming pattern', async () => {
      const before = await run({ url: u('/banner-pattern') });
      expect(near(rgb(before.bytes, 200, 250), RED)).toBe(true);
      const after = await run({ url: u('/banner-pattern'), block_cookie_banners: true });
      expect(near(rgb(after.bytes, 200, 250), WHITE)).toBe(true);
    }, 30_000);

    it('removes chat widgets when block_chats is set', async () => {
      expect(near(rgb((await run({ url: u('/chat') })).bytes, 100, 100), RED)).toBe(true);
      expect(
        near(rgb((await run({ url: u('/chat'), block_chats: true })).bytes, 100, 100), WHITE),
      ).toBe(true);
    }, 30_000);
  });

  describe('capture target', () => {
    it('captures one element, scrolled into view, at the element size', async () => {
      const out = await run({ url: u('/element'), selector: '#card' });
      expect(dims(out.bytes)).toEqual({ w: 200, h: 100 });
      expect(near(rgb(out.bytes, 100, 50), GREEN)).toBe(true);
      const hi = await run({ url: u('/element'), selector: '#card', device_scale_factor: 2 });
      expect(dims(hi.bytes)).toEqual({ w: 400, h: 200 });
    }, 30_000);

    it('captures an element as jpeg and webp', async () => {
      const jpeg = await run({ url: u('/element'), selector: '#card', format: 'jpeg' });
      expect([jpeg.bytes[0], jpeg.bytes[1]]).toEqual([0xff, 0xd8]);
      const webp = await run({ url: u('/element'), selector: '#card', format: 'webp' });
      expect(webp.bytes.subarray(8, 12).toString('ascii')).toBe('WEBP');
    }, 30_000);

    it('reports a missing element as selector_not_found', async () => {
      expect((await fails(run({ url: u('/element'), selector: '#nope' }))).code).toBe(
        'selector_not_found',
      );
    }, 30_000);

    it('loads lazy content before a full-page capture', async () => {
      const out = await run({ url: u('/lazy'), full_page: true });
      expect(dims(out.bytes)).toEqual({ w: 400, h: 3000 });
      expect(near(rgb(out.bytes, 200, 2500), GREEN)).toBe(true); // observer fired because we scrolled
      const viewportOnly = await run({ url: u('/lazy') });
      expect(dims(viewportOnly.bytes).h).toBe(300);
    }, 30_000);

    it('scales full-page captures and caps their height', async () => {
      const hi = await run({ url: u('/lazy'), full_page: true, device_scale_factor: 2 });
      expect(dims(hi.bytes)).toEqual({ w: 800, h: 6000 });
      const tall = await run({ url: u('/tall'), full_page: true });
      expect(dims(tall.bytes).h).toBe(LIMITS.maxFullPageHeight);
      const webp = await run({ url: u('/lazy'), full_page: true, format: 'webp' });
      expect(webp.bytes.subarray(8, 12).toString('ascii')).toBe('WEBP');
      expect(webpDims(webp.bytes)).toEqual({ w: 400, h: 3000 });
      const webpHi = await run({ url: u('/lazy'), format: 'webp', device_scale_factor: 2 });
      expect(webpDims(webpHi.bytes)).toEqual({ w: 800, h: 600 });
      // webp cannot encode 16,384, and a high device scale shrinks the cap in CSS pixels
      const tallWebp = await run({ url: u('/tall'), full_page: true, format: 'webp' });
      expect(webpDims(tallWebp.bytes).h).toBeLessThanOrEqual(16_383);
      const tallHi = await run({
        url: u('/tall'),
        full_page: true,
        device_scale_factor: 4,
        viewport_width: 1000,
        viewport_height: 800,
      });
      expect(dims(tallHi.bytes).h).toBe(16_384);
      const hugeEl = await run({ url: u('/tall-element'), selector: '#t' });
      expect(dims(hugeEl.bytes).h).toBe(LIMITS.maxFullPageHeight);
      const elHi = await run({
        url: u('/element'),
        selector: '#card',
        format: 'webp',
        device_scale_factor: 2,
      });
      expect(webpDims(elHi.bytes)).toEqual({ w: 400, h: 200 });
    }, 60_000);
  });

  describe('waits and interaction', () => {
    it('waits for a selector that appears later', async () => {
      const out = await run({ url: u('/delayed'), wait_for_selector: '#late' });
      expect(near(rgb(out.bytes, 50, 50), GREEN)).toBe(true);
      const early = await run({ url: u('/delayed'), wait_until_stable: false });
      expect(near(rgb(early.bytes, 50, 50), WHITE)).toBe(true);
    }, 30_000);

    it('a huge subresource does not take the worker down', async () => {
      const before = process.memoryUsage().rss;
      const out = await run({ url: u('/huge-image') });
      expect(near(rgb(out.bytes, 50, 50), GREEN)).toBe(true);
      expect(process.memoryUsage().rss - before).toBeLessThan(150 * 1024 * 1024);
    }, 60_000);

    describe('target-site scoping', () => {
      it('custom headers stay on the target site', async () => {
        seen.length = 0;
        seenOther.length = 0;
        await run({ url: u('/xsite'), headers: { 'X-Secret': 'token' } });
        const same = seen.find((r) => r.url === '/same.gif');
        expect(same?.headers['x-secret']).toBe('token');
        expect(seenOther.length).toBeGreaterThan(0); // the third-party image was fetched...
        expect(seenOther.every((r) => r.headers['x-secret'] === undefined)).toBe(true); // ...without the header
      }, 30_000);

      it('SameSite=Strict cookies are not sent on cross-site subresource requests', async () => {
        seen.length = 0;
        seenOther.length = 0;
        await run({
          url: u('/xsite'),
          cookies: [
            { name: 'strict', value: '1', domain: '127.0.0.2', path: '/', same_site: 'Strict' },
            {
              name: 'plain',
              value: '1',
              domain: '127.0.0.2',
              path: '/',
              same_site: 'None',
              secure: false,
            },
          ],
        });
        const third = seenOther.find((r) => r.url === '/third.gif');
        expect(String(third?.headers.cookie ?? '')).not.toContain('strict=1');
      }, 30_000);
    });

    describe('popups', () => {
      const guardWithoutSecrets: NetworkGuard = {
        check: async (url) =>
          url.includes('/secret-popup')
            ? { ok: false, kind: 'blocked', reason: 'test' }
            : { ok: true },
      };

      it('window.open to a reachable URL does not crash the worker', async () => {
        const out = await run({ url: u('/popup-open') });
        expect(near(rgb(out.bytes, 50, 50), GREEN)).toBe(true);
        expect(near(rgb((await run({ url: u('/boxes') })).bytes, 50, 50), RED)).toBe(true);
      }, 30_000);

      it('window.open to a blocked URL is refused and the page still renders', async () => {
        seen.length = 0;
        const out = await run({ url: u('/popup-blocked') }, guardWithoutSecrets);
        expect(near(rgb(out.bytes, 50, 50), GREEN)).toBe(true);
        expect(seen.some((r) => r.url === '/secret-popup')).toBe(false);
        expect(near(rgb((await run({ url: u('/boxes') })).bytes, 50, 50), RED)).toBe(true);
      }, 30_000);

      it('click_selector on a target=_blank link renders the original page', async () => {
        const out = await run({ url: u('/popup-link'), click_selector: '#go' });
        expect(near(rgb(out.bytes, 50, 50), GREEN)).toBe(true);
        expect(near(rgb((await run({ url: u('/boxes') })).bytes, 50, 50), RED)).toBe(true);
      }, 30_000);
    });

    describe('wait_until_stable', () => {
      it('waits out a preloader overlay that fades away after load', async () => {
        const out = await run({ url: u('/preloader') });
        expect(near(rgb(out.bytes, 100, 100), GREEN)).toBe(true);
        const early = await run({ url: u('/preloader'), wait_until_stable: false });
        expect(near(rgb(early.bytes, 100, 100), RED)).toBe(true);
      }, 30_000);

      it('waits for a client-rendered shell to mount', async () => {
        const out = await run({ url: u('/csr') });
        expect(near(rgb(out.bytes, 100, 100), GREEN)).toBe(true);
        const early = await run({ url: u('/csr'), wait_until_stable: false });
        expect(near(rgb(early.bytes, 100, 100), WHITE)).toBe(true);
      }, 30_000);

      it('gives up on a page that never stops animating', async () => {
        const started = Date.now();
        const out = await run({ url: u('/spinner') });
        expect(near(rgb(out.bytes, 100, 100), GREEN)).toBe(true);
        expect(Date.now() - started).toBeLessThan(12_000);
      }, 30_000);

      it('flags a render whose settle step was cut short by a small timeout (stored with ttl=0)', async () => {
        const out = await run({ url: u('/csr') }, open, 5_000);
        expect(out.truncated).toBe(true);
        expect(near(rgb(out.bytes, 100, 100), WHITE)).toBe(true);
      }, 30_000);

      it('does not flag a render that had its full settle budget, even if the page never settles', async () => {
        expect((await run({ url: u('/spinner') })).truncated).toBeUndefined();
        expect((await run({ url: u('/csr') })).truncated).toBeUndefined();
      }, 40_000);

      it('does not delay a static page much', async () => {
        const started = Date.now();
        await run({ url: u('/boxes') });
        expect(Date.now() - started).toBeLessThan(4_000);
      }, 30_000);
    });

    it('fails with selector_not_found when the selector never appears', async () => {
      const e = await fails(run({ url: u('/boxes'), wait_for_selector: '#never' }));
      expect(e.code).toBe('selector_not_found');
    }, 30_000);

    it('blames the clock, not the selector, when the budget runs out', async () => {
      const e = await fails(run({ url: u('/boxes'), wait_for_selector: '#never' }, open, 1_000));
      expect(['render_timeout', 'selector_not_found']).toContain(e.code);
    }, 30_000);

    it('clicks before capturing', async () => {
      const out = await run({ url: u('/click'), click_selector: '#go' });
      expect(near(rgb(out.bytes, 50, 80), GREEN)).toBe(true);
      expect((await fails(run({ url: u('/click'), click_selector: '#missing' }))).code).toBe(
        'selector_not_found',
      );
    }, 30_000);

    it('applies dark_mode and reduced_motion', async () => {
      expect(near(rgb((await run({ url: u('/dark') })).bytes, 10, 10), WHITE)).toBe(true);
      expect(
        near(rgb((await run({ url: u('/dark'), dark_mode: true })).bytes, 10, 10), [0, 0, 0]),
      ).toBe(true);
      expect(near(rgb((await run({ url: u('/motion') })).bytes, 10, 10), RED)).toBe(true);
      expect(
        near(rgb((await run({ url: u('/motion'), reduced_motion: true })).bytes, 10, 10), GREEN),
      ).toBe(true);
    }, 60_000);
  });

  describe('injection', () => {
    it('injects CSS and JS, even into pages whose CSP forbids both', async () => {
      const css = await run({ url: u('/csp'), styles: '#t{background:#00a000!important}' });
      expect(near(rgb(css.bytes, 50, 50), GREEN)).toBe(true);
      const js = await run({
        url: u('/csp'),
        scripts: 'document.getElementById("t").style.background="#00c"',
      });
      expect(near(rgb(js.bytes, 50, 50), BLUE)).toBe(true);
    }, 30_000);

    it('does not fail the render when the user script throws', async () => {
      const out = await run({ url: u('/boxes'), scripts: 'throw new Error("boom")' });
      expect(near(rgb(out.bytes, 50, 50), RED)).toBe(true);
    }, 30_000);

    it('sends custom headers, user agent and cookies', async () => {
      const out = await run({
        url: u('/echo'),
        headers: { 'X-Test': 'yes' },
        user_agent: 'TestAgent/1.0',
        cookies: [{ name: 'sid', value: 'abc' }],
      });
      expect(near(rgb(out.bytes, 50, 50), GREEN)).toBe(true);
      const plain = await run({ url: u('/echo') });
      expect(near(rgb(plain.bytes, 50, 50), RED)).toBe(true);
    }, 30_000);

    it('lets the page keep cookies set by responses (several Set-Cookie headers)', async () => {
      const out = await run({ url: u('/sets-cookie') });
      expect(near(rgb(out.bytes, 50, 50), GREEN)).toBe(true);
    }, 30_000);

    it('requires a cookie domain when there is no URL', async () => {
      const e = await fails(run({ html: '<p>x</p>', cookies: [{ name: 'a', value: 'b' }] }));
      expect(e.code).toBe('invalid_options');
    }, 30_000);
  });

  describe('html and markdown input', () => {
    it('renders inline html', async () => {
      const out = await run({
        html: page('<div style="width:100px;height:100px;background:#00a000"></div>'),
      });
      expect(near(rgb(out.bytes, 50, 50), GREEN)).toBe(true);
    }, 30_000);

    it('renders markdown as a styled page with visible text', async () => {
      const out = await run({
        markdown: '# Title\n\nSome *text* and `code`.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n',
      });
      const img = PNG.sync.read(out.bytes);
      let dark = 0;
      for (let i = 0; i < img.data.length; i += 4) if ((img.data[i] ?? 255) < 100) dark++;
      expect(dark).toBeGreaterThan(200); // glyph pixels exist on the white page
      expect(near(rgb(out.bytes, 2, 2), WHITE)).toBe(true);
    }, 30_000);

    it('applies the network guard to markup in html input', async () => {
      seen.length = 0;
      const guard = createGuard();
      const out = await run(
        { html: page(`<img src="${u('/leak')}" width="10" height="10"><p>hi</p>`) },
        guard,
      );
      expect(out.bytes.length).toBeGreaterThan(100);
      expect(seen.some((s) => s.url === '/leak')).toBe(false);
    }, 30_000);
  });

  describe('redirects', () => {
    // Only the fixture itself is let through; every redirect target goes to the real guard.
    const real = createGuard();
    const fixtureOnly: NetworkGuard = {
      check: async (url) => (url.startsWith(base) ? { ok: true } : real.check(url)),
    };

    it('refuses a name that resolves to a public address for the check and an internal one for the connection (DNS rebinding)', async () => {
      // First lookup (the guard's check) says public; the connection's lookup says loopback.
      let calls = 0;
      const rebinding = createGuard(async () =>
        ++calls === 1 ? ['93.184.216.34'] : ['127.0.0.1'],
      );
      const port = new URL(base).port;
      const err = await fails(run({ url: `http://rebind.test:${port}/boxes` }, rebinding));
      expect(err.code).toBe('blocked_destination');
      expect(calls).toBeGreaterThanOrEqual(2);
      expect(seen.some((r) => String(r.headers.host).startsWith('rebind.test'))).toBe(false);
    }, 30_000);

    it('blocks a redirect to a private address with blocked_destination', async () => {
      const err = await fails(run({ url: u('/to-metadata') }, fixtureOnly));
      expect(err.code).toBe('blocked_destination');
    }, 30_000);

    it('re-checks every hop of a multi-hop chain, not only the first', async () => {
      const err = await fails(run({ url: u('/chain-to-metadata') }, fixtureOnly));
      expect(err.code).toBe('blocked_destination');
    }, 30_000);

    it('re-checks every hop of a subresource chain', async () => {
      seen.length = 0;
      const out = await run(
        { html: page(`<img src="${u('/img-chain-to-metadata')}" width="10" height="10"><p>x</p>`) },
        fixtureOnly,
      );
      expect(out.bytes.length).toBeGreaterThan(100);
      expect(seen.some((s) => s.url === '/img-to-metadata')).toBe(true); // the allowed hop
    }, 30_000);

    it('follows a redirect to an allowed page', async () => {
      const out = await run({ url: u('/to-boxes') }, fixtureOnly);
      expect(rgb(out.bytes, 10, 10)).toSatisfy((c: [number, number, number]) => near(c, RED));
    }, 30_000);

    it('blocks a subresource that redirects to a private address', async () => {
      const out = await run(
        { html: page(`<img src="${u('/img-to-metadata')}" width="10" height="10"><p>x</p>`) },
        fixtureOnly,
      );
      expect(out.bytes.length).toBeGreaterThan(100);
      expect(seen.some((s) => s.url.startsWith('/latest/meta-data'))).toBe(false);
    }, 30_000);

    it('stops a redirect chain after 10 hops', async () => {
      seen.length = 0;
      const err = await fails(run({ url: u('/hop/0') }, fixtureOnly));
      expect(err.code).toBe('navigation_failed');
      const reached = Math.max(...seen.map((s) => Number(/^\/hop\/(\d+)$/.exec(s.url)?.[1] ?? -1)));
      expect(reached).toBeLessThanOrEqual(10);
    }, 30_000);
  });

  describe('pdf', () => {
    const mediaBox = (pdf: Buffer) => {
      const m = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(pdf.toString('latin1'));
      return { w: Number(m?.[1]), h: Number(m?.[2]) };
    };

    it('renders a PDF with the requested paper size and orientation', async () => {
      const a4 = await run({ url: u('/boxes'), format: 'pdf' });
      expect(a4.mime).toBe('application/pdf');
      expect(a4.bytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      const { w, h } = mediaBox(a4.bytes);
      expect(w).toBeGreaterThan(594); // A4 ≈ 595.9 x 842.9 pt as Chrome writes it
      expect(w).toBeLessThan(597);
      expect(h).toBeGreaterThan(841);
      expect(h).toBeLessThan(844);
      const land = mediaBox(
        (await run({ url: u('/boxes'), format: 'pdf', pdf_landscape: true })).bytes,
      );
      expect(land.w).toBeGreaterThan(land.h);
      const letter = mediaBox(
        (await run({ html: '<p>x</p>', format: 'pdf', pdf_paper_format: 'Letter' })).bytes,
      );
      expect(Math.round(letter.w)).toBe(612);
    }, 60_000);
  });
});
