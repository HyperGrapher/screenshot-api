import 'server-only';
import { requests } from '@repo/db';
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { protectedProcedure, router } from '../trpc';

const CURSOR = /^[0-9: .+-]+\|[0-9a-f-]{36}$/i;

/** Escape LIKE wildcards so a host filter of `_` matches a literal underscore. */
const escapeLike = (v: string) => v.replace(/[\\%_]/g, '\\$&');

export const requestsRouter = router({
  list: protectedProcedure
    .input(
      z.object({
        status: z.enum(['all', 'ok', 'error']).default('all'),
        cache: z.enum(['all', 'hit', 'miss']).default('all'),
        host: z.string().max(255).optional(),
        /** Opaque `<created_at>|<id>` from the previous page. */
        cursor: z.string().max(100).regex(CURSOR).optional(),
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const [cursorTs, cursorId] = input.cursor?.split('|') ?? [];
      const where = and(
        eq(requests.userId, ctx.userId),
        input.status === 'ok' ? lt(requests.status, 400) : undefined,
        input.status === 'error' ? gte(requests.status, 400) : undefined,
        input.cache === 'hit' ? eq(requests.cacheHit, true) : undefined,
        input.cache === 'miss' ? eq(requests.cacheHit, false) : undefined,
        input.host
          ? sql`${requests.targetHost} ilike ${`%${escapeLike(input.host)}%`} escape '\\'`
          : undefined,
        cursorTs && cursorId
          ? sql`(${requests.createdAt}, ${requests.id}) < (${cursorTs}::timestamptz, ${cursorId}::uuid)`
          : undefined,
      );
      // `created_at::text` keeps the microseconds a JS Date would cut off.
      const rows = await ctx.db
        .select({ row: requests, ts: sql<string>`${requests.createdAt}::text` })
        .from(requests)
        .where(where)
        .orderBy(desc(requests.createdAt), desc(requests.id))
        .limit(input.limit + 1);
      const more = rows.length > input.limit;
      const page = rows.slice(0, input.limit);
      const last = page.at(-1);
      return {
        items: page.map((r) => r.row),
        nextCursor: more && last ? `${last.ts}|${last.row.id}` : null,
      };
    }),
});
