import 'server-only';
import { jobs, webhookDeliveries } from '@repo/db';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { protectedProcedure, router } from '../trpc';

export const jobsRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: jobs.id,
        status: jobs.status,
        errorCode: jobs.errorCode,
        webhookUrl: jobs.webhookUrl,
        createdAt: jobs.createdAt,
        finishedAt: jobs.finishedAt,
      })
      .from(jobs)
      .where(eq(jobs.userId, ctx.userId))
      .orderBy(desc(jobs.createdAt))
      .limit(50);
    if (rows.length === 0) return [];
    const deliveries = await ctx.db
      .select()
      .from(webhookDeliveries)
      .where(
        and(
          inArray(
            webhookDeliveries.jobId,
            rows.map((r) => r.id),
          ),
        ),
      )
      .orderBy(webhookDeliveries.attempt);
    return rows.map((r) => ({ ...r, deliveries: deliveries.filter((d) => d.jobId === r.id) }));
  }),
});
