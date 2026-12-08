import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import type { NetworkGuard } from './guard';
import { BlockedDestination } from './guard';

/**
 * Egress proxy for everything Playwright's `route()` cannot see: WebSocket handshakes (also from
 * dedicated Workers), `<link rel=prefetch>`, WebRTC and any other traffic that leaves Chromium's
 * network stack without passing the Fetch domain (docs/adr/0005-ssrf-redirects.md, "Residual").
 *
 * Chromium is pointed at this proxy for every context. The proxy dials only addresses the job's
 * guard vetted at connect time, so a rebinding name cannot reach an internal host either, and it
 * resolves names itself: Chromium never does a DNS lookup of its own for proxied requests.
 *
 * Each job gets its own proxy on an ephemeral loopback port, bound to that job's guard. Chromium
 * does not answer proxy authentication for CONNECT tunnels reliably, so the port is the identity;
 * the proxy can only ever reach what the guard allows, so another local process using it gains
 * nothing.
 */
export interface EgressProxy {
  readonly port: number;
  close(): Promise<void>;
}

const DIAL_TIMEOUT_MS = 10_000;

export async function startEgressProxy(guard: NetworkGuard): Promise<EgressProxy> {
  /** Where a connection to host:port may go, or why not. */
  const resolveTarget = async (
    guard: NetworkGuard,
    host: string,
    port: number,
    scheme: 'http' | 'https',
  ): Promise<{ host: string; family?: 4 | 6 }> => {
    if (guard.resolvePinned) {
      const [first] = await guard.resolvePinned(host);
      if (!first) throw new Error('host did not resolve');
      return { host: first.address, family: first.family };
    }
    // Test doubles have no pinning: use their verdict and the system resolver.
    const verdict = await guard.check(
      `${scheme}://${host.includes(':') ? `[${host}]` : host}:${port}/`,
    );
    if (!verdict.ok) throw new BlockedDestination(verdict.reason);
    return { host };
  };

  // Tunnels are detached from the HTTP server's own bookkeeping, so track them to close them.
  const tunnels = new Set<Socket>();
  const track = (...sockets: Socket[]) => {
    for (const sock of sockets) {
      tunnels.add(sock);
      sock.once('close', () => tunnels.delete(sock));
    }
  };

  const refuse = (socket: Socket, status: string) => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };

  const server: Server = createServer((req, res) => {
    // Plain-HTTP forwarding (absolute-form request target).
    void (async () => {
      try {
        const url = new URL(req.url ?? '');
        if (url.protocol !== 'http:') throw new BlockedDestination('scheme is not allowed');
        const hostname = url.hostname.replace(/^\[|\]$/g, '');
        const target = await resolveTarget(guard, hostname, Number(url.port || 80), 'http');
        const headers = { ...req.headers };
        delete headers['proxy-authorization'];
        delete headers['proxy-connection'];
        const upstream = httpRequest(
          {
            host: target.host,
            family: target.family,
            port: Number(url.port || 80),
            method: req.method,
            path: `${url.pathname}${url.search}`,
            headers,
            timeout: DIAL_TIMEOUT_MS,
          },
          (up) => {
            res.writeHead(up.statusCode ?? 502, up.headers);
            up.pipe(res);
          },
        );
        upstream.on('error', () => res.headersSent || res.writeHead(502).end());
        req.pipe(upstream);
      } catch (e) {
        res.writeHead(e instanceof BlockedDestination ? 403 : 502, { Connection: 'close' });
        res.end();
      }
    })();
  });

  // CONNECT: https and every WebSocket (Chromium tunnels ws:// through an HTTP proxy too).
  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    client.on('error', () => client.destroy());
    void (async () => {
      try {
        const m = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(req.url ?? '');
        if (!m?.[1] || !m[2]) return refuse(client, '400 Bad Request');
        const host = m[1].replace(/^\[|\]$/g, '');
        const port = Number(m[2]);
        const target = await resolveTarget(guard, host, port, port === 80 ? 'http' : 'https');
        const upstream = connect({
          host: target.host,
          family: target.family,
          port,
          timeout: DIAL_TIMEOUT_MS,
        });
        track(client, upstream);
        upstream.once('connect', () => {
          upstream.setTimeout(0);
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length > 0) upstream.write(head);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.once('timeout', () => upstream.destroy());
        upstream.on('error', () => {
          if (client.writable && !client.destroyed) refuse(client, '502 Bad Gateway');
          client.destroy();
        });
        client.on('close', () => upstream.destroy());
      } catch (e) {
        refuse(client, e instanceof BlockedDestination ? '403 Forbidden' : '502 Bad Gateway');
      }
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        for (const sock of tunnels) sock.destroy();
        server.close(() => resolve());
      }),
  };
}
