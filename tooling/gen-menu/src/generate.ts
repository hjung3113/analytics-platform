import { groupSpaces, idLiteral } from './menu-layout.ts';
import { GenMenuError } from './errors.ts';
import { hasSpecDirectory, locationPath, packageFolders, type PlacementRoot } from './package-location.ts';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  canonicalPath, depLine, importLine, menuPackage, mockActionImportLine, mockActionSpreadLine, mockImportLine, mockSampleEntryLine, mockSpreadLine, pageImportedIdentifiers, renderFiles,
  spreadLine, styleLine, PAGE_TYPES, type MenuInputs, type PageType,
} from './templates.ts';
import { writeAppFile } from './app-write.ts';
import { CODEOWNERS, insertCodeowner } from './codeowners.ts';
import { OWNERS_JSON, insertOwnerRow } from './owners-json.ts';

export { GenMenuError };

/** camelCase ids only: `master-data` and `MasterData` fail the regex, `HTMLParser` fails the first char. */
export const GROUP_RE = /^[a-z][a-zA-Z0-9]*$/;
const MENU_ID_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const PATH_SEGMENT = '([a-z0-9]+(-[a-z0-9]+)*|:[a-z][a-zA-Z0-9]*)';
const PATH_RE = new RegExp(`^/${PATH_SEGMENT}(/${PATH_SEGMENT})*$`);

/** Bindings and identifiers: reject reserved words that would break `import { manifests as <binding> }`,
 * plus strict-mode-only bindings (`eval`, `arguments`) (F5). */
const RESERVED_WORDS: Record<string, true> = {
  break: true, case: true, catch: true, class: true, const: true, continue: true, debugger: true,
  default: true, delete: true, do: true, else: true, enum: true, export: true, extends: true,
  false: true, finally: true, for: true, function: true, if: true, import: true, in: true,
  instanceof: true, new: true, null: true, return: true, super: true, switch: true, this: true,
  throw: true, true: true, try: true, typeof: true, var: true, void: true, while: true, with: true,
  yield: true, let: true, static: true, await: true, implements: true, interface: true,
  package: true, private: true, protected: true, public: true, eval: true, arguments: true,
};

export const MENUS_TS = 'apps/platform-web/src/menus.ts';
export const MOCK_ASSEMBLY_TSX = 'apps/platform-web/src/dev/mock-assembly.tsx';
export const STYLE_CSS = 'apps/platform-web/src/style.css';
export const APP_PKG = 'apps/platform-web/package.json';

export const IMPORT_START = '// <gen:menu-imports>';
export const IMPORT_END = '// </gen:menu-imports>';
export const GROUPS_END = '// </gen:menu-groups>';
export const SPREADS_START = '// <gen:menu-spreads>';
export const SPREADS_END = '// </gen:menu-spreads>';
export const MOCK_IMPORTS_START = '// <gen:menu-mock-imports>';
export const MOCK_IMPORTS_END = '// </gen:menu-mock-imports>';
export const MOCK_SPREADS_START = '// <gen:menu-mock-spreads>';
export const MOCK_SPREADS_END = '// </gen:menu-mock-spreads>';
export const MOCK_ACTION_IMPORTS_START = '// <gen:menu-mock-action-imports>';
export const MOCK_ACTION_IMPORTS_END = '// </gen:menu-mock-action-imports>';
export const MOCK_ACTION_SPREADS_START = '// <gen:menu-mock-action-spreads>';
export const MOCK_ACTION_SPREADS_END = '// </gen:menu-mock-action-spreads>';
export const MOCK_SAMPLE_ENTRIES_START = '// <gen:menu-mock-sample-entries>';
export const MOCK_SAMPLE_ENTRIES_END = '// </gen:menu-mock-sample-entries>';
export const STYLES_START = '/* <gen:menu-styles> */';
export const STYLES_END = '/* </gen:menu-styles> */';

/** `masterData` → `master-data` (folder, package name tail). */
export const kebab = (camel: string): string => camel.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`);

/** `gen-probe` → `GenProbe` (page component name). */
export const pageName = (menuId: string): string =>
  menuId.split('-').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('');

/** Shape normalization only, matching createRegistry after canonical paths and aliases are expanded: split on '/', drop empty
 * segments (leading/trailing/double slashes), whole-segment params become ':'. Static-vs-param
 * overlaps are allowed by the kernel, so only identical shapes collide. */
export const pathShape = (path: string): string =>
  `/${path.split('/').filter(Boolean).map(s => (s.startsWith(':') ? ':' : s)).join('/')}`;

/** Walk up from the generator's own directory for `pnpm-workspace.yaml`. */
export function findWorkspaceRoot(startDir: string): string {
  let dir = startDir;
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new GenMenuError('pnpm-workspace.yaml not found — pass --root <dir>');
    dir = parent;
  }
}

export function resolveRoot(explicit?: string): string {
  const root = explicit === undefined
    ? findWorkspaceRoot(dirname(fileURLToPath(import.meta.url)))
    : explicit;
  if (!existsSync(join(root, 'pnpm-workspace.yaml'))) {
    throw new GenMenuError(`'${root}' has no pnpm-workspace.yaml`);
  }
  return root;
}

function readText(root: string, rel: string): string {
  const path = join(root, rel);
  if (!existsSync(path)) throw new GenMenuError(`${rel} not found`);
  return readFileSync(path, 'utf8');
}

/** A plain string literal for the id/group/path properties of one manifest entry (F6). */
export type ManifestEntry = { id: string; group: string; path: string; aliases?: string[] };

/** ADR-0093: explicit legacy paths and aliases remain routes alongside the derived canonical path. */
export function manifestPaths(entry: ManifestEntry, groups: ReadonlyMap<string, string | null>): string[] {
  const space = groups.get(entry.group);
  const paths = [entry.path, ...(entry.aliases ?? [])];
  paths.push(canonicalPath({ menuId: entry.id, path: entry.path, space: space ?? null }));
  return [...new Set(paths)];
}

/**
 * F6/R2: collect id/group/path string literals from the `manifests` array of one index file with
 * the TS parser — any quote style, any spacing. Refusals, never skips: object spreads, computed
 * properties, non-literal values, missing keys, and anything but exactly one local
 * `export const manifests = [...]` declaration (a re-export or missing declaration refuses too).
 */
export function manifestEntries(sourceText: string, rel: string): ManifestEntry[] {
  const sf = ts.createSourceFile(rel, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const entries: ManifestEntry[] = [];
  let declarations = 0;
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt) || !(stmt.modifiers ?? []).some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const d of stmt.declarationList.declarations) {
      if (!(ts.isIdentifier(d.name) && d.name.text === 'manifests')) continue;
      declarations++;
      if (declarations > 1) unsupportedEntry(rel);
      const init = d.initializer;
      if (init === undefined || !ts.isArrayLiteralExpression(init)) {
        throw new GenMenuError(`unsupported manifest form in ${rel} — manifests must be an array literal`);
      }
      // `const GROUP = groupId('x')` at the top of the file stands for that group (one const per package, ADR-0072 decision 4).
      const groupConsts = new Map<string, string>();
      for (const other of sf.statements) {
        if (!ts.isVariableStatement(other)) continue;
        for (const c of other.declarationList.declarations) {
          const literal = c.initializer === undefined ? undefined : idLiteral(c.initializer, 'groupId');
          if (ts.isIdentifier(c.name) && literal !== undefined && c.initializer !== undefined && !ts.isStringLiteral(c.initializer)) groupConsts.set(c.name.text, literal);
        }
      }
      for (const element of init.elements) {
        if (!ts.isObjectLiteralExpression(element)) unsupportedEntry(rel);
        const values: Partial<ManifestEntry> = {};
        for (const prop of element.properties) {
          if (ts.isSpreadAssignment(prop) || ts.isComputedPropertyName(prop.name)) {
            unsupportedEntry(rel);
          }
          if (!ts.isPropertyAssignment(prop)) continue;
          const name = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : undefined;
          if (name === 'aliases') {
            if (!ts.isArrayLiteralExpression(prop.initializer) || !prop.initializer.elements.every(ts.isStringLiteral)) unsupportedEntry(rel);
            values.aliases = prop.initializer.elements.map(value => (value as ts.StringLiteral).text);
            continue;
          }
          if (name === undefined || (name !== 'id' && name !== 'group' && name !== 'path')) continue;
          const value = name === 'group'
            ? (ts.isIdentifier(prop.initializer) ? groupConsts.get(prop.initializer.text) : idLiteral(prop.initializer, 'groupId'))
            : (ts.isStringLiteral(prop.initializer) ? prop.initializer.text : undefined);
          if (value === undefined) unsupportedEntry(rel);
          values[name] = value;
        }
        if (values.id === undefined || values.group === undefined || values.path === undefined) unsupportedEntry(rel);
        entries.push({ id: values.id, group: values.group, path: values.path, ...(values.aliases ? { aliases: values.aliases } : {}) });
      }
    }
  }
  if (declarations === 0) {
    throw new GenMenuError(`unsupported manifest form in ${rel} — no local 'export const manifests = [...]' declaration`);
  }
  return entries;
}

/** The `name` of `<folder>/package.json`, or undefined when absent or unreadable. */
export function packageName(root: string, folder: string): string | undefined {
  try {
    const name = (JSON.parse(readFileSync(join(root, folder, 'package.json'), 'utf8')) as { name?: unknown }).name;
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined;
  }
}

function unsupportedEntry(rel: string): never {
  throw new GenMenuError(`unsupported manifest form in ${rel}`);
}

/** Every `menus/<space>/<folder>/src/index.ts` and `platform/<folder>/src/index.ts` that exists, parsed into manifest literals; `folder` is repo-relative. */
function menuManifests(root: string): { folder: string; entries: ManifestEntry[] }[] {
  const result: { folder: string; entries: ManifestEntry[] }[] = [];
  for (const folder of packageFolders(root)) {
    const rel = `${folder}/src/index.ts`;
    const path = join(root, rel);
    if (!existsSync(path)) continue;
    result.push({ folder, entries: manifestEntries(readFileSync(path, 'utf8'), rel) });
  }
  return result;
}

/** F5: every binding name a top-level declaration in an app file introduces (imports included). */
export function appTopLevelBindings(
  text: string,
  fileName = MENUS_TS,
  kind: ts.ScriptKind = ts.ScriptKind.TS,
): Set<string> {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  const names = new Set<string>();
  const add = (name: ts.Identifier | undefined): void => {
    if (name !== undefined) names.add(name.text);
  };
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, collect);
  };
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      const clause = stmt.importClause;
      if (clause === undefined) continue;
      add(clause.name ?? undefined);
      if (clause.namedBindings !== undefined) {
        if (ts.isNamedImports(clause.namedBindings)) for (const el of clause.namedBindings.elements) add(el.name);
        else if (ts.isNamespaceImport(clause.namedBindings)) add(clause.namedBindings.name);
      }
      continue;
    }
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) collect(d.name);
    }
    if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt) || ts.isEnumDeclaration(stmt)) {
      add(stmt.name ?? undefined);
    }
  }
  return names;
}

const bracesIn = (line: string): number => (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);

/** F7: an import marker region may only contain import statements and comments. */
function assertImportsOnly(text: string, start: string, end: string, file: string): void {
  const lines = text.split('\n');
  const s = lines.findIndex(l => l.trim() === start);
  const e = lines.findIndex(l => l.trim() === end);
  if (s === -1 || e === -1 || e <= s) throw new GenMenuError(`import markers missing or out of order in ${file}`);
  let depth = 0;
  for (let i = s + 1; i < e; i++) {
    const line = (lines[i] as string).trim();
    if (depth > 0) {
      depth += bracesIn(line);
      continue;
    }
    if (line === '' || line.startsWith('//') || line.startsWith('/*') || line.startsWith('*')) continue;
    if (line.startsWith('import')) {
      depth += bracesIn(line);
      continue;
    }
    throw new GenMenuError(`${file} import marker region contains a non-import line: '${line}'`);
  }
  if (depth !== 0) throw new GenMenuError(`${file} import marker region has an unterminated import`);
}

/** F7: the marker comment must sit inside the named top-level array literal. */
function assertMarkerInsideArray(menusText: string, arrayName: string, marker: string): void {
  const sf = ts.createSourceFile(MENUS_TS, menusText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const d of stmt.declarationList.declarations) {
      if (!(ts.isIdentifier(d.name) && d.name.text === arrayName)) continue;
      if (d.initializer === undefined || !ts.isArrayLiteralExpression(d.initializer)) {
        throw new GenMenuError(`'${arrayName}' in ${MENUS_TS} is not an array literal`);
      }
      const at = standaloneMarkerPositions(menusText, marker)[0] ?? -1;
      if (d.initializer.getStart(sf) < at && at < d.initializer.getEnd()) return;
      throw new GenMenuError(`marker '${marker}' is not inside the '${arrayName}' array literal in ${MENUS_TS}`);
    }
  }
  throw new GenMenuError(`'${arrayName}' array literal not found in ${MENUS_TS}`);
}

/** The mock assembly's one endpoint list (#153): `export const MOCK_ENDPOINTS[: T] = [ ... ];` at top level. */
export const MOCK_ENDPOINTS = 'MOCK_ENDPOINTS';
/** The mock assembly's action list and write-sample list (#1904), same declaration form. */
export const MOCK_ACTIONS = 'MOCK_ACTIONS';
export const MOCK_WRITE_SAMPLES = 'MOCK_WRITE_SAMPLES';

function mockAssemblyArray(sf: ts.SourceFile, name: string): ts.ArrayLiteralExpression | undefined {
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const d of stmt.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer !== undefined && ts.isArrayLiteralExpression(d.initializer)) {
        return d.initializer;
      }
    }
  }
  return undefined;
}

/** F7: the marker comment must sit inside the named mock-assembly array literal. */
function assertMarkerInsideMockArray(mainText: string, arrayName: string, marker: string): void {
  const sf = ts.createSourceFile(MOCK_ASSEMBLY_TSX, mainText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const array = mockAssemblyArray(sf, arrayName);
  if (array === undefined) throw new GenMenuError(`${arrayName} = [...] array literal not found in ${MOCK_ASSEMBLY_TSX}`);
  const at = standaloneMarkerPositions(mainText, marker)[0] ?? -1;
  if (array.getStart(sf) < at && at < array.getEnd()) return;
  throw new GenMenuError(`marker '${marker}' is not inside the ${arrayName} array in ${MOCK_ASSEMBLY_TSX}`);
}

/** F7: every marker appears exactly once, pairs are ordered, and each pair sits in its right context. */
export function checkAppMarkers(menusText: string, styleText: string, mainText: string): void {
  const texts: Record<string, string> = { [MENUS_TS]: menusText, [STYLE_CSS]: styleText, [MOCK_ASSEMBLY_TSX]: mainText };
  const pairs: [string, string, string][] = [
    [IMPORT_START, IMPORT_END, MENUS_TS],
    [SPREADS_START, SPREADS_END, MENUS_TS],
    [STYLES_START, STYLES_END, STYLE_CSS],
    [MOCK_IMPORTS_START, MOCK_IMPORTS_END, MOCK_ASSEMBLY_TSX],
    [MOCK_SPREADS_START, MOCK_SPREADS_END, MOCK_ASSEMBLY_TSX],
    [MOCK_ACTION_IMPORTS_START, MOCK_ACTION_IMPORTS_END, MOCK_ASSEMBLY_TSX],
    [MOCK_ACTION_SPREADS_START, MOCK_ACTION_SPREADS_END, MOCK_ASSEMBLY_TSX],
    [MOCK_SAMPLE_ENTRIES_START, MOCK_SAMPLE_ENTRIES_END, MOCK_ASSEMBLY_TSX],
  ];
  for (const [start, end, file] of pairs) {
    const text = texts[file] as string;
    for (const marker of [start, end]) {
      const count = standaloneMarkerPositions(text, marker).length;
      if (count !== 1) throw new GenMenuError(`missing marker '${marker}' in ${file} (found ${count} standalone occurrences, expected exactly once)`);
    }
    const [startAt] = standaloneMarkerPositions(text, start);
    const [endAt] = standaloneMarkerPositions(text, end);
    if (startAt === undefined || endAt === undefined || startAt > endAt) {
      throw new GenMenuError(`markers out of order in ${file}: '${start}' must precede '${end}'`);
    }
  }
  const groupsCount = standaloneMarkerPositions(menusText, GROUPS_END).length;
  if (groupsCount !== 1) throw new GenMenuError(`missing marker '${GROUPS_END}' in ${MENUS_TS} (found ${groupsCount} standalone occurrences, expected exactly once)`);
  assertMarkerInsideArray(menusText, 'GROUPS', GROUPS_END);
  assertMarkerInsideArray(menusText, 'MENUS', SPREADS_END);
  assertImportsOnly(menusText, IMPORT_START, IMPORT_END, MENUS_TS);
  assertImportsOnly(mainText, MOCK_IMPORTS_START, MOCK_IMPORTS_END, MOCK_ASSEMBLY_TSX);
  assertImportsOnly(mainText, MOCK_ACTION_IMPORTS_START, MOCK_ACTION_IMPORTS_END, MOCK_ASSEMBLY_TSX);
  for (const [array, start, end] of [
    [MOCK_ENDPOINTS, MOCK_SPREADS_START, MOCK_SPREADS_END],
    [MOCK_ACTIONS, MOCK_ACTION_SPREADS_START, MOCK_ACTION_SPREADS_END],
    [MOCK_WRITE_SAMPLES, MOCK_SAMPLE_ENTRIES_START, MOCK_SAMPLE_ENTRIES_END],
  ] as const) {
    assertMarkerInsideMockArray(mainText, array, start);
    assertMarkerInsideMockArray(mainText, array, end);
  }
}

/**
 * R3: positions where `marker` occurs as a real standalone comment token — the scanner tracks
 * code/string/template/line-comment/block-comment state, so markers nested inside a block
 * comment, a string or a template literal are not counted.
 */
function standaloneMarkerPositions(text: string, marker: string): number[] {
  const found: number[] = [];
  let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' = 'code';
  let i = 0;
  while (i < text.length) {
    if (state === 'code' && text.startsWith(marker, i)) {
      found.push(i);
      if (marker.startsWith('//')) {
        while (i < text.length && text[i] !== '\n') i++;
        continue;
      }
      i += marker.length;
      continue;
    }
    const ch = text[i];
    if (state === 'code') {
      if (ch === '/' && text[i + 1] === '/') {
        state = 'line';
        i += 2;
        continue;
      }
      if (ch === '/' && text[i + 1] === '*') {
        state = 'block';
        i += 2;
        continue;
      }
      if (ch === "'") {
        state = 'single';
        i++;
        continue;
      }
      if (ch === '"') {
        state = 'double';
        i++;
        continue;
      }
      if (ch === '`') {
        state = 'template';
        i++;
        continue;
      }
    } else if (state === 'line') {
      if (ch === '\n') state = 'code';
    } else if (state === 'block') {
      if (ch === '*' && text[i + 1] === '/') {
        state = 'code';
        i += 2;
        continue;
      }
    } else if (ch === '\\') {
      i += 2;
      continue;
    } else if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"') || (state === 'template' && ch === '`')) {
      state = 'code';
    }
    i++;
  }
  return found;
}

/** R3: the proposed menus.ts must wire the new binding actively, not just parse. */
function assertActiveWiring(menusEdit: string, binding: string, pkgName: string): void {
  const sf = ts.createSourceFile(MENUS_TS, menusEdit, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let importActive = false;
  let spreadActive = false;
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === pkgName) {
      const clause = stmt.importClause;
      if (clause?.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          if (el.name.text === binding && (el.propertyName === undefined || (ts.isIdentifier(el.propertyName) && el.propertyName.text === 'manifests'))) {
            importActive = true;
          }
        }
      }
    }
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (!(ts.isIdentifier(d.name) && d.name.text === 'MENUS') || d.initializer === undefined || !ts.isArrayLiteralExpression(d.initializer)) continue;
        for (const element of d.initializer.elements) {
          if (ts.isSpreadElement(element) && ts.isIdentifier(element.expression) && element.expression.text === binding) {
            spreadActive = true;
          }
        }
      }
    }
  }
  if (!importActive) throw new GenMenuError(`proposed ${MENUS_TS} has no active import of '${binding}' from '${pkgName}' — refusing to write`);
  if (!spreadActive) throw new GenMenuError(`proposed ${MENUS_TS} has no active spread of '${binding}' inside MENUS — refusing to write`);
}

/** R3: the proposed mock-assembly.tsx must wire the mock binding actively, not just parse. */
function assertActiveMockWiring(mainEdit: string, binding: string, pkgName: string, arrayName = MOCK_ENDPOINTS, spread = true): void {
  const sf = ts.createSourceFile(MOCK_ASSEMBLY_TSX, mainEdit, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let importActive = false;
  const spreadActive = (mockAssemblyArray(sf, arrayName)?.elements ?? []).some(
    element => spread
      ? ts.isSpreadElement(element) && ts.isIdentifier(element.expression) && element.expression.text === binding
      : ts.isIdentifier(element) && element.text === binding,
  );
  const walk = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === pkgName) {
      const clause = node.importClause;
      if (clause?.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          if (el.name.text === binding) importActive = true;
        }
      }
    }
    node.getChildren(sf).forEach(walk);
  };
  walk(sf);
  if (!importActive) throw new GenMenuError(`proposed ${MOCK_ASSEMBLY_TSX} has no active import of '${binding}' from '${pkgName}' — refusing to write`);
  if (!spreadActive) throw new GenMenuError(`proposed ${MOCK_ASSEMBLY_TSX} has no active spread of '${binding}' inside the ${arrayName} array — refusing to write`);
}

function insertAbove(text: string, marker: string, line: string): string {
  const { lines, eol } = splitLines(text);
  const at = lines.findIndex(l => l.trim() === marker);
  if (at === -1) throw new GenMenuError(`missing marker '${marker}'`);
  lines.splice(at, 0, line);
  return lines.join(eol);
}

/** Insert the dependency line lexicographically inside the contiguous menu-* dependency lines. */
function insertDep(text: string, pkgName: string): string {
  const { lines, eol } = splitLines(text);
  const entries = lines
    .map((l, i) => ({ i, dep: parseDepLine(l) }))
    .filter((e): e is { i: number; dep: { indent: string; name: string } } => e.dep !== null);
  const first = entries[0];
  const last = entries.at(-1);
  if (first === undefined || last === undefined) throw new GenMenuError(`no menu dependency block in ${APP_PKG}`);
  if (entries.length !== last.i - first.i + 1) {
    throw new GenMenuError(`menu dependency block in ${APP_PKG} is not contiguous`);
  }
  const newLine = (comma: boolean): string => `${first.dep.indent}"${pkgName}": "workspace:*"${comma ? ',' : ''}`;
  // Before the first entry whose name sorts after the new one; else after the last (F2).
  const before = entries.find(e => e.dep.name > pkgName);
  if (before !== undefined) {
    // Preceding an existing entry, the new line can never be the object's last entry.
    lines.splice(before.i, 0, newLine(true));
    return lines.join(eol);
  }
  const lastText = (lines[last.i] as string).replace(/\r$/, '');
  // R4: the next non-whitespace token decides the comma — skip blank/whitespace-only lines.
  let next = '';
  for (let k = last.i + 1; k < lines.length; k++) {
    const candidate = (lines[k] as string).replace(/\r$/, '');
    if (candidate.trim() !== '') {
      next = candidate;
      break;
    }
  }
  const nextIsCloser = next.trimStart().startsWith('}');
  if (lastText.trimEnd().endsWith(',')) {
    lines.splice(last.i + 1, 0, newLine(!nextIsCloser));
  } else {
    // The comma-less entry ended the object: it takes the comma, the new entry takes none (N1).
    lines[last.i] = `${lastText},`;
    lines.splice(last.i + 1, 0, newLine(false));
  }
  return lines.join(eol);
}

/** The file's line ending (CRLF wins when present), so re-joined edits keep it. */
export function splitLines(text: string): { lines: string[]; eol: string } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return { lines: text.split(eol), eol };
}

export type OwnedLineState =
  | { kind: 'found'; at: number }
  | { kind: 'missing' }
  | { kind: 'duplicate'; count: number };

/**
 * Where `line` sits strictly inside the marker region: full-line matches, tolerant only of a
 * trailing carriage return — never of indentation (F4).
 */
export function ownedLine(lines: string[], start: string, end: string, line: string): OwnedLineState {
  const s = lines.findIndex(l => l.trim() === start);
  const e = lines.findIndex(l => l.trim() === end);
  if (s === -1 || e === -1 || e <= s) return { kind: 'missing' };
  let count = 0;
  let at = -1;
  for (let i = s + 1; i < e; i++) {
    if ((lines[i] as string).replace(/\r$/, '') === line) {
      count++;
      at = i;
    }
  }
  if (count === 1) return { kind: 'found', at };
  return count === 0 ? { kind: 'missing' } : { kind: 'duplicate', count };
}

/** F9: refuse when `target` — or, for not-yet-created paths, its nearest existing ancestor — resolves outside the real root. */
export function checkInsideRoot(realRoot: string, target: string, label: string): void {
  let dir = target;
  let resolved: string | null = null;
  for (;;) {
    try {
      resolved = realpathSync(dir);
      break;
    } catch {
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  const boundary = resolved ?? dir;
  const inside = boundary === realRoot || boundary.startsWith(realRoot + sep);
  if (!inside) throw new GenMenuError(`${label} resolves outside the workspace root '${realRoot}' (via '${boundary}')`);
}

/** A menu-* workspace dependency line: indent, package name, optional trailing comma. */
export function parseDepLine(raw: string): { indent: string; name: string } | null {
  const m = /^(\s*)"([^"]*menu-[^"]*)": "workspace:\*"(,)?\s*?$/.exec(raw.replace(/\r$/, ''));
  return m === null ? null : { indent: m[1], name: m[2] };
}

export type FileEdit = { relPath: string; after: string };

export type GeneratePlan = {
  root: string;
  inputs: MenuInputs;
  /** Files relative to the package folder. */
  files: { relPath: string; content: string }[];
  packageDir: string;
  /** Repo-relative package folder: `menus/<space>/<folder>` or `platform/<folder>`. */
  packageRel: string;
  edits: FileEdit[];
  codeownerLine?: string;
  ownerRowLine?: string;
};

export type GenerateArgs = {
  root: string;
  group: string;
  menu?: string;
  labelKo?: string;
  labelEn?: string;
  path?: string;
  pageType?: string;
  /** Place a non-null-space group in `platform/<folder>`; a null-space group always goes there. */
  platform?: boolean;
};

/**
 * Validate in the §1 order and build every new file and edit in memory.
 * Throws before any write — `applyGenerate` only runs on a fully built plan.
 */
export function planGenerate(args: GenerateArgs): GeneratePlan {
  const { root } = args;
  const group = args.group;

  if (!GROUP_RE.test(group)) {
    throw new GenMenuError(`invalid group id '${group}' — use camelCase /^[a-z][a-zA-Z0-9]*$/ (rejects 'master-data', 'MasterData', 'HTMLParser')`);
  }
  if (RESERVED_WORDS[group] === true) {
    throw new GenMenuError(`invalid group id '${group}' — reserved word`);
  }
  const folder = kebab(group);
  const binding = group;
  const menuId = args.menu ?? folder;
  if (!MENU_ID_RE.test(menuId)) {
    throw new GenMenuError(`invalid --menu '${menuId}' — use kebab-case /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/ like 'metric-catalog'`);
  }
  const page = pageName(menuId);
  const pageImports = pageImportedIdentifiers();
  if (pageImports.includes(`${page}Screen`)) {
    throw new GenMenuError(`invalid --menu '${menuId}' — page component '${page}Screen' collides with the page template imports (${pageImports.join(', ')})`);
  }
  const pageType = args.pageType ?? 'overview';
  if (!(PAGE_TYPES as readonly string[]).includes(pageType)) {
    throw new GenMenuError(`invalid --page-type '${pageType}' — one of ${PAGE_TYPES.join(' | ')}`);
  }

  for (const [flag, value] of [['--label-ko', args.labelKo], ['--label-en', args.labelEn]] as const) {
    if (value === undefined || value === '') throw new GenMenuError(`${flag} is required and must be non-empty`);
    if (/['\\\r\n]/.test(value)) throw new GenMenuError(`${flag} must not contain ' \\ CR LF`);
  }
  const labelKo = args.labelKo as string;
  const labelEn = args.labelEn as string;

  let path = args.path ?? `/${folder}`;
  if (path === '/') throw new GenMenuError(`invalid --path '/' — home owns that route`);
  if (!PATH_RE.test(path)) {
    throw new GenMenuError(`invalid --path '${path}' — segments are [a-z0-9]+(-[a-z0-9]+)* or :[a-z][a-zA-Z0-9]*; no '?', '#', '\\', whitespace, empty segment`);
  }

  if (!existsSync(join(root, 'pnpm-workspace.yaml'))) {
    throw new GenMenuError(`'${root}' has no pnpm-workspace.yaml`);
  }
  // F9: every path this generator reads or writes must resolve inside the real root.
  const realRoot = realpathSync(root);
  for (const consumerRoot of ['menus', 'platform']) checkInsideRoot(realRoot, join(root, consumerRoot), `${consumerRoot}/`);
  for (const rel of [MENUS_TS, MOCK_ASSEMBLY_TSX, STYLE_CSS, APP_PKG, CODEOWNERS, OWNERS_JSON]) checkInsideRoot(realRoot, join(root, rel), rel);

  const menusText = readText(root, MENUS_TS);
  const stylesText = readText(root, STYLE_CSS);
  const mainText = readText(root, MOCK_ASSEMBLY_TSX);
  // F7: markers must be unique, ordered, and in the right context before planning.
  checkAppMarkers(menusText, stylesText, mainText);

  const spaces = new Set<string>();
  const groups = groupSpaces(menusText, spaces);
  if (!groups.has(group)) {
    throw new GenMenuError(`unknown group '${group}' — no GROUPS row in ${MENUS_TS}; add it by hand first (the generator does not add sidebar groups)`);
  }
  const space = groups.get(group) as string | null;
  if (args.path === undefined) path = space === null ? `/${folder}` : `/${space}/${menuId}`;
  if (path.split('/')[1] === 'board') throw new GenMenuError(`path '${path}' is reserved for the analysis board`);
  if (space === null && spaces.has(path.split('/')[1])) throw new GenMenuError(`space-less path '${path}' may not use a space's root`);
  const placement: PlacementRoot = space === null || args.platform === true ? 'platform' : 'menus';
  const packageRel = locationPath(placement, space, folder);
  checkInsideRoot(realRoot, join(root, packageRel, '..'), dirname(packageRel));
  checkInsideRoot(realRoot, join(root, packageRel), packageRel);
  const inputs: MenuInputs = { group, folder, space, placement, menuId, page, path, pageType: pageType as PageType, labelKo, labelEn, binding };

  // F6: ownership and id/path collisions are computed from parsed manifest literals, not text regexes.
  const manifests = menuManifests(root);
  for (const { folder: owner, entries } of manifests) {
    if (entries.some(entry => entry.group === group)) {
      throw new GenMenuError(`group '${group}' is already owned by ${owner} — one package per group`);
    }
  }

  const packageDir = join(root, packageRel);
  if (hasSpecDirectory(packageDir, packageRel)) inputs.preserveDocs = true;
  for (const { folder: owner } of manifests) {
    const name = packageName(root, owner);
    if (name === menuPackage(folder)) throw new GenMenuError(`package name '${name}' is already used by ${owner}`);
  }

  const shapes = new Set(manifestPaths({ id: menuId, group, path }, groups).map(pathShape));
  for (const { folder: owner, entries } of manifests) {
    for (const entry of entries) {
      if (entry.id === menuId) {
        throw new GenMenuError(`menu id '${menuId}' is already used by ${owner}`);
      }
      if (manifestPaths(entry, groups).some(existing => shapes.has(pathShape(existing)))) {
        throw new GenMenuError(`path shape '${pathShape(path)}' collides with ${owner} (menu '${entry.id}')`);
      }
    }
  }

  // F5: the binding must not collide with any top-level declaration in the app's menus.ts.
  if (appTopLevelBindings(menusText).has(binding)) {
    throw new GenMenuError(`binding '${binding}' is already imported or declared in ${MENUS_TS}`);
  }
  // F5: the mock binding must not collide with any top-level declaration in the app's mock-assembly.tsx.
  const mockBinding = `${group}Mock`;
  const mainBindings = appTopLevelBindings(mainText, MOCK_ASSEMBLY_TSX, ts.ScriptKind.TSX);
  for (const name of [mockBinding, `${group}ActionsMock`, `${group}WriteSamples`]) {
    if (mainBindings.has(name)) throw new GenMenuError(`binding '${name}' is already imported or declared in ${MOCK_ASSEMBLY_TSX}`);
  }

  const appPkgText = readText(root, APP_PKG);
  if (appPkgText.includes(`"${menuPackage(folder)}": "workspace:*"`)) {
    throw new GenMenuError(`${APP_PKG} already depends on ${menuPackage(folder)}`);
  }

  const menusEdit = insertAbove(
    insertAbove(menusText, IMPORT_END, importLine(inputs)),
    SPREADS_END,
    spreadLine(inputs),
  );
  // F7: the proposed menus.ts must parse before anything is written.
  const parsed = ts.transpileModule(menusEdit, { reportDiagnostics: true, fileName: MENUS_TS });
  if (parsed.diagnostics !== undefined && parsed.diagnostics.length > 0) {
    const first = parsed.diagnostics[0];
    throw new GenMenuError(`proposed ${MENUS_TS} does not parse: ${ts.flattenDiagnosticMessageText(first?.messageText, '\n')} — refusing to write`);
  }
  // R3: the wiring must be active code in the proposed AST, not commented-out text.
  assertActiveWiring(menusEdit, binding, menuPackage(folder));
  const mainEdit = insertAbove(
    insertAbove(
      insertAbove(
        insertAbove(
          insertAbove(mainText, MOCK_IMPORTS_END, mockImportLine(inputs)),
          MOCK_SPREADS_END,
          mockSpreadLine(inputs),
        ),
        MOCK_ACTION_IMPORTS_END,
        mockActionImportLine(inputs),
      ),
      MOCK_ACTION_SPREADS_END,
      mockActionSpreadLine(inputs),
    ),
    MOCK_SAMPLE_ENTRIES_END,
    mockSampleEntryLine(inputs),
  );
  // F7: the proposed mock-assembly.tsx must parse before anything is written.
  const mainParsed = ts.transpileModule(mainEdit, {
    reportDiagnostics: true,
    fileName: MOCK_ASSEMBLY_TSX,
    compilerOptions: { jsx: ts.JsxEmit.React },
  });
  if (mainParsed.diagnostics !== undefined && mainParsed.diagnostics.length > 0) {
    const first = mainParsed.diagnostics[0];
    throw new GenMenuError(`proposed ${MOCK_ASSEMBLY_TSX} does not parse: ${ts.flattenDiagnosticMessageText(first?.messageText, '\n')} — refusing to write`);
  }
  // R3: the mock wiring must be active code in the proposed AST, not commented-out text.
  assertActiveMockWiring(mainEdit, mockBinding, `${menuPackage(folder)}/mock`);
  assertActiveMockWiring(mainEdit, `${group}ActionsMock`, `${menuPackage(folder)}/mock`, MOCK_ACTIONS);
  assertActiveMockWiring(mainEdit, `${group}WriteSamples`, `${menuPackage(folder)}/mock`, MOCK_WRITE_SAMPLES, false);
  const stylesEdit = insertAbove(stylesText, STYLES_END, styleLine(inputs));
  const pkgEdit = insertDep(appPkgText, menuPackage(folder));
  // R4: the planned dependency block must stay valid JSON before anything is written.
  try {
    JSON.parse(pkgEdit);
  } catch (err) {
    throw new GenMenuError(`planned ${APP_PKG} is invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }

  const ownerEdit = insertCodeowner(readText(root, CODEOWNERS), packageRel);
  const edits = [
    { relPath: MENUS_TS, after: menusEdit },
    { relPath: MOCK_ASSEMBLY_TSX, after: mainEdit },
    { relPath: STYLE_CSS, after: stylesEdit },
    { relPath: APP_PKG, after: pkgEdit },
  ];
  if (ownerEdit !== undefined) edits.push({ relPath: CODEOWNERS, after: ownerEdit.after });
  // The architecture gate refuses a package without an owner role; a root without the list has no gate.
  const roleEdit = existsSync(join(root, OWNERS_JSON))
    ? insertOwnerRow(readText(root, OWNERS_JSON), packageRel, placement === 'platform' ? 'platform-feature' : 'menu')
    : undefined;
  if (roleEdit !== undefined) edits.push({ relPath: OWNERS_JSON, after: roleEdit.after });

  return {
    root,
    inputs,
    files: renderFiles(inputs),
    packageDir,
    packageRel,
    edits,
    codeownerLine: ownerEdit?.line,
    ownerRowLine: roleEdit?.line,
  };
}

export function applyGenerate(plan: GeneratePlan): void {
  // F3/R1: capture the original bytes of every app file before the first mutation.
  const snapshots = new Map<string, string>();
  for (const e of plan.edits) snapshots.set(e.relPath, readFileSync(join(plan.root, e.relPath), 'utf8'));

  // R1: a target is ATTEMPTED before writeFileSync runs — a partial write that throws still
  // counts, because its bytes may already differ from the snapshot.
  const attemptedAppWrites = new Set<string>();
  const failures: string[] = [];
  let originalError: unknown;
  const cleanup = new Set<string>();
  try {
    const preserveDocs = plan.inputs.preserveDocs === true;
    if (hasSpecDirectory(plan.packageDir, plan.packageRel) !== preserveDocs) {
      throw new GenMenuError(`${plan.packageRel} changed since planning`);
    }
    if (preserveDocs) {
      // Claim the scaffold directory before writing into a spec folder another generator may use.
      const src = join(plan.packageDir, 'src');
      mkdirSync(src);
      cleanup.add(src);
    } else {
      mkdirSync(dirname(plan.packageDir), { recursive: true });
      mkdirSync(plan.packageDir);
      cleanup.add(plan.packageDir);
    }
    for (const f of plan.files) {
      const target = join(plan.packageDir, f.relPath);
      mkdirSync(dirname(target), { recursive: true });
      if (preserveDocs) cleanup.add(join(plan.packageDir, f.relPath.split('/')[0]));
      writeFileSync(target, f.content);
    }
    const metadata = join(plan.packageDir, '.gen-menu.json');
    if (preserveDocs) cleanup.add(metadata);
    writeFileSync(metadata, `${JSON.stringify(plan.inputs, null, 2)}\n`);
    for (const e of plan.edits) {
      attemptedAppWrites.add(e.relPath);
      writeAppFile(join(plan.root, e.relPath), e.after);
    }
  } catch (err) {
    originalError = err;
  }
  if (originalError === undefined) return;
  // F3/R1: attempt every cleanup independently — one failure must not suppress the rest —
  // and for every attempted target compare current bytes to the snapshot, restoring when they
  // differ (a denied write whose bytes are unchanged needs no retry).
  for (const e of plan.edits) {
    if (!attemptedAppWrites.has(e.relPath)) continue;
    try {
      const path = join(plan.root, e.relPath);
      const snapshot = snapshots.get(e.relPath) ?? '';
      if (readFileSync(path, 'utf8') !== snapshot) writeFileSync(path, snapshot);
    } catch (restoreErr) {
      failures.push(`${e.relPath}: ${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}`);
    }
  }
  for (const path of cleanup) {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (rmErr) {
      failures.push(`${path}: ${rmErr instanceof Error ? rmErr.message : String(rmErr)}`);
    }
  }
  const original = originalError instanceof Error ? originalError : new GenMenuError(String(originalError));
  if (failures.length > 0) {
    throw new GenMenuError(`generate failed (${original.message}) and rollback could not restore: ${failures.join('; ')}`);
  }
  throw original;
}

/** The wiring lines, for stdout. */
export function editSummary(plan: GeneratePlan): string[] {
  return [
    `${MENUS_TS}: ${importLine(plan.inputs)}`,
    `${MENUS_TS}: ${spreadLine(plan.inputs)}`,
    `${MOCK_ASSEMBLY_TSX}: ${mockImportLine(plan.inputs)}`,
    `${MOCK_ASSEMBLY_TSX}: ${mockSpreadLine(plan.inputs)}`,
    `${MOCK_ASSEMBLY_TSX}: ${mockActionImportLine(plan.inputs)}`,
    `${MOCK_ASSEMBLY_TSX}: ${mockActionSpreadLine(plan.inputs)}`,
    `${MOCK_ASSEMBLY_TSX}: ${mockSampleEntryLine(plan.inputs)}`,
    `${STYLE_CSS}: ${styleLine(plan.inputs)}`,
    `${APP_PKG}: ${depLine(plan.inputs)}`,
    ...(plan.codeownerLine === undefined ? [] : [`${CODEOWNERS}: ${plan.codeownerLine}`]),
    ...(plan.ownerRowLine === undefined ? [] : [`${OWNERS_JSON}: ${plan.ownerRowLine}`]),
  ];
}
