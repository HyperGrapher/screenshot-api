import type { RenderOptions } from '@repo/schema';
import type { BrowserContextOptions } from 'playwright-core';

/** Options whose implementation injects CSS or JS into the page. */
export function needsInjection(o: RenderOptions): boolean {
  return Boolean(
    o.styles || o.scripts || o.hide_selectors?.length || o.block_cookie_banners || o.block_chats,
  );
}

export function contextOptions(o: RenderOptions): BrowserContextOptions {
  return {
    viewport: { width: o.viewport_width, height: o.viewport_height },
    deviceScaleFactor: o.device_scale_factor,
    colorScheme: o.dark_mode ? 'dark' : 'light',
    reducedMotion: o.reduced_motion ? 'reduce' : 'no-preference',
    userAgent: o.user_agent,
    // `headers` are added by the guard route, and only for the target site (see capture/index.ts).
    // A page's CSP would otherwise block the inline <style>/<script> we inject.
    bypassCSP: needsInjection(o),
  };
}
