# CLAUDE.md

Website screenshot API (ScreenshotOne-style), built as a production-grade portfolio demo.
The full spec is `docs/PRD.md`. Read the relevant section before starting a task, and follow the build phases in order.
Current status, open items and environment notes: `docs/HANDOFF.md`. Read it first and update it at the end of each session.

## Architecture (short)

- `apps/web`: Next.js (App Router) on Vercel. Dashboard, playground, landing, docs. shadcn/ui on Base UI (Tailwind v4), tRPC + React Query, Drizzle (Neon `neon-http`), better-auth (sign-up disabled), Zustand, react-hook-form + Zod.
- `apps/api`: Go. Public REST API `/v1/*`, HMAC-signed URLs, validation against JSON Schema from `packages/schema`, rate limits, cache lookup, `singleflight`, embedded NATS JetStream. pgx + sqlc.
- `apps/worker`: Node + TypeScript. Playwright, `@ghostery/adblocker-playwright`, Effect-TS. Engine: `chromium` (chrome-headless-shell) only, ADR 0007. SSRF guard on every request. Uploads to R2.
- `packages/schema`: Zod render options and error codes. Exports JSON Schema (no OpenAPI document is generated). This is the single contract.
- `packages/db`: Drizzle schema, migrations, seed. Drizzle owns all migrations; Go reads tables through sqlc.
- `packages/ui`: shadcn/ui components (Base UI flavour), Tailwind v4 theme in `src/styles/globals.css`.
- `packages/sdk-node`, `packages/mcp`, `sdks/python`: thin clients.
- `testdata/`: shared fixtures (`signing-vectors.json`, `ssrf-cases.json`) used by Go, Node and Python tests.

## Commands

- Install: `pnpm install`
- Dev (TS apps): `pnpm dev`
- Local services: `docker compose -f infra/docker-compose.yml up -d` (Postgres, MinIO + bucket init). In cloud sessions Postgres runs natively (started by `scripts/session-start.sh`); start MinIO with `docker compose -f infra/docker-compose.yml up -d minio minio-init`.
- API: `cd apps/api && go run ./cmd/api` (or `go tool air`). Go tools are pinned with the `tool` directive in `apps/api/go.mod`.
- Tests: `pnpm test`, `cd apps/api && go test ./...`, `cd sdks/python && uv run pytest`
- Lint and typecheck: `pnpm lint` (Biome), `pnpm typecheck`; Go: `go vet ./...`; Python: `uv run ruff check .`
- Playwright never downloads browsers: the worker uses `playwright-core` with `CHROME_PATH`.
- DB: `pnpm --filter @repo/db migrate`, `pnpm --filter @repo/db seed`

## Rules

- UI is shadcn/ui on Base UI with Tailwind v4 (ADR 0002). Add components with `pnpm dlx shadcn@latest add <name>` from `apps/web`; they land in `packages/ui`. No StyleX, no Radix.
- Do not change render options in more than one place: edit `packages/schema`, then regenerate (`pnpm --filter @repo/schema build`).
- Never put secrets in the repo. Every base URL, host and limit comes from env vars (see `.env.example`).
- Neon stays off the hot path: cache API keys in memory, batch usage and request-log writes. Never poll Postgres as a queue.
- The R2 bucket is private. Serve renders through presigned URLs; do not use the r2.dev public URL.
- Every outbound request from the browser goes through the SSRF guard. Any change to networking code must keep `testdata/ssrf-cases.json` passing.
- Signing changes must keep `testdata/signing-vectors.json` passing in Go, Node and Python.
- Browser contexts are always closed in an Effect `Scope` finalizer.
- Write tests alongside features. Keep commits small and scoped to one phase task.
- Record architecture decisions as short ADRs in `docs/adr/NNNN-title.md`.
