# Running locally (Windows, Neon + Cloudflare R2)

Everything runs on your machine; only Postgres (Neon) and object storage (R2) are remote.
Prerequisites: Node 22+, pnpm, Go (any recent version; the toolchain in `apps/api/go.mod` downloads itself),
and Google Chrome.

## 1. One-time setup

```powershell
pnpm install
copy .env.example .env      # then edit .env
```

Fill these in the root `.env` (the API, the worker and the db scripts all read this one file):

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Neon **pooled** URL |
| `DATABASE_URL_UNPOOLED` | Neon **direct** URL (used by migrations) |
| `ENCRYPTION_KEY` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` (base64, not hex) |
| `WORKER_TOKEN` | any long random string, e.g. `openssl rand -hex 32` |
| `R2_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` (no bucket in it) |
| `R2_BUCKET` | your private bucket name |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | an R2 API token with read/write on that bucket |
| `CHROME_PATH` | `C:\Program Files\Google\Chrome\Application\chrome.exe` |
| `DEMO_ACCESS_KEY` | any unique string, e.g. `demo_live_ab12cd34` (seed only) |

Leave `WORKER_URL` and `PORT` at their defaults (`http://localhost:8081`, `8080`).

```powershell
pnpm --filter @repo/db migrate
pnpm --filter @repo/db seed        # prints the demo secret key ONCE: save it
pnpm check:setup                   # verifies env, Chrome and an R2 write/read/delete
```

## 2. Run

```powershell
pnpm local
```

This starts the Go API (`:8080`), the worker (`:8081`) and the dashboard (`:3000`, open http://localhost:3000 and sign in with the seeded demo login) with prefixed logs; Ctrl+C stops all three.
The dashboard needs `BETTER_AUTH_SECRET` and `ENCRYPTION_KEY` (same as the API's) in the root `.env`.
To test the API directly, in another terminal:

```powershell
curl.exe -H "X-Access-Key: <DEMO_ACCESS_KEY>" "http://localhost:8080/v1/take?url=https://example.com" -o out.png
```

The API caches key lookups (including "not found") for 60 s. If you seed or change a key while the API is
running and still get `invalid_access_key`, wait a minute or restart it.

## Troubleshooting
- `decryption failed` in the API log: the key in the database was encrypted with a different `ENCRYPTION_KEY`.
  Delete the `demo_access_key` row in `api_keys` and run the seed again.
- `render_capacity_exceeded`: the API cannot reach the worker (not running, or `WORKER_TOKEN` differs).
- R2 `AccessDenied`/`NoSuchBucket`: check the token's bucket scope and `R2_BUCKET`.
- Windows Firewall may ask to allow `api.exe` / `node.exe` on first start; private networks only is enough.

## Later: hosting
`infra/Dockerfile.api` and `infra/Dockerfile.worker` are kept for a container host (Oracle Cloud VM, etc.).
They have not been built yet. Fly.io was dropped.

## Neon branch policy (`neon.ts`)

`neon.ts` at the repo root configures the Neon CLI (`@neon/config`, a dev dependency). Branches other than the
default get a 7-day expiry when created with `neon checkout <name>`; the default branch keeps the project defaults.
Nothing in the app imports it.
