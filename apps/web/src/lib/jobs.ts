/** Poll the jobs list only while something is still running; an idle tab should not keep Neon awake. */
export function jobsRefetchInterval(
  jobs: ReadonlyArray<{ status: string }> | undefined,
): number | false {
  if (!jobs) return 5_000; // first load / error: look again soon
  return jobs.some((j) => j.status === 'queued' || j.status === 'running') ? 5_000 : false;
}
