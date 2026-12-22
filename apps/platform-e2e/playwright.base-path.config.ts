import { defineConfig } from '@playwright/test';
import { mockRunnerSettings } from './playwright.mock-settings';
import { parsePort } from './tests-real/port';

const PORT = parsePort('E2E_BASE_PATH_PORT', 4191);
const STATE_PORT = parsePort('E2E_BASE_PATH_STATE_PORT', 4193);
if (PORT === STATE_PORT) throw new Error('E2E_BASE_PATH_PORT and E2E_BASE_PATH_STATE_PORT must be different ports.');
const BASE = '/analytics-platform/demo/';
const origin = (port: number) => `http://127.0.0.1:${port}`;
const staticStateTest = /static mock preview/;

/** Exercise both address formats with independent builds under the same deployment base. */
export default defineConfig({
  ...mockRunnerSettings,
  projects: [
    { name: 'base-path', grepInvert: staticStateTest, use: { baseURL: origin(PORT) } },
    { name: 'base-path-state', grep: staticStateTest, use: { baseURL: origin(STATE_PORT) } },
  ],
  testMatch: 'base-path.spec.ts',
  outputDir: './test-results/base-path',
  reporter: [['list'], ['./contract-reporter.ts', { outputDir: './contract-report/base-path' }]],
  use: { ...mockRunnerSettings.use, permissions: ['clipboard-read', 'clipboard-write'] },
  webServer: [
    previewServer(PORT, 'v1', 'dist/base-path'),
    previewServer(STATE_PORT, 'state', 'dist/base-path-state'),
  ],
});

function previewServer(port: number, mode: 'state' | 'v1', outDir: string) {
  const vite = 'pnpm --config.verify-deps-before-run=false --filter @ap/platform-web exec vite';
  return {
    // The cold-open check in the spec reads the manifest.
    command: `${vite} build --mode mock --outDir ${outDir} --manifest && ${vite} preview --mode mock --outDir ${outDir} --host 127.0.0.1 --port ${port} --strictPort`,
    url: origin(port) + BASE,
    // Deliberately build the state preview under development NODE_ENV so the test catches any split with middleware activation.
    // `AP_E2E_BUILD` must not switch the browser test hooks on in a mock-mode build; the spec checks the built files.
    env: { AP_BASE_PATH: BASE, AP_E2E_ADDRESS_MODE: mode, AP_E2E_BUILD: '1', NODE_ENV: mode === 'state' ? 'development' : 'production' },
    reuseExistingServer: false,
    timeout: 120_000,
  };
}
