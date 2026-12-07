import { z } from 'zod';
import { ErrorCode } from './errors';
import { RenderOptions } from './render-options';

/**
 * Worker contract: the API sends a RenderJob to `POST /render` (bearer WORKER_TOKEN) and the worker
 * answers with RenderResult, 429 when at capacity, or `{ error: { code, message } }`.
 * The Go API mirrors these shapes in `internal/jobs`; keep both in step.
 */
export const RenderJob = z.object({
  job_id: z.string().min(1),
  user_id: z.string().min(1),
  cache_key: z.string().min(1),
  /** Where the worker uploads the render, e.g. `renders/{user_id}/{cache_key}.png`. */
  object_key: z.string().min(1),
  options: RenderOptions,
  /** Freshness window written to the object's `ttl` metadata. */
  ttl_seconds: z.number().int().positive(),
  /** Jobs whose deadline has passed are dropped. RFC 3339. */
  deadline: z.iso.datetime({ offset: true }),
});
export type RenderJob = z.infer<typeof RenderJob>;

export const RenderResult = z.object({
  key: z.string(),
  size: z.number().int().nonnegative(),
  mime: z.string(),
  timings: z.record(z.string(), z.number()).optional(),
});
export type RenderResult = z.infer<typeof RenderResult>;

export const WorkerError = z.object({
  error: z.object({ code: ErrorCode, message: z.string() }),
});
export type WorkerError = z.infer<typeof WorkerError>;
