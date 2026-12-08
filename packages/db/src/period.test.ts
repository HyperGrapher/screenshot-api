import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { currentPeriod } from './period';

const cases = JSON.parse(
  readFileSync(new URL('../../../testdata/period-cases.json', import.meta.url), 'utf8'),
).cases as Array<Record<string, string>>;

describe('currentPeriod', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const got = currentPeriod(
      new Date(c.start as string),
      new Date(c.end as string),
      new Date(c.now as string),
    );
    expect(got.start.toISOString().replace('.000Z', 'Z')).toBe(c.wantStart);
    expect(got.end.toISOString().replace('.000Z', 'Z')).toBe(c.wantEnd);
  });
});
