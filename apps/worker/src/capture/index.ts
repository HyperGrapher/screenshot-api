import { fromPlaywrightDetails, type PlaywrightBlocker } from '@ghostery/adblocker-playwright';
import { LIMITS, type RenderJob, type RenderOptions } from '@repo/schema';
import type { BrowserContext, Page, Request, Route } from 'playwright-core';
import type { RenderOutput } from '../engine';
import { RenderError } from '../errors';
import type { NetworkGuard, Verdict } from '../guard';
import { renderMarkdown } from '../markdown';
import { blockedCause, type Fetcher } from '../pinned-fetch';
import { elementShot, MIME, pageShot, pdf } from './output';
import { loadLazyContent, preparePage } from './page-control';
import { settle } from './settle';
import { hostOf, sameSite } from './site';

export interface CaptureDeps {
  readonly guard: NetworkGuard;
  /** Connects only to addresses the guard vetted at connect time (ADR 0005). */
  readonly fetcher: Fetcher;
  /** Ghostery blocker for this job, if any. */
  readonly blocker: PlaywrightBlocker | undefined;
  readonly log: (msg: string, extra?: Record<string, unknown>) => void;
  readonly selectorWaitMs?: number;
  /** Upper bound for the "wait until the page looks finished" step (default 8 s). */
  readonly settleMaxMs?: number;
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

interface CaptureState {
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
async function load(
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

const HOP_BY_HOP = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-length',
]);

/** The body was decoded by the fetcher, so the encoding and length headers no longer apply. */
function toFulfillHeaders(headers: Array<[string, string]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of headers) {
    if (HOP_BY_HOP.has(k) || k === 'content-encoding') continue;
    // Playwright takes repeated headers (set-cookie) as one value separated by newlines.
    out[k] = k in out ? `${out[k]}\n${v}` : v;
  }
  return out;
}

/** Default cap for the settle step, and what is kept back for capture and upload. */
const SETTLE_MAX_MS = 8_000;
const SETTLE_RESERVE_MS = 5_000;
/** loadLazyContent never scrolls for longer than this; a smaller remaining budget cuts it short. */
const LAZY_LOAD_MAX_MS = 6_000;

/** PRD: every redirect hop is re-checked by the guard, and chains are capped. */
const MAX_REDIRECTS = 10;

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
  const state: CaptureState = { unresolved: false, targetHost: o.url ? hostOf(o.url) : undefined };

  /** Playwright throws for a popup's first request ("Frame ... is not available"). */
  const isMainDocument = (request: Request): boolean => {
    try {
      return request.isNavigationRequest() && request.frame() === page.mainFrame();
    } catch {
      return false;
    }
  };

  const abortRoute = (request: Request, verdict: Extract<Verdict, { ok: false }>, r: Route) => {
    if (isMainDocument(request)) {
      if (verdict.kind === 'blocked') state.blocked = verdict.reason;
      else state.unresolved = true;
    }
    return r.abort('blockedbyclient');
  };

  /**
   * Chromium follows redirects internally and Playwright never routes the hops, so a public URL
   * could 302 to 169.254.169.254 unseen. This handler owns every http(s) request: guard the URL,
   * apply the ad blocker's verdict, fetch WITHOUT following redirects, guard each `Location`, and
   * only then hand the browser a final response. The main document is the one exception: it is
   * aborted at a redirect and `gotoFollowingRedirects` navigates to the checked target.
   */
  const enforceRoute = async (route: Route) => {
    const request = route.request();
    const verdict = await deps.guard.check(request.url());
    if (!verdict.ok) return abortRoute(request, verdict, route);
    if (!/^https?:/i.test(request.url())) return route.fallback();

    const mainDocument = isMainDocument(request);
    if (deps.blocker && !mainDocument) {
      // The matcher reads the request's frame, which throws for popups: fail open, the guard above
      // has already vetted the destination.
      let ruling: { redirect?: { body: string; contentType: string }; match: boolean } = {
        match: false,
      };
      try {
        ruling = deps.blocker.match(fromPlaywrightDetails(request));
      } catch (e) {
        deps.log('blocker failed', { err: String(e) });
      }
      const { redirect, match } = ruling;
      if (redirect !== undefined) {
        const base64 = redirect.contentType.endsWith(';base64');
        return route.fulfill({
          body: base64 ? Buffer.from(redirect.body, 'base64') : redirect.body,
          contentType: base64 ? redirect.contentType.slice(0, -7) : redirect.contentType,
        });
      }
      if (match === true) return route.abort('blockedbyclient');
    }

    let url = request.url();
    try {
      for (let hop = 0; ; hop++) {
        const response = await deps.fetcher.fetch(url, {
          method: request.method(),
          headers: await outgoingHeaders(request, url),
          body: request.postDataBuffer(),
          timeoutMs: Math.max(1_000, remainingMs()),
        });
        const location = response.headers.find(([k]) => k === 'location')?.[1];
        if (!(response.status >= 300 && response.status < 400 && location)) {
          return route.fulfill({
            status: response.status,
            headers: toFulfillHeaders(response.headers),
            body: response.body,
          });
        }
        const target = new URL(location, url).toString();
        const next = await deps.guard.check(target);
        if (!next.ok) return abortRoute(request, next, route);
        if (mainDocument) {
          state.redirectTo = target;
          // A redirect within the same site is still "the target"; one to another site is not.
          const next = hostOf(target);
          if (state.targetHost && next && sameSite(state.targetHost, next)) state.targetHost = next;
          return route.abort('aborted');
        }
        if (hop >= MAX_REDIRECTS) return route.abort('failed');
        url = target;
      }
    } catch (e) {
      // The connection was refused at connect time: the name now resolves somewhere internal.
      const blocked = blockedCause(e);
      if (blocked)
        return abortRoute(request, { ok: false, kind: 'blocked', reason: blocked.reason }, route);
      return route.abort('failed');
    }
  };

  /** No error may escape into Playwright's dispatcher: an unhandled one kills the whole process. */
  const enforce = async (route: Route) => {
    try {
      await enforceRoute(route);
    } catch (e) {
      deps.log('guard route failed', { err: String(e) });
      await route.abort('failed').catch(() => {});
    }
  };

  /** What the browser would have sent: its own headers, the context's cookies, extra headers and UA. */
  const outgoingHeaders = async (
    request: Request,
    url: string,
  ): Promise<Record<string, string>> => {
    const isNavigation = isMainDocument(request);
    const h: Record<string, string> = {};
    for (const [k, v] of Object.entries(request.headers())) if (!HOP_BY_HOP.has(k)) h[k] = v;
    const host = hostOf(url);
    // Custom headers (Authorization, API tokens) belong to the site that was asked for, not to the
    // ad, analytics and CDN hosts its pages load.
    if (state.targetHost && host && sameSite(state.targetHost, host)) {
      for (const [k, v] of Object.entries(o.headers ?? {})) h[k.toLowerCase()] = v;
    }
    if (o.user_agent) h['user-agent'] = o.user_agent;
    // Cookies are stored per site, but a browser does not send SameSite=Strict/Lax cookies on
    // cross-site subresource requests; neither do we.
    const top = hostOf(page.url()) ?? state.targetHost;
    const crossSite = !isNavigation && !!top && !!host && !sameSite(top, host);
    const cookies = (await context.cookies(url)).filter(
      (c) => !(crossSite && (c.sameSite === 'Strict' || c.sameSite === 'Lax')),
    );
    if (cookies.length > 0) h.cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    return h;
  };
  // Order matters: Playwright runs the most recently registered route first, and Ghostery's
  // handler ends the chain with continue(). The guard therefore goes on the page AFTER Ghostery so
  // it sees every request first; the context-level guard covers popups until they are wired up.
  // This applies to html/markdown input too: injected markup can fetch internal addresses.
  await context.route('**/*', enforce);
  // Popups are never captured. Close them; until they are gone their requests still pass the
  // context-level guard above.
  context.on('page', (p) => {
    if (p !== page) void p.close().catch(() => {});
  });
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
    timings.prepare_ms = Math.round(performance.now() - t);

    let truncated = false;
    if (o.wait_until_stable && o.format !== 'pdf') {
      t = performance.now();
      // Leave room for the capture and the upload.
      const settleCap = deps.settleMaxMs ?? SETTLE_MAX_MS;
      const settleMs = Math.min(settleCap, remainingMs() - SETTLE_RESERVE_MS);
      const result = await settle(context, page, {
        maxMs: settleMs,
        checkShell: o.url !== undefined,
        viewport: { width: o.viewport_width, height: o.viewport_height },
      });
      timings.settle_ms = Math.round(performance.now() - t);
      deps.log('settle', { ...result });
      // Only the caller's own budget made this render worse: a longer timeout would have settled.
      if (settleMs < settleCap && result.reason !== 'stable') truncated = true;
    }

    t = performance.now();
    if (o.full_page && !o.selector && o.format !== 'pdf') {
      const budget = remainingMs();
      if (budget < LAZY_LOAD_MAX_MS) truncated = true;
      await loadLazyContent(page, LIMITS.maxFullPageHeight, budget);
    }
    timings.prepare_ms += Math.round(performance.now() - t);

    t = performance.now();
    let bytes: Buffer;
    if (o.format === 'pdf') bytes = await pdf(page, o);
    else if (o.selector) bytes = await elementShot(context, page, o.selector, o);
    else bytes = await pageShot(context, page, o);
    timings.screenshot_ms = Math.round(performance.now() - t);

    if (bytes.length > LIMITS.maxOutputBytes) {
      throw new RenderError('internal_error', 'The render exceeds the 25 MB output limit.');
    }
    return { bytes, mime: MIME[o.format], timings, ...(truncated ? { truncated } : {}) };
  } catch (cause) {
    if (cause instanceof RenderError) throw cause;
    if (isTimeout(cause))
      throw new RenderError('render_timeout', 'The render ran out of time.', { cause });
    throw cause;
  }
}
