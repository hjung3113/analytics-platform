import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';
import { testLimits } from '../../../tooling/test-support/test-limits.mjs';


export default defineConfig({
  plugins: [react()],
  test: {
    ...testLimits,
    globals: true,
    vmMemoryLimit: '1200MB',
    projects: splitNodeAndJsdomProjects({
      jsdomVm: true,
      jsdom: { setupFiles: ['./src/vitest.setup.ts'] },
    }),
  },
});
