import type * as dns from 'node:dns';
import type { LookupAddress } from 'node:dns';
import { Agent, fetch as undiciFetch } from 'undici';
import { BlockedDestination, type NetworkGuard } from './guard';

/**
 * HTTP client whose connections only ever go to addresses the guard vetted (DNS-rebinding defence,
 * ADR 0005). `lookup` runs at connect time inside the socket setup, so there is no gap between the
 * check and the connection. Redirects are never followed here: the caller guards each hop.
 */
export interface FetcherInit {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: Buffer | null;
  readonly timeoutMs: number;
}

export interface FetchedResponse {
  readonly status: number;
  /** Header values as seen on the wire; repeated headers (set-cookie) stay separate. */
  readonly headers: Array<[string, string]>;
  /** Body with any content-encoding already decoded. */
  readonly body: Buffer;
}

/** A subresource (or the whole job) is bigger than the worker is willing to hold in memory. */
export class ResponseTooLarge extends Error {
  override readonly name = 'ResponseTooLarge';
}

export interface FetcherLimits {
  /** One decoded response body (default 25 MiB). */
  readonly maxResponseBytes?: number;
  /** All bodies fetched for this job together (default 100 MiB). */
  readonly maxJobBytes?: number;
}
export const DEFAULT_MAX_RESPONSE_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_JOB_BYTES = 100 * 1024 * 1024;

export interface Fetcher {
  fetch(url: string, init: FetcherInit): Promise<FetchedResponse>;
  close(): Promise<void>;
}

type LookupCallback = (
  err: Error | null,
  address?: string | LookupAddress[],
  family?: number,
) => void;

export function createFetcher(
  guard: Pick<NetworkGuard, 'resolvePinned'>,
  limits: FetcherLimits = {},
): Fetcher {
  const maxResponse = limits.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const maxJob = limits.maxJobBytes ?? DEFAULT_MAX_JOB_BYTES;
  let jobBytes = 0;
  const resolvePinned = guard.resolvePinned?.bind(guard);
  const agent = new Agent({
    connect: resolvePinned
      ? {
          lookup: ((host: string, opts: { all?: boolean }, cb: LookupCallback) => {
            resolvePinned(host).then(
              (addrs) =>
                opts.all
                  ? cb(
                      null,
                      addrs.map((a) => ({ address: a.address, family: a.family })),
                    )
                  : cb(null, addrs[0]?.address, addrs[0]?.family),
              (e: unknown) => cb(e instanceof Error ? e : new Error(String(e))),
            );
          }) as unknown as NonNullable<typeof dns.lookup>,
        }
      : {},
    // One request per connection to a possibly hostile origin is not needed; keep-alive is bounded.
    keepAliveTimeout: 2_000,
    keepAliveMaxTimeout: 5_000,
  });

  return {
    async fetch(url, init) {
      const abort = new AbortController();
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(init.timeoutMs)]);
      const res = await undiciFetch(url, {
        method: init.method,
        headers: init.headers,
        body: init.body && init.body.length > 0 ? init.body : undefined,
        redirect: 'manual',
        dispatcher: agent,
        signal,
      });
      const headers: Array<[string, string]> = [];
      for (const [k, v] of res.headers) if (k !== 'set-cookie') headers.push([k, v]);
      for (const v of res.headers.getSetCookie()) headers.push(['set-cookie', v]);

      // Bounded read: the body is decoded (gzip and brotli included) as it streams, so a bomb is
      // stopped by its decoded size, and nothing larger than the cap is ever held in memory.
      const tooLarge = (what: string) => {
        abort.abort();
        return new ResponseTooLarge(what);
      };
      const declared = Number(res.headers.get('content-length') ?? 0);
      if (declared > maxResponse) throw tooLarge('response exceeds the size cap');
      const chunks: Buffer[] = [];
      let size = 0;
      if (res.body) {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          size += chunk.byteLength;
          if (size > maxResponse) throw tooLarge('response exceeds the size cap');
          if (jobBytes + size > maxJob)
            throw tooLarge('the page exceeds the total download budget');
          chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        }
      }
      jobBytes += size;
      return { status: res.status, headers, body: Buffer.concat(chunks, size) };
    },
    close: () => agent.close(),
  };
}

/** The `BlockedDestination` behind a failed fetch, if that is why it failed. */
export function blockedCause(e: unknown): BlockedDestination | undefined {
  for (let cur: unknown = e, depth = 0; cur && depth < 5; depth++) {
    if (cur instanceof BlockedDestination) return cur;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}
