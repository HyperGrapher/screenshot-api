import { describe, expect, it } from 'vitest';
import { jobsRefetchInterval } from './jobs';

describe('jobsRefetchInterval', () => {
  it('polls while a job is queued or running', () => {
    expect(jobsRefetchInterval([{ status: 'done' }, { status: 'running' }])).toBe(5_000);
    expect(jobsRefetchInterval([{ status: 'queued' }])).toBe(5_000);
  });
  it('stops when nothing is in flight', () => {
    expect(jobsRefetchInterval([{ status: 'succeeded' }, { status: 'failed' }])).toBe(false);
    expect(jobsRefetchInterval([])).toBe(false);
  });
});
