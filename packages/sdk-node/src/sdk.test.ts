import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  canonicalQuery,
  ScreenshotClient,
  ScreenshotError,
  signQuery,
  verifyWebhook,
} from './index';

const vectors = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../../testdata/signing-vectors.json'), 'utf8'),
);

describe('signing vectors (shared with Go and Python)', () => {
  for (const v of vectors.vectors) {
    it(v.name, () => {
      expect(canonicalQuery(v.params)).toBe(v.canonical);
      expect(signQuery(vectors.secret_key, v.params)).toBe(v.signature);
    });
  }
});

describe('webhook vectors (shared with Go and Python)', () => {
  for (const v of vectors.webhook_vectors) {
    it(v.name, () => {
      expect(verifyWebhook(v.body, v.header, vectors.webhook_secret, { now: v.t })).toBe(true);
      expect(verifyWebhook(`${v.body} `, v.header, vectors.webhook_secret, { now: v.t })).toBe(
        false,
      );
    });
  }
});

describe('verifyWebhook', () => {
  const body = '{"job_id":"j1","status":"succeeded"}';
  const header = (t: number, secret = 'whsec', b = body) =>
    `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${b}`).digest('hex')}`;

  it('accepts a valid signature', () => {
    expect(verifyWebhook(body, header(1000), 'whsec', { now: 1100 })).toBe(true);
    expect(verifyWebhook(Buffer.from(body), header(1000), 'whsec', { now: 1000 })).toBe(true);
  });
  it('rejects wrong secret, tampered body, stale timestamp and junk', () => {
    expect(verifyWebhook(body, header(1000, 'other'), 'whsec', { now: 1000 })).toBe(false);
    expect(verifyWebhook(`${body} `, header(1000), 'whsec', { now: 1000 })).toBe(false);
    expect(verifyWebhook(body, header(1000), 'whsec', { now: 2000 })).toBe(false);
    expect(verifyWebhook(body, 'garbage', 'whsec')).toBe(false);
    expect(verifyWebhook(body, null, 'whsec')).toBe(false);
  });
});

describe('client', () => {
  let base = '';
  const seen: { method?: string; url?: string; key?: string; body?: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => {
      body += d;
    });
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        key: req.headers['x-access-key'] as string,
        body,
      });
      if (req.url?.startsWith('/v1/jobs/')) {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ job_id: 'j1', status: 'queued', created_at: 'x' }));
      }
      const opts = body ? JSON.parse(body) : {};
      if (opts.url === 'https://bad.example') {
        res.statusCode = 429;
        res.setHeader('retry-after', '7');
        res.setHeader('content-type', 'application/json');
        return res.end(
          JSON.stringify({
            error: { code: 'rate_limited', message: 'slow down', request_id: 'req_1' },
          }),
        );
      }
      if (opts.async) {
        res.statusCode = 202;
        res.setHeader('content-type', 'application/json');
        return res.end(
          JSON.stringify({ job_id: 'j1', status: 'queued', status_url: '/v1/jobs/j1' }),
        );
      }
      if (opts.response_type === 'json') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ url: 'https://r2/x', size: 3 }));
      }
      res.setHeader('content-type', 'image/png');
      res.end(Buffer.from([1, 2, 3]));
    });
  });
  beforeAll(
    () =>
      new Promise<void>((r) =>
        server.listen(0, '127.0.0.1', () => {
          base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
          r();
        }),
      ),
  );
  afterAll(() => {
    server.close();
  });

  const client = () => new ScreenshotClient({ accessKey: 'ak', secretKey: 'sk', baseUrl: base });

  it('take sends the key, forces binary and returns bytes', async () => {
    const buf = await client().take({ url: 'https://example.com' });
    expect([...buf]).toEqual([1, 2, 3]);
    const last = seen.at(-1);
    expect(last?.key).toBe('ak');
    expect(JSON.parse(last?.body ?? '{}')).toEqual({
      url: 'https://example.com',
      async: false,
      response_type: 'binary',
    });
  });
  it('take and takeJson stay synchronous even if async or webhook_url sneak in', async () => {
    const sneaky = { url: 'https://example.com', async: true, webhook_url: 'https://h.test/x' };
    await client().takeJson(sneaky as never);
    expect(JSON.parse(seen.at(-1)?.body ?? '{}')).toEqual({
      url: 'https://example.com',
      async: false,
      response_type: 'json',
    });
    await client().take(sneaky as never);
    expect(JSON.parse(seen.at(-1)?.body ?? '{}')).toMatchObject({ async: false });
    expect(JSON.parse(seen.at(-1)?.body ?? '{}')).not.toHaveProperty('webhook_url');
  });
  it('takeJson, takeAsync and getJob', async () => {
    expect((await client().takeJson({ url: 'https://example.com' })).url).toBe('https://r2/x');
    await client().takeAsync({ url: 'https://example.com' }, { webhookUrl: 'https://hook.test/x' });
    expect(JSON.parse(seen.at(-1)?.body ?? '{}')).toMatchObject({
      async: true,
      webhook_url: 'https://hook.test/x',
    });
    expect((await client().getJob('j 1')).job_id).toBe('j1');
    expect(seen.at(-1)?.url).toBe('/v1/jobs/j%201');
  });
  it('maps API errors to ScreenshotError', async () => {
    const err = await client()
      .take({ url: 'https://bad.example' })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ScreenshotError);
    expect(err).toMatchObject({
      code: 'rate_limited',
      status: 429,
      requestId: 'req_1',
      retryAfterSeconds: 7,
    });
  });
  it('generateSignedUrl signs exactly what it emits', () => {
    const url = new URL(
      client().generateSignedUrl(
        { url: 'https://example.com', full_page: true, hide_selectors: ['.a', '.b'] },
        { now: 1000, expiresIn: 60 },
      ),
    );
    expect(url.searchParams.get('expires')).toBe('1060');
    expect(url.searchParams.get('access_key')).toBe('ak');
    expect(url.searchParams.getAll('hide_selectors')).toEqual(['.a', '.b']);
    const pairs = [...url.searchParams.entries()].filter(([k]) => k !== 'signature');
    expect(url.searchParams.get('signature')).toBe(signQuery('sk', pairs));
  });
  it('refuses to sign without a secret or with object options', () => {
    expect(() =>
      new ScreenshotClient({ accessKey: 'ak', baseUrl: base }).generateSignedUrl({
        url: 'https://e.com',
      }),
    ).toThrow(/secretKey/);
    expect(() => client().generateSignedUrl({ url: 'https://e.com', headers: { a: 'b' } })).toThrow(
      /take\(\)/,
    );
  });
});
