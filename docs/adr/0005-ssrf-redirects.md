# 0005: SSRF guard owns redirects

Status: accepted (Phase 3)

## Context

The guard ran in a Playwright `route('**/*')` handler that ended in `route.fallback()`/`continue()`.
Testing against a fixture showed that Chromium follows redirects inside its network stack and
Playwright does not route the hops. A public URL answering `302 → http://169.254.169.254/` was never
checked. Fulfilling a 3xx response ourselves does not help: the browser follows it without routing
it again, so only the first hop would be guarded.

## Decision

The guard route owns every http(s) request:

1. Guard the URL, then apply the Ghostery verdict (`blocker.match`, same logic as its own handler).
2. Fetch with `route.fetch({ maxRedirects: 0 })`, check each `Location` with the guard, and loop up to
   10 hops. Subresources and sub-frames get the final response via `route.fulfill`.
3. (Superseded by the egress proxy, ADR 0008, for traffic that bypasses `route()`.) The main document is aborted at an allowed redirect; `gotoFollowingRedirects` navigates to the
   checked target so the document URL stays correct. More than 10 hops is `navigation_failed`.

`testdata/ssrf-cases.json` holds the shared URL/DNS cases (58 today). Browser tests cover
redirect-to-private, multi-hop chains, subresource chains and the hop cap.

## Consequences

- Every response body passes through Node (buffered). Acceptable for screenshots; revisit if large
  downloads matter.
- Ghostery's own route is still registered (cosmetic filtering needs `enableBlockingInPage`) but is
  never reached because the guard route does not fall back for http(s).
- IP pinning: see below.

## Update: IP pinning (done)

The residual TOCTOU (the guard resolves a name, the connection resolves it again) is closed:

- The guard route no longer uses Playwright's `route.fetch`. It uses an undici client
  (`apps/worker/src/pinned-fetch.ts`) whose socket `lookup` calls `guard.resolvePinned(host)` at
  connect time. That resolves, refuses if ANY answer is internal (`BlockedDestination`) and hands
  back only vetted addresses, so the connection goes to an address that was checked. TLS and the
  `Host` header still use the hostname. `check(url)` stays as the early, readable verdict.
- The route re-creates what the browser would have sent: its headers, the context's cookies, the
  `headers` and `user_agent` options. `Set-Cookie` (several) and the decoded body go back through
  `route.fulfill`; `content-encoding`/`content-length` are dropped because the body is decoded.
- A connect-time refusal is reported as `blocked_destination`, same as a failed check.
- IP literals skip the lookup but cannot rebind, and `check` has already vetted them (and each
  redirect `Location`).
- Tests: a rebinding resolver (public for the check, loopback for the connection) must fail with
  `blocked_destination` without a request ever reaching the fixture; fetcher tests prove the
  connection uses the guard's address, not the system's.

Residual (closed by ADR 0008): WebSockets, prefetch and WebRTC are not routed by Playwright's
`route`. They now go through the egress proxy described there.
