import type { ErrorCode } from '@repo/schema';

/** A failure that maps to a public API error code (packages/schema). */
export class RenderError extends Error {
  override readonly name = 'RenderError';
  constructor(
    readonly code: ErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Playwright's timeout errors are recognised by name. */
export const isTimeout = (e: unknown): boolean => e instanceof Error && e.name === 'TimeoutError';
