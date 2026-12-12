import { apiKeys, jobs, requests, storageTargets, user, webhookDeliveries } from '@repo/db';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appRouter } from './_app';

// Every router must scope rows by the signed-in user. Needs a local Postgres with migrations applied.
process.env.ENCRYPTION_KEY ??= 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const hasDb = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);

describe.skipIf(!hasDb)('tenant isolation', () => {
  const sql = postgres(url as string, { max: 2 });
  const db = drizzle(sql);
  const stamp = Date.now();
  const A = `authz-a-${stamp}`;
  const B = `authz-b-${stamp}`;
  const as = (userId: string | null) => appRouter.createCaller({ db: db as never, userId });
  let bKey: string;
  let bTarget: string;
  let bJob: string;

  beforeAll(async () => {
    for (const id of [A, B])
      await db.insert(user).values({ id, name: id, email: `${id}@test.local` });
    for (const id of [A, B]) {
      await db.insert(apiKeys).values({
        userId: id,
        name: `${id}-key`,
        accessKey: `ak_${id}`,
        secretKeyEnc: 'x',
        secretKeyLast4: 'abcd',
      });
    }
    [{ id: bKey }] = (await db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(eq(apiKeys.userId, B))) as [{ id: string }];
    [{ id: bTarget }] = (await db
      .insert(storageTargets)
      .values({ userId: B, kind: 's3', bucket: 'b-bucket', credentialsEnc: 'x' })
      .returning({ id: storageTargets.id })) as [{ id: string }];
    [{ id: bJob }] = (await db
      .insert(jobs)
      .values({ userId: B, options: {}, webhookUrl: 'https://b.example/hook' })
      .returning({ id: jobs.id })) as [{ id: string }];
    await db.insert(webhookDeliveries).values({ jobId: bJob, attempt: 1 });
    await db
      .insert(requests)
      .values({ userId: B, source: 'url', format: 'png', status: 200, targetHost: 'b.example' });
  });

  afterAll(async () => {
    await db.delete(user).where(inArray(user.id, [A, B]));
    await sql.end();
  });

  it('keys: A cannot revoke or rename B’s key', async () => {
    await expect(as(A).keys.revoke({ id: bKey })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(as(A).keys.rename({ id: bKey, name: 'pwned' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, bKey));
    expect(row?.revokedAt).toBeNull();
    expect(row?.name).toBe(`${B}-key`);
    expect((await as(A).keys.list()).map((k) => k.id)).not.toContain(bKey);
  });

  it('storage: A cannot see or remove B’s target', async () => {
    expect((await as(A).storage.list()).map((t) => t.id)).not.toContain(bTarget);
    await expect(as(A).storage.remove({ id: bTarget })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(
      await db.select().from(storageTargets).where(eq(storageTargets.id, bTarget)),
    ).toHaveLength(1);
  });

  it('jobs, requests and overview contain no rows of B', async () => {
    expect((await as(A).jobs.list()).map((j) => j.id)).not.toContain(bJob);
    expect((await as(A).requests.list({})).items.map((r) => r.userId)).not.toContain(B);
    const o = await as(A).overview.get();
    expect(o.recent.map((r) => r.userId)).not.toContain(B);
    // B's own view still works, so the checks above are not vacuous.
    expect((await as(B).jobs.list()).map((j) => j.id)).toContain(bJob);
    expect((await as(B).requests.list({})).items).toHaveLength(1);
  });

  it('playground: A cannot sign with B’s key', async () => {
    await expect(
      as(A).playground.signUrl({
        keyId: bKey,
        params: { url: 'https://example.com' },
        ttlSeconds: 60,
      }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(
      as(A).playground.render({ keyId: bKey, params: { url: 'https://example.com' } }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('every procedure rejects an anonymous caller', async () => {
    const anon = as(null);
    const calls: Array<() => Promise<unknown>> = [
      () => anon.keys.list(),
      () => anon.keys.create({ name: 'x' }),
      () => anon.keys.rename({ id: bKey, name: 'x' }),
      () => anon.keys.revoke({ id: bKey }),
      () => anon.storage.list(),
      () => anon.storage.remove({ id: bTarget }),
      () => anon.jobs.list(),
      () => anon.requests.list({}),
      () => anon.overview.get(),
      () => anon.playground.render({ params: {} }),
      () => anon.playground.signUrl({ params: {}, ttlSeconds: 60 }),
    ];
    for (const call of calls) await expect(call()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('create fails after the limit', async () => {
    const C = `authz-c-${stamp}`;
    await db.insert(user).values({ id: C, name: C, email: `${C}@test.local` });
    try {
      const c = as(C);
      const max = Number(process.env.MAX_KEYS_PER_USER) || 10;
      for (let i = 0; i < max; i++) await c.keys.create({ name: `k${i}` });
      await expect(c.keys.create({ name: 'one too many' })).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
      });
      // Revoking frees a slot.
      const [first] = await c.keys.list();
      await c.keys.revoke({ id: first?.id as string });
      await expect(c.keys.create({ name: 'again' })).resolves.toBeDefined();
    } finally {
      await db.delete(user).where(eq(user.id, C));
    }
  });
});
