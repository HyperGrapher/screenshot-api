import { user } from '@repo/db';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { requestsRouter } from './requests';

const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const hasDb = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);

describe.skipIf(!hasDb)('requests.list (database)', () => {
  const sql = postgres(url as string, { max: 1 });
  const db = drizzle(sql);
  const id = `req-test-${Date.now()}`;
  const caller = () => requestsRouter.createCaller({ db: db as never, userId: id });
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, id));
    await sql.end();
  });

  it('pages through rows that share a millisecond without loss or duplicates', async () => {
    await db.insert(user).values({ id, name: 't', email: `${id}@test.local` });
    // 7 rows within one millisecond (microsecond differences) plus 3 with an identical timestamp.
    await sql`insert into requests (user_id, source, format, status, target_host, created_at)
      select ${id}, 'url', 'png', 200, 'h_' || g, '2026-01-01 00:00:00.123000+00'::timestamptz + (g || ' microseconds')::interval
      from generate_series(1, 7) g`;
    await sql`insert into requests (user_id, source, format, status, target_host, created_at)
      select ${id}, 'url', 'png', 200, 'same', '2026-01-01 00:00:00.123900+00'::timestamptz from generate_series(1, 3)`;
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const page = await caller().list({ limit: 3, cursor });
      seen.push(...page.items.map((r) => r.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(10);
    expect(new Set(seen).size).toBe(10);
  });

  it('host filter treats _ literally', async () => {
    const out = await caller().list({ host: 'h_1' });
    expect(out.items.map((r) => r.targetHost)).toEqual(['h_1']);
    expect((await caller().list({ host: 'h%' })).items).toHaveLength(0);
  });
});
