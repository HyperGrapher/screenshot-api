import { loadConfig } from './config';
import { createChromiumEngine } from './engines/chromium';
import { createGuard } from './guard';
import { createWorkerServer } from './server';
import { createS3Store } from './storage';
import { setupTelemetry } from './telemetry';

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.warn(JSON.stringify({ time: new Date().toISOString(), msg, ...extra }));

const flushTelemetry = setupTelemetry();
const config = loadConfig();
const engine = createChromiumEngine({
  executablePath: config.chromePath,
  sandbox: config.chromeSandbox,
  maxResponseBytes: config.maxResponseBytes,
  maxJobBytes: config.maxJobBytes,
  log,
});
await engine.start();

const server = createWorkerServer({
  token: config.workerToken,
  concurrency: config.concurrency,
  engine,
  guard: createGuard(),
  store: createS3Store(config.storage),
  log,
});
server.listen(config.port, () =>
  log('worker listening', { port: config.port, concurrency: config.concurrency }),
);

// A rejected promise nobody awaited must not take every in-flight render down with it.
process.on('unhandledRejection', (reason) => log('unhandled rejection', { err: String(reason) }));
process.on('uncaughtException', (err) => {
  log('uncaught exception', { err: String(err), stack: err.stack });
  process.exit(1);
});

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) {
    log('second signal: exiting now');
    process.exit(1);
  }
  shuttingDown = true;
  log('draining', { max_ms: config.drainMs });
  // Stop taking renders (429, /healthz 503), let running ones finish, then close the browser.
  void server
    .drain(config.drainMs)
    .then(() => {
      server.close();
      return engine.stop();
    })
    .then(() => flushTelemetry())
    .finally(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
