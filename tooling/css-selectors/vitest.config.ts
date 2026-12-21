import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    isolate: false,
    include: ['src/**/*.test.ts'],
    // CLI-spawning fixture tests; CI runners are slower.
    testTimeout: 30_000,
  },
});
