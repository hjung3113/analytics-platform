import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { testLimits } from '../../../tooling/test-support/test-limits.mjs';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  esbuild: { jsx: 'automatic' },
  test: {
    ...testLimits,
    setupFiles: ['../../../tooling/test-support/late-timers-setup.mjs'],
    include: ['test/**/*.test.{ts,tsx}'],
  },
});
