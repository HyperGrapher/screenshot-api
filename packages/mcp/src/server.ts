import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { RenderOptions, ScreenshotClient } from '@repo/sdk-node';
import { ScreenshotError } from '@repo/sdk-node';
import { z } from 'zod';

/** Images go into the agent's context, so keep them small: JPEG, rendered at a viewport at most this wide. */
export const MAX_WIDTH = 1280;

/** Renders larger than this come back as a link only: base64 in an image block can overflow a client's limits. */
export const MAX_INLINE_BYTES = 1_500_000;

/** The slice of the SDK the tools use (lets tests pass a fake). */
export type Renderer = Pick<ScreenshotClient, 'take' | 'takeJson'>;

const capture = {
  viewport_width: z
    .number()
    .int()
    .min(320)
    .max(MAX_WIDTH)
    .optional()
    .describe(`Viewport width in px (max ${MAX_WIDTH}).`),
  viewport_height: z
    .number()
    .int()
    .min(200)
    .max(2160)
    .optional()
    .describe('Viewport height in px.'),
  full_page: z.boolean().optional().describe('Capture the whole scrollable page.'),
  dark_mode: z.boolean().optional(),
  block_ads: z.boolean().optional(),
  block_cookie_banners: z.boolean().optional(),
  block_chats: z.boolean().optional(),
  delay: z
    .number()
    .min(0)
    .max(30)
    .optional()
    .describe('Seconds to wait after load (animations, lazy content).'),
};

function failure(e: unknown): CallToolResult {
  if (e instanceof ScreenshotError) {
    const retry = e.retryAfterSeconds ? ` Retry after ${e.retryAfterSeconds}s.` : '';
    return { isError: true, content: [{ type: 'text', text: `${e.code}: ${e.message}${retry}` }] };
  }
  return {
    isError: true,
    content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }],
  };
}

/** One render, returned as an inline JPEG plus a text block with the download link. */
async function shoot(client: Renderer, options: RenderOptions): Promise<CallToolResult> {
  try {
    const opts: RenderOptions = {
      ...options,
      format: 'jpeg',
      viewport_width: Math.min(options.viewport_width ?? MAX_WIDTH, MAX_WIDTH),
    };
    // Same options both times, so the second call is a cache hit: one render in total.
    const link = await client.takeJson(opts);
    if (link.size > MAX_INLINE_BYTES) {
      return {
        content: [
          {
            type: 'text',
            text: `Screenshot rendered (${link.size} bytes) but too large to return inline (limit ${MAX_INLINE_BYTES}). Download: ${link.url} (expires ${link.expires_at}). Try without full_page, or capture a smaller region.`,
          },
        ],
      };
    }
    const bytes = await client.take(opts);
    return {
      content: [
        { type: 'image', data: bytes.toString('base64'), mimeType: 'image/jpeg' },
        {
          type: 'text',
          text: `Screenshot (${link.size} bytes, JPEG, rendered at ≤${MAX_WIDTH}px viewport width${link.cache_hit ? ', cached' : ''}). Download: ${link.url} (expires ${link.expires_at})`,
        },
      ],
    };
  } catch (e) {
    return failure(e);
  }
}

export function createServer(client: Renderer): McpServer {
  const server = new McpServer({ name: 'screenshot-api', version: '0.0.0' });

  server.registerTool(
    'take_screenshot',
    {
      title: 'Take a screenshot',
      description: 'Render a public web page and return it as an image.',
      inputSchema: { url: z.string().url().describe('http(s) URL to capture.'), ...capture },
    },
    (args) => shoot(client, args),
  );

  server.registerTool(
    'take_element_screenshot',
    {
      title: 'Screenshot one element',
      description: 'Capture only the first element matching a CSS selector.',
      inputSchema: {
        url: z.string().url(),
        selector: z.string().min(1).max(500).describe('CSS selector, e.g. "#pricing".'),
        ...capture,
      },
    },
    (args) => shoot(client, args),
  );

  server.registerTool(
    'render_html',
    {
      title: 'Render HTML',
      description: 'Render an HTML string (no URL needed) and return it as an image.',
      inputSchema: { html: z.string().min(1).max(2_000_000), ...capture },
    },
    (args) => shoot(client, args),
  );

  return server;
}
