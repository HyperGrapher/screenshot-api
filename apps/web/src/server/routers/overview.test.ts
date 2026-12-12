import { user } from '@repo/db';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { overviewRouter } from './overview';

const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const hasDb = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);

describe.skipIf(!hasDb)('overview.get (database)', () => {
  const sql = postgres(url as string, { max: 1 });
  const db = drizzle(sql);
  const id = `ov-test-${Date.now()}`;
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, id));
    await sql.end();
  });

  it('p50 ignores accepted async jobs (202) and empty days are filled', async () => {
    await db.insert(user).values({ id, name: 't', email: `${id}@test.local` });
    await sql`insert into requests (user_id, source, format, status, duration_ms, cache_hit) values
      (${id}, 'url', 'png', 200, 1000, false),
      (${id}, 'url', 'png', 200, 3000, false),
      (${id}, 'url', 'png', 202, 5, false),
      (${id}, 'url', 'png', 202, 5, false),
      (${id}, 'url', 'png', 400, 2, false)`;
    const o = await overviewRouter.createCaller({ db: db as never, userId: id }).get();
    expect(o.stats.p50).toBe(2000); // median of 1000 and 3000; the 202s would give 5
    expect(o.perDay).toHaveLength(14);
    expect(o.perDay.at(-1)).toMatchObject({ total: 5, errors: 1 });
    expect(o.perDay[0]?.total).toBe(0);
  });
});
