import { defineConfig } from '@playwright/test';
import { mockRunnerSettings } from './playwright.mock-settings';
import { parsePort } from './tests-real/port';

const PORT = parsePort('E2E_PORT', 4190);
const STATE_PORT = parsePort('E2E_STATE_PORT', 4194);
if (PORT === STATE_PORT) throw new Error('E2E_PORT and E2E_STATE_PORT must be different ports.');
const GRANTS_PORT = parsePort('E2E_GRANTS_PORT', 4198);
if (GRANTS_PORT === PORT || GRANTS_PORT === STATE_PORT) throw new Error('E2E_GRANTS_PORT must differ from E2E_PORT and E2E_STATE_PORT.');
const baseURL = `http://127.0.0.1:${PORT}`;
const stateURL = `http://127.0.0.1:${STATE_PORT}`;
const grantsURL = `http://127.0.0.1:${GRANTS_PORT}`;
const stateSpec = '**/contract-address-state.spec.ts';
// Needs the WP8 grants fixture, which would change what the other specs see on the same screen.
const grantsSpec = '**/permission-grants-toolbar.spec.ts';

/**
 * Platform contract checks (#44): black-box against the assembled app on the mock adapter.
 * Desktop only (docs/05 Decided), 1440×900.
 * Browsers come from Playwright's default cache unless PLAYWRIGHT_BROWSERS_PATH is set — the same variable for
 * `playwright install` and the run, so the two never disagree (CI's E2E shards run in the Playwright image, which sets it to `/ms-playwright`, #669).
 */
export default defineConfig({
  ...mockRunnerSettings,
  testIgnore: 'base-path.spec.ts',
  projects: [
    { name: 'v1', testIgnore: ['base-path.spec.ts', stateSpec, grantsSpec] },
    { name: 'grants', testMatch: grantsSpec, use: { baseURL: grantsURL } },
    { name: 'state', testMatch: stateSpec, use: { baseURL: stateURL }, metadata: { legacyOrigin: baseURL } },
  ],
  outputDir: './test-results',
  reporter: [['list'], ['./contract-reporter.ts', { outputDir: './contract-report' }], ['html', { outputFolder: './playwright-report', open: 'never' }]],
  use: { ...mockRunnerSettings.use, baseURL },
  webServer: [
    mockServer(PORT, baseURL, { AP_E2E_ADDRESS_MODE: 'v1', VITE_AP_WP8_MOCK: '0' }),
    mockServer(STATE_PORT, stateURL, { AP_E2E_ADDRESS_MODE: 'state', VITE_AP_WP8_MOCK: '0' }),
    mockServer(GRANTS_PORT, grantsURL, { AP_E2E_ADDRESS_MODE: 'v1', VITE_AP_WP8_MOCK: '1' }),
  ],
});

/**
 * One server per mode, all serving one development build of the app (`AP_E2E_BUILD`, apps/platform-web/vite.config.ts) through
 * `vite preview`, so a page load asks for tens of files, not the dev server's ~1,500. Playwright starts the servers one after
 * another, so the first one builds. `E2E_DEV_SERVER=1` serves the sources from dev servers instead, for editing the app while
 * running specs.
 */
function mockServer(port: number, url: string, env: Record<string, string>) {
  const vite = 'pnpm --config.verify-deps-before-run=false --filter @ap/platform-web exec vite';
  const listen = `--host 127.0.0.1 --port ${port} --strictPort`;
  // The first server's port names the folder: two runs in one checkout use different ports.
  const built = `--mode development --outDir node_modules/.e2e-dist/${PORT}`;
  const build = port === PORT ? `${vite} build ${built} --emptyOutDir --logLevel warn && ` : '';
  const devServer = process.env.E2E_DEV_SERVER === '1';
  return {
    command: devServer ? `${vite} ${listen}` : `${build}${vite} preview ${built} ${listen}`,
    env: devServer ? env : { ...env, AP_E2E_BUILD: '1', AP_E2E_STATE_PORT: String(STATE_PORT), NODE_ENV: 'development' },
    url,
    reuseExistingServer: false,
    timeout: devServer ? 60_000 : 240_000,
  };
}
