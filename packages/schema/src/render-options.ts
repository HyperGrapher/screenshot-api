import { z } from 'zod';
import { DEFAULT_ENGINE, Engine } from './engine';

/** Hard limits (PRD: "Security" → Limits). Shared with the worker. */
export const LIMITS = {
  maxViewportWidth: 3840,
  maxViewportHeight: 2160,
  maxFullPageHeight: 16_384,
  maxOutputBytes: 25 * 1024 * 1024,
  maxJobSeconds: 60,
  maxInjectBytes: 100 * 1024,
} as const;

export const Format = z.enum(['png', 'jpeg', 'webp']);
export type Format = z.infer<typeof Format>;

export const ResponseType = z.enum(['binary', 'json', 'redirect']);
export type ResponseType = z.infer<typeof ResponseType>;

/**
 * Core render options (Phase 1). Values are JSON-typed: numbers are numbers and
 * flags are booleans. GET query strings go through `coerceQuery` first.
 * Later phases add device presets, selectors, cookies, styles, scripts, etc.
 */
export const RenderOptions = z
  .object({
    url: z
      .url({ protocol: /^https?$/ })
      // z.url's protocol check is not emitted to JSON Schema, so state it as a pattern too.
      .regex(/^https?:\/\//i)
      .describe('Page to capture (http or https).'),
    engine: Engine.default(DEFAULT_ENGINE).describe('Render engine.'),
    format: Format.default('png'),
    image_quality: z.number().int().min(1).max(100).default(80).describe('jpeg/webp quality.'),
    viewport_width: z.number().int().min(1).max(LIMITS.maxViewportWidth).default(1280),
    viewport_height: z.number().int().min(1).max(LIMITS.maxViewportHeight).default(800),
    device_scale_factor: z.number().min(1).max(4).default(1),
    full_page: z.boolean().default(false),
    block_ads: z.boolean().default(true),
    dark_mode: z.boolean().default(false),
    delay: z.number().min(0).max(30).default(0).describe('Extra seconds to wait after load.'),
    timeout: z
      .number()
      .min(1)
      .max(LIMITS.maxJobSeconds)
      .default(30)
      .describe('Whole-render budget in seconds.'),
    response_type: ResponseType.default('binary'),
  })
  .strict();

export type RenderOptions = z.output<typeof RenderOptions>;
export type RenderOptionsInput = z.input<typeof RenderOptions>;

/** Query parameters that belong to auth, not to the render options. */
export const AUTH_PARAMS = ['access_key', 'signature', 'expires'] as const;

type FieldKind = 'number' | 'boolean' | 'string';

function kindOf(field: z.ZodType): FieldKind {
  let def = (field as z.ZodType & { _zod: { def: { type: string; innerType?: z.ZodType } } })._zod
    .def;
  while (def.innerType) {
    def = (def.innerType as typeof field & { _zod: { def: typeof def } })._zod.def;
  }
  return def.type === 'number' || def.type === 'boolean' ? def.type : 'string';
}

const FIELD_KINDS = new Map<string, FieldKind>(
  Object.entries(RenderOptions.shape).map(([k, v]) => [k, kindOf(v as z.ZodType)]),
);

/**
 * Turn a flat string map (GET query) into JSON-typed options input. Auth params
 * are dropped; unknown keys pass through so `.strict()` can reject them.
 * Values that do not parse stay strings so validation reports them.
 */
export function coerceQuery(query: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(query)) {
    if ((AUTH_PARAMS as readonly string[]).includes(key)) continue;
    const kind = FIELD_KINDS.get(key);
    if (kind === 'boolean' && (value === 'true' || value === 'false')) {
      out[key] = value === 'true';
    } else if (kind === 'number' && value.trim() !== '' && Number.isFinite(Number(value))) {
      out[key] = Number(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}
