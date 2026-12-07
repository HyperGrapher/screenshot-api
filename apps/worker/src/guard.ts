import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Minimal SSRF guard (PRD "Security"): scheme allowlist plus a block on private, loopback,
 * link-local, multicast and reserved destinations, resolved through DNS. Every request the page
 * makes goes through `check`, including redirect hops.
 *
 * DNS rebinding: `check` is an early, readable verdict, but the authority is `resolvePinned`, which
 * the HTTP client calls at connect time (see pinned-fetch.ts). It resolves the name, refuses if ANY
 * answer is internal and returns only vetted addresses, so the connection goes to an address that
 * was checked, not to whatever a second lookup would say. ADR 0005.
 */
export type Verdict =
  | { ok: true }
  /** `unresolved` is a plain navigation failure (typo, dead domain); `blocked` is a policy refusal. */
  | { ok: false; kind: 'blocked' | 'unresolved'; reason: string };

export interface PinnedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

/** A policy refusal at connect time (the destination resolved to an internal address). */
export class BlockedDestination extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'BlockedDestination';
  }
}

export interface NetworkGuard {
  check(url: string): Promise<Verdict>;
  /**
   * Resolve `host` and return the addresses a connection may use. Throws `BlockedDestination` when
   * any answer is internal. Absent on test doubles; the HTTP client then uses the system resolver.
   */
  resolvePinned?(host: string): Promise<PinnedAddress[]>;
}

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64: can embed any IPv4
  ['100::', 64],
  ['fc00::', 7], // unique local, includes Fly's fdaa::/16
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** IPv4-mapped (`::ffff:a.b.c.d` or `::ffff:7f00:1`) and IPv4-compatible forms become plain IPv4. */
function unmap(address: string): { address: string; family: 'ipv4' | 'ipv6' } {
  const a = address.toLowerCase();
  const dotted = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (dotted?.[1]) return { address: dotted[1], family: 'ipv4' };
  // `::ffff:7f00:1` (mapped) and `::7f00:1` (compatible; what URL normalisation turns `[::127.0.0.1]` into)
  const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
  if (hex?.[1] && hex[2]) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return { address: `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, family: 'ipv4' };
  }
  return { address: a, family: 'ipv6' };
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true; // not an address: refuse rather than guess
  if (family === 4) return blocked.check(address, 'ipv4');
  const u = unmap(address);
  return blocked.check(u.address, u.family);
}

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'data:', 'blob:']);

export type Resolver = (host: string) => Promise<string[]>;

const defaultResolver: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((r) => r.address);

const stripHost = (h: string) => h.replace(/^\[|\]$/g, '').replace(/\.$/, '');
const isLocalName = (h: string) => h === 'localhost' || h.endsWith('.localhost');

export function createGuard(resolve: Resolver = defaultResolver): NetworkGuard {
  return {
    async resolvePinned(rawHost) {
      const host = stripHost(rawHost);
      if (isLocalName(host)) throw new BlockedDestination('destination is not a public address');
      const addresses = isIP(host) ? [host] : await resolve(host);
      if (addresses.length === 0) throw new Error('host did not resolve');
      if (addresses.some(isBlockedAddress)) {
        throw new BlockedDestination('destination is not a public address');
      }
      return addresses.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }));
    },
    async check(rawUrl) {
      let url: URL;
      try {
        url = new URL(rawUrl);
      } catch {
        return { ok: false, kind: 'blocked', reason: 'invalid URL' };
      }
      if (rawUrl === 'about:blank') return { ok: true };
      if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
        return { ok: false, kind: 'blocked', reason: `scheme ${url.protocol} is not allowed` };
      }
      if (url.protocol === 'data:' || url.protocol === 'blob:') return { ok: true };

      // WHATWG URL already normalises decimal/hex/octal IPv4 (http://2130706433/ → 127.0.0.1).
      const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
      // `localhost` and `*.localhost` are loopback by RFC 6761, whatever the resolver says.
      if (host === 'localhost' || host.endsWith('.localhost')) {
        return { ok: false, kind: 'blocked', reason: 'destination is not a public address' };
      }
      let addresses: string[];
      if (isIP(host)) {
        addresses = [host];
      } else {
        try {
          addresses = await resolve(host);
        } catch {
          return { ok: false, kind: 'unresolved', reason: 'host did not resolve' };
        }
        if (addresses.length === 0) {
          return { ok: false, kind: 'unresolved', reason: 'host did not resolve' };
        }
      }
      // Block if ANY answer is internal: a mixed answer is a rebinding setup.
      if (addresses.some(isBlockedAddress)) {
        return { ok: false, kind: 'blocked', reason: 'destination is not a public address' };
      }
      return { ok: true };
    },
  };
}
