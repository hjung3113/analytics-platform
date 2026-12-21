import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';


export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    projects: splitNodeAndJsdomProjects({
      nodeIsolate: false,
      jsdom: { setupFiles: ['./src/vitest.setup.ts'] },
    }),
  },
});
