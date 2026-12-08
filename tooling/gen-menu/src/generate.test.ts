import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { PACKAGE_PREFIX } from './prefix.ts';
import { APP_PKG, MOCK_ASSEMBLY_TSX, MENUS_TS, STYLE_CSS, editSummary } from './generate.ts';
import { PAGE_SLOTS, PAGE_TYPES, SDK_RANGE, depLine, importLine, mockActionImportLine, mockActionSpreadLine, mockImportLine, mockSampleEntryLine, mockSpreadLine, renderFiles, slotsLiteral, spreadLine, styleLine, type MenuInputs } from './templates.ts';
import { FIXTURE_FOLDER, FIXTURE_GROUP, GEN_ARGS, appSnapshot, fixtureMockAssemblyTsx, makeFixture, menusTree, removeFixture, repoRoot, runCli } from './fixture.ts';

const INPUTS: MenuInputs = {
  group: FIXTURE_GROUP,
  folder: FIXTURE_FOLDER,
  space: 'mars',
  placement: 'menus',
  menuId: 'gen-probe',
  page: 'GenProbe',
  path: '/mars/gen-probe',
  pageType: 'overview',
  labelKo: '생성 확인',
  labelEn: 'Gen probe',
  binding: FIXTURE_GROUP,
};

describe('canonical path in generated manifest tests (#1073)', () => {
  it.each([
    { space: 'mars' as const, expectedPath: '/mars/gen-probe' },
    { space: null, expectedPath: '/gen-probe' },
  ])('expects $expectedPath for space $space', ({ space, expectedPath }) => {
    const source = renderFiles({ ...INPUTS, space, path: space === null ? '/gen-probe' : INPUTS.path }).find(f => f.relPath === 'src/__tests__/manifest.test.ts')!.content;
    expect(source).toContain(
      "expect(registry.menuById('" + INPUTS.menuId + "').path).toBe('" + expectedPath + "');",
    );
  });
});

describe('scaffold permission (#47)', () => {
  it('the sample endpoint ACL uses the permission its manifest declares', () => {
    const files = renderFiles(INPUTS);
    const index = files.find(f => f.relPath === 'src/index.ts')!.content;
    const endpoints = files.find(f => f.relPath === 'src/endpoints.ts')!.content;
    const declared = /permission: '([^']+)'/.exec(index)?.[1];
    expect(declared).toBeTruthy();
    expect(endpoints).toMatch(new RegExp(`permission: '${declared}'`));
  });
});

/** Leading whitespace of one line. */
const leadOf = (line: string): string => line.slice(0, line.length - line.trimStart().length);

const analyticsSpreadLine = (text: string): string => {
  const line = text.split('\n').find(l => l.trim() === '...analyticsMock,');
  expect(line, '...analyticsMock, row not found').toBeDefined();
  return line as string;
};

const analyticsImportLine = (text: string): string => {
  const line = text.split('\n').find(l => l.trim() === `import { analyticsMock } from '${PACKAGE_PREFIX}menu-analytics/mock';`);
  expect(line, 'analytics mock import line not found').toBeDefined();
  return line as string;
};

describe('menu-query scaffold (#126)', () => {
  /**
   * #126: the coordinator probe legitimately inserts extra generated lines inside the real file's
   * mock-spread region, so byte equality on the whole block breaks. The guard compares the block
   * skeleton instead: the MOCK_ENDPOINTS block with every line strictly between the
   * `// <gen:menu-mock-spreads>` and `// </gen:menu-mock-spreads>` markers removed — markers,
   * their indentation, and the surrounding lines stay byte-identical.
   */
  const skeletonOf = (text: string): string => {
    const lines = text.split('\n');
    const start = lines.indexOf('export const MOCK_ENDPOINTS: readonly AnyMockEndpoint[] = [');
    expect(start, 'MOCK_ENDPOINTS block not found').toBeGreaterThan(-1);
    const end = lines.indexOf('];', start);
    expect(end, 'MOCK_ENDPOINTS block not closed').toBeGreaterThan(start);
    const block = lines.slice(start, end + 1);
    const open = block.findIndex(l => l.trim() === '// <gen:menu-mock-spreads>');
    const close = block.findIndex(l => l.trim() === '// </gen:menu-mock-spreads>');
    expect(open, 'mock-spread region not found inside the block').toBeGreaterThan(-1);
    expect(close, 'mock-spread region not closed inside the block').toBeGreaterThan(open);
    return [...block.slice(0, open + 1), ...block.slice(close)].join('\n');
  };

  it('keeps the fixture MOCK_ENDPOINTS block skeleton byte-identical to the real mock-assembly.tsx', () => {
    const real = readFileSync(join(repoRoot(), MOCK_ASSEMBLY_TSX), 'utf8');
    expect(skeletonOf(fixtureMockAssemblyTsx())).toBe(skeletonOf(real));
  });

  it('the skeleton guard survives the probe condition: an extra generated line inside the region (string copy)', () => {
    const real = readFileSync(join(repoRoot(), MOCK_ASSEMBLY_TSX), 'utf8');
    const probed = real.replace('  ...analyticsMock,\n', `  ...analyticsMock,\n${mockSpreadLine(INPUTS)}\n`);
    expect(probed, 'probe simulation did not insert a line').not.toBe(real);
    // The old byte-identity guard failed under exactly this edit; the skeleton guard must pass.
    expect(skeletonOf(probed)).toBe(skeletonOf(real));
  });

  /** #126: the generated rows' indentation must equal the region indentation — pinned where the skeleton guard deliberately strips it. */
  it('mockSpreadLine/mockImportLine indentation equals the region indentation in the fixture and the real mock-assembly.tsx (byte-level)', () => {
    const real = readFileSync(join(repoRoot(), MOCK_ASSEMBLY_TSX), 'utf8');
    const fixture = fixtureMockAssemblyTsx();
    expect(leadOf(mockSpreadLine(INPUTS))).toBe(leadOf(analyticsSpreadLine(fixture)));
    expect(leadOf(analyticsSpreadLine(real))).toBe(leadOf(analyticsSpreadLine(fixture)));
    expect(leadOf(mockImportLine(INPUTS))).toBe(leadOf(analyticsImportLine(fixture)));
    expect(leadOf(analyticsImportLine(real))).toBe(leadOf(analyticsImportLine(fixture)));
  });

  /** #1904: the action/sample arrays and their marker rows keep the fixture's shape and indentation in the real file. */
  it.each([
    { decl: 'export const MOCK_ACTIONS: readonly AnyMockAction[] = [', start: '// <gen:menu-mock-action-spreads>', end: '// </gen:menu-mock-action-spreads>' },
    { decl: 'export const MOCK_WRITE_SAMPLES: readonly Readonly<Record<string, () => Record<string, unknown>>>[] = [', start: '// <gen:menu-mock-sample-entries>', end: '// </gen:menu-mock-sample-entries>' },
  ])('keeps the $start region inside $decl with the fixture indentation', ({ decl, start, end }) => {
    for (const text of [readFileSync(join(repoRoot(), MOCK_ASSEMBLY_TSX), 'utf8'), fixtureMockAssemblyTsx()]) {
      const lines = text.split('\n');
      const at = lines.indexOf(decl);
      expect(at, `${decl} not found`).toBeGreaterThan(-1);
      expect(lines.indexOf(`  ${start}`, at)).toBeGreaterThan(at);
      expect(lines.indexOf(`  ${end}`, at)).toBeGreaterThan(lines.indexOf(`  ${start}`, at));
    }
  });

  it('generates the mock actions and write samples exports with full-id keys, empty by default (#1904)', () => {
    const index = renderFiles(INPUTS).find(f => f.relPath === 'src/mock/index.ts')!.content;
    expect(index).toContain(`export const ${INPUTS.group}ActionsMock: readonly AnyMockAction[] = [];`);
    expect(index).toContain(`export const ${INPUTS.group}WriteSamples: Readonly<Record<string, () => Record<string, unknown>>> = {};`);
    const test = renderFiles(INPUTS).find(f => f.relPath === 'src/mock/__tests__/index.test.ts')!.content;
    expect(test).toContain('gives every mock action a write sample keyed by its full id');
  });

  it('generates src/endpoints.ts and src/mock/index.ts instead of src/api.ts', () => {
    const paths = renderFiles(INPUTS).map(f => f.relPath);
    expect(paths, paths.join('\n')).not.toContain('src/api.ts');
    expect(paths).toContain('src/endpoints.ts');
    expect(paths).toContain('src/mock/index.ts');
  });

  it('exports ./mock and the page queries via useMenuQuery, not serve', () => {
    const files = renderFiles(INPUTS);
    const pkg = JSON.parse(files.find(f => f.relPath === 'package.json')!.content) as { exports: Record<string, string> };
    expect(pkg.exports['./mock']).toBe('./src/mock/index.ts');
    const endpoints = files.find(f => f.relPath === 'src/endpoints.ts')!.content;
    expect(endpoints).toContain(`id: '${INPUTS.group}.sample'`);
    expect(endpoints).toContain(`menuId: '${INPUTS.menuId}'`);
    const mock = files.find(f => f.relPath === 'src/mock/index.ts')!.content;
    expect(mock).toContain(`export const ${INPUTS.group}Mock`);
    const page = files.find(f => f.relPath.startsWith('src/pages/'))!.content;
    expect(page).toContain('useMenuQuery(sampleEndpoint, {})');
    expect(page).not.toContain('serve');
  });

  it('generated files import exactly the lint-clean surface (boundaries.test.ts pins the same rows)', () => {
    const specifiersOf = (code: string, fileName: string): string[] => {
      const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      return sf.statements
        .filter(ts.isImportDeclaration)
        .map(stmt => (stmt.moduleSpecifier as ts.StringLiteral).text)
        .sort();
    };
    const files = renderFiles(INPUTS);
    expect(specifiersOf(files.find(f => f.relPath === 'src/endpoints.ts')!.content, 'endpoints.ts'))
      .toEqual([`${PACKAGE_PREFIX}contracts`]);
    expect(specifiersOf(files.find(f => f.relPath === 'src/mock/index.ts')!.content, 'index.ts'))
      .toEqual(['../endpoints', `${PACKAGE_PREFIX}mock-server`]);
    expect(specifiersOf(files.find(f => f.relPath === 'src/messages.ts')!.content, 'messages.ts'))
      .toEqual([`${PACKAGE_PREFIX}contracts`]);
    expect(specifiersOf(files.find(f => f.relPath.startsWith('src/pages/'))!.content, 'page.tsx'))
      .toEqual(['../endpoints', '../messages', `${PACKAGE_PREFIX}components`, `${PACKAGE_PREFIX}kernel`]);
  });
});

describe('page archetype skeletons (06 §12, #104)', () => {
  // Literal copy of 06 §12.1–12.5 content slots (English names as written), independent of PAGE_SLOTS.
  const CONTRACT: Record<MenuInputs['pageType'], string[]> = {
    overview: ['Primary KPI / Summary', 'Main Trend or Status', 'Attention List', 'Data Trust'],
    analysis: ['KPI Summary', 'Primary Chart', 'Selection / Annotation', 'Breakdown Table', 'Data Trust'],
    management: ['Search + Filter', 'Data Table', 'Selection Actions', 'Detail Drawer', 'History / Audit'],
    catalog: ['Catalog List', 'Definition Detail', 'Version', 'Ownership', 'Coverage', 'Usage / Dependency', 'History'],
    workflow: ['Queue/List', 'Status/Priority/Owner Filter', 'Detail', 'Timeline', 'Comments', 'Related Context'],
  };
  const pageOf = (pageType: MenuInputs['pageType']) =>
    renderFiles({ ...INPUTS, pageType }).find(f => f.relPath.startsWith('src/pages/'))!.content;
  // The slot list lives in the package's message table (#2261), the page imports it.
  const messagesOf = (pageType: MenuInputs['pageType']) =>
    renderFiles({ ...INPUTS, pageType }).find(f => f.relPath === 'src/messages.ts')!.content;
  const slotBlock = (messages: string) => /const SLOTS = \[\n([\s\S]*?)\n\] satisfies/.exec(messages)![1];
  const enNames = (messages: string) => [...slotBlock(messages).matchAll(/en: '((?:[^'\\]|\\.)*)'/g)].map(m => m[1]);

  it.each(PAGE_TYPES)('%s: manifest pageType and generated slots equal the 06 §12 contract, in order', pageType => {
    const files = renderFiles({ ...INPUTS, pageType });
    expect(files.find(f => f.relPath === 'src/index.ts')!.content).toContain(`pageType: '${pageType}'`);
    expect(enNames(messagesOf(pageType))).toEqual(CONTRACT[pageType]);
  });

  it('opts an analysis scaffold without time Context out of Apply', () => {
    const manifest = renderFiles({ ...INPUTS, pageType: 'analysis' }).find(file => file.relPath === 'src/index.ts')!.content;
    expect(manifest).toContain("query: { mode: 'live' }");
  });

  it.each(PAGE_TYPES)('%s: generated JSX renders placeholders in independent contract order', pageType => {
    const expected: Record<MenuInputs['pageType'], string[]> = {
      overview: ['summary', 'trend', 'attention', 'trust'],
      analysis: ['kpi', 'chart', 'annotation', 'breakdown', 'trust'],
      management: ['filter', 'table', 'actions', 'drawer', 'history'],
      catalog: ['list', 'definition', 'version', 'ownership', 'coverage', 'usage', 'history'],
      workflow: ['queue', 'filter', 'detail', 'timeline', 'comments', 'related'],
    };
    const source = ts.createSourceFile('page.tsx', pageOf(pageType), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const messages = ts.createSourceFile('messages.ts', messagesOf(pageType), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const rendered: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'slotPlaceholder') {
        const id = node.arguments[0];
        if (id && ts.isStringLiteral(id)) rendered.push(id.text);
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.getText(source) === 'SLOTS.map') {
        // Inspect the actual JSX mapping, not just the unused slot declaration.
        expect(node.getText(source)).toContain('data-slot={slot.id}');
        const declaration = messages.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations])
          .find(declaration => declaration.name.getText(messages) === 'SLOTS');
        const initializer = declaration?.initializer;
        const list = initializer && ts.isSatisfiesExpression(initializer) ? initializer.expression : initializer;
        expect(list && ts.isArrayLiteralExpression(list)).toBe(true);
        const slots = list as ts.ArrayLiteralExpression;
        for (const slot of slots.elements) {
          const id = (slot as ts.ObjectLiteralExpression).properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(messages) === 'id') as ts.PropertyAssignment;
          rendered.push((id.initializer as ts.StringLiteral).text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(rendered).toEqual(expected[pageType]);
  });

  it('each archetype has its own slot list, and the page renders every slot', () => {
    const blocks = new Set(PAGE_TYPES.map(t => slotBlock(messagesOf(t))));
    expect(blocks.size).toBe(PAGE_TYPES.length);
    for (const t of PAGE_TYPES) {
      const page = pageOf(t);
      if (t === 'management' || t === 'analysis') {
        expect(page).toContain('data-slot={id}');
        for (const { id } of PAGE_SLOTS[t]) expect(page).toContain(`slotPlaceholder('${id}')`);
      } else {
        expect(page).toContain('SLOTS.map(slot => <section key={slot.id} data-slot={slot.id}');
      }
    }
    expect(pageOf('management')).toContain('<ManagementLayout');
    expect(pageOf('analysis')).toContain('<AnalysisLayout');
  });

  it('the management page has the R2 shape: toolbar search slot, no filter rail (node 1217f, ADR-0105)', () => {
    const page = pageOf('management');
    expect(page).toContain('table={<>');
    expect(page).toContain('TableQuickSearch'); // the slot names the SDK piece with the menu's own page key (#1232)
    expect(page).not.toContain('search={');
    expect(page).not.toContain('table={search');
    expect(page).not.toMatch(/\sfilter=\{/);
    expect(page).not.toContain('orientation="column"');
    expect(page).not.toContain('filterSlot');
  });

  it('no page declares density — compact is the SDK default on every page (06 §12, #1217)', () => {
    for (const t of PAGE_TYPES) expect(pageOf(t)).not.toContain('density=');
  });

  it('a slot label with an apostrophe or backslash still yields a parseable string literal', () => {
    const literal = slotsLiteral([{ id: 'x', ko: "소유자's", en: 'a\\b' }]);
    const value = new Function(`return [\n${literal}\n];`)() as { ko: string; en: string }[];
    expect(value).toEqual([{ id: 'x', ko: "소유자's", en: 'a\\b' }]);
  });
});

describe('generate in a temp workspace', () => {
  const keep: string[] = [];
  afterAll(() => { for (const root of keep) removeFixture(root); });

  it.each([null, 'mars'])('creates a package in the declared space %s', async space => {
    const root = makeFixture();
    keep.push(root);
    const path = join(root, MENUS_TS);
    writeFileSync(path, readFileSync(path, 'utf8').replace("icon: LayoutDashboard, space: spaceId('mars')", `icon: LayoutDashboard, space: ${space === null ? 'null' : "spaceId('mars')"}`));
    const result = await runCli([FIXTURE_GROUP, ...GEN_ARGS], root);
    expect(result.status, result.stderr).toBe(0);
    const location = space === null ? `platform/${FIXTURE_FOLDER}` : `menus/${space}/${FIXTURE_FOLDER}`;
    expect(result.stdout).toContain(`${location}/src/index.ts`);
    const meta = JSON.parse(readFileSync(join(root, location, '.gen-menu.json'), 'utf8'));
    expect(meta.space).toBe(space);
    expect(meta.placement).toBe(space === null ? 'platform' : 'menus');
  });

  it('writes the file set and the six edits, bytes equal the templates', async () => {
    const root = makeFixture();
    keep.push(root);
    const res = await runCli([FIXTURE_GROUP, ...GEN_ARGS], root);
    expect(res.status).toBe(0);
    expect(res.stdout.endsWith('next: pnpm install\n')).toBe(true);

    const pkgDir = join(root, 'menus', 'mars', INPUTS.folder);
    const date = /^## 0\.1\.0 — (\d{4}-\d{2}-\d{2})$/m.exec(readFileSync(join(pkgDir, 'CHANGELOG.md'), 'utf8'))?.[1];
    expect(date).toBeDefined();
    const files = renderFiles(INPUTS, date);
    for (const f of files) {
      expect(readFileSync(join(pkgDir, f.relPath), 'utf8'), f.relPath).toBe(f.content);
    }
    expect(readFileSync(join(pkgDir, '.gen-menu.json'), 'utf8')).toBe(`${JSON.stringify(INPUTS, null, 2)}\n`);
    expect(menusTree(root)).toEqual([
      ...files.map(f => `menus/mars/${INPUTS.folder}/${f.relPath}`),
      `menus/mars/${INPUTS.folder}/.gen-menu.json`,
      'menus/mars/metric-catalog/src/index.ts',
    ].sort());

    const menusLines = readFileSync(join(root, MENUS_TS), 'utf8').split('\n');
    expect(menusLines[menusLines.findIndex(l => l.trim() === '// </gen:menu-imports>') - 1]).toBe(importLine(INPUTS));
    expect(menusLines[menusLines.findIndex(l => l.trim() === '// </gen:menu-spreads>') - 1]).toBe(spreadLine(INPUTS));
    const mainLines = readFileSync(join(root, MOCK_ASSEMBLY_TSX), 'utf8').split('\n');
    expect(mainLines[mainLines.findIndex(l => l.trim() === '// <gen:menu-mock-imports>') + 1]).toBe(
      `import { analyticsMock } from '${PACKAGE_PREFIX}menu-analytics/mock';`,
    );
    expect(mainLines[mainLines.findIndex(l => l.trim() === '// </gen:menu-mock-imports>') - 1]).toBe(mockImportLine(INPUTS));
    expect(mainLines[mainLines.findIndex(l => l.trim() === '// </gen:menu-mock-spreads>') - 1]).toBe(mockSpreadLine(INPUTS));
    const cssLines = readFileSync(join(root, STYLE_CSS), 'utf8').split('\n');
    expect(cssLines[cssLines.indexOf('/* </gen:menu-styles> */') - 1]).toBe(styleLine(INPUTS));
    const pkgLines = readFileSync(join(root, APP_PKG), 'utf8').split('\n');
    const depAt = pkgLines.indexOf(depLine(INPUTS));
    expect(depAt).toBeGreaterThan(-1);
    expect(pkgLines[depAt + 1]).toContain(`${PACKAGE_PREFIX}menu-home`);
    for (const line of editSummary({ root, inputs: INPUTS, files: [], packageDir: pkgDir, packageRel: 'menus/mars/gen-probe', edits: [] })) {
      expect(res.stdout).toContain(line);
    }
  });

  it('inserts the mock import/spread lines with exactly the existing region indentation (pins the #126 original bug)', async () => {
    const root = makeFixture();
    keep.push(root);
    expect((await runCli([FIXTURE_GROUP, ...GEN_ARGS], root)).status).toBe(0);
    const lines = readFileSync(join(root, MOCK_ASSEMBLY_TSX), 'utf8').split('\n');
    const region = (start: string, end: string): string[] =>
      lines.slice(lines.findIndex(l => l.trim() === start) + 1, lines.findIndex(l => l.trim() === end));
    const spreadRegion = region('// <gen:menu-mock-spreads>', '// </gen:menu-mock-spreads>');
    expect(spreadRegion).toEqual(['  ...analyticsMock,', mockSpreadLine(INPUTS)]);
    expect(leadOf(spreadRegion[1]), 'inserted spread row must match the analytics row indentation').toBe(leadOf(spreadRegion[0]));
    const importRegion = region('// <gen:menu-mock-imports>', '// </gen:menu-mock-imports>');
    expect(importRegion).toEqual([`import { analyticsMock } from '${PACKAGE_PREFIX}menu-analytics/mock';`, mockImportLine(INPUTS)]);
    expect(leadOf(importRegion[1]), 'inserted import row must match the analytics row indentation').toBe(leadOf(importRegion[0]));
  });

  it('wires the action import, spread and sample entry into their own marker regions (#1904)', async () => {
    const root = makeFixture();
    keep.push(root);
    expect((await runCli([FIXTURE_GROUP, ...GEN_ARGS], root)).status).toBe(0);
    const lines = readFileSync(join(root, MOCK_ASSEMBLY_TSX), 'utf8').split('\n');
    const region = (start: string, end: string): string[] =>
      lines.slice(lines.findIndex(l => l.trim() === start) + 1, lines.findIndex(l => l.trim() === end));
    expect(region('// <gen:menu-mock-action-imports>', '// </gen:menu-mock-action-imports>')).toEqual([mockActionImportLine(INPUTS)]);
    expect(region('// <gen:menu-mock-action-spreads>', '// </gen:menu-mock-action-spreads>')).toEqual([mockActionSpreadLine(INPUTS)]);
    expect(region('// <gen:menu-mock-sample-entries>', '// </gen:menu-mock-sample-entries>')).toEqual([mockSampleEntryLine(INPUTS)]);
  });

  it('refuses a second generate without changing bytes', async () => {
    const root = makeFixture();
    keep.push(root);
    expect((await runCli([FIXTURE_GROUP, ...GEN_ARGS], root)).status).toBe(0);
    const snapshot = appSnapshot(root);
    const tree = menusTree(root);
    const res = await runCli([FIXTURE_GROUP, ...GEN_ARGS], root);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/already (owned|exists)/);
    expect(appSnapshot(root)).toEqual(snapshot);
    expect(menusTree(root)).toEqual(tree);
  });

  it('dry-run prints the paths and edit lines and writes nothing', async () => {
    const root = makeFixture();
    keep.push(root);
    const snapshot = appSnapshot(root);
    const res = await runCli([FIXTURE_GROUP, ...GEN_ARGS, '--dry-run'], root);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('dry run');
    expect(res.stdout.endsWith('next: pnpm install\n')).toBe(true);
    for (const f of renderFiles(INPUTS)) {
      expect(res.stdout).toContain(`menus/mars/${INPUTS.folder}/${f.relPath}`);
    }
    for (const line of editSummary({ root, inputs: INPUTS, files: [], packageDir: '', packageRel: 'menus/mars/gen-probe', edits: [] })) {
      expect(res.stdout).toContain(line);
    }
    expect(appSnapshot(root)).toEqual(snapshot);
    expect(menusTree(root)).toEqual(['menus/mars/metric-catalog/src/index.ts']);
  });
});

describe('global Line/PRC capabilities (#552)', () => {
  // #673: every key (Line/PRC included) is `unsupported` through the shared contracts default; its key list is
  // pinned by apps/platform-web/src/__tests__/assembly/contracts-helpers.test.ts. The scaffold declares no capability of its own.
  it('new menus take the shared all-unsupported context and no-feature defaults', () => {
    const files = renderFiles(INPUTS);
    const manifest = files.find(f => f.relPath === 'src/index.ts')!.content;
    expect(manifest).toContain('context: contextCapabilities(),');
    expect(manifest).toContain('features: NO_FEATURES,');
    expect(manifest).not.toMatch(/'(apply|reference|unsupported)'/);
  });
});

it('generates version metadata and a matching changelog', () => {
  const files = renderFiles(INPUTS, '2026-01-02');
  const pkg = JSON.parse(files.find(f => f.relPath === 'package.json')!.content) as { version: string; ap: { sdk: string } };
  expect(pkg.version).toBe('0.1.0');
  expect(pkg.ap.sdk).toBe(SDK_RANGE);
  expect(files.find(f => f.relPath === 'CHANGELOG.md')?.content).toMatch(/^# @ap\/menu-gen-probe 변경 기록[\s\S]*^## 0\.1\.0 — 2026-01-02$/m);
});

it('uses the current UTC date for a generated changelog', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-01-02T23:59:00Z'));
    expect(renderFiles(INPUTS).find(f => f.relPath === 'CHANGELOG.md')?.content).toContain('## 0.1.0 — 2026-01-02\n');
  } finally {
    vi.useRealTimers();
  }
});
