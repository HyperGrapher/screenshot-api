import type { PlaywrightBlocker } from '@ghostery/adblocker-playwright';
import { LIMITS, type RenderJob, type RenderOptions } from '@repo/schema';
import type { BrowserContext, Page, Route } from 'playwright-core';
import type { RenderOutput } from '../engine';
import { RenderError } from '../errors';
import type { NetworkGuard } from '../guard';
import { renderMarkdown } from '../markdown';
import { elementShot, MIME, pageShot, pdf } from './output';
import { loadLazyContent, preparePage } from './page-control';

export interface CaptureDeps {
  readonly guard: NetworkGuard;
  /** Ghostery blocker for this job, if any. */
  readonly blocker: PlaywrightBlocker | undefined;
  readonly log: (msg: string, extra?: Record<string, unknown>) => void;
  readonly selectorWaitMs?: number;
}

const isTimeout = (e: unknown) => e instanceof Error && e.name === 'TimeoutError';

function toCookies(o: RenderOptions) {
  return (o.cookies ?? []).map((c) => {
    if (!c.domain && !o.url) {
      throw new RenderError(
        'invalid_options',
        'Cookies need a domain when rendering html or markdown.',
      );
    }
    return {
      name: c.name,
      value: c.value,
      // With neither domain nor path, scope the cookie to the page URL.
      ...(c.domain ? { domain: c.domain, path: c.path ?? '/' } : { url: o.url as string }),
      ...(c.secure !== undefined ? { secure: c.secure } : {}),
      ...(c.http_only !== undefined ? { httpOnly: c.http_only } : {}),
      ...(c.same_site ? { sameSite: c.same_site } : {}),
      ...(c.expires ? { expires: c.expires } : {}),
    };
  });
}

/** Load the input (url, html or markdown). Returns once the page has fired `load`. */
async function load(
  page: Page,
  o: RenderOptions,
  timeout: number,
  state: { blocked?: string; unresolved: boolean },
): Promise<void> {
  try {
    if (o.url) await page.goto(o.url, { waitUntil: 'load', timeout });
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

export async function capture(
  context: BrowserContext,
  job: RenderJob,
  deps: CaptureDeps,
): Promise<RenderOutput> {
  const o = job.options;
  const deadline = Date.parse(job.deadline);
  const remainingMs = () => Math.max(0, deadline - Date.now());
  const timings: Record<string, number> = {};
  const page = await context.newPage();
  const state: { blocked?: string; unresolved: boolean } = { unresolved: false };

  const enforce = async (route: Route) => {
    const request = route.request();
    const verdict = await deps.guard.check(request.url());
    if (verdict.ok) return route.fallback();
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      if (verdict.kind === 'blocked') state.blocked = verdict.reason;
      else state.unresolved = true;
    }
    return route.abort('blockedbyclient');
  };
  // Order matters: Playwright runs the most recently registered route first, and Ghostery's
  // handler ends the chain with continue(). The guard therefore goes on the page AFTER Ghostery so
  // it sees every request first; the context-level guard covers popups until they are wired up.
  // This applies to html/markdown input too: injected markup can fetch internal addresses.
  await context.route('**/*', enforce);
  context.on('page', (p) => void p.route('**/*', enforce));
  if (deps.blocker) await deps.blocker.enableBlockingInPage(page);
  await page.route('**/*', enforce);

  if (o.cookies?.length) await context.addCookies(toCookies(o));

  let t = performance.now();
  await load(page, o, Math.max(1_000, remainingMs()), state);
  timings.navigate_ms = Math.round(performance.now() - t);

  t = performance.now();
  try {
    await preparePage(page, o, {
      remainingMs,
      log: deps.log,
      selectorWaitMs: deps.selectorWaitMs,
    });
    if (o.full_page && !o.selector && o.format !== 'pdf') {
      await loadLazyContent(page, LIMITS.maxFullPageHeight, remainingMs());
    }
    timings.prepare_ms = Math.round(performance.now() - t);

    t = performance.now();
    let bytes: Buffer;
    if (o.format === 'pdf') bytes = await pdf(page, o);
    else if (o.selector) bytes = await elementShot(context, page, o.selector, o);
    else bytes = await pageShot(context, page, o);
    timings.screenshot_ms = Math.round(performance.now() - t);

    if (bytes.length > LIMITS.maxOutputBytes) {
      throw new RenderError('internal_error', 'The render exceeds the 25 MB output limit.');
    }
    return { bytes, mime: MIME[o.format], timings };
  } catch (cause) {
    if (cause instanceof RenderError) throw cause;
    if (isTimeout(cause))
      throw new RenderError('render_timeout', 'The render ran out of time.', { cause });
    throw cause;
  }
}
