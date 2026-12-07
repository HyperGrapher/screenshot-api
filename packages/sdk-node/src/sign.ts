import { createHmac, timingSafeEqual } from 'node:crypto';

// RFC 3986 unreserved characters stay; everything else is percent-encoded UTF-8.
// Matches Go `signing.escape` and testdata/signing-vectors.json.
const pctEncode = (s: string): string =>
  Array.from(Buffer.from(s, 'utf8'), (c) =>
    /[A-Za-z0-9\-._~]/.test(String.fromCharCode(c))
      ? String.fromCharCode(c)
      : `%${c.toString(16).toUpperCase().padStart(2, '0')}`,
  ).join('');

export type QueryPairs = ReadonlyArray<readonly [string, string]>;

/** Every parameter except `signature`, encoded, sorted by key then value, joined with `&`. */
export function canonicalQuery(params: QueryPairs): string {
  return params
    .filter(([k]) => k !== 'signature')
    .map(([k, v]) => [pctEncode(k), pctEncode(v)] as const)
    .sort((a, b) =>
      a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1,
    )
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

/** hex(HMAC-SHA256(secret, canonical query)). */
export const signQuery = (secret: string, params: QueryPairs): string =>
  createHmac('sha256', secret).update(canonicalQuery(params)).digest('hex');

export interface VerifyWebhookOptions {
  /** Reject deliveries whose timestamp is further than this from now. Default 300. */
  toleranceSeconds?: number;
  /** Unix seconds; injectable for tests. */
  now?: number;
}

/**
 * Verify an `X-Signature: t=<unix>,v1=<hex>` header, where v1 = HMAC-SHA256(secret, `${t}.${body}`).
 * Pass the raw request body, not a re-serialised object.
 */
export function verifyWebhook(
  body: string | Uint8Array,
  header: string | null | undefined,
  secret: string,
  opts: VerifyWebhookOptions = {},
): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(',').map((p) => {
      const i = p.indexOf('=');
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1 || !/^[0-9a-f]+$/i.test(parts.v1)) return false;
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (opts.toleranceSeconds ?? 300)) return false;
  const expected = createHmac('sha256', secret)
    .update(`${t}.`)
    .update(typeof body === 'string' ? Buffer.from(body, 'utf8') : body)
    .digest();
  const got = Buffer.from(parts.v1, 'hex');
  return got.length === expected.length && timingSafeEqual(got, expected);
}
