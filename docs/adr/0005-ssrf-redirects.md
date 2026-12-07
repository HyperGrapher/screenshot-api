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
3. The main document is aborted at an allowed redirect; `gotoFollowingRedirects` navigates to the
   checked target so the document URL stays correct. More than 10 hops is `navigation_failed`.

`testdata/ssrf-cases.json` holds the shared URL/DNS cases (58 today). Browser tests cover
redirect-to-private, multi-hop chains, subresource chains and the hop cap.

## Consequences

- Every response body passes through Node (buffered). Acceptable for screenshots; revisit if large
  downloads matter.
- Ghostery's own route is still registered (cosmetic filtering needs `enableBlockingInPage`) but is
  never reached because the guard route does not fall back for http(s).
- Still open: IP pinning. The guard resolves a name and Chromium/Playwright resolve it again, so a
  rebinding answer between the two lookups is a residual TOCTOU. Mitigated today by blocking when
  any answer is private. A real fix needs a resolver-controlled transport.
