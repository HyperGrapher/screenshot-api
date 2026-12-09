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
const MAX_BODY = 64 * 1024;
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
      // The playground renders synchronously; these would change what the UI can show.
      for (const k of [
        'access_key',
        'signature',
        'async',
        'webhook_url',
        'storage',
        'storage_path',
      ])
        q.delete(k);
      // Always JSON: the browser gets a presigned URL instead of the bytes (Vercel caps a function
      // response at 4.5 MB, and renders are served through presigned URLs).
      q.set('response_type', 'json');
      const started = Date.now();
      const res = await fetch(`${env.apiUrl}/v1/take?${q}`, {
        headers: { 'X-Access-Key': key.accessKey },
        signal: AbortSignal.timeout(90_000),
      }).catch((e: unknown) => {
        console.error('playground: API unreachable', e);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: 'The render API is unreachable.' });
      });
      const elapsedMs = Date.now() - started;
      const text = (await res.text()).slice(0, MAX_BODY);
      let json: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>;
      } catch {
        // not JSON: report a short excerpt below
      }
      const meta = {
        status: res.status,
        elapsedMs,
        requestId: res.headers.get('x-request-id'),
      };
      if (res.ok && json && typeof json.url === 'string') {
        return {
          ...meta,
          ok: true as const,
          url: json.url,
          expiresAt: typeof json.expires_at === 'string' ? json.expires_at : null,
          contentType: typeof json.content_type === 'string' ? json.content_type : '',
          bytes: typeof json.size === 'number' ? json.size : 0,
          cache: json.cache_hit === true ? 'HIT' : 'MISS',
          error: null,
        };
      }
      return {
        ...meta,
        ok: false as const,
        url: null,
        expiresAt: null,
        contentType: '',
        bytes: 0,
        cache: null,
        error: json ?? { raw: text.slice(0, 500) },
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
