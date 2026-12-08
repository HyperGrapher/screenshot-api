import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Test hosts (root in containers, CI runners with restricted user namespaces) often cannot run
    // Chromium's sandbox; production keeps it on (ADR 0010).
    env: { CHROME_SANDBOX: 'false' },
  },
});
