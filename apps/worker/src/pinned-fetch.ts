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

export interface Fetcher {
  fetch(url: string, init: FetcherInit): Promise<FetchedResponse>;
  close(): Promise<void>;
}

type LookupCallback = (
  err: Error | null,
  address?: string | LookupAddress[],
  family?: number,
) => void;

export function createFetcher(guard: Pick<NetworkGuard, 'resolvePinned'>): Fetcher {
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
      const res = await undiciFetch(url, {
        method: init.method,
        headers: init.headers,
        body: init.body && init.body.length > 0 ? init.body : undefined,
        redirect: 'manual',
        dispatcher: agent,
        signal: AbortSignal.timeout(init.timeoutMs),
      });
      const headers: Array<[string, string]> = [];
      for (const [k, v] of res.headers) if (k !== 'set-cookie') headers.push([k, v]);
      for (const v of res.headers.getSetCookie()) headers.push(['set-cookie', v]);
      return { status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) };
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
