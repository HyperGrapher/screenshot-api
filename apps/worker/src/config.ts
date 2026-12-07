/**
 * Worker configuration, read once from the environment.
 *
 * Browsers are never downloaded: we depend on `playwright-core` (which ships no
 * browser) and launch the binary at CHROME_PATH (chrome-headless-shell in
 * production, the system Chrome locally and in CI).
 */
export interface WorkerConfig {
  readonly chromePath: string;
  readonly concurrency: number;
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const chromePath = env.CHROME_PATH;
  if (!chromePath) {
    throw new ConfigError(
      'CHROME_PATH is not set; point it at a Chrome or chrome-headless-shell binary',
    );
  }
  const concurrency = Number(env.WORKER_CONCURRENCY ?? '1');
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new ConfigError(
      `WORKER_CONCURRENCY must be a positive integer, got ${env.WORKER_CONCURRENCY}`,
    );
  }
  return { chromePath, concurrency };
}
