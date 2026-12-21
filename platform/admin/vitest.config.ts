import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../tooling/test-support/vitest-projects.mjs';

const NODE_TESTS = [
  'src/access-filters.test.ts',
  'src/audit-destination.test.ts',
  'src/audit-filters.test.ts',
  'src/audit-query.test.ts',
];

export default defineConfig({
  test: {
    projects: splitNodeAndJsdomProjects({
      nodeFiles: NODE_TESTS,
      nodeIsolate: false,
    }),
  },
});
