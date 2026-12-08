import 'server-only';
import { currentPeriod, plans, requests, subscriptions, usageCounters } from '@repo/db';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { protectedProcedure, router } from '../trpc';

const renamePeriod = (p: { start: Date; end: Date }) => ({
  periodStart: p.start,
  periodEnd: p.end,
});

export const overviewRouter = router({
  get: protectedProcedure.query(async ({ ctx }) => {
    const [stored] = await ctx.db
      .select({
        plan: plans.name,
        quota: plans.monthlyQuota,
        rate: plans.ratePerMinute,
        concurrency: plans.maxConcurrency,
        periodStart: subscriptions.periodStart,
        periodEnd: subscriptions.periodEnd,
      })
      .from(subscriptions)
      .innerJoin(plans, eq(plans.id, subscriptions.planId))
      .where(eq(subscriptions.userId, ctx.userId));
    // The stored period is only an anchor; the current one is derived (same rule as the API).
    const sub = stored
      ? { ...stored, ...renamePeriod(currentPeriod(stored.periodStart, stored.periodEnd)) }
      : undefined;

    const [usage] = sub
      ? await ctx.db
          .select()
          .from(usageCounters)
          .where(
            and(
              eq(usageCounters.userId, ctx.userId),
              eq(usageCounters.periodStart, sub.periodStart),
            ),
          )
      : [];

    const since = new Date(Date.now() - 14 * 86_400_000);
    const perDay = await ctx.db
      .select({
        day: sql<string>`to_char(date_trunc('day', ${requests.createdAt}), 'YYYY-MM-DD')`,
        total: sql<number>`count(*)::int`,
        errors: sql<number>`count(*) filter (where ${requests.status} >= 400)::int`,
      })
      .from(requests)
      .where(and(eq(requests.userId, ctx.userId), gte(requests.createdAt, since)))
      .groupBy(sql`1`)
      .orderBy(sql`1`);

    const [stats] = await ctx.db
      .select({
        total: sql<number>`count(*)::int`,
        hits: sql<number>`count(*) filter (where ${requests.cacheHit})::int`,
        p50: sql<
          number | null
        >`percentile_cont(0.5) within group (order by ${requests.durationMs}) filter (where not ${requests.cacheHit} and ${requests.status} < 400)`,
        p95: sql<
          number | null
        >`percentile_cont(0.95) within group (order by ${requests.durationMs}) filter (where not ${requests.cacheHit} and ${requests.status} < 400)`,
      })
      .from(requests)
      .where(and(eq(requests.userId, ctx.userId), gte(requests.createdAt, since)));

    const recent = await ctx.db
      .select()
      .from(requests)
      .where(eq(requests.userId, ctx.userId))
      .orderBy(desc(requests.createdAt))
      .limit(8);

    return {
      plan: sub ?? null,
      usage: usage
        ? { renders: usage.renders, cacheHits: usage.cacheHits, failures: usage.failures }
        : { renders: 0, cacheHits: 0, failures: 0 },
      perDay,
      stats: {
        total: stats?.total ?? 0,
        cacheHitRate: stats && stats.total > 0 ? stats.hits / stats.total : 0,
        p50: stats?.p50 != null ? Math.round(Number(stats.p50)) : null,
        p95: stats?.p95 != null ? Math.round(Number(stats.p95)) : null,
      },
      recent,
    };
  }),
});
