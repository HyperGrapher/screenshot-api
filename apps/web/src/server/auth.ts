import 'server-only';
import * as schema from '@repo/db/schema';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { getDb } from './db';
import { env } from './env';

function create() {
  return betterAuth({
    database: drizzleAdapter(getDb(), { provider: 'pg', schema }),
    secret: env.authSecret,
    baseURL: env.appUrl,
    // Seeded accounts only (PRD "Security"): nobody can register.
    emailAndPassword: { enabled: true, disableSignUp: true },
    plugins: [nextCookies()],
  });
}

type Auth = ReturnType<typeof create>;
const g = globalThis as unknown as { __auth?: Auth };

export function getAuth(): Auth {
  g.__auth ??= create();
  return g.__auth;
}
