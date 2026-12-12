# @repo/mcp

MCP server on the official TypeScript MCP SDK and `@repo/sdk-node` (PRD: "SDKs and MCP server"). Implemented (Phase 6): stdio via `src/bin.ts`, Streamable HTTP via `--http [port]`.

- Test: `pnpm --filter @repo/mcp test`.
- Tools: `take_screenshot`, `take_element_screenshot`, `render_html`. Return a JPEG image block (rendered at a ≤1280 px viewport, not resampled) plus a text block with the presigned URL. Renders over 1.5 MB come back as the link only. One API call per tool call (bytes come from the presigned URL). HTTP mode binds 127.0.0.1 (override with `HOST`, `MCP_ALLOWED_HOSTS`).
- Rules: no direct HTTP calls; go through the SDK. Access key comes from env (stdio) or the `Authorization` header (HTTP).
