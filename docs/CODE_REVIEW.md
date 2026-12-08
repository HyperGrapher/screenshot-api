# Code review

Date: 2026-12-08. Commit reviewed: `fdebff8` (branch `claude/laughing-thompson-n117ee`).
Scope: the whole repository (Go API, worker, web dashboard, shared packages, Node/Python/MCP clients, infra, CI, docs).
This session changed no source, test, config or dependency file. The only writes were this report, a pointer in
`docs/HANDOFF.md`, and migrations applied to the **local** Postgres so the DB-backed tests could run.

How to use this report: every task below is self-contained. Pick a batch from section 5, take its tasks in order,
and make one commit per task. Each task names the files, the failure, the fix, the test to add and the command that
proves it. "Confirmed" means reproduced (a temporary test or script, since deleted) or provable from the code path;
"Suspected" says what would settle it.

## 1. Summary

The codebase is in good shape for a portfolio demo. The architecture is clear. The core contracts are tested across
languages: the URL signing vectors pass in Go, Node and Python, the SSRF corpus drives the worker guard, and the generated
JSON Schema and sqlc output are in sync with their sources. Cross-account isolation holds everywhere it was checked: every
tRPC procedure filters by the session user, and `/v1/jobs/{id}` returns `job_not_found` across accounts. Concurrency slots,
browser contexts and CDP sessions are released on every path that was tried.

The serious problems sit at two edges:

- **The worker's handling of hostile pages.** One `window.open` kills the worker process. WebSockets bypass the SSRF
  guard and can read back from internal services. One large subresource can take the worker's memory to gigabytes.
- **What signed URLs actually protect.** The access key inside every signed URL authenticates on its own.

The rest is mostly lifecycle and time-dependent behaviour: shutdown ordering, subscription periods that never roll
over, in-memory quota that outlives the nightly reset. There is also a cluster of CI blind spots that let contract
drift through.

| Severity | Count |
| --- | --- |
| Critical | 1 |
| High | 3 |
| Medium | 35 |
| Low | 35 |

Every Critical and High finding was re-checked by an independent reviewer who tried to disprove it. That pass
lowered five items from High to Medium (WRK-004, API-002, PKG-002, WEB-001, and API-001's first rating of Critical
became High). Its notes are folded into the tasks.

**The five most important items**

1. **WRK-001 (Critical):** any popup (`window.open`, or `click_selector` on a `target=_blank` link) crashes the worker
   process. The API then resends the job to the restarted worker every 500 ms until the deadline.
2. **WRK-002 (High):** WebSockets, including those opened from a dedicated Worker, plus `<link rel=prefetch>` and WebRTC
   bypass the SSRF guard. WebSocket responses from internal services end up in the screenshot.
3. **API-001 (High):** a signed URL is a bearer credential. Strip the signature and the access key alone renders
   anything. A POST with a signed query takes any body. The docs page promises the opposite.
4. **WRK-003 (High):** subresources are buffered whole in Node with no cap. A 300 MB image took the worker to 2 GB RSS,
   and 800 MB crashed it.
5. **API-006 + API-007 (Medium, but they will bite the live demo):** subscription periods never roll over, and the
   API's in-memory quota survives the nightly reset. One month after seeding, quota stops resetting, and a demo
   account that hit its quota stays blocked after the reset.

## 2. Baseline results

Run on the reviewed commit in this cloud container with `CHROME_PATH=/usr/bin/google-chrome` (Playwright's Chromium) and
a local Postgres. The shell had real R2 credentials in its environment; every test run unset `R2_*` first, and nothing
touched Neon or R2.

| Check | Command | Result |
| --- | --- | --- |
| Biome lint | `pnpm lint` | Pass |
| Typecheck | `pnpm typecheck` | Pass |
| JS tests | `pnpm test` | **First run failed.** `@repo/db` `reset.test.ts` "database" errored with `relation "user" does not exist` because the local DB had no migrations, and turbo then stopped the remaining packages. After `pnpm --filter @repo/db migrate` against the local DB, `pnpm test --continue` passed: schema 29, db 6, web 11, sdk-node 16, mcp 6, worker 176 (10 files). No test was skipped: golden and browser tests ran because `CHROME_PATH` was set, and the reset DB test ran against the local DB. |
| gofmt | `cd apps/api && gofmt -l .` | Pass (no output) |
| go vet | `go vet ./...` | Pass |
| Go tests with race detector | `go test -race -count=1 ./...` | Pass, 14 packages, no skips here (node/tsx available, so `TestDecryptMatchesTypeScript` ran). **No Go test touches Postgres.** |
| Ruff | `uv run ruff check . && uv run ruff format --check .` | Pass |
| Pytest | `uv run pytest` | 25 passed |
| Next build | `pnpm --filter @repo/web build` | Pass (`/` and `/docs` static, `/app/*` dynamic) |
| Generated artifacts | schema `generate.ts`, `go tool sqlc diff`, `drizzle-kit generate` (in a throwaway worktree) | No drift |

Not run: `docker build` for either Dockerfile (no Docker daemon), the GitHub workflows themselves, anything against
Neon, R2 or Vercel, and Playwright e2e (none exist).

What differs in CI: the Go job has no `node_modules`, so `TestDecryptMatchesTypeScript` **skips**. CI has no Postgres,
so the reset "database" tests **skip**. CI runs `go test` without `-race`. See INF-004.

## 3. Task index

Status = how the finding was established (all tasks are open). Effort: S < half a day, M ≈ 1–2 days, L > 2 days.

| ID | Title | Severity | Area | Effort | Depends on | Status |
| --- | --- | --- | --- | --- | --- | --- |
| WRK-001 | Popups crash the worker process | Critical | worker | S | – | Confirmed |
| API-001 | A signed URL is a bearer credential; POST bodies are unsigned | High | api, web docs | M | – | Confirmed |
| WRK-002 | WebSocket / prefetch / WebRTC bypass the SSRF guard | High | worker | M | WRK-001, WRK-003 | Confirmed |
| WRK-003 | Unbounded subresource buffering in the guard route | High | worker | S | – | Confirmed |
| API-002 | Webhook retry backoff blocks shutdown for hours | Medium | api | S | – | Confirmed |
| API-003 | Usage and request-log rows recorded during shutdown are lost | Medium | api | S | API-002 | Confirmed |
| API-004 | Singleflight followers inherit the leader's timeout | Medium | api | M | API-001 | Confirmed |
| API-005 | `timeout` excluded from the cache key although it changes the image | Medium | api, worker | S | PKG-001 | Confirmed |
| API-006 | Subscription periods never roll over | Medium | api, web, db | M | – | Confirmed |
| API-007 | In-memory usage is never reloaded (nightly reset has no effect on quota) | Medium | api | S | API-006 | Confirmed |
| API-008 | Async jobs bypass the quota | Medium | api | S | API-007 | Confirmed |
| API-009 | Unknown access keys: one DB query each, unbounded cache | Medium | api | S | API-001 | Confirmed |
| API-010 | Usage double-counted after a failed first load | Medium | api | S | API-007 | Confirmed |
| API-011 | Webhook retries carry an expired presigned URL | Medium | api | S | API-002 | Confirmed |
| API-012 | `jobs.options` keeps secrets forever; stale jobs never resolve | Medium | api | S | – | Confirmed |
| PKG-001 | Generated JSON Schema is looser than Zod (URL shape, header count, URL length) | Medium | schema, api | S | – | Confirmed |
| PKG-002 | Nightly reset keeps a revoked demo key and deletes the rest | Medium | db, web | S | – | Confirmed |
| PKG-003 | Python SDK: unencoded job id, `None` signed as "None", AttributeError on odd error bodies | Medium | python | S | – | Confirmed |
| PKG-004 | Go `netguard` does not run `testdata/ssrf-cases.json` | Medium | api | M | – | Confirmed |
| PKG-005 | Missing indexes (`webhook_deliveries`, FK columns) | Medium | db | S | – | Confirmed |
| PKG-006 | MCP returns unbounded full-page images inline | Medium | mcp | S | – | Confirmed (client failure Suspected) |
| CTR-001 | No golden test pins the Go↔worker job wire format | Medium | api, worker | S | – | Confirmed |
| WRK-004 | Chromium runs as root with `--no-sandbox`; Chrome version unpinned | Medium | worker, infra | M | – | Confirmed |
| WRK-005 | WebP full page fails at the 16,384 px cap; high-DSF captures fail | Medium | worker | S | – | Confirmed |
| WRK-006 | SIGTERM kills in-flight renders (no drain) | Medium | worker | S | – | Confirmed |
| WRK-007 | Upload has no timeout and holds a capacity slot | Medium | worker | S | – | Confirmed |
| WRK-008 | Custom headers and SameSite cookies sent to every third-party origin | Medium | worker | S | WRK-002 | Confirmed |
| WEB-001 | Playground returns renders base64 in tRPC JSON (breaks over 4.5 MB on Vercel) | Medium | web | M | – | Confirmed (Vercel failure Suspected) |
| WEB-002 | Requests log pagination loses rows | Medium | web | S | – | Confirmed |
| WEB-003 | Shared demo login can be locked through better-auth account endpoints | Medium | web, db | S | PKG-002 | Suspected (depends on demo-login decision) |
| WEB-004 | Playground "Cache result" switch does nothing | Medium | web | S | – | Confirmed |
| WEB-005 | No loading/error/empty states; silent mutation failures | Medium | web | M | – | Confirmed |
| WEB-006 | No authorization tests on tRPC routers | Medium | web | M | INF-004 | Confirmed |
| INF-001 | Turbo strict env mode strips build/test env; `/docs` ships localhost | Medium | infra | S | – | Confirmed |
| INF-002 | Turbo test cache ignores `testdata/` | Medium | infra | S | – | Confirmed |
| INF-003 | CI does not check generated artifacts against sources | Medium | infra | S | – | Confirmed |
| INF-004 | Cross-language and Postgres tests skip in CI; no `-race` | Medium | infra | S | – | Confirmed |
| INF-005 | Worker image: no init, poor layer caching, bloated context, no healthcheck | Medium | infra | M | WRK-004 | Confirmed |
| INF-006 | Workflows pin third-party actions by tag next to production secrets | Medium | infra | S | – | Confirmed |
| API-013 | HTML escaping can push a valid job past the 8 MiB NATS limit (500) | Low | api | S | – | Confirmed |
| API-014 | HTTP server lacks read/idle timeouts; slow drain exits 1 | Low | api | S | API-003 | Confirmed |
| API-015 | Quota exhaustion also refuses cache hits | Low | api | S | API-008 | Confirmed |
| API-016 | Metric route names unbounded; cache metric disagrees with `X-Cache` | Low | api | S | – | Confirmed |
| API-017 | Resume runs jobs of revoked keys; a transient DB error fails all resumed jobs | Low | api | S | API-012 | Confirmed |
| API-018 | JetStream redelivers jobs nobody waits for after a restart | Low | api | M | – | Suspected |
| API-019 | `delay=NaN` returns 500 instead of 400 | Low | api | S | – | Confirmed |
| PKG-007 | TS `coerceQuery` is dead and disagrees with Go | Low | schema | S | PKG-001 | Confirmed |
| PKG-008 | Node `decrypt` accepts truncated GCM tags and base64url keys | Low | db | S | – | Confirmed |
| PKG-009 | Webhook signature format has no shared vectors | Low | testdata, sdks, api | S | – | Confirmed |
| PKG-010 | SDK `take`/`takeJson` accept `async: true` and mis-type the 202 | Low | sdk-node, python | S | PKG-003 | Confirmed |
| PKG-011 | MCP: two API calls per tool call; HTTP mode binds all interfaces | Low | mcp | S | PKG-006 | Confirmed |
| PKG-012 | Limits duplicated in MCP; missing bound tests; "bytes" limits are characters | Low | schema, mcp | S | PKG-001 | Confirmed |
| CTR-002 | Webhook failure payload lacks a message; payload undocumented | Low | api, web docs | S | API-011 | Confirmed |
| CTR-003 | Dashboard error/latency numbers mean something different from the API's | Low | web | S | – | Confirmed |
| WRK-009 | Browser lifecycle: no eager relaunch, `stop()` races `launch()` | Low | worker | S | – | Confirmed |
| WRK-010 | `settle`: font wait ignores budget; spins on a closed page | Low | worker | S | – | Confirmed |
| WRK-011 | Redundant popup route and duplicate header injection | Low | worker | S | WRK-001 | Confirmed |
| WEB-007 | Session DB lookup per tRPC call; sequential overview queries; polling | Low | web | S | – | Confirmed |
| WEB-008 | Playground error leaks the internal API URL; unvetted params passed through | Low | web | S | WEB-001 | Confirmed |
| WEB-009 | Overview chart drops empty days | Low | web | S | – | Confirmed |
| WEB-010 | Host filter: LIKE wildcards unescaped; query per keystroke | Low | web | S | WEB-002 | Confirmed |
| WEB-011 | No per-user limit on API keys and storage targets | Low | web | S | – | Confirmed |
| WEB-012 | better-auth: `BETTER_AUTH_URL` ignored; preview origins; per-instance rate limit | Low | web | S | – | Suspected |
| INF-007 | `pnpm local` leaves the Go API running after another child exits | Low | infra | S | – | Confirmed |
| INF-008 | CI golden tests use the runner's Chrome, not the fixture build | Low | infra | S | WRK-004 | Suspected |
| INF-009 | Unused root runtime deps `@neon/config`, `@neon/env` and `neon.ts` | Low | infra | S | – | Confirmed |
| INF-010 | `.env.example` incomplete; `R2_USE_SSL` dead | Low | infra | S | – | Confirmed |
| INF-011 | API Dockerfile drift (missing docs, toolchain download, ephemeral NATS dir) | Low | infra | S | – | Confirmed |
| INF-012 | docker-compose binds Postgres/MinIO on all interfaces with default creds | Low | infra | S | – | Confirmed |
| INF-013 | `session-start.sh` aborts installs if Postgres fails | Low | infra | S | – | Confirmed |
| DOC-001 | Stale docs (Fly, OpenAPI, Obscura, CommonJS, PRD claims) | Low | docs | S | all others | Confirmed |
| STR-001 | Split `take.go`, `server/async.go`, `cmd/api/main.go` by responsibility | Low | api | M | Batch 3 API tasks | – |
| STR-002 | Split worker `capture/index.ts`, `chromium.ts`, `server.ts` | Low | worker | M | Batch 3 worker tasks | – |
| STR-003 | Split playground view/router and overview page; dedupe web UI bits | Low | web | M | Batch 2 web tasks | – |

## 4. Tasks

Conventions for every task:
- Run commands that start the API, the worker or tests with the R2 variables unset if your shell has real ones:
  `env -u R2_ENDPOINT -u R2_ACCESS_KEY_ID -u R2_SECRET_ACCESS_KEY -u R2_BUCKET -u R2_ACCOUNT_ID <command>`.
- Browser tests need `CHROME_PATH`. DB-backed tests need a **local** `DATABASE_URL` with migrations applied
  (`pnpm --filter @repo/db migrate`, local only).
- Standing constraints: `testdata/signing-vectors.json` must pass in Go, Node and Python. `testdata/ssrf-cases.json` must
  pass. Render options change only in `packages/schema`, followed by `pnpm --filter @repo/schema build` and
  `cd apps/api && go generate ./internal/options ./internal/apierr`. Schema changes are made only through Drizzle
  (`pnpm --filter @repo/db generate`), followed by `go tool sqlc generate`.

### Critical

#### WRK-001: Popups crash the worker process
- Severity: Critical. Status: Confirmed. Ran against the real worker (`tsx src/main.ts` with a fake S3): one
  `POST /render` with `html=<script>window.open('https://example.com/')</script>` returned an empty reply, and the
  process exited with code 1, stack at `enforce (capture/index.ts:181)`. `click_selector` on an
  `<a target=_blank>` behaved the same in a separate repro.
- Effort: S
- Files: `apps/worker/src/capture/index.ts:161` (`abortRoute`, calls `request.frame()`), `:181` (`enforce`, main-document check), `:247-250` (context route plus `context.on('page')`); `apps/worker/src/main.ts` (only SIGTERM/SIGINT handlers); `apps/api/internal/jobs/queue.go` (`dispatch` retries "unreachable" every 500 ms).
- Problem: for a popup's first navigation request, Playwright's `request.frame()` throws "Frame for this navigation
  request is not available". `enforce` calls it on every navigation request. The throw happens inside Playwright's route
  dispatcher, outside the `.catch` in `server.ts:170`, so Node crashes and every in-flight job on the worker dies with
  it. Playwright launches Chromium with popup blocking off, so any page or ad script that calls `window.open` on load
  triggers it. The Go dispatcher reads the reset connection as "worker unreachable" and resends the same job every
  500 ms until the deadline, so the restarted worker crashes again, for up to 60 s per request.
- Fix:
  1. Add `safeFrame(request)` (`try { return request.frame() } catch { return undefined }`) and
     `isMainDocument(request, page) = request.isNavigationRequest() && safeFrame(request) === page.mainFrame()`.
     Use them at both call sites.
  2. Wrap the whole `enforce` body in `try { … } catch (e) { deps.log('guard route failed', { err: String(e) }); await route.abort('failed').catch(() => {}); }`
     so no handler error can escape.
  3. Popups are never captured, so close them: `context.on('page', (p) => { if (p !== page) void p.close().catch(() => {}); })`.
     Their requests still pass through the context-level route until they close.
  4. Wrap the Ghostery match call in the same route in try/catch and fail open, because it may read the frame too.
  5. In `main.ts`, log `unhandledRejection` instead of crashing. Keep `uncaughtException` fatal, but log it first.
  6. In the Go dispatcher, cap re-dispatches of the *same* job after a connection reset, e.g. 3 attempts. The final
     error is `internal_error` "worker crashed". A poison job then can't crash-loop the worker for the full deadline.
- Acceptance: in `apps/worker/src/capture/features.test.ts`, add a `describe('popups')` with:
  - `window.open to a public URL does not crash the worker`
  - `window.open to 127.0.0.1 is blocked and the page still renders`
  - `click_selector on a target=_blank link renders the original page`

  Each test asserts that a PNG comes back and that a second render on the same engine succeeds. Add a Go test in
  `internal/jobs/queue_test.go`, `TestResetConnectionRetriesAreCapped`. Commands:
  `CHROME_PATH=/usr/bin/google-chrome pnpm --filter @repo/worker exec vitest run src/capture/features.test.ts -t popups`, `cd apps/api && go test -race ./internal/jobs`.
- Risks: `ssrf-cases.json` must keep passing. Popup requests must still go through the guard, which the context route
  already does. Do this before WRK-002 and WRK-003; all three touch `capture/index.ts`.

### High

#### API-001: A signed URL is a bearer credential; POST bodies are not covered by the signature
- Severity: High. The verifier rated it High rather than Critical: key-only auth is written into the PRD, and the damage
  is limited to the owner's own account. Status: Confirmed with a temporary Go test using the existing `setup` and
  `signedPath` helpers:
  - An *expired* signed URL with `signature` and `expires` removed and a new `url` returns 200 and renders.
  - `POST /v1/take?<valid signed query>` with body `{"html":"<h1>other</h1>","format":"pdf"}` returns 200 and renders
    the attacker's body.
- Effort: M
- Files:
  - `apps/api/internal/server/take.go:37-77` (`authenticate`; checks a signature only `if signed`), `:86-101` (`takePOST`: options come from the body, the signature from the query)
  - `apps/api/internal/server/async.go:144` (`getJob`) and `:235` (`getUsage`): same `authenticate`
  - `apps/web/src/app/docs/page.tsx:67-72` ("To share a link without sharing the key, sign it")
  - `docs/PRD.md:103,113-115`
- Problem: every signed URL must contain `access_key`, and `authenticate` accepts the access key alone, from the
  `access_key` query param or the `X-Access-Key` header. So anyone who receives a shared signed link (its whole purpose
  is to be embedded publicly in `<img>` tags) can:
  - (a) drop `signature` and `expires` and render any URL, html or scripts, or use storage copies and webhooks, on the
    owner's quota, with no expiry;
  - (b) POST the signed query with any JSON body;
  - (c) read `/v1/usage` and `/v1/jobs/{id}`.

  `expires` protects nothing. The PRD calls `access_key` "public" but also accepts it as sufficient authentication. The
  two statements contradict each other, and the docs page promises the safe reading.
- Fix (the owner must choose; record the choice in a new ADR `docs/adr/0008-request-authentication.md`):
  - Recommended minimum, no schema change:
    1. An `access_key` in the **query string** authenticates only when the request carries a valid `signature`, and
       only on `GET /v1/take`.
    2. `POST /v1/take`, `GET /v1/jobs/{id}` and `GET /v1/usage` accept only the `X-Access-Key` header, and reject a
       `signature` query param with 400 `invalid_options`.
    3. Header auth with the access key alone stays as it is: server-side callers keep their key private.
  - If unsigned query auth must keep working (ScreenshotOne compatibility), add an `api_keys.signed_only boolean not null default true` column
    through Drizzle (migration plus `go tool sqlc generate`), carry it on `auth.Key`, enforce rule 1 only for
    `signed_only` keys, and add a toggle on the keys page.
  - Update the README and `docs/HANDOFF.md` curl examples, which use an unsigned `access_key=`, plus the docs page and
    the PRD "Authentication" section. Check the playground, the SDKs and MCP: they use the header or sign today. Keep
    it that way.
- Acceptance, in `apps/api/internal/server/server_test.go`:
  - `TestStrippedSignatureIsRejected`: build a signed URL, drop `signature`, change `url`, expect 403 `invalid_signature`.
  - `TestSignedQueryCannotAuthorizePOST`
  - `TestQueryKeyCannotReadUsageOrJobs`
  - `TestHeaderAuthStillWorks`

  Command: `cd apps/api && go test -race ./internal/server -run 'Signed|QueryKey|HeaderAuth'`.
- Risks: canonicalisation does not change, so the signing vectors stay valid. This breaks unsigned query-string
  clients, which today means only the docs examples. Do it before API-004 and API-009, which touch `take.go` and
  `auth`.

#### WRK-002: WebSockets, `<link rel=prefetch>` and WebRTC bypass the SSRF guard, with read-back
- Severity: High. Status: Confirmed against real Chrome with the real `createGuard()`:
  - Page JS ran `new WebSocket('ws://127.0.0.1:<port>/ws')`, and a dedicated `Worker` made from a blob URL did the
    same. Both completed the upgrade. The internal server's message `INTERNAL-SECRET` was written into the DOM and
    appeared in the returned PNG.
  - `<link rel=prefetch href=http://127.0.0.1:<port>/…>` sent a GET to loopback.
  - `RTCPeerConnection` with `stun:127.0.0.1:<port>` sent 4 UDP packets to loopback.
  - Still blocked: fetch (page and worker), img, iframe, beacon, ping, EventSource, forms, `file:`, `chrome:`,
    `view-source:`, preconnect. Service workers are blocked by `serviceWorkers: 'block'`.
- Effort: M
- Files: `apps/worker/src/browser.ts:14-21` (`launchBrowser` has no args), `apps/worker/src/capture/index.ts:247-250` (guard is route-only), `docs/PRD.md:202` ("WebSockets and service workers disabled"), `docs/adr/0005-ssrf-redirects.md:53-54` (the WS gap is a known residual), `docs/HANDOFF.md:239`.
- Problem: Playwright's `route()` only sees requests that go through the Fetch domain. WebSocket handshakes, prefetches
  and WebRTC traffic leave Chrome's network stack with no guard and no IP pinning.
  - Read-back: any internal service that speaks WebSocket (dev servers, debug consoles, internal apps on the host or
    the private network) can be read into the screenshot.
  - Against plain HTTP services: blind GETs (WS upgrade, prefetch), port and host scanning by timing, and UDP probes.
  - The PRD says WebSockets are disabled. They are not, and the prefetch and WebRTC gaps are not recorded anywhere.
- Fix (recommended):
  1. **Guarding egress proxy.** Add `apps/worker/src/egress-proxy.ts`: an in-process HTTP proxy on `127.0.0.1:0` that
     handles `CONNECT host:port` (https/wss) and absolute-URI requests (http/ws). It dials upstream only through
     `guard.resolvePinned(host)`, with the same connect-time `lookup` as `pinned-fetch.ts`, and refuses blocked
     destinations with 403.
  2. Start the proxy once per engine and launch Chrome with these args:
     - `--proxy-server=http://127.0.0.1:<port>`
     - `--proxy-bypass-list=<-loopback>` (removes Chrome's implicit loopback bypass)
     - `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`
     - `--webrtc-ip-handling-policy=disable_non_proxied_udp`
     - `--disable-features=NetworkPrediction`
     - `--dns-prefetch-disable`
  3. Keep the route-based guard for top-level `blocked_destination` verdicts and redirect handling. Once the proxy is
     in, subresources can use `route.continue()` instead of buffering through undici, which also removes the WRK-003
     memory problem at the root.
  4. Defence in depth, documented in the new ADR: run Chrome as a non-root user (WRK-004) and drop that uid's egress
     to private ranges with nftables, or the host's equivalent.
  5. Stopgap only if step 1 slips: `context.routeWebSocket(/.*/, …)` that checks `guard.check(ws.url())`. It does
     **not** cover dedicated Workers and is not IP-pinned, so say so if you use it.
  6. Update PRD:202, ADR 0005 "Residual" and HANDOFF:239.
- Acceptance: add `apps/worker/src/egress.test.ts`, CHROME_PATH-gated. Start a local HTTP+WS+UDP fixture on 127.0.0.1
  and render html that opens:
  - a WebSocket from the page;
  - a WebSocket from a dedicated Worker;
  - `link rel=prefetch` and `rel=preconnect`;
  - `RTCPeerConnection` to `stun:127.0.0.1`.

  Assert that the fixture saw zero upgrades, zero requests and zero UDP packets, and that a PNG still renders. Add
  `public page still loads through the proxy`, using a guard double that allows the fixture origin. Command:
  `CHROME_PATH=/usr/bin/google-chrome pnpm --filter @repo/worker exec vitest run src/egress.test.ts src/guard.test.ts`.
- Risks: `ssrf-cases.json` must keep passing. Tests that use an "open" guard double for 127.0.0.1 fixtures need the
  proxy to use the same guard. Do this after WRK-001 and WRK-003.

#### WRK-003: Unbounded response buffering in the guard route
- Severity: High. Status: Confirmed. A page with `<img src=/big>` (300 MB) took Node RSS from about 210 MB to
  1,983 MB, and the render failed anyway with `navigation_failed`. An 800 MB body crashed the process with
  `ERR_STRING_TOO_LONG` in `route.fulfill`.
- Effort: S
- Files: `apps/worker/src/pinned-fetch.ts:74` (`Buffer.from(await res.arrayBuffer())`), `:225-230`; `apps/worker/src/capture/index.ts:197-209` (`route.fulfill({ body })`).
- Problem: every subresource is fully decoded into a Buffer, gzip and brotli included, then base64-encoded over the
  Playwright protocol. The only bound is the job deadline. Any large video or asset, or a hostile page or compression
  bomb, can run the worker out of memory and kill every in-flight job. The resulting connection reset gets the same
  API retry loop as WRK-001.
- Fix:
  - In the fetcher, reject early when `content-length > maxResponseBytes`. Otherwise read `res.body` as a stream,
    count the decoded bytes, and abort the controller once the count passes the cap.
  - Throw a `ResponseTooLarge` error and map it to `route.abort('failed')` in `enforce`.
  - Add env `WORKER_MAX_RESPONSE_BYTES` (default 25 MiB) to `config.ts` and `.env.example`.
  - Add a per-job total budget, e.g. `WORKER_MAX_JOB_BYTES` (default 100 MiB), carried in `CaptureDeps`.
  - WRK-002's proxy makes buffering unnecessary for most subresources later.
- Acceptance:
  - In `apps/worker/src/pinned-fetch.test.ts`, add `refuses bodies over the cap` (the server streams cap+1 bytes) and
    `refuses a gzip bomb`.
  - In `features.test.ts`, add `a huge subresource does not take the worker down`: a 200 MB image, the page still
    renders, and RSS grows by less than 100 MB.
  - Command: `CHROME_PATH=/usr/bin/google-chrome pnpm --filter @repo/worker exec vitest run src/pinned-fetch.test.ts src/capture/features.test.ts`.
- Risks: range requests for media must still work. Do this after WRK-001, which touches the same file.

### Medium

#### API-002: Webhook retry backoff ignores shutdown, so `hooks.Drain()` blocks exit for up to about 2.6 h
- Severity: Medium (the verifier lowered it from High). Status: Confirmed. A temporary test used the real `Wait` and a
  receiver that answers 500. After `Notify`, `Drain()` was still blocked after 3 s; the worst case is 1+5+30+120 minutes.
- Effort: S
- Files: `apps/api/internal/webhook/webhook.go:102-108` (`Notify` uses `context.Background()`), `:82-88` (`Wait`), `:139-140` (`Drain`, whose comment says the sleeps end with ctx: false for `Notify`); `apps/api/cmd/api/main.go:208`.
- Problem: on SIGTERM, `main` waits for `Drain()`. Every delivery started by `Notify` sleeps through its backoff, so the
  process never exits by itself. Under an orchestrator, SIGKILL ends the wait and `Resume` re-sends the retry from the
  logged `next_attempt_at`, so no data is lost. Locally, a second Ctrl-C is ignored, and every deploy waits for the kill
  timeout.
- Fix: give `Sender` a lifecycle context, e.g. `New(…, ctx)` or `Start(ctx)`, and use it in `Notify` in place of
  `context.Background()`. Only the backoff `Wait` has to observe cancellation; an in-flight `post` keeps its own 15 s
  client timeout. In `main.go`, bound `Drain()` with the shutdown deadline. Fix the comment.
- Acceptance: in `apps/api/internal/webhook/webhook_test.go`, add `TestDrainReturnsWhenShutdownDuringBackoff`: real
  `Wait`, a receiver answering 500, cancel the context, then assert `Drain()` returns within 1 s and the attempt is
  logged with a non-zero `NextAt`. Command: `cd apps/api && go test -race ./internal/webhook`.
- Risks: keep at-least-once delivery. The attempt and its `next_attempt_at` must be written before the wait (they are
  today).

#### API-003: Usage counters and request-log rows recorded during shutdown are lost
- Severity: Medium. Status: Confirmed from code.
- Effort: S
- Files: `apps/api/cmd/api/main.go:120-126,197-211`; `apps/api/internal/limits/limits.go:234-247` (`Run`); `apps/api/internal/reqlog/reqlog.go:364-379` (`Run`).
- Problem: both batchers run on the signal context. They do their final flush the moment SIGTERM arrives, then return.
  Only after that does `main` call `srv.Shutdown` and wait for async jobs, and those can keep calling `Limits.Record`
  and `Requests.Add` for up to 15 s. Nothing flushes those records. Every restart under load under-counts quota and
  drops `requests` rows.
- Fix:
  1. Run both batchers on their own context:
     `bctx, stopBatchers := context.WithCancel(context.Background())`.
  2. Move the shutdown order into one place. The order is: `srv.Shutdown` → `api.Wait` → `hooks.Drain` (bounded) →
     `stopBatchers()` → `<-flushed; <-reqsDone` → close the queue → telemetry shutdown.
  3. Run the final flushes with `context.WithTimeout(context.Background(), 5*time.Second)` so a database that is down
     cannot hang the exit.
- Acceptance:
  - In `internal/limits/limits_test.go`, add `TestRunFlushesWhenItsOwnContextEnds`: records made after the signal
    context is cancelled, but before `stopBatchers`, are flushed.
  - Add the same test for `internal/reqlog`.
  - Command: `cd apps/api && go test -race ./internal/limits ./internal/reqlog`.
  - Manual check: SIGTERM during a slow render, then confirm `usage_counters` includes it.
- Risks: do this after API-002 (both edit `main.go`'s shutdown block). STR-001 later moves this sequence into
  `cmd/api/lifecycle.go`.

#### API-004: Singleflight followers inherit the leader's timeout and never stop at their own deadline
- Severity: Medium. Status: Confirmed. Repro: a leader with `timeout=5` and a follower with `timeout=60` for the same
  object, 50 ms apart. One job was submitted, and the follower got `503 render_timeout` from the leader's budget.
- Effort: M
- Files: `apps/api/internal/server/take.go:234-291` (`render`, `s.flight.Do(objectKey, …)`).
- Lead verdicts (asked in the brief):
  - The flight is keyed on the object key, so followers do inherit the leader's `timeout` and `cache_ttl`. Inheriting
    `cache_ttl` is harmless, since it only sets the object's `ttl` metadata. Inheriting `timeout` is a bug.
  - A `cache=false` request that joins an in-flight render gets freshly rendered bytes. That is acceptable.
  - Counting followers as cache hits is consistent with the PRD ("only one render is metered") and with `X-Cache: HIT`.
  - When the leader's client disconnects, followers are fine: the render runs under `context.WithoutCancel`.
- Problem:
  - A caller who asked for 60 s fails because an earlier caller asked for 5 s.
  - A follower that asked for 5 s can wait up to the leader's 60 s. It ignores its own `ctx` and holds a concurrency
    slot the whole time.
- Fix:
  1. Use `s.flight.DoChan` and `select` on the result or on the follower's own deadline (`ctx` plus its `timeout`).
     On the deadline, return `render_timeout`.
  2. If the shared result is `render_timeout` or `render_capacity_exceeded`, and this caller's budget is longer and
     still has time left, retry once as a new flight.
- Acceptance: in `apps/api/internal/server/server_test.go`, add `TestFollowerWithLongerTimeoutIsNotFailedByShortLeader`
  (the repro above; asserts 200) and `TestFollowerReturnsAtItsOwnDeadline`. Keep `TestSingleflightSharesOneRender`
  passing (20 identical requests → 1 render). Command: `cd apps/api && go test -race ./internal/server`.
- Risks: after API-001 (same file). Do not key the flight on `timeout`, or identical requests with different
  budgets stop sharing renders.

#### API-005: `timeout` is excluded from the cache key, but it changes the image when `wait_until_stable` is on
- Severity: Medium. Status: Confirmed from code. The worker gives settle
  `maxMs = min(SETTLE_MAX_MS, remaining − 5 s)`, and `settle.ts` returns `skipped` below 500 ms. `options.go` drops
  `timeout` from the key.
- Effort: S
- Files: `apps/api/internal/options/options.go:28-33` (`nonVisual`); `apps/worker/src/capture/index.ts:268-276`; `apps/worker/src/capture/settle.ts:104-112`; `docs/HANDOFF.md` Phase 1 ("a longer budget can't change the image").
- Problem: a `timeout=5` render skips or truncates the settle step and captures the preloader or the empty client
  shell. That image is stored under the same key that a later `timeout=60` request reads, for `CACHE_TTL_SECONDS`
  (one day by default). `loadLazyContent(…, remainingMs())` on full-page renders has the same issue.
- Fix (preferred): when settle or lazy-load was cut short by the budget, the worker uploads with metadata
  `ttl=0`. `storage.Info.Fresh` already treats `ttl=0` as stale, so verify that, and if not, make it so. The current
  caller still gets its image; nobody else is served it from cache. Add `settled: boolean` to `RenderResult` in
  `packages/schema/src/job.ts` and to the Go mirror, for traces.
  Simpler alternative: keep `timeout` in the key whenever `wait_until_stable` (default true) or `full_page` is set.
  Update the HANDOFF sentence.
- Acceptance: a worker test in `features.test.ts`, `truncated settle uploads with ttl=0` (fake store records the
  metadata). An options test, `TestTimeoutAffectsCacheKeyWhenSettling`, if you take the alternative. Commands:
  `CHROME_PATH=… pnpm --filter @repo/worker exec vitest run src/capture/features.test.ts -t settle`,
  `cd apps/api && go test ./internal/options`.
- Risks: a job-contract change, so do CTR-001 first or together. Changing the key invalidates existing cache entries,
  which is fine.

#### API-006: Subscription periods never roll over
- Severity: Medium. Status: Confirmed from code. `period_start` and `period_end` are written only by `seed.ts`
  (`onConflictDoNothing`). Nothing in Go, web or `reset.ts` advances them.
- Effort: M
- Files: `packages/db/src/seed.ts:54-67`; `apps/api/cmd/api/main.go:80-94` (`assemble`); `apps/api/internal/limits/limits.go:110-152` (counters keyed on `Plan.PeriodStart`); `apps/api/internal/server/take.go:115-130` (`quota_exceeded` `Retry-After = PeriodEnd − now`, which clamps to 1 s); `apps/api/internal/server/async.go:231-270` (`getUsage`); `apps/web/src/server/routers/overview.ts:8-31`; `apps/web/src/app/app/page.tsx:48`.
- Problem: one month after seeding, `now > period_end`. From then on:
  - every render counts into the old period row, so the monthly quota never resets;
  - `/v1/usage` reports a period that has ended;
  - `quota_exceeded` says "retry after 1 s" forever, which invites tight retry loops;
  - the dashboard says "resets <past date>".

  Today the nightly reset hides this only because it deletes `usage_counters`, and API-007 defeats that too.
- Fix: derive the current period instead of trusting the stored columns.
  - Go: `auth.CurrentPeriod(start, end, now) (time.Time, time.Time)` advances by whole calendar months (UTC) until
    `start <= now < end`. Call it in `assemble`, so the plan cached with the key carries the current period.
  - TS: an identical helper in `packages/db/src/period.ts`, used by `overview.ts`.
  - Both are tested against the same fixture, `testdata/period-cases.json` (stored start/end, now, expected
    start/end), covering month ends (Jan 31 → Feb 28/29) and year rollover.
  - Optionally have `reset.ts` write the rolled period back, so the stored row stays readable.
- Acceptance:
  - `apps/api/internal/auth/period_test.go` `TestCurrentPeriodMatchesSharedCases`
  - `packages/db/src/period.test.ts`
  - `limits_test.go` `TestNewPeriodStartsAtZero`
  - Commands: `cd apps/api && go test ./internal/auth ./internal/limits`, `pnpm --filter @repo/db test`.
- Risks: usage rows are keyed by `period_start`, so Go and TS must derive the identical start. The plan cached with a
  key refreshes after `KEY_CACHE_TTL_SECONDS`, which is acceptable at a period boundary.

#### API-007: In-memory usage is loaded once per period and never reloaded (the nightly reset doesn't reach a running API)
- Severity: Medium. Status: Confirmed from code.
- Effort: S
- Files: `apps/api/internal/limits/limits.go:114-138` (`counterFor` loads `base` once while `!loaded`), `:180-203`; `packages/db/src/reset.ts:36-41` (deletes `usage_counters`); `.github/workflows/demo-reset.yml`.
- Problem: a reviewer uses up the demo's quota. The 03:17 reset empties the DB, but the running API keeps the old
  `base` and keeps answering `quota_exceeded`. `/v1/usage` and the dashboard disagree until the API restarts. Later
  flushes add deltas to the emptied row, so the database undercounts relative to the API.
- Fix: reload `base` periodically. In `counterFor`, when `loadedAt` is older than `USAGE_RELOAD_SECONDS` (default
  `5 × USAGE_FLUSH_SECONDS`), and only right after a flush, so that `pending` is zero: set `base = Load()`,
  `local = 0`, `loadedAt = now`. Reload at most once per interval per active user, which keeps Neon off the hot path.
  Add `USAGE_RELOAD_SECONDS` to `config.go` and `.env.example`.
- Acceptance: in `limits_test.go`, add `TestCounterReloadsAfterExternalReset`. The fake store returns 10 renders;
  record 1, flush, set the store to 0, advance the fake clock past the interval, and assert `Snapshot().Renders == 0`
  and that `QuotaLeft` is true. Command: `cd apps/api && go test -race ./internal/limits`.
- Risks: do this after API-006 and before API-010; all three edit `counterFor`.

#### API-008: Async jobs bypass the quota
- Severity: Medium. Status: Confirmed from code. `QuotaLeft` is checked once, at accept time. Usage is recorded only in
  `finishAsync`, and `runAsync` never checks the quota again.
- Effort: S
- Files: `apps/api/internal/server/take.go:115-130,173-176`; `apps/api/internal/server/async.go:29-108` (`accept`, `runAsync`, `acquireSlot`).
- Problem: a free-plan user with one render left can submit `async=true` jobs at the rate limit. Every one passes
  `QuotaLeft`, waits for a concurrency slot, and renders. Dozens of renders go over quota before the queued ones start
  timing out. Sync requests over-run by at most `max_concurrency`. Every queued job is also a goroutine, with no cap.
- Fix:
  1. In `runAsync`, right after `acquireSlot`, check `QuotaLeft` again. If the quota is used up, fail the job with
     `quota_exceeded` (add a message to `failureMessages`) and record it as a failure, not a render.
  2. Cap queued async jobs per user at `4 × max_concurrency` and answer `rate_limited` beyond that.
- Acceptance: in `server_test.go`, add `TestAsyncJobsRespectQuotaWhenTheyStart`: plan quota 1, three async jobs with a
  slow fake renderer, assert exactly one succeeds and two fail `quota_exceeded`. Add `TestQueuedAsyncJobsAreCapped`.
  Command: `cd apps/api && go test -race ./internal/server`.
- Risks: `quota_exceeded` is already a declared error code. Do this after API-007.

#### API-009: Unknown access keys cost one DB query each and grow the cache without bound
- Severity: Medium. Status: Confirmed from code. `KeyCache.items` is only ever overwritten, never deleted. Misses are
  cached. Nothing limits requests before auth.
- Effort: S
- Files: `apps/api/internal/auth/keys.go:44-94`.
- Problem:
  - `GET /v1/take?access_key=<random>` in a loop costs one Postgres (Neon) query per distinct value, which puts the
    database on the path for unauthenticated traffic.
  - Each value adds a map entry that is never removed, so memory grows without bound.
  - The singleflight load uses the first caller's ctx, so if that caller disconnects, every concurrent lookup of the
    same key fails with 500.
- Revocation lead (verdict): a revoked key keeps working for up to `KEY_CACHE_TTL_SECONDS` (60 s by default), and the
  plan is cached for as long. A new key is affected by a cached miss only if someone presented it before it existed.
  Both are acceptable. See "Decisions to revisit" for explicit invalidation.
- Fix:
  1. Reject malformed keys before the lookup, by checking the format the dashboard generates (prefix and length, see
     `apps/web/src/server/routers/keys.ts`). Answer `invalid_access_key` without touching the DB.
  2. Bound the cache: a size-capped expirable LRU with separate caps for hits (e.g. 10k) and misses (e.g. 10k). The
     LRU is either `github.com/hashicorp/golang-lru/v2/expirable` (a new dependency, ask the owner) or a small
     hand-rolled one.
  3. Load inside the singleflight with `context.WithoutCancel(ctx)` plus a 5 s timeout.
- Acceptance: in `apps/api/internal/auth/keys_test.go`, add `TestMissCacheIsBounded` (100k random misses, then
  `len ≤ cap`), `TestMalformedKeyNeverHitsLoader`, and `TestFirstCallerCancelDoesNotFailOthers`. Command:
  `cd apps/api && go test -race ./internal/auth`.
- Risks: keep the access-key format check in step with key generation in `keys.ts`. Note it in both places.

#### API-010: Usage is double-counted after a failed first load
- Severity: Medium. Status: Confirmed. Repro: the store's `Load` fails, 3 × `Record(Render)`, `Flush` writes 3, the
  store recovers, and `Snapshot` then returns 6.
- Effort: S
- Files: `apps/api/internal/limits/limits.go:114-138` (`counterFor`), `:180-203` (`Record`).
- Problem: when `Load` fails, `Record` still counts into `local` and `pending`, and `Flush` persists `pending`. The next
  successful `Load` sets `base` to the DB value, which already includes those renders, while `local` still counts them.
  Quota is then consumed at twice the real rate until the process restarts. Any transient DB error on a user's first
  request after start triggers it.
- Fix: do not flush the counters of a user that is not yet loaded. Keep them pending until a `Load` succeeds, then
  apply them. Alternatively, track `flushedBeforeLoad` and set `base = loaded − flushedBeforeLoad`.
- Acceptance: in `limits_test.go`, add `TestFailedLoadDoesNotDoubleCount` (the repro). Command:
  `cd apps/api && go test -race ./internal/limits`.
- Risks: do this after API-007 (same function).

#### API-011: Webhook retries carry a presigned URL that has expired
- Severity: Medium. Status: Confirmed from code. `deliver` builds the body once, before the attempt loop. The presign
  TTL defaults to 900 s, and attempts 4 and 5 are sent at +36 min and +156 min.
- Effort: S
- Files: `apps/api/internal/webhook/webhook.go:142-193` (`payload`, `deliver`); `apps/api/internal/config/config.go:53`.
- Problem: a receiver that was down for 15 minutes gets a correctly signed `job.completed` whose `result.url` returns
  403. The delivery counts as successful (2xx), so nothing retries it.
- Fix: build the payload inside the loop: call `s.payload(ctx, job)` before each `s.post`. The signature is already
  computed per attempt. In the docs, say receivers can call `status_url` for a fresh link.
- Acceptance: in `webhook_test.go`, add `TestRetryCarriesFreshPresignedURL`. A fake presigner returns a URL with a
  counter. Fail the first attempt, then assert that the second body's `result.url` differs and that both signatures
  verify. Command: `cd apps/api && go test -race ./internal/webhook`.
- Risks: do this after API-002 (same file).

#### API-012: `jobs.options` keeps secrets in plaintext forever; jobs left unfinished for over an hour never resolve
- Severity: Medium. Status: Confirmed from code.
- Effort: S
- Files: `apps/api/internal/async/async.go:76-91` (`PGStore.Create`); `apps/api/internal/db/queries.sql` (`InsertJob`, `UpdateJob`, `ListUnfinishedJobs` with `created_at > now() - interval '1 hour'`); `apps/api/internal/server/async.go:201-230` (`Resume`).
- Problem:
  1. The request log deliberately stores only the host, because URLs may carry secrets. `jobs.options` keeps the full
     URL, `headers` (e.g. `Authorization`), `cookies`, `scripts` and inline html, in plaintext, with no retention.
  2. A job left `queued` or `running` by a crash that is not followed by a restart within an hour is never resumed and
     never failed. `GET /v1/jobs/{id}` says `running` forever, and no webhook fires.
- Fix:
  1. In the terminal-state update, add a sqlc query
     `UPDATE jobs SET options = options - 'headers' - 'cookies' - 'scripts' - 'styles' - 'html' - 'markdown' … WHERE id = $1`.
     Keep `storage`, `storage_path` and `format`, which `getJob` needs. Also strip the URL's query string, or keep
     only the host.
  2. Add a sqlc `FailStaleJobs`: `UPDATE jobs SET status='failed', error_code='render_timeout', finished_at=now() WHERE status IN ('queued','running') AND created_at <= now() - interval '1 hour' RETURNING id`.
     Call it in `Resume` and notify the webhooks of the jobs it returns.
  3. Optionally add a retention delete for old jobs in `reset.ts`, or a periodic task.
- Acceptance: in `server_test.go`, add `TestFinishedJobDropsSensitiveOptions` (the in-memory job store records the
  options after finish) and `TestResumeFailsStaleJobs`. Command: `cd apps/api && go test -race ./internal/server`.
  Then `go tool sqlc generate` with no diff afterwards.
- Risks: queries only; no migration needed.

#### PKG-001: The generated JSON Schema is looser than Zod, so Go accepts options the worker rejects
- Severity: Medium. Status: Confirmed. Temporary Go tests: `options.FromJSON` and `FromQuery` accepted all of these:
  - `{"url":"http://"}`
  - `{"url":"https://"}`
  - `{"url":"http://exa mple.com"}`
  - `{"url":"http://[::1"}`
  - a request with 51 or 60 headers

  Zod's `RenderOptions.safeParse` rejects every one.
- Effort: S
- Files: `packages/schema/src/render-options.ts` (`url`/`webhook_url` are `z.url()`; `headers` uses `.refine(n ≤ 50)`), `packages/schema/scripts/generate.ts`, `packages/schema/generated/render-options.schema.json` (`url` has only `pattern: ^https?://`; `headers` has no `maxProperties`), `apps/worker/src/server.ts:73-80` ("The job is invalid."), `apps/api/internal/server/take.go:189-200`.
- Problem: `z.toJSONSchema` drops `.refine()` and emits no host check for `z.url()`. The Go API is the only public
  validator, and it lets these through. The job is published, then the worker answers `400 invalid_options` "The job
  is invalid." with no details. Go counts that as a failed render (`limits.Failure`). An async caller gets a 202 and
  then a failed job. `url` also has no length limit, up to the 6 MiB body cap, and it is stored in `jobs.options`.
- Fix:
  1. In `render-options.ts`, express the limits so they reach the JSON Schema: `.meta({ maxProperties: 50 })` on the
     headers record (keep the refine for Zod), `.max(8192)` on `url` and `webhook_url`, and an RE2-safe pattern both
     sides understand, e.g. `^https?://[^\s/?#@]+(?:[/?#]\S*)?$`. Check whether santhosh-tekuri's `uri` format, which
     Go asserts, rejects the cases above; use `format: 'uri'` only if it does.
  2. In `generate.ts`, fail the build when a field carries a Zod check that has no JSON Schema equivalent, unless it
     is on an explicit allow-list.
  3. In the worker, include `parsed.error.issues` (path and message) in the `invalid_options` message. In Go, do not
     count a worker `invalid_options` as a usage failure.
  4. Regenerate everything (see conventions) and `uv run python scripts/generate_models.py`.
- Acceptance: add a shared fixture, `testdata/option-cases.json` (`[{name, input, valid}]`), with the cases above plus
  valid controls. Run it in `packages/schema/src/render-options.test.ts` ("Zod agrees with option-cases.json") and in
  `apps/api/internal/options/options_test.go` (`TestSharedOptionCases`). Commands: `pnpm --filter @repo/schema test`,
  `cd apps/api && go test ./internal/options`, `cd sdks/python && uv run pytest`.
- Risks: the generated schema changes the Go embed (a drift test exists), Python `models.py` (a freshness test exists)
  and the `/docs` table. Do this before API-005, PKG-007 and PKG-012.

#### PKG-002: The nightly reset keeps a revoked demo key and deletes every other key
- Severity: Medium (the verifier lowered it from High: recovery is one click, creating a key). Status: Confirmed from
  code.
- Effort: S
- Files: `packages/db/src/reset.ts:24-58` (`resetDemoDb`, esp. `:47-52`); `apps/web/src/server/routers/keys.ts:57-66` (`revoke`); `.github/workflows/demo-reset.yml:24` (runs only `reset`); `packages/db/src/seed.ts:88` (`onConflictDoNothing`).
- Problem: a reviewer revokes "Demo key". The reset that night deletes every other demo-user key and keeps the revoked
  one. From then on, every reviewer's playground fails with no active key, and the documented demo access key is dead,
  until someone creates a key or fixes the database by hand. Running `seed` again would not un-revoke it either.
- Fix: in `resetDemoDb`, update the kept key: `set({ revokedAt: null, name: 'Demo key' })` where
  `userId = demo and accessKey = keep`. Return `restoredKey` in the summary. Optionally refuse to revoke or rename the
  seeded key in `keys.ts`: compare with `env.DEMO_ACCESS_KEY`, return `PRECONDITION_FAILED`, and show a toast.
- Acceptance: in `packages/db/src/reset.test.ts`, add "un-revokes and renames the kept key" (insert the key with
  `revokedAt: new Date()`, run the reset, assert `revokedAt` is null). Command, against a local migrated DB:
  `pnpm --filter @repo/db test`.
- Risks: the API caches the revoked state for up to `KEY_CACHE_TTL_SECONDS`; that's fine. Coordinate with WEB-003,
  which also edits `reset.ts`.

#### PKG-003: Python SDK: unencoded job id, `None` signed as "None", AttributeError on odd error bodies, `async_` rejected
- Severity: Medium. Status: Confirmed against `httpx.MockTransport` in the SDK's venv:
  - `get_job('../usage')` requested `/v1/usage`.
  - `get_job('a?x=1#y')` requested `/v1/jobs/a?x=1`.
  - `generate_signed_url({'url':…, 'selector': None})` produced `selector=None`.
  - A 502 with the JSON body `"Bad gateway"` raised `AttributeError`.
  - `RenderOptions(url=…, async_=True)` raised `ValidationError: async_ Extra inputs are not permitted`.
- Effort: S
- Files: `sdks/python/src/screenshot_api/client.py:36-61` (`_body`, `_raise_for_error`), `:82-95` (`generate_signed_url`), `:133-136,183-186` (`get_job`); `sdks/python/scripts/generate_models.py`; `sdks/python/src/screenshot_api/models.py`.
- Problem: in each of these, the Python SDK behaves differently from the Node SDK, which encodes the id, skips nulls
  and catches shape errors. A job id taken from a webhook or from user input can point the authenticated GET at
  another API path. A `None` value renders with the literal text "None" or fails validation.
- Fix:
  - Build the job path with `f"/v1/jobs/{urllib.parse.quote(job_id, safe='')}"` in both clients.
  - In `_body`, drop `None` values from dict input.
  - In `_raise_for_error`, accept only `dict` bodies with a `dict` `error`. Catch `ValueError`, `TypeError` and
    `AttributeError`, and fall back to `ScreenshotError(status, "http_error", text)`.
  - Generate the models with `--allow-population-by-field-name` (`populate_by_name=True`).
- Acceptance: in `sdks/python/tests/test_client.py`, add `test_get_job_encodes_id`, `test_signed_url_skips_none` and
  `test_non_object_error_body_raises_screenshot_error`. In `tests/test_package.py`, add `test_async_by_field_name`.
  Command: `cd sdks/python && uv run ruff check . && uv run pytest`.
- Risks: the signing vectors are unaffected. Regenerating `models.py` is covered by the freshness test.

#### PKG-004: Go `netguard` (webhooks, user storage endpoints) is not tested against `testdata/ssrf-cases.json`
- Severity: Medium. Status: Confirmed. Only `apps/worker/src/guard.test.ts` reads the corpus.
- Effort: M
- Files: `apps/api/internal/netguard/netguard.go`, `apps/api/internal/netguard/netguard_test.go`, `testdata/ssrf-cases.json`.
- Problem: there are two SSRF implementations, and only the browser's is held to the shared corpus. The corpus covers
  mapped and NAT64 IPv6, octal, hex and short IPv4, CGNAT, rebinding and fullwidth digits. A regression in the guard
  that protects `webhook_url` and user `storage` endpoints, which are user-supplied hosts, would go unnoticed. A manual
  review found netguard correct today (connect-time `Control` check, mapped IPv6, `Proxy: nil`, no webhook redirects).
- Fix: add `TestSharedSSRFCases`. Load `../../../../testdata/ssrf-cases.json` and use its `dns` map as a fake resolver
  (add a resolver hook to netguard if needed). For http(s) cases, assert blocked, allowed or unresolved. Treat
  non-http schemes as blocked for webhooks, and document that in the corpus `description`.
- Acceptance: `cd apps/api && go test ./internal/netguard -run TestSharedSSRFCases`, and the worker guard test still
  passes: `pnpm --filter @repo/worker exec vitest run src/guard.test.ts`.
- Risks: if you add a field to the corpus (e.g. `expect_go`), update `guard.test.ts` too.

#### PKG-005: Missing indexes on `webhook_deliveries` and FK columns
- Severity: Medium. Status: Confirmed from schema and migrations. The only non-PK indexes are
  `api_keys_access_key_idx`, `jobs_user_created_idx` and `requests_user_created_idx`.
- Effort: S
- Files: `packages/db/src/schema.ts` (`webhookDeliveries`, `requests.apiKeyId`, `jobs.apiKeyId`, `storageTargets.userId`, `apiKeys.userId`); `apps/api/internal/db/queries.sql` (`ListPendingDeliveries`: `DISTINCT ON (job_id) … ORDER BY job_id, attempt DESC` over the whole table); `apps/web/src/server/routers/jobs.ts:24-33`.
- Problem:
  - Every load of the jobs page sequentially scans `webhook_deliveries`, which only grows: one row per attempt, never
    pruned.
  - API startup sorts that whole table.
  - Deleting a key (`ON DELETE SET NULL` on `requests.api_key_id` and `jobs.api_key_id`) and the demo reset both scan
    `requests`, the largest table, with no index.
- Fix:
  1. Add the indexes in `schema.ts`:
     - `index('webhook_deliveries_job_attempt_idx').on(t.jobId, t.attempt.desc())`
     - a partial `index('webhook_deliveries_pending_idx').on(t.nextAttemptAt).where(sql\`next_attempt_at is not null\`)`
     - `requests_api_key_idx`, `jobs_api_key_idx`, `storage_targets_user_idx`, `api_keys_user_idx`
  2. Restrict `ListPendingDeliveries` to recent rows (`created_at > now() - interval '1 day'`); retries end after about
     2.6 h.
  3. `pnpm --filter @repo/db generate` (this creates migration 0003), then `cd apps/api && go tool sqlc generate`.
- Acceptance: in a throwaway local database, apply the migrations, then
  `EXPLAIN SELECT … FROM webhook_deliveries WHERE job_id = ANY($1)` shows an index scan (with `SET enable_seqscan=off`
  if the table is tiny). `go tool sqlc diff` is clean and `go test ./...` passes.
- Risks: Drizzle owns migrations; never hand-edit the SQL. Remind the owner to run `migrate` on Neon (the owner does
  that, not an agent).

#### PKG-006: MCP returns unbounded full-page images inline; the "downscaled" claim is wrong
- Severity: Medium. Status: Confirmed from code. That MCP clients reject or drop such images is Suspected; settle it by
  calling `take_screenshot` with `full_page: true` on a long page from Claude Code.
- Effort: S
- Files: `packages/mcp/src/server.ts:7-80` (`MAX_WIDTH`, `full_page`, `shoot`); `packages/mcp/CLAUDE.md`.
- Problem: only `viewport_width` is capped. "Screenshot the whole page" on a long article produces a 1280×16384 JPEG of
  several MB, sent as base64 in an image block, which can exceed host image limits or flood the context. Nothing is
  downscaled; the width comes only from rendering at a 1280 px viewport.
- Fix: when the render is larger than `MAX_INLINE_BYTES` (e.g. 1.5 MB), or `full_page` is set and the height is over
  e.g. 4096 px, return only the text block with the presigned URL, plus a short explanation. Fix the CLAUDE.md wording:
  "rendered at a ≤1280 px viewport, not resampled".
- Acceptance: in `packages/mcp/src/mcp.test.ts`, add "large renders come back as a link only": the fake `take` returns
  3 MB, and the test asserts there is no `image` content and that the text contains the URL. Command:
  `pnpm --filter @repo/mcp test`.
- Risks: none.

#### CTR-001: No golden test pins the Go↔worker job wire format
- Severity: Medium. Status: Confirmed. No test marshals `jobs.Job` and parses it with the Zod `RenderJob`. A manual
  check found today's format compatible: RFC3339Nano deadlines and timezone offsets pass `z.iso.datetime({offset:true})`,
  and the field names match.
- Effort: S
- Files: `apps/api/internal/jobs/types.go:12-35`; `packages/schema/src/job.ts`; `apps/worker/src/server.ts:66-80`.
- Problem: the structs are mirrored by hand. A rename on either side would surface only at runtime, as
  `invalid_options` "The job is invalid." on every render.
- Fix: a Go test writes `testdata/render-job.json`: a `jobs.Job` with every field, a `Result` with `timings`, and an
  error envelope. It fails when the file is stale; `-update` rewrites it. `apps/worker/src/server.test.ts` parses the
  file with `RenderJob`, `RenderResult` and `WorkerError`.
- Acceptance: `cd apps/api && go test ./internal/jobs -run TestJobGolden` and
  `pnpm --filter @repo/worker exec vitest run src/server.test.ts`.
- Risks: add `testdata/**` to the turbo test inputs (INF-002), or a cached run will miss changes.

#### WRK-004: Chromium runs as root with `--no-sandbox`; the Chrome version is unpinned
- Severity: Medium (the verifier lowered it from High: it needs a Chrome exploit first, and nothing is deployed yet).
  Status: Confirmed. `infra/Dockerfile.worker` has no `USER`. playwright-core 1.65.2 adds `--no-sandbox` unless
  `chromiumSandbox === true`, and a runtime check showed the flag on the Chrome processes.
- Effort: M
- Files: `infra/Dockerfile.worker`; `apps/worker/src/browser.ts:14-21`; `apps/worker/src/config.ts`; `docs/PRD.md:219`.
- Problem: the worker renders attacker-chosen HTML and JS. A renderer bug becomes code execution as root, with no
  namespace or seccomp sandbox, in a process whose environment holds the R2 keys and `WORKER_TOKEN`.
  `chrome-headless-shell@stable` makes builds non-reproducible, and the image picks up whatever Chrome is current at
  build time.
- Fix:
  1. In the Dockerfile, `RUN useradd --system --create-home render`, `chown` the app directory, then `USER render`.
  2. Add a config flag `CHROME_SANDBOX` (default `true`; cloud dev sessions that run as root set it to `false`) and
     launch with `chromiumSandbox: config.chromeSandbox`. Log a warning when the sandbox is off.
  3. Pin `@puppeteer/browsers@<version>` and `chrome-headless-shell@<version>` through build `ARG`s.
  4. Record the result in an ADR, including whether the target host supports user namespaces.
- Acceptance:
  - In `apps/worker/src/browser.test.ts`, add `launches with the sandbox unless disabled`: spy on `chromium.launch`
    and assert `chromiumSandbox: true` by default.
  - `docker build -f infra/Dockerfile.worker -t worker .` then `docker run --rm worker id -u` prints a non-zero id.
  - Command: `pnpm --filter @repo/worker exec vitest run src/browser.test.ts`.
- Risks: needs a Docker daemon. Inside Docker the sandbox needs user namespaces or a seccomp profile. Coordinate with
  INF-005 and INF-008 (same Dockerfile and Chrome version).

#### WRK-005: `format=webp` full-page captures fail at the advertised 16,384 px cap; high `device_scale_factor` fails
- Severity: Medium. Status: Confirmed on a 20,000 px page:
  - webp at dsf 1: `internal_error` ("Unable to encode": WebP's maximum is 16,383, the clip is 16,384).
  - png or webp at dsf 4 with viewport 3840: `internal_error`.
  - Element capture of a 60,000 px element: `selector_not_found`.
- Effort: S
- Files: `apps/worker/src/capture/output.ts:39-50` (`fullPageClip`), `:67-107` (`elementShot`, which maps every error to `selector_not_found`); `packages/schema` `LIMITS.maxFullPageHeight`.
- Problem: the cap is in CSS pixels. It ignores the encoder limit and the device scale. Any tall page requested as webp
  with `full_page=true` fails, which is a common request. Element captures have no height cap, and their timeouts and
  crashes are misreported.
- Fix:
  - Compute the cap in device pixels: `maxDevice = format === 'webp' ? 16_383 : 32_767` (verify the value Chrome
    captures) and `cssCap = min(LIMITS.maxFullPageHeight, floor(maxDevice / dsf))`.
  - Bound the area, e.g. `w·dsf × h·dsf ≤ 268M`, lowering `cssCap` until it fits.
  - Apply the same clamp to element boxes, using the CDP path when clamping.
  - In `elementShot`, map only not-found, not-visible and empty to `selector_not_found`. Rethrow `TimeoutError` and
    other errors.
  - Document the effective caps on `/docs`.
- Acceptance: extend `features.test.ts` "scales full-page captures and caps their height":
  - `/tall` as webp gives a height ≤ 16,383;
  - `/tall` as png at dsf 4 with viewport 3840 renders;
  - a 60,000 px element renders, clamped.

  Command: `CHROME_PATH=… pnpm --filter @repo/worker exec vitest run src/capture/features.test.ts`.
- Risks: golden images unaffected.

#### WRK-006: SIGTERM kills in-flight renders (no drain)
- Severity: Medium. Status: Confirmed from code.
- Effort: S
- Files: `apps/worker/src/main.ts:28-35` (`shutdown`: `server.close()`, then `engine.stop()` at once); `apps/worker/src/server.ts`.
- Problem: the browser is closed under running jobs. Those jobs fail with `internal_error`, which the API treats as
  final and passes to the customer. Every deploy or restart fails up to `WORKER_CONCURRENCY` user requests.
- Fix: add `drain(timeoutMs)` to the server:
  1. Set `draining = true`. New `/render` requests get 429, which the API retries, and `/healthz` returns 503.
  2. Wait until `inFlight === 0` or until `WORKER_DRAIN_MS` passes (default 65 s, longer than the 60 s maximum job).
  3. Then call `engine.stop()` and flush telemetry.

  A second signal forces the exit. Add `WORKER_DRAIN_MS` to `.env.example`.
- Acceptance: in `server.test.ts`, add `drains in-flight renders on shutdown`. A fake engine resolves after 300 ms.
  Start a render, call `drain()`, and assert that a second render gets 429, the first completes with 200, and `drain`
  resolves after it. Command: `pnpm --filter @repo/worker exec vitest run src/server.test.ts`.
- Risks: the orchestrator's kill timeout must exceed the drain time (note it in the hosting docs).

#### WRK-007: The upload has no timeout or deadline and holds a capacity slot; its failure is a final `internal_error`
- Severity: Medium. Status: Confirmed from code.
- Effort: S
- Files: `apps/worker/src/server.ts:110-127` (`store.put` runs outside `Effect.timeout`); `apps/worker/src/storage.ts:16-34` (`S3Client` without handler timeouts).
- Problem: the AWS SDK's default Node handler has no request timeout. A stalled R2 connection pins `inFlight`. After
  `concurrency` such stalls, the worker answers 429 to everything while `/healthz` stays 200. An R2 error becomes
  `internal_error`, which the API does not retry.
- Fix:
  - In `createS3Store`, pass
    `requestHandler: new NodeHttpHandler({ connectionTimeout: 3_000, requestTimeout: 15_000 })`. Add
    `@smithy/node-http-handler` as an explicit dependency: it is already transitive, but adding it still needs the
    owner's OK. Also pass `maxAttempts: 3`.
  - Let `put` accept an `AbortSignal`. The server passes
    `AbortSignal.timeout(max(5_000, deadline − now + 5_000))`.
  - Map upload failures to a distinct retryable response, e.g. 503, which Go treats as retryable, or to a new
    `storage_unavailable` code declared in `packages/schema`.
- Acceptance: in `server.test.ts`, add `bounds the upload and frees the slot`. A fake store never resolves unless it is
  aborted. Assert that the request ends within deadline + 5 s and that the next request is accepted. Command:
  `pnpm --filter @repo/worker exec vitest run src/server.test.ts`.
- Risks: a new error code means regenerating error-codes and the Go embed.

#### WRK-008: The user's `headers` and SameSite cookies are sent to every third-party origin
- Severity: Medium. Status: Confirmed from code. The schema description says headers are "sent to every origin the
  page contacts", so that part is documented. The cookie SameSite handling is not.
- Effort: S
- Files: `apps/worker/src/capture/index.ts:231-242` (`outgoingHeaders`); `apps/worker/src/capture/context-options.ts:18` (`extraHTTPHeaders`); `packages/schema/src/render-options.ts` (`headers` description).
- Problem:
  - A customer who passes `Authorization: Bearer <token>` to capture their own dashboard sends the token to every ad,
    analytics and CDN host the page loads, and across cross-origin redirects. Browsers strip `Authorization` on those
    redirects.
  - `context.cookies(url)` adds cookies whatever their `SameSite` and the initiating site, so `Strict` and `Lax`
    cookies ride on cross-site subresource requests where Chrome would not send them.
- Fix:
  - Scope `o.headers` to the target origin: `new URL(o.url).origin`, updated on same-site main-document redirects
    only. Keep `user_agent` global.
  - Drop `extraHTTPHeaders`; the route already adds the headers.
  - Filter cookies by `sameSite` against the top-level site.
  - Update the schema description, and mention the change on `/docs`.
- Acceptance: in `features.test.ts`, add `custom headers stay on the target origin` (page on origin A loads an image
  from B; B must not see `x-secret`) and `SameSite=Strict cookies are not sent on cross-site subresources`. Command:
  `CHROME_PATH=… pnpm --filter @repo/worker exec vitest run src/capture/features.test.ts`.
- Risks: a behaviour change; ask the owner (see section 6). Do this after WRK-002 (same route code).

#### WEB-001: The playground returns renders as base64 inside tRPC JSON; large renders fail on Vercel
- Severity: Medium (the verifier lowered it from High: it breaks a feature, it isn't a security hole). Status:
  Confirmed from code. The Vercel failure is Suspected: settle it with a `full_page=true` render of a long page on a
  Vercel deployment and watch for `FUNCTION_PAYLOAD_TOO_LARGE`.
- Effort: M
- Files: `apps/web/src/server/routers/playground.ts:48-75` (`render`); `apps/web/src/app/app/playground/playground-view.tsx:21-58` (`Result` type, `Preview`), `:93-94` (compare sends two mutations); `apps/web/src/lib/trpc.tsx:16` (`httpBatchLink`).
- Problem:
  - Nothing sets `response_type`, so the API answers with the default, `binary`.
  - `render` reads the body with no cap and returns `buf.toString('base64')`.
  - Vercel caps a function response at 4.5 MB, so any render above about 3.3 MB raw fails, and in compare mode both
    renders share one batched response, which halves that to about 1.7 MB per image.
  - Full-page PNGs and PDFs routinely exceed this.
  - The image sits in memory twice on the server, and as a data URL in the browser.
  - It also goes against CLAUDE.md: "serve renders through presigned URLs".
- Fix:
  1. In `render`, always send `response_type=json`, overriding the user's params, and return
     `{url, expiresAt, contentType, size, cacheHit, stored?, status, elapsedMs, requestId}` with no `data`.
  2. Read non-JSON error bodies with a 64 KB cap.
  3. In `Preview`, show `<img src={url}>`, or an `<iframe>`/download link for PDFs.
  4. Derive the client type with `inferRouterOutputs<AppRouter>['playground']['render']` and delete the hand-written
     `Result`.
- Acceptance: add `apps/web/src/server/routers/playground.test.ts` with
  `render forces response_type=json and returns the presigned url`: stub `fetch` and assert the outgoing query has
  `response_type=json` even when params pass `binary`, and that the result has `url` and no `data`. Command:
  `pnpm --filter @repo/web test`, plus a manual full-page render in the playground.
- Risks: the browser must be able to reach the presigned host (R2 yes; MinIO on localhost locally).

#### WEB-002: Requests log pagination loses rows
- Severity: Medium. Status: Confirmed. A temporary vitest called `requestsRouter.createCaller` inside a rolled-back
  transaction on local Postgres, with 4 rows in the same second and `limit: 1`. Paging returned 2 of the 4.
- Effort: S
- Files: `apps/web/src/server/routers/requests.ts:26,36` (`list`); `apps/web/src/app/app/requests/page.tsx:26-38`.
- Problem: `created_at` is a microsecond `timestamptz` (Go writes `time.Now()`). The cursor is
  `createdAt.toISOString()` from a JS `Date`, which truncates to milliseconds. The next page queries
  `created_at < cursor`, so every row in the same millisecond as the last row of the page is skipped, and so are rows
  with identical timestamps (there is no tie-breaker). Batched COPY rows often share a millisecond.
- Fix: use a composite cursor `(created_at, id)`, encoded as an opaque string:
  - select `created_at::text` (keeps microseconds) as `cursorTs`;
  - filter with `sql\`(${requests.createdAt}, ${requests.id}) < (${ts}::timestamptz, ${id}::uuid)\``;
  - order by `desc(createdAt), desc(id)`;
  - input `cursor: z.string().max(200).optional()`, output `nextCursor`.
- Acceptance: add `apps/web/src/server/routers/requests.test.ts` with
  `pages through rows that share a millisecond without loss or duplicates`: insert into local Postgres inside a
  rolled-back transaction and skip unless `DATABASE_URL` is local. Command: `pnpm --filter @repo/web test`.
- Risks: the cursor format changes, but only the client page uses it.

#### WEB-003: The shared demo login can be locked or taken over through better-auth endpoints
- Severity: Medium. Status: Suspected. It is provable that `/api/auth/change-password`, `/update-user` and
  `/revoke-sessions` are live in better-auth 1.7.30 and nothing disables them. Whether it matters depends on the open
  PRD question about a shared demo login (PRD:395).
- Effort: S
- Files: `apps/web/src/server/auth.ts:10-17`; `packages/db/src/reset.ts` (doesn't restore the password or clear sessions).
- Problem: sign-up is correctly disabled (`disableSignUp`, no social providers). But any signed-in visitor can
  `POST /api/auth/change-password` with `revokeOtherSessions: true`, which changes the shared password and signs every
  other reviewer out. The nightly reset doesn't restore the credential, so the demo stays locked.
- Fix:
  - In `auth.ts`, add a `hooks.before` middleware (`createAuthMiddleware`) that throws `APIError('FORBIDDEN')` for the
    paths `/change-password`, `/update-user`, `/revoke-sessions`, `/revoke-other-sessions`, `/set-password` and
    `/change-email`, at least for the demo user, or use `disabledPaths` if the pinned version supports it.
  - In `reset.ts`, delete the demo user's `session` rows and re-hash `DEMO_PASSWORD` into `account.password`, reusing
    the seed's hashing helper.
- Acceptance:
  - `apps/web/src/server/auth.test.ts` `change-password is forbidden`: call `getAuth().handler(new Request(…/api/auth/change-password))`
    with a session and expect 403.
  - In `reset.test.ts`, add `restores the demo password and clears sessions`.
  - Command: `pnpm --filter @repo/web test && pnpm --filter @repo/db test`.
- Risks: do this after PKG-002 (same file). If the owner picks one account per reviewer, only the reset part matters.

#### WEB-004: The playground "Cache result" switch does nothing
- Severity: Medium. Status: Confirmed from code. `cache` defaults to `true`, while `flag()` treats a missing value as
  off and maps off to "unset".
- Effort: S
- Files: `apps/web/src/app/app/playground/playground-view.tsx:115-124` (`flag`), `:183`.
- Problem: the switch shows "off" while the API caches. Turning it on sends `cache=true` (no change), and turning it
  off removes the key, which still means `true`. A user can never get a fresh render from the playground, and every
  future flag that defaults to `true` (`wait_until_stable`, `block_ads`) breaks the same way.
- Fix: make toggles default-aware. Export `OPTION_DEFAULTS` from `@repo/schema`, derived from the Zod defaults. Use the
  default for `checked` when the key is unset, and set `'true'` or `'false'` explicitly when the value differs from the
  default (unset when it matches). Move the logic into `apps/web/src/lib/playground-store.ts` as
  `toggle(key, on, defaultValue)`.
- Acceptance: in `apps/web/src/lib/playground-store.test.ts`, add `turning off a default-true flag sends "false"` and
  `unset default-true flag renders checked`. Command: `pnpm --filter @repo/web test`.
- Risks: none.

#### WEB-005: No loading, error or empty states; mutation failures are silent
- Severity: Medium. Status: Confirmed from code.
- Effort: M
- Files: `apps/web/src/app/app/keys/page.tsx:30,45-53,116`; `storage/page.tsx:41,64,122`; `jobs/page.tsx:14-24`; `requests/page.tsx:30,95-117`; `app/page.tsx:32`; `apps/web/src/lib/trpc.tsx`.
- Problem:
  - A failed query (DB down, expired session after a soft navigation) renders an empty table that reads as "no data".
  - `keys.rename`, `keys.revoke` and `storage.remove` have no `onError` and no pending state, so a double click fires
    twice.
  - There is no "No keys yet" empty state.
  - The overview shows raw tRPC messages.
  - React Query's default `retry: 3` delays UNAUTHORIZED and NOT_FOUND errors by about 7 s.
  - Rename uses `window.prompt`.
  - No `proxy.ts` and no global handler, so an expired session doesn't redirect to `/login` during in-app navigation.
- Fix:
  - Add `apps/web/src/components/query-state.tsx` (`<QueryState query empty skeleton>{data => …}</QueryState>`) and
    use it on every list.
  - Add `onError: (e) => toast.error(e.message)` and per-row `disabled` while pending.
  - In `lib/trpc.tsx`, set `retry` to skip UNAUTHORIZED, FORBIDDEN, NOT_FOUND and BAD_REQUEST.
  - Add a `QueryCache({ onError })` that calls `router.replace('/login')` on UNAUTHORIZED.
  - Replace `window.prompt` with a Dialog using react-hook-form, plus `aria-label`.
  - Add `aria-invalid` and `aria-describedby` to the login and storage field errors.
- Acceptance: component tests need `@testing-library/react`, a new dev dependency that needs the owner's approval, or
  Playwright e2e. Without either, unit-test the `retry` predicate in `lib/trpc.test.ts` and check by hand: stop
  Postgres and load `/app/keys`, which must show an error. Command: `pnpm --filter @repo/web test`.
- Risks: none.

#### WEB-006: No authorization tests on the tRPC routers
- Severity: Medium. Status: Confirmed. Only `sign.test.ts` and `snippets.test.ts` exist. A manual check found every
  router scoped by `ctx.userId` today.
- Effort: M
- Files: `apps/web/src/server/routers/*.ts`.
- Problem: a single missing `eq(userId)` in a future edit would be a cross-tenant IDOR, and CI would stay green.
- Fix: add `apps/web/src/server/routers/authz.test.ts` against local Postgres, inside a rolled-back transaction
  (`vi.mock('server-only', () => ({}))`, `appRouter.createCaller({ db: tx, userId })`). Seed users A and B, each with
  a key, a storage target, a job with a delivery, and a request. Then, as A:
  - `keys.revoke(B.key)` → NOT_FOUND, and B's key is unchanged;
  - `keys.rename` and `storage.remove` on B's rows change nothing (better: make both throw NOT_FOUND, as `revoke`
    does);
  - `jobs.list`, `requests.list` and `storage.list` contain no B rows;
  - `playground.signUrl({keyId: B.key})` → PRECONDITION_FAILED;
  - `userId: null` → UNAUTHORIZED on every procedure.

  Skip when `DATABASE_URL` is not local.
- Acceptance: `pnpm --filter @repo/web test` runs `authz.test.ts` green locally, and in CI once INF-004 adds Postgres.
- Risks: none.

#### INF-001: Turbo's strict env mode strips build and test env; `/docs` ships `http://localhost:8080`
- Severity: Medium. Status: Confirmed. A probe task run as `PUBLIC_API_URL=https://api.example turbo run envprobe`
  printed `undefined`. The prerendered `apps/web/.next/server/app/docs.html` contains `http://localhost:8080/v1/take`.
- Effort: S
- Files: `turbo.json` (no `env`/`passThroughEnv`); `apps/web/src/app/docs/page.tsx:36` (reads `PUBLIC_API_URL` at module level); `apps/web/src/app/app/playground/page.tsx:4`.
- Problem: `pnpm build` (= `turbo run build`, which is also Vercel's usual monorepo command) builds the web app without
  `PUBLIC_API_URL`, `PUBLIC_APP_URL`, `DATABASE_URL`, `BETTER_AUTH_SECRET` or `ENCRYPTION_KEY`. The static `/docs` page
  then ships localhost curl examples, and the cache key ignores those variables. In `pnpm test`, the same filter drops
  `TEST_DATABASE_URL` and `UPDATE_GOLDEN`, and in `pnpm dev` it drops `CHROME_PATH`.
- Fix:
  - `build.env: ["PUBLIC_API_URL","PUBLIC_APP_URL"]`
  - `build.passThroughEnv: ["DATABASE_URL","BETTER_AUTH_SECRET","BETTER_AUTH_URL","ENCRYPTION_KEY"]`
  - `dev.passThroughEnv`: the same, plus `CHROME_PATH`, `WORKER_TOKEN`, `R2_*`
  - `test.passThroughEnv: ["CHROME_PATH","DATABASE_URL","TEST_DATABASE_URL","UPDATE_GOLDEN"]`
  - Optionally render `/docs` dynamically, or read the URL in a server component through `server/env.ts`.
- Acceptance: `PUBLIC_API_URL=https://api.example pnpm build --filter=@repo/web` followed by
  `grep -c api.example apps/web/.next/server/app/docs.html` prints at least 1. A second run with a different value is a
  cache miss.
- Risks: keep secrets in `passThroughEnv` so they don't enter cache hashes.

#### INF-002: Turbo's test cache ignores `testdata/`
- Severity: Medium. Status: Confirmed. After editing `testdata/signing-vectors.json`, `turbo run test --filter=@repo/sdk-node`
  was a full cache hit and green, while running vitest directly failed 9 tests.
- Effort: S
- Files: `turbo.json` (`test` has no `inputs`).
- Problem: CLAUDE.md requires signing and SSRF changes to keep `testdata/*.json` passing, but locally `pnpm test` can
  replay a stale green result. CI is unaffected because `.turbo` is not persisted there.
- Fix: `test.inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/testdata/**", "$TURBO_ROOT$/packages/schema/generated/**"]`.
- Acceptance: repeat the repro. The second run shows `cache miss` and fails.
- Risks: none.

#### INF-003: CI doesn't check generated artifacts against their sources
- Severity: Medium. Status: Confirmed. Everything is in sync today.
- Effort: S
- Files: `.github/workflows/ci.yml`.
- Problem: if someone edits the Zod schema and forgets `pnpm --filter @repo/schema build`, Go validates against a stale
  committed schema, and CI stays green. The Go drift test only compares the embed with the committed file. The turbo
  `^build` even regenerates the files in CI without failing on the diff. sqlc output and Drizzle migrations aren't
  checked either.
- Fix:
  - JS job, after `pnpm test`: `git diff --exit-code -- packages/schema/generated sdks/python/src/screenshot_api/models.py`,
    then `pnpm --filter @repo/db exec drizzle-kit check`, or a generate-then-diff with no new file.
  - Go job: `go tool sqlc diff`, and `go generate ./internal/options ./internal/apierr && git diff --exit-code`.
- Acceptance: a PR that changes a Zod default without regenerating fails CI.
- Risks: none.

#### INF-004: Cross-language and Postgres-backed tests skip in CI; no `-race`
- Severity: Medium. Status: Confirmed. In a worktree without `packages/db/node_modules` (the same as the CI Go job),
  `TestDecryptMatchesTypeScript` printed `SKIP: node/tsx unavailable`. CI has no Postgres, so the reset "database"
  tests skip as well.
- Effort: S
- Files: `.github/workflows/ci.yml`; `apps/api/internal/auth/crypto_test.go:17`; `packages/db/src/reset.test.ts:36`.
- Problem: the AES-GCM compatibility between `crypto.ts` and Go `auth.Decrypt` is the only guarantee that the API can
  read the keys the dashboard creates, and it never runs in CI. Nothing in CI applies the migrations. There are no Go
  DB tests at all. The README advertises `go test -race`, but CI doesn't run it.
- Fix:
  - Go job: add `pnpm/action-setup` + `setup-node` + `pnpm install --frozen-lockfile --filter @repo/db...`, make the
    crypto test fail rather than skip when `CI=true`, and use `go test -race ./...`.
  - JS job: add a `services: postgres` container with `DATABASE_URL`, and run `pnpm --filter @repo/db migrate` before
    `pnpm test`.
  - Optionally add `pnpm --filter @repo/web build` to CI.
- Acceptance: CI logs show `--- PASS: TestDecryptMatchesTypeScript` and the reset DB tests running.
- Risks: none. Do this before WEB-006 and WEB-002, so their DB tests run in CI.

#### INF-005: Worker image: no init process, poor layer caching, bloated context, no healthcheck
- Severity: Medium. Status: Confirmed from code (no Docker daemon to build it). Zombie Chrome helpers are Suspected;
  settle it by killing renderers in a running container and checking `ps -o stat`.
- Effort: M
- Files: `infra/Dockerfile.worker`, `.dockerignore`.
- Problem:
  - `CMD node_modules/.bin/tsx src/main.ts` makes tsx's launcher PID 1, and it spawns a second node. Neither reaps
    orphaned Chrome helpers.
  - `COPY . .` comes before `pnpm install`, so every source change reinstalls all dependencies.
  - `.dockerignore` misses `**/.venv` (81 MB here), `.turbo`, `apps/web` and `sdks`.
  - There is no `HEALTHCHECK`, although `/healthz` and curl exist.
  - The base image is pinned by tag only.
  - `pnpm --filter @repo/schema build` is unnecessary in the image.
- Fix: use `tini` as the entrypoint (`ENTRYPOINT ["/usr/bin/tini","--"]`) and run `node --import tsx src/main.ts`.
  Copy the lockfile, the workspace file and the package.json files first, run `pnpm install --frozen-lockfile`, then
  copy the sources. Extend `.dockerignore`. Add `HEALTHCHECK CMD curl -fsS localhost:8081/healthz || exit 1`. Pin the
  base image by digest.
- Acceptance: two `docker build`s with one source edit in between reuse the install layer. `docker stop` exits within
  the grace period with the worker's shutdown log line. `docker inspect` shows a health status.
- Risks: do this after WRK-004 (same file).

#### INF-006: Workflows pin third-party actions by tag in the job that gets production secrets
- Severity: Medium. Status: Confirmed. The tags exist upstream but can be moved.
- Effort: S
- Files: `.github/workflows/demo-reset.yml`, `.github/workflows/ci.yml`.
- Problem: `pnpm/action-setup@v6`, `actions/setup-node@v7` and the others run in the job whose later step receives
  `DATABASE_URL_UNPOOLED` and the R2 write keys. A hijacked tag can plant a PATH shim that reads them. The reset job
  also has no `timeout-minutes` and no `concurrency`.
- Fix: pin every `uses:` by full commit SHA with a `# vX.Y.Z` comment, and let Dependabot (`.github/dependabot.yml`,
  `github-actions` ecosystem) keep them current. Add `timeout-minutes: 10` and
  `concurrency: { group: demo-reset, cancel-in-progress: false }`, and optionally a protected GitHub Environment for
  the secrets.
- Acceptance: `grep -E 'uses: [^ ]+@[0-9a-f]{40}' .github/workflows/*.yml` matches every `uses:` line.
- Risks: none.

### Low

#### API-013: HTML escaping can push a valid job past the 8 MiB NATS limit (500 instead of 400)
- Status: Confirmed. `json.Marshal` of an html field made of 2 Mi `<` characters is 12.6 MB, because `<` becomes
  `<`. The schema allows 2,097,152 characters, and both `MaxPayload` and the worker's `MAX_BODY_BYTES` are 8 MiB.
- Effort: S. Files: `apps/api/internal/jobs/queue.go:69-72,149-160` (`Submit`), `apps/api/internal/jobs/worker_client.go:27`.
- Problem: valid input gets `internal_error` "publish job", or the worker answers "The job is too large.".
- Fix: marshal with `json.NewEncoder(&buf)` plus `SetEscapeHTML(false)` in `Submit` and `HTTPRenderer.Render`. Reject an
  encoded job larger than `MaxPayload` with `invalid_options` ("html is too large").
- Acceptance: in `internal/jobs/queue_test.go`, add `TestLargeHTMLJobFitsPayload` (2 Mi `<` publishes and round-trips).
  Command: `go test ./internal/jobs`.

#### API-014: The HTTP server has no read or idle timeout; a slow drain exits 1
- Status: Confirmed from code. Effort: S. Files: `apps/api/cmd/api/main.go:188,198-211`.
- Problem:
  - With only `ReadHeaderTimeout` set, a client can trickle a 6 MiB body or hold idle keep-alive connections forever.
  - `srv.Shutdown` returns `context deadline exceeded` whenever a render outlives the 15 s budget, and `run` returns
    that, so a normal SIGTERM logs `fatal` and exits 1.
  - `api.Wait` shares the budget that is already spent.
- Fix: `ReadTimeout: 30s` and `IdleTimeout: 120s`. Treat `DeadlineExceeded` from `Shutdown` as a warning. Give each
  shutdown stage its own budget (see API-003).
- Acceptance: manual. SIGTERM during a 20 s render exits 0, and the log shows a warning.

#### API-015: Using up the quota also refuses cache hits
- Status: Confirmed from code. The `QuotaLeft` check comes before the cache lookup in `take`. Effort: S. Files: `apps/api/internal/server/take.go:115-131`.
- Problem: the PRD says cache hits never consume quota, yet a user at quota cannot fetch an already-cached render. A
  signed `<img>` URL breaks on every page view.
- Fix: move the quota check to just before the singleflight (after a cache miss), returning a sentinel mapped to
  `quota_exceeded`. Confirm with the owner first (section 6).
- Acceptance: in `server_test.go`, add `TestCacheHitServedWhenQuotaUsedUp`. Command: `go test ./internal/server`.

#### API-016: Metric route names are unbounded; the cache metric disagrees with `X-Cache`
- Status: Confirmed from code. Effort: S. Files: `apps/api/internal/telemetry/middleware.go:187-193` (`routeOf`), `apps/api/internal/server/take.go:251-258`.
- Problem: every 404 path becomes a new `route` attribute and span name, so scanners create unbounded metric
  cardinality. Singleflight followers and `cache=false` requests are recorded as cache misses while answering
  `X-Cache: HIT`.
- Fix: use `r.Pattern` after routing, or `"other"` for unmatched paths. Record the cache metric from the final `cached`
  value, and skip it when `cache=false`. Check the queries in `infra/grafana/dashboard.json`.
- Acceptance: a telemetry test that `/random/123` yields route `other`. Command: `go test ./internal/telemetry`.

#### API-017: Resume runs jobs of revoked keys; one DB error at startup fails every resumed job
- Status: Confirmed from code. Effort: S. Files: `apps/api/cmd/api/main.go:105-118` (`keyByID`, which doesn't check `revoked_at`), `apps/api/internal/server/async.go:212-218`.
- Fix: fail jobs of revoked keys with `invalid_access_key`. On errors other than `ErrNotFound`, leave the job queued
  and retry with a backoff.
- Acceptance: a server test with a `KeyByID` that fails once and then succeeds; the job completes.

#### API-018: After a restart, JetStream redelivers jobs nobody waits for
- Status: Suspected. Settle it by restarting the API while more than `WORKER_CONCURRENCY` jobs are queued, then watch
  the worker logs for renders with no API waiter. Effort: M. Files: `apps/api/internal/jobs/queue.go:101-107,137-206`.
- Problem: waiters live in memory. Messages still in the stream after a restart get rendered with no waiter. Async
  jobs are re-submitted by `Resume` under a new message, so they can render twice. JetStream durability adds no value
  today; the `jobs` table is the real resume mechanism.
- Fix: purge `RENDER_JOBS` on startup before `Resume`, or drop a message in `process` when `waiters[job.ID]` is
  missing (check this before dispatch). Update the PRD "Job pipeline".
- Acceptance: a queue test that publishes a job with no waiter and asserts the renderer is not called.

#### API-019: `delay=NaN` (or `Inf`) returns 500 instead of 400
- Status: Confirmed. `FromQuery({delay:"NaN"})` returns `*json.UnsupportedValueError`, and `take` answers 500 with an
  error-level log. Effort: S. Files: `apps/api/internal/options/options.go:148-166` (`coerce`, `validate`).
- Fix: keep the raw string unless `!math.IsNaN(n) && !math.IsInf(n, 0)`.
- Acceptance: in `options_test.go`, add `TestNonFiniteNumbersAreInvalid` (NaN, Inf and -Infinity give a `*ValidationError`
  on `delay`). Command: `go test ./internal/options`.

#### PKG-007: The TS `coerceQuery` is dead code and disagrees with Go
- Status: Confirmed. It is only referenced by its own test. It differs from Go on `0x200` (TS 512, Go invalid),
  `" 5 "` (TS 5, Go invalid) and `NaN`. Effort: S. Files: `packages/schema/src/render-options.ts:226-282`.
- Fix: delete `coerceQuery`, `FIELD_KINDS`, `kindOf` and their tests. If it is to be kept for a future caller, add a
  shared `testdata/query-coercion.json` run by both, and adopt Go's rule: decimal only, no whitespace.
- Acceptance: `pnpm typecheck && pnpm --filter @repo/schema test`.

#### PKG-008: Node `decrypt` accepts truncated GCM tags and base64url keys; Go is strict
- Status: Confirmed. On Node 22, a 4-byte tag decrypted successfully, and a base64url key decoded to 32 bytes where Go
  errors. Effort: S. Files: `packages/db/src/crypto.ts:8-35`, `apps/api/internal/auth/crypto.go:13-42`.
- Fix: `createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })`. Assert `iv.length === 12` and
  `tag.length === 16`. Require the key to match `/^[A-Za-z0-9+/]{43}=$/`. Mirror the iv and tag length checks in Go.
  Optionally add `testdata/crypto-vectors.json` read by both.
- Acceptance: `crypto.test.ts` `rejects short tags` and `rejects base64url keys`, plus matching Go cases. Commands:
  `pnpm --filter @repo/db test`, `go test ./internal/auth`.

#### PKG-009: The webhook signature format has no shared vectors
- Status: Confirmed. Each of Go, Node and Python rebuilds `t=…,v1=…` in its own tests. Effort: S. Files: `testdata/gen-signing-vectors.mjs`, `packages/sdk-node/src/sdk.test.ts`, `sdks/python/tests/test_signing.py`, `apps/api/internal/webhook/webhook_test.go`.
- Fix: add `webhook_vectors: [{secret, t, body, header}]` to `signing-vectors.json`, generated independently. Assert
  that Go `Sign` equals `header`, and that Node and Python verify it with `now=t`.
- Acceptance: `go test ./internal/webhook`, `pnpm --filter @repo/sdk-node test`, `uv run pytest`. The existing URL
  vectors must stay unchanged.

#### PKG-010: The SDKs' `take`/`takeJson` accept `async: true` and return the 202 body under the wrong type
- Status: Confirmed from code. Effort: S. Files: `packages/sdk-node/src/index.ts:74-84`, `sdks/python/src/screenshot_api/client.py:126-130,175-179`.
- Fix: force `async: false` and drop `webhook_url` in `take` and `takeJson`. In TS, `Omit` those keys from the
  parameter type.
- Acceptance: a test in `sdk.test.ts` and in `test_client.py` that the request body has `async:false`.

#### PKG-011: MCP makes two API calls per tool call, and HTTP mode binds all interfaces
- Status: Confirmed from code. Effort: S. Files: `packages/mcp/src/server.ts:55-60` (`shoot`: `takeJson`, then `take`), `packages/mcp/src/http.ts:16-38`, `packages/mcp/src/bin.ts:15-18`.
- Problem: each screenshot counts twice against `rate_per_minute`. A 429 on the second call fails the tool after the
  render succeeded. The HTTP server listens on 0.0.0.0, although the log says localhost, and has no DNS-rebinding
  protection.
- Fix: add `download(url)` to `ScreenshotClient` (a plain fetch of the presigned URL) and use `takeJson` followed by
  `download`. Listen on `process.env.HOST ?? '127.0.0.1'` and pass `enableDnsRebindingProtection` and `allowedHosts`.
- Acceptance: in `mcp.test.ts`, assert one API call per tool call. Command: `pnpm --filter @repo/mcp test`.

#### PKG-012: Limits are duplicated in MCP; some bounds are untested; the "bytes" limits count characters
- Status: Confirmed from code. Effort: S. Files: `packages/mcp/src/server.ts` (`html.max(2_000_000)` against the schema's 2,097,152; `viewport_height` and `delay` bounds copied by hand), `packages/schema/src/render-options.test.ts`, `LIMITS.maxInjectBytes`.
- Fix: import `LIMITS` and the field schemas in MCP (`RenderOptionsObject.shape.x`). Add bound rows for `cache_ttl`,
  `html`, `markdown`, the headers count, `user_agent` and `storage_path`. Rename the limit to `maxInjectChars`, or add
  a byte check.
- Acceptance: `pnpm --filter @repo/schema test && pnpm --filter @repo/mcp test`.

#### CTR-002: The webhook failure payload has no message, and the payload isn't documented
- Status: Confirmed from code. Effort: S. Files: `apps/api/internal/webhook/webhook.go:139-162`, `apps/api/internal/server/async.go:20-27` (`failureMessages`), `apps/web/src/app/docs/page.tsx:111-121`.
- Problem: `job.failed` sends `error: {code}` only, while `GET /v1/jobs/{id}` sends `{code, message}`. Neither the docs
  page nor the PRD lists the payload fields.
- Fix: move `failureMessages` to a shared helper, used by both. Document the payload on `/docs`.
- Acceptance: a `webhook_test.go` assertion that `error.message` is present.

#### CTR-003: Dashboard error and latency figures mean something different from the API's
- Status: Confirmed from code. Effort: S. Files: `apps/web/src/server/routers/overview.ts:33-57`, `apps/api/internal/server/record.go:22-60`.
- Problem: the dashboard counts every status ≥ 400 as an error, including rate limits and validation errors, while Go's
  `failures` counts only render errors. Async 202s, with a tiny duration, pull p50 and p95 down.
- Fix: exclude `status = 202` from the percentiles. Label the chart "4xx/5xx responses" and the counter "failed renders".
- Acceptance: a router test with fixture rows (202, 400, 200) asserting that p50 ignores 202.

#### WRK-009: Browser lifecycle: no eager relaunch after a crash, `stop()` races `launch()`
- Status: Confirmed from code. Effort: S. Files: `apps/worker/src/engines/chromium.ts:58-86`.
- Problem: after Chromium dies, `/healthz` stays 503 until a job arrives. If health gates routing, the worker never
  recovers. A `stop()` during a relaunch leaks a browser.
- Fix: in the `disconnected` handler, relaunch with a backoff. In `stop()`, set `stopped`, await `launching`, and make
  `launch()` refuse once stopped.
- Acceptance: in `engines/chromium.test.ts`, add `relaunches by itself after the browser process is killed` and
  `stop during launch closes the new browser`.

#### WRK-010: `settle`: the font wait ignores the budget; the loop spins on a closed page
- Status: Confirmed from code. There is no infinite loop. Effort: S. Files: `apps/worker/src/capture/settle.ts:116-151`.
- Fix: use `min(FONTS_MS, left())` for the font wait, and break when `page.isClosed()` or after N consecutive
  evaluation failures. Document the skip threshold (budget under about 5.5 s) in HANDOFF.
- Acceptance: a new CHROME_PATH-gated `capture/settle.test.ts` with `returns quickly when the page closes mid-settle`
  and `respects a small budget`.

#### WRK-011: Redundant popup route and duplicate header injection
- Status: Confirmed from code. Effort: S. Files: `apps/worker/src/capture/index.ts:247-250`, `apps/worker/src/capture/context-options.ts:18`.
- Problem: `context.route` already covers popups. The `void p.route(...)` can reject unhandled when the context
  closes. Headers are set twice: through `extraHTTPHeaders` and `outgoingHeaders`.
- Fix: drop the per-popup route (WRK-001 closes popups anyway) and `extraHTTPHeaders`.
- Acceptance: the existing features tests and the WRK-001 popup tests pass.

#### WEB-007: A session DB lookup per tRPC call, sequential overview queries, and unconditional polling
- Status: Confirmed from code. Effort: S. Files: `apps/web/src/server/auth.ts:10-17`, `apps/web/src/server/trpc.ts:6-9`, `apps/web/src/server/routers/overview.ts:8-64`, `apps/web/src/app/app/jobs/page.tsx:14`.
- Problem: over `neon-http`, the overview costs six sequential round trips. An open jobs tab polls every 5 s even when
  nothing is running, which keeps Neon awake.
- Fix:
  - Enable `session.cookieCache` (`maxAge: 60`), and document the revocation lag.
  - `Promise.all` the independent overview queries.
  - Poll jobs only while some job is `queued` or `running`.
- Acceptance: a unit test for the extracted `refetchInterval` predicate (`lib/jobs.test.ts`).

#### WEB-008: Playground errors leak the internal API URL; unvetted params are passed through
- Status: Confirmed from code. Effort: S. Files: `apps/web/src/server/routers/playground.ts:11-13,51-56`.
- Problem: the BAD_GATEWAY message includes `env.apiUrl` and the raw fetch error. `async`, `webhook_url` and `storage`
  pass through, and the UI doesn't expect them. There is no SSRF: the host is fixed.
- Fix: log the details server-side and return "The render API is unreachable". Strip or reject `async`, `webhook_url`,
  `response_type` and `storage`.
- Acceptance: in `playground.test.ts`, add `render strips async and webhook_url` and `unreachable API error hides the URL`.

#### WEB-009: The overview chart drops empty days
- Status: Confirmed from code. Effort: S. Files: `apps/web/src/server/routers/overview.ts:33-43`, `apps/web/src/app/app/page.tsx:85-105`.
- Fix: fill the days with `generate_series` or a TS `fillDays(rows, today)`, using one lower bound for `since`. Add an
  `sr-only` table of the values for screen readers.
- Acceptance: a `fillDays` unit test in `apps/web/src/lib/format.test.ts`.

#### WEB-010: Host filter: LIKE wildcards are unescaped, and there is a query per keystroke
- Status: Confirmed from code. Effort: S. Files: `apps/web/src/server/routers/requests.ts:25`, `apps/web/src/app/app/requests/page.tsx:71-80`.
- Fix: escape `\`, `%` and `_`. Debounce the input by 300 ms and use `placeholderData: keepPreviousData`.
- Acceptance: in `requests.test.ts` (WEB-002), add `host filter treats _ literally`.

#### WEB-011: No per-user limit on API keys or storage targets
- Status: Confirmed from code. Effort: S. Files: `apps/web/src/server/routers/keys.ts:30-46`, `apps/web/src/server/routers/storage.ts:32-51`.
- Fix: count the existing rows before inserting, and throw `PRECONDITION_FAILED` above `MAX_KEYS_PER_USER` (default 10)
  or `MAX_STORAGE_TARGETS_PER_USER` (default 5). Add both to `.env.example`.
- Acceptance: in `authz.test.ts` (WEB-006), add `create fails after the limit`.

#### WEB-012: better-auth config drift
- Status: Suspected. Settle it by signing in on a Vercel preview URL. Effort: S. Files: `apps/web/src/server/auth.ts:12-13`, `.env.example:17`.
- Problem: `baseURL: env.appUrl` makes `BETTER_AUTH_URL` dead config. `trustedOrigins` covers only `baseURL`, so preview
  domains fail the origin check. The in-memory rate limiter is per serverless instance.
- Fix: read `BETTER_AUTH_URL` or remove it. Add a `TRUSTED_ORIGINS` env var. Consider `rateLimit.storage: 'database'`,
  which needs the table in `packages/db`.
- Acceptance: a manual sign-in on a preview deployment.

#### INF-007: `pnpm local` leaves the Go API running after another child exits
- Status: Confirmed. Killing `go run` leaves the built binary running. Effort: S. Files: `scripts/local.mjs`.
- Fix: on POSIX, spawn with `detached: true` and kill the process group (`process.kill(-pid, 'SIGTERM')`), or
  `go build` first and spawn the binary.
- Acceptance: manual. Start with an invalid `CHROME_PATH`; after the exit, `lsof -i :8080` is empty.

#### INF-008: CI golden tests run on the runner's Google Chrome, not the build the fixtures came from
- Status: Suspected. Settle it from CI history across runner-image bumps. Effort: S. Files: `.github/workflows/ci.yml` (`CHROME_PATH`), `apps/worker/src/golden.test.ts:25`.
- Fix: install the same pinned `chrome-headless-shell` as the Dockerfile (WRK-004) in CI, cache it, point `CHROME_PATH`
  at it, and regenerate the fixtures once. Review them by eye.
- Acceptance: CI prints the Chrome version, and it matches the Dockerfile `ARG`.

#### INF-009: Unused root runtime deps `@neon/config`, `@neon/env` and `neon.ts`
- Status: Confirmed. Supply chain checked without executing anything: the packages are published by Neon (repo
  `neondatabase/neon-pkgs`), the integrity hashes match, and there are no install scripts. Only `neon.ts` imports
  `@neon/config`; `@neon/env` is imported nowhere. Effort: S. Files: `package.json:24-28`, `neon.ts`.
- Fix: remove both and `neon.ts`. Or move them to `devDependencies` with exact versions and document `neon.ts` in
  `docs/LOCAL.md` (it sets a 7-day expiry on Neon branches). Ask the owner which.
- Acceptance: `pnpm install --frozen-lockfile && pnpm lint && pnpm typecheck`.

#### INF-010: `.env.example` is incomplete; `R2_USE_SSL` is dead
- Status: Confirmed. Effort: S. Files: `.env.example`, `apps/api/internal/config/config.go:58`.
- Fix:
  - Add `PORT`, `WORKER_PORT`, `R2_REGION`, `CACHE_TTL_SECONDS`, `PRESIGN_TTL_SECONDS`, `KEY_CACHE_TTL_SECONDS`,
    `SCREENSHOT_ACCESS_KEY`, `SCREENSHOT_API_URL` and `TEST_DATABASE_URL`, plus the new variables from other tasks.
  - Drop `R2UseSSL`.
  - Replace the Fly/Flycast comments.
- Acceptance: every `os.Getenv`/`process.env` name in the code appears in `.env.example`. Optionally, a script checks
  this.

#### INF-011: API Dockerfile drift
- Status: Confirmed from code (not built). Effort: S. Files: `infra/Dockerfile.api`.
- Problem:
  - It refers to `docs/DEPLOY.md` and `fly.api.toml`, which don't exist.
  - `golang:1.24` plus `GOTOOLCHAIN=auto` downloads Go 1.27.4 on every uncached build.
  - `NATS_STORE_DIR` resolves to an ephemeral `/tmp/nats`.
  - There is no `EXPOSE`.
- Fix: `FROM golang:1.27.4` (by digest), `ENV NATS_STORE_DIR=/data/nats` with `VOLUME /data`, `EXPOSE 8080`, and fix
  the comments.
- Acceptance: `docker build -f infra/Dockerfile.api .` succeeds without toolchain download lines.

#### INF-012: docker-compose publishes Postgres and MinIO on all interfaces with default credentials
- Status: Confirmed. Effort: S. Files: `infra/docker-compose.yml`.
- Fix: bind to `127.0.0.1:` and pin the image digests.
- Acceptance: `docker compose -f infra/docker-compose.yml config` shows `host_ip: 127.0.0.1`.

#### INF-013: `session-start.sh` aborts every install if Postgres fails to start
- Status: Confirmed from code (`set -e` plus an unguarded `service postgresql start`). Effort: S. Files: `scripts/session-start.sh:24-28`.
- Fix: `service postgresql start || echo "postgres failed to start" >&2`, and warn when `pg_isready` still fails after
  the wait loop.
- Acceptance: a manual run with Postgres disabled still installs the dependencies.

#### DOC-001: Stale docs
- Status: Confirmed. Effort: S. Do it last, after the behaviour changes above.
- Fix each of these:
  - `docs/PRD.md`: the deployment sections still describe Fly and Flycast (lines 12, 30-31, 59, 132, 141, 160, 214-215,
    277-283, 296) and the repo layout lists `infra/fly.*.toml`. Add a banner or update them to the local-first /
    Oracle plan.
  - `docs/PRD.md`: "`docker compose up` runs the worker image" (compose has no worker). Logging with "pino" (the
    worker uses JSON `console.warn`). Worker metrics that don't exist. `test-vectors.json` (the file is
    `signing-vectors.json`). "WebSockets disabled" (WRK-002). "If `storage` is set the render is not cached in our
    bucket" (it is). "Durable in JetStream, `RENDER_EVENTS`, `inflight` KV, usage via NATS" (not built; see API-018).
    `api_keys.last_used_at` written by the API (it is never written).
  - Root `CLAUDE.md`, `docs/PRD.md` and `packages/schema/CLAUDE.md` claim an OpenAPI export. None is generated, and
    the schema CLAUDE.md says JSON Schema arrives "later" (it already exists).
  - `docs/HANDOFF.md`:
    - The status table and "Open items" 3-5 are stale (testdata and the worker Dockerfile exist, Obscura is
      cancelled).
    - "`apps/web` is CommonJS" (its package.json has `"type": "module"`).
    - "`/app/*` redirects to `/login`" (only at layout render).
    - "`timeout` can't change the image" (API-005).
    - "Node SDK zero runtime deps" (`@repo/schema` is under `dependencies`: move it to `devDependencies`).
  - `apps/worker/CLAUDE.md`: Flycast, "retries, semaphores" (there are none), "full page ≤ 16,384 px" (see WRK-005).
  - `apps/web/CLAUDE.md`: mentions `fly.dev`.
  - `packages/mcp/CLAUDE.md`: "downscaled" (PKG-006).
  - `README.md` lists `go test -race`, which CI doesn't run until INF-004.
  - ADR 0005 "Decision" step 2: add "superseded below".
  - `apps/worker/src/config.ts:20` and `apps/api/internal/jobs/worker_client.go:18`: Flycast comments.
  - The keys page shows a "Last used" column that is always "–". Hide it until the API writes `last_used_at`.
  - `/docs` omits `GET /v1/jobs/{id}`, `GET /v1/usage`, `response_type` behaviour and the storage workflow.
- Acceptance: `grep -rn -i 'flycast\|fly\.dev\|obscura\|openapi' --include=*.md --include=*.ts --include=*.go .` shows
  only historical, labelled mentions.

#### STR-001: Split the Go API's mixed files by responsibility
- Effort: M. Do it after the Batch 3 API tasks, so the refactor doesn't collide with fixes. Pure moves: no behaviour
  change.
- `internal/server/take.go` (348 lines) mixes auth, orchestration, cache/singleflight and response writing. Move into:
  - `auth.go`: `authenticate`, plus `s.authed(handler)`, which also applies `Limits.Allow`. Today `take`, `getJob` and
    `getUsage` each repeat that preamble.
  - `render.go`: `render`, `objectKeyFor`, `extensions`, a `fresh(info, opts)` cache decision, and the singleflight.
  - `respond.go`: `respond`, plus `writeJSON`, `writeError` and `writeErrorAfter`, moved from `server.go`.
  - `take.go`: keeps only `takeGET`, `takePOST` and `take`.
- `internal/server/async.go` mixes the job runner, two handlers and usage. Move into:
  - `jobs_runner.go`: `accept`, `runAsync`, `finishAsync`, `acquireSlot`, `Resume`, `Wait`.
  - `jobs_handler.go`: `getJob`, plus `failureMessages` (shared with CTR-002).
  - `usage.go`: `getUsage`.
- `cmd/api/main.go`:
  - DB adapters written as closures (`assemble`, the key loader, `keyByID`, the webhook resolver) move to
    `internal/auth/pgloader.go` (`type PGKeys struct{Q db.Querier; EncryptionKey string}` with `ByAccessKey`, `ByID`)
    and `async.PGStore.JobWithKey`.
  - Shutdown sequencing moves to `cmd/api/lifecycle.go`.
- Drop `server.New` (used only by tests) in favour of `NewAPI`.
- Acceptance: `cd apps/api && gofmt -l . && go vet ./... && go test -race ./...`, with no test logic changed beyond
  imports and constructors.

#### STR-002: Split the worker's mixed files by responsibility
- Effort: M. After WRK-001..011. Pure moves.
- `capture/index.ts` (302 lines) becomes:
  - `capture/navigate.ts`: `CaptureState`, `load`, `gotoFollowingRedirects`, `navigationMessage`, `MAX_REDIRECTS`.
  - `capture/network.ts`: `installGuard(context, page, deps, state)` with `enforce`, `abortRoute`, `outgoingHeaders`,
    `toFulfillHeaders`, `HOP_BY_HOP`, `safeFrame`, `isMainDocument`.
  - `capture/cookies.ts`: `toCookies`.
  - `capture/index.ts`: orchestration and timings only.
  - `isTimeout`, duplicated in `index.ts:25` and `page-control.ts:14`, moves to `errors.ts`.
- `engines/chromium.ts` becomes:
  - `engines/chromium-process.ts`: launch, relaunch and stop.
  - `engines/blockers.ts`: the Ghostery list cache.
  - `chromium.ts`: `render()`.
- `server.ts` becomes:
  - `http-util.ts`: `authorized`, `send`, `fail`, `readBody`.
  - `render-handler.ts`: capacity, deadline, the timeout→`RenderError` mapping, upload, telemetry, drain.
  - `server.ts`: routing only.
- Acceptance: `pnpm lint && pnpm typecheck && CHROME_PATH=… pnpm --filter @repo/worker test`.

#### STR-003: Split the playground and overview UI; remove duplication and dead code in the web app
- Effort: M. After the Batch 2 web tasks.
- `app/app/playground/playground-view.tsx` (328 lines) becomes:
  - `preview.tsx` (type inferred from the router)
  - `options-panel.tsx` (`OptionInput`/`OptionSwitch` components replace the `text()`/`flag()` closures)
  - `code-snippets-card.tsx`
  - `signed-url-card.tsx`
  - `use-playground-render.ts` (run and compare, with one mutation per side; today `render.isPending` tracks only the
    last of two concurrent calls)
- `server/routers/playground.ts`: move `pickKey` to `server/keys.ts`, and export `type Db` from `server/db.ts` to
  replace `Parameters<Parameters<typeof protectedProcedure.query>[0]>[0]['ctx']['db']`. Move the upstream call to
  `server/api-client.ts`.
- `app/app/page.tsx` → `_components/stat-card.tsx`, `_components/requests-chart.tsx`,
  `_components/recent-requests.tsx`.
- Duplication:
  - Status and cache badges are repeated in the overview and requests pages → `components/request-status.tsx`.
  - The native `<select>` with a copied class string appears in four places → a `NativeSelect` in `packages/ui`, or
    the shadcn Select.
  - Keys create uses `useState`, while the other forms use react-hook-form + Zod; move it to RHF and share the `name`
    schema.
- Dead code to delete:
  - `snippets.ts` `queryString` (unused)
  - `nodeSnippet`'s `Bun.write` string replace
  - `usePlayground.reset` and `keyChoice.keyId` (unused)
  - `server/sign.ts` and `sign.test.ts` (a re-export, plus a duplicate of the SDK's vector test)
  - the single-argument `and()` in `jobs.ts:25`
- Acceptance: `pnpm lint && pnpm typecheck && pnpm --filter @repo/web test && pnpm --filter @repo/web build`.

## 5. Implementation plan

Lanes within a batch touch disjoint files and can run in parallel, one agent per lane. Inside a lane, do the tasks in
the order listed. Run each batch only after the previous one is merged. One commit per task, and run the task's
acceptance command before committing.

**Batch 1: crash, auth and contract fixes, plus CI so later tasks are tested**

| Lane | Tasks, in order | Main files |
| --- | --- | --- |
| 1A worker hardening | WRK-001 → WRK-003 → WRK-011 | `apps/worker/src/capture/index.ts`, `pinned-fetch.ts`, `context-options.ts`, `main.ts`, `config.ts`; `apps/api/internal/jobs/queue.go` (only the redispatch cap in WRK-001) |
| 1B request auth | API-001 | `apps/api/internal/server/take.go`, `server/async.go` (handlers only), `server_test.go`, `apps/web/src/app/docs/page.tsx`, README, PRD auth section, new ADR 0008 |
| 1C API lifecycle | API-002 → API-011 → API-003 → API-014 | `apps/api/internal/webhook/*`, `cmd/api/main.go`, `internal/limits/limits.go` (`Run` only), `internal/reqlog/reqlog.go` |
| 1D demo account | PKG-002 → WEB-003 | `packages/db/src/reset.ts`, `reset.test.ts`, `apps/web/src/server/routers/keys.ts`, `apps/web/src/server/auth.ts` |
| 1E option contract | PKG-001 → API-019 → PKG-007 → PKG-012 → PKG-003 | `packages/schema/**`, `apps/api/internal/options/**`, `apps/api/internal/apierr/**` (regen), `apps/worker/src/server.ts` (invalid_options message only), `packages/mcp/src/server.ts` (limits only), `sdks/python/**` |
| 1F CI and turbo | INF-001 → INF-002 → INF-003 → INF-004 → INF-006 | `turbo.json`, `.github/workflows/*`, `apps/api/internal/auth/crypto_test.go` |

Lane 1E: PKG-001's Go change ("don't count a worker `invalid_options` as a usage failure") touches `take.go`, so it
moves to lane 2B to avoid colliding with 1B.

**Batch 2: SSRF egress, quota correctness, web fixes, clients**

| Lane | Tasks, in order | Main files |
| --- | --- | --- |
| 2A worker egress | WRK-002 → WRK-008 → WRK-004 → INF-005 → INF-008 | `apps/worker/src/egress-proxy.ts` (new), `browser.ts`, `capture/index.ts`, `infra/Dockerfile.worker`, `.dockerignore`, `ci.yml` (Chrome install) |
| 2B quota | API-006 → API-007 → API-010 → API-008 → API-015 (+ the PKG-001 Go accounting change) | `apps/api/internal/auth/period.go` (new), `cmd/api/main.go` (`assemble`), `internal/limits/limits.go`, `server/take.go`, `server/async.go`, `packages/db/src/period.ts` (new), `apps/web/src/server/routers/overview.ts` (period only), `testdata/period-cases.json` |
| 2C web playground | WEB-001 → WEB-004 → WEB-008 | `apps/web/src/server/routers/playground.ts`, `app/app/playground/*`, `lib/playground-store.ts`, `packages/schema` (`OPTION_DEFAULTS` export only) |
| 2D web data | WEB-002 → WEB-010 → WEB-006 → WEB-011 | `apps/web/src/server/routers/requests.ts`, `app/app/requests/page.tsx`, `routers/authz.test.ts` (new), `routers/keys.ts`, `routers/storage.ts` |
| 2E DB indexes | PKG-005 | `packages/db/src/schema.ts`, `packages/db/migrations/*` (generated), `apps/api/internal/db/*` (sqlc) |
| 2F clients | PKG-006 → PKG-011 → PKG-010 → PKG-009 | `packages/mcp/**`, `packages/sdk-node/**`, `sdks/python/src/**` (take only), `testdata/signing-vectors.json` + generator, `apps/api/internal/webhook/webhook_test.go` |
| 2G worker server | WRK-006 → WRK-007 | `apps/worker/src/server.ts`, `main.ts`, `storage.ts`, `server.test.ts` |

2B and 2C both touch `packages/schema` only if 2B needs it, which it doesn't. 2C adds an export there, so 2C owns
`packages/schema` in this batch.

**Batch 3: remaining Medium and Low**

| Lane | Tasks, in order | Main files |
| --- | --- | --- |
| 3A server | API-004 → API-012 → API-017 → CTR-002 | `apps/api/internal/server/{take,async}.go`, `internal/db/queries.sql` (+ sqlc), `webhook/webhook.go`, docs page (webhook section) |
| 3B contract and jobs | CTR-001 → API-005 → WRK-010 → API-013 → API-018 | `apps/api/internal/jobs/*`, `internal/options/options.go`, `packages/schema/src/job.ts`, `apps/worker/src/capture/{index,settle}.ts`, `apps/worker/src/server.test.ts`, `testdata/render-job.json` |
| 3C API edges | API-009 → API-016 → PKG-004 | `apps/api/internal/auth/keys.go`, `internal/telemetry/*`, `internal/netguard/*` |
| 3D worker capture | WRK-005 → WRK-009 | `apps/worker/src/capture/output.ts`, `engines/chromium.ts` |
| 3E web UX | WEB-005 → WEB-007 → WEB-009 → CTR-003 → WEB-012 | `apps/web/src/app/app/**` pages, `lib/trpc.tsx`, `components/query-state.tsx`, `server/auth.ts`, `routers/overview.ts`, `routers/jobs.ts` |
| 3F infra | INF-007 → INF-009 → INF-010 → INF-011 → INF-012 → INF-013 | `scripts/*`, root `package.json`, `neon.ts`, `.env.example`, `infra/Dockerfile.api`, `infra/docker-compose.yml` |
| 3G crypto | PKG-008 | `packages/db/src/crypto.ts`, `apps/api/internal/auth/crypto.go` |

**Batch 4: structure and docs (behaviour-neutral)**

STR-001, STR-002 and STR-003 run in parallel. Then DOC-001 runs alone, last, because it describes the final state.

After every batch: `pnpm lint && pnpm typecheck && pnpm test`, then
`cd apps/api && gofmt -l . && go vet ./... && go test -race ./...`, then
`cd sdks/python && uv run ruff check . && uv run pytest`, then `pnpm --filter @repo/web build`.

## 6. Decisions to revisit, and questions for the owner

Questions that block or shape a task:

1. **Request authentication (API-001).** Must unsigned `?access_key=` keep working for anyone (ScreenshotOne
   compatibility)? If yes, add the per-key `signed_only` flag. If no, take the recommended minimum: query keys need a
   signature, and header auth is unchanged. The PRD calls `access_key` "public" while also accepting it alone as a
   credential; pick one.
2. **Demo login model (WEB-003, PKG-002).** PRD open question: one shared demo login, or per-reviewer accounts? This
   decides how much account locking is needed.
3. **Custom headers scope (WRK-008).** Scope `headers` to the target origin by default? This changes behaviour against
   the current schema description.
4. **Quota and cache hits (API-015).** Should an account at quota still get cached renders? The PRD's metering rule
   suggests yes.
5. **New dependencies** that tasks would like: `hashicorp/golang-lru/v2` (API-009, optional), an explicit
   `@smithy/node-http-handler` (WRK-007; it is already transitive), and `@testing-library/react` (WEB-005).
6. **`@neon/config` / `neon.ts` (INF-009):** keep as tooling, or remove?
7. **Migration on Neon** after PKG-005: the owner runs `pnpm --filter @repo/db migrate` against Neon. Agents must not.

Decisions worth revisiting (not bugs today):

- **Embedded JetStream with in-memory waiters.** It adds a file store and complexity, but no durability (the `jobs`
  table is what resumes work). A channel-based dispatcher would do the same until pull-based workers exist. See
  API-018.
- **Key and plan cache with a 60 s TTL and no explicit invalidation.** Revocation takes up to a minute. Fine for the
  demo. A `LISTEN/NOTIFY` on `api_keys` or an internal invalidate endpoint would make it immediate, and would also fix
  the nightly-reset gap more directly than API-007.
- **Webhooks are signed with the key's `secret_key`.** Every webhook receiver therefore holds the secret that can mint
  signed render URLs. A separate per-key webhook secret (Stripe's `whsec_` style) limits the blast radius.
- **Buffering every subresource through Node** (ADR 0005 consequence) is the root of WRK-001's fragility and of WRK-003.
  The egress proxy from WRK-002 removes the need. Update ADR 0005 when it lands.
- **Markdown input passes raw HTML through `marked`,** so `<script>` runs. It is guarded the same way as html input,
  but users may expect sanitised markdown. Consider a no-scripts mode.
- **The worker runs via `tsx` in production.** A `tsc` build to `dist/` gives a smaller, single-process image. Worth an
  ADR line.
- **No `next build` or e2e in CI.** `next build` is cheap and catches server/client boundary errors that `tsc` misses.
  INF-004 suggests adding it.
- **The cache key keeps options that can't affect the output for the chosen format** (`image_quality` for png, `pdf_*`
  for images, `full_page` with `selector`). Normalising per format would raise the hit rate. Cosmetic.
- Documented and fine as is: one API instance (in-memory limits and queues), the MCP HTTP server as a separate
  process, Chromium-only (ADR 0007).

## 7. What was not reviewed or verified

- **Real infrastructure.** Nothing ran against Neon, R2, Vercel, a live Grafana or GitHub Actions. R2 metadata
  behaviour and presigned URLs were checked from minio-go and AWS SDK source only. Vercel's response limit (WEB-001)
  and preview origins (WEB-012) are inferred from Vercel's documented limits.
- **Docker.** Neither Dockerfile was built (no daemon). The sandbox inside Docker (WRK-004), tini/zombie behaviour
  (INF-005) and distroless `/tmp` were not tested.
- **The browser UI was not driven.** Accessibility was judged from markup. Stock shadcn components in `packages/ui`
  were not reviewed.
- **Ghostery internals.** Whether its match call reads `request.frame()` (relevant to WRK-001's fix) was not checked,
  and blocking was off in the popup repros.
- **Not exercised:**
  - SharedWorker egress (blob SharedWorker threw in headless Chrome)
  - JetStream redelivery after a restart (API-018)
  - real chrome-headless-shell vs the system Chrome
  - whether santhosh-tekuri's `uri` format rejects the malformed URLs (PKG-001 says how to decide)
- **Only skimmed:**
  - `apps/worker/src/telemetry.ts`, `doctor.ts`
  - `scripts/fake-s3.mjs`, `trace-waterfall.mjs`
  - `packages/config`
  - the generated sqlc code
  - the Grafana dashboard JSON beyond metric names
  - the OTel exporter configuration
- **Not measured:** index coverage for `ListPendingDeliveries` at realistic table sizes, and worker memory with
  `device_scale_factor=4` at 3840 px full-page.
