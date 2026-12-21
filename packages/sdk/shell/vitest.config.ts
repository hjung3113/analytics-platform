import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';

const NODE_TESTS = [
  'src/board/__tests__/boardTypes.params.test.ts',
  'src/board/__tests__/windowLayout.test.ts',
  'src/routing/__tests__/no-group-id-literals.test.ts',
  'src/saved-view/__tests__/save-share-flow.test.ts',
  'src/saved-view/__tests__/saved-view-delete-response.test.ts',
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
