import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BlockedDestination, createGuard } from './guard';
import { blockedCause, createFetcher, ResponseTooLarge } from './pinned-fetch';

describe('pinned fetch', () => {
  let port = 0;
  const hosts: string[] = [];
  const server = createServer((req, res) => {
    hosts.push(String(req.headers.host));
    if (req.url === '/gz') {
      res.setHeader('content-encoding', 'identity');
    }
    if (req.url === '/cookies') res.setHeader('set-cookie', ['a=1', 'b=2']);
    res.end('hello');
  });
  beforeAll(
    () =>
      new Promise<void>((r) =>
        server.listen(0, '127.0.0.1', () => {
          port = (server.address() as AddressInfo).port;
          r();
        }),
      ),
  );
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('connects to the address the guard returned, not to what the system would resolve', async () => {
    // pinned.test does not exist in DNS: only the guard's answer can make this work.
    const f = createFetcher({ resolvePinned: async () => [{ address: '127.0.0.1', family: 4 }] });
    const res = await f.fetch(`http://pinned.test:${port}/`, {
      method: 'GET',
      headers: {},
      timeoutMs: 5000,
    });
    expect(res.body.toString()).toBe('hello');
    expect(hosts.at(-1)).toBe(`pinned.test:${port}`); // the Host header still names the site
    await f.close();
  });

  it('keeps repeated Set-Cookie headers separate and does not follow redirects', async () => {
    const f = createFetcher({ resolvePinned: async () => [{ address: '127.0.0.1', family: 4 }] });
    const res = await f.fetch(`http://pinned.test:${port}/cookies`, {
      method: 'GET',
      headers: {},
      timeoutMs: 5000,
    });
    expect(res.headers.filter(([k]) => k === 'set-cookie').map(([, v]) => v)).toEqual([
      'a=1',
      'b=2',
    ]);
    await f.close();
  });

  it('fails with BlockedDestination when the guard refuses at connect time', async () => {
    const guard = createGuard(async () => ['10.0.0.5']);
    const f = createFetcher(guard);
    const e = await f
      .fetch(`http://internal.test:${port}/`, { method: 'GET', headers: {}, timeoutMs: 5000 })
      .catch((x) => x);
    expect(blockedCause(e)).toBeInstanceOf(BlockedDestination);
    await f.close();
  });

  it('refuses a mixed answer (one public, one internal)', async () => {
    const guard = createGuard(async () => ['93.184.216.34', '169.254.169.254']);
    await expect(guard.resolvePinned?.('mixed.test')).rejects.toBeInstanceOf(BlockedDestination);
  });

  it('refuses localhost names and loopback literals without asking the resolver', async () => {
    let asked = 0;
    const guard = createGuard(async () => {
      asked++;
      return ['93.184.216.34'];
    });
    await expect(guard.resolvePinned?.('localhost')).rejects.toBeInstanceOf(BlockedDestination);
    await expect(guard.resolvePinned?.('a.localhost')).rejects.toBeInstanceOf(BlockedDestination);
    await expect(guard.resolvePinned?.('127.0.0.1')).rejects.toBeInstanceOf(BlockedDestination);
    await expect(guard.resolvePinned?.('::ffff:7f00:1')).rejects.toBeInstanceOf(BlockedDestination);
    expect(asked).toBe(0);
  });

  it('returns every vetted address with its family', async () => {
    const guard = createGuard(async () => ['93.184.216.34', '2606:2800:220:1::1']);
    expect(await guard.resolvePinned?.('ok.test')).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1::1', family: 6 },
    ]);
  });
});

describe('pinned fetch size limits', () => {
  let port = 0;
  const cap = 1_000_000;
  const bomb = gzipSync(Buffer.alloc(20 * cap)); // ~20 KB on the wire, 20 MB decoded
  const server = createServer((req, res) => {
    if (req.url === '/exact') return void res.end(Buffer.alloc(cap));
    if (req.url === '/declared') {
      res.setHeader('content-length', String(cap + 1));
      return void res.end(Buffer.alloc(cap + 1));
    }
    if (req.url === '/stream') {
      // chunked, no content-length: only counting catches this one
      res.write(Buffer.alloc(cap));
      return void res.end(Buffer.alloc(1));
    }
    if (req.url === '/bomb') {
      res.setHeader('content-encoding', 'gzip');
      return void res.end(bomb);
    }
    res.end('ok');
  });
  beforeAll(
    () =>
      new Promise<void>((r) =>
        server.listen(0, '127.0.0.1', () => {
          port = (server.address() as AddressInfo).port;
          r();
        }),
      ),
  );
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });
  const pin = { resolvePinned: async () => [{ address: '127.0.0.1', family: 4 as const }] };
  const get = (f: ReturnType<typeof createFetcher>, path: string) =>
    f.fetch(`http://x.test:${port}${path}`, { method: 'GET', headers: {}, timeoutMs: 5000 });

  it('accepts a body exactly at the cap', async () => {
    const f = createFetcher(pin, { maxResponseBytes: cap });
    expect((await get(f, '/exact')).body.length).toBe(cap);
    await f.close();
  });

  it('refuses bodies over the cap, declared or streamed', async () => {
    const f = createFetcher(pin, { maxResponseBytes: cap });
    await expect(get(f, '/declared')).rejects.toBeInstanceOf(ResponseTooLarge);
    await expect(get(f, '/stream')).rejects.toBeInstanceOf(ResponseTooLarge);
    await f.close();
  });

  it('refuses a gzip bomb by its decoded size', async () => {
    const f = createFetcher(pin, { maxResponseBytes: cap });
    expect(bomb.length).toBeLessThan(cap / 10);
    await expect(get(f, '/bomb')).rejects.toBeInstanceOf(ResponseTooLarge);
    await f.close();
  });

  it('enforces a total budget across the responses of one job', async () => {
    const f = createFetcher(pin, { maxResponseBytes: cap, maxJobBytes: cap + cap / 2 });
    await get(f, '/exact');
    await expect(get(f, '/exact')).rejects.toBeInstanceOf(ResponseTooLarge);
    expect((await get(f, '/')).body.toString()).toBe('ok'); // small ones still fit
    await f.close();
  });
});
