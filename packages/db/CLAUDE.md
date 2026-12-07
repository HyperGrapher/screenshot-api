# @repo/db

Drizzle schema, migrations and seed (PRD: "Data model").

- Local DB: `DATABASE_URL=postgres://app:app@localhost:5432/screenshot` (cloud sessions start Postgres via `scripts/session-start.sh`; elsewhere use `docker compose -f infra/docker-compose.yml up -d postgres`).
- Generate a migration after editing `src/schema.ts`: `pnpm --filter @repo/db generate`. Apply: `pnpm --filter @repo/db migrate`. Seed: `pnpm --filter @repo/db seed`.
- Rules: Drizzle owns all migrations, never hand-edit generated SQL once committed. The Go API's sqlc reads `migrations/*.sql`, so regenerate sqlc after a schema change. Production uses Neon (`neon-http` in web); locally a plain Postgres driver is used.
