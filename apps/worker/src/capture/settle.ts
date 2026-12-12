import type { BrowserContext, Page } from 'playwright-core';
import { PNG } from 'pngjs';

/**
 * "Loaded" is not "ready": client-rendered sites fire `load` on an empty shell, and many sites
 * cover the page with a preloader (a counter, a logo) that animates away a few seconds later.
 * `settle` waits for the page to look finished, using three signals, and always gives up on a
 * budget so a page that never stops animating still gets captured.
 *
 *  1. A preloader overlay is gone: a high-z-index fixed/absolute element covering the viewport.
 *  2. A client-rendered shell has filled in: almost no elements and no text/media yet.
 *  3. The viewport stopped changing: low-resolution frames differ by less than a few percent for
 *     a short window. A threshold, not equality, so infinite marquees and spinners are tolerated.
 */

export interface SettleOptions {
  /** Upper bound for the whole step. */
  readonly maxMs: number;
  /** False for html/markdown input, which has no scripts to wait for in the common case. */
  readonly checkShell: boolean;
  readonly viewport: { readonly width: number; readonly height: number };
}

export type SettleReason = 'stable' | 'budget' | 'skipped';

export interface SettleResult {
  readonly reason: SettleReason;
  readonly ms: number;
  readonly overlay: boolean;
  readonly shell: boolean;
}

/** Share of sampled pixels that may change between frames and still count as "still". */
export const STILL_RATIO = 0.015;
/** Frames in a row that must be still (at ~FRAME_GAP_MS each). */
export const STILL_FRAMES = 3;
const FRAME_GAP_MS = 150;
const SAMPLE_SCALE = 0.2;
const NETWORK_IDLE_MS = 2_000;
const FONTS_MS = 1_500;
/** Consecutive probe failures after which settling stops. */
const MAX_PROBE_FAILURES = 10;
/** A cover that never leaves (cookie wall, modal) is not a preloader: stop waiting for it. */
const OVERLAY_MAX_MS = 6_000;
const SHELL_MAX_MS = 4_000;
const CHANNEL_DELTA = 24;

/** Browser-side probe. A string: this package has no DOM lib and the code runs in the page. */
const PROBE = `(() => {
  const vw = innerWidth, vh = innerHeight;
  let overlay = false;
  for (const f of [[0.5, 0.5], [0.25, 0.25], [0.75, 0.75]]) {
    let e = document.elementFromPoint(vw * f[0], vh * f[1]);
    while (e && e !== document.body && e !== document.documentElement) {
      const s = getComputedStyle(e);
      if (s.position === 'fixed' || s.position === 'absolute') {
        const r = e.getBoundingClientRect();
        const z = parseInt(s.zIndex, 10);
        if (z >= 10 && r.width >= vw * 0.9 && r.height >= vh * 0.9 &&
            parseFloat(s.opacity) > 0.05 && s.visibility !== 'hidden') { overlay = true; break; }
      }
      e = e.parentElement;
    }
    if (overlay) break;
  }
  const body = document.body;
  let shell = false;
  if (body) {
    const text = (body.innerText || '').trim().length;
    const elements = body.querySelectorAll(
      '*:not(script):not(style):not(noscript):not(link):not(template)').length;
    const media = body.querySelector('img,canvas,video,svg,picture,iframe') !== null;
    const scripts = document.querySelector('script[src], script:not([src])') !== null;
    const mount = document.querySelector(
      '#root:empty, #app:empty, #__next:empty, #__nuxt:empty, #app-root:empty, app-root:empty') !== null;
    // Text-less and media-less alone is not a shell (a plain coloured div is a finished page):
    // it needs a script that could still render something, or an empty framework mount point.
    shell = text < 10 && !media && ((elements <= 3 && scripts) || mount);
  }
  return { overlay, shell };
})()`;

interface Probe {
  readonly overlay: boolean;
  readonly shell: boolean;
}

/** Fraction of pixels whose colour moved by more than a visible amount. */
export function changedRatio(a: Buffer, b: Buffer): number {
  if (a.length !== b.length || a.length === 0) return 1;
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.max(
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)),
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)),
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)),
    );
    if (d > CHANNEL_DELTA) changed++;
  }
  return changed / (a.length / 4);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const swallow = () => {};

export async function settle(
  context: BrowserContext,
  page: Page,
  o: SettleOptions,
): Promise<SettleResult> {
  const started = Date.now();
  const end = started + o.maxMs;
  const left = () => end - Date.now();
  if (o.maxMs < 500) return { reason: 'skipped', ms: 0, overlay: false, shell: false };

  // Data fetched after load usually finishes within a couple of seconds; do not wait forever for
  // pages that poll.
  await page
    .waitForLoadState('networkidle', { timeout: Math.min(NETWORK_IDLE_MS, left()) })
    .catch(swallow);
  await page
    .evaluate(
      `Promise.race([document.fonts ? document.fonts.ready : 0, new Promise(r => setTimeout(r, ${Math.max(0, Math.min(FONTS_MS, left()))}))])`,
    )
    .catch(swallow);

  const cdp = await context.newCDPSession(page);
  const sample = async (): Promise<Buffer | undefined> => {
    try {
      const { data } = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: 0, y: 0, ...o.viewport, scale: SAMPLE_SCALE },
      });
      return PNG.sync.read(Buffer.from(data, 'base64')).data;
    } catch {
      return undefined;
    }
  };

  let prev: Buffer | undefined;
  let still = 0;
  let last: Probe = { overlay: false, shell: false };
  let reason: SettleReason = 'budget';
  let failures = 0;
  try {
    while (left() > 0) {
      if (page.isClosed()) break;
      let probe: Probe;
      try {
        probe = (await page.evaluate(PROBE)) as Probe;
        failures = 0;
      } catch {
        // A navigation in flight destroyed the context; look again on the next round, but give up
        // when the page keeps failing (it is gone, or stuck in a crash).
        if (++failures >= MAX_PROBE_FAILURES) break;
        await sleep(Math.min(FRAME_GAP_MS, Math.max(0, left())));
        continue;
      }
      const elapsed = Date.now() - started;
      last = {
        overlay: probe.overlay && elapsed < OVERLAY_MAX_MS,
        shell: o.checkShell && probe.shell && elapsed < SHELL_MAX_MS,
      };

      const frame = await sample();
      if (frame && prev && changedRatio(prev, frame) <= STILL_RATIO) still++;
      else still = 0;
      if (frame) prev = frame;

      if (!last.overlay && !last.shell && still >= STILL_FRAMES) {
        reason = 'stable';
        break;
      }
      await sleep(Math.min(FRAME_GAP_MS, Math.max(0, left())));
    }
  } finally {
    await cdp.detach().catch(swallow);
  }
  return { reason, ms: Date.now() - started, overlay: last.overlay, shell: last.shell };
}
