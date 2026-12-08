// Nightly demo reset: clears what reviewers created so the next one starts from the seeded state.
//   DB: requests, jobs (and their webhook deliveries), usage counters, storage targets and every API
//       key of the demo user except the seeded one (DEMO_ACCESS_KEY), which is un-revoked and renamed.
//       Sessions are cleared and the login password is restored when a password is known.
//   R2: objects under renders/<demo user id>/ (skipped when R2_* is not set).
// Idempotent and scoped to the demo user. Run: pnpm --filter @repo/db reset
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { hashPassword } from 'better-auth/crypto';
import { and, eq, ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { account, apiKeys, jobs, requests, session, storageTargets, usageCounters } from './schema';

export const DEMO_USER_ID = 'demo-user';

type Db = ReturnType<typeof drizzle>;

export interface DbResetSummary {
  requests: number;
  jobs: number;
  usageCounters: number;
  storageTargets: number;
  apiKeys: number;
  /** Seeded keys that had been revoked or renamed and were restored. */
  restoredKeys: number;
  sessions: number;
  passwordRestored: boolean;
}

export async function resetDemoDb(
  db: Db,
  opts: { userId?: string; keepAccessKey: string; password?: string },
): Promise<DbResetSummary> {
  const userId = opts.userId ?? DEMO_USER_ID;
  // Hashing is slow and needs no transaction.
  const passwordHash = opts.password ? await hashPassword(opts.password) : undefined;
  return db.transaction(async (tx) => {
    const n = (rows: unknown[]) => rows.length;
    return {
      requests: n(
        await tx.delete(requests).where(eq(requests.userId, userId)).returning({ id: requests.id }),
      ),
      jobs: n(await tx.delete(jobs).where(eq(jobs.userId, userId)).returning({ id: jobs.id })),
      usageCounters: n(
        await tx
          .delete(usageCounters)
          .where(eq(usageCounters.userId, userId))
          .returning({ u: usageCounters.userId }),
      ),
      storageTargets: n(
        await tx
          .delete(storageTargets)
          .where(eq(storageTargets.userId, userId))
          .returning({ id: storageTargets.id }),
      ),
      apiKeys: n(
        await tx
          .delete(apiKeys)
          .where(and(eq(apiKeys.userId, userId), ne(apiKeys.accessKey, opts.keepAccessKey)))
          .returning({ id: apiKeys.id }),
      ),
      // A reviewer may have revoked or renamed the seeded key: without this the documented demo key stays dead.
      restoredKeys: n(
        await tx
          .update(apiKeys)
          .set({ revokedAt: null, name: 'Demo key' })
          .where(and(eq(apiKeys.userId, userId), eq(apiKeys.accessKey, opts.keepAccessKey)))
          .returning({ id: apiKeys.id }),
      ),
      sessions: n(
        await tx.delete(session).where(eq(session.userId, userId)).returning({ id: session.id }),
      ),
      passwordRestored: passwordHash
        ? n(
            await tx
              .update(account)
              .set({ password: passwordHash })
              .where(and(eq(account.userId, userId), eq(account.providerId, 'credential')))
              .returning({ id: account.id }),
          ) > 0
        : false,
    };
  });
}

export interface S3Config {
  endpoint: string;
  bucket: string;
  region?: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** Deletes every object under `prefix`; returns how many. */
export async function purgePrefix(cfg: S3Config, prefix: string): Promise<number> {
  if (!prefix.endsWith('/') || prefix.length < 3)
    throw new Error(`refusing to purge prefix "${prefix}"`);
  const s3 = new S3Client({
    endpoint: cfg.endpoint,
    region: cfg.region ?? 'auto',
    forcePathStyle: true,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });
  let deleted = 0;
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: cfg.bucket, Prefix: prefix, ContinuationToken: token }),
    );
    const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
    if (keys.length > 0) {
      await s3.send(
        new DeleteObjectsCommand({ Bucket: cfg.bucket, Delete: { Objects: keys, Quiet: true } }),
      );
      deleted += keys.length;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return deleted;
}

export function s3ConfigFromEnv(env: NodeJS.ProcessEnv): S3Config | null {
  const { R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = env;
  if (!R2_ENDPOINT || !R2_BUCKET || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) return null;
  return {
    endpoint: R2_ENDPOINT,
    bucket: R2_BUCKET,
    region: env.R2_REGION,
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
  };
}

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL must be set');
  const keep =
    process.env.DEMO_ACCESS_KEY ||
    (/@(localhost|127\.0\.0\.1)[:/]/.test(url) ? 'demo_access_key' : '');
  if (!keep) throw new Error('DEMO_ACCESS_KEY must be set (the key the reset keeps)');

  const sql = postgres(url, { max: 1 });
  try {
    const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
    const password = process.env.DEMO_PASSWORD || (isLocal ? 'demo-password' : undefined);
    const summary = await resetDemoDb(drizzle(sql), { keepAccessKey: keep, password });
    process.stdout.write(`reset: db ${JSON.stringify(summary)}\n`);
  } finally {
    await sql.end();
  }
  const s3 = s3ConfigFromEnv(process.env);
  if (s3) {
    const n = await purgePrefix(s3, `renders/${DEMO_USER_ID}/`);
    process.stdout.write(`reset: removed ${n} objects from ${s3.bucket}\n`);
  } else {
    process.stdout.write('reset: R2_* not set, skipped object purge\n');
  }
}

if (process.argv[1]?.endsWith('reset.ts')) {
  main().catch((e) => {
    process.stderr.write(`reset failed: ${e instanceof Error ? e.message : e}\n`);
    process.exit(1);
  });
}
