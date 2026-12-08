import { createHash } from 'node:crypto';
import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { RenderJob } from '@repo/schema';
import { Effect } from 'effect';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createChromiumEngine } from './engines/chromium';
import { createGuard, type NetworkGuard } from './guard';

const chromePath = process.env.CHROME_PATH;

/** Traffic that bypasses Playwright's route(): the guard must see it through the egress proxy. */
describe.skipIf(!chromePath)('egress proxy (CHROME_PATH)', () => {
  const engine = createChromiumEngine({
    executablePath: chromePath as string,
    blocking: false,
  });
  let http: Server;
  let udp: UdpSocket;
  let httpPort = 0;
  let udpPort = 0;
  const seen = { upgrades: 0, requests: [] as string[], udp: 0 };

  beforeAll(async () => {
    http = createServer((req, res) => {
      seen.requests.push(req.url ?? '');
      res.end('ok');
    });
    http.on('upgrade', (req, socket) => {
      seen.upgrades++;
      const accept = createHash('sha1')
        .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      const msg = Buffer.from('INTERNAL-SECRET');
      socket.write(Buffer.concat([Buffer.from([0x81, msg.length]), msg]));
      socket.on('error', () => {});
    });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    httpPort = (http.address() as AddressInfo).port;
    udp = createSocket('udp4');
    udp.on('message', () => seen.udp++);
    await new Promise<void>((r) => udp.bind(0, '127.0.0.1', r));
    udpPort = udp.address().port;
    await engine.start();
  }, 30_000);

  afterAll(async () => {
    http?.closeAllConnections();
    http?.close();
    udp?.close();
    await engine.stop();
  });

  beforeEach(() => {
    seen.upgrades = 0;
    seen.requests = [];
    seen.udp = 0;
  });

  const markup = (extra = '') => {
    const origin = `127.0.0.1:${httpPort}`;
    return `<body style="margin:0;background:#c00"><script>
      const ok = () => { document.body.style.background = '#00a000'; };
      new WebSocket('ws://${origin}/ws').onmessage = ok;
      const w = new Worker(URL.createObjectURL(new Blob([
        "const s = new WebSocket('ws://${origin}/ws-worker'); s.onmessage = () => postMessage(1)"])));
      w.onmessage = ok;
      ${extra}
    </script>
    <link rel="prefetch" href="http://${origin}/prefetch">
    <link rel="preconnect" href="http://${origin}">
    <script>
      try { const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udpPort}' }] });
        pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o)); } catch {}
    </script></body>`;
  };

  const render = async (guard: NetworkGuard) => {
    const out = await Effect.runPromise(
      engine.render(
        RenderJob.parse({
          job_id: 'j',
          user_id: 'u',
          cache_key: 'k',
          object_key: 'renders/u/k.png',
          options: { html: markup(), viewport_width: 200, viewport_height: 200, delay: 2 },
          ttl_seconds: 60,
          deadline: new Date(Date.now() + 25_000).toISOString(),
        }),
        guard,
      ),
    );
    const png = PNG.sync.read(out.bytes);
    return [png.data[0] ?? 0, png.data[1] ?? 0, png.data[2] ?? 0];
  };

  it('control: with an allowing guard the WebSocket reaches the fixture through the proxy', async () => {
    const rgb = await render({ check: async () => ({ ok: true }) });
    expect(seen.upgrades).toBeGreaterThanOrEqual(1);
    expect(rgb[1]).toBeGreaterThan(120); // the page turned green: it read the WebSocket message
  }, 40_000);

  it('blocks WebSockets (page and Worker), prefetch, preconnect and WebRTC to loopback', async () => {
    const rgb = await render(createGuard());
    expect(seen.upgrades).toBe(0);
    expect(seen.requests).toEqual([]);
    expect(seen.udp).toBe(0);
    expect(rgb[0]).toBeGreaterThan(150); // still the red page: no secret was read back
  }, 40_000);

  it('refuses a name that resolves to loopback at connect time (DNS rebinding)', async () => {
    const guard = createGuard(async () => ['127.0.0.1']);
    await render(guard);
    expect(seen.upgrades).toBe(0);
  }, 40_000);
});
