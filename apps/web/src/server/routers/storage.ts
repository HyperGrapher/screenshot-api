import 'server-only';
import { encryptCredentials, storageTargets } from '@repo/db';
import { TRPCError } from '@trpc/server';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { env, limits } from '../env';
import { protectedProcedure, router } from '../trpc';

const target = z.object({
  kind: z.enum(['s3', 'r2']),
  endpoint: z.string().url().optional().or(z.literal('')),
  bucket: z.string().trim().min(3).max(63),
  region: z.string().trim().max(40).optional(),
  accessKeyId: z.string().trim().min(1).max(256),
  secretAccessKey: z.string().min(1).max(512),
});

export const storageRouter = router({
  list: protectedProcedure.query(({ ctx }) =>
    ctx.db
      .select({
        id: storageTargets.id,
        kind: storageTargets.kind,
        endpoint: storageTargets.endpoint,
        bucket: storageTargets.bucket,
        region: storageTargets.region,
      })
      .from(storageTargets)
      .where(eq(storageTargets.userId, ctx.userId)),
  ),

  create: protectedProcedure.input(target).mutation(async ({ ctx, input }) => {
    if (input.kind === 'r2' && !input.endpoint) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'R2 needs an endpoint URL.' });
    }
    const [{ n } = { n: 0 }] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(storageTargets)
      .where(eq(storageTargets.userId, ctx.userId));
    if (n >= limits.storageTargets) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: `You can have up to ${limits.storageTargets} storage targets. Remove one first.`,
      });
    }
    const [row] = await ctx.db
      .insert(storageTargets)
      .values({
        userId: ctx.userId,
        kind: input.kind,
        endpoint: input.endpoint || null,
        bucket: input.bucket,
        region: input.region || null,
        credentialsEnc: encryptCredentials(
          { access_key_id: input.accessKeyId, secret_access_key: input.secretAccessKey },
          env.encryptionKey,
        ),
      })
      .returning({ id: storageTargets.id });
    return row;
  }),

  remove: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const rows = await ctx.db
        .delete(storageTargets)
        .where(and(eq(storageTargets.id, input.id), eq(storageTargets.userId, ctx.userId)))
        .returning({ id: storageTargets.id });
      if (rows.length === 0) throw new TRPCError({ code: 'NOT_FOUND' });
    }),
});
