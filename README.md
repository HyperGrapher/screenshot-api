# Screenshot API

A website screenshot API in the style of ScreenshotOne, built as a production-grade portfolio demo.
Send a URL, HTML or Markdown; get a PNG, JPEG, WebP or PDF back, with ads and cookie banners removed.

```bash
curl -G 'http://localhost:8080/v1/take' \
  -H 'X-Access-Key: YOUR_ACCESS_KEY' \
  --data-urlencode 'url=https://example.com' -o screenshot.png
```

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    SDK[Node / Python SDKs]
    MCP[MCP server]
    Dash[Dashboard<br/>Next.js]
  end
  API[Go API<br/>auth, validation, limits,<br/>cache, singleflight]
  Q[(Embedded NATS<br/>JetStream)]
  W[Worker<br/>Playwright + Chromium<br/>SSRF guard]
  PG[(Postgres<br/>Neon)]
  R2[(Object storage<br/>R2 / S3)]
  U[(User's own<br/>S3 / R2)]
  SDK --> API
  MCP --> SDK
  Dash -->|renders, server-side| API
  Dash -->|reads| PG
  API -->|keys, usage, request log| PG
  API --> Q --> W
  W -->|upload| R2
  API -->|presigned URL / copy| R2
  API -.->|optional copy| U
  W -.->|OTLP traces + metrics| O[(Grafana)]
  API -.->|OTLP traces + metrics| O
```

- **`apps/api` (Go):** public REST API, HMAC-signed URLs, validation against the JSON Schema generated from
  `packages/schema`, per-account rate limits and quotas, cache lookup, `singleflight` so identical
  concurrent requests share one render, async jobs with signed, retried webhooks.
- **`apps/worker` (Node, Effect):** renders with Playwright; every outbound request from the browser
  passes an SSRF guard (redirects included, covered by `testdata/ssrf-cases.json`).
- **`apps/web` (Next.js):** login, playground (snippets, signed URLs, with/without-blocking compare), API keys,
  request log, jobs and webhook deliveries, storage targets, usage; landing page and docs generated
  from the schema.
- **`packages/schema`:** one Zod schema is the contract for render options and error codes; JSON
  Schema is generated from it for Go and the Python models.
- **Clients:** `packages/sdk-node`, `sdks/python`, `packages/mcp` (stdio and Streamable HTTP).

## One trace per request

`OTEL_TRACES_EXPORTER=console` on the API and the worker, then
`node scripts/trace-waterfall.mjs <trace_id> api.err worker.err`. The trace id is the `X-Trace-Id`
response header. This is a real request (`full_page`, `delay=1`, cache bypassed):

![Trace waterfall: API request, render, queue wait, worker dispatch, worker steps](docs/images/trace.png)

With `OTEL_EXPORTER_OTLP_ENDPOINT` set, the same spans go to any OTLP backend; a Grafana dashboard is
in `infra/grafana/`. Design notes: `docs/adr/0006-observability.md`.

## Run it locally

Postgres (Neon or local) and an S3-compatible bucket (R2 or MinIO), then:

```bash
pnpm install
cp .env.example .env        # fill in the secrets, see docs/LOCAL.md
pnpm --filter @repo/db migrate && pnpm --filter @repo/db seed
pnpm local                  # API :8080, worker :8081, dashboard :3000
```

Full setup, including Windows and Neon: [`docs/LOCAL.md`](docs/LOCAL.md). Status and open items:
[`docs/HANDOFF.md`](docs/HANDOFF.md). Spec: [`docs/PRD.md`](docs/PRD.md).

## Checks

```bash
pnpm lint && pnpm typecheck && pnpm test
cd apps/api && go vet ./... && go test -race ./...
cd sdks/python && uv run pytest && uv run ruff check .
```

The demo account is reset nightly by `.github/workflows/demo-reset.yml` (`pnpm --filter @repo/db reset`).
