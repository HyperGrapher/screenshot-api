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

describe('createGuard', () => {
  const dns: Record<string, string[]> = {
    'example.com': ['93.184.216.34'],
    'internal.example': ['10.0.0.5'],
    'rebind.example': ['93.184.216.34', '127.0.0.1'],
    'v6.example': ['2606:4700:4700::1111'],
  };
  const guard = createGuard(async (h) => {
    const r = dns[h];
    if (!r) throw new Error('NXDOMAIN');
    return r;
  });
  const ok = async (u: string) => (await guard.check(u)).ok;

  it('allows public http(s) and inline schemes', async () => {
    expect(await ok('https://example.com/a?b=1')).toBe(true);
    expect(await ok('http://example.com')).toBe(true);
    expect(await ok('https://v6.example/')).toBe(true);
    expect(await ok('https://8.8.8.8/')).toBe(true);
    expect(await ok('data:text/plain;base64,aGk=')).toBe(true);
    expect(await ok('blob:https://example.com/uuid')).toBe(true);
    expect(await ok('about:blank')).toBe(true);
  });

  it.each([
    'file:///etc/passwd',
    'ftp://example.com/',
    'chrome://settings',
    'view-source:https://example.com',
    'javascript:alert(1)',
    'not a url',
  ])('blocks scheme/URL %s', async (u) => expect(await ok(u)).toBe(false));

  it.each([
    'http://localhost/',
    'http://127.0.0.1:8080/',
    'http://2130706433/', // decimal
    'http://0x7f000001/', // hex
    'http://0177.0.0.1/', // octal
    'http://127.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:7f00:1]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[fdaa::1]/',
    'http://internal.example/',
    'http://rebind.example/', // one private answer is enough
  ])('blocks destination %s', async (u) => expect(await ok(u)).toBe(false));

  it('reports an unresolvable host as unresolved, not blocked', async () => {
    expect(await guard.check('http://nxdomain.example/')).toMatchObject({
      ok: false,
      kind: 'unresolved',
    });
    expect(await guard.check('http://internal.example/')).toMatchObject({
      ok: false,
      kind: 'blocked',
    });
  });

  it('does not leak the internal address in the reason', async () => {
    const v = await guard.check('http://internal.example/');
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v)).not.toContain('10.0.0.5');
  });
});
