import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';


export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  esbuild: { jsx: 'automatic' },
  test: {
    projects: splitNodeAndJsdomProjects({
      nodeIsolate: false,
      include: ['test/**/*.test.{ts,tsx}'],
    }),
  },
});
