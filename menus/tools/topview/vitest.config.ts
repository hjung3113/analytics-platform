import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';
import { testLimits } from '../../../tooling/test-support/test-limits.mjs';


export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  esbuild: { jsx: 'automatic' },
  test: {
    ...testLimits,
    projects: splitNodeAndJsdomProjects({
      nodeIsolate: false,
      include: ['test/**/*.test.{ts,tsx}'],
    }),
  },
});
