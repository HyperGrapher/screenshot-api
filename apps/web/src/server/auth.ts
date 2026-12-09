import 'server-only';
import * as schema from '@repo/db/schema';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { getDb } from './db';
import { env } from './env';

/**
 * Endpoints that would let one visitor lock out or take over the shared demo login (WEB-003). Sign-in,
 * sign-out and session reads stay. Disabled paths answer 404.
 */
export const DISABLED_AUTH_PATHS = [
  '/change-password',
  '/change-email',
  '/update-user',
  '/set-password',
  '/delete-user',
  '/revoke-sessions',
  '/revoke-other-sessions',
  '/request-password-reset',
  '/reset-password',
  '/link-social',
  '/unlink-account',
];

function create() {
  return betterAuth({
    database: drizzleAdapter(getDb(), { provider: 'pg', schema }),
    secret: env.authSecret,
    baseURL: env.authUrl,
    // Vercel preview deployments sign in from their own origin: list them in TRUSTED_ORIGINS.
    trustedOrigins: env.trustedOrigins,
    // Session lookups hit Neon on every tRPC call; a short cookie cache avoids most of them. A
    // revoked session stays valid for up to this long.
    session: { cookieCache: { enabled: true, maxAge: 60 } },
    // Seeded accounts only (PRD "Security"): nobody can register.
    emailAndPassword: { enabled: true, disableSignUp: true },
    disabledPaths: DISABLED_AUTH_PATHS,
    plugins: [nextCookies()],
  });
}

type Auth = ReturnType<typeof create>;
const g = globalThis as unknown as { __auth?: Auth };

export function getAuth(): Auth {
  g.__auth ??= create();
  return g.__auth;
}
