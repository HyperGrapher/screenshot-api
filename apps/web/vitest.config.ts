import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // `server-only` throws outside a React Server Components build; tests import server modules directly.
    alias: { 'server-only': new URL('./src/test/server-only-stub.ts', import.meta.url).pathname },
  },
});
