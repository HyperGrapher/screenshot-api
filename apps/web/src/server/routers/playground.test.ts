import { afterEach, describe, expect, it, vi } from 'vitest';
import { playgroundRouter } from './playground';

// A db whose key lookup always finds one key, so the router reaches its fetch.
const key = { id: 'k1', accessKey: 'ak_test', secretKeyEnc: 'x' };
const chain: Record<string, unknown> = {};
for (const m of ['select', 'from', 'where', 'orderBy']) chain[m] = () => chain;
chain.limit = async () => [key];
const caller = (userId: string | null) =>
  playgroundRouter.createCaller({ db: chain as never, userId });

afterEach(() => vi.unstubAllGlobals());

describe('playground.render', () => {
  it('forces response_type=json and returns the presigned url without the bytes', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            url: 'https://r2.example/x.png?sig=1',
            expires_at: '2026-01-01T00:00:00Z',
            content_type: 'image/png',
            size: 5_000_000,
            cache_hit: false,
          }),
          { headers: { 'content-type': 'application/json', 'x-request-id': 'r1' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const out = await caller('u1').render({
      params: { url: 'https://example.com', response_type: 'binary' },
    });
    const called = new URL((fetchMock.mock.calls[0] as unknown as [string])[0]);
    expect(called.searchParams.getAll('response_type')).toEqual(['json']);
    expect(out).toMatchObject({
      ok: true,
      url: 'https://r2.example/x.png?sig=1',
      bytes: 5_000_000,
    });
    expect(out).not.toHaveProperty('data');
  });

  it('reports an API error body without a url', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":{"code":"quota_exceeded"}}', { status: 429 })),
    );
    const out = await caller('u1').render({ params: { url: 'https://example.com' } });
    expect(out.ok).toBe(false);
    expect(out.url).toBeNull();
    expect(out.error).toMatchObject({ error: { code: 'quota_exceeded' } });
  });

  it('rejects an anonymous caller', async () => {
    await expect(caller(null).render({ params: {} })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });
});
