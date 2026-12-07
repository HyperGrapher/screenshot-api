/**
 * Golden-image tests: render fixture pages through the real engine and compare against committed
 * PNGs with a per-pixel tolerance (anti-aliasing differs a little between Chrome builds).
 *
 * Fixtures are deliberately text-free so fonts do not make them machine-dependent.
 * Regenerate after an intentional change:  UPDATE_GOLDEN=1 pnpm --filter @repo/worker test golden
 * Failed comparisons write the actual render and a diff to golden/__diff__/ (gitignored).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { RenderJob } from '@repo/schema';
import { Effect } from 'effect';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createChromiumEngine } from './engines/chromium';

const chromePath = process.env.CHROME_PATH;
const update = process.env.UPDATE_GOLDEN === '1';
const root = join(import.meta.dirname, '..', 'golden');

/** Max share of pixels allowed to differ (each beyond pixelmatch's colour threshold). */
const MAX_DIFF_RATIO = 0.002;

interface Case {
  name: string;
  options: (base: string) => Record<string, unknown>;
}

const page = (file: string) => (base: string) => ({ url: `${base}/${file}` });

const CASES: Case[] = [
  { name: '01-flex', options: page('01-flex.html') },
  { name: '02-grid', options: page('02-grid.html') },
  { name: '03-gradients-shadows', options: page('03-gradients-shadows.html') },
  { name: '04-svg', options: page('04-svg.html') },
  { name: '05-transforms', options: page('05-transforms.html') },
  { name: '06-dark-mode', options: (b) => ({ url: `${b}/06-dark-mode.html`, dark_mode: true }) },
  {
    name: '07-lazy-full-page',
    options: (b) => ({ url: `${b}/07-lazy-full-page.html`, full_page: true }),
  },
  { name: '08-element', options: (b) => ({ url: `${b}/08-element.html`, selector: '#card' }) },
  {
    name: '09-clean-capture',
    options: (b) => ({
      url: `${b}/09-clean-capture.html`,
      hide_selectors: ['#ad-slot'],
      block_cookie_banners: true,
      block_chats: true,
    }),
  },
  {
    name: '10-html-input-2x',
    options: () => ({
      html: readFileSync(join(root, 'pages', '10-html-input-2x.html'), 'utf8'),
      device_scale_factor: 2,
    }),
  },
];

describe.skipIf(!chromePath)('golden images (CHROME_PATH)', () => {
  const engine = createChromiumEngine({ executablePath: chromePath as string, blocking: false });
  let fixture: Server;
  let base: string;

  beforeAll(async () => {
    fixture = createServer((req, res) => {
      try {
        const file = join(
          root,
          'pages',
          (req.url ?? '').replace(/^\/+/, '').replace(/[^\w.-]/g, ''),
        );
        res.setHeader('Content-Type', 'text/html');
        res.end(readFileSync(file));
      } catch {
        res.statusCode = 404;
        res.end();
      }
    }).listen(0, '127.0.0.1');
    await new Promise((r) => fixture.once('listening', r));
    base = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;
    await engine.start();
    mkdirSync(join(root, 'expected'), { recursive: true });
  }, 30_000);

  afterAll(async () => {
    fixture?.closeAllConnections();
    fixture?.close();
    await engine.stop();
  });

  it('covers ten pages', () => {
    expect(CASES).toHaveLength(10);
  });

  it.each(CASES)(
    '$name matches its golden image',
    async ({ name, options }) => {
      const job = RenderJob.parse({
        job_id: 'g',
        user_id: 'u',
        cache_key: 'k',
        object_key: 'renders/u/k.png',
        options: { viewport_width: 640, viewport_height: 400, ...options(base) },
        ttl_seconds: 60,
        deadline: new Date(Date.now() + 30_000).toISOString(),
      });
      const out = await Effect.runPromise(
        engine.render(job, { check: async () => ({ ok: true }) }),
      );
      const expectedPath = join(root, 'expected', `${name}.png`);

      if (update) {
        writeFileSync(expectedPath, out.bytes);
        return;
      }
      const want = PNG.sync.read(readFileSync(expectedPath));
      const got = PNG.sync.read(out.bytes);
      try {
        expect({ w: got.width, h: got.height }).toEqual({ w: want.width, h: want.height });
        const diff = new PNG({ width: want.width, height: want.height });
        const bad = pixelmatch(want.data, got.data, diff.data, want.width, want.height, {
          threshold: 0.1,
        });
        expect(bad / (want.width * want.height)).toBeLessThanOrEqual(MAX_DIFF_RATIO);
      } catch (e) {
        mkdirSync(join(root, '__diff__'), { recursive: true });
        writeFileSync(join(root, '__diff__', `${name}.actual.png`), out.bytes);
        throw e;
      }
    },
    40_000,
  );
});
