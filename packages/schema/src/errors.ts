import { z } from 'zod';

/** Error codes returned by the public API (PRD: "Public API design" → Errors). */
export const ERROR_STATUS = {
  invalid_options: 400,
  option_not_supported_by_engine: 400,
  missing_access_key: 401,
  invalid_access_key: 401,
  invalid_signature: 403,
  signature_expired: 403,
  navigation_failed: 422,
  selector_not_found: 422,
  blocked_destination: 422,
  job_not_found: 404,
  rate_limited: 429,
  quota_exceeded: 429,
  storage_upload_failed: 502,
  render_capacity_exceeded: 503,
  render_timeout: 503,
  internal_error: 500,
} as const;

export const ErrorCode = z.enum(
  Object.keys(ERROR_STATUS) as [keyof typeof ERROR_STATUS, ...(keyof typeof ERROR_STATUS)[]],
);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ApiError = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    details: z.unknown().optional(),
    request_id: z.string(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;

/** Codes that ship a `Retry-After` header. */
export const RETRY_AFTER_CODES: ReadonlySet<ErrorCode> = new Set([
  'rate_limited',
  'quota_exceeded',
  'render_capacity_exceeded',
  'render_timeout',
]);

export function statusFor(code: ErrorCode): number {
  return ERROR_STATUS[code];
}
