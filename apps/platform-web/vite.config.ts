import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin, Rolldown } from 'vite';
import { runnerImport } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';
import { testLimits } from '../../tooling/test-support/test-limits.mjs';
import tailwindcss from '@tailwindcss/vite';
import { ASSEMBLY_SPECIFIER, prodGraphGuard } from './scripts/prod-graph.ts';
import { isQueryRead, startGraphGuard } from './scripts/start-graph.ts';
import { realDevProxy } from './scripts/real-dev-proxy.ts';
import { chooseAssembly, e2eAppUse, e2eReactOptions, legacyAddressExpression, MOCK_MODES, type AssemblyChoice } from './scripts/assembly-choice.ts';
import { wholeAbilityRun } from './scripts/ability-run.ts';
import { firstPaint } from './scripts/first-paint.ts';
import { earlySession } from './scripts/early-session.ts';
import { lastTheme } from './scripts/last-theme.ts';
import { screenModuleFiles } from './scripts/screen-module-files.ts';

/** `#platform-assembly` (src/platform-assembly.d.ts) is resolved here by mode — #153, ADR-0009. */
const MOCK_ASSEMBLY = fileURLToPath(new URL('./src/dev/mock-assembly.tsx', import.meta.url));
const REAL_ASSEMBLY = fileURLToPath(new URL('./src/real/http-assembly.tsx', import.meta.url));
/** Feature sources reached through @ap/feature-screens/global-screens import themselves with the `@/` alias (ADR-0071). */
const FEATURE_SRC = fileURLToPath(new URL('../../packages/feature/screens/src', import.meta.url));
/** @eqv/core is workspace source on zod 4; all other consumers use zod 3 (ADR-0132, plan P12).
 * Keep core's resolution, and exclude bare zod from dev optimization below: the optimizer has one entry per
 * bare id, so whichever version it scans first would otherwise replace the other version for every importer.
 * Invariant: no prebundled npm dependency imports `zod` (an excluded dep is not resolvable from inside a prebundled one). */
const EQV_CORE_DIR = fileURLToPath(new URL('../../packages/eqv/core/', import.meta.url));
const eqvCoreZod = (): Plugin => ({
  name: 'eqv-core-zod',
  enforce: 'pre',
  resolveId(id, importer) {
    if (id !== 'zod' || importer === undefined || !importer.startsWith(EQV_CORE_DIR)) return null;
    return realpathSync(`${EQV_CORE_DIR}node_modules/zod/index.js`);
  },
});
/** The contract suite's build also holds its fixture pages, at the paths the dev server serves them from. */
const E2E_PAGES = ['index.html', 'src/dev/fixtures/held-table/index.html', 'src/dev/fixtures/held-surfaces/index.html', 'src/dev/fixtures/field-rows/index.html']
  .map(page => fileURLToPath(new URL(page, import.meta.url)));
const BACKEND_ORIGIN = process.env.AP_BACKEND_ORIGIN ?? 'http://127.0.0.1:3011';

/** Radix, TanStack Query, sonner and lucide ship a module-level "use client" directive for React Server Components; a client-only
 * bundle ignores it, and Rolldown (Vite 8) warns once per module (#3030). Only that warning is dropped; every other log passes. */
const dropUseClientDirective: NonNullable<Rolldown.InputOptions['onLog']> = (level, log, handler) => {
  if (log.code === 'MODULE_LEVEL_DIRECTIVE' && log.message.includes('"use client"')) return;
  handler(level, log);
};

/**
 * dev server (`development`), `--mode mock` and vitest → the mock assembly with DevTools. `vite --mode real` (dev server only) → this
 * repo's real-server assembly (src/real/http-assembly.tsx) plus the /api·/auth proxy; `vite build --mode real` follows the production rule. Any other mode → the
 * module at env AP_PLATFORM_ASSEMBLY, or the config throws: there is no placeholder adapter. `vite preview` only
 * serves an existing dist/ and is exempt. AP_PROD_GRAPH_CHECK=1 is honoured ONLY by scripts/check-prod-graph.ts —
 * it leaves the specifier unresolved so the check can mark it external and inspect the graph without any assembly.
 */
function assemblyAlias(choice: AssemblyChoice): Record<string, string> {
  if (choice.kind === 'mock') return { [ASSEMBLY_SPECIFIER]: MOCK_ASSEMBLY };
  if (choice.kind === 'real-dev') return { [ASSEMBLY_SPECIFIER]: REAL_ASSEMBLY };
  if (choice.kind === 'injected') return { [ASSEMBLY_SPECIFIER]: choice.path };
  return {};
}

/** Every non-mock build checks its own full graph (real assembly included) for mock/dev code — ADR-0009. No env
 * turns it off; the check script runs with it too. */
const guardGraph = (mode: string): boolean => !MOCK_MODES.has(mode);

/** Every non-mock build writes the menu declaration snapshot the core server checks (ADR-0156); the in-memory graph check skips it. */
const writesSnapshot = (mode: string, command: string): boolean => command === 'build' && !MOCK_MODES.has(mode) && process.env.AP_PROD_GRAPH_CHECK !== '1';

/** Loaded only on the non-mock build path, through Vite's source-aware runner: the script reaches the `@ap/contracts` source barrel, whose `.js` specifiers plain Node cannot resolve at config time. */
async function loadSnapshotPlugin(): Promise<Plugin> {
  const { module } = await runnerImport<typeof import('./scripts/menu-declaration-snapshot.ts')>(fileURLToPath(new URL('./scripts/menu-declaration-snapshot.ts', import.meta.url)), { configFile: false, logLevel: 'error' });
  return module.menuDeclarationSnapshot() as Plugin;
}

async function loadMockAddressStatePlugin(): Promise<Plugin> {
  const { module } = await runnerImport<{ mockAddressStatePlugin: () => Plugin }>(fileURLToPath(new URL('./src/dev/mock-address-state-plugin.ts', import.meta.url)), { configFile: false, logLevel: 'error' });
  return module.mockAddressStatePlugin();
}

async function loadWp8GrantsMockPlugin(): Promise<Plugin> {
  const { module } = await runnerImport<{ wp8GrantsMockPlugin: () => Plugin }>(fileURLToPath(new URL('./src/dev/wp8-grants-mock.ts', import.meta.url)), { configFile: false, logLevel: 'error' });
  return module.wp8GrantsMockPlugin();
}

/**
 * Two files are named (#5106); every other module is still split by who uses it. A group turns off Rolldown's merging of small files into the
 * start, so the start is a group too. It takes no dependencies along: they would bring back modules that tree shaking leaves out of it.
 */
const START_AND_QUERY_READS = {
  groups: [
    { name: 'start', tags: ['$initial' as const], priority: 1, includeDependenciesRecursively: false },
    { name: 'query-reads', test: isQueryRead },
  ],
};

export default defineConfig(async ({ mode, command, isPreview = false }) => {
  const choice = chooseAssembly({ mode, command, isPreview, env: process.env });
  const e2eUse = e2eAppUse({ mode, command, isPreview, env: process.env });
  // The contract suite's build (#4451): a development build of the mock assembly that `vite preview` serves with the dev server's middlewares.
  const e2eBuild = e2eUse === 'build';
  const e2eReact = e2eReactOptions(e2eUse, command);
  const mockMiddleware = e2eUse !== null;
  const legacyE2e = process.env.AP_E2E_ADDRESS_MODE === 'v1'
    && (mockMiddleware || choice.kind === 'real-dev' || (mode === 'mock' && (command === 'build' || isPreview)));
  // The contract suite builds once for all its servers, so a page tells the state server apart by its port.
  const e2eStatePort = e2eBuild ? process.env.AP_E2E_STATE_PORT : undefined;
  return {
    define: {
      __AP_E2E_LEGACY_ADDRESS__: e2eStatePort ? legacyAddressExpression(e2eStatePort) : JSON.stringify(legacyE2e),
      __AP_MOCK_ADDRESS_MIDDLEWARE__: JSON.stringify(mockMiddleware),
      __AP_E2E_SEAMS__: JSON.stringify(e2eUse !== null),
    },
    // Vite keys its command lock and optimized dependencies by cache directory.
    ...(legacyE2e && choice.kind === 'mock' && { cacheDir: process.env.VITE_AP_WP8_MOCK === '1' ? 'node_modules/.vite-grants' : 'node_modules/.vite-address-v1' }),
    base: process.env.AP_BASE_PATH ?? '/',
    oxc: e2eReact?.oxc,
    plugins: [e2eReact?.plugin, firstPaint(), screenModuleFiles(), earlySession(), lastTheme(), eqvCoreZod(), tailwindcss(), ...(guardGraph(mode) ? [prodGraphGuard(), startGraphGuard()] : []), ...(writesSnapshot(mode, command) ? [await loadSnapshotPlugin()] : []), ...(mockMiddleware ? [await loadMockAddressStatePlugin()] : []), ...(mockMiddleware && process.env.VITE_AP_WP8_MOCK === '1' ? [await loadWp8GrantsMockPlugin()] : [])],
    // Bare `echarts/*` entries are imported only inside a lazy chunk: without this list a warm dep cache that predates a new entry makes the dev server re-optimize and reload the page mid-interaction (#580 DIAG1).
    optimizeDeps: { exclude: ['zod'], include: ['echarts/core', 'echarts/charts', 'echarts/components', 'echarts/features', 'echarts/renderers'].map(entry => `@ap/components > ${entry}`) },
    resolve: { alias: { '@': FEATURE_SRC, ...assemblyAlias(choice) } },
    server: choice.kind === 'real-dev' ? { proxy: realDevProxy(BACKEND_ORIGIN) } : undefined,
    // The contract suite's build has several entries, and one start file would run them all.
    build: { rolldownOptions: { onLog: dropUseClientDirective, ...(e2eBuild ? { input: E2E_PAGES } : { output: { codeSplitting: START_AND_QUERY_READS } }) } },
    test: { ...testLimits, environment: 'jsdom', setupFiles: ['../../tooling/test-support/late-timers-setup.mjs', './src/test-setup.ts'], reporters: [...configDefaults.reporters, wholeAbilityRun()] },
  };
});
