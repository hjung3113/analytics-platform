import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';

// Feature sources reached through @ap/feature-screens/global-screens import themselves with the `@/` alias.
const FEATURE_SRC = fileURLToPath(new URL('../../../packages/feature/screens/src', import.meta.url));

const NODE_TESTS = [
  'src/__tests__/consumer-styles.test.ts',
  'src/__tests__/feature-entry-graph.test.ts',
  'src/__tests__/operator-menus.test.ts',
  'src/feature/__tests__/access-request-match.test.ts',
  'src/feature/__tests__/improvement-links.test.ts',
  'src/feature/__tests__/space-links-uuid.test.ts',
];

export default defineConfig({
  resolve: { alias: { '@': FEATURE_SRC } },
  test: {
    projects: splitNodeAndJsdomProjects({
      nodeFiles: NODE_TESTS,
      nodeIsolate: false,
    }),
  },
});
