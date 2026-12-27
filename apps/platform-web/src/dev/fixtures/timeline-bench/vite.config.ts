import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/** A production build of the measuring pages alone, away from the app's own build. */
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export default defineConfig({
  root: here('.'), base: './', plugins: [tailwindcss()], logLevel: 'warn',
  build: { outDir: here('../../../../node_modules/.timeline-bench'), emptyOutDir: true, chunkSizeWarningLimit: 9999, rolldownOptions: { input: [here('index.html'), here('draw.html'), here('worker.html')] } },
});
