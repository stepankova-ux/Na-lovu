import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    testTimeout: 60000,
    hookTimeout: 60000,
    environmentMatchGlobs: [['tests/unit/**/*.test.tsx', 'jsdom']],
  },
});
