import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { coerceQuery, LIMITS, RenderJob, RenderOptions, statusFor } from './index';

const parse = (o: Record<string, unknown>) =>
  RenderOptions.safeParse({ url: 'https://example.com', ...o });

describe('RenderOptions defaults', () => {
  it('fills every default', () => {
    expect(RenderOptions.parse({ url: 'https://example.com' })).toEqual({
      url: 'https://example.com',
      engine: 'chromium',
      format: 'png',
      image_quality: 80,
      viewport_width: 1280,
      viewport_height: 800,
      device_scale_factor: 1,
      full_page: false,
      block_ads: true,
      dark_mode: false,
      delay: 0,
      timeout: 30,
      response_type: 'binary',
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
    expect(parse({ engine: 'webkit' }).success).toBe(false);
    expect(parse({ response_type: 'stream' }).success).toBe(false);
  });

  it('requires an http(s) url and rejects unknown keys', () => {
    expect(RenderOptions.safeParse({}).success).toBe(false);
    expect(parse({ url: 'file:///etc/passwd' }).success).toBe(false);
    expect(parse({ url: 'ftp://example.com' }).success).toBe(false);
    expect(parse({ nope: 1 }).success).toBe(false);
  });
});

describe('generated JSON Schema', () => {
  it('restricts url to http(s) so non-Zod validators agree', () => {
    const json = z.toJSONSchema(RenderOptions, { io: 'input' }) as unknown as {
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

describe('coerceQuery', () => {
  it('types numbers and booleans, drops auth params', () => {
    const q = coerceQuery({
      url: 'https://example.com',
      full_page: 'true',
      block_ads: 'false',
      viewport_width: '800',
      access_key: 'k',
      signature: 's',
      expires: '1',
    });
    expect(q).toEqual({
      url: 'https://example.com',
      full_page: true,
      block_ads: false,
      viewport_width: 800,
    });
    expect(RenderOptions.safeParse(q).success).toBe(true);
  });

  it('leaves bad values as strings so validation fails', () => {
    const q = coerceQuery({ url: 'https://example.com', full_page: 'yes', delay: 'abc' });
    expect(RenderOptions.safeParse(q).success).toBe(false);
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
    expect(parsed.options.engine).toBe('chromium');
  });

  it('rejects bad deadlines and invalid options', () => {
    expect(RenderJob.safeParse({ ...job, deadline: 'tomorrow' }).success).toBe(false);
    expect(RenderJob.safeParse({ ...job, options: { url: 'file:///x' } }).success).toBe(false);
    expect(RenderJob.safeParse({ ...job, ttl_seconds: 0 }).success).toBe(false);
  });
});
