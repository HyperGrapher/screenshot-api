import { PlaywrightBlocker } from '@ghostery/adblocker-playwright';
import { LIMITS, type RenderJob } from '@repo/schema';
import { Effect, Exit, Scope } from 'effect';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launchBrowser, newContext } from '../browser';
import { MIME, type RenderEngine, type RenderOutput } from '../engine';
import { RenderError } from '../errors';
import type { NetworkGuard } from '../guard';

export interface ChromiumOptions {
  readonly executablePath: string;
  /** Load Ghostery's ads+tracking lists. Off in tests so they need no network. */
  readonly blocking?: boolean;
  readonly log?: (msg: string, extra?: Record<string, unknown>) => void;
}

/**
 * One long-lived Chromium process, one BrowserContext per job (closed by an Effect Scope).
 * If the browser dies it is relaunched on the next job.
 */
export function createChromiumEngine(opts: ChromiumOptions): RenderEngine {
  const log = opts.log ?? (() => {});
  let browserScope: Scope.Closeable | undefined;
  let browser: Browser | undefined;
  let launching: Promise<Browser> | undefined;
  let blocker: PlaywrightBlocker | undefined;

  const launch = async (): Promise<Browser> => {
    if (browser?.isConnected()) return browser;
    launching ??= (async () => {
      if (browserScope) await Effect.runPromise(Scope.close(browserScope, Exit.void));
      browserScope = await Effect.runPromise(Scope.make());
      const b = await Effect.runPromise(
        launchBrowser(opts.executablePath).pipe(Scope.provide(browserScope)),
      );
      b.on('disconnected', () => log('chromium disconnected'));
      browser = b;
      return b;
    })().finally(() => {
      launching = undefined;
    });
    return launching;
  };

  return {
    name: 'chromium',
    async start() {
      await launch();
      if (opts.blocking !== false) {
        try {
          blocker = await PlaywrightBlocker.fromPrebuiltAdsAndTracking(fetch);
        } catch (cause) {
          // Fail open on blocking only: the render is still correct, just noisier.
          log('ad blocking lists unavailable; continuing without', { cause: String(cause) });
        }
      }
    },
    healthy: () => browser?.isConnected() ?? false,
    async stop() {
      if (browserScope) await Effect.runPromise(Scope.close(browserScope, Exit.void));
      browser = undefined;
    },
    render(job, guard) {
      return Effect.scoped(
        Effect.gen(function* () {
          const b = yield* Effect.tryPromise({
            try: launch,
            catch: (cause) => new RenderError('internal_error', 'browser unavailable', { cause }),
          });
          const o = job.options;
          const context = yield* newContext(b, {
            viewport: { width: o.viewport_width, height: o.viewport_height },
            deviceScaleFactor: o.device_scale_factor,
            colorScheme: o.dark_mode ? 'dark' : 'light',
          }).pipe(
            Effect.mapError((e) => new RenderError('internal_error', e.message, { cause: e })),
          );
          return yield* Effect.tryPromise({
            try: () => capture(context, job, guard, o.block_ads ? blocker : undefined),
            catch: (e) =>
              e instanceof RenderError
                ? e
                : new RenderError('internal_error', 'render failed', { cause: e }),
          });
        }),
      );
    },
  };
}

async function capture(
  context: BrowserContext,
  job: RenderJob,
  guard: NetworkGuard,
  blocker: PlaywrightBlocker | undefined,
): Promise<RenderOutput> {
  const o = job.options;
  const timings: Record<string, number> = {};
  const page = await context.newPage();
  let blockedTopLevel: string | undefined;
  let unresolvedTopLevel = false;

  const enforce = async (route: import('playwright-core').Route) => {
    const request = route.request();
    const verdict = await guard.check(request.url());
    if (verdict.ok) return route.fallback();
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      if (verdict.kind === 'blocked') blockedTopLevel = verdict.reason;
      else unresolvedTopLevel = true;
    }
    return route.abort('blockedbyclient');
  };
  // Order matters: Playwright runs the most recently registered route first, and Ghostery's
  // handler ends the chain with continue(). The guard therefore goes on the page AFTER Ghostery so
  // it sees every request first; the context-level guard covers popups until they are wired up.
  await context.route('**/*', enforce);
  context.on('page', (p) => void p.route('**/*', enforce));
  if (blocker) await blocker.enableBlockingInPage(page);
  await page.route('**/*', enforce);

  const budgetMs = Math.max(1_000, Date.parse(job.deadline) - Date.now());
  let t = performance.now();
  try {
    await page.goto(o.url, { waitUntil: 'load', timeout: budgetMs });
  } catch (cause) {
    if (blockedTopLevel)
      throw new RenderError('blocked_destination', 'The destination is not allowed.');
    if (unresolvedTopLevel) {
      throw new RenderError('navigation_failed', 'The hostname could not be resolved.');
    }
    if (cause instanceof Error && cause.name === 'TimeoutError') {
      throw new RenderError('render_timeout', 'The page did not finish loading in time.');
    }
    throw new RenderError('navigation_failed', navigationMessage(cause), { cause });
  }
  if (blockedTopLevel)
    throw new RenderError('blocked_destination', 'The destination is not allowed.');
  timings.navigate_ms = Math.round(performance.now() - t);

  if (o.delay > 0) await page.waitForTimeout(o.delay * 1_000);

  t = performance.now();
  if (o.full_page) await fitViewportToPage(page, o.viewport_width);
  const bytes = await screenshot(context, page, o.format, o.image_quality);
  timings.screenshot_ms = Math.round(performance.now() - t);

  if (bytes.length > LIMITS.maxOutputBytes) {
    throw new RenderError('internal_error', 'The render exceeds the 25 MB output limit.');
  }
  return { bytes, mime: MIME[o.format] ?? 'application/octet-stream', timings };
}

/** Full-page capture: grow the viewport to the document height, capped at the 16,384 px limit. */
async function fitViewportToPage(page: Page, width: number): Promise<void> {
  // A string expression: this package has no DOM lib, and the code runs in the page anyway.
  const height = await page.evaluate<number>(
    'Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)',
  );
  await page.setViewportSize({
    width,
    height: Math.max(1, Math.min(Math.ceil(height), LIMITS.maxFullPageHeight)),
  });
}

async function screenshot(
  context: BrowserContext,
  page: Page,
  format: 'png' | 'jpeg' | 'webp',
  quality: number,
): Promise<Buffer> {
  if (format === 'png') return page.screenshot({ type: 'png' });
  if (format === 'jpeg') return page.screenshot({ type: 'jpeg', quality });
  // Playwright cannot emit WebP, but the DevTools protocol can.
  const cdp = await context.newCDPSession(page);
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'webp', quality });
    return Buffer.from(data, 'base64');
  } finally {
    await cdp.detach().catch(() => {});
  }
}

/** Navigation errors are summarised; Chromium's raw text can name internal hosts. */
function navigationMessage(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : '';
  if (/ERR_NAME_NOT_RESOLVED/.test(text)) return 'The hostname could not be resolved.';
  if (/ERR_CONNECTION_REFUSED/.test(text)) return 'The connection was refused.';
  if (/ERR_CERT/.test(text)) return 'The site presented an invalid certificate.';
  return 'The page could not be loaded.';
}
