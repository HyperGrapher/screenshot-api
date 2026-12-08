import { Effect, type Scope } from 'effect';
import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  chromium,
} from 'playwright-core';

export class BrowserError extends Error {
  override readonly name = 'BrowserError';
}

/** Launches Chromium from an explicit executable path; closed when the scope closes. */
export const launchBrowser = (
  executablePath: string,
  args: readonly string[] = [],
  sandbox = true,
): Effect.Effect<Browser, BrowserError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        chromium.launch({
          executablePath,
          headless: true,
          args: [...args],
          // playwright-core adds --no-sandbox unless this is true.
          chromiumSandbox: sandbox,
        }),
      catch: (cause) => new BrowserError(`failed to launch ${executablePath}`, { cause }),
    }),
    (browser) => Effect.promise(() => browser.close()),
  );

/** One BrowserContext per job, always closed in the scope finalizer. */
export const newContext = (
  browser: Browser,
  options: BrowserContextOptions = {},
): Effect.Effect<BrowserContext, BrowserError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => browser.newContext({ ...options, serviceWorkers: 'block' }),
      catch: (cause) => new BrowserError('failed to create browser context', { cause }),
    }),
    (context) => Effect.promise(() => context.close()),
  );
