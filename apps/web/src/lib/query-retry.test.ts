import { describe, expect, it } from 'vitest';
import { isUnauthorized, shouldRetry } from './query-retry';

const err = (code: string) => ({ data: { code } });

describe('shouldRetry', () => {
  it('does not retry client errors', () => {
    for (const c of ['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'BAD_REQUEST'])
      expect(shouldRetry(0, err(c))).toBe(false);
  });
  it('retries other failures twice', () => {
    expect(shouldRetry(0, new Error('network'))).toBe(true);
    expect(shouldRetry(1, err('INTERNAL_SERVER_ERROR'))).toBe(true);
    expect(shouldRetry(2, err('INTERNAL_SERVER_ERROR'))).toBe(false);
  });
  it('spots an expired session', () => {
    expect(isUnauthorized(err('UNAUTHORIZED'))).toBe(true);
    expect(isUnauthorized(err('NOT_FOUND'))).toBe(false);
  });
});
