import { createHmac } from 'node:crypto';

// RFC 3986 unreserved characters stay; everything else is percent-encoded (matches Go `signing.pctEncode`).
const pctEncode = (s: string) =>
  Array.from(Buffer.from(s, 'utf8'), (c) =>
    /[A-Za-z0-9\-._~]/.test(String.fromCharCode(c))
      ? String.fromCharCode(c)
      : `%${c.toString(16).toUpperCase().padStart(2, '0')}`,
  ).join('');

export function canonical(params: [string, string][]): string {
  return params
    .filter(([k]) => k !== 'signature')
    .map(([k, v]) => [pctEncode(k), pctEncode(v)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

export const sign = (secret: string, params: [string, string][]): string =>
  createHmac('sha256', secret).update(canonical(params)).digest('hex');
