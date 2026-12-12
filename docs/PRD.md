# Screenshot API — PRD & Technical Design

Dec 7, 2026 · @Burak

> **Status note (2026-12-09).** This is the original spec; the code has moved on. Where they differ, trust `docs/HANDOFF.md` and the ADRs.
> - Hosting: Fly.io (and Flycast, `*.fly.dev`, `infra/fly.*.toml`) was dropped; the stack runs locally against Neon + R2, hosting later (e.g. Oracle Cloud). Read the deployment sections as historical.
> - Engines: Chromium only; Obscura was dropped (ADR 0007).
> - Contract: `packages/schema` emits JSON Schema (no OpenAPI document). The shared fixtures are `testdata/signing-vectors.json`, `ssrf-cases.json`, `option-cases.json` and `render-job.json`.
> - Job pipeline: jobs go through embedded NATS JetStream, but the `jobs` table is what survives restarts; there is no `RENDER_EVENTS` stream or `inflight` KV, and usage is batched in the API, not sent over NATS (ADR 0006, API-018).
> - A render requested with `storage` is also cached in our bucket. `api_keys.last_used_at` is not written yet. The worker logs JSON lines, not pino.
> - `docker compose` starts Postgres and MinIO only; the worker image is built separately (`infra/Dockerfile.worker`).

## Overview

A production-grade website screenshot API, modeled on ScreenshotOne, built as a portfolio demo for job applications. Developers send a URL, HTML or Markdown and get back a clean image or PDF, with ads, cookie banners and chat widgets removed.

**Goals**

- Show production engineering end to end: a public REST API, signed URLs, a job pipeline, object storage, caching, metering, webhooks, SDKs and an MCP server.
- Keep the demo free or nearly free to run (Vercel Hobby, Fly.io Free plan, Neon Free, R2 free tier).
- Keep the path to production a config and hosting change, not a rewrite.

**Non-goals for the demo**

- Public sign-up, billing and payment processing.
- Multi-step browser automation (login flows, 2FA, pagination).
- GIF/MP4 scroll videos and GPU rendering.
- SDKs beyond Node and Python.

## Users and demo constraints

The demo serves a handful of seeded accounts, and most traffic comes from building and testing. Design for 1–2 concurrent renders, but keep the production shape.

| Constraint | Consequence |
| --- | --- |
| Only seeded demo accounts can log in | Sign-up disabled in better-auth; a nightly reset clears keys, usage and renders |
| Low concurrency | One worker machine, 1–2 browser pages at a time; auto-stop when idle |
| No custom domain | Hosts are `*.vercel.app` and `*.fly.dev`; R2 bucket stays private and is served through presigned URLs |
| Free-tier budget | Neon kept off the hot path; Fly usage kept under the Free plan's monthly credit where possible |
| Production later | Every base URL, limit and host lives in env vars; queue and storage designs are production-shaped |

**Personas**

- **Reviewer** (recruiter or hiring engineer): logs in with demo credentials, uses the playground, copies a snippet, reads the request log.
- **Developer** (the owner): uses the API, SDKs and MCP server while building.

## Feature scope

The MVP covers clean captures, page control, the main output formats and async delivery. Video, GPU and extra SDKs wait.

| Area | MVP | Later |
| --- | --- | --- |
| Input | URL, HTML, Markdown | — |
| Output | PNG, JPEG, WebP, PDF; quality and image width options | GIF/MP4 scroll video |
| Clean capture | Ad, tracker, cookie-banner and chat-widget blocking; hide selectors | Custom blocklists per account |
| Capture target | Viewport, full page with lazy-load scrolling, single element by selector | Clip rectangle |
| Page control | Viewport size, device presets, device scale factor, dark mode, reduced motion, delay, wait for selector, click selector, inject CSS/JS, user agent, headers, cookies | Geolocation, timezone override |
| Engine | Chromium (`chrome-headless-shell`) only | Other engines behind the `RenderEngine` interface |
| Delivery | Sync binary response, 302 to presigned URL, async + webhook, upload to user's own S3/R2 | — |
| Caching | Cache by normalized options with TTL; cache hits are free | — |
| Auth | Access key header, signed GET URLs (HMAC-SHA256) | Key scopes, IP allowlists |
| Clients | Node SDK, Python SDK, MCP server (stdio + HTTP) | Go, PHP, Ruby SDKs |
| Dashboard | Login, API keys, playground, request log, usage, webhook log, settings | Teams, billing |

## Architecture

Three deployables and two managed data stores. The Go API is the only public entry point for renders; the worker has no public address and is woken by jobs arriving over Fly's private Flycast network.

&#91;embedded content: system architecture · 3 deployables, 2 data stores\]

The dashboard reads Neon directly for its own pages, but every render goes through the API, the same path SDK and MCP clients use.

## Tech stack and decisions

Go runs the API because it is light and I/O-bound; TypeScript runs the render worker because Playwright and the Ghostery blocker live there. One Zod schema package is the contract for everything.

| Layer | Choice | Why |
| --- | --- | --- |
| Dashboard + landing | Next.js (App Router) on Vercel | Server components, route handlers, free hosting |
| Styling | shadcn/ui on Base UI primitives, Tailwind v4 | Owned component source, accessible headless primitives, fastest path to a polished dashboard (ADR 0002) |
| Dashboard data | tRPC + @tanstack/react-query, Drizzle + Neon (`neon-http` driver) | Typed internal API; serverless-safe connections |
| Forms and state | react-hook-form + Zod; Zustand for playground builder state | Server state stays in React Query |
| Auth (dashboard) | better-auth, sign-up disabled | Seeded demo accounts only |
| Effect-TS | Render worker; optional in Next server code | Scopes close browser contexts, timeouts, retries, semaphores |
| Public API | Go (`net/http` or chi), pgx + sqlc | \~20–30 MB memory, `singleflight`, can embed NATS |
| Job transport | NATS JetStream, embedded in the Go process | No extra machine; durable async jobs; same design scales out later |
| Render worker | Node + TypeScript, Playwright, `@ghostery/adblocker-playwright` | Mature blocking engine, cosmetic filtering, request interception |
| Browser | `chrome-headless-shell` | Chromium fidelity: screenshot customers compare output with Chrome |
| Storage | Cloudflare R2, private bucket, presigned URLs | Free egress; works without a domain |
| Database | Neon Postgres; Drizzle owns migrations | Go reads the same tables through sqlc |
| Monorepo | pnpm workspaces + Turborepo; Go module and Python package inside | One repo for Claude Code |

**Contract rule:** `packages/schema` holds the render options in Zod. It exports JSON Schema (`z.toJSONSchema`) and an OpenAPI document. The Go API validates against the JSON Schema; the SDKs and the dashboard import the Zod types.

## Render engine

Chromium (`chrome-headless-shell`) is the only engine; it is what screenshot customers compare output with. Obscura was evaluated in Spike B and dropped (ADR 0007): there is no `engine` option. Rejected earlier: [Lightpanda](https://github.com/lightpanda-io/browser) has no graphical rendering engine, and [Kitesurf](https://github.com/cloudflare/kitesurf) is experimental.

The worker keeps a small `RenderEngine` interface (`start`, `render(job, guard)`, `healthy`, `stop`) so tests can fake the browser and another engine could be added later.

- One browser process, a new `BrowserContext` per job, closed by an Effect `Scope` finalizer; the browser is relaunched if it dies.
- Recycling after N jobs or an RSS threshold is not implemented yet.
- The playground's compare view renders the same options with and without the blockers, so a reviewer can see what clean capture removed.

## Public API design

One render endpoint accepts GET (query string, signable for `<img>` tags) and POST (JSON body for HTML, Markdown and long CSS/JS). Everything is versioned under `/v1`.

| Method + path | Purpose |
| --- | --- |
| `GET /v1/take` | Render from query params; `X-Access-Key` header, or a signed URL |
| `POST /v1/take` | Render from JSON body; `X-Access-Key` header |
| `GET /v1/jobs/{id}` | Async job status and result URL |
| `GET /v1/usage` | Current period usage and limits |
| `GET /healthz`, `GET /readyz` | Liveness and readiness |

**Core options** (full list lives in `packages/schema`): `url` | `html` | `markdown` (exactly one), `format`, `image_quality`, `viewport_width`, `viewport_height`, `device_scale_factor`, `device`, `full_page`, `selector`, `hide_selectors`, `block_ads`, `block_cookie_banners`, `block_chats`, `dark_mode`, `reduced_motion`, `delay`, `wait_for_selector`, `click_selector`, `styles`, `scripts`, `user_agent`, `headers`, `cookies`, `cache`, `cache_ttl`, `response_type` (`binary` | `json` | `redirect`), `async`, `webhook_url`, `storage` (user's S3/R2 target), `timeout`.

**Authentication**

- Each key pair = public `access_key` + private `secret_key`.
- Header auth: `X-Access-Key: <access_key>`. This is the only way to authenticate `POST /v1/take`, `GET /v1/jobs/{id}` and `GET /v1/usage`; they reject a `signature` parameter (ADR 0009).
- In the query string the `access_key` is public and authenticates only together with a valid `signature` (and `expires`, if present), on `GET /v1/take` only.
- Signed GET: `signature = hex(HMAC_SHA256(secret_key, canonical_query))`. Canonical query = all params except `signature`, keys sorted, RFC 3986 encoding, `&`-joined. Optional `expires` (unix seconds) is included in the signature.
- Shared `test-vectors.json` (inputs + expected canonical string + signature) runs in the Go, Node and Python test suites.

**Errors** — JSON body `{ "error": { "code", "message", "details"?, "request_id" } }`:

| HTTP | Codes |
| --- | --- |
| 400 | `invalid_options` |
| 401 / 403 | `missing_access_key`, `invalid_access_key`, `invalid_signature`, `signature_expired` |
| 422 | `navigation_failed`, `selector_not_found`, `blocked_destination` |
| 429 | `rate_limited`, `quota_exceeded` (with `Retry-After`) |
| 503 | `render_capacity_exceeded`, `render_timeout` (with `Retry-After`) |

**Metering rule:** only successful, non-cached renders count. A page that loads and returns HTTP 4xx/5xx still renders and counts; navigation failures and timeouts do not.

## Job pipeline

Every render, sync or async, becomes a job in NATS JetStream inside the Go API. For the demo the API pushes jobs to the worker over HTTP on a Flycast address, so Fly's proxy wakes a stopped worker. Production switches the worker to pull consumers without changing the job format.

**Request path (sync)**

1. Authenticate (cached key lookup), verify signature, validate options against the JSON Schema.
2. Rate-limit (token bucket per key, in memory) and check quota.
3. Compute the cache key. On a fresh hit, respond from R2 (stream or 302) and stop.
4. `singleflight` on the cache key so identical concurrent requests share one render.
5. Publish the job with a deadline (`now + timeout`) and wait for the result.
6. Dispatcher sends the job to the worker (`POST /render` over Flycast). Worker concurrency = 1–2; above that it returns 429 and the dispatcher retries until the deadline.
7. Worker renders, uploads to R2, returns `{ key, size, mime, timings }`.
8. API answers per `response_type`: stream bytes, JSON with a presigned URL, or 302 to the presigned URL.
9. Emit a usage event to NATS; a batcher writes usage and request-log rows to Neon every few seconds.

**Async path**

- `async=true` returns `202 { job_id }` at step 5. The job is durable in JetStream (ack, redelivery, `max_deliver = 3`).
- On completion the webhook dispatcher POSTs a signed payload to `webhook_url`, retrying with exponential backoff (1m, 5m, 30m, 2h). Each attempt is logged.
- Webhook signature header: `X-Signature: t=<unix>,v1=<hex HMAC_SHA256(secret, t + "." + body)>`; receivers reject timestamps older than 5 minutes.

**Deadlines and timeouts**

- Default render timeout 30 s, max 60 s. Workers drop jobs whose deadline has passed.
- Navigation, wait-for-selector and screenshot steps each have their own timeout inside the overall deadline.

**JetStream setup (demo)**

- Streams: `RENDER_JOBS` (work-queue retention), `RENDER_EVENTS` (completed/failed, 24 h retention).
- Storage on a 1 GB Fly volume attached to the API machine.
- KV bucket `inflight` for cross-instance dedupe later; in-process `singleflight` is enough for one API instance.

## Storage and caching

Every render lands in a private R2 bucket, and that object doubles as the cache entry. Clients receive short-lived presigned URLs, so no public bucket or custom domain is needed. Cloudflare's [r2.dev development URL](https://developers.cloudflare.com/r2/platform/limits/) is rate-limited and meant for non-production traffic, so the demo avoids it.

- **Object key:** `renders/{account_id}/{cache_key}.{ext}`.
- **Cache key:** `sha256(canonical JSON of normalized options)`. Normalization sorts keys, drops defaults and excludes non-visual options (`cache`, `cache_ttl`, `response_type`, `async`, `webhook_url`, `signature`, `expires`).
- **Freshness:** object metadata stores `created_at` and `ttl`; a hit is fresh when `now < created_at + ttl`. Default TTL 1 day, max 30 days.
- **Lookup:** `HeadObject` before rendering. A Class B operation, well within the free 10M/month.
- **Presigned URLs:** 15-minute expiry by default, signed with R2's S3-compatible SigV4.
- **Lifecycle rule:** delete `renders/` objects after 7 days to stay under the 10 GB free storage.
- **User storage upload:** if `storage` is set, the worker uploads to the user's bucket with their credentials (encrypted at rest) and returns that location; the render is not cached in our bucket.
- **Production later:** a custom domain on the bucket enables Cloudflare caching, and cache hits can 302 to a public CDN URL.

## Data model

Drizzle defines and migrates every table in `packages/db`; better-auth's tables are generated into the same schema. Go reads them through sqlc generated from the migration SQL.

| Table | Key columns | Written by |
| --- | --- | --- |
| `user`, `session`, `account`, `verification` | better-auth defaults | Dashboard |
| `api_keys` | `id`, `user_id`, `name`, `access_key` (unique), `secret_key_enc`, `secret_key_last4`, `created_at`, `revoked_at`, `last_used_at` | Dashboard (create/revoke), API (`last_used_at`, batched) |
| `plans` | `id`, `name`, `monthly_quota`, `rate_per_minute`, `max_concurrency`, `features` (jsonb) | Seed |
| `subscriptions` | `user_id`, `plan_id`, `period_start`, `period_end` | Seed |
| `usage_counters` | `user_id`, `period_start`, `renders`, `cache_hits`, `failures` | API batcher (upsert) |
| `requests` | `id`, `user_id`, `api_key_id`, `created_at`, `source` (url/html/markdown), `target_host`, `format`, `status`, `error_code`, `cache_hit`, `duration_ms`, `bytes`, `object_key` | API batcher |
| `jobs` | `id`, `user_id`, `status`, `options` (jsonb), `result_key`, `error_code`, `webhook_url`, `created_at`, `finished_at` | API (async jobs only) |
| `webhook_deliveries` | `id`, `job_id`, `attempt`, `status_code`, `response_ms`, `error`, `created_at`, `next_attempt_at` | Webhook dispatcher |
| `storage_targets` | `id`, `user_id`, `kind` (s3/r2), `endpoint`, `bucket`, `region`, `credentials_enc` | Dashboard |

- `secret_key_enc` and `credentials_enc` use AES-256-GCM with a key from `ENCRYPTION_KEY`. The secret is shown in full once at creation.
- `requests` keeps 30 days; the nightly demo reset truncates demo accounts' rows.
- Indexes: `api_keys(access_key)`, `requests(user_id, created_at desc)`, `jobs(user_id, created_at desc)`.

## Security

SSRF is the top risk: users choose the URL and the browser runs inside our network. The guard runs in the worker on every request the page makes, not only the first URL.

**SSRF guard (worker)**

- Intercept all requests with Playwright `route('**/*')`; service workers are blocked. WebSockets, prefetch and WebRTC never reach `route()`, so every context also sends its traffic through a per-job egress proxy that dials only guard-vetted addresses (ADR 0008).
- Allow only `http:` and `https:` (plus `data:` and `blob:` for subresources). Block `file:`, `chrome:`, `view-source:`, `ftp:`.
- Resolve the hostname and block if any resolved address is private, loopback, link-local, multicast or reserved: `10/8`, `172.16/12`, `192.168/16`, `127/8`, `169.254/16`, `100.64/10`, `0/8`, `::1`, `fc00::/7` (includes Fly's `fdaa::/16`), `fe80::/10`.
- Pin the resolved IP for the request so a second DNS answer cannot rebind it.
- Re-check every redirect hop. Cap redirects at 10.
- Apply the same guard to `html` and `markdown` input, since injected markup can fetch internal addresses.
- Return `422 blocked_destination` without revealing internal details.
- Test suite: localhost, decimal and hex IPs (`2130706433`, `0x7f000001`), IPv6-mapped IPv4, redirects to private IPs, DNS names resolving to private IPs.

**Keys and secrets**

- API secret keys are encrypted (AES-256-GCM), never hashed, because HMAC verification needs the raw secret. Compare signatures in constant time.
- Service-to-service: the Go API calls the worker with a shared bearer token over Fly's private network; the worker has no public IP.
- Secrets live in Fly secrets and Vercel env vars, never in the repo.

**Browser isolation**

- Run Chromium as a non-root user and try to keep its sandbox enabled (Fly machines are VMs).
- One `BrowserContext` per job, closed in an Effect `Scope` finalizer; no state shared between jobs.
- Limits: 60 s max job, 25 MB max output, max viewport 3840×2160, full-page height capped at 16,384 px, injected JS/CSS capped at 100 KB.

**Demo-specific**

- Sign-up disabled; seeded accounts only; per-account rate limit and monthly quota still enforced.
- Abuse tooling (email verification, sign-up limits, domain blocklists) is deferred to production.

## Dashboard

The playground is the centerpiece: reviewers build a render with a form, see the result, and copy the exact request as curl, Node or Python. All dashboard calls to the render API go server-side (tRPC or a route handler) with the user's key, so there are no CORS or cross-site cookie issues between `vercel.app` and `fly.dev`.

| Page | Contents |
| --- | --- |
| Landing `/` | Hero with a live example render, features, code sample, "Log in to demo" |
| Docs `/docs` | Option reference generated from `packages/schema`, auth and signing guide, SDK and MCP setup |
| Login `/login` | better-auth email + password; demo credentials hint |
| Overview `/app` | Usage this period vs quota, renders per day, cache hit rate, p50/p95 render time, recent requests |
| Playground `/app/playground` | Option builder (Zustand store), side-by-side compare (blocking on/off), preview, timings, code snippets, signed URL generator |
| API keys `/app/keys` | Create (secret shown once), rename, revoke, last used |
| Requests `/app/requests` | Filterable log: time, target host, options, status, cache hit, duration; open result |
| Jobs and webhooks `/app/jobs` | Async jobs and every webhook delivery attempt |
| Storage `/app/storage` | Connect a user S3/R2 bucket, test the connection |
| Settings `/app/settings` | Profile, password, danger zone |

**UI build rules**

- shadcn/ui components (Base UI flavour, `base-nova` style) live in `packages/ui`; theme tokens are CSS variables in `globals.css`, light/dark via `next-themes`.
- Base UI primitives wrapped in `packages/ui` (Button, Input, Select, Dialog, Tabs, Toast, Tooltip, Switch, Table).
- Spike A outcome (ADR 0002): StyleX was dropped in favour of shadcn/ui on Base UI.

## SDKs and MCP server

The SDKs are thin: an options builder, a URL signer, `take()` and async helpers, all typed from the shared schema and tested against the shared signing vectors.

**Node SDK (`packages/sdk-node`)**

- ESM + CJS, zero runtime deps beyond `fetch`; types from `packages/schema`.
- `client.take(options) → Promise<Buffer>`, `client.takeJson(options)`, `client.generateSignedUrl(options)`, `client.takeAsync(options, { webhookUrl })`, `client.getJob(id)`, `verifyWebhook(body, header, secret)`.

**Python SDK (`sdks/python`)**

- `httpx` (sync + async clients), `pydantic` models generated from the JSON Schema (`datamodel-code-generator`).
- Same surface: `take`, `take_json`, `generate_signed_url`, `take_async`, `get_job`, `verify_webhook`.
- Packaged with `uv`; tests with `pytest`.

**MCP server (`packages/mcp`)**

- Built on the official TypeScript MCP SDK and the Node SDK.
- Transports: stdio (`npx @<scope>/screenshot-mcp`, key via env) and Streamable HTTP at `/mcp` on the API host (key via `Authorization` header).
- Tools: `take_screenshot` (url, viewport, full\_page, dark\_mode, blocking flags), `take_element_screenshot` (url, selector), `render_html` (html, viewport).
- Returns an image content block, downscaled to max 1280 px wide as JPEG by default to save the agent's context, plus a text block with the presigned URL for the full-size file.

**Release (later):** publish to npm and PyPI only when moving beyond the demo; until then install from the repo.

## Hosting and configuration

Three deployables: the dashboard on Vercel, the API on Fly (always on, small), and the worker on Fly (auto-stop, woken through Flycast). Fly's [Free plan](https://fly.io/changelog/introducing-the-free-plan/) covers $5 of usage a month, about one small machine running all month, so the worker must sleep when idle.

| Service | Host | Size (demo) | Notes |
| --- | --- | --- | --- |
| `web` | Vercel Hobby, `*.vercel.app` | Serverless | Neon via `neon-http` driver |
| `api` | Fly app, public `*.fly.dev` | shared-cpu-1x, 256–512 MB, `min_machines_running = 1` | Embedded NATS; 1 GB volume for JetStream |
| `worker` | Fly app, Flycast only (no public IP) | shared-cpu-1x, 1–2 GB | `auto_stop_machines = "stop"`, `auto_start_machines = true` |
| Database | [Neon Free](https://neon.com/docs/introduction/plans) | 0.25 CU, scale to zero | Off the hot path |
| Storage | [R2 free tier](https://developers.cloudflare.com/r2/pricing/) | Private bucket | 7-day lifecycle rule |

**Environment variables**

| Variable | Used by |
| --- | --- |
| `DATABASE_URL` (pooled), `DATABASE_URL_UNPOOLED` (migrations) | web, api |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | web |
| `PUBLIC_APP_URL`, `PUBLIC_API_URL` | web, api, docs |
| `ENCRYPTION_KEY` (32 bytes, base64) | web, api, worker |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | api, worker |
| `WORKER_URL` (Flycast, e.g. `http://worker.flycast`), `WORKER_TOKEN` | api, worker |
| `NATS_STORE_DIR` | api |
| `WORKER_CONCURRENCY` | worker |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS` | api, worker |

**Local development:** `docker compose up` runs Postgres, MinIO (S3-compatible stand-in for R2) and the worker image; the Go API runs with `air` for reload; Next with `pnpm dev`.

## Observability

One OpenTelemetry trace follows each request from the API through NATS into the worker and R2, so a single view shows where the time went.

- **Traces:** OTel SDKs in Go and Node; trace context travels in NATS message headers and the worker HTTP call. Spans: auth, validate, cache lookup, queue wait, browser context, navigation, blocking, capture, encode, upload.
- **Metrics:** request rate and status by code, render duration p50/p95, queue depth, in-flight renders, cache hit rate, browser recycles, worker RSS, SSRF blocks.
- **Logs:** structured JSON (`slog` in Go, `pino` in Node) with `request_id` and `trace_id` on every line.
- **Backend:** any OTLP endpoint; a free hosted Grafana stack is enough for the demo.
- **Demo artifact:** a Grafana dashboard screenshot and one annotated trace in the README.

## Repository layout

One GitHub repo, pnpm workspaces + Turborepo for the TypeScript packages, with the Go module and Python package living alongside.

```text
.
├─ apps/
│  ├─ web/            Next.js dashboard + landing + docs (shadcn/ui, tRPC, better-auth)
│  ├─ api/            Go API (go.mod), embedded NATS, sqlc queries
│  └─ worker/         Node/TS render worker (Playwright, Effect)
├─ packages/
│  ├─ schema/         Zod options + errors → JSON Schema + OpenAPI
│  ├─ db/             Drizzle schema, migrations, seed
│  ├─ ui/             shadcn/ui (Base UI) components + Tailwind theme
│  ├─ sdk-node/       Node SDK
│  ├─ mcp/            MCP server
│  └─ config/         shared tsconfig, eslint/biome config
├─ sdks/
│  └─ python/         Python SDK (uv, pytest)
├─ testdata/
│  ├─ signing-vectors.json
│  └─ ssrf-cases.json
├─ infra/
│  ├─ docker-compose.yml
│  ├─ fly.api.toml
│  └─ fly.worker.toml
├─ docs/
│  ├─ PRD.md          this document, exported
│  └─ adr/            one file per architecture decision
├─ .github/workflows/ ci.yml (lint, typecheck, test, go test, pytest)
├─ CLAUDE.md
├─ pnpm-workspace.yaml
└─ turbo.json
```

- Each app and package has its own short `CLAUDE.md` with run, test and convention notes.
- `packages/schema` builds first; Turbo pipelines make `api` codegen and the SDKs depend on it.
- Shared test data in `testdata/` is read by Go, Node and Python tests.

## Build phases

The first working milestone is a vertical slice: a signed GET request returns a PNG through the whole pipeline. The dashboard comes after the pipeline is proven.

1. **Phase 0 — Monorepo and spikes**
   - Scaffold the layout, CI and `CLAUDE.md` files; docker compose with Postgres + MinIO.
   - Spike A: UI stack in Next (resolved: shadcn/ui on Base UI). Spike B: Chromium vs Obscura on 20 sites (Obscura dropped, ADR 0007).
   - Done when: CI is green, both spikes are written up as ADRs.
2. **Phase 1 — Vertical slice**
   - `packages/schema` (core options), Drizzle schema + seed, Go `GET /v1/take` with header auth, embedded NATS, worker with Chromium, R2 upload, binary response.
   - Done when: `curl -H "X-Access-Key: …" "$API/v1/take?url=https://example.com" > out.png` works locally and on Fly.
3. **Phase 2 — Clean capture and options**
   - Ghostery blocking, hide selectors, element capture, full page with lazy-load scrolling, dark mode, waits, CSS/JS injection, HTML and Markdown input, PDF.
   - Done when: a golden-image test set of 10 pages passes and cookie banners are gone on 5 known cookie-wall sites.
4. **Phase 3 — Safety and correctness**
   - SSRF guard + test suite, limits, signed URLs + shared vectors, error codes, rate limits and quotas.
   - Done when: all `ssrf-cases.json` are blocked and signing vectors pass in Go.
5. **Phase 4 — Cache and delivery**
   - Cache key + TTL, `singleflight`, presigned URLs, `response_type`, async jobs, webhooks with retries and signatures, user storage upload.
   - Done when: 20 concurrent identical requests trigger exactly 1 render; a failing webhook is retried and logged.
6. **Phase 5 — Dashboard**
   - Auth with seeded accounts, overview, playground with compare view and snippets, keys, requests, jobs, storage, settings; landing and docs.
   - Done when: a reviewer can log in, render, copy a working curl snippet and see it in the request log.
7. **Phase 6 — SDKs and MCP**
   - Node and Python SDKs, MCP server (stdio + HTTP).
   - Done when: signing vectors pass in Node and Python, and Claude Code can take a screenshot through the MCP server.
8. **Phase 7 — Observability and polish**
   - OTel traces and metrics, Grafana dashboard, nightly demo reset, README with architecture diagram and trace screenshot.
   - Done when: one trace shows API → queue → worker → R2 with per-step timings.

## Risks and open questions

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Chromium worker exceeds Fly's monthly credit | Small monthly bill | Auto-stop worker; concurrency 1–2 |
| Worker cold start after idle | First render slow | "Warming up" state in the playground; keep-warm ping during interviews |
| ~~StyleX plugin incompatible with the Next bundler~~ | Resolved | Switched to shadcn/ui on Base UI (ADR 0002) |
| Neon free compute exhausted | Dashboard and key lookups fail | Cached keys, batched writes, no queue polling in Postgres |
| SSRF bypass | Internal network exposure | Guard on every request, IP pinning, dedicated test suite |

**Open questions**

- [ ] Product name and npm/PyPI package scope.
- [ ] Should the demo be open to anyone with a shared login, or one account per reviewer?
- [ ] Nightly reset time and what it keeps (sample renders for the overview page?).
- [ ] Fly region for API and worker (closest to Neon's region).
