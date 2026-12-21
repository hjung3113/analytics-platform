import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';

const NODE_TESTS = [
  'src/__tests__/input-patterns.test.ts',
  'src/__tests__/paging.test.ts',
  'src/actions/__tests__/jobs.test.ts',
  'src/address-state/__tests__/address-state-store.test.ts',
];

export default defineConfig({
  test: {
    projects: splitNodeAndJsdomProjects({
      nodeFiles: NODE_TESTS,
      nodeIsolate: false,
      jsdom: { setupFiles: ['./src/test-setup.ts'] },
    }),
  },
});
