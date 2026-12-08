import { Effect } from 'effect';
import { chromium } from 'playwright-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { launchBrowser } from './browser';

describe('browser sandbox', () => {
  afterEach(() => vi.restoreAllMocks());

  const launchedWith = async (sandbox?: boolean) => {
    const spy = vi
      .spyOn(chromium, 'launch')
      .mockResolvedValue({ close: async () => {} } as unknown as Awaited<
        ReturnType<typeof chromium.launch>
      >);
    await Effect.runPromise(
      Effect.scoped(
        sandbox === undefined
          ? launchBrowser('/x/chrome')
          : launchBrowser('/x/chrome', [], sandbox),
      ),
    );
    return spy.mock.calls.at(-1)?.[0];
  };

  it('launches with the sandbox unless disabled', async () => {
    expect((await launchedWith())?.chromiumSandbox).toBe(true);
    expect((await launchedWith(false))?.chromiumSandbox).toBe(false);
  });
});
