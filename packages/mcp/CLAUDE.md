# @repo/mcp

MCP server on the official TypeScript MCP SDK and `@repo/sdk-node` (PRD: "SDKs and MCP server"). Implemented (Phase 6): stdio via `src/bin.ts`, Streamable HTTP via `--http [port]`.

- Test: `pnpm --filter @repo/mcp test`.
- Tools: `take_screenshot`, `take_element_screenshot`, `render_html`. Return a JPEG image block downscaled to ≤1280 px wide plus a text block with the presigned URL.
- Rules: no direct HTTP calls; go through the SDK. Access key comes from env (stdio) or the `Authorization` header (HTTP).
