import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';
import { testLimits } from '../../../tooling/test-support/test-limits.mjs';
// Real instants (Trust times, audit times) render in the viewer's zone: pin it so a local run and CI read the same digits.
process.env.TZ = 'Asia/Seoul';

// `@tiptap/html` gives Node a server build that brings its own DOM (happy-dom). Test the browser build that users get.
// It is a dependency of `@ap/ui`, so it is resolved from there; `require` leads to `dist/index.cjs`, next to `dist/index.js`.
const requireFromUi = createRequire(createRequire(import.meta.url).resolve('@ap/ui'));
const tiptapHtmlBrowser = path.join(path.dirname(requireFromUi.resolve('@tiptap/html')), 'index.js');

export default defineConfig({
  test: {
    ...testLimits,
    // Heap of a reused jsdom worker after a file; above it Vitest starts a new process. The default is a share of all memory.
    vmMemoryLimit: '1200MB',
    projects: splitNodeAndJsdomProjects({
      nodeIsolate: false,
      jsdom: { setupFiles: ['./src/test-setup.ts'] },
      jsdomVm: true,
      jsdomAlias: [{ find: /^@tiptap\/html$/, replacement: tiptapHtmlBrowser }],
    }),
  },
});
