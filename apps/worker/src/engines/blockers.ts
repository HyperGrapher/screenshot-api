import { PlaywrightBlocker } from '@ghostery/adblocker-playwright';
import type { RenderJob } from '@repo/schema';

type Kind = 'ads' | 'full';

/**
 * Ghostery lists load once and are shared. `ads` = ads+tracking; `full` adds annoyances (cookie
 * notices, popups). A job that wants banners blocked uses `full`, which includes ads.
 */
export function createBlockers(opts: {
  enabled: boolean;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}) {
  const cache: Partial<Record<Kind, Promise<PlaywrightBlocker | undefined>>> = {};
  const load = (kind: Kind) => {
    cache[kind] ??= (
      kind === 'ads'
        ? PlaywrightBlocker.fromPrebuiltAdsAndTracking(fetch)
        : PlaywrightBlocker.fromPrebuiltFull(fetch)
    ).catch((cause) => {
      // Fail open on blocking only: the render is still correct, just noisier.
      opts.log(`ghostery ${kind} lists unavailable; continuing without`, { cause: String(cause) });
      return undefined;
    });
    return cache[kind];
  };
  return {
    /** Load the ads list now and warm the full list in the background. */
    async warm() {
      if (!opts.enabled) return;
      await load('ads');
      void load('full'); // the first banner-blocking job awaits it
    },
    /** The blocker this job wants, if any. */
    async forJob(o: RenderJob['options']) {
      if (!opts.enabled) return undefined;
      if (o.block_cookie_banners) return load('full');
      return o.block_ads ? load('ads') : undefined;
    },
  };
}
