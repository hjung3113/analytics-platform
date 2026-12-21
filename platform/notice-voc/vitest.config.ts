import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../tooling/test-support/vitest-projects.mjs';

const NODE_TESTS = [
  'src/notice-model.test.ts',
];

export default defineConfig({
  test: {
    projects: splitNodeAndJsdomProjects({
      nodeFiles: NODE_TESTS,
      nodeIsolate: false,
    }),
  },
});
