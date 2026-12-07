#!/usr/bin/env -S npx tsx
/**
 * stdio (default): SCREENSHOT_ACCESS_KEY and SCREENSHOT_API_URL come from the environment.
 * HTTP: `--http [port]` serves Streamable HTTP at /mcp; the key comes from the Authorization header.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ScreenshotClient } from '@repo/sdk-node';
import { createHttpApp } from './http';
import { createServer } from './server';

const baseUrl = process.env.SCREENSHOT_API_URL ?? 'http://localhost:8080';
const httpAt = process.argv.indexOf('--http');

if (httpAt >= 0) {
  const port = Number(process.argv[httpAt + 1]) || Number(process.env.PORT) || 8090;
  createHttpApp(baseUrl).listen(port, () => {
    process.stderr.write(`screenshot-mcp: http://localhost:${port}/mcp -> ${baseUrl}\n`);
  });
} else {
  const accessKey = process.env.SCREENSHOT_ACCESS_KEY;
  if (!accessKey) {
    process.stderr.write('SCREENSHOT_ACCESS_KEY is not set.\n');
    process.exit(1);
  }
  await createServer(new ScreenshotClient({ accessKey, baseUrl })).connect(
    new StdioServerTransport(),
  );
}
