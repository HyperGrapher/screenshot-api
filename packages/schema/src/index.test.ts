import { describe, expect, it } from 'vitest';
import { DEFAULT_ENGINE, Engine } from './index';

describe('Engine', () => {
  it('defaults to chromium', () => {
    expect(Engine.parse(DEFAULT_ENGINE)).toBe('chromium');
  });

  it('rejects unknown engines', () => {
    expect(Engine.safeParse('webkit').success).toBe(false);
  });
});
