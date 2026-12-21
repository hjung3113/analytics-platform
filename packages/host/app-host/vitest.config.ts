import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';


export default defineConfig({
  test: {
    projects: splitNodeAndJsdomProjects({
      nodeIsolate: false,
      jsdom: { setupFiles: ['./src/test-setup.ts'] },
    }),
  },
});
