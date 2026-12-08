/** tRPC error codes that will not succeed on a retry. */
const FINAL = new Set(['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'BAD_REQUEST']);

/** React Query retry rule: give up at once on client errors, retry network blips twice. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  const code = (error as { data?: { code?: string } } | null)?.data?.code;
  if (code && FINAL.has(code)) return false;
  return failureCount < 2;
}

export const isUnauthorized = (error: unknown) =>
  (error as { data?: { code?: string } } | null)?.data?.code === 'UNAUTHORIZED';
