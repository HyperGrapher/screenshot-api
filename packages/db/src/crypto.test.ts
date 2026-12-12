import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decrypt, encrypt } from './crypto';

const key = randomBytes(32).toString('base64');

describe('crypto', () => {
  it('round-trips and uses a fresh IV each time', () => {
    const a = encrypt('sk_secret', key);
    expect(decrypt(a, key)).toBe('sk_secret');
    expect(encrypt('sk_secret', key)).not.toBe(a);
  });

  it('rejects a wrong key, tampering and a short key', () => {
    const a = encrypt('x', key);
    expect(() => decrypt(a, randomBytes(32).toString('base64'))).toThrow();
    expect(() => decrypt(`${a.slice(0, -2)}AA`, key)).toThrow();
    expect(() => encrypt('x', 'c2hvcnQ=')).toThrow(/32 bytes/);
  });

  it('rejects short tags and base64url keys', () => {
    const [v, iv, tag, ct] = encrypt('x', key).split(':');
    const short = Buffer.from(tag as string, 'base64')
      .subarray(0, 4)
      .toString('base64');
    expect(() => decrypt([v, iv, short, ct].join(':'), key)).toThrow(/malformed/);
    const urlKey = Buffer.alloc(32, 0xfb).toString('base64url'); // contains - and _
    expect(() => encrypt('x', urlKey)).toThrow(/32 bytes/);
  });
});
