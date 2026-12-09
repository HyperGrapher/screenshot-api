import 'server-only';
import { neon } from '@neondatabase/serverless';
import * as schema from '@repo/db/schema';
import { drizzle as drizzleNeon } from 'drizzle-orm/neon-http';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePg } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { env } from './env';

// Both drivers share the PgDatabase surface; typing the union directly makes method calls un-callable.
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

function create(): Db {
  const url = env.databaseUrl;
  // Neon speaks HTTP (serverless-friendly); a local Postgres speaks the wire protocol.
  if (/\.neon\.tech/.test(url)) return drizzleNeon(neon(url), { schema });
  return drizzlePg(postgres(url, { max: 5 }), { schema });
}

const g = globalThis as unknown as { __db?: Db };

/** One client per server process (survives hot reload in dev). */
export function getDb(): Db {
  g.__db ??= create();
  return g.__db;
}
