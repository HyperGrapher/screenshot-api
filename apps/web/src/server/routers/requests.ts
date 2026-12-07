import 'server-only';
import { requests } from '@repo/db';
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { protectedProcedure, router } from '../trpc';

export const requestsRouter = router({
  list: protectedProcedure
    .input(
      z.object({
        status: z.enum(['all', 'ok', 'error']).default('all'),
        cache: z.enum(['all', 'hit', 'miss']).default('all'),
        engine: z.string().max(20).optional(),
        host: z.string().max(255).optional(),
        before: z.string().datetime().optional(),
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where = and(
        eq(requests.userId, ctx.userId),
        input.status === 'ok' ? lt(requests.status, 400) : undefined,
        input.status === 'error' ? gte(requests.status, 400) : undefined,
        input.cache === 'hit' ? eq(requests.cacheHit, true) : undefined,
        input.cache === 'miss' ? eq(requests.cacheHit, false) : undefined,
        input.engine ? eq(requests.engine, input.engine) : undefined,
        input.host ? sql`${requests.targetHost} ilike ${`%${input.host}%`}` : undefined,
        input.before ? lt(requests.createdAt, new Date(input.before)) : undefined,
      );
      const rows = await ctx.db
        .select()
        .from(requests)
        .where(where)
        .orderBy(desc(requests.createdAt))
        .limit(input.limit + 1);
      const more = rows.length > input.limit;
      const items = rows.slice(0, input.limit);
      return { items, nextBefore: more ? items.at(-1)?.createdAt.toISOString() : null };
    }),
});
