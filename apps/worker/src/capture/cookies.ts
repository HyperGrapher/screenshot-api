import type { RenderOptions } from '@repo/schema';
import { RenderError } from '../errors';

export function toCookies(o: RenderOptions) {
  return (o.cookies ?? []).map((c) => {
    if (!c.domain && !o.url) {
      throw new RenderError(
        'invalid_options',
        'Cookies need a domain when rendering html or markdown.',
      );
    }
    return {
      name: c.name,
      value: c.value,
      // With neither domain nor path, scope the cookie to the page URL.
      ...(c.domain ? { domain: c.domain, path: c.path ?? '/' } : { url: o.url as string }),
      ...(c.secure !== undefined ? { secure: c.secure } : {}),
      ...(c.http_only !== undefined ? { httpOnly: c.http_only } : {}),
      ...(c.same_site ? { sameSite: c.same_site } : {}),
      ...(c.expires ? { expires: c.expires } : {}),
    };
  });
}
