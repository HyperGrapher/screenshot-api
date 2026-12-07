# apps/worker

Node + TypeScript render worker (PRD: "Render engines", "Job pipeline", "Security"). No public address; the Go API calls `POST /render` over Flycast with `WORKER_TOKEN`.

- Run: `pnpm --filter @repo/worker dev`. Test: `pnpm --filter @repo/worker test` (browser tests run only when `CHROME_PATH` is set).
- Browser: we depend on `playwright-core`, which never downloads browsers. Always launch with `executablePath: process.env.CHROME_PATH` via `loadConfig()`; never call `playwright install`.
- Stack: Effect-TS for scopes, timeouts, retries, semaphores; `@ghostery/adblocker-playwright` for blocking; engines `chromium` (default) and `obscura` behind the `RenderEngine` interface.
- Rules:
  - Every `BrowserContext` is created with `newContext()` so it closes in an Effect `Scope` finalizer.
  - Every request the page makes goes through the SSRF guard; keep `testdata/ssrf-cases.json` passing.
  - Upload results to R2 (MinIO locally, `R2_ENDPOINT`); the bucket stays private.
  - Limits: 60 s max job, 25 MB output, viewport ≤ 3840×2160, full page ≤ 16,384 px, injected CSS/JS ≤ 100 KB.
