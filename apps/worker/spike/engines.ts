/**
 * Spike B harness: render SITES with one engine and record timings, memory,
 * Ghostery blocking and route() interception.
 *
 *   CHROME_PATH=/usr/bin/google-chrome pnpm --filter @repo/worker spike chromium
 *   OBSCURA_BIN=/path/to/obscura        pnpm --filter @repo/worker spike obscura
 *
 * Writes spike/results/<engine>.json and screenshots to spike/results/<engine>/.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PlaywrightBlocker } from '@ghostery/adblocker-playwright';
import { type Browser, chromium } from 'playwright-core';
import { SITES } from './sites';

type EngineName = 'chromium' | 'obscura';

interface Result {
  url: string;
  kind: string;
  ok: boolean;
  error?: string;
  navMs?: number;
  shotMs?: number;
  bytes?: number;
  peakRssMb?: number;
  requests?: number;
  routed?: number;
  blocked?: number;
}

const engine = (process.argv[2] ?? 'chromium') as EngineName;
const outDir = join(import.meta.dirname, 'results', engine);
mkdirSync(outDir, { recursive: true });

/** Total RSS (MB) of every process descended from this one (browser + helpers). Linux only. */
function rssMb(): number {
  const children = new Map<number, number[]>();
  const rss = new Map<number, number>();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const status = readFileSync(`/proc/${name}/status`, 'utf8');
      const ppid = Number(/PPid:\s+(\d+)/.exec(status)?.[1]);
      const kb = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0);
      rss.set(Number(name), kb);
      children.set(ppid, [...(children.get(ppid) ?? []), Number(name)]);
    } catch {
      // process exited
    }
  }
  let kb = 0;
  const stack = [...(children.get(process.pid) ?? [])];
  while (stack.length) {
    const pid = stack.pop() as number;
    kb += rss.get(pid) ?? 0;
    stack.push(...(children.get(pid) ?? []));
  }
  return kb / 1024;
}

async function start(): Promise<{ browser: Browser; proc?: ChildProcess }> {
  if (engine === 'chromium') {
    const executablePath = process.env.CHROME_PATH;
    if (!executablePath) throw new Error('CHROME_PATH is not set');
    return { browser: await chromium.launch({ executablePath }) };
  }
  const bin = process.env.OBSCURA_BIN;
  if (!bin) throw new Error('OBSCURA_BIN is not set');
  const proc = spawn(bin, ['serve', '--port', '9222'], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try {
      const browser = await chromium.connectOverCDP({ endpointURL: 'http://127.0.0.1:9222' });
      return { browser, proc };
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error('obscura did not accept CDP connections');
}

async function main() {
  const blocker = await PlaywrightBlocker.fromPrebuiltAdsAndTracking(fetch);
  const { browser, proc } = await start();
  const results: Result[] = [];
  let blockedCount = 0;
  blocker.on('request-blocked', () => {
    blockedCount++;
  });

  for (const [i, site] of SITES.entries()) {
    const r: Result = { url: site.url, kind: site.kind, ok: false };
    let peak = 0;
    const sampler = setInterval(() => {
      peak = Math.max(peak, rssMb());
    }, 100);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await context.newPage();
      let requests = 0;
      let routed = 0;
      blockedCount = 0;
      page.on('request', () => requests++);
      await blocker.enableBlockingInPage(page);
      // A second route handler proves interception works alongside Ghostery (SSRF guard hook).
      await page.route('**/*', (route) => {
        routed++;
        return route.fallback();
      });
      let t = performance.now();
      await page.goto(site.url, { waitUntil: 'load', timeout: 30_000 });
      await page.waitForTimeout(1_000);
      r.navMs = Math.round(performance.now() - t);
      t = performance.now();
      const png = await page.screenshot({ type: 'png' });
      r.shotMs = Math.round(performance.now() - t);
      r.bytes = png.length;
      writeFileSync(join(outDir, `${String(i).padStart(2, '0')}.png`), png);
      Object.assign(r, { ok: true, requests, routed, blocked: blockedCount });
    } catch (e) {
      r.error = (e as Error).message.split('\n')[0];
    } finally {
      await context.close().catch(() => {});
      clearInterval(sampler);
      r.peakRssMb = Math.round(peak);
    }
    results.push(r);
    console.warn(
      `${engine} ${r.ok ? 'ok ' : 'ERR'} ${site.url} ${r.navMs ?? '-'}ms ${r.peakRssMb}MB ${r.error ?? ''}`,
    );
  }

  await browser.close().catch(() => {});
  proc?.kill();
  writeFileSync(
    join(import.meta.dirname, 'results', `${engine}.json`),
    JSON.stringify(results, null, 2),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
