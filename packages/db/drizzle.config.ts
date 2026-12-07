import { defineConfig } from 'drizzle-kit';

// pnpm runs this from packages/db, so load the repo-root .env (and .env.local) ourselves.
// Variables already set in the shell win.
for (const file of ['../../.env.local', '../../.env']) {
  try {
    process.loadEnvFile(file);
  } catch {
    // file missing: fine
  }
}

const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL must be set');

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  dbCredentials: { url },
  strict: true,
});
