import { LIMITS, type RenderOptions } from '@repo/schema';
import type { BrowserContext, Page } from 'playwright-core';
import { RenderError } from '../errors';

type CdpFormat = 'png' | 'jpeg' | 'webp';
interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Playwright's own screenshot cannot emit WebP or cap a full page; the DevTools protocol can do both. */
async function cdpCapture(
  context: BrowserContext,
  page: Page,
  format: CdpFormat,
  quality: number,
  scale: number,
  clip: Clip,
  beyondViewport: boolean,
): Promise<Buffer> {
  const cdp = await context.newCDPSession(page);
  try {
    const { data } = await cdp.send('Page.captureScreenshot', {
      format,
      ...(format === 'png' ? {} : { quality }),
      captureBeyondViewport: beyondViewport,
      // clip.scale is what applies device_scale_factor to a CDP capture
      clip: { ...clip, scale },
    });
    return Buffer.from(data, 'base64');
  } finally {
    await cdp.detach().catch(() => {});
  }
}

/** The page's full height, capped at the 16,384 px limit. */
async function fullPageClip(page: Page, width: number): Promise<Clip> {
  // String expression: this package has no DOM lib, and the code runs in the page anyway.
  const height = await page.evaluate<number>(
    'Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)',
  );
  return {
    x: 0,
    y: 0,
    width,
    height: Math.max(1, Math.min(Math.ceil(height), LIMITS.maxFullPageHeight)),
  };
}

export const MIME: Record<RenderOptions['format'], string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

export async function pdf(page: Page, o: RenderOptions): Promise<Buffer> {
  return page.pdf({
    format: o.pdf_paper_format,
    landscape: o.pdf_landscape,
    printBackground: true,
  });
}

/** Capture just the element, in page coordinates, scrolled into view first. */
export async function elementShot(
  context: BrowserContext,
  page: Page,
  selector: string,
  o: RenderOptions,
): Promise<Buffer> {
  const element = page.locator(selector).first();
  try {
    await element.scrollIntoViewIfNeeded({ timeout: 5_000 });
    if (o.format === 'png') return await element.screenshot({ type: 'png', timeout: 10_000 });
    if (o.format === 'jpeg') {
      return await element.screenshot({ type: 'jpeg', quality: o.image_quality, timeout: 10_000 });
    }
    const box = await element.evaluate(
      (el) => {
        const r = (el as unknown as { getBoundingClientRect(): Clip }).getBoundingClientRect();
        const w = globalThis as unknown as { scrollX: number; scrollY: number };
        return { x: r.x + w.scrollX, y: r.y + w.scrollY, width: r.width, height: r.height };
      },
      undefined,
      { timeout: 5_000 },
    );
    if (box.width < 1 || box.height < 1) throw new Error('empty element');
    return await cdpCapture(
      context,
      page,
      'webp',
      o.image_quality,
      o.device_scale_factor,
      box,
      true,
    );
  } catch (cause) {
    throw new RenderError(
      'selector_not_found',
      'The element could not be captured (missing, hidden or empty).',
      { cause },
    );
  }
}

export async function pageShot(
  context: BrowserContext,
  page: Page,
  o: RenderOptions,
): Promise<Buffer> {
  if (o.full_page) {
    const clip = await fullPageClip(page, o.viewport_width);
    return cdpCapture(
      context,
      page,
      o.format as CdpFormat,
      o.image_quality,
      o.device_scale_factor,
      clip,
      true,
    );
  }
  if (o.format === 'png') return page.screenshot({ type: 'png' });
  if (o.format === 'jpeg') return page.screenshot({ type: 'jpeg', quality: o.image_quality });
  const view = { x: 0, y: 0, width: o.viewport_width, height: o.viewport_height };
  return cdpCapture(context, page, 'webp', o.image_quality, o.device_scale_factor, view, false);
}
