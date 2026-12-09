import 'server-only';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (see .env.example)`);
  return v;
}

/** Per-user caps; the dashboard is a demo, so keep them small. */
export const limits = {
  get keys() {
    return Number(process.env.MAX_KEYS_PER_USER) || 10;
  },
  get storageTargets() {
    return Number(process.env.MAX_STORAGE_TARGETS_PER_USER) || 5;
  },
};

/** Read lazily so `next build` does not need secrets. */
export const env = {
  get databaseUrl() {
    return required('DATABASE_URL');
  },
  get authSecret() {
    return required('BETTER_AUTH_SECRET');
  },
  get encryptionKey() {
    return required('ENCRYPTION_KEY');
  },
  get appUrl() {
    return process.env.PUBLIC_APP_URL ?? 'http://localhost:3000';
  },
  get apiUrl() {
    return process.env.PUBLIC_API_URL ?? 'http://localhost:8080';
  },
};
