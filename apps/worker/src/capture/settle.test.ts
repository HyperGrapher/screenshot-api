import { chromium } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { settle } from './settle';

const chromePath = process.env.CHROME_PATH;

describe.skipIf(!chromePath)('settle (CHROME_PATH)', () => {
  const viewport = { width: 320, height: 200 };
  const withPage = async (
    fn: (
      ctx: import('playwright-core').BrowserContext,
      page: import('playwright-core').Page,
    ) => Promise<void>,
  ) => {
    const browser = await chromium.launch({ executablePath: chromePath, args: ['--no-sandbox'] });
    try {
      const ctx = await browser.newContext({ viewport });
      const page = await ctx.newPage();
      await page.setContent('<body style="margin:0;background:#fff"><h1>x</h1></body>');
      await fn(ctx, page);
    } finally {
      await browser.close();
    }
  };

  it('returns quickly when the page closes mid-settle', async () => {
    await withPage(async (ctx, page) => {
      setTimeout(() => void page.close(), 300);
      const t = Date.now();
      await settle(ctx, page, { maxMs: 20_000, checkShell: true, viewport }).catch(() => {});
      expect(Date.now() - t).toBeLessThan(5_000);
    });
  }, 30_000);

  it('respects a small budget', async () => {
    await withPage(async (ctx, page) => {
      const t = Date.now();
      await settle(ctx, page, { maxMs: 600, checkShell: true, viewport });
      expect(Date.now() - t).toBeLessThan(2_500);
    });
  }, 30_000);
});
