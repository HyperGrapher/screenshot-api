# 0008: Guarded egress proxy for traffic that bypasses `route()`

Status: accepted. Closes the residual in ADR 0005.

## Context

Playwright's `route()` only sees requests that pass through the DevTools Fetch domain. WebSocket
handshakes (including those from dedicated Workers), `<link rel=prefetch>` and WebRTC (STUN/ICE
over UDP) leave Chromium's network stack without it. A page could therefore open
`ws://127.0.0.1:<port>` and read the reply into the screenshot, or probe internal hosts.

## Decision

- Each render context is created with `proxy: { server: http://127.0.0.1:<port> }`, a small proxy
  in the worker process (`src/egress-proxy.ts`) started per job and closed with the context.
  It handles `CONNECT host:port` (https and every WebSocket) and absolute-form HTTP requests.
- The proxy dials only through `guard.resolvePinned(host)`, the same connect-time lookup the
  fetcher uses (ADR 0005), so a rebinding name cannot reach an internal address. Chromium does no
  DNS lookup of its own for proxied requests. Refusals are `403`.
- Playwright adds the proxy to the browser with Chromium's implicit loopback bypass removed, so
  `127.0.0.1` goes through the proxy too (the tests prove it).
- Chrome flags: `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`,
  `--webrtc-ip-handling-policy=disable_non_proxied_udp`, `--disable-features=NetworkPrediction`,
  `--dns-prefetch-disable`.
- Identity is the per-job port, not proxy credentials: Chromium does not answer proxy
  authentication for CONNECT tunnels reliably (tried; the retry carried no credentials). The proxy
  can only reach what the guard allows, so another local process using the port gains nothing.
- The route-based guard stays: it owns main-document redirects and returns `blocked_destination`.

## Tests

`src/egress.test.ts`: a loopback HTTP + WebSocket + UDP fixture. With an allowing guard the page
reads the WebSocket message (control, proves traffic uses the proxy); with the real guard the
fixture sees no upgrade, no request and no UDP packet, for a page WebSocket, a Worker WebSocket,
prefetch, preconnect and WebRTC, and for a rebinding resolver. Removing the proxy makes these fail.

## Not covered

Defence in depth would still be to run Chromium as a non-root user and drop its egress to private
ranges at the host firewall (WRK-004, infra).
