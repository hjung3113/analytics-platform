import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';
import { testLimits } from '../../../tooling/test-support/test-limits.mjs';
// Use the browser build in jsdom, as in the components VM project.
const require = createRequire(import.meta.url);
const tiptapHtmlBrowser = path.join(path.dirname(require.resolve('@tiptap/html')), 'index.js');

export default defineConfig({
  plugins: [react()],
  test: {
    ...testLimits,
    globals: true,
    vmMemoryLimit: '1200MB',
    projects: splitNodeAndJsdomProjects({
      jsdomVm: true,
      jsdomAlias: [{ find: /^@tiptap\/html$/, replacement: tiptapHtmlBrowser }],
      jsdom: { setupFiles: ['./src/vitest.setup.ts'] },
    }),
  },
});
