import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  esbuild: { jsx: 'automatic' },
  test: {
    setupFiles: ['../../../tooling/test-support/late-timers-setup.mjs'],
    include: ['test/**/*.test.{ts,tsx}'],
  },
});
