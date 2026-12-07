import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createGuard, isBlockedAddress } from './guard';

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254', // cloud metadata
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fdaa:0:1::3', // Fly private network
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a00:1',
    '::127.0.0.1',
    'ff02::1',
  ])('blocks %s', (a) => expect(isBlockedAddress(a)).toBe(true));

  it.each([
    '8.8.8.8',
    '93.184.216.34',
    '172.15.255.255',
    '172.32.0.1',
    '1.1.1.1',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
  ])('allows %s', (a) => expect(isBlockedAddress(a)).toBe(false));

  it('refuses things that are not addresses', () => {
    expect(isBlockedAddress('not-an-ip')).toBe(true);
  });
});

interface SsrfCases {
  dns: Record<string, string[]>;
  cases: Array<{ name: string; url: string; expect: 'blocked' | 'unresolved' | 'allowed' }>;
}
const shared = JSON.parse(
  readFileSync(new URL('../../../testdata/ssrf-cases.json', import.meta.url), 'utf8'),
) as SsrfCases;

describe('createGuard (testdata/ssrf-cases.json)', () => {
  const guard = createGuard(async (h) => {
    const r = shared.dns[h];
    if (!r) throw new Error('NXDOMAIN');
    return r;
  });

  it('has cases in every category', () => {
    for (const k of ['blocked', 'unresolved', 'allowed'] as const) {
      expect(shared.cases.some((c) => c.expect === k)).toBe(true);
    }
  });

  it.each(shared.cases.map((c) => [c.name, c] as const))('%s', async (_n, c) => {
    const v = await guard.check(c.url);
    if (c.expect === 'allowed') return expect(v).toEqual({ ok: true });
    expect(v).toMatchObject({ ok: false, kind: c.expect });
    // Policy refusals never echo what the host resolved to.
    expect(JSON.stringify(v)).not.toMatch(/10\.0\.0\.5|127\.0\.0\.1|169\.254|fdaa/);
  });
});
