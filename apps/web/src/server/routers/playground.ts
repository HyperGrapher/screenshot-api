import 'server-only';
import { apiKeys, decrypt } from '@repo/db';
import { TRPCError } from '@trpc/server';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { env } from '../env';
import { sign } from '../sign';
import { protectedProcedure, router } from '../trpc';

// Option values are strings here: they travel as a GET query, the same path a customer's URL takes.
const params = z
  .record(z.string().min(1).max(64), z.string().max(8192))
  .refine((p) => Object.keys(p).length <= 40, 'too many parameters');
const keyChoice = z.object({ keyId: z.string().uuid().optional() });

async function pickKey(
  db: Parameters<Parameters<typeof protectedProcedure.query>[0]>[0]['ctx']['db'],
  userId: string,
  keyId?: string,
) {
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

export const playgroundRouter = router({
  /** Renders through the Go API with the user's own key; the browser never talks to the API. */
  render: protectedProcedure
    .input(keyChoice.extend({ params }))
    .mutation(async ({ ctx, input }) => {
      const key = await pickKey(ctx.db, ctx.userId, input.keyId);
      const q = new URLSearchParams(input.params);
      q.delete('access_key');
      q.delete('signature');
      const started = Date.now();
      const res = await fetch(`${env.apiUrl}/v1/take?${q}`, {
        headers: { 'X-Access-Key': key.accessKey },
        signal: AbortSignal.timeout(90_000),
      }).catch((e: unknown) => {
        throw new TRPCError({
          code: 'BAD_GATEWAY',
          message: `Could not reach the API at ${env.apiUrl}: ${e instanceof Error ? e.message : e}`,
        });
      });
      const elapsedMs = Date.now() - started;
      const meta = {
        status: res.status,
        elapsedMs,
        requestId: res.headers.get('x-request-id'),
        cache: res.headers.get('x-cache'),
      };
      const type = res.headers.get('content-type') ?? '';
      if (res.ok && !type.includes('json')) {
        const buf = Buffer.from(await res.arrayBuffer());
        return {
          ...meta,
          ok: true as const,
          contentType: type,
          bytes: buf.length,
          data: buf.toString('base64'),
          json: null,
        };
      }
      const text = await res.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text.slice(0, 500) };
      }
      return {
        ...meta,
        ok: res.ok,
        contentType: type,
        bytes: text.length,
        data: null,
        json,
      };
    }),

  /** A signed GET URL for the same options, valid for `ttlSeconds`. */
  signUrl: protectedProcedure
    .input(
      keyChoice.extend({
        params,
        ttlSeconds: z
          .number()
          .int()
          .min(10)
          .max(7 * 86400),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const key = await pickKey(ctx.db, ctx.userId, input.keyId);
      const secret = decrypt(key.secretKeyEnc, env.encryptionKey);
      const entries = Object.entries(input.params).filter(
        ([k]) => !['access_key', 'signature', 'expires'].includes(k),
      );
      entries.push(['access_key', key.accessKey]);
      entries.push(['expires', String(Math.floor(Date.now() / 1000) + input.ttlSeconds)]);
      const signature = sign(secret, entries);
      const q = new URLSearchParams(entries);
      q.set('signature', signature);
      return { url: `${env.apiUrl}/v1/take?${q}` };
    }),
});
