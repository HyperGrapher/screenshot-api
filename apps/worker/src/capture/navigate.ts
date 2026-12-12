import type { RenderOptions } from '@repo/schema';
import type { Page } from 'playwright-core';
import { isTimeout, RenderError } from '../errors';
import { renderMarkdown } from '../markdown';

/** Redirects the guard follows by hand for the main document. */
export const MAX_REDIRECTS = 10;

export interface CaptureState {
  blocked?: string;
  unresolved: boolean;
  /** Set by the guard route when the main document answered with an allowed redirect. */
  redirectTo?: string;
  /** Host the customer asked for; follows same-site main-document redirects. Custom headers go here only. */
  targetHost?: string;
}

/**
 * Chromium follows redirects without telling Playwright, so the guard route aborts a redirecting
 * main-document request and records the (already checked) target; navigation continues from there.
 */
async function gotoFollowingRedirects(
  page: Page,
  startUrl: string,
  timeout: number,
  state: CaptureState,
): Promise<void> {
  let url = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    state.redirectTo = undefined;
    try {
      await page.goto(url, { waitUntil: 'load', timeout });
      return;
    } catch (cause) {
      if (!state.redirectTo || state.blocked) throw cause;
      url = state.redirectTo;
    }
  }
  state.unresolved = true;
  throw new Error('too many redirects');
}

/** Load the input (url, html or markdown). Returns once the page has fired `load`. */
export async function load(
  page: Page,
  o: RenderOptions,
  timeout: number,
  state: CaptureState,
): Promise<void> {
  try {
    if (o.url) await gotoFollowingRedirects(page, o.url, timeout, state);
    else
      await page.setContent(o.html ?? renderMarkdown(o.markdown ?? ''), {
        waitUntil: 'load',
        timeout,
      });
  } catch (cause) {
    if (state.blocked)
      throw new RenderError('blocked_destination', 'The destination is not allowed.');
    if (state.unresolved) {
      throw new RenderError('navigation_failed', 'The hostname could not be resolved.');
    }
    if (isTimeout(cause)) {
      throw new RenderError('render_timeout', 'The page did not finish loading in time.');
    }
    throw new RenderError('navigation_failed', navigationMessage(cause), { cause });
  }
  if (state.blocked)
    throw new RenderError('blocked_destination', 'The destination is not allowed.');
}

/** Navigation errors are summarised; Chromium's raw text can name internal hosts. */
function navigationMessage(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : '';
  if (/ERR_NAME_NOT_RESOLVED/.test(text)) return 'The hostname could not be resolved.';
  if (/ERR_CONNECTION_REFUSED/.test(text)) return 'The connection was refused.';
  if (/ERR_CERT/.test(text)) return 'The site presented an invalid certificate.';
  return 'The page could not be loaded.';
}
