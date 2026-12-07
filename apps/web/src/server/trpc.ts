import 'server-only';
import { initTRPC, TRPCError } from '@trpc/server';
import { getDb } from './db';
import { getSession } from './session';

export async function createContext() {
  const session = await getSession();
  return { db: getDb(), userId: session?.user.id ?? null };
}

const t = initTRPC.context<Awaited<ReturnType<typeof createContext>>>().create();

export const router = t.router;
export const protectedProcedure = t.procedure.use(({ ctx, next }) => {
  if (!ctx.userId) throw new TRPCError({ code: 'UNAUTHORIZED' });
  return next({ ctx: { ...ctx, userId: ctx.userId } });
});
