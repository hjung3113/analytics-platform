import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';
import { testLimits } from '../../../tooling/test-support/test-limits.mjs';


export default defineConfig({
  test: {
    ...testLimits,
    projects: splitNodeAndJsdomProjects({
      nodeIsolate: false,
      jsdom: { setupFiles: ['./src/test-setup.ts'] },
    }),
  },
});
