import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: './test/fixtures/postgres.ts',
    include: ['e2e/*.e2e.ts'],
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
