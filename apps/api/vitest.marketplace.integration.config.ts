import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/marketplace.integration.test.ts'],
    fileParallelism: false,
    testTimeout: 45_000,
    hookTimeout: 30_000,
    env: { NODE_ENV: 'development' },
  },
});
