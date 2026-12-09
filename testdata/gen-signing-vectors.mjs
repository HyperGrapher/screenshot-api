// Regenerates testdata/signing-vectors.json with an implementation independent of the Go/Node/Python code.
import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const enc = (s) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
const canonical = (params) =>
  params
    .filter(([k]) => k !== 'signature')
    .map(([k, v]) => [enc(k), enc(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

const secret = 'demo_secret_key';
const cases = [
  [
    'basic',
    [
      ['url', 'https://example.com'],
      ['access_key', 'demo_access_key'],
    ],
  ],
  [
    'order independent',
    [
      ['access_key', 'demo_access_key'],
      ['url', 'https://example.com'],
    ],
  ],
  [
    'with expires',
    [
      ['url', 'https://example.com'],
      ['access_key', 'demo_access_key'],
      ['expires', '1893456000'],
    ],
  ],
  [
    'reserved characters',
    [
      ['url', 'https://example.com/a?b=c&d=e#f'],
      ['access_key', 'demo_access_key'],
    ],
  ],
  [
    'unicode',
    [
      ['url', 'https://example.com/ü/日本'],
      ['access_key', 'demo_access_key'],
    ],
  ],
  [
    'spaces and RFC 3986 extras',
    [
      ['access_key', 'demo_access_key'],
      ['selector', "div > p:not(.x)!*'"],
      ['url', 'https://example.com/a b+c'],
    ],
  ],
  [
    'repeated keys sorted by value',
    [
      ['hide_selectors', '.b'],
      ['access_key', 'demo_access_key'],
      ['hide_selectors', '.a'],
      ['url', 'https://example.com'],
    ],
  ],
  [
    'signature param ignored',
    [
      ['url', 'https://example.com'],
      ['access_key', 'demo_access_key'],
      ['signature', 'deadbeef'],
    ],
  ],
  [
    'empty value',
    [
      ['url', 'https://example.com'],
      ['access_key', 'demo_access_key'],
      ['styles', ''],
    ],
  ],
];
// Webhook header: `t=<unix>,v1=hex(HMAC-SHA256(secret, "<t>.<body>"))`.
const webhookSecret = 'whsec_test_secret';
const webhookCases = [
  ['basic', 1_700_000_000, '{"job_id":"j1","status":"succeeded"}'],
  ['unicode body', 1_700_000_123, '{"error":{"message":"ü ✓ 日本"}}'],
  ['empty object', 1_893_456_000, '{}'],
];
const out = {
  description:
    'HMAC-SHA256(secret_key, canonical_query), hex; webhook_vectors cover the X-Signature header. Shared by the Go, Node and Python suites. Regenerate with testdata/gen-signing-vectors.mjs.',
  secret_key: secret,
  webhook_secret: webhookSecret,
  webhook_vectors: webhookCases.map(([name, t, body]) => ({
    name,
    t,
    body,
    header: `t=${t},v1=${createHmac('sha256', webhookSecret).update(`${t}.${body}`).digest('hex')}`,
  })),
  vectors: cases.map(([name, params]) => {
    const c = canonical(params);
    return {
      name,
      params,
      canonical: c,
      signature: createHmac('sha256', secret).update(c).digest('hex'),
    };
  }),
};
writeFileSync(
  new URL('./signing-vectors.json', import.meta.url),
  `${JSON.stringify(out, null, 2)}\n`,
);
