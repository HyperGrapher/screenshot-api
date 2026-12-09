import type { Browser } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { createChromiumEngine } from './chromium';

const chromePath = process.env.CHROME_PATH;
const until = async (cond: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return cond();
};

describe.skipIf(!chromePath)('chromium lifecycle (CHROME_PATH)', () => {
  it('relaunches by itself after the browser process dies', async () => {
    const launched: Browser[] = [];
    const engine = createChromiumEngine({
      executablePath: chromePath as string,
      blocking: false,
      onLaunch: (b) => launched.push(b),
    });
    await engine.start();
    expect(engine.healthy()).toBe(true);
    await launched[0]?.close(); // the process goes away, as in a crash
    expect(engine.healthy()).toBe(false);
    expect(await until(() => engine.healthy())).toBe(true);
    expect(launched).toHaveLength(2);
    await engine.stop();
  }, 40_000);

  it('stop during launch closes the new browser and nothing relaunches', async () => {
    const launched: Browser[] = [];
    const engine = createChromiumEngine({
      executablePath: chromePath as string,
      blocking: false,
      onLaunch: (b) => launched.push(b),
    });
    const starting = engine.start().catch(() => {});
    await engine.stop(); // races the launch
    await starting;
    expect(engine.healthy()).toBe(false);
    await new Promise((r) => setTimeout(r, 1_000));
    expect(engine.healthy()).toBe(false);
    for (const b of launched) expect(b.isConnected()).toBe(false);
  }, 40_000);
});
