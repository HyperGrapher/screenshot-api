# Deploying to Fly.io

Two Fly apps: `shot-api` (Go, public, owns the job queue on a volume) and `shot-worker` (Chromium, private
via Flycast, stops when idle). Web goes to Vercel separately. The files are untested against a real Fly
account: expect to iterate on the first deploy (see "If something fails").

Do NOT run `fly launch`: it cannot infer this monorepo. Everything is already in `infra/`.

## 0. Prerequisites
- Neon database migrated and seeded (below), Cloudflare R2 bucket (private) + an R2 API token.
- Pick two globally unique Fly app names and a region. Edit `app`, `primary_region` in both toml files and
  `WORKER_URL` in `fly.api.toml` (`http://<worker-app>.flycast`). `R2_BUCKET` must match your bucket.

## 1. Database (from the repo root, with `.env` holding Neon URLs and ENCRYPTION_KEY)
```bash
pnpm --filter @repo/db migrate
```
Seed needs a demo access key (any unique string). The secret key is printed ONCE, save it:
```bash
# .env: DEMO_ACCESS_KEY=demo_live_ab12cd34
pnpm --filter @repo/db seed
```

## 2. Worker (private)
```bash
fly apps create shot-worker
fly secrets set -a shot-worker WORKER_TOKEN=<openssl rand -hex 32> R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... \
  R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
fly deploy . --config infra/fly.worker.toml --dockerfile infra/Dockerfile.worker --no-public-ips
fly ips allocate-v6 --private -a shot-worker
```

## 3. API (public)
```bash
fly apps create shot-api
fly volumes create nats_data --size 1 -a shot-api -r <region>
fly secrets set -a shot-api \
  DATABASE_URL='<Neon pooled URL>' ENCRYPTION_KEY='<same as seed>' WORKER_TOKEN='<same as worker>' \
  R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
fly deploy . --config infra/fly.api.toml --dockerfile infra/Dockerfile.api
```
Keep the API at one machine (the NATS store is on a single volume).

## 4. Check
```bash
curl https://shot-api.fly.dev/readyz
curl "https://shot-api.fly.dev/v1/take?url=https://example.com&access_key=<DEMO_ACCESS_KEY>" -o out.png
```
The first render after idle is slower: the worker machine is starting.

## If something fails
`fly logs -a shot-api` / `-a shot-worker`. Common causes: `decryption failed` (ENCRYPTION_KEY differs from the
one used to seed), `render_capacity_exceeded` (worker not reachable: private IPv6 not allocated, wrong
`WORKER_URL`, mismatched `WORKER_TOKEN`), worker OOM (raise `memory`).
