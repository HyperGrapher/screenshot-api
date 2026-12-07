import type { NextConfig } from 'next';

// pnpm/next run with cwd = apps/web; the repo-root .env is the single source of configuration.
for (const file of ['../../.env.local', '../../.env']) {
  try {
    process.loadEnvFile(file);
  } catch {
    // missing file: fine
  }
}

const nextConfig: NextConfig = {
  // Workspace packages export TypeScript source; Next compiles them.
  transpilePackages: ['@repo/schema', '@repo/ui', '@repo/db', '@repo/sdk-node'],
};

export default nextConfig;
