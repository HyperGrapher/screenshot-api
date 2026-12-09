import { describe, expect, it } from 'vitest';
import { fillDays } from './format';

describe('fillDays', () => {
  it('adds zero rows for empty days, oldest first', () => {
    const today = new Date('2026-03-03T12:00:00Z');
    const out = fillDays([{ day: '2026-03-01', total: 4, errors: 1 }], 4, today);
    expect(out.map((r) => r.day)).toEqual(['2026-02-28', '2026-03-01', '2026-03-02', '2026-03-03']);
    expect(out.map((r) => r.total)).toEqual([0, 4, 0, 0]);
  });
});
