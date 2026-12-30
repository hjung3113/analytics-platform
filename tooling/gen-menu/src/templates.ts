import ts from 'typescript';
import { PACKAGE_PREFIX } from './prefix.ts';
import { workspaceImport, type PlacementRoot } from './package-location.ts';

export type PageType = 'overview' | 'analysis' | 'management' | 'catalog' | 'workflow';

export const PAGE_TYPES = ['overview', 'analysis', 'management', 'catalog', 'workflow'] as const;

/** Stored inputs (`.gen-menu.json`); insert lines and file contents are derived from these. */
export type MenuInputs = {
  group: string;
  folder: string;
  space: string | null;
  /** Which root holds the package (`menus/<space>/<folder>` or `platform/<folder>`); absent in metadata written before platform/ existed (read as `menus`). */
  placement?: PlacementRoot;
  /** A docs directory was present before generation and belongs to the spec author. */
  preserveDocs?: boolean;
  menuId: string;
  page: string;
  path: string;
  pageType: PageType;
  labelKo: string;
  labelEn: string;
  binding: string;
};

export const SDK_RANGE = '>=0.70.0 <0.71.0';

/**
 * The scaffold's one permission: the manifest declares it and the sample endpoint's ACL requires
 * it, because the server re-validates data permission per request (#47). Kept in one place so the
 * two never drift apart.
 */
export const SCAFFOLD_PERMISSION = 'platform:view';

export const menuPackage = (folder: string): string => `${PACKAGE_PREFIX}menu-${folder}`;

/** apps/platform-web/src/menus.ts import insert. */
export const importLine = (i: MenuInputs): string =>
  `import { manifests as ${i.binding} } from '${menuPackage(i.folder)}';`;

/** apps/platform-web/src/menus.ts spread insert. */
export const spreadLine = (i: MenuInputs): string => `  ...${i.binding},`;

/** apps/platform-web/src/dev/mock-assembly.tsx `/mock` import insert. */
export const mockImportLine = (i: MenuInputs): string =>
  `import { ${i.group}Mock } from '${menuPackage(i.folder)}/mock';`;

/** apps/platform-web/src/dev/mock-assembly.tsx `MOCK_ENDPOINTS` spread insert. */
export const mockSpreadLine = (i: MenuInputs): string => `  ...${i.group}Mock,`;

/** apps/platform-web/src/dev/mock-assembly.tsx action/sample import insert (one line, both names). */
export const mockActionImportLine = (i: MenuInputs): string =>
  `import { ${i.group}ActionsMock, ${i.group}WriteSamples } from '${menuPackage(i.folder)}/mock';`;

/** apps/platform-web/src/dev/mock-assembly.tsx `MOCK_ACTIONS` spread insert. */
export const mockActionSpreadLine = (i: MenuInputs): string => `  ...${i.group}ActionsMock,`;

/** apps/platform-web/src/dev/mock-assembly.tsx `MOCK_WRITE_SAMPLES` entry insert. */
export const mockSampleEntryLine = (i: MenuInputs): string => `  ${i.group}WriteSamples,`;

/** apps/platform-web/src/style.css insert. */
export const styleLine = (i: MenuInputs): string => `@import "${menuPackage(i.folder)}/styles.css";`;

/** apps/platform-web/package.json dependency insert. */
export const depLine = (i: MenuInputs): string => `    "${menuPackage(i.folder)}": "workspace:*",`;

/** The generated files, paths relative to the package folder. LF, trailing newline, UTF-8. */
export const LEGACY_MANIFEST_TEST = 'src/manifest.test.ts';

export const renderFiles = (i: MenuInputs, date = new Date().toISOString().slice(0, 10), { legacyTestLayout = false } = {}): { relPath: string; content: string }[] => [
  { relPath: 'package.json', content: packageJson(i) },
  { relPath: 'CHANGELOG.md', content: `# ${menuPackage(i.folder)} 변경 기록\n\n내부 버전이며 발행하지 않는다. SDK 범위는 package.json의 ap.sdk를 따른다.\n\n## 0.1.0 — ${date}\n\n- 초기 기록: ${i.labelKo} 화면과 manifest 스켈레톤.\n` },
  {
    relPath: 'tsconfig.json',
    content: `{"extends": "${PACKAGE_PREFIX}tsconfig/base.json", "include": ["src", "vitest.config.ts"]}\n`,
  },
  { relPath: 'eslint.config.js', content: `export { menu as default } from '${PACKAGE_PREFIX}eslint-config';\n` },
  {
    relPath: 'vitest.config.ts',
    // #5053: the shared limit's import follows from where the package is written (`menus/<space>/<folder>` or `platform/<folder>`).
    content: `import { defineConfig } from 'vitest/config';\nimport { testLimits } from '${workspaceImport(i.placement ?? 'menus', 'tooling/test-support/test-limits.mjs')}';\n\nexport default defineConfig({ test: { ...testLimits, environment: 'node' } });\n`,
  },
  { relPath: 'src/styles.css', content: `@source "./";\n` },
  { relPath: 'src/endpoints.ts', content: endpointsTs(i) },
  { relPath: 'src/mock/index.ts', content: mockIndexTs(i) },
  { relPath: 'src/index.ts', content: indexTs(i) },
  { relPath: 'src/messages.ts', content: messagesTs(i) },
  { relPath: `src/pages/${i.page}.tsx`, content: pageTsx(i) },
  { relPath: legacyTestLayout ? LEGACY_MANIFEST_TEST : 'src/__tests__/manifest.test.ts', content: manifestTest(i, { legacyTestLayout }) },
  { relPath: legacyTestLayout ? 'src/mock/index.test.ts' : 'src/mock/__tests__/index.test.ts', content: mockIndexTest(i, { legacyTestLayout }) },
];

const SAMPLE_PAGE_INPUTS: MenuInputs = {
  group: 'sample', folder: 'sample', space: 'mars', menuId: 'sample', page: 'Sample',
  path: '/sample', pageType: 'overview', labelKo: 'x', labelEn: 'x', binding: 'sample',
};

/** F5: identifiers the generated page imports — the component name must never collide with these. */
export function pageImportedIdentifiers(): string[] {
  const sf = ts.createSourceFile('page.tsx', pageTsx(SAMPLE_PAGE_INPUTS), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names: string[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || stmt.importClause === undefined) continue;
    const clause = stmt.importClause;
    if (clause.name !== undefined) names.push(clause.name.text);
    if (clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) names.push(element.name.text);
    }
  }
  return names;
}

function packageJson(i: MenuInputs): string {
  const body = {
    name: menuPackage(i.folder),
    private: true,
    version: '0.1.0',
    ap: { sdk: SDK_RANGE },
    type: 'module',
    exports: { '.': './src/index.ts', './mock': './src/mock/index.ts', './styles.css': './src/styles.css' },
    scripts: { lint: 'eslint .', typecheck: 'tsc --noEmit', test: 'vitest run' },
    dependencies: {
      [`${PACKAGE_PREFIX}components`]: 'workspace:*',
      [`${PACKAGE_PREFIX}contracts`]: 'workspace:*',
      [`${PACKAGE_PREFIX}kernel`]: 'workspace:*',
      [`${PACKAGE_PREFIX}mock-server`]: 'workspace:*',
      'lucide-react': '^1.96.0',
    },
    peerDependencies: { 'react': '^19.3.1', 'react-dom': '^19.3.1' },
    devDependencies: {
      [`${PACKAGE_PREFIX}eslint-config`]: 'workspace:*',
      [`${PACKAGE_PREFIX}tsconfig`]: 'workspace:*',
      '@types/react': '^19.3.4',
      '@types/react-dom': '^19.3.0',
      'eslint': '^10.17.0',
      'react': '^19.3.1',
      'react-dom': '^19.3.1',
      'typescript': '^5.9.3',
      'vitest': '^5.1.2',
    },
  };
  return `${JSON.stringify(body, null, 2)}\n`;
}

function indexTs(i: MenuInputs): string {
  return `/** ${menuPackage(i.folder)} — ${i.group} group. Scaffold: one primary menu, no domain data. */
import { lazy } from 'react';
import { LayoutDashboard } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, groupId } from '${PACKAGE_PREFIX}contracts';
import type { PlatformMenuEntry } from '${PACKAGE_PREFIX}kernel';

export const manifests: PlatformMenuEntry[] = [
  {
    id: '${i.menuId}', primary: true, group: groupId('${i.group}'),
    label: { ko: '${i.labelKo}', en: '${i.labelEn}' },
    description: { ko: '${i.labelKo}', en: '${i.labelEn}' },
    path: '${i.path}', icon: LayoutDashboard, permission: '${SCAFFOLD_PERMISSION}',
    requiresScope: false, context: contextCapabilities(), pageType: '${i.pageType}',${i.pageType === 'analysis' ? " query: { mode: 'live' }," : ''} features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/${i.page}')),
  },
];
`;
}

export type Slot = { id: string; ko: string; en: string };

/**
 * 06 §12 content slots per archetype, English names as written there. Page Header and Global Context are shell
 * slots (§8) the shell already draws; Data Trust is listed for the archetypes that name it (12.1, 12.2).
 * Order is the archetype's reading order.
 */
export const PAGE_SLOTS: Record<PageType, readonly Slot[]> = {
  overview: [
    { id: 'summary', ko: '핵심 KPI·요약', en: 'Primary KPI / Summary' },
    { id: 'trend', ko: '주요 추이·상태', en: 'Main Trend or Status' },
    { id: 'attention', ko: '주의 목록', en: 'Attention List' },
    { id: 'trust', ko: '데이터 신뢰', en: 'Data Trust' },
  ],
  analysis: [
    { id: 'kpi', ko: 'KPI 요약', en: 'KPI Summary' },
    { id: 'chart', ko: '주 차트', en: 'Primary Chart' },
    { id: 'annotation', ko: '선택·주석', en: 'Selection / Annotation' },
    { id: 'breakdown', ko: '분해 표', en: 'Breakdown Table' },
    { id: 'trust', ko: '데이터 신뢰', en: 'Data Trust' },
  ],
  management: [
    { id: 'filter', ko: '검색·필터', en: 'Search + Filter' },
    { id: 'table', ko: '데이터 표', en: 'Data Table' },
    { id: 'actions', ko: '선택 작업', en: 'Selection Actions' },
    { id: 'drawer', ko: '상세 드로어', en: 'Detail Drawer' },
    { id: 'history', ko: '이력·감사', en: 'History / Audit' },
  ],
  catalog: [
    { id: 'list', ko: '목록', en: 'Catalog List' },
    { id: 'definition', ko: '정의 상세', en: 'Definition Detail' },
    { id: 'version', ko: '버전', en: 'Version' },
    { id: 'ownership', ko: '소유', en: 'Ownership' },
    { id: 'coverage', ko: '적용 범위', en: 'Coverage' },
    { id: 'usage', ko: '사용·의존', en: 'Usage / Dependency' },
    { id: 'history', ko: '이력', en: 'History' },
  ],
  workflow: [
    { id: 'queue', ko: '큐·목록', en: 'Queue/List' },
    { id: 'filter', ko: '상태·우선순위·담당 필터', en: 'Status/Priority/Owner Filter' },
    { id: 'detail', ko: '상세', en: 'Detail' },
    { id: 'timeline', ko: '타임라인', en: 'Timeline' },
    { id: 'comments', ko: '댓글', en: 'Comments' },
    { id: 'related', ko: '관련 Context', en: 'Related Context' },
  ],
};

const str = (text: string): string => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export const slotsLiteral = (slots: readonly Slot[]): string =>
  slots.map(slot => `  { id: ${str(slot.id)}, ko: ${str(slot.ko)}, en: ${str(slot.en)} },`).join('\n');

function endpointsTs(i: MenuInputs): string {
  return `/** ${menuPackage(i.folder)} — ${i.group} group. Scaffold: one sample query endpoint, no domain data. */
import { defineEndpoint } from '${PACKAGE_PREFIX}contracts';

/** What the sample mock handler returns today; replace with the real data shape. */
export type SampleData = { ready: true };

export const sampleEndpoint = defineEndpoint<Record<never, true>, SampleData>({
  id: '${i.group}.sample',
  menuId: '${i.menuId}',
  paramKeys: {},
  permission: '${SCAFFOLD_PERMISSION}',
  requiresScope: false,
  context: {},
  kinds: [],
  mergeTimeDomain: false,
});
`;
}

function mockIndexTs(i: MenuInputs): string {
  return `/** Mock server half of the sample endpoint (${menuPackage(i.folder)}, #126). The app composition
 * root registers this list via '${menuPackage(i.folder)}/mock' → createMockAdapter({ endpoints, registry });
 * pages never import this module. */
import { defineMockEndpoint, type AnyMockAction, type AnyMockEndpoint } from '${PACKAGE_PREFIX}mock-server';
import { sampleEndpoint } from '../endpoints';

export const ${i.group}Mock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(sampleEndpoint, { handle: () => ({ ready: true }) }),
];

/** Mock write actions of this menu (ADR-0054); the app registers the list as is. Add \`defineMockAction(...)\` entries here. */
export const ${i.group}ActionsMock: readonly AnyMockAction[] = [];

/**
 * Conformance write samples: one input factory per action above, keyed by the FULL action id (\`<group>.<action>\`).
 * The app's server-conformance test fails by action id when an action has no sample here.
 */
export const ${i.group}WriteSamples: Readonly<Record<string, () => Record<string, unknown>>> = {};
`;
}

// #2174: a menu's ko/en copy lives in its own message table, never in a `lang === 'ko' ? … : …` ternary (the menu lint
// preset bans those). The slot rows keep `ko`/`en` beside their id, so each row is itself a `Text`.
function messagesTs(i: MenuInputs): string {
  return `// ${menuPackage(i.folder)} — the package's ko/en copy (one entry per phrase, values typed Text; docs/contract/components/23-design-tokens.md).
import type { Text } from '${PACKAGE_PREFIX}contracts';

export const MESSAGES = {
  caption: { ko: ${str(i.labelKo)}, en: ${str(i.labelEn)} },
} satisfies Record<string, Text>;

// 06 §12 ${i.pageType} skeleton: content slots in reading order. Replace each section with the platform component it names.
export const SLOTS = [
${slotsLiteral(PAGE_SLOTS[i.pageType])}
] satisfies readonly (Text & { id: string })[];
`;
}

function pageTsx(i: MenuInputs): string {
  const layoutImport = i.pageType === 'management' ? ', ManagementLayout'
    : i.pageType === 'analysis' ? ', AnalysisLayout' : '';
  const usesLayoutSlots = i.pageType === 'management' || i.pageType === 'analysis';
  const slotHelpers = usesLayoutSlots ? `  const slotLabel = (id: typeof SLOTS[number]['id']) => {
    const slot = SLOTS.find(candidate => candidate.id === id);
    return slot ? formatText(slot, lang) : id;
  };
  const slotPlaceholder = (id: (typeof SLOTS)[number]['id']) => <section key={id} data-slot={id} className="rounded-lg border border-dashed border-border-subtle p-4">
    <h2 className="t-caption font-medium text-text-secondary">{slotLabel(id)}</h2>
  </section>;
` : '';
  const slotsMarkup = i.pageType === 'management' ? `      <ManagementLayout
        table={<>{slotPlaceholder('filter')}{/* Replace Search + Filter with TableQuickSearch on the menu's own page key, placed on PlatformDataTable's search prop; column filters come from the table (ADR-0105). */}{slotPlaceholder('table')}{/* Replace Data Table with PlatformDataTable (search prop, column filters). */}</>}
      />
      <div className="space-y-3">
        {slotPlaceholder('actions')}
        {/* Replace Selection Actions with PlatformDataTable selection actions. */}
        {slotPlaceholder('drawer')}
        {/* Replace Detail Drawer with DetailDrawer. */}
        {slotPlaceholder('history')}
        {/* Replace History / Audit with AuditTimeline. */}
      </div>`
    : i.pageType === 'analysis' ? `      <AnalysisLayout
        kpi={{ id: 'kpi', title: slotLabel('kpi'), node: <>{slotPlaceholder('kpi')}{/* Replace KPI Summary with StatCard. */}</> }}
        charts={[{ id: 'chart', title: slotLabel('chart'), node: <>{slotPlaceholder('chart')}{/* Replace Primary Chart with AnalysisChartFrame. */}{slotPlaceholder('annotation')}{/* Replace Selection / Annotation with AnalysisChartFrame. */}</> }]}
        breakdown={{ id: 'breakdown', title: slotLabel('breakdown'), node: <>{slotPlaceholder('breakdown')}{/* Replace Breakdown Table with PlatformDataTable. */}</> }}
      />
      <div className="space-y-3">
        {slotPlaceholder('trust')}
        {/* Replace Data Trust with DataTrustIndicator. */}
      </div>`
      : `      {SLOTS.map(slot => <section key={slot.id} data-slot={slot.id} className="rounded-lg border border-dashed border-border-subtle p-4">
        <h2 className="t-caption font-medium text-text-secondary">{formatText(slot, lang)}</h2>
      </section>)}`;
  return `import { formatText, useI18n, useMenuQuery, useMessages } from '${PACKAGE_PREFIX}kernel';
import { PlatformPage, QueryView${layoutImport} } from '${PACKAGE_PREFIX}components';
import { sampleEndpoint } from '../endpoints';
import { MESSAGES, SLOTS } from '../messages';

// The Screen suffix keeps the component name clear of the imports above (review F5).
export default function ${i.page}Screen() {
  const { lang } = useI18n();
  const m = useMessages(MESSAGES);
  const query = useMenuQuery(sampleEndpoint, {});
  const caption = m('caption');
${slotHelpers}  return <PlatformPage>
    <QueryView query={query}>{() => <div className="space-y-3">
      <p className="t-caption text-text-muted">{caption}</p>
${slotsMarkup}
    </div>}</QueryView>
  </PlatformPage>;
}
`;
}

/** Mirrors menuSlug in packages/sdk/kernel/src/registry/registry.ts. */
function menuSlug(id: string): string {
  return id.replace(/:/g, '-').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/** Mirrors createRegistry's canonical path rule in packages/sdk/kernel/src/registry/registry.ts. */
export function canonicalPath(i: Pick<MenuInputs, 'space' | 'path' | 'menuId'>): string {
  if (i.space === null) return i.path;
  const params = i.path.split('/').filter(segment => segment.startsWith(':'));
  return '/' + [i.space, menuSlug(i.menuId), ...params].join('/');
}

function manifestTest(i: MenuInputs, { legacyTestLayout }: { legacyTestLayout: boolean }): string {
  // The group's real space from GROUPS (#548): null is a global utility with no space to declare.
  const space = i.space === null ? 'null' : `spaceId('${i.space}')`;
  const expectedPath = canonicalPath(i);
  const spaces = i.space === null
    ? '[]'
    : `[{ id: spaceId('${i.space}'), label: { ko: '공간', en: 'Space' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: menu.id }]`;
  const spaceExpect = i.space === null
    ? 'expect(registry.spaceOf(menu)).toBeNull();'
    : `expect(registry.spaceOf(menu)?.id).toBe('${i.space}');`;
  const from = legacyTestLayout ? '.' : '..';
  return `import { describe, expect, it } from 'vitest';
import { ${i.space === null ? '' : 'spaceId, '}type SpaceDef } from '${PACKAGE_PREFIX}contracts';
import { createRegistry, type GroupDef } from '${PACKAGE_PREFIX}kernel';
import { manifests } from '${from}/index';
import { sampleEndpoint } from '${from}/endpoints';

describe('manifest', () => {
  it('is the only menu of its group and passes createRegistry', () => {
    expect(manifests).toHaveLength(1);
    const menu = manifests[0];
    expect(menu.primary).toBe(true);
    expect(menu.pageKeys).toEqual([]);
    expect(menu.pageType).toBe('${i.pageType}');
    expect(menu.group).toBe('${i.group}');
    const spaces: SpaceDef[] = ${spaces};
    const groups: GroupDef[] = [{ id: menu.group, label: { ko: 'g', en: 'g' }, icon: menu.icon, space: ${space} }];
    const registry = createRegistry({ spaces, groups, menus: manifests });
    expect(registry.menuById('${i.menuId}').path).toBe('${expectedPath}');
    ${spaceExpect}
  });

  it('owns the sample endpoint (#126)', () => {
    expect(sampleEndpoint.menuId).toBe(manifests[0].id);
    expect(sampleEndpoint.id.startsWith('${i.group}.')).toBe(true);
  });
});
`;
}

function mockIndexTest(i: MenuInputs, { legacyTestLayout }: { legacyTestLayout: boolean }): string {
  const from = legacyTestLayout ? '.' : '..';
  const fromSource = legacyTestLayout ? '..' : '../..';
  return `import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NO_FEATURES, contextCapabilities, groupId, type ApiResponse, type MenuMeta } from '${PACKAGE_PREFIX}contracts';
import { createMockAdapter, getRole, setRole } from '${PACKAGE_PREFIX}mock-server';
import { ${i.group}ActionsMock, ${i.group}Mock, ${i.group}WriteSamples } from '${from}/index';
import { sampleEndpoint } from '${fromSource}/endpoints';

/**
 * Minimal inline MenuMeta mirroring the ${str(i.menuId)} manifest in '${fromSource}/index.ts'
 * (permission, requiresScope, context). Importing '${fromSource}/index' from 'src/mock/**' is lint-banned,
 * so this test restates the registration-relevant fields the adapter validates against.
 * manifest('${fromSource}/index.ts')를 바꾸면 여기도 같이 바꾼다.
 */
const sampleMenu: MenuMeta = {
  id: ${str(i.menuId)},
  group: groupId('${i.group}'),
  label: { ko: ${str(i.labelKo)}, en: ${str(i.labelEn)} },
  description: { ko: ${str(i.labelKo)}, en: ${str(i.labelEn)} },
  path: ${str(i.path)},
  permission: '${SCAFFOLD_PERMISSION}',
  requiresScope: false,
  context: contextCapabilities(),
  pageType: '${i.pageType}',
  features: NO_FEATURES,
  pageKeys: [],
};

const registry = { menus: [sampleMenu] };
const adapter = createMockAdapter({ endpoints: [...${i.group}Mock], registry });

const previousRole = getRole();
beforeEach(() => { setRole('viewer'); });
afterEach(() => { setRole(previousRole); });

describe('${i.group} mock registration', () => {
  it('registers the sample endpoint without error', () => {
    expect(() => createMockAdapter({ endpoints: [...${i.group}Mock], registry })).not.toThrow();
  });

  it('answers the sample menuQuery with ok', async () => {
    const result: ApiResponse<unknown> = await adapter.menuQuery({ endpoint: '${i.group}.sample', context: {}, params: {} });
    expect(result.outcome).toBe('ok');
    expect(result.data).toEqual({ ready: true });
  });

  it('gives every mock action a write sample keyed by its full id', () => {
    expect(${i.group}ActionsMock.filter(action => !(action.spec.id in ${i.group}WriteSamples)).map(action => action.spec.id)).toEqual([]);
    expect(Object.keys(${i.group}WriteSamples).filter(id => !${i.group}ActionsMock.some(action => action.spec.id === id))).toEqual([]);
  });
});
`;
}
