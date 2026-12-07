import { describe, expect, it } from 'vitest';
import { decryptCredentials, encryptCredentials } from './storage-credentials';

const key = Buffer.alloc(32, 7).toString('base64');

describe('storage credentials', () => {
  it('round-trips and never stores plaintext', () => {
    const creds = { access_key_id: 'AKID', secret_access_key: 'shh' };
    const enc = encryptCredentials(creds, key);
    expect(enc).not.toContain('shh');
    expect(enc.startsWith('v1:')).toBe(true);
    expect(decryptCredentials(enc, key)).toEqual(creds);
  });
});
