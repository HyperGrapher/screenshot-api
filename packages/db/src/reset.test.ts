import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { purgePrefix, resetDemoDb, s3ConfigFromEnv } from './reset';
import { apiKeys, requests, user } from './schema';

// Needs a scratch Postgres with migrations applied (the cloud session has one; CI may not).
const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const hasDb = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);

describe('reset', () => {
  it('refuses to purge a broad prefix', async () => {
    const cfg = {
      endpoint: 'http://127.0.0.1:1',
      bucket: 'b',
      accessKeyId: 'a',
      secretAccessKey: 's',
    };
    await expect(purgePrefix(cfg, '')).rejects.toThrow(/refusing/);
    await expect(purgePrefix(cfg, 'renders')).rejects.toThrow(/refusing/);
  });

  it('reads S3 settings only when all are present', () => {
    expect(s3ConfigFromEnv({})).toBeNull();
    expect(
      s3ConfigFromEnv({
        R2_ENDPOINT: 'e',
        R2_BUCKET: 'b',
        R2_ACCESS_KEY_ID: 'a',
        R2_SECRET_ACCESS_KEY: 's',
      }),
    ).toMatchObject({ bucket: 'b' });
  });

  describe.skipIf(!hasDb)('database', () => {
    const sql = postgres(url as string, { max: 1 });
    const db = drizzle(sql);
    const id = `reset-test-${Date.now()}`;
    afterAll(async () => {
      await db.delete(user).where(eq(user.id, id));
      await sql.end();
    });

    it('clears requests and extra keys for the user but keeps the seeded key and other users', async () => {
      await db.insert(user).values({ id, name: 't', email: `${id}@test.local` });
      await db.insert(apiKeys).values([
        {
          userId: id,
          name: 'seed',
          accessKey: `${id}-keep`,
          secretKeyEnc: 'x',
          secretKeyLast4: '1234',
        },
        {
          userId: id,
          name: 'extra',
          accessKey: `${id}-drop`,
          secretKeyEnc: 'x',
          secretKeyLast4: '1234',
        },
      ]);
      await db
        .insert(requests)
        .values({ userId: id, source: 'url', engine: 'chromium', format: 'png', status: 200 });

      const summary = await resetDemoDb(db, { userId: id, keepAccessKey: `${id}-keep` });
      expect(summary).toMatchObject({ requests: 1, apiKeys: 1 });
      const left = await db.select().from(apiKeys).where(eq(apiKeys.userId, id));
      expect(left.map((k) => k.name)).toEqual(['seed']);
      // Idempotent.
      expect(await resetDemoDb(db, { userId: id, keepAccessKey: `${id}-keep` })).toMatchObject({
        requests: 0,
        apiKeys: 0,
      });
    });
  });
});
