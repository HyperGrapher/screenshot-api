import type { RenderJob } from '@repo/schema';
import type { Effect } from 'effect';
import type { RenderError } from './errors';
import type { NetworkGuard } from './guard';

export interface RenderOutput {
  readonly bytes: Buffer;
  readonly mime: string;
  readonly timings: Record<string, number>;
  /**
   * True when the time budget cut the settle or lazy-load step short, so the image may show a
   * preloader or an unloaded section. Such a render is stored with `ttl=0` and never served from cache.
   */
  readonly truncated?: boolean;
}

/** Renders a job under the network guard. Chromium is the only implementation (ADR 0007); the interface lets tests fake it. */
export interface RenderEngine {
  start(): Promise<void>;
  render(job: RenderJob, guard: NetworkGuard): Effect.Effect<RenderOutput, RenderError>;
  healthy(): boolean;
  stop(): Promise<void>;
}
