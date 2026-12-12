# @repo/schema

The single contract: Zod render options and error codes (PRD: "Public API design", "Tech stack and decisions").

- Run: no runtime. Consumers import TypeScript source directly (`exports` points at `src/index.ts`).
- Build: `pnpm --filter @repo/schema build` (emits `generated/render-options.schema.json` and `error-codes.json` for the Go API, and Pydantic models for the Python SDK; there is no OpenAPI document).
- Test: `pnpm --filter @repo/schema test`.
- Rules: render options are defined here and nowhere else. After changing them, rebuild and commit the generated artifacts in the same commit. Every option needs a test for its default and its bounds.
