import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CROSS_FIELD_RULES,
  LIMITS,
  OPTION_DEFAULTS,
  RenderJob,
  RenderOptions,
  RenderOptionsObject,
  statusFor,
} from './index';

const parse = (o: Record<string, unknown>) =>
  RenderOptions.safeParse({ url: 'https://example.com', ...o });

describe('RenderOptions defaults', () => {
  it('fills every default', () => {
    expect(RenderOptions.parse({ url: 'https://example.com' })).toEqual({
      url: 'https://example.com',
      format: 'png',
      image_quality: 80,
      pdf_paper_format: 'A4',
      pdf_landscape: false,
      viewport_width: 1280,
      viewport_height: 800,
      device_scale_factor: 1,
      full_page: false,
      block_ads: true,
      block_cookie_banners: false,
      block_chats: false,
      dark_mode: false,
      reduced_motion: false,
      wait_until_stable: true,
      delay: 0,
      timeout: 30,
      response_type: 'binary',
      cache: true,
      async: false,
    });
  });
});

describe('RenderOptions bounds', () => {
  it.each([
    ['viewport_width', 0, LIMITS.maxViewportWidth],
    ['viewport_height', 0, LIMITS.maxViewportHeight],
    ['image_quality', 0, 100],
    ['device_scale_factor', 0.5, 4],
    ['delay', -1, 30],
    ['timeout', 0, LIMITS.maxJobSeconds],
  ])('%s rejects below min and above max, accepts the max', (key, below, max) => {
    expect(parse({ [key]: below }).success).toBe(false);
    expect(parse({ [key]: max + 1 }).success).toBe(false);
    expect(parse({ [key]: max }).success).toBe(true);
  });

  it('rejects non-integer viewport and bad enums', () => {
    expect(parse({ viewport_width: 100.5 }).success).toBe(false);
    expect(parse({ format: 'gif' }).success).toBe(false);
    expect(parse({ engine: 'chromium' }).success).toBe(false); // there is no engine option
    expect(parse({ response_type: 'stream' }).success).toBe(false);
  });

  it('requires an http(s) url and rejects unknown keys', () => {
    expect(RenderOptions.safeParse({}).success).toBe(false);
    expect(parse({ url: 'file:///etc/passwd' }).success).toBe(false);
    expect(parse({ url: 'ftp://example.com' }).success).toBe(false);
    expect(parse({ nope: 1 }).success).toBe(false);
  });
});

describe('input and cross-field rules', () => {
  it('requires exactly one of url, html, markdown', () => {
    expect(RenderOptions.safeParse({}).success).toBe(false);
    expect(RenderOptions.safeParse({ html: '<p>x</p>' }).success).toBe(true);
    expect(RenderOptions.safeParse({ markdown: '# hi' }).success).toBe(true);
    expect(RenderOptions.safeParse({ url: 'https://example.com', html: '<p>x</p>' }).success).toBe(
      false,
    );
    expect(RenderOptions.safeParse({ html: '<p>x</p>', markdown: '# hi' }).success).toBe(false);
    expect(RenderOptions.safeParse({ html: '' }).success).toBe(false);
  });

  it('does not allow selector with pdf', () => {
    expect(parse({ format: 'pdf' }).success).toBe(true);
    expect(parse({ selector: '#a' }).success).toBe(true);
    expect(parse({ selector: '#a', format: 'pdf' }).success).toBe(false);
  });

  it('emits every cross-field rule into the generated JSON Schema', () => {
    const generated = JSON.parse(
      readFileSync(
        join(import.meta.dirname, '..', 'generated', 'render-options.schema.json'),
        'utf8',
      ),
    ) as { allOf: unknown[] };
    expect(generated.allOf).toHaveLength(CROSS_FIELD_RULES.length);
  });
});

describe('async and webhook_url', () => {
  const base = { url: 'https://example.com' };
  it('accepts a webhook with async', () => {
    expect(
      RenderOptions.safeParse({ ...base, async: true, webhook_url: 'https://hooks.example/x' })
        .success,
    ).toBe(true);
  });
  it('rejects a webhook without async=true', () => {
    for (const extra of [{}, { async: false }]) {
      const r = RenderOptions.safeParse({
        ...base,
        webhook_url: 'https://hooks.example/x',
        ...extra,
      });
      expect(r.success).toBe(false);
    }
  });
  it('only allows http(s) webhooks', () => {
    expect(
      RenderOptions.safeParse({ ...base, async: true, webhook_url: 'ftp://x.example/' }).success,
    ).toBe(false);
  });
});

describe('storage options', () => {
  const base = { url: 'https://example.com', storage: '3f1c0f0e-8d2b-4a52-9c57-0b7f6c7d9a11' };
  it('accepts a target id with an optional relative path', () => {
    expect(RenderOptions.safeParse(base).success).toBe(true);
    expect(RenderOptions.safeParse({ ...base, storage_path: 'shots/home.png' }).success).toBe(true);
  });
  it.each(['/abs.png', '../up.png', 'a/../b.png'])('rejects path %s', (storage_path) => {
    expect(RenderOptions.safeParse({ ...base, storage_path }).success).toBe(false);
  });
  it('requires storage for storage_path and a uuid target', () => {
    expect(RenderOptions.safeParse({ url: base.url, storage_path: 'x.png' }).success).toBe(false);
    expect(RenderOptions.safeParse({ url: base.url, storage: 'not-a-uuid' }).success).toBe(false);
  });
});

describe('input bounds', () => {
  const ok = (o: Record<string, unknown>) => RenderOptions.safeParse(o).success;
  it('html and markdown stop at maxInputChars', () => {
    expect(ok({ html: 'a'.repeat(LIMITS.maxInputChars) })).toBe(true);
    expect(ok({ html: 'a'.repeat(LIMITS.maxInputChars + 1) })).toBe(false);
    expect(ok({ markdown: 'a'.repeat(LIMITS.maxInputChars + 1) })).toBe(false);
  });
  it('cache_ttl, user_agent, headers and storage_path have upper bounds', () => {
    const url = 'https://example.com';
    expect(ok({ url, cache_ttl: LIMITS.maxCacheTtlSeconds })).toBe(true);
    expect(ok({ url, cache_ttl: LIMITS.maxCacheTtlSeconds + 1 })).toBe(false);
    expect(ok({ url, user_agent: 'a'.repeat(512) })).toBe(true);
    expect(ok({ url, user_agent: 'a'.repeat(513) })).toBe(false);
    const headers = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`X-H${i}`, 'v']));
    expect(ok({ url, headers: headers(50) })).toBe(true);
    expect(ok({ url, headers: headers(51) })).toBe(false);
    const storage = '123e4567-e89b-42d3-a456-426614174000';
    expect(ok({ url, storage, storage_path: 'a'.repeat(512) })).toBe(true);
    expect(ok({ url, storage, storage_path: 'a'.repeat(513) })).toBe(false);
  });
});

describe('page-control options', () => {
  it('bounds injected CSS/JS at 100 KB', () => {
    expect(parse({ styles: 'a'.repeat(LIMITS.maxInjectChars) }).success).toBe(true);
    expect(parse({ styles: 'a'.repeat(LIMITS.maxInjectChars + 1) }).success).toBe(false);
    expect(parse({ scripts: 'a'.repeat(LIMITS.maxInjectChars + 1) }).success).toBe(false);
  });

  it('validates selectors, headers and cookies', () => {
    expect(parse({ selector: '' }).success).toBe(false);
    expect(parse({ hide_selectors: Array(51).fill('.a') }).success).toBe(false);
    expect(parse({ hide_selectors: ['.a', '#b'] }).success).toBe(true);
    expect(parse({ headers: { 'X-Test': '1' } }).success).toBe(true);
    expect(parse({ headers: { 'bad header': '1' } }).success).toBe(false);
    expect(parse({ cookies: [{ name: 'a', value: 'b', same_site: 'Lax' }] }).success).toBe(true);
    expect(parse({ cookies: [{ name: 'a', value: 'b', same_site: 'Wild' }] }).success).toBe(false);
    expect(parse({ cookies: [{ name: 'a', value: 'b', extra: 1 }] }).success).toBe(false);
    expect(parse({ pdf_paper_format: 'B5' }).success).toBe(false);
  });
});

describe('generated JSON Schema', () => {
  it('restricts url to http(s) so non-Zod validators agree', () => {
    const json = z.toJSONSchema(RenderOptionsObject, { io: 'input' }) as unknown as {
      properties: { url: { pattern?: string } };
      additionalProperties?: boolean;
    };
    expect(new RegExp(json.properties.url.pattern ?? '$^', 'i').test('file:///etc/passwd')).toBe(
      false,
    );
    expect(new RegExp(json.properties.url.pattern ?? '$^', 'i').test('https://example.com')).toBe(
      true,
    );
    expect(json.additionalProperties).toBe(false);
  });
});

describe('error codes', () => {
  it('maps codes to HTTP status', () => {
    expect(statusFor('invalid_options')).toBe(400);
    expect(statusFor('signature_expired')).toBe(403);
    expect(statusFor('blocked_destination')).toBe(422);
    expect(statusFor('render_timeout')).toBe(503);
  });
});

describe('RenderJob', () => {
  const job = {
    job_id: 'j1',
    user_id: 'u1',
    cache_key: 'abc',
    object_key: 'renders/u1/abc.png',
    options: { url: 'https://example.com' },
    ttl_seconds: 3600,
    deadline: '2026-12-07T03:00:30.123456789Z',
  };

  it('accepts what the Go API sends (RFC 3339 with nanoseconds) and applies option defaults', () => {
    const parsed = RenderJob.parse(job);
    expect(parsed.options.format).toBe('png');
  });

  it('rejects bad deadlines and invalid options', () => {
    expect(RenderJob.safeParse({ ...job, deadline: 'tomorrow' }).success).toBe(false);
    expect(RenderJob.safeParse({ ...job, options: { url: 'file:///x' } }).success).toBe(false);
    expect(RenderJob.safeParse({ ...job, ttl_seconds: 0 }).success).toBe(false);
  });
});

describe('Zod agrees with testdata/option-cases.json', () => {
  type Case = { name: string; input: Record<string, unknown>; valid: boolean };
  const cases: Case[] = JSON.parse(
    readFileSync(join(__dirname, '../../../testdata/option-cases.json'), 'utf8'),
  );
  // Placeholders keep the fixture readable: {{long:N}} inside a string, {{headers:N}} as a whole value.
  const expand = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const h = /^\{\{headers:(\d+)\}\}$/.exec(v);
      if (h)
        return Object.fromEntries(Array.from({ length: Number(h[1]) }, (_, i) => [`X-H${i}`, 'v']));
      return v.replace(/\{\{long:(\d+)\}\}/, (_, n) => 'a'.repeat(Number(n)));
    }
    return v;
  };
  for (const c of cases) {
    it(c.name, () => {
      const input = Object.fromEntries(Object.entries(c.input).map(([k, v]) => [k, expand(v)]));
      expect(RenderOptions.safeParse(input).success).toBe(c.valid);
    });
  }
});

describe('OPTION_DEFAULTS', () => {
  it('lists the defaults the API applies', () => {
    expect(OPTION_DEFAULTS.cache).toBe(true);
    expect(OPTION_DEFAULTS.block_ads).toBe(true);
    expect(OPTION_DEFAULTS.full_page).toBe(false);
    expect(OPTION_DEFAULTS.format).toBe('png');
    expect(OPTION_DEFAULTS.url).toBeUndefined();
  });
});
