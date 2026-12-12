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
  // Loopback unless HOST says otherwise; a loopback server also checks the Host header.
  const host = process.env.HOST ?? '127.0.0.1';
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
  const extra = (process.env.MCP_ALLOWED_HOSTS ?? '').split(',').filter(Boolean);
  const allowedHosts = loopback
    ? [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, ...extra]
    : extra.length > 0
      ? extra
      : undefined;
  createHttpApp(baseUrl, { allowedHosts }).listen(port, host, () => {
    process.stderr.write(`screenshot-mcp: http://${host}:${port}/mcp -> ${baseUrl}\n`);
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
