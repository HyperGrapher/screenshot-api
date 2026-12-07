import type { RenderOptions } from '@repo/schema';
import type { Page } from 'playwright-core';
import { RenderError } from '../errors';
import {
  CHAT_WIDGET_SELECTORS,
  COOKIE_BANNER_SELECTORS,
  hideCss,
  UNLOCK_SCROLL_CSS,
} from './cleaners';

/** How long wait_for_selector / click_selector / selector may wait before giving up. */
export const SELECTOR_WAIT_MS = 10_000;

const isTimeout = (e: unknown) => e instanceof Error && e.name === 'TimeoutError';

/** CSS to inject for clean capture and user styles. */
export function injectedCss(o: RenderOptions): string {
  const parts: string[] = [];
  if (o.block_cookie_banners) {
    parts.push(hideCss(COOKIE_BANNER_SELECTORS), UNLOCK_SCROLL_CSS);
  }
  if (o.block_chats) parts.push(hideCss(CHAT_WIDGET_SELECTORS));
  if (o.hide_selectors?.length) parts.push(hideCss(o.hide_selectors));
  if (o.styles) parts.push(o.styles);
  return parts.join('\n');
}

/**
 * Wait for a selector, mapping "never appeared" to selector_not_found, but "ran out of time" to
 * render_timeout so a slow page is not blamed on the selector.
 */
async function waitFor(
  page: Page,
  selector: string,
  remainingMs: () => number,
  selectorWaitMs: number,
): Promise<void> {
  const timeout = Math.min(selectorWaitMs, remainingMs());
  try {
    await page.waitForSelector(selector, { state: 'attached', timeout: Math.max(1, timeout) });
  } catch (cause) {
    if (!isTimeout(cause)) throw cause;
    if (remainingMs() <= 250)
      throw new RenderError('render_timeout', 'The render ran out of time.');
    throw new RenderError('selector_not_found', `No element matched "${selector}".`, { cause });
  }
}

export interface Hooks {
  readonly remainingMs: () => number;
  readonly selectorWaitMs?: number;
  readonly log: (msg: string, extra?: Record<string, unknown>) => void;
}

/**
 * Everything that happens between "loaded" and "capture": CSS, user scripts, waits, a click, the
 * delay. Order matters: styles first so scripts see the cleaned page, then waits, then the click
 * (which may reveal content), then the fixed delay.
 */
export async function preparePage(page: Page, o: RenderOptions, hooks: Hooks): Promise<void> {
  const css = injectedCss(o);
  if (css) await page.addStyleTag({ content: css });

  if (o.scripts) {
    try {
      await page.evaluate(o.scripts);
    } catch (e) {
      // A throwing user script must not cost the customer the render.
      hooks.log('user script threw', {
        message: e instanceof Error ? e.message.slice(0, 200) : '',
      });
    }
  }

  const wait = hooks.selectorWaitMs ?? SELECTOR_WAIT_MS;
  if (o.wait_for_selector) await waitFor(page, o.wait_for_selector, hooks.remainingMs, wait);

  if (o.click_selector) {
    await waitFor(page, o.click_selector, hooks.remainingMs, wait);
    try {
      await page.click(o.click_selector, {
        timeout: Math.max(1, Math.min(5_000, hooks.remainingMs())),
      });
    } catch (cause) {
      if (isTimeout(cause)) {
        throw new RenderError('selector_not_found', `"${o.click_selector}" could not be clicked.`, {
          cause,
        });
      }
      throw cause;
    }
    await page.waitForTimeout(300); // let the click's effects (menus, lazy content) paint
  }

  if (o.delay > 0) await page.waitForTimeout(Math.min(o.delay * 1_000, hooks.remainingMs()));
}

/**
 * Scroll the page top to bottom so lazy-loaded images and sections load, wait for images, then
 * return to the top. Bounded in time and in distance so an infinite feed cannot hang a render.
 */
export async function loadLazyContent(
  page: Page,
  maxHeight: number,
  budgetMs: number,
): Promise<void> {
  const limit = Math.max(500, Math.min(budgetMs, 6_000));
  await page.evaluate(`(async () => {
    const end = Date.now() + ${limit};
    const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
    let y = 0;
    while (y < Math.min(document.documentElement.scrollHeight, ${maxHeight}) && Date.now() < end) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 120));
      y += step;
    }
    const pending = Array.from(document.images).filter((i) => !i.complete);
    await Promise.race([
      Promise.all(pending.map((i) => new Promise((r) => { i.onload = i.onerror = r; }))),
      new Promise((r) => setTimeout(r, Math.max(0, end - Date.now()))),
    ]);
    window.scrollTo(0, 0);
  })()`);
}
