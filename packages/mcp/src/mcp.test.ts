import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ScreenshotError } from '@repo/sdk-node';
import { afterEach, describe, expect, it } from 'vitest';
import { createHttpApp } from './http';
import { createServer, type Renderer } from './server';

const calls: [string, Record<string, unknown>][] = [];
const fake = (over: Partial<Renderer> = {}): Renderer => ({
  takeJson: async (o) => {
    calls.push(['json', o]);
    return {
      url: 'https://r2/x.jpg',
      expires_at: '2030-01-01T00:00:00Z',
      content_type: 'image/jpeg',
      size: 3,
      cache_hit: false,
    };
  },
  download: async (url) => {
    calls.push(['download', { url }]);
    return Buffer.from([1, 2, 3]);
  },
  ...over,
});

async function connect(r: Renderer) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(r).connect(a);
  const c = new Client({ name: 't', version: '0' });
  await c.connect(b);
  return c;
}

afterEach(() => {
  calls.length = 0;
});

describe('tools', () => {
  it('lists the three tools', async () => {
    const c = await connect(fake());
    const names = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(['render_html', 'take_element_screenshot', 'take_screenshot']);
  });

  it('take_screenshot returns a JPEG image block plus the download link, from one render', async () => {
    const c = await connect(fake());
    const res = await c.callTool({
      name: 'take_screenshot',
      arguments: { url: 'https://example.com', full_page: true },
    });
    const [img, text] = res.content as {
      type: string;
      data?: string;
      mimeType?: string;
      text?: string;
    }[];
    expect(img).toMatchObject({
      type: 'image',
      mimeType: 'image/jpeg',
      data: Buffer.from([1, 2, 3]).toString('base64'),
    });
    expect(text?.text).toContain('https://r2/x.jpg');
    // one API call per tool call; the bytes come from the presigned URL
    expect(calls.map((c) => c[0])).toEqual(['json', 'download']);
    expect(calls[1]?.[1]).toEqual({ url: 'https://r2/x.jpg' });
    expect(calls[0]?.[1]).toMatchObject({
      url: 'https://example.com',
      full_page: true,
      format: 'jpeg',
      viewport_width: 1280,
    });
  });

  it('caps the width at 1280 and rejects larger requests', async () => {
    const c = await connect(fake());
    const bad = await c.callTool({
      name: 'take_screenshot',
      arguments: { url: 'https://e.com', viewport_width: 3000 },
    });
    expect(bad.isError).toBe(true);
    await c.callTool({
      name: 'take_screenshot',
      arguments: { url: 'https://e.com', viewport_width: 800 },
    });
    expect(calls[0]?.[1]).toMatchObject({ viewport_width: 800 });
  });

  it('element and html tools pass their own input', async () => {
    const c = await connect(fake());
    await c.callTool({
      name: 'take_element_screenshot',
      arguments: { url: 'https://e.com', selector: '#a' },
    });
    await c.callTool({ name: 'render_html', arguments: { html: '<h1>x</h1>' } });
    expect(calls[0]?.[1]).toMatchObject({ selector: '#a' });
    expect(calls[2]?.[1]).toMatchObject({ html: '<h1>x</h1>' });
  });

  it('large renders come back as a link only', async () => {
    const c = await connect(
      fake({
        takeJson: async () => ({
          url: 'https://r2/big.jpg',
          expires_at: '2030-01-01T00:00:00Z',
          content_type: 'image/jpeg',
          size: 3_000_000,
          cache_hit: false,
        }),
        download: async () => {
          throw new Error('must not download a render that is too large to return');
        },
      }),
    );
    const res = await c.callTool({
      name: 'take_screenshot',
      arguments: { url: 'https://example.com', full_page: true },
    });
    const content = res.content as { type: string; text?: string }[];
    expect(res.isError).toBeFalsy();
    expect(content.some((b) => b.type === 'image')).toBe(false);
    expect(content[0]?.text).toContain('https://r2/big.jpg');
  });

  it('turns API errors into tool errors the agent can read', async () => {
    const c = await connect(
      fake({
        takeJson: async () => {
          throw new ScreenshotError('blocked_destination', 'That address is not allowed.', 400);
        },
      }),
    );
    const res = await c.callTool({
      name: 'take_screenshot',
      arguments: { url: 'http://localhost' },
    });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0]?.text).toContain('blocked_destination');
  });
});

describe('http transport', () => {
  it('requires a bearer key and serves tools at /mcp', async () => {
    const app = createHttpApp('http://127.0.0.1:1');
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/mcp`;
    try {
      expect((await fetch(base, { method: 'POST' })).status).toBe(401);
      expect((await fetch(base.replace('/mcp', '/nope'), { method: 'POST' })).status).toBe(404);
      const c = new Client({ name: 't', version: '0' });
      await c.connect(
        new StreamableHTTPClientTransport(new URL(base), {
          requestInit: { headers: { authorization: 'Bearer ak_test' } },
        }),
      );
      expect((await c.listTools()).tools).toHaveLength(3);
      await c.close();
    } finally {
      app.close();
    }
  });
});

describe('http host check', () => {
  it('rejects a Host header that is not allowed', async () => {
    const app = createHttpApp('http://127.0.0.1:1', { allowedHosts: ['localhost:1'] });
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    const port = (app.address() as AddressInfo).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { authorization: 'Bearer ak_test' },
      });
      expect(res.status).toBe(403);
    } finally {
      app.close();
    }
  });
});
