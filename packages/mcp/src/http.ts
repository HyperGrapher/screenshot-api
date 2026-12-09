import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ScreenshotClient } from '@repo/sdk-node';
import { createServer } from './server';

const bearer = (req: IncomingMessage): string | null =>
  /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null;

/**
 * Streamable HTTP at `/mcp`. Stateless: every request gets its own server, and the caller's own
 * access key (`Authorization: Bearer <access key>`) is what talks to the API.
 */
export function createHttpApp(baseUrl: string, opts: { allowedHosts?: string[] } = {}) {
  const allowed = opts.allowedHosts?.map((h) => h.toLowerCase());
  return createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, message: string) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
    };
    // DNS-rebinding guard: a browser page on another origin must not reach a loopback server.
    if (allowed && !allowed.includes((req.headers.host ?? '').toLowerCase())) {
      return send(403, 'Host not allowed');
    }
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/mcp') return send(404, 'Not found');
    if (req.method !== 'POST') return send(405, 'Method not allowed (stateless server: POST only)');
    const key = bearer(req);
    if (!key) {
      res.setHeader('www-authenticate', 'Bearer');
      return send(401, 'Send your access key as "Authorization: Bearer <access key>".');
    }
    const server = createServer(new ScreenshotClient({ accessKey: key, baseUrl }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
}
