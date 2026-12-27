import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/** A production build of the measuring pages alone, away from the app's own build. */
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
/** The chart engine the SDK itself bundles, so the page can ask the scatter's own instance whether it is done. */
const engine = join(dirname(createRequire(here('../../../../../../packages/sdk/components/package.json')).resolve('echarts/package.json')), 'core.js');
export default defineConfig({
  resolve: { alias: { 'chart-engine': engine } },
  root: here('.'), base: './', plugins: [tailwindcss()], logLevel: 'warn',
  build: { outDir: here('../../../../node_modules/.timeline-bench'), emptyOutDir: true, chunkSizeWarningLimit: 9999, rolldownOptions: { input: [here('index.html'), here('draw.html'), here('worker.html')] } },
});
