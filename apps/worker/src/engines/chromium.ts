import { PlaywrightBlocker } from '@ghostery/adblocker-playwright';
import type { RenderJob } from '@repo/schema';
import { Effect, Exit, Scope } from 'effect';
import type { Browser } from 'playwright-core';
import { launchBrowser, newContext } from '../browser';
import { capture } from '../capture';
import { contextOptions } from '../capture/context-options';
import { startEgressProxy } from '../egress-proxy';
import type { RenderEngine } from '../engine';
import { RenderError } from '../errors';
import { createFetcher } from '../pinned-fetch';

/**
 * Chrome flags that close the gaps `route()` leaves (docs/adr/0008-egress-proxy.md): WebRTC may not
 * use UDP outside the proxy, and Chrome's own prefetching and DNS prefetch are off.
 */
const BROWSER_ARGS = [
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-features=NetworkPrediction',
  '--dns-prefetch-disable',
];

export interface ChromiumOptions {
  readonly executablePath: string;
  /** Load Ghostery's ads+tracking lists. Off in tests so they need no network. */
  readonly blocking?: boolean;
  /** Cap on wait_for_selector / click_selector / selector waits. Default 10 s. */
  readonly selectorWaitMs?: number;
  /** Chromium's sandbox (default true; CHROME_SANDBOX=false turns it off). */
  readonly sandbox?: boolean;
  readonly maxResponseBytes?: number;
  readonly maxJobBytes?: number;
  /** Called with each launched browser (tests use it to kill the process). */
  readonly onLaunch?: (b: Browser) => void;
  readonly log?: (msg: string, extra?: Record<string, unknown>) => void;
}

/**
 * One long-lived Chromium process, one BrowserContext per job (closed by an Effect Scope).
 * If the browser dies it is relaunched on the next job.
 */
export function createChromiumEngine(opts: ChromiumOptions): RenderEngine {
  const log = opts.log ?? (() => {});
  const sandbox = opts.sandbox ?? process.env.CHROME_SANDBOX !== 'false';
  if (!sandbox) log('chromium sandbox is OFF (CHROME_SANDBOX=false)');
  let browserScope: Scope.Closeable | undefined;
  let browser: Browser | undefined;
  let launching: Promise<Browser> | undefined;
  let stopped = false;
  let relaunchDelay = 0;
  let relaunchTimer: ReturnType<typeof setTimeout> | undefined;
  // Ghostery lists load once and are shared. `ads` = ads+tracking; `full` adds annoyances
  // (cookie notices, popups). A job that wants banners blocked uses `full`, which includes ads.
  const blockers: Partial<Record<'ads' | 'full', Promise<PlaywrightBlocker | undefined>>> = {};
  const loadBlocker = (kind: 'ads' | 'full') => {
    blockers[kind] ??= (
      kind === 'ads'
        ? PlaywrightBlocker.fromPrebuiltAdsAndTracking(fetch)
        : PlaywrightBlocker.fromPrebuiltFull(fetch)
    ).catch((cause) => {
      // Fail open on blocking only: the render is still correct, just noisier.
      log(`ghostery ${kind} lists unavailable; continuing without`, { cause: String(cause) });
      return undefined;
    });
    return blockers[kind];
  };
  const blockerFor = async (o: RenderJob['options']) => {
    if (opts.blocking === false) return undefined;
    if (o.block_cookie_banners) return loadBlocker('full');
    return o.block_ads ? loadBlocker('ads') : undefined;
  };

  const launch = async (): Promise<Browser> => {
    if (stopped) throw new Error('engine stopped');
    if (browser?.isConnected()) return browser;
    launching ??= (async () => {
      if (browserScope) await Effect.runPromise(Scope.close(browserScope, Exit.void));
      browserScope = await Effect.runPromise(Scope.make());
      const b = await Effect.runPromise(
        launchBrowser(opts.executablePath, BROWSER_ARGS, sandbox).pipe(Scope.provide(browserScope)),
      );
      if (stopped) {
        // stop() ran while we were launching: do not keep this browser.
        await Effect.runPromise(Scope.close(browserScope, Exit.void));
        throw new Error('engine stopped');
      }
      b.on('disconnected', () => {
        log('chromium disconnected');
        if (browser === b) scheduleRelaunch();
      });
      browser = b;
      relaunchDelay = 0;
      opts.onLaunch?.(b);
      return b;
    })().finally(() => {
      launching = undefined;
    });
    return launching;
  };

  /** Bring the browser back by itself (so /healthz recovers), backing off up to 30 s. */
  const scheduleRelaunch = () => {
    if (stopped || relaunchTimer) return;
    relaunchDelay = Math.min(30_000, relaunchDelay === 0 ? 500 : relaunchDelay * 2);
    relaunchTimer = setTimeout(() => {
      relaunchTimer = undefined;
      launch().catch((cause) => {
        log('chromium relaunch failed', { cause: String(cause) });
        scheduleRelaunch();
      });
    }, relaunchDelay);
    relaunchTimer.unref?.();
  };

  return {
    async start() {
      await launch();
      if (opts.blocking !== false) {
        await loadBlocker('ads');
        void loadBlocker('full'); // warm in the background; the first banner-blocking job awaits it
      }
    },
    healthy: () => browser?.isConnected() ?? false,
    async stop() {
      stopped = true;
      if (relaunchTimer) clearTimeout(relaunchTimer);
      relaunchTimer = undefined;
      await launching?.catch(() => {});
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
          const fetcher = yield* Effect.acquireRelease(
            Effect.sync(() =>
              createFetcher(guard, {
                maxResponseBytes: opts.maxResponseBytes,
                maxJobBytes: opts.maxJobBytes,
              }),
            ),
            (f) => Effect.promise(() => f.close()),
          );
          // Everything that bypasses route() (WebSockets, prefetch, WebRTC) goes through the guard.
          const egress = yield* Effect.acquireRelease(
            Effect.promise(() => startEgressProxy(guard)),
            (p) => Effect.promise(() => p.close()),
          );
          const context = yield* newContext(b, {
            ...contextOptions(o),
            proxy: { server: `http://127.0.0.1:${egress.port}` },
          }).pipe(
            Effect.mapError((e) => new RenderError('internal_error', e.message, { cause: e })),
          );
          return yield* Effect.tryPromise({
            try: async () =>
              capture(context, job, {
                guard,
                fetcher,
                blocker: await blockerFor(o),
                log,
                selectorWaitMs: opts.selectorWaitMs,
              }),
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
