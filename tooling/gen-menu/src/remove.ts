import { locationPath, packageFolders, parseLocation } from './package-location.ts';
import { existsSync, readFileSync, realpathSync, readdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { depLine, importLine, LEGACY_MANIFEST_TEST, mockActionImportLine, mockActionSpreadLine, mockImportLine, mockSampleEntryLine, mockSpreadLine, renderFiles, spreadLine, styleLine, type MenuInputs } from './templates.ts';
import {
  APP_PKG, GROUP_RE, GenMenuError, MOCK_ASSEMBLY_TSX, MENUS_TS, STYLE_CSS,
  IMPORT_END, IMPORT_START, MOCK_ACTION_IMPORTS_END, MOCK_ACTION_IMPORTS_START, MOCK_ACTION_SPREADS_END, MOCK_ACTION_SPREADS_START,
  MOCK_SAMPLE_ENTRIES_END, MOCK_SAMPLE_ENTRIES_START, MOCK_IMPORTS_END, MOCK_IMPORTS_START, MOCK_SPREADS_END, MOCK_SPREADS_START,
  SPREADS_END, SPREADS_START, STYLES_END, STYLES_START,
  checkAppMarkers, checkInsideRoot, kebab, ownedLine, parseDepLine, splitLines, type OwnedLineState,
} from './generate.ts';
import { writeAppFile } from './app-write.ts';
import { CODEOWNERS, codeownerRow, readCodeownersLines } from './codeowners.ts';
import { OWNERS_JSON, ownerRow, removeOwnerRow } from './owners-json.ts';

export type InsertSpec = { relPath: string; line: string; start?: string; end?: string };

export type RemovePlan = {
  root: string;
  inputs: MenuInputs;
  packageDir: string;
  /** The exact insert lines that must be removed, bounded to their owned region (F4). */
  inserts: InsertSpec[];
  deleteDir: string;
};

/** Check-only; throws `--remove: …` refusals and deletes nothing. */
export function planRemove(root: string, group: string): RemovePlan {
  if (!GROUP_RE.test(group)) {
    throw new GenMenuError(`invalid group id '${group}'`);
  }
  const realRoot = realpathSync(root);
  for (const consumerRoot of ['menus', 'platform']) checkInsideRoot(realRoot, join(root, consumerRoot), `--remove: ${consumerRoot}/`);
  const candidates: { location: string; inputs: MenuInputs }[] = [];
  for (const location of packageFolders(root)) {
    const dir = join(root, location);
    checkInsideRoot(realRoot, dir, `--remove: ${location}`);
    const meta = join(dir, '.gen-menu.json');
    if (!existsSync(meta)) continue;
    checkInsideRoot(realRoot, meta, `--remove: ${location}/.gen-menu.json`);
    let inputs: MenuInputs;
    try {
      inputs = JSON.parse(readFileSync(meta, 'utf8')) as MenuInputs;
    } catch {
      throw new GenMenuError(`--remove: ${location}/.gen-menu.json: not a generated package`);
    }
    if (inputs === null || typeof inputs !== 'object') throw new GenMenuError(`--remove: ${location}/.gen-menu.json: not a generated package`);
    if (inputs.group === group) candidates.push({ location, inputs });
  }
  if (candidates.length !== 1) {
    throw new GenMenuError(`--remove: expected exactly one generated package for '${group}', found ${candidates.length}${candidates.length === 0 ? ' (does not exist or not a generated package)' : ''}`);
  }
  const { location, inputs: raw } = candidates[0] as { location: string; inputs: MenuInputs };
  // Metadata written before platform/ existed has no placement and describes a `menus/<space>/<folder>` package.
  const stored = (raw as { placement?: unknown }).placement ?? 'menus';
  const mismatch = new GenMenuError(`--remove: metadata path mismatch: ${location}/.gen-menu.json`);
  if (stored !== 'menus' && stored !== 'platform') throw mismatch;
  const inputs: MenuInputs = { ...raw, placement: stored };
  // The discovered folder is the only trusted location: root, depth, space and folder must all agree with the metadata.
  let expected: string | undefined;
  try {
    const found = parseLocation(location);
    const spaceOk = inputs.space === null || (typeof inputs.space === 'string' && /^[a-z][a-z0-9-]*$/.test(inputs.space));
    if (spaceOk && typeof inputs.folder === 'string' && found.root === stored && found.folder === inputs.folder &&
        (found.root === 'platform' || found.space === inputs.space)) {
      expected = locationPath(stored, inputs.space, inputs.folder);
    }
  } catch {
    expected = undefined;
  }
  if (inputs.folder !== kebab(group) || expected !== location) throw mismatch;
  const packageDir = join(root, location);
  for (const rel of [MENUS_TS, MOCK_ASSEMBLY_TSX, STYLE_CSS, APP_PKG, CODEOWNERS, OWNERS_JSON]) checkInsideRoot(realRoot, join(root, rel), `--remove: ${rel}`);

  const changelogPath = join(packageDir, 'CHANGELOG.md');
  const changelog = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : '';
  const date = /^## 0\.1\.0 — (\d{4}-\d{2}-\d{2})$/m.exec(changelog)?.[1];
  if (!date || Number.isNaN(Date.parse(`${date}T00:00:00.000Z`)) || new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date) {
    throw new GenMenuError(`--remove: ${location}/CHANGELOG.md was edited`);
  }
  const files = renderFiles(inputs, date, { legacyTestLayout: existsSync(join(packageDir, LEGACY_MANIFEST_TEST)) });
  for (const f of files) {
    const path = join(packageDir, f.relPath);
    if (!existsSync(path) || readFileSync(path, 'utf8') !== f.content) {
      throw new GenMenuError(`--remove: ${location}/${f.relPath} was edited`);
    }
  }

  const menusLines = splitLines(readFileSync(join(root, MENUS_TS), 'utf8')).lines;
  const mainLines = splitLines(readFileSync(join(root, MOCK_ASSEMBLY_TSX), 'utf8')).lines;
  const styleLines = splitLines(readFileSync(join(root, STYLE_CSS), 'utf8')).lines;
  const pkgLines = splitLines(readFileSync(join(root, APP_PKG), 'utf8')).lines;
  // F7: the same marker rules apply on removal — the regions must be well-formed.
  checkAppMarkers(menusLines.join('\n'), styleLines.join('\n'), mainLines.join('\n'));
  const inserts: InsertSpec[] = [
    { relPath: MENUS_TS, line: importLine(inputs), start: IMPORT_START, end: IMPORT_END },
    { relPath: MENUS_TS, line: spreadLine(inputs), start: SPREADS_START, end: SPREADS_END },
    { relPath: MOCK_ASSEMBLY_TSX, line: mockImportLine(inputs), start: MOCK_IMPORTS_START, end: MOCK_IMPORTS_END },
    { relPath: MOCK_ASSEMBLY_TSX, line: mockSpreadLine(inputs), start: MOCK_SPREADS_START, end: MOCK_SPREADS_END },
    { relPath: MOCK_ASSEMBLY_TSX, line: mockActionImportLine(inputs), start: MOCK_ACTION_IMPORTS_START, end: MOCK_ACTION_IMPORTS_END },
    { relPath: MOCK_ASSEMBLY_TSX, line: mockActionSpreadLine(inputs), start: MOCK_ACTION_SPREADS_START, end: MOCK_ACTION_SPREADS_END },
    { relPath: MOCK_ASSEMBLY_TSX, line: mockSampleEntryLine(inputs), start: MOCK_SAMPLE_ENTRIES_START, end: MOCK_SAMPLE_ENTRIES_END },
    { relPath: STYLE_CSS, line: styleLine(inputs), start: STYLES_START, end: STYLES_END },
    { relPath: APP_PKG, line: depLine(inputs) },
  ];
  for (const ins of inserts) {
    const lines = ins.relPath === MENUS_TS ? menusLines : ins.relPath === MOCK_ASSEMBLY_TSX ? mainLines : ins.relPath === STYLE_CSS ? styleLines : pkgLines;
    const owned = ins.start !== undefined && ins.end !== undefined
      ? ownedLine(lines, ins.start, ins.end, ins.line)
      : depOwnership(lines, ins.line);
    if (owned.kind === 'missing') {
      throw new GenMenuError(`--remove: ${ins.relPath} was edited — the generated line is not present inside its owned region`);
    }
    if (owned.kind === 'duplicate') {
      throw new GenMenuError(`--remove: ${ins.relPath} was edited — the generated line appears ${owned.count} times inside its owned region`);
    }
  }

  const known = new Set([...files.map(f => f.relPath), '.gen-menu.json']);
  checkEntries(packageDir, location, '', known, { preserveDocs: inputs.preserveDocs === true });

  const ownersPath = join(root, CODEOWNERS);
  if (existsSync(ownersPath)) {
    const owner = codeownerRow(readCodeownersLines(readFileSync(ownersPath, 'utf8')), location);
    if (owner !== undefined) inserts.push({ relPath: CODEOWNERS, line: owner.text });
  }
  const ownerListPath = join(root, OWNERS_JSON);
  if (existsSync(ownerListPath)) {
    const row = ownerRow(readFileSync(ownerListPath, 'utf8'), location);
    if (row !== undefined) inserts.push({ relPath: OWNERS_JSON, line: row });
  }

  return { root, inputs, packageDir, inserts, deleteDir: location };
}

/** F4: the dep line is owned only when it appears exactly once inside the contiguous menu-dependency block. */
function depOwnership(lines: string[], line: string): OwnedLineState {
  const entries = lines
    .map((l, i) => ({ i, dep: parseDepLine(l) }))
    .filter((e): e is { i: number; dep: { indent: string; name: string } } => e.dep !== null);
  const first = entries[0];
  const last = entries.at(-1);
  if (first === undefined || last === undefined || entries.length !== last.i - first.i + 1) {
    return { kind: 'missing' };
  }
  const bare = line.replace(/,$/, '');
  let count = 0;
  let at = -1;
  for (const e of entries) {
    const t = (lines[e.i] as string).replace(/\r$/, '');
    if (t === line || t === bare) {
      count++;
      at = e.i;
    }
  }
  if (count === 1) return { kind: 'found', at };
  return count === 0 ? { kind: 'missing' } : { kind: 'duplicate', count };
}

/** Tool artifact directories turbo/vitest create at the top level of the package; deleted with the folder. */
const ARTIFACT_DIRS = new Set(['node_modules', '.turbo', 'dist', 'coverage']);

/** Only the known files (and top-level tool artifact dirs) may exist inside the generated package. */
function checkEntries(dir: string, display: string, base: string, known: Set<string>, options: { preserveDocs: boolean }): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const rel = base === '' ? e.name : `${base}/${e.name}`;
    if (e.isDirectory()) {
      if (base === '' && (ARTIFACT_DIRS.has(e.name) || (options.preserveDocs && e.name === 'docs'))) continue;
      checkEntries(join(dir, e.name), display, rel, known, options);
    } else if (!known.has(rel)) {
      throw new GenMenuError(`--remove: unexpected file ${display}/${rel}`);
    }
  }
}

/** F4: remove exactly the owned occurrence; refuse anything ambiguous before touching a byte. */
function removeOwnedLine(text: string, ins: InsertSpec, packageRel: string): string {
  if (ins.relPath === CODEOWNERS) {
    const row = codeownerRow(readCodeownersLines(text), packageRel);
    if (row?.text !== ins.line) throw new GenMenuError(`--remove: ${CODEOWNERS} was edited since planning`);
    return text.slice(0, row.start) + text.slice(row.end);
  }
  if (ins.relPath === OWNERS_JSON) {
    const after = removeOwnerRow(text, ins.line);
    if (after === undefined) throw new GenMenuError(`--remove: ${OWNERS_JSON} was edited since planning`);
    return after;
  }
  const { lines, eol } = splitLines(text);
  const owned = ins.start !== undefined && ins.end !== undefined
    ? ownedLine(lines, ins.start, ins.end, ins.line)
    : depOwnership(lines, ins.line);
  if (owned.kind !== 'found') throw new GenMenuError(`--remove: ${ins.relPath} was edited — the generated line is not uniquely present inside its owned region`);
  lines.splice(owned.at, 1);
  if (ins.relPath === APP_PKG) {
    // R4: the removed entry may have carried the object's closing comma position — the next
    // non-whitespace token decides, skipping blank/whitespace-only lines.
    const prev = (lines[owned.at - 1] ?? '') as string;
    let next = '';
    for (let k = owned.at; k < lines.length; k++) {
      const candidate = (lines[k] as string).replace(/\r$/, '');
      if (candidate.trim() !== '') {
        next = candidate;
        break;
      }
    }
    if (prev.trimEnd().endsWith(',') && next.trimStart().startsWith('}')) {
      lines[owned.at - 1] = prev.trimEnd().slice(0, -1);
    }
  }
  return lines.join(eol);
}

export function applyRemove(plan: RemovePlan): void {
  // F3: snapshot every app file before the first mutation; restore on failure.
  const snapshots = new Map<string, string>();
  for (const rel of new Set(plan.inserts.map(i => i.relPath))) {
    snapshots.set(rel, readFileSync(join(plan.root, rel), 'utf8'));
  }
  const edited = new Map<string, string>();
  // R1: a target is ATTEMPTED before writeFileSync runs — a partial write that throws still
  // counts, because its bytes may already differ from the snapshot.
  const attemptedWrites = new Set<string>();
  const failures: string[] = [];
  let originalError: unknown;
  let failedDeletingDir = false;
  let wroteAllAppFiles = false;
  try {
    for (const ins of plan.inserts) {
      const current = edited.get(ins.relPath) ?? readFileSync(join(plan.root, ins.relPath), 'utf8');
      edited.set(ins.relPath, removeOwnedLine(current, ins, plan.deleteDir));
    }
    // R4: the planned app manifest must stay valid JSON before anything is written.
    const plannedPkg = edited.get(APP_PKG);
    if (plannedPkg !== undefined) {
      try {
        JSON.parse(plannedPkg);
      } catch (err) {
        throw new GenMenuError(`planned ${APP_PKG} is invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    for (const [rel, content] of edited) {
      attemptedWrites.add(rel);
      writeAppFile(join(plan.root, rel), content);
    }
    wroteAllAppFiles = true;
    // R1: the final recursive deletion is inside the recovery/report scope — a failure here is
    // residual state (app wiring already removed) and must be reported, not thrown bare.
    if (plan.inputs.preserveDocs === true) {
      for (const name of readdirSync(plan.packageDir)) {
        if (name !== 'docs') rmSync(join(plan.packageDir, name), { recursive: true });
      }
    } else {
      rmSync(plan.packageDir, { recursive: true });
    }
  } catch (err) {
    originalError = err;
    failedDeletingDir = wroteAllAppFiles;
  }
  if (originalError !== undefined) {
    // R1/F3: restore attempted writes only when app-file updates failed. Directory deletion may be partial; keep its app wiring removed.
    for (const rel of failedDeletingDir ? [] : attemptedWrites) {
      try {
        const snapshot = snapshots.get(rel) ?? '';
        if (readFileSync(join(plan.root, rel), 'utf8') !== snapshot) writeFileSync(join(plan.root, rel), snapshot);
      } catch (restoreErr) {
        failures.push(`${rel}: ${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}`);
      }
    }
    if (failedDeletingDir) {
      if (existsSync(plan.packageDir)) {
        failures.push(`${plan.deleteDir}: could not be fully deleted — package directory remains`);
      }
    }
    const original = originalError instanceof Error ? originalError : new GenMenuError(String(originalError));
    if (failures.length > 0) {
      throw new GenMenuError(failedDeletingDir
        ? `--remove removed app wiring but package deletion failed (${original.message}): ${failures.join('; ')}`
        : `--remove failed (${original.message}) and rollback could not restore: ${failures.join('; ')}`);
    }
    throw original;
  }
  // Only a now-empty `menus/<space>` goes with its last package; the `platform/` root itself stays.
  const parent = dirname(plan.packageDir);
  if (plan.inputs.placement === 'menus' && readdirSync(parent).length === 0) rmdirSync(parent);
}
