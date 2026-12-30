// @vitest-environment node
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build, loadConfigFromFile, resolveConfig, type ConfigEnv, type Rollup } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chooseAssembly, e2eAppUse, legacyAddressExpression, MISSING_ASSEMBLY_MESSAGE } from './assembly-choice.ts';

const pick = (mode: string, command: 'build' | 'serve', isPreview = false, env: Record<string, string> = {}) =>
  chooseAssembly({ mode, command, isPreview, env });

describe('chooseAssembly (#154 FIX1)', () => {
  it('uses the real assembly only for the real-mode dev server', () => {
    expect(pick('real', 'serve')).toEqual({ kind: 'real-dev' });
  });

  it('keeps the production rule for a real-mode build: the env is required and wins', () => {
    expect(() => pick('real', 'build')).toThrow(MISSING_ASSEMBLY_MESSAGE);
    expect(pick('real', 'build', false, { AP_PLATFORM_ASSEMBLY: '/x/in-house.tsx' })).toEqual({ kind: 'injected', path: '/x/in-house.tsx' });
  });

  it('leaves real-mode preview unchanged: nothing is resolved', () => {
    expect(pick('real', 'serve', true)).toEqual({ kind: 'unresolved' });
  });

  it.each(['development', 'mock', 'test'])('uses the mock assembly in mode %s', (mode) => {
    expect(pick(mode, 'build')).toEqual({ kind: 'mock' });
    expect(pick(mode, 'serve')).toEqual({ kind: 'mock' });
  });

  it('requires the env for a production build and honours the graph-check exemption', () => {
    expect(() => pick('production', 'build')).toThrow();
    expect(pick('production', 'build', false, { AP_PROD_GRAPH_CHECK: '1' })).toEqual({ kind: 'unresolved' });
  });
});

describe('e2eAppUse (#4451)', () => {
  const use = (mode: string, command: 'build' | 'serve', isPreview = false, env: Record<string, string> = {}) =>
    e2eAppUse({ mode, command, isPreview, env });
  const E2E = { AP_E2E_BUILD: '1' };

  it('is the dev server, and the contract suite’s build and its preview', () => {
    expect(use('development', 'serve')).toBe('dev-server');
    expect(use('development', 'build', false, E2E)).toBe('build');
    expect(use('development', 'serve', true, E2E)).toBe('build');
  });

  it.each([
    ['demo build', 'mock', 'build', false, {}],
    ['demo build with the E2E variable', 'mock', 'build', false, E2E],
    ['demo build under a development NODE_ENV', 'mock', 'build', false, { ...E2E, NODE_ENV: 'development' }],
    ['demo preview with the E2E variable', 'mock', 'serve', true, E2E],
    ['development build without the E2E variable', 'development', 'build', false, { NODE_ENV: 'development' }],
    ['vitest', 'test', 'serve', false, E2E],
    ['real dev server', 'real', 'serve', false, E2E],
    ['production build', 'production', 'build', false, E2E],
  ] as const)('is off for a %s', (_name, mode, command, isPreview, env) => {
    expect(use(mode, command, isPreview, env)).toBeNull();
  });
});

describe('legacyAddressExpression (#4451)', () => {
  const legacyAt = (statePort: string, href: string) =>
    new Function('location', `return ${legacyAddressExpression(statePort)}`)(new URL(href)) as boolean;

  it.each(['80', '4194'])('gives short addresses only to the state server on port %s', (port) => {
    expect(legacyAt(port, `http://127.0.0.1:${port}/home`)).toBe(false);
    expect(legacyAt(port, 'http://127.0.0.1:4190/home')).toBe(true);
  });

  it('keeps legacy addresses on port 80 when another port is the state server', () => {
    expect(legacyAt('4194', 'http://127.0.0.1/home')).toBe(true);
  });
});

describe('browser contract React build (#5083)', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const configFile = fileURLToPath(new URL('../vite.config.ts', import.meta.url));

  afterEach(() => vi.unstubAllEnvs());

  it('bundles production React and production JSX with the app still in development', async () => {
    vi.stubEnv('AP_E2E_BUILD', '1');
    vi.stubEnv('NODE_ENV', 'development');
    const mode = 'development';
    const loaded = await loadConfigFromFile({ command: 'build', mode }, configFile);
    if (!loaded) throw new Error('Vite did not load the platform config');
    const entry = fileURLToPath(new URL('./react-build-probe.tsx', import.meta.url));
    const require = createRequire(import.meta.url);
    const ui = createRequire(require.resolve('@ap/ui'));
    const tiptap = createRequire(ui.resolve('@tiptap/react'));
    const storeShim = tiptap.resolve('use-sync-external-store/shim');
    const output = await build({
      ...loaded.config,
      root, mode, configFile: false, logLevel: 'error',
      plugins: [...loaded.config.plugins ?? [], {
        name: 'react-build-probe',
        resolveId: id => id === entry ? entry : null,
        load: id => id === entry ? `
          import { createRoot } from 'react-dom/client';
          import { useSyncExternalStore } from ${JSON.stringify(storeShim)};
          globalThis.reactBuildProbe = [import.meta.env.MODE, import.meta.env.DEV, process.env.NODE_ENV, useSyncExternalStore, createRoot, <div />];
        ` : null,
      }],
      build: { write: false, minify: false, rolldownOptions: { input: entry } },
    }) as Rollup.RollupOutput;
    const chunks = output.output.filter(item => item.type === 'chunk');
    const modules = chunks.flatMap(chunk => Object.entries(chunk.modules))
      .filter(([, module]) => module.renderedLength > 0).map(([id]) => id);
    for (const file of ['react/react', 'react/react-jsx-runtime', 'react-dom/react-dom-client', 'scheduler/scheduler', 'use-sync-external-store/use-sync-external-store-shim']) {
      const [pkg, runtime] = file.split('/');
      expect.soft(modules, file).toContainEqual(expect.stringContaining(`/node_modules/${pkg}/cjs/${runtime}.production.js`));
    }
    expect(modules.filter(id => /\/node_modules\/(react|react-dom|scheduler|use-sync-external-store)\/cjs\/.*(?:development|jsx-dev-runtime)/.test(id))).toEqual([]);
    expect(chunks.map(chunk => chunk.code).join('\n')).toMatch(/reactBuildProbe = \[\s*"development",\s*true,\s*"development",/);
  });

  it.each<ConfigEnv & { nodeEnv: string; e2e?: string }>([
    { mode: 'development', command: 'serve', nodeEnv: 'development', e2e: '1' },
    { mode: 'development', command: 'serve', nodeEnv: 'development', e2e: '1', isPreview: true },
    { mode: 'development', command: 'build', nodeEnv: 'development' },
    { mode: 'mock', command: 'build', nodeEnv: 'development', e2e: '1' },
    { mode: 'mock', command: 'build', nodeEnv: 'production', e2e: '1' },
    { mode: 'real', command: 'serve', nodeEnv: 'development', e2e: '1' },
    { mode: 'real', command: 'build', nodeEnv: 'production', e2e: '1' },
    { mode: 'production', command: 'build', nodeEnv: 'production', e2e: '1' },
    { mode: 'test', command: 'serve', nodeEnv: 'test', e2e: '1' },
  ])('keeps normal React selection for $mode $command (preview $isPreview, NODE_ENV $nodeEnv)', async ({ mode, command, isPreview, nodeEnv, e2e }) => {
    vi.stubEnv('AP_E2E_BUILD', e2e);
    vi.stubEnv('AP_PROD_GRAPH_CHECK', '1');
    vi.stubEnv('NODE_ENV', nodeEnv);
    const resolved = await resolveConfig({ root, mode, configFile, logLevel: 'error' }, command, mode, nodeEnv, isPreview);
    expect(resolved.oxc && typeof resolved.oxc.jsx === 'object' ? resolved.oxc.jsx.development : undefined).toBe(nodeEnv !== 'production');
    expect(resolved.plugins.map(plugin => plugin.name)).not.toContain('e2e-production-react');
  });
});
