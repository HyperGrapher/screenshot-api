/**
 * Worker configuration, read once from the environment.
 *
 * Browsers are never downloaded: we depend on `playwright-core` (which ships no
 * browser) and launch the binary at CHROME_PATH (chrome-headless-shell in
 * production, the system Chrome locally and in CI).
 */
export interface StorageConfig {
  readonly endpoint: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
  readonly region: string;
}

export interface WorkerConfig {
  readonly chromePath: string;
  readonly concurrency: number;
  readonly port: number;
  /** Shared bearer token the Go API sends (private network in production). */
  readonly workerToken: string;
  /** Longest a shutdown waits for running renders (must exceed the 60 s job maximum). */
  readonly drainMs: number;
  /** Chromium's own sandbox. Off only where the host cannot provide user namespaces (e.g. root in a dev container). */
  readonly chromeSandbox: boolean;
  /** Largest single subresource the worker will buffer. */
  readonly maxResponseBytes: number;
  /** Everything a single job may download. */
  readonly maxJobBytes: number;
  readonly storage: StorageConfig;
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

function required(env: NodeJS.ProcessEnv, key: string, hint: string): string {
  const v = env[key];
  if (!v) throw new ConfigError(`${key} is not set; ${hint}`);
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const chromePath = required(
    env,
    'CHROME_PATH',
    'point it at a Chrome or chrome-headless-shell binary',
  );
  const workerToken = required(env, 'WORKER_TOKEN', "it must match the API's WORKER_TOKEN");
  const concurrency = Number(env.WORKER_CONCURRENCY ?? '1');
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new ConfigError(
      `WORKER_CONCURRENCY must be a positive integer, got ${env.WORKER_CONCURRENCY}`,
    );
  }
  const port = Number(env.WORKER_PORT ?? '8081');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new ConfigError(`WORKER_PORT must be a port number, got ${env.WORKER_PORT}`);
  }
  const maxResponseBytes = Number(env.WORKER_MAX_RESPONSE_BYTES ?? 25 * 1024 * 1024);
  const maxJobBytes = Number(env.WORKER_MAX_JOB_BYTES ?? 100 * 1024 * 1024);
  for (const [k, v] of [
    ['WORKER_MAX_RESPONSE_BYTES', maxResponseBytes],
    ['WORKER_MAX_JOB_BYTES', maxJobBytes],
  ] as const) {
    if (!Number.isInteger(v) || v < 1) throw new ConfigError(`${k} must be a positive integer`);
  }
  const drainMs = Number(env.WORKER_DRAIN_MS ?? 65_000);
  if (!Number.isInteger(drainMs) || drainMs < 0) {
    throw new ConfigError('WORKER_DRAIN_MS must be a non-negative integer (milliseconds)');
  }
  return {
    chromePath,
    drainMs,
    chromeSandbox: env.CHROME_SANDBOX !== 'false',
    maxResponseBytes,
    maxJobBytes,
    concurrency,
    port,
    workerToken,
    storage: {
      endpoint: env.R2_ENDPOINT ?? 'http://localhost:9000',
      accessKeyId: required(env, 'R2_ACCESS_KEY_ID', 'the object store credentials are needed'),
      secretAccessKey: required(
        env,
        'R2_SECRET_ACCESS_KEY',
        'the object store credentials are needed',
      ),
      bucket: env.R2_BUCKET ?? 'screenshots',
      region: env.R2_REGION ?? 'auto',
    },
  };
}
