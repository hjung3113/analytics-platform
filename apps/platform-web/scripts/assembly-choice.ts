import type { OxcOptions, Plugin } from 'vite';

/** Which assembly `#platform-assembly` resolves to, decided from the Vite mode/command (#153, #154, ADR-0009). Pure, so it is testable. */
export const MOCK_MODES: ReadonlySet<string> = new Set(['development', 'mock', 'test']);
/** `vite --mode real` (`pnpm dev:real`): the real-server assembly against a local backend, dev server only. */
export const REAL_MODE = 'real';

export const MISSING_ASSEMBLY_MESSAGE =
  '운영 빌드에는 실어댑터 조립 모듈이 필요하다 — AP_PLATFORM_ASSEMBLY에 경로를 준다(#154). mock 빌드는 --mode mock\n'
  + 'A production build needs the real adapter assembly module — set AP_PLATFORM_ASSEMBLY to its path (#154). For a mock build use --mode mock.';

export type AssemblyChoice =
  | { kind: 'mock' }
  | { kind: 'real-dev' }
  | { kind: 'unresolved' }
  | { kind: 'injected'; path: string };

type Input = { mode: string; command: 'build' | 'serve'; isPreview: boolean; env: Record<string, string | undefined> };

export function chooseAssembly({ mode, command, isPreview, env }: Input): AssemblyChoice {
  if (MOCK_MODES.has(mode)) return { kind: 'mock' };
  if (mode === REAL_MODE && command === 'serve' && !isPreview) return { kind: 'real-dev' };
  if (isPreview || env.AP_PROD_GRAPH_CHECK === '1') return { kind: 'unresolved' };
  const path = env.AP_PLATFORM_ASSEMBLY;
  if (!path) throw new Error(MISSING_ASSEMBLY_MESSAGE);
  return { kind: 'injected', path };
}

/**
 * Where the browser test hooks, the fixture pages and the mock middlewares are on (#4451): the mock dev server, and the contract
 * suite's development build with its preview (`AP_E2E_BUILD=1`). Never a `--mode mock` demo build, whatever its environment holds.
 */
export function e2eAppUse({ mode, command, isPreview, env }: Input): 'dev-server' | 'build' | null {
  if (!MOCK_MODES.has(mode) || mode === 'test') return null;
  if (command === 'serve' && !isPreview) return 'dev-server';
  return mode === 'development' && env.AP_E2E_BUILD === '1' ? 'build' : null;
}

/** Keep Vite's development environment for the app and fixtures. Only React's packages choose their production branches. */
export function e2eReactOptions(use: ReturnType<typeof e2eAppUse>, command: Input['command']): { oxc: OxcOptions; plugin: Plugin } | undefined {
  if (use !== 'build' || command !== 'build') return undefined;
  return {
    // Production React exports jsx/jsxs. Oxc normally emits jsxDEV in this build's Vite environment.
    oxc: { jsx: { development: false } },
    plugin: {
      name: 'e2e-production-react',
      enforce: 'pre',
      transform: {
        filter: {
          id: /\/node_modules\/(react|react-dom|scheduler|use-sync-external-store)\/.*\.js$/,
          code: /\bprocess\.env\.NODE_ENV\b/,
        },
        handler: code => code.replace(/\bprocess\.env\.NODE_ENV\b/g, '"production"'),
      },
    },
  };
}

/** The page's own check in the one E2E build: every server but the state server keeps legacy addresses. `location.port` is empty on HTTP's port 80. */
export const legacyAddressExpression = (statePort: string): string =>
  `((location.port || '80') !== ${JSON.stringify(statePort)})`;
