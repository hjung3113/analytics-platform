import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/** A production build of this page alone, away from the app's own build. */
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export default defineConfig({
  root: here('.'), base: './', plugins: [tailwindcss()], logLevel: 'warn',
  build: { outDir: here('../../../../node_modules/.timeline-pixels'), emptyOutDir: true, chunkSizeWarningLimit: 9999 },
});
