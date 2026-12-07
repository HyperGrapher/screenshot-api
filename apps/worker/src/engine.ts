import type { RenderJob } from '@repo/schema';
import type { Effect } from 'effect';
import type { RenderError } from './errors';
import type { NetworkGuard } from './guard';

export interface RenderOutput {
  readonly bytes: Buffer;
  readonly mime: string;
  readonly timings: Record<string, number>;
}

/** PRD "Render engines": every engine renders a job under the network guard. */
export interface RenderEngine {
  readonly name: 'chromium' | 'obscura';
  start(): Promise<void>;
  render(job: RenderJob, guard: NetworkGuard): Effect.Effect<RenderOutput, RenderError>;
  healthy(): boolean;
  stop(): Promise<void>;
}

export const MIME: Record<string, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};
