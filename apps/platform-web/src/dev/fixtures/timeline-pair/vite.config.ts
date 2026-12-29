import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/** Standalone production build of the timeline pair fixture, isolated from the app bundle. */
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export default defineConfig({
  root: here('.'), base: './', plugins: [tailwindcss()], logLevel: 'error',
  build: { outDir: process.env.TIMELINE_PAIR_OUT ?? here('../../../../node_modules/.timeline-pair'), emptyOutDir: true, chunkSizeWarningLimit: 9999 },
});
