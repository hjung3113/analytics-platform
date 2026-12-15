import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import { parsePort } from './tests-real/port';

const host = '127.0.0.1';
const port = parsePort('E2E_STORYBOOK_PORT', 6193);
const baseURL = `http://${host}:${port}`;

export default defineConfig({
  testDir: './tests-storybook',
  workers: 1,
  forbidOnly: !!process.env.CI,
  outputDir: './test-results/storybook',
  reporter: [['list'], ['html', { outputFolder: './playwright-report-storybook', open: 'never' }]],
  use: {
    baseURL,
    browserName: 'chromium',
    viewport: { width: 1440, height: 900 },
    locale: 'ko-KR',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    cwd: fileURLToPath(new URL('../../tooling/storybook/', import.meta.url)),
    command: process.env.CI === 'true'
      ? `pnpm run build-storybook && pnpm exec vite preview --host ${host} --port ${port} --strictPort --outDir storybook-static`
      : `pnpm exec storybook dev --host ${host} --port ${port} --exact-port --ci --no-open --disable-telemetry`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 90_000,
  },
});
