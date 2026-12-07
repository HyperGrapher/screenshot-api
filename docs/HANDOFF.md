# Handoff

Last updated: 2026-12-07. Read this, then `CLAUDE.md` and the relevant `docs/PRD.md` section, before starting work.

## Where things stand

Phase 0 is done except the Obscura half of Spike B.

| Item | State | Where |
| --- | --- | --- |
| Monorepo scaffold (pnpm, Turborepo, Biome, shared tsconfig) | Merged (PR #1) | root, `packages/config` |
| Next.js app, worker, Go API, packages, Python SDK skeletons | Merged | `apps/*`, `packages/*`, `sdks/python` |
| `.env.example`, `infra/docker-compose.yml` (Postgres, MinIO) | Merged | |
| CI: lint, typecheck, test, go test, pytest | Merged, green | `.github/workflows/ci.yml` |
| Session-start hook (Postgres, deps, local `DATABASE_URL`) | Merged | `.claude/settings.json`, `scripts/session-start.sh` |
| Spike A: UI stack | Done: **shadcn/ui on Base UI + Tailwind v4** (StyleX dropped) | ADR 0002, `packages/ui`, `apps/web` |
| Spike B: engines, Chromium half | Done | ADR 0003, `apps/worker/spike` |
| Spike B: engines, Obscura half | **Blocked**, see below | ADR 0003 |

Branch `claude/laughing-thompson-n117ee` holds the Spike A and B commits on top of `main`; see the PR opened from it.

## Decisions made so far

- **ADR 0001:** Biome for lint and format (no ESLint/Prettier). Markdown, Go and Python are excluded; Biome parses Tailwind directives in CSS.
- **ADR 0002:** UI is shadcn/ui (`base-nova`, Base UI primitives), Tailwind v4, `next-themes`. This reverses the PRD's "StyleX, no shadcn" rule; `CLAUDE.md` and the PRD are updated.
- **ADR 0003 (proposed):** Chromium stays the default engine. Obscura stays opt-in and unshipped until its spike is complete.
- MinIO uses Chainguard images (`cgr.dev/chainguard/minio`, `cgr.dev/chainguard/minio-client`), because `minio/minio` and `minio/mc` are gone from Docker Hub.
- Go: `go.mod` names Go 1.27.4; `sqlc` and `air` are pinned with the `tool` directive (`go tool sqlc`, `go tool air`).
- Workspace TS packages export source (`exports` → `src/*.ts`); there is no build step except `next build`. `apps/web` is CommonJS (no `"type": "module"`).
- Playwright never downloads browsers: the worker depends on `playwright-core` and launches `CHROME_PATH`.

## Open items

1. **Finish Spike B (Obscura).** The v0.2.8 release (`https://github.com/h4ckf0r0day/obscura/releases/download/v0.2.8/obscura-x86_64-linux.tar.gz`) downloads, but this session's permission mode refused to run a downloaded third-party binary. Approve running it, then:
   ```bash
   OBSCURA_BIN=/path/to/obscura pnpm --filter @repo/worker spike obscura
   ```
   Fill in the Obscura table and the questions in ADR 0003 (connectOverCDP vs Puppeteer, `route()`, Ghostery, fidelity, RSS), then mark the ADR accepted.
2. **Bot walls** (ADR 0003 finding 2): Unsplash, Medium and CNN return block pages to headless Chrome from a datacenter IP, and the harness counts them as successes. Decide in Phase 2 how to detect these and whether they count toward usage.
3. **Cookie walls** (finding 3): prebuilt ads+tracking lists leave the Guardian consent modal visible. Use Ghostery's full lists plus our own rules. Spiegel and Le Monde showed no wall from this IP, so the cookie-wall test set needs an EU egress or different sites.
4. **`testdata/`** (`signing-vectors.json`, `ssrf-cases.json`) doesn't exist yet. It's referenced by CLAUDE.md rules and arrives in Phase 3.
5. **Not yet built:** `infra/fly.api.toml`, `infra/fly.worker.toml`, the worker Dockerfile, and a worker service in compose.
6. **PRD open questions** are still open: product name and package scope, demo login model, nightly reset details, Fly region.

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
- Running third-party binaries or unofficial container images has been refused by the session's permission classifier. Ask the owner first.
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
