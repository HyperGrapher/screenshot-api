import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config';

const base = {
  CHROME_PATH: '/usr/bin/chrome',
  WORKER_TOKEN: 'tok',
  R2_ACCESS_KEY_ID: 'id',
  R2_SECRET_ACCESS_KEY: 'secret',
};

describe('loadConfig', () => {
  it('reads required values and applies defaults', () => {
    expect(loadConfig(base)).toEqual({
      chromePath: '/usr/bin/chrome',
      concurrency: 1,
      port: 8081,
      workerToken: 'tok',
      storage: {
        endpoint: 'http://localhost:9000',
        accessKeyId: 'id',
        secretAccessKey: 'secret',
        bucket: 'screenshots',
        region: 'auto',
      },
    });
  });

  it.each(['CHROME_PATH', 'WORKER_TOKEN', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'])(
    'requires %s',
    (key) => {
      const env: Record<string, string> = { ...base };
      delete env[key];
      expect(() => loadConfig(env)).toThrow(ConfigError);
    },
  );

  it('rejects a bad concurrency or port', () => {
    expect(() => loadConfig({ ...base, WORKER_CONCURRENCY: '0' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, WORKER_PORT: '70000' })).toThrow(ConfigError);
  });
});
