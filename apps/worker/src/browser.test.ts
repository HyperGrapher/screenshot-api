import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';
import { launchBrowser, newContext } from './browser';

const chromePath = process.env.CHROME_PATH;

describe.skipIf(!chromePath)('browser (CHROME_PATH)', () => {
  it('renders inline HTML to a PNG and closes the context', async () => {
    let closed = false;
    const png = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const browser = yield* launchBrowser(chromePath as string);
          const context = yield* newContext(browser);
          context.on('close', () => {
            closed = true;
          });
          const page = yield* Effect.promise(() => context.newPage());
          yield* Effect.promise(() => page.setContent('<h1>hello</h1>'));
          return yield* Effect.promise(() => page.screenshot({ type: 'png' }));
        }),
      ),
    );
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(closed).toBe(true);
  }, 30_000);
});
