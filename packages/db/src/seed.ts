// Idempotent seed: plans, a demo account, its subscription and one API key.
// Local dev defaults are public and only valid against localhost.
import { randomBytes } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { encrypt } from './crypto';
import { account, apiKeys, plans, subscriptions, user } from './schema';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL must be set');
const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(url);

const encryptionKey =
  process.env.ENCRYPTION_KEY ||
  (isLocal ? Buffer.alloc(32, 'local-dev-only').toString('base64') : '');
if (!encryptionKey) throw new Error('ENCRYPTION_KEY must be set for non-local databases');

const accessKey = process.env.DEMO_ACCESS_KEY || (isLocal ? 'demo_access_key' : '');
const secretKey =
  process.env.DEMO_SECRET_KEY || (isLocal ? 'demo_secret_key' : randomBytes(24).toString('hex'));
if (!accessKey)
  throw new Error(
    'DEMO_ACCESS_KEY must be set for non-local databases (any unique string, e.g. demo_live_ab12cd34)',
  );

// Dashboard login for the demo user. Local default is public and only valid against localhost.
const demoEmail = process.env.DEMO_EMAIL || 'demo@example.com';
const demoPassword =
  process.env.DEMO_PASSWORD || (isLocal ? 'demo-password' : randomBytes(12).toString('base64url'));

const sql = postgres(url, { max: 1 });
const db = drizzle(sql);

const PLANS = [
  {
    id: 'free',
    name: 'Free',
    monthlyQuota: 100,
    ratePerMinute: 10,
    maxConcurrency: 1,
    features: {},
  },
  {
    id: 'pro',
    name: 'Pro',
    monthlyQuota: 10_000,
    ratePerMinute: 120,
    maxConcurrency: 4,
    features: { async: true },
  },
];

const now = new Date();
const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

await db.insert(plans).values(PLANS).onConflictDoNothing();
await db
  .insert(user)
  .values({ id: 'demo-user', name: 'Demo', email: demoEmail, emailVerified: true })
  .onConflictDoNothing();
await db
  .insert(subscriptions)
  .values({ userId: 'demo-user', planId: 'pro', periodStart, periodEnd })
  .onConflictDoNothing();
const passwordRow = await db
  .insert(account)
  .values({
    id: 'demo-credential',
    accountId: 'demo-user',
    providerId: 'credential',
    userId: 'demo-user',
    password: await hashPassword(demoPassword),
  })
  .onConflictDoNothing()
  .returning({ id: account.id });

const inserted = await db
  .insert(apiKeys)
  .values({
    userId: 'demo-user',
    name: 'Demo key',
    accessKey,
    secretKeyEnc: encrypt(secretKey, encryptionKey),
    secretKeyLast4: secretKey.slice(-4),
  })
  .onConflictDoNothing()
  .returning({ id: apiKeys.id });

console.warn(
  `seed: ok (access_key=${accessKey}${inserted.length && !isLocal ? ` secret_key=${secretKey}` : ''}; login ${demoEmail}${passwordRow.length && !isLocal ? ` password=${demoPassword}` : ''})`,
);
await sql.end();
