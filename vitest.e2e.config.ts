import { defineConfig } from 'vitest/config';

// End-to-end testy v Chrome/Chromium (vyžadují nainstalovaný prohlížeč).
// Cesta k prohlížeči: proměnná CHROME_PATH (výchozí /usr/bin/google-chrome).
export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.e2e.ts'],
    testTimeout: 180000,
    hookTimeout: 180000,
    fileParallelism: false,
  },
});
