import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import { mockRunnerSettings } from './playwright.mock-settings';
import { clearEndedRuns, runDir } from './run-dirs';
import { parsePort } from './tests-real/port';

const PORT = parsePort('E2E_PORT', 4190);
const STATE_PORT = parsePort('E2E_STATE_PORT', 4194);
if (PORT === STATE_PORT) throw new Error('E2E_PORT and E2E_STATE_PORT must be different ports.');
const GRANTS_PORT = parsePort('E2E_GRANTS_PORT', 4198);
if (GRANTS_PORT === PORT || GRANTS_PORT === STATE_PORT) throw new Error('E2E_GRANTS_PORT must differ from E2E_PORT and E2E_STATE_PORT.');
const baseURL = `http://127.0.0.1:${PORT}`;
const stateURL = `http://127.0.0.1:${STATE_PORT}`;
const grantsURL = `http://127.0.0.1:${GRANTS_PORT}`;
const devServer = process.env.E2E_DEV_SERVER === '1';
const buildDir = devServer ? '' : runDir(join(import.meta.dirname, '../platform-web/node_modules/.e2e-dist'), 'remove');
const stateSpec = '**/contract-address-state.spec.ts';
// Needs the WP8 grants fixture, which would change what the other specs see on the same screen.
const grantsSpec = '**/permission-grants-toolbar.spec.ts';

const outputRoots = ['test-results', 'contract-report', 'playwright-report'].map(name => join(import.meta.dirname, name));
const [resultsRoot, contractRoot, htmlRoot] = outputRoots as [string, string, string];
// `--last-failed` reads the last run's file, so it cannot sit in a folder that is new for each run.
process.env.PLAYWRIGHT_LAST_RUN_OUTPUT_FILE ??= join(resultsRoot, '.last-run.json');

/**
 * Platform contract checks (#44): black-box against the assembled app on the mock adapter.
 * Desktop only (docs/05 Decided), 1440×900.
 * Browsers come from Playwright's default cache unless PLAYWRIGHT_BROWSERS_PATH is set — the same variable for
 * `playwright install` and the run, so the two never disagree (CI's E2E shards run in the Playwright image, which sets it to `/ms-playwright`, #669).
 */
export default defineConfig({
  ...mockRunnerSettings,
  // A CI runner has four CPUs: two browsers keep them busy, a third made tests time out (#4451).
  // The workers share the servers: a test that changes server state, or measures time and fails beside another test, takes a named `lock`
  // with the measured reason (`'-exclusive-'` runs it alone).
  workers: 2,
  testIgnore: 'base-path.spec.ts',
  projects: [
    { name: 'v1', testIgnore: ['base-path.spec.ts', stateSpec, grantsSpec] },
    { name: 'grants', testMatch: grantsSpec, use: { baseURL: grantsURL } },
    { name: 'state', testMatch: stateSpec, use: { baseURL: stateURL }, metadata: { legacyOrigin: baseURL } },
  ],
  // Playwright clears it before it looks at the ports, so a second start must not share it with a running one.
  outputDir: runDir(resultsRoot, 'keep'),
  reporter: [
    ['list'],
    ['./contract-reporter.ts', { outputDir: runDir(contractRoot, 'keep'), afterReport: () => outputRoots.forEach(clearEndedRuns) }],
    ['html', { outputFolder: runDir(htmlRoot, 'keep'), open: 'never' }],
  ],
  use: { ...mockRunnerSettings.use, baseURL },
  webServer: [
    mockServer(PORT, { AP_E2E_ADDRESS_MODE: 'v1', VITE_AP_WP8_MOCK: '0' }),
    mockServer(STATE_PORT, { AP_E2E_ADDRESS_MODE: 'state', VITE_AP_WP8_MOCK: '0' }),
    mockServer(GRANTS_PORT, { AP_E2E_ADDRESS_MODE: 'v1', VITE_AP_WP8_MOCK: '1' }),
  ],
});

/**
 * One server per mode, all serving one development build of the app (`AP_E2E_BUILD`, apps/platform-web/vite.config.ts) through
 * `vite preview`, so a page load asks for tens of files, not the dev server's ~1,500. Playwright starts the servers one after
 * another, so the first one builds. `E2E_DEV_SERVER=1` serves the sources from dev servers instead, for editing the app while
 * running specs.
 */
function mockServer(port: number, env: Record<string, string>) {
  const vite = 'pnpm --config.verify-deps-before-run=false --filter @ap/platform-web exec vite';
  const listen = `--host 127.0.0.1 --port ${port} --strictPort`;
  // Vite's lock allows one build and one preview per cache folder. Here the run's own folder and `--strictPort` keep runs apart.
  const built = `--mode development --outDir ${JSON.stringify(buildDir)} --bypass-lock`;
  const build = port === PORT ? `${vite} build ${built} --logLevel warn && ` : '';
  return {
    command: devServer ? `${vite} ${listen}` : `${build}${vite} preview ${built} ${listen}`,
    env: devServer ? env : { ...env, AP_E2E_BUILD: '1', AP_E2E_STATE_PORT: String(STATE_PORT), NODE_ENV: 'development' },
    // Ready when this command prints its address. A `url` would also accept another run's server that took the port during the build.
    wait: { stdout: /Local:/ },
    timeout: devServer ? 60_000 : 240_000,
  };
}
