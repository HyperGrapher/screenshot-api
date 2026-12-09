import 'server-only';
import { apiKeys } from '@repo/db';
import { TRPCError } from '@trpc/server';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Db } from './db';

/** The user's active key: the one asked for, or their newest. */
export async function pickKey(db: Db, userId: string, keyId?: string) {
  const [row] = await db
    .select()
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.userId, userId),
        isNull(apiKeys.revokedAt),
        keyId ? eq(apiKeys.id, keyId) : undefined,
      ),
    )
    .orderBy(desc(apiKeys.createdAt))
    .limit(1);
  if (!row)
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Create an API key first.' });
  return row;
}
