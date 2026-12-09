import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM for `secret_key_enc` / `credentials_enc`.
 * Format: `v1:<iv b64>:<tag b64>:<ciphertext b64>`. Key: 32 bytes, base64, from ENCRYPTION_KEY.
 * The Go API implements the same format to decrypt secrets for HMAC verification.
 */
function keyFrom(b64: string): Buffer {
  // Standard base64 only (Node would also accept base64url); Go is strict about this too.
  if (!/^[A-Za-z0-9+/]{43}=$/.test(b64)) {
    throw new Error('ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  }
  const key = Buffer.from(b64, 'base64');
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  return key;
}

export function encrypt(plaintext: string, keyB64: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(keyB64), iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    ct.toString('base64'),
  ].join(':');
}

export function decrypt(payload: string, keyB64: string): string {
  const [version, iv, tag, ct] = payload.split(':');
  if (version !== 'v1' || !iv || !tag || !ct) throw new Error('unsupported ciphertext format');
  const ivBuf = Buffer.from(iv, 'base64');
  const tagBuf = Buffer.from(tag, 'base64');
  if (ivBuf.length !== 12 || tagBuf.length !== 16) throw new Error('malformed ciphertext');
  const decipher = createDecipheriv('aes-256-gcm', keyFrom(keyB64), ivBuf, { authTagLength: 16 });
  decipher.setAuthTag(tagBuf);
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString(
    'utf8',
  );
}
