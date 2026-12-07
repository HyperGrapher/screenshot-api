import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Workspace packages export TypeScript source; Next compiles them.
  transpilePackages: ['@repo/schema', '@repo/ui'],
  typedRoutes: true,
};

export default nextConfig;
