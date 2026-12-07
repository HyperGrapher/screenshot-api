import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config';

describe('loadConfig', () => {
  it('reads CHROME_PATH and defaults concurrency to 1', () => {
    expect(loadConfig({ CHROME_PATH: '/usr/bin/chrome' })).toEqual({
      chromePath: '/usr/bin/chrome',
      concurrency: 1,
    });
  });

  it('requires CHROME_PATH', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
  });

  it('rejects a bad concurrency', () => {
    expect(() => loadConfig({ CHROME_PATH: '/x', WORKER_CONCURRENCY: '0' })).toThrow(ConfigError);
  });
});
