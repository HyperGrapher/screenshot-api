# Handoff

Last updated: 2026-12-09. Read this, then `CLAUDE.md` and the relevant `docs/PRD.md` section, before starting work.

Full code review (2026-12-08): `docs/CODE_REVIEW.md` lists 74 tasks (1 Critical, 3 High) with fixes, tests and a batched implementation plan.

## Where things stand

Phases 0–7 are done (see the per-phase sections below; later sections are newer). What remains is the deferred list under each phase and real-environment verification (Neon, R2, a live Grafana).

| Item | State | Where |
| --- | --- | --- |
| Monorepo scaffold (pnpm, Turborepo, Biome, shared tsconfig) | Merged (PR #1) | root, `packages/config` |
| Next.js app, worker, Go API, packages, Python SDK skeletons | Merged | `apps/*`, `packages/*`, `sdks/python` |
| `.env.example`, `infra/docker-compose.yml` (Postgres, MinIO) | Merged | |
| CI: lint, typecheck, test, go test, pytest | Merged, green | `.github/workflows/ci.yml` |
| Session-start hook (Postgres, deps, local `DATABASE_URL`) | Merged | `.claude/settings.json`, `scripts/session-start.sh` |
| Spike A: UI stack | Done: **shadcn/ui on Base UI + Tailwind v4** (StyleX dropped) | ADR 0002, `packages/ui`, `apps/web` |
| Spike B: engines, Chromium half | Done | ADR 0003, `apps/worker/spike` |
| Spike B: engines, Obscura half | Cancelled: Chromium only | ADR 0003 (superseded), ADR 0007 |

Branch `claude/laughing-thompson-n117ee` holds the Spike A and B commits on top of `main`; see the PR opened from it.

## Decisions made so far

- **ADR 0001:** Biome for lint and format (no ESLint/Prettier). Markdown, Go and Python are excluded; Biome parses Tailwind directives in CSS.
- **ADR 0002:** UI is shadcn/ui (`base-nova`, Base UI primitives), Tailwind v4, `next-themes`. This reverses the PRD's "StyleX, no shadcn" rule; `CLAUDE.md` and the PRD are updated.
- **ADR 0003 (accepted):** Chromium stays the default engine. Obscura v0.2.8 works over `connectOverCDP` with `route()` and Ghostery, uses about 3.5x less memory, but has weaker fidelity (no web fonts, layout drift), slower screenshots and weaker blocking. It stays opt-in.
- MinIO uses Chainguard images (`cgr.dev/chainguard/minio`, `cgr.dev/chainguard/minio-client`), because `minio/minio` and `minio/mc` are gone from Docker Hub.
- Go: `go.mod` names Go 1.27.4; `sqlc` and `air` are pinned with the `tool` directive (`go tool sqlc`, `go tool air`).
- Workspace TS packages export source (`exports` → `src/*.ts`); there is no build step except `next build`. `apps/web` is ESM (`"type": "module"`).
- Playwright never downloads browsers: the worker depends on `playwright-core` and launches `CHROME_PATH`.

## Open items

1. **Bot walls** (ADR 0003 finding 2): Unsplash, Medium and CNN return block pages to headless Chrome from a datacenter IP, and the harness counts them as successes. Decide in Phase 2 how to detect these and whether they count toward usage.
2. **Cookie walls** (finding 3): prebuilt ads+tracking lists leave the Guardian consent modal visible. Use Ghostery's full lists plus our own rules. Spiegel and Le Monde showed no wall from this IP, so the cookie-wall test set needs an EU egress or different sites.
3. **`testdata/`** exists (signing, SSRF, option cases, job golden). Shared by Go, Node and Python tests.
4. **Hosting:** Fly.io is dropped (hosting later, e.g. Oracle Cloud). `infra/Dockerfile.api` and `infra/Dockerfile.worker` exist but have not been built here; there is no worker service in compose.
5. **PRD open questions** are still open: product name and package scope, demo login model, nightly reset details, Fly region.

## Phase 1 progress

- [x] 1. `packages/schema`: core options (`url`, `engine`, `format`, `image_quality`, viewport, `device_scale_factor`, `full_page`, `block_ads`, `dark_mode`, `delay`, `timeout`, `response_type`), error codes with HTTP status, `coerceQuery()` for GET strings. `pnpm --filter @repo/schema build` writes `generated/render-options.schema.json` and `error-codes.json` (committed; Go reads them).
- [x] 2. `packages/db`: Drizzle schema for every PRD table (better-auth defaults + product tables), migration `0000`, `src/crypto.ts` (AES-256-GCM, format `v1:<iv>:<tag>:<ct>`, base64; the Go API must implement the same to read `secret_key_enc`), idempotent seed (plans `free`/`pro`, `demo-user`, key `demo_access_key` / `demo_secret_key` on localhost only; non-local DBs need `ENCRYPTION_KEY` and `DEMO_ACCESS_KEY`). Run `pnpm --filter @repo/db migrate && pnpm --filter @repo/db seed`.
- [x] 3. `apps/api`: `GET /v1/take` end to end against fakes plus real Postgres/NATS.
  - `sqlc.yaml` reads `packages/db/migrations`; one query (`GetAPIKeyByAccessKey`), cached in memory (`KeyCache`, TTL `KEY_CACHE_TTL_SECONDS`, misses cached too, infra errors not).
  - `internal/options` validates against an embedded copy of `packages/schema/generated/render-options.schema.json` (refresh with `go generate ./internal/options ./internal/apierr` after `pnpm --filter @repo/schema build`; a test fails on drift). Query values are coerced by the schema's declared types.
  - Cache key = sha256(engine + canonical JSON of non-default, visual options). `timeout` is excluded too (a longer budget normally can't change the image; when a small budget cut settle or lazy-load short, the worker stores the object with `ttl=0` and the API never serves it from cache); this extends the PRD's exclusion list.
  - Object key `renders/{user_id}/{cache_key}.{png|jpg|webp}`; freshness uses the object's `LastModified` plus a `ttl` metadata value (seconds) that the worker should set, default `CACHE_TTL_SECONDS`.
  - `internal/jobs`: embedded JetStream (`RENDER_JOBS`, work-queue, in-process, no TCP port), dispatcher with `WORKER_CONCURRENCY` in flight, retries on 429/unreachable until the job deadline (busy at deadline → `render_capacity_exceeded`, otherwise `render_timeout`).
  - **Worker contract (step 4):** `POST /render`, `Authorization: Bearer $WORKER_TOKEN`, body `{job_id,user_id,cache_key,object_key,options,ttl_seconds,deadline}`. Success `200 {key,size,mime,timings?}`; busy `429`; failure `{error:{code,message}}` with a code from `packages/schema` (e.g. `422 blocked_destination`). The worker must upload to `object_key` with metadata `ttl`.
  - Auth today: `X-Access-Key` header or `access_key` query param. `signature`/`expires` are ignored until Phase 3 (signed URLs), so do not treat a signature as verified.
  - Not yet built (Phase 2/3 per PRD): rate limits, quotas, usage/request-log batching, async jobs, `POST /v1/take`, `/v1/jobs`, `/v1/usage`, `singleflight` across instances.
  - The R2/MinIO wrapper is only unit-tested; the first real round trip happens in step 4 with MinIO.
- [x] 4. `apps/worker`: `POST /render` (bearer `WORKER_TOKEN`, constant-time compare), `GET /healthz`.
  - `RenderEngine` interface (`src/engine.ts`) with the Chromium engine (`src/engines/chromium.ts`): one browser, a `newContext()` per job (closed by the Effect Scope), relaunch if the browser died. Supports viewport, `device_scale_factor`, `full_page` (viewport grown to the page height, capped at 16,384 px), `dark_mode`, `delay`, `block_ads` (Ghostery lists; fails open with a log line if the lists can't load), png/jpeg/webp (webp via CDP, Playwright can't emit it). Obscura is not wired in yet.
  - Minimal SSRF guard (`src/guard.ts`) on every request (page-level route registered after Ghostery, plus a context-level backstop for popups): scheme allowlist and DNS-resolved private/loopback/link-local/multicast/reserved block (any private answer blocks). Top-level blocked → `blocked_destination`; unresolvable host → `navigation_failed`; blocked subresources are dropped and the page still renders. **Phase 3 still owes:** IP pinning against DNS rebinding, redirect cap, and `testdata/ssrf-cases.json`.
  - Capacity is `WORKER_CONCURRENCY`; over that it answers 429 (the API dispatcher retries until the job deadline). Jobs past their deadline are dropped; the render is cut off at the deadline (`render_timeout`).
  - `src/storage.ts` uploads with `@aws-sdk/client-s3` (path-style) and writes the `ttl` metadata the API's cache check reads. Worker env: `CHROME_PATH`, `WORKER_TOKEN`, `WORKER_PORT` (8081), `R2_*`.
  - Job contract lives in `packages/schema/src/job.ts` (`RenderJob`, `RenderResult`, `WorkerError`); the Go structs in `apps/api/internal/jobs` mirror it by hand.

**Phase 1 locally: done.** Verified with real Postgres, embedded NATS, the real worker and Chromium, and `scripts/fake-s3.mjs` standing in for MinIO (this session could not pull container images or run downloaded servers): `curl -H "X-Access-Key: demo_access_key" "localhost:8080/v1/take?url=https://example.com" > out.png` gives a 1280×800 PNG; a repeat is `X-Cache: HIT` and byte-identical; 4 concurrent identical requests produce one render; `169.254.169.254` and `localhost` are refused with `blocked_destination`.

To run it by hand (four terminals; MinIO via compose instead of the stub if Docker works for you):

```bash
node scripts/fake-s3.mjs   # or: docker compose -f infra/docker-compose.yml up -d minio minio-init
```

```bash
cd apps/worker && WORKER_TOKEN=dev CHROME_PATH=$CHROME_PATH R2_ACCESS_KEY_ID=x R2_SECRET_ACCESS_KEY=y pnpm start
```

```bash
cd apps/api && WORKER_TOKEN=dev R2_ACCESS_KEY_ID=x R2_SECRET_ACCESS_KEY=y go run ./cmd/api
```

Note `R2_BUCKET` in this cloud environment is `renders`, so keys come out as `renders/renders/...`; the compose default bucket is `screenshots`.

**Phase 1 still owes:** the same curl against real MinIO (SigV4 and presigned URLs are only unit-tested against the stub), then `infra/fly.api.toml`, `infra/fly.worker.toml`, the worker Dockerfile and a deploy for the "and on Fly" half of the done-when. Those need a Fly account and an owner decision on region/product name (PRD open questions).

## Phase 2 progress (clean capture and options)

- [x] Schema (`packages/schema/src/render-options.ts`): `html`/`markdown` inputs (exactly one of `url|html|markdown`, a cross-field rule emitted into the JSON Schema `allOf`), `selector`, `hide_selectors`, `block_cookie_banners`, `block_chats`, `reduced_motion`, `wait_for_selector`, `click_selector`, `styles`, `scripts` (≤100 KB each), `user_agent`, `headers`, `cookies`, `format=pdf` with `pdf_paper_format`/`pdf_landscape` (`selector` can't be combined with pdf). Cross-field rules live in `CROSS_FIELD_RULES` as a Zod check plus a JSON Schema fragment so Go and TS agree.
- [x] API: `POST /v1/take` (JSON body, ≤6 MiB; `X-Access-Key` or `access_key`), array options via repeated query keys, NATS `MaxPayload` raised to 8 MiB for inline html. GET and POST share cache entries.
- [x] Worker capture pipeline (`apps/worker/src/capture/`): input load (url / html / markdown via `marked`), cookies, styles, scripts, waits, click, delay, lazy-load scrolling before full-page, element capture, PDF, cleaners. Full-page and webp use CDP `captureBeyondViewport` with a clip so `vh` layouts, `device_scale_factor` and the 16,384 px cap all hold.
- [x] Golden tests: 10 text-free fixtures in `apps/worker/golden/` compared with pixelmatch (≤0.2% pixels). `UPDATE_GOLDEN=1 pnpm --filter @repo/worker test golden` regenerates; review the PNGs by eye before committing. They are skipped without `CHROME_PATH`; a different Chrome build may need a tolerance bump.
- [x] Cookie banners gone on 6 consent-wall sites plus The Verge's bar, verified before/after by eye: ADR 0004.
- Deliberately not done yet: `device` presets, `image_width` (needs an image library), geolocation/timezone, Obscura wiring, recycling the browser after N jobs, `option_not_supported_by_engine` (only Chromium exists), bot-wall detection.
- Still open for this phase's "live" checks: nothing automated runs against the real sites in CI (`spike/cookie-walls.ts` is manual by design: results depend on egress IP).

## Phase 1 plan (kept for reference)

Goal (PRD "Build phases"): `curl -H "X-Access-Key: …" "$API/v1/take?url=https://example.com" > out.png` works locally, then on Fly.

1. `packages/schema`: core render options in Zod and error codes; `build` emits JSON Schema (`z.toJSONSchema`) for Go.
2. `packages/db`: Drizzle tables from PRD "Data model" (better-auth tables, `api_keys`, `plans`, `subscriptions`, `usage_counters`, `requests`, `jobs`), first migration, seed with a demo account and key.
3. `apps/api`: `sqlc.yaml` reading `packages/db/migrations`; `GET /v1/take` with header auth (cached key lookup), JSON Schema validation, embedded NATS JetStream, dispatch to the worker, binary response.
4. `apps/worker`: HTTP server (`POST /render`, bearer `WORKER_TOKEN`), Chromium engine behind the `RenderEngine` interface, upload to R2/MinIO (`R2_ENDPOINT`), contexts closed via `newContext()` in `src/browser.ts`.

Keep commits small, one phase task each; write tests alongside.

## Environment notes (cloud sessions)

- The SessionStart hook starts Postgres and installs pnpm, Go and uv dependencies when their manifests change. `DATABASE_URL=postgres://app:app@localhost:5432/screenshot`.
- The Docker daemon is **not** running at session start. Start it with `dockerd > /tmp/dockerd.log 2>&1 &`, then:
  ```bash
  docker compose -f infra/docker-compose.yml up -d minio minio-init
  ```
  Postgres runs natively here, so don't start the compose `postgres` service (port 5432 clash).
- `/usr/bin/google-chrome` is a wrapper around Playwright's Chromium build in `/opt/pw-browsers`; `CHROME_PATH` points at it.
- Go 1.24 is preinstalled; `GOTOOLCHAIN=auto` fetches 1.27.4 on first use.
- Third-party binaries: the owner approved running the Obscura release (`obscura-x86_64-linux.tar.gz`) for the spike. Extract downloads into their own empty directory outside the repo. Ask again for other binaries or unofficial images.
- Real websites are reachable through the proxy; the GitHub REST API only works for this repository (use `git ls-remote` for others).

## Commands

```bash
pnpm lint && pnpm typecheck && pnpm test
```

```bash
cd apps/api && gofmt -l . && go vet ./... && go test ./...
```

```bash
cd sdks/python && uv run ruff check . && uv run pytest
```

```bash
pnpm --filter @repo/web dev
```

Add a UI component (writes to `packages/ui`):

```bash
cd apps/web && pnpm dlx shadcn@latest add <name>
```

## Phase 3 progress (safety and correctness)

Done:
- Signed GET URLs: `internal/signing` (canonical query, constant-time verify), `testdata/signing-vectors.json`
  (generated by `testdata/gen-signing-vectors.mjs`), Go suite passes. `invalid_signature` / `signature_expired`
  wired in `authenticate`; the signature must cover `access_key` and match the header key if both are sent.
- API now needs `ENCRYPTION_KEY` (base64, 32 bytes) to decrypt `secret_key_enc` (`auth.Decrypt`, tested against the TS implementation).
- SSRF: `testdata/ssrf-cases.json` drives `guard.test.ts`; redirect handling rewritten (ADR 0005); localhost names and
  `::7f00:1` (IPv4-compatible) now blocked.
- Cross-field validation errors carry the Zod message (`x-message`).

- Rate limits and quotas (`internal/limits`): per-account token bucket (plan `rate_per_minute`, burst = one minute),
  `max_concurrency` slots, monthly quota from `usage_counters` (loaded once per period, counted in memory, flushed every
  `USAGE_FLUSH_SECONDS`). Only successful uncached renders consume quota; cache hits and failures are counted separately.
  `rate_limited` / `quota_exceeded` carry `Retry-After` (quota: seconds to the period end). Plan is cached with the key (60 s).
  Verified against local Postgres: signed request, bad signature, failure counter flushed.
- Local DB note: the seeded demo key is encrypted with whatever `ENCRYPTION_KEY` was set when seeding; if the API logs
  `decryption failed`, delete the `demo_access_key` row and re-run the seed with the current key.

Open in Phase 3: IP pinning (ADR 0005), `requests` log batching (usage counters are batched, request rows are not yet),
Node/Python signing vectors (Phase 6), Fly configs still deferred.

## Local-first (replaces the Fly plan)

Fly.io is dropped; hosting later (Oracle Cloud). The stack now runs on a Windows machine against Neon + R2:
see `docs/LOCAL.md`. Changes: the Go API reads the nearest `.env` (`config.LoadDotEnv`, shell vars win), worker
scripts use `--env-file-if-exists=../../.env`, `pnpm local` runs API + worker, `pnpm check:setup` verifies
env/Chrome/R2, pgx uses unnamed prepared statements (safe behind Neon's pooler). Verified here against local
Postgres + a fake S3 only; not yet against real Neon/R2 on Windows. `infra/Dockerfile.*` are untested; PRD/ADR
mentions of Fly/Flycast are now historical.

## Phase 4 progress (cache and delivery)

Done:
- `cache` / `cache_ttl` options; 20 concurrent identical requests -> exactly 1 render (server test).
- Async: `async=true` returns 202 `{job_id, status, status_url}`; `GET /v1/jobs/{id}` (404 `job_not_found` across accounts)
  returns status, `result.url` (fresh presigned URL) or `error.code`. Jobs live in the `jobs` table (new
  `api_key_id` column, migration 0001: run `pnpm --filter @repo/db migrate`). They share the cache and singleflight
  with sync renders, take a concurrency slot in the background, and are resumed after an API restart (`Resume`).
- Webhooks (`webhook_url`, requires `async=true`): signed POST, `X-Signature: t=<unix>,v1=<hmac>`, retries after
  1m/5m/30m/2h (5 attempts), every attempt in `webhook_deliveries`, pending retries resumed on restart. Receivers
  must treat delivery as at-least-once. The URL is vetted at request time and the socket refuses private
  addresses (`internal/netguard`, connect-time check, no redirects, no proxy). `OUTBOUND_ALLOW_PRIVATE=true` is for
  local testing only.
- Verified end to end locally: async job, signed webhook verified by an independent Node HMAC, 500 -> retry logged
  and resumed after restart.

Caveats: run ONE API instance (in-memory limits/queues; two instances duplicate webhook retries, seen in testing).
Stray `go run` binaries survive `pkill -f cmd/api`: find them with `ps aux | grep go-build`.

- `storage` option: `storage=<target uuid>` (+ optional `storage_path`) copies the render into the user's own S3/R2
  bucket after it renders (sync and async; `stored:{bucket,key}` in the JSON response/job, `X-Stored-*` headers on
  binary). Targets are `storage_targets` rows with `credentials_enc` = AES-GCM of
  `{"access_key_id","secret_access_key"}` (`encryptCredentials` in packages/db). The endpoint is user supplied, so the
  upload connection refuses private addresses (`OUTBOUND_ALLOW_PRIVATE=true` disables that locally; it replaced
  `WEBHOOK_ALLOW_PRIVATE`). Unknown/foreign target -> 400 invalid_options; upload failure -> 502 `storage_upload_failed`.
  Verified against a real `storage_targets` row with a fake S3.

- Request log: every authenticated `/v1/take` request becomes a `requests` row (host only, never the URL path/query),
  batched with COPY every `USAGE_FLUSH_SECONDS` or 200 rows (`internal/reqlog`, drop-oldest at 10k if Postgres is down).
- `GET /v1/usage`: period, plan limits, renders / cache_hits / failures / remaining.

Phase 4 is complete (done-criteria: 20 concurrent identical requests = 1 render; failing webhook retried and logged).

## Phase 5 progress (dashboard)

- [x] Auth: better-auth email+password, sign-up disabled (`apps/web/src/server/auth.ts`). The seed creates the demo user's credential account: `demo@example.com` / `demo-password` locally; for a remote DB set `DEMO_EMAIL`/`DEMO_PASSWORD` (otherwise a password is generated and printed once). `/app/*` redirects to `/login` without a session.
- [x] Data access: `server/db.ts` picks Drizzle `neon-http` for `*.neon.tech` URLs, `postgres-js` otherwise. `next.config.ts` loads the repo-root `.env` (Next only reads `apps/web/.env`).
- [x] tRPC (`server/routers/*`, client in `lib/trpc.tsx`): overview, keys (create shows the secret once, rename, revoke), requests (filters + keyset pagination), jobs (with webhook deliveries), storage (credentials encrypted with `encryptCredentials`), playground (`render` calls the Go API server-side with the user's access key; `signUrl` decrypts the secret and signs, `server/sign.ts` passes `testdata/signing-vectors.json`).
- [x] Pages: landing `/`, `/docs` (generated from `@repo/schema`: options table, cross-field rules, error codes), `/login`, `/app` (usage vs quota, 14-day chart, cache hit rate, p50/p95, recent), playground (Zustand option builder, engine compare, curl/Node/Python snippets, signed URL), keys, requests, jobs & webhooks, storage, settings (theme).
- Verified with Playwright against local Postgres, fake S3, real worker/Chrome and the Go API: login, create key, render, copy-able curl snippet, signed URL fetch (200 image/png), request visible in the log. `next build` passes.
- Env for the web app: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `ENCRYPTION_KEY` (same value as the API's), `PUBLIC_API_URL`, `PUBLIC_APP_URL`.
- Not done: "test connection" button for storage targets (needs an API endpoint to probe the bucket), per-key last-used (the API doesn't write `last_used_at` yet), Playwright e2e in CI, a real obscura engine for the compare view (it will show the API's error until Obscura is wired), OpenAPI download link on `/docs`.

## Phase 6 progress (SDKs and MCP)

- [x] Node SDK (`packages/sdk-node`): `ScreenshotClient` (`take`, `takeJson`, `takeAsync`, `getJob`, `generateSignedUrl`), `ScreenshotError`, `verifyWebhook`, `signQuery`. Zero runtime deps. The dashboard's signer now re-exports this one. Source-only (no ESM+CJS build yet; the repo is private until publishing).
- [x] Python SDK (`sdks/python`): sync `Client` and `AsyncClient` with the same surface (`take`, `take_json`, `take_async`, `get_job`, `generate_signed_url`), `verify_webhook`, `ScreenshotError`. Pydantic `RenderOptions` is generated into `models.py` from the JSON Schema (`uv run python scripts/generate_models.py`; the `allOf` cross-field rules are stripped first; a test fails when the file is stale).
- [x] Signing vectors pass in Go, Node and Python (`testdata/signing-vectors.json`); webhook verification is tested in both SDKs.
- [x] MCP server (`packages/mcp`): tools `take_screenshot`, `take_element_screenshot`, `render_html`. Each makes one render (JPEG, width capped at 1280 by rendering at that viewport, so no image library is needed) and returns an image block plus the presigned download URL. API errors come back as readable tool errors (e.g. `blocked_destination`).
  - stdio: `pnpm --filter @repo/mcp start` with `SCREENSHOT_ACCESS_KEY` and `SCREENSHOT_API_URL` set. Claude Code: `claude mcp add screenshot -e SCREENSHOT_ACCESS_KEY=... -e SCREENSHOT_API_URL=http://localhost:8080 -- pnpm --dir <repo>/packages/mcp exec tsx src/bin.ts`.
  - Streamable HTTP: `pnpm --filter @repo/mcp start --http 8090` serves `/mcp`, stateless, key from `Authorization: Bearer <access key>`.
  - Deviation from the PRD: HTTP runs as its own small Node process, not under `/mcp` on the Go API host (that would mean a second MCP implementation in Go). Revisit if a single public host matters.
- Verified: stdio server driven by an MCP client against the real stack (Go API, worker, Chrome): tool list, a real JPEG back (ffd8ff), `169.254.169.254` refused. In-memory and HTTP transport tests in `packages/mcp/src/mcp.test.ts`.
- Not done: npm/PyPI publishing (PRD says later), ESM+CJS build, Node SDK `takeAsync` polling helper, MCP on the Go API host.

## Phase 7 progress (observability and polish)

- [x] Traces: OTel in Go (`apps/api/internal/telemetry`) and Node (`apps/worker/src/telemetry.ts`). One trace covers `GET /v1/take` → `auth`, `validate`, `cache.lookup`, `render` → `queue.wait` → `worker.dispatch` → `worker.render` → `browser.setup`, `navigate`, `prepare`, `capture`, `upload` → `respond`. Context rides in NATS headers and `traceparent` to the worker. `X-Trace-Id` is returned; logs carry `trace_id`. Unit tests check parent/trace ids across the queue and the worker. See ADR 0006 (worker step spans are derived from measured durations, not live spans).
- [x] Verified with the console exporter against the real stack: the worker's log line and spans carry the API's trace id. Sample waterfall: `docs/images/trace.png` (rendered by `scripts/trace-waterfall.mjs`, not a Grafana screenshot).
- [x] Metrics (OTLP only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set) and `infra/grafana/dashboard.json`.
- [x] Nightly reset: `pnpm --filter @repo/db reset` (DB rows of the demo user and extra keys; R2 objects under `renders/demo-user/`), scheduled by `.github/workflows/demo-reset.yml`. Repo secrets needed: `DATABASE_URL_UNPOOLED`, `DEMO_ACCESS_KEY`, `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`. The DB half is tested against local Postgres; the object purge is not tested against a real bucket (the local fake S3 has no list call).
- [x] README with architecture diagram and the trace image.
- Not verified: OTLP export to a real backend (Grafana Cloud), the dashboard in a live Grafana, the workflow on GitHub, the R2 purge.
- Open: sampling, a Grafana screenshot for the README, finer worker spans (blocking, encode), reset time/contents (PRD open question).

## Chromium only and IP pinning

- **Obscura cancelled** (ADR 0007). Gone: the `engine` option, `option_not_supported_by_engine`, the engine in the cache key and metrics, `requests.engine` (migration `0002`: **run `pnpm --filter @repo/db migrate`**), the playground engine select (compare now means blocking on/off) and the Obscura spike. Earlier sections that mention Obscura are history.
- **IP pinning done** (ADR 0005 update). The guard route fetches through `apps/worker/src/pinned-fetch.ts` (undici); the socket lookup calls `guard.resolvePinned` at connect time, so the connection only goes to vetted addresses. A rebinding resolver test and a "cookies set by responses survive" test were added. Verified against real HTTPS sites (example.com, Wikipedia, GitHub) and `169.254.169.254` is still refused.
- WebSockets, prefetch and WebRTC are covered by the per-job egress proxy (ADR 0008).


## Waiting for the page to be ready (`wait_until_stable`)

`load` fires on an empty shell for client-rendered sites and before preloaders finish, so a plain
capture-after-load gave black screens (seen on a Vercel-hosted GSAP site with a 0 to 100 counter).
The worker now runs `capture/settle.ts` after `prepare` unless `wait_until_stable=false`
(default true; skipped for PDF):

1. network idle (max 2 s) and fonts ready;
2. loop until: no full-viewport fixed/absolute element with z-index >= 10 (preloader; ignored after 6 s,
   so cookie walls do not hold a render), no empty client-rendered shell (url input only; ignored after 4 s),
   and three consecutive low-resolution frames that differ by <= 1.5% of pixels (tolerates marquees);
3. hard cap 8 s (`SETTLE_MAX_MS`), also bounded by the job deadline minus 5 s.

Cost: static pages add ~1 s (500 ms network idle plus the still-frame window). Step `settle` shows
in traces (`settle_ms`). `pngjs` is now a runtime dependency of the worker. Known limits: a loader
that is not a full-viewport high-z overlay and pauses longer than ~450 ms can still be captured;
`delay` remains the escape hatch. Tests: `capture/features.test.ts` (`wait_until_stable`).


## Code review fixes (critical and high)

From `docs/CODE_REVIEW.md`: WRK-001 (popups no longer crash the worker; the Go dispatcher stops
re-sending a job after 3 dropped connections), WRK-003 (per-response and per-job download caps,
`WORKER_MAX_RESPONSE_BYTES` / `WORKER_MAX_JOB_BYTES`), WRK-002 (egress proxy, ADR 0008).
API-001 (ADR 0009): an `access_key` in the query string now authenticates only with a valid
`signature`, only on `GET /v1/take`. POST, jobs and usage accept only `X-Access-Key`. Unsigned
query-string keys no longer work (owner decision), so old `?access_key=` links stop working.

## Quota and periods (API-006, 007, 008, 010)

- The nightly demo reset is switched off (workflow_dispatch only). Subscription periods now roll over
  by themselves: the API and the dashboard derive the current period from the stored one by whole UTC
  calendar months (`auth.CurrentPeriod`, `packages/db/src/period.ts`, shared `testdata/period-cases.json`),
  so the demo account's quota resets monthly without a job.
- The API re-reads a user's persisted usage every `USAGE_RELOAD_SECONDS` (60) once it has flushed, so
  an external change to `usage_counters` reaches the running process.
- A user whose first usage load failed no longer has renders counted twice; async jobs re-check the
  quota when they start and a user may have at most 4 x max_concurrency queued async jobs.
- API-015 (cached renders at quota): decided that an account at its quota gets no cached renders, which
  is the current behaviour, so nothing changed.

## Medium review items: progress (stopped part-way at the owner's request)

Done and pushed: WRK-004/006/007 (sandbox, drain, bounded uploads; ADR 0010, Dockerfile.worker hardened but **not built**, no Docker here),
API-004, API-005 (+CTR-001 golden `testdata/render-job.json`), API-009, API-012, PKG-001 (`testdata/option-cases.json`),
PKG-002, PKG-003, PKG-004, PKG-005 (migration 0003, **owner must run `pnpm --filter @repo/db migrate`**; also 0002 if not yet applied;
the SQL was not applied to a database in this session), PKG-006, WEB-003 (disabled better-auth paths; reset restores key, sessions, password).
Demo-reset workflow is disabled (manual `workflow_dispatch` only).

Not done yet: WEB-001, WEB-002, WEB-004, WEB-005, WEB-006, INF-001, INF-002, INF-003, INF-004, INF-006 and the rest of INF-005
(.dockerignore/digest pin review). Low items untouched; API-015 needed no change.

### Medium review items: second batch

Done: WEB-001 (playground always requests `response_type=json` and shows the presigned URL, no base64), WEB-002 (`(created_at, id)` cursor, LIKE wildcards escaped), WEB-004 (toggles follow `OPTION_DEFAULTS` exported from `@repo/schema`), WEB-005 (error/loading/empty states via `QueryState`, mutation `onError` toasts, retry rule, redirect to `/login` on UNAUTHORIZED), WEB-006 (`authz.test.ts`; `keys.rename` and `storage.remove` now return NOT_FOUND for other users' rows), INF-001 to INF-004 and INF-006 (turbo env/inputs, CI runs Postgres tests, the crypto test and `go test -race`, generated-file drift checks, actions pinned by SHA with Dependabot), INF-005 (.dockerignore).

Not done: the `window.prompt` rename dialog (WEB-005), pinning the worker base image by digest (needs registry access), and all Low items. CI changes have not run on GitHub yet; check the first PR run.

### Review items: Low batch (2026-12-09)

Done: API-013, 014, 016, 017, 018; PKG-007 to PKG-012; CTR-002, CTR-003; WRK-009, WRK-010 (WRK-011 was already fixed by WRK-001); WEB-007 to WEB-012; INF-007, 009 (kept: dev dependencies, `neon.ts` documented), 010 (`scripts/check-env.mjs` runs in CI), 011, 012, 013; DOC-001 (PRD got a status note instead of line edits); STR-001 to STR-003 in part.

Not done:
- INF-008: CI still runs golden tests on the runner's Google Chrome. Pinning chrome-headless-shell in CI means regenerating the fixtures once, and checking them by eye.
- STR-001: `cmd/api/main.go` still holds the DB adapters and shutdown sequence (`internal/auth/pgloader.go`, `lifecycle.go`); `server.New` still exists.
- STR-002: `capture/network.ts` (the guard closures inside `capture()`) and `chromium-process.ts` were not extracted.
- STR-003: `NativeSelect`, `components/request-status.tsx` and the keys form on react-hook-form; `server/sign.ts` re-export.
- Docs: the Node SDK still lists `@repo/schema` under `dependencies` (its public types use it); the worker base image is not pinned by digest.
- Unverified here: migrations 0002/0003 on Neon, the Dockerfiles (no Docker), the CI workflow changes (first PR run will show).

Behaviour changes worth knowing: `Resume` fails jobs of revoked keys with `invalid_access_key`; queue messages with no waiter are dropped; the API server has read/idle timeouts and staged shutdown; MCP HTTP binds 127.0.0.1; the playground always renders with `response_type=json`; a shut-down chromium engine no longer restarts (`stop()` is final), a crashed one relaunches by itself.
