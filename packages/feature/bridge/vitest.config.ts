import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';

// Feature sources reached through @ap/feature-screens/global-screens import themselves with the `@/` alias.
const FEATURE_SRC = fileURLToPath(new URL('../../../packages/feature/screens/src', import.meta.url));


export default defineConfig({
  resolve: { alias: { '@': FEATURE_SRC } },
  test: {
    projects: splitNodeAndJsdomProjects({
      nodeIsolate: false,
    }),
  },
});
