/**
 * Phase 2 check: render consent-wall sites with and without block_cookie_banners and save both
 * screenshots side by side for review. Live network, real SSRF guard, real Ghostery lists.
 *
 *   CHROME_PATH=/usr/bin/google-chrome pnpm --filter @repo/worker tsx spike/cookie-walls.ts [url ...]
 *
 * Output: spike/results/cookie-walls/<n>-{before,after}.png (gitignored) and a console summary.
 * Whether a site shows a wall depends on the egress IP (EU IPs see far more), so a clean "before"
 * is reported as "no wall shown" rather than a pass.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RenderJob } from '@repo/schema';
import { Effect } from 'effect';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { createChromiumEngine } from '../src/engines/chromium';
import { createGuard } from '../src/guard';

const DEFAULT_SITES = [
  'https://www.theguardian.com/international',
  'https://www.bbc.com/news',
  'https://www.reddit.com/',
  'https://www.nytimes.com/',
  'https://www.forbes.com/',
  'https://www.theverge.com/',
  'https://www.wired.com/',
  'https://www.independent.co.uk/',
  'https://www.dailymail.co.uk/',
  'https://www.spiegel.de/',
];

const sites = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_SITES;
const chromePath = process.env.CHROME_PATH;
if (!chromePath) throw new Error('CHROME_PATH is not set');
const out = join(import.meta.dirname, 'results', 'cookie-walls');
mkdirSync(out, { recursive: true });

const engine = createChromiumEngine({
  executablePath: chromePath,
  log: (m, x) => console.warn(m, x ?? ''),
});
await engine.start();
const guard = createGuard();

for (const [i, url] of sites.entries()) {
  const shots: Buffer[] = [];
  for (const blocked of [false, true]) {
    const job = RenderJob.parse({
      job_id: 'cw',
      user_id: 'u',
      cache_key: 'k',
      object_key: 'x.png',
      options: { url, block_cookie_banners: blocked, delay: 2 },
      ttl_seconds: 60,
      deadline: new Date(Date.now() + 55_000).toISOString(),
    });
    const label = `${String(i).padStart(2, '0')}-${blocked ? 'after' : 'before'}`;
    try {
      const r = await Effect.runPromise(engine.render(job, guard));
      writeFileSync(join(out, `${label}.png`), r.bytes);
      shots.push(r.bytes);
      console.warn(`${label} ${url} ok ${r.bytes.length}B nav=${r.timings.navigate_ms}ms`);
    } catch (e) {
      console.warn(`${label} ${url} FAILED ${(e as Error).message}`);
    }
  }
  const [a, b] = shots.map((s) => PNG.sync.read(s));
  if (a && b && a.width === b.width && a.height === b.height) {
    const n = pixelmatch(a.data, b.data, undefined, a.width, a.height, { threshold: 0.1 });
    console.warn(
      `${String(i).padStart(2, '0')} DIFF ${((100 * n) / (a.width * a.height)).toFixed(1)}% of pixels changed`,
    );
  }
}
await engine.stop();
