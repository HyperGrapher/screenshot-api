/**
 * "Same site" without a public-suffix list: equal hostnames, or equal registrable domains by a
 * small heuristic (the last two labels, three when the second-level label looks like a country
 * registry, e.g. example.co.uk). Good enough to scope request headers and SameSite cookies to the
 * site the customer asked for; IP addresses and single-label hosts only match themselves.
 */
export function registrableDomain(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (/^[\d.]+$/.test(h) || h.includes(':')) return h;
  const labels = h.split('.');
  if (labels.length <= 2) return h;
  const [sld, tld] = [labels.at(-2) ?? '', labels.at(-1) ?? ''];
  const take = tld.length === 2 && sld.length <= 3 ? 3 : 2;
  return labels.slice(-take).join('.');
}

export function sameSite(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase() || registrableDomain(a) === registrableDomain(b);
}

export function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}
