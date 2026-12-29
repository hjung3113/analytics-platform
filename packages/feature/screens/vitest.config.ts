import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';
import { testLimits } from '../../../tooling/test-support/test-limits.mjs';


export default defineConfig({
  plugins: [react()],
  test: {
    // Must stay above the 10 s query wait set in src/test/setup.ts (#2150).
    ...testLimits,
    globals: false,
    // Heap of a reused jsdom worker after a file; above it Vitest starts a new process. The default is a share of all memory.
    vmMemoryLimit: '700MB',
    projects: splitNodeAndJsdomProjects({
      // Kept isolated: shared-worker shuffle runs leaked fetch/module mocks across src/lib/api/__tests__/*.node.test.ts.
      nodeIsolate: true,
      include: ['src/**/*.test.{ts,tsx}'],
      jsdom: {
        // jest-dom's vitest entry imports 'vitest'. Externalised, it could resolve another vitest copy in the shared pnpm store and
        // register matchers on a second expect (#642); inlined, 'vitest' is the runner's own copy.
        server: { deps: { inline: ['@testing-library/jest-dom'] } },
        setupFiles: ['./src/test/setup.ts'],
      },
      jsdomVm: true,
    }),
  },
});
