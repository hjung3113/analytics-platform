import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_PREFIX } from './prefix.ts';
import { CODEOWNERS } from './codeowners.ts';

export const CLI_PATH = join(dirname(fileURLToPath(import.meta.url)), 'cli.ts');

/** Walk up from this package for the real workspace root (committed locks run against the real repo). */
export function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
}

export type CliResult = { status: number; stdout: string; stderr: string };

/**
 * Async on purpose: a synchronous spawn blocks the Vitest worker's event loop for the whole CLI run, which starves
 * its onTaskUpdate RPC heartbeat on a loaded runner (#1433, same class as #771/#1311).
 */
export function spawnNode(args: string[], opts: { env?: NodeJS.ProcessEnv } = {}): Promise<CliResult> {
  return new Promise(resolve => {
    execFile(process.execPath, args, { encoding: 'utf8', env: opts.env }, (error, stdout, stderr) => {
      const code = (error as (Error & { code?: unknown }) | null)?.code;
      resolve({ status: error === null ? 0 : typeof code === 'number' ? code : -1, stdout, stderr });
    });
  });
}

export function runCli(args: string[], root: string): Promise<CliResult> {
  return spawnNode([CLI_PATH, '--root', root, ...args]);
}

/** The shared files the generator edits, as a path → bytes snapshot. */
export function appSnapshot(root: string): Record<string, string> {
  const paths = [
    'apps/platform-web/src/menus.ts',
    'apps/platform-web/src/dev/mock-assembly.tsx',
    'apps/platform-web/src/style.css',
    'apps/platform-web/package.json',
    CODEOWNERS,
  ];
  return Object.fromEntries(paths.map(p => [p, readFileSync(join(root, p), 'utf8')]));
}

/** Files under menus/ and platform/, relative to the workspace root, sorted. */
export function menusTree(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, base: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const rel = `${base}/${e.name}`;
      if (e.isDirectory()) walk(join(dir, e.name), rel);
      else out.push(rel);
    }
  };
  for (const consumerRoot of ['menus', 'platform']) {
    if (existsSync(join(root, consumerRoot))) walk(join(root, consumerRoot), consumerRoot);
  }
  return out.sort();
}

export const FIXTURE_GROUP = 'genProbe';
export const FIXTURE_FOLDER = 'gen-probe';

function fixtureMenusTsText(extra: string[]): string {
  const extraRows = extra.map(g => `  { id: groupId('${g}'), label: { ko: 'g', en: 'g' }, icon: I, space: spaceId('mars') },`).join('\n');
  return `import { Gauge, LayoutDashboard } from 'lucide-react';
import { groupId, spaceId, type SpaceDef } from '${PACKAGE_PREFIX}contracts';
import { createRegistry, type GroupDef, type MenuEntry } from '${PACKAGE_PREFIX}kernel';
// <gen:menu-imports>
import { manifests as home } from '${PACKAGE_PREFIX}menu-home';
// </gen:menu-imports>

export const GROUPS: GroupDef[] = [
  { id: groupId('metrics'), label: { ko: '지표관리', en: 'Metrics' }, icon: Gauge, space: spaceId('mars') },
  { id: groupId('${FIXTURE_GROUP}'), label: { ko: '생성 확인', en: 'Gen probe' }, icon: LayoutDashboard, space: spaceId('mars') },
${extraRows}
  // </gen:menu-groups>
];

/** The folder-space invariant reads GROUPS and SPACES independently. */
export const SPACES: SpaceDef[] = [
  { id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'home' },
];

export const MENUS: MenuEntry[] = [
  // <gen:menu-spreads>
  ...home,
  // </gen:menu-spreads>
];

export const registry = createRegistry({ spaces: SPACES, groups: GROUPS, menus: MENUS });
`;
}

/** The fixture menus.ts text, for marker-mutation variants. */
export const fixtureMenusTs = (): string => fixtureMenusTsText([]);

const mockAssemblyTsx = `// <gen:menu-mock-imports>
import { analyticsMock } from '${PACKAGE_PREFIX}menu-analytics/mock';
// </gen:menu-mock-imports>
// <gen:menu-mock-action-imports>
// </gen:menu-mock-action-imports>
import type { AnyMockAction, AnyMockEndpoint } from '${PACKAGE_PREFIX}mock-server';

export const MOCK_ENDPOINTS: readonly AnyMockEndpoint[] = [
  // <gen:menu-mock-spreads>
  ...analyticsMock,
  // </gen:menu-mock-spreads>
];

export const MOCK_ACTIONS: readonly AnyMockAction[] = [
  // <gen:menu-mock-action-spreads>
  // </gen:menu-mock-action-spreads>
];

export const MOCK_WRITE_SAMPLES: readonly Readonly<Record<string, () => Record<string, unknown>>>[] = [
  // <gen:menu-mock-sample-entries>
  // </gen:menu-mock-sample-entries>
];
`;

/** The fixture src/dev/mock-assembly.tsx text, for marker-mutation variants. */
export const fixtureMockAssemblyTsx = (): string => mockAssemblyTsx;

const styleCss = `@import "tailwindcss";
/* <gen:menu-styles> */
@import "${PACKAGE_PREFIX}menu-home/styles.css";
/* </gen:menu-styles> */
`;

const appPkg = `{
  "name": "fixture-app",
  "private": true,
  "dependencies": {
    "${PACKAGE_PREFIX}menu-home": "workspace:*",
    "${PACKAGE_PREFIX}mock-server": "workspace:*"
  }
}
`;

const existingMenuIndex = `export const manifests = [
  { id: 'metric-catalog', group: 'metrics', path: '/metrics/:metricId' },
];
`;

/** Temp workspace with genProbe already in GROUPS, markers, and one existing menu. */
export function makeFixture(variants: { menusTs?: string; appPkg?: string; extraGroups?: string[]; existingMenuIndex?: string; mockAssemblyTsx?: string } = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'gen-menu-test-'));
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n  - menus/*/*\n  - platform/*\n  - tooling/*\n');
  mkdirSync(join(root, 'apps/platform-web/src/dev'), { recursive: true });
  writeFileSync(join(root, 'apps/platform-web/src/menus.ts'), variants.menusTs ?? fixtureMenusTsText(variants.extraGroups ?? []));
  writeFileSync(join(root, 'apps/platform-web/src/dev/mock-assembly.tsx'), variants.mockAssemblyTsx ?? mockAssemblyTsx);
  writeFileSync(join(root, 'apps/platform-web/src/style.css'), styleCss);
  writeFileSync(join(root, 'apps/platform-web/package.json'), variants.appPkg ?? appPkg);
  mkdirSync(join(root, '.github'));
  writeFileSync(join(root, CODEOWNERS), '/platform/ @fixture-owner\n\n/menus/mars/ @fixture-owner\n/menus/mars/metric-catalog/ @fixture-owner\n');
  mkdirSync(join(root, 'menus/mars/metric-catalog/src'), { recursive: true });
  writeFileSync(join(root, 'menus/mars/metric-catalog/src/index.ts'), variants.existingMenuIndex ?? existingMenuIndex);
  return root;
}

export const removeFixture = (root: string): void => rmSync(root, { recursive: true, force: true });

export const GEN_ARGS = ['--label-ko', '생성 확인', '--label-en', 'Gen probe'];

/** The real apps/platform-web/package.json shape: preceding lines, full dependency block, followers. */
export const REAL_SHAPE_APP_PKG = `{
  "name": "${PACKAGE_PREFIX}platform-web",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "scripts": {
    "lint": "eslint .",
    "dev": "vite --host 127.0.0.1",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "build": "tsc --noEmit && vite build",
    "preview": "vite preview --host 127.0.0.1"
  },
  "dependencies": {
    "${PACKAGE_PREFIX}components": "workspace:*",
    "${PACKAGE_PREFIX}contracts": "workspace:*",
    "${PACKAGE_PREFIX}kernel": "workspace:*",
    "${PACKAGE_PREFIX}menu-admin": "workspace:*",
    "${PACKAGE_PREFIX}menu-analytics": "workspace:*",
    "${PACKAGE_PREFIX}menu-equipment": "workspace:*",
    "${PACKAGE_PREFIX}menu-home": "workspace:*",
    "${PACKAGE_PREFIX}menu-master-data": "workspace:*",
    "${PACKAGE_PREFIX}menu-metrics": "workspace:*",
    "${PACKAGE_PREFIX}menu-notice-voc": "workspace:*",
    "${PACKAGE_PREFIX}mock-server": "workspace:*",
    "${PACKAGE_PREFIX}shell": "workspace:*",
    "${PACKAGE_PREFIX}ui": "workspace:*",
    "@fontsource-variable/inter": "^5.3.0",
    "@fontsource/noto-sans-kr": "^5.3.0",
    "lucide-react": "^1.80.0",
    "react": "^19.3.1",
    "react-dom": "^19.3.1"
  }
}
`;
