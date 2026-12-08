import { z } from 'zod';

/** Hard limits (PRD: "Security" → Limits). Shared with the worker. */
export const LIMITS = {
  maxViewportWidth: 3840,
  maxViewportHeight: 2160,
  maxFullPageHeight: 16_384,
  maxOutputBytes: 25 * 1024 * 1024,
  maxJobSeconds: 60,
  maxCacheTtlSeconds: 30 * 24 * 3600,
  maxInjectBytes: 100 * 1024,
  /** html / markdown input, in characters (JSON Schema counts characters, not bytes). */
  maxInputChars: 2 * 1024 * 1024,
} as const;

export const Format = z.enum(['png', 'jpeg', 'webp', 'pdf']);
export type Format = z.infer<typeof Format>;

export const ResponseType = z.enum(['binary', 'json', 'redirect']);
export type ResponseType = z.infer<typeof ResponseType>;

const Selector = z.string().min(1).max(500);
const Inject = z.string().max(LIMITS.maxInjectBytes);

export const Cookie = z
  .object({
    name: z.string().min(1).max(256),
    value: z.string().max(4096),
    /** Omit both `domain` and `path` to scope the cookie to the page URL. */
    domain: z.string().min(1).max(253).optional(),
    path: z.string().min(1).max(512).optional(),
    secure: z.boolean().optional(),
    http_only: z.boolean().optional(),
    same_site: z.enum(['Strict', 'Lax', 'None']).optional(),
    /** Unix seconds. */
    expires: z.number().int().positive().optional(),
  })
  .strict();
export type Cookie = z.infer<typeof Cookie>;

/**
 * Render options. Values are JSON-typed: numbers are numbers and flags are booleans. GET query
 * strings go through `coerceQuery` first. Cross-field rules are in `CROSS_FIELD_RULES`.
 */
/** http(s) URL with a plausible authority. Keep in step with the cases in testdata/option-cases.json. */
const HTTP_URL = /^https?:\/\/(?:\[[0-9a-fA-F:.]+\]|[^\s/?#@[\]:]+)(?::\d{1,5})?(?:[/?#]\S*)?$/i;

export const RenderOptionsObject = z
  .object({
    // --- input: exactly one of url | html | markdown ---
    url: z
      .url({ protocol: /^https?$/ })
      // z.url's checks are not emitted to JSON Schema, so state the shape as a pattern too (RE2-safe, so
      // Go enforces the same thing): scheme, a host (name, IPv4 or bracketed IPv6) with optional port, no spaces.
      .regex(HTTP_URL)
      .max(8192)
      .optional()
      .describe('Page to capture (http or https).'),
    html: z.string().min(1).max(LIMITS.maxInputChars).optional().describe('Inline HTML to render.'),
    markdown: z
      .string()
      .min(1)
      .max(LIMITS.maxInputChars)
      .optional()
      .describe('Markdown to render as a styled page.'),

    // --- output ---
    format: Format.default('png'),
    image_quality: z.number().int().min(1).max(100).default(80).describe('jpeg/webp quality.'),
    pdf_paper_format: z.enum(['A3', 'A4', 'Letter', 'Legal']).default('A4'),
    pdf_landscape: z.boolean().default(false),

    // --- viewport and capture target ---
    viewport_width: z.number().int().min(1).max(LIMITS.maxViewportWidth).default(1280),
    viewport_height: z.number().int().min(1).max(LIMITS.maxViewportHeight).default(800),
    device_scale_factor: z.number().min(1).max(4).default(1),
    full_page: z.boolean().default(false),
    selector: Selector.optional().describe(
      'Capture only the first element matching this CSS selector.',
    ),

    // --- clean capture ---
    block_ads: z.boolean().default(true),
    block_cookie_banners: z.boolean().default(false),
    block_chats: z.boolean().default(false),
    hide_selectors: z
      .array(Selector)
      .max(50)
      .optional()
      .describe('CSS selectors to hide before capture.'),

    // --- page control ---
    dark_mode: z.boolean().default(false),
    reduced_motion: z.boolean().default(false),
    delay: z.number().min(0).max(30).default(0).describe('Extra seconds to wait after load.'),
    wait_until_stable: z
      .boolean()
      .default(true)
      .describe(
        'After load, wait for preloaders to disappear, client-rendered content to appear and the page to stop changing (bounded). false captures right after load.',
      ),
    wait_for_selector: Selector.optional(),
    click_selector: Selector.optional().describe('Click this element before capture.'),
    styles: Inject.optional().describe('CSS injected into the page.'),
    scripts: Inject.optional().describe('JavaScript run in the page before capture.'),
    user_agent: z.string().min(1).max(512).optional(),
    headers: z
      .record(
        z
          .string()
          .regex(/^[A-Za-z0-9-]+$/)
          .max(100),
        z.string().max(4096),
      )
      // .refine is invisible to JSON Schema, so maxProperties states the same limit for Go.
      .refine((h) => Object.keys(h).length <= 50, 'at most 50 headers')
      .meta({ maxProperties: 50 })
      .optional()
      .describe(
        'Extra request headers. Sent only to the target site (the url you asked for and its same-site redirects and subresources), never to third-party hosts the page loads. Ignored for html and markdown input.',
      ),
    cookies: z.array(Cookie).max(50).optional(),

    // --- delivery ---
    timeout: z
      .number()
      .min(1)
      .max(LIMITS.maxJobSeconds)
      .default(30)
      .describe('Whole-render budget in seconds.'),
    response_type: ResponseType.default('binary'),
    cache: z
      .boolean()
      .default(true)
      .describe('Serve a fresh cached render when one exists. false forces a new render.'),
    cache_ttl: z
      .number()
      .int()
      .min(60)
      .max(LIMITS.maxCacheTtlSeconds)
      .optional()
      .describe('Seconds a cached render stays fresh. Defaults to the server setting (one day).'),
    async: z
      .boolean()
      .default(false)
      .describe(
        'Accept the request now (202) and render in the background; poll GET /v1/jobs/{id}.',
      ),
    webhook_url: z
      .url({ protocol: /^https?$/ })
      .regex(HTTP_URL)
      .max(2048)
      .optional()
      .describe('Called with a signed POST when an async job finishes. Requires async=true.'),
    storage: z
      .uuid()
      .optional()
      .describe('ID of one of your storage targets (S3 or R2). The render is also copied there.'),
    storage_path: z
      .string()
      .min(1)
      .max(512)
      // No lookahead: the same pattern runs in Go (RE2). `..` segments are excluded via `not`.
      .regex(/^[\x21-\x2e\x30-\x7e][\x20-\x7e]*$/, 'must be a relative path')
      .refine((v) => !/(^|\/)\.\.(\/|$)/.test(v), 'must not contain ..')
      .meta({ not: { pattern: '(^|/)\\.\\.(/|$)' } })
      .optional()
      .describe('Object key inside the storage target. Defaults to screenshots/<cache key>.<ext>.'),
  })
  .strict();

/**
 * Rules that span fields. Each has a Zod check and an equivalent JSON Schema fragment (merged into
 * `allOf` by scripts/generate.ts) so the Go API enforces exactly what Zod does.
 */
export const CROSS_FIELD_RULES: ReadonlyArray<{
  message: string;
  path: string;
  check: (o: z.output<typeof RenderOptionsObject>) => boolean;
  jsonSchema: Record<string, unknown>;
}> = [
  {
    message: 'Provide exactly one of url, html or markdown.',
    path: 'url',
    check: (o) => [o.url, o.html, o.markdown].filter((v) => v !== undefined).length === 1,
    jsonSchema: {
      oneOf: [{ required: ['url'] }, { required: ['html'] }, { required: ['markdown'] }],
    },
  },
  {
    message: 'selector cannot be combined with format=pdf.',
    path: 'selector',
    check: (o) => !(o.selector !== undefined && o.format === 'pdf'),
    jsonSchema: {
      not: { required: ['selector', 'format'], properties: { format: { const: 'pdf' } } },
    },
  },
  {
    message: 'webhook_url requires async=true.',
    path: 'webhook_url',
    check: (o) => o.webhook_url === undefined || o.async === true,
    jsonSchema: {
      // "webhook_url present implies async=true", written without if/then
      anyOf: [
        { not: { required: ['webhook_url'] } },
        { required: ['async'], properties: { async: { const: true } } },
      ],
    },
  },
  {
    message: 'storage_path requires storage.',
    path: 'storage_path',
    check: (o) => o.storage_path === undefined || o.storage !== undefined,
    jsonSchema: {
      anyOf: [{ not: { required: ['storage_path'] } }, { required: ['storage'] }],
    },
  },
];

export const RenderOptions = CROSS_FIELD_RULES.reduce<
  z.ZodType<z.output<typeof RenderOptionsObject>>
>(
  (schema, rule) =>
    schema.refine(rule.check as (o: unknown) => boolean, {
      message: rule.message,
      path: [rule.path],
    }),
  RenderOptionsObject,
);

export type RenderOptions = z.output<typeof RenderOptionsObject>;
export type RenderOptionsInput = z.input<typeof RenderOptionsObject>;

/** Query parameters that belong to auth, not to the render options. */
export const AUTH_PARAMS = ['access_key', 'signature', 'expires'] as const;

type FieldKind = 'number' | 'boolean' | 'string' | 'array' | 'other';

function kindOf(field: z.ZodType): FieldKind {
  let def = (field as z.ZodType & { _zod: { def: { type: string; innerType?: z.ZodType } } })._zod
    .def;
  while (def.innerType) {
    def = (def.innerType as typeof field & { _zod: { def: typeof def } })._zod.def;
  }
  switch (def.type) {
    case 'number':
    case 'boolean':
    case 'string':
    case 'array':
      return def.type;
    default:
      return 'other'; // enums are strings on the wire; records are POST-only
  }
}

const FIELD_KINDS = new Map<string, FieldKind>(
  Object.entries(RenderOptionsObject.shape).map(([k, v]) => [k, kindOf(v as z.ZodType)]),
);

/**
 * Turn a flat query map into JSON-typed options input. Auth params are dropped; unknown keys pass
 * through so `.strict()` can reject them. Values that do not parse stay strings so validation
 * reports them. Array options take repeated keys (`hide_selectors=a&hide_selectors=b`);
 * objects (`headers`, `cookies`) are only accepted in POST bodies.
 */
export function coerceQuery(
  query: Record<string, string | readonly string[]>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(query)) {
    if ((AUTH_PARAMS as readonly string[]).includes(key)) continue;
    const kind = FIELD_KINDS.get(key);
    const values = typeof raw === 'string' ? [raw] : [...raw];
    if (kind === 'array') {
      out[key] = values;
      continue;
    }
    const value = values[0] ?? '';
    if (values.length > 1)
      out[key] = values; // duplicate scalar: fails validation
    else if (kind === 'boolean' && (value === 'true' || value === 'false'))
      out[key] = value === 'true';
    else if (kind === 'number' && value.trim() !== '' && Number.isFinite(Number(value))) {
      out[key] = Number(value);
    } else out[key] = value;
  }
  return out;
}

/** What the API assumes for an option that is left out, taken from the Zod defaults. */
export const OPTION_DEFAULTS: Readonly<Record<string, unknown>> = RenderOptionsObject.parse({});
