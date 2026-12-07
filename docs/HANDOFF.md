# Handoff

Last updated: 2026-12-07. Read this, then `CLAUDE.md` and the relevant `docs/PRD.md` section, before starting work.

## Where things stand

Phase 0 is done. Next up is Phase 1.

| Item | State | Where |
| --- | --- | --- |
| Monorepo scaffold (pnpm, Turborepo, Biome, shared tsconfig) | Merged (PR #1) | root, `packages/config` |
| Next.js app, worker, Go API, packages, Python SDK skeletons | Merged | `apps/*`, `packages/*`, `sdks/python` |
| `.env.example`, `infra/docker-compose.yml` (Postgres, MinIO) | Merged | |
| CI: lint, typecheck, test, go test, pytest | Merged, green | `.github/workflows/ci.yml` |
| Session-start hook (Postgres, deps, local `DATABASE_URL`) | Merged | `.claude/settings.json`, `scripts/session-start.sh` |
| Spike A: UI stack | Done: **shadcn/ui on Base UI + Tailwind v4** (StyleX dropped) | ADR 0002, `packages/ui`, `apps/web` |
| Spike B: engines, Chromium half | Done | ADR 0003, `apps/worker/spike` |
| Spike B: engines, Obscura half | Done: opt-in lite engine only | ADR 0003 |

Branch `claude/laughing-thompson-n117ee` holds the Spike A and B commits on top of `main`; see the PR opened from it.

## Decisions made so far

- **ADR 0001:** Biome for lint and format (no ESLint/Prettier). Markdown, Go and Python are excluded; Biome parses Tailwind directives in CSS.
- **ADR 0002:** UI is shadcn/ui (`base-nova`, Base UI primitives), Tailwind v4, `next-themes`. This reverses the PRD's "StyleX, no shadcn" rule; `CLAUDE.md` and the PRD are updated.
- **ADR 0003 (accepted):** Chromium stays the default engine. Obscura v0.2.8 works over `connectOverCDP` with `route()` and Ghostery, uses about 3.5x less memory, but has weaker fidelity (no web fonts, layout drift), slower screenshots and weaker blocking. It stays opt-in.
- MinIO uses Chainguard images (`cgr.dev/chainguard/minio`, `cgr.dev/chainguard/minio-client`), because `minio/minio` and `minio/mc` are gone from Docker Hub.
- Go: `go.mod` names Go 1.27.4; `sqlc` and `air` are pinned with the `tool` directive (`go tool sqlc`, `go tool air`).
- Workspace TS packages export source (`exports` → `src/*.ts`); there is no build step except `next build`. `apps/web` is CommonJS (no `"type": "module"`).
- Playwright never downloads browsers: the worker depends on `playwright-core` and launches `CHROME_PATH`.

## Open items

1. **Bot walls** (ADR 0003 finding 2): Unsplash, Medium and CNN return block pages to headless Chrome from a datacenter IP, and the harness counts them as successes. Decide in Phase 2 how to detect these and whether they count toward usage.
2. **Cookie walls** (finding 3): prebuilt ads+tracking lists leave the Guardian consent modal visible. Use Ghostery's full lists plus our own rules. Spiegel and Le Monde showed no wall from this IP, so the cookie-wall test set needs an EU egress or different sites.
3. **`testdata/`** (`signing-vectors.json`, `ssrf-cases.json`) doesn't exist yet. It's referenced by CLAUDE.md rules and arrives in Phase 3.
4. **Not yet built:** `infra/fly.api.toml`, `infra/fly.worker.toml`, the worker Dockerfile, and a worker service in compose.
5. **PRD open questions** are still open: product name and package scope, demo login model, nightly reset details, Fly region.

## Phase 1 progress

- [x] 1. `packages/schema`: core options (`url`, `engine`, `format`, `image_quality`, viewport, `device_scale_factor`, `full_page`, `block_ads`, `dark_mode`, `delay`, `timeout`, `response_type`), error codes with HTTP status, `coerceQuery()` for GET strings. `pnpm --filter @repo/schema build` writes `generated/render-options.schema.json` and `error-codes.json` (committed; Go reads them).
- [x] 2. `packages/db`: Drizzle schema for every PRD table (better-auth defaults + product tables), migration `0000`, `src/crypto.ts` (AES-256-GCM, format `v1:<iv>:<tag>:<ct>`, base64; the Go API must implement the same to read `secret_key_enc`), idempotent seed (plans `free`/`pro`, `demo-user`, key `demo_access_key` / `demo_secret_key` on localhost only; non-local DBs need `ENCRYPTION_KEY` and `DEMO_ACCESS_KEY`). Run `pnpm --filter @repo/db migrate && pnpm --filter @repo/db seed`.
- [x] 3. `apps/api`: `GET /v1/take` end to end against fakes plus real Postgres/NATS.
  - `sqlc.yaml` reads `packages/db/migrations`; one query (`GetAPIKeyByAccessKey`), cached in memory (`KeyCache`, TTL `KEY_CACHE_TTL_SECONDS`, misses cached too, infra errors not).
  - `internal/options` validates against an embedded copy of `packages/schema/generated/render-options.schema.json` (refresh with `go generate ./internal/options ./internal/apierr` after `pnpm --filter @repo/schema build`; a test fails on drift). Query values are coerced by the schema's declared types.
  - Cache key = sha256(engine + canonical JSON of non-default, visual options). `timeout` is excluded too (a longer budget can't change the image); this extends the PRD's exclusion list.
  - Object key `renders/{user_id}/{cache_key}.{png|jpg|webp}`; freshness uses the object's `LastModified` plus a `ttl` metadata value (seconds) that the worker should set, default `CACHE_TTL_SECONDS`.
  - `internal/jobs`: embedded JetStream (`RENDER_JOBS`, work-queue, in-process, no TCP port), dispatcher with `WORKER_CONCURRENCY` in flight, retries on 429/unreachable until the job deadline (busy at deadline → `render_capacity_exceeded`, otherwise `render_timeout`).
  - **Worker contract (step 4):** `POST /render`, `Authorization: Bearer $WORKER_TOKEN`, body `{job_id,user_id,cache_key,object_key,options,ttl_seconds,deadline}`. Success `200 {key,size,mime,timings?}`; busy `429`; failure `{error:{code,message}}` with a code from `packages/schema` (e.g. `422 blocked_destination`). The worker must upload to `object_key` with metadata `ttl`.
  - Auth today: `X-Access-Key` header or `access_key` query param. `signature`/`expires` are ignored until Phase 3 (signed URLs), so do not treat a signature as verified.
  - Not yet built (Phase 2/3 per PRD): rate limits, quotas, usage/request-log batching, async jobs, `POST /v1/take`, `/v1/jobs`, `/v1/usage`, `singleflight` across instances.
  - The R2/MinIO wrapper is only unit-tested; the first real round trip happens in step 4 with MinIO.
- [ ] 4. `apps/worker`: see below.

## Next: Phase 1 (vertical slice)

Goal (PRD "Build phases"): `curl "$API/v1/take?url=https://example.com&access_key=…" > out.png` works locally, then on Fly.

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
