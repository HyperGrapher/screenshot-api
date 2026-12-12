import 'server-only';
import { randomBytes } from 'node:crypto';
import { apiKeys, encrypt } from '@repo/db';
import { TRPCError } from '@trpc/server';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { env, limits } from '../env';
import { protectedProcedure, router } from '../trpc';

const id = z.object({ id: z.string().uuid() });

export const keysRouter = router({
  list: protectedProcedure.query(({ ctx }) =>
    ctx.db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        accessKey: apiKeys.accessKey,
        last4: apiKeys.secretKeyLast4,
        createdAt: apiKeys.createdAt,
        revokedAt: apiKeys.revokedAt,
        lastUsedAt: apiKeys.lastUsedAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.userId, ctx.userId))
      .orderBy(desc(apiKeys.createdAt)),
  ),

  /** The secret is returned exactly once, here. */
  create: protectedProcedure
    .input(z.object({ name: z.string().trim().min(1).max(60) }))
    .mutation(async ({ ctx, input }) => {
      const [{ n } = { n: 0 }] = await ctx.db
        .select({ n: sql<number>`count(*)::int` })
        .from(apiKeys)
        .where(and(eq(apiKeys.userId, ctx.userId), isNull(apiKeys.revokedAt)));
      if (n >= limits.keys) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: `You can have up to ${limits.keys} active keys. Revoke one first.`,
        });
      }
      const accessKey = `ak_${randomBytes(12).toString('hex')}`;
      const secretKey = `sk_${randomBytes(24).toString('base64url')}`;
      const [row] = await ctx.db
        .insert(apiKeys)
        .values({
          userId: ctx.userId,
          name: input.name,
          accessKey,
          secretKeyEnc: encrypt(secretKey, env.encryptionKey),
          secretKeyLast4: secretKey.slice(-4),
        })
        .returning({ id: apiKeys.id });
      return { id: row?.id, accessKey, secretKey };
    }),

  rename: protectedProcedure
    .input(id.extend({ name: z.string().trim().min(1).max(60) }))
    .mutation(async ({ ctx, input }) => {
      const rows = await ctx.db
        .update(apiKeys)
        .set({ name: input.name })
        .where(and(eq(apiKeys.id, input.id), eq(apiKeys.userId, ctx.userId)))
        .returning({ id: apiKeys.id });
      if (rows.length === 0) throw new TRPCError({ code: 'NOT_FOUND' });
    }),

  revoke: protectedProcedure.input(id).mutation(async ({ ctx, input }) => {
    const rows = await ctx.db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(apiKeys.id, input.id), eq(apiKeys.userId, ctx.userId), isNull(apiKeys.revokedAt)),
      )
      .returning({ id: apiKeys.id });
    if (rows.length === 0) throw new TRPCError({ code: 'NOT_FOUND' });
  }),
});
