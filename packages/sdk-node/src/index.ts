import type { RenderOptionsInput } from '@repo/schema';
import { type QueryPairs, signQuery } from './sign';

export type { RenderOptionsInput as RenderOptions } from '@repo/schema';
export type { QueryPairs, VerifyWebhookOptions } from './sign';
export { canonicalQuery, signQuery, verifyWebhook } from './sign';

export interface ClientConfig {
  accessKey: string;
  /** Needed only for `generateSignedUrl`. */
  secretKey?: string;
  /** e.g. `https://api.example.com`. */
  baseUrl: string;
  fetch?: typeof fetch;
  /** Per-request timeout. Default 90 s. */
  timeoutMs?: number;
}

export interface JsonResult {
  url: string;
  expires_at: string;
  content_type: string;
  size: number;
  cache_hit: boolean;
  stored?: { bucket: string; key: string };
}

export interface AsyncAccepted {
  job_id: string;
  status: 'queued';
  status_url: string;
}

export interface Job {
  job_id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  created_at: string;
  finished_at?: string;
  result?: { url: string; expires_at: string };
  stored?: { bucket: string; key: string };
  error?: { code: string; message: string };
}

/** The API's `{ error: { code, message, request_id } }` envelope as an exception. */
export class ScreenshotError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly requestId?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ScreenshotError';
  }
}

export interface SignedUrlOptions {
  /** Seconds the link stays valid. Default 3600. Pass `null` for no expiry. */
  expiresIn?: number | null;
  /** Unix seconds; injectable for tests. */
  now?: number;
}

type Opts = RenderOptionsInput;
/** `take` and `takeJson` are synchronous; use `takeAsync` for queued renders. */
type SyncOpts = Omit<RenderOptionsInput, 'async' | 'webhook_url'>;

export class ScreenshotClient {
  readonly #cfg: Required<Pick<ClientConfig, 'timeoutMs'>> & ClientConfig;

  constructor(cfg: ClientConfig) {
    if (!cfg.accessKey) throw new Error('accessKey is required');
    this.#cfg = { timeoutMs: 90_000, ...cfg, baseUrl: cfg.baseUrl.replace(/\/+$/, '') };
  }

  /** Render and return the file bytes. */
  async take(options: SyncOpts): Promise<Buffer> {
    const res = await this.#post({
      ...options,
      async: false,
      webhook_url: undefined,
      response_type: 'binary',
    });
    return Buffer.from(await res.arrayBuffer());
  }

  /** Render and return a presigned download URL plus metadata. */
  async takeJson(options: SyncOpts): Promise<JsonResult> {
    const res = await this.#post({
      ...options,
      async: false,
      webhook_url: undefined,
      response_type: 'json',
    });
    return (await res.json()) as JsonResult;
  }

  /** Fetch a presigned `url` from `takeJson` (a plain GET: no key, no API call, no rate limit). */
  async download(url: string): Promise<Buffer> {
    const res = await fetch(url, { signal: AbortSignal.timeout(this.#cfg.timeoutMs) });
    if (!res.ok) {
      throw new ScreenshotError(
        'download_failed',
        `Download failed (HTTP ${res.status}).`,
        res.status,
      );
    }
    return Buffer.from(await res.arrayBuffer());
  }

  /** Queue a render. Poll `getJob`, or pass `webhookUrl` to be called when it finishes. */
  async takeAsync(options: Opts, extra: { webhookUrl?: string } = {}): Promise<AsyncAccepted> {
    const res = await this.#post({
      ...options,
      async: true,
      ...(extra.webhookUrl ? { webhook_url: extra.webhookUrl } : {}),
    });
    return (await res.json()) as AsyncAccepted;
  }

  async getJob(id: string): Promise<Job> {
    const res = await this.#request(`/v1/jobs/${encodeURIComponent(id)}`, { method: 'GET' });
    return (await res.json()) as Job;
  }

  /**
   * A GET URL anyone can open until it expires, without seeing the secret. Only scalar and
   * array options fit in a query string; `headers` and `cookies` need `take()` (POST).
   */
  generateSignedUrl(options: Opts, opts: SignedUrlOptions = {}): string {
    const { secretKey, accessKey, baseUrl } = this.#cfg;
    if (!secretKey) throw new Error('secretKey is required to sign URLs');
    const pairs: [string, string][] = [];
    for (const [k, v] of Object.entries(options)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) {
        for (const item of v) {
          if (typeof item === 'object')
            throw new Error(`"${k}" cannot be sent in a query string; use take()`);
          pairs.push([k, String(item)]);
        }
      } else if (typeof v === 'object') {
        throw new Error(`"${k}" cannot be sent in a query string; use take()`);
      } else pairs.push([k, String(v)]);
    }
    pairs.push(['access_key', accessKey]);
    const ttl = opts.expiresIn === undefined ? 3600 : opts.expiresIn;
    if (ttl !== null) {
      pairs.push(['expires', String(Math.floor(opts.now ?? Date.now() / 1000) + ttl)]);
    }
    const signature = signQuery(secretKey, pairs as QueryPairs);
    const q = new URLSearchParams(pairs);
    q.set('signature', signature);
    return `${baseUrl}/v1/take?${q}`;
  }

  #post(body: Opts & Record<string, unknown>): Promise<Response> {
    return this.#request('/v1/take', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async #request(path: string, init: RequestInit): Promise<Response> {
    const f = this.#cfg.fetch ?? fetch;
    const res = await f(`${this.#cfg.baseUrl}${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), 'x-access-key': this.#cfg.accessKey },
      signal: AbortSignal.timeout(this.#cfg.timeoutMs),
    });
    if (res.ok) return res;
    let code = 'unknown_error';
    let message = res.statusText;
    let requestId = res.headers.get('x-request-id') ?? undefined;
    try {
      const j = (await res.json()) as {
        error?: { code?: string; message?: string; request_id?: string };
      };
      code = j.error?.code ?? code;
      message = j.error?.message ?? message;
      requestId = j.error?.request_id ?? requestId;
    } catch {
      // non-JSON error body
    }
    const retry = Number(res.headers.get('retry-after'));
    throw new ScreenshotError(
      code,
      message,
      res.status,
      requestId,
      Number.isFinite(retry) && retry > 0 ? retry : undefined,
    );
  }
}
