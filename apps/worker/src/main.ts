import { loadConfig } from './config';

// Entry point. The HTTP server (POST /render), engines and SSRF guard land in Phase 1–3.
const config = loadConfig();
console.warn(
  `worker: chrome=${config.chromePath} concurrency=${config.concurrency} (not serving yet)`,
);
