import { z } from 'zod';

/**
 * Render engines. The full render options schema lands in Phase 1; this file
 * is the single contract that the API, worker, SDKs and dashboard import.
 */
export const Engine = z.enum(['chromium', 'obscura']);
export type Engine = z.infer<typeof Engine>;

export const DEFAULT_ENGINE: Engine = 'chromium';
