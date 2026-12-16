import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/marketplace.test.ts', 'tests/recommendations.test.ts', 'tests/cors.test.ts'],
    fileParallelism: false,
    testTimeout: 10_000,
    hookTimeout: 10_000,
    env: { NODE_ENV: 'test' },
  },
});
