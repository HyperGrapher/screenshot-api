import { z } from 'zod';

/** Render engines (ADR 0003): chromium is the default, obscura is opt-in. */
export const Engine = z.enum(['chromium', 'obscura']);
export type Engine = z.infer<typeof Engine>;

export const DEFAULT_ENGINE: Engine = 'chromium';
