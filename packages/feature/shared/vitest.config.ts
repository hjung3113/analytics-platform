// @ap/feature-shared has no test infra at root; each workspace package owns its
// vitest config. Keep this file in sync with apps/platform-api/vitest.config.ts
// for shared options (node env, file glob). Drift is the responsibility
// of whoever first changes the root convention.
import { defineConfig } from 'vitest/config';
import { testLimits } from '../../../tooling/test-support/test-limits.mjs';

export default defineConfig({
  test: {
    ...testLimits,
    environment: 'node',
    isolate: false,
    include: ['src/**/*.test.ts'],
    globals: false,
  },
});
