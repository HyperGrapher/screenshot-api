# @repo/mcp

MCP server on the official TypeScript MCP SDK and `@repo/sdk-node` (PRD: "SDKs and MCP server"). Implemented in Phase 6.

- Test: `pnpm --filter @repo/mcp test`.
- Tools: `take_screenshot`, `take_element_screenshot`, `render_html`. Return a JPEG image block downscaled to ≤1280 px wide plus a text block with the presigned URL.
- Rules: no direct HTTP calls; go through the SDK. Access key comes from env (stdio) or the `Authorization` header (HTTP).
