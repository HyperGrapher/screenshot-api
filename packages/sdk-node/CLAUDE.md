# @repo/sdk-node

Thin Node client (PRD: "SDKs and MCP server"). Implemented in Phase 6.

- Test: `pnpm --filter @repo/sdk-node test`.
- Rules: zero runtime deps beyond `fetch`; types come from `@repo/schema`. Signing must pass `testdata/signing-vectors.json` (same vectors as Go and Python). ESM + CJS build when publishing; until then consumers import source.
