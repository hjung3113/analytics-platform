import { defineConfig } from 'vitest/config';
import { testLimits } from '../test-support/test-limits.mjs';

export default defineConfig({
  test: {
    ...testLimits,
    environment: 'node',
    isolate: false,
    include: ['src/**/*.test.ts'],
    // CLI-spawning fixture tests; CI runners are slower.
    testTimeout: 30_000,
  },
});
