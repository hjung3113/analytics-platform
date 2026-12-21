#!/usr/bin/env node
// Frozen fault manifest format (ap.fault-manifest/v2), scripted domain fault mutators,
// Vitest resolved-config target validation, and shared edit/digest utilities.
//
// Scripted classes (faults StrykerJS lacks):
//   own-key, null-proto, nullish-to-or, drop-await, int-plus-one,
//   int-minus-one, strict-to-loose-eq, find-to-findLast, stmt-drop, attr-drop.
// Checks every generated edit with the TypeScript parser (plus JS grammar check for
// unparenthesized ?? with ||/&&) so unparsable mutants are skipped instead of syntax errors.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import ts from 'typescript';

import { discover } from './test-proof-sources.mjs';
import { git, read, requireThat } from './test-proof-tree.mjs';

export const FAULT_MANIFEST_SCHEMA = 'ap.fault-manifest/v2';

const SHA256_HEX = /^[0-9a-f]{64}$/;
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[^/]+$/;
const CONFIG_FILE_PATTERN = /(?:^|\/)(?:vitest|vite)(?:\.[^/]+)?\.config\.[cm]?[jt]s$/;
const SUPPORT_FILE_PATTERN = /(?:^|\/)(?:test|__tests__|__fixtures__|__mocks__|__snapshots__|test-support|testing|tests-kit|fixtures)(?:\/|\.)|(?:^|[./-])test-(?:setup|support)\./;

const LINE_RULES = [
  ['own-key', /Object\.hasOwn\(([^,()]+),\s*([^()]+?)\)/g, (m) => `((${m[2]}) in (${m[1]}))`],
  ['null-proto', /Object\.create\(null\)( as [A-Za-z<>\[\], |]+)?/g, (m) => `({}${m[1] ?? ''})`],
  ['nullish-to-or', /\?\?(?!=)/g, () => '||'],
  ['drop-await', /\bawait\s+/g, () => ''],
  ['int-plus-one', /(?<![\w.$'"`-])(\d+)(?![\w.'"`%])/g, (m) => String(Number(m[1]) + 1)],
  ['int-minus-one', /(?<![\w.$'"`-])(\d+)(?![\w.'"`%])/g, (m) => String(Number(m[1]) - 1)],
  ['strict-to-loose-eq', /(?<![=!])(===|!==)(?!=)\s*(null|undefined)/g, (m) => `${m[1] === '===' ? '==' : '!='} ${m[2]}`],
  ['find-to-findLast', /\.find\(/g, () => '.findLast('],
];

const STMT_PATTERN = /^\s+(if \(.*\) )?[\w.$?!\[\]'"()]+(\(.*\)|\s*[-+|&?]{0,2}=\s*[^=].*|\+\+|--);\s*(\/\/.*)?$/;
const ATTR_PATTERN = /^\s+([A-Za-z][\w:-]*(=(\{.*\}|"[^"]*"))?|\{\.\.\..*\})\s*$/;
const SKIP_PREFIXES = ['return', 'const ', 'let ', 'throw', 'break', 'continue', 'export', 'import', 'type ', 'case ', 'default'];

export const FAULT_CLASSES = [
  ...LINE_RULES.map(([cls]) => cls),
  'stmt-drop',
  'attr-drop',
];

export const sha256Hex = (content) => {
  requireThat(typeof content === 'string', 'sha256Hex expects a string');
  return createHash('sha256').update(content, 'utf8').digest('hex');
};

export function normalizeRepoPath(value, label = 'package') {
  requireThat(typeof value === 'string' && value.trim().length > 0, `${label} must be a non-empty string`);
  requireThat(!isAbsolute(value), `${label} must be repo-relative, got: ${value}`);
  const normalized = posix.normalize(value.replaceAll('\\', '/')).replace(/\/+$/, '');
  const result = normalized === '' ? '.' : normalized;
  requireThat(result !== '..' && !result.startsWith('../'), `${label} must not escape repository: ${value}`);
  return result;
}

export function normalizeRelFile(value, label = 'file') {
  const normalized = normalizeRepoPath(value, label);
  requireThat(normalized !== '.' && !normalized.startsWith('./'), `${label} must be a relative file path: ${value}`);
  return normalized;
}

export const joinRepoPath = (pkg, file) => (pkg === '.' ? file : posix.join(pkg, file));

function validatePos(pos, label) {
  requireThat(pos && typeof pos === 'object' && !Array.isArray(pos), `${label} must be an object`);
  requireThat(Number.isInteger(pos.line) && pos.line >= 1, `${label}.line must be a positive integer`);
  requireThat(Number.isInteger(pos.column) && pos.column >= 1, `${label}.column must be a positive integer`);
  return { line: pos.line, column: pos.column };
}

export function validateRange(range, label = 'range') {
  requireThat(range && typeof range === 'object' && !Array.isArray(range), `${label} must be an object`);
  const start = validatePos(range.start, `${label}.start`);
  const end = validatePos(range.end, `${label}.end`);
  requireThat(end.line > start.line || (end.line === start.line && end.column >= start.column),
    `${label}.end must not precede start`);
  return { start, end };
}

/** Converts a 1-based { start: { line, column }, end: { line, column } } range (end column exclusive) to UTF-16 offsets. */
export function rangeToOffsets(source, range) {
  const lineStarts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) lineStarts.push(i + 1);
  }
  const offsetOf = ({ line, column }, label) => {
    requireThat(line >= 1 && line <= lineStarts.length, `${label} line ${line} out of range (1..${lineStarts.length})`);
    const lineStart = lineStarts[line - 1];
    const lineEnd = line < lineStarts.length ? lineStarts[line] - 1 : source.length;
    const lineLen = lineEnd - lineStart;
    // Allow column === lineLen + 1 (end of line) or lineLen + 2 when matching trailing newline.
    const offset = lineStart + (column - 1);
    requireThat(column >= 1 && offset <= source.length && column <= lineLen + 2,
      `${label} column ${column} out of range for line ${line} (length ${lineLen})`);
    return offset;
  };
  const start = offsetOf(range.start, 'range.start');
  const end = offsetOf(range.end, 'range.end');
  requireThat(end >= start, `range.end offset (${end}) precedes start offset (${start})`);
  return [start, end];
}

export function applyEdit(source, fault) {
  const [start, end] = rangeToOffsets(source, fault.range);
  const actual = source.slice(start, end);
  requireThat(actual === fault.original,
    `Fault edit mismatch for ${fault.id} (${fault.file}:${fault.range.start.line}:${fault.range.start.column}): expected ${JSON.stringify(fault.original)}, got ${JSON.stringify(actual)}`);
  return source.slice(0, start) + fault.replacement + source.slice(end);
}

export function computeFaultId({ group, file, range, kind, original, replacement }) {
  const key = JSON.stringify([
    group, file, range.start.line, range.start.column, range.end.line, range.end.column, kind, original, replacement,
  ]);
  return `${kind}:${sha256Hex(key).slice(0, 16)}`;
}

export function isForbiddenTargetPath(repoFile) {
  const norm = normalizeRelFile(repoFile, 'target');
  return TEST_FILE_PATTERN.test(norm)
    || CONFIG_FILE_PATTERN.test(norm)
    || SUPPORT_FILE_PATTERN.test(norm)
    || posix.basename(norm) === 'package.json';
}

/**
 * Validates that every product target file is NOT a test, setup, fixture, snapshot, or config file,
 * reusing Vitest's resolved-config discovery (`test-proof-sources.mjs#discover`).
 */
export function assertProductTargets({ root, pkg, testFiles, targetFiles, configFile }) {
  const canonicalRoot = realpathSync(resolve(root));
  const normPkg = normalizeRepoPath(pkg, 'package');
  const uniqueTargets = [...new Set(targetFiles.map((f) => normalizeRelFile(f, 'target')))].sort();
  requireThat(uniqueTargets.length > 0, 'At least one product target file is required');

  for (const file of uniqueTargets) {
    const repoFile = joinRepoPath(normPkg, file);
    requireThat(!isForbiddenTargetPath(repoFile), `Fault target must be product code (not test/setup/fixture/config): ${repoFile}`);
  }

  const repoTests = [...new Set(testFiles.map((f) => normalizeRelFile(f, 'test')))].sort()
    .map((file) => ({ file: joinRepoPath(normPkg, file) }));
  const repoFaults = uniqueTargets.map((file) => ({ file: joinRepoPath(normPkg, file) }));
  const configFiles = configFile !== undefined ? { [normPkg]: configFile } : undefined;
  const discovered = discover(canonicalRoot, { tests: repoTests, faults: repoFaults, configFiles });

  for (const file of uniqueTargets) {
    const repoFile = joinRepoPath(normPkg, file);
    requireThat(!discovered.oracleFiles.has(repoFile),
      `Fault target is part of the test/setup/fixture/config oracle: ${repoFile}`);
  }
  return { ...discovered, targets: uniqueTargets };
}

export function validateManifest(manifest) {
  requireThat(manifest && typeof manifest === 'object' && !Array.isArray(manifest), 'Manifest must be a JSON object');
  requireThat(manifest.schema === FAULT_MANIFEST_SCHEMA,
    `Unsupported manifest schema: ${JSON.stringify(manifest.schema)} (expected ${FAULT_MANIFEST_SCHEMA})`);
  const pkg = normalizeRepoPath(manifest.package, 'package');

  requireThat(Array.isArray(manifest.groups) && manifest.groups.length > 0, 'Manifest must define at least one group');
  const groupNames = new Set();
  const groups = manifest.groups.map((g, idx) => {
    requireThat(g && typeof g === 'object' && !Array.isArray(g), `groups[${idx}] must be an object`);
    requireThat(typeof g.name === 'string' && g.name.trim().length > 0, `groups[${idx}].name must be a non-empty string`);
    requireThat(!groupNames.has(g.name), `Duplicate group name in manifest: ${g.name}`);
    groupNames.add(g.name);
    requireThat(Array.isArray(g.tests) && g.tests.length > 0, `groups[${idx}].tests must be a non-empty array`);
    const tests = [...new Set(g.tests.map((f) => normalizeRelFile(f, `groups[${idx}].tests`)))].sort();
    return { name: g.name, tests };
  });

  requireThat(manifest.targets && typeof manifest.targets === 'object' && !Array.isArray(manifest.targets),
    'Manifest targets must be an object mapping file paths to sha256 digests');
  const targets = {};
  for (const [rawFile, digest] of Object.entries(manifest.targets)) {
    const file = normalizeRelFile(rawFile, 'targets key');
    requireThat(!Object.hasOwn(targets, file), `Duplicate target file in manifest: ${file}`);
    requireThat(typeof digest === 'string' && SHA256_HEX.test(digest), `targets[${file}] must be a 64-char sha256 hex digest`);
    const repoFile = joinRepoPath(pkg, file);
    requireThat(!isForbiddenTargetPath(repoFile), `Manifest target must be product code (not test/setup/fixture/config): ${repoFile}`);
    targets[file] = digest;
  }
  requireThat(Object.keys(targets).length > 0, 'Manifest must contain at least one target file');

  requireThat(Array.isArray(manifest.faults) && manifest.faults.length > 0, 'Manifest must contain at least one fault');
  const seenIds = new Set();
  const faults = manifest.faults.map((fault, idx) => {
    const label = `faults[${idx}]`;
    requireThat(fault && typeof fault === 'object' && !Array.isArray(fault), `${label} must be an object`);
    requireThat(typeof fault.id === 'string' && fault.id.trim().length > 0, `${label}.id must be a non-empty string`);
    requireThat(!seenIds.has(fault.id), `Duplicate fault id in manifest: ${fault.id}`);
    seenIds.add(fault.id);
    requireThat(typeof fault.group === 'string' && groupNames.has(fault.group),
      `${label}.group (${String(fault.group)}) does not match any manifest group`);
    const file = normalizeRelFile(fault.file, `${label}.file`);
    requireThat(Object.hasOwn(targets, file), `${label}.file (${file}) is missing from manifest targets`);
    const range = validateRange(fault.range, `${label}.range`);
    requireThat(typeof fault.original === 'string', `${label}.original must be a string`);
    requireThat(typeof fault.replacement === 'string', `${label}.replacement must be a string`);
    requireThat(fault.original !== fault.replacement, `${label} replacement equals original (${fault.id})`);
    requireThat(typeof fault.kind === 'string' && fault.kind.trim().length > 0, `${label}.kind must be a non-empty string`);
    return { id: fault.id, group: fault.group, file, range, original: fault.original, replacement: fault.replacement, kind: fault.kind };
  });

  const out = { schema: FAULT_MANIFEST_SCHEMA, package: pkg, groups, targets, faults };
  if (manifest.baseCommit !== undefined) {
    requireThat(typeof manifest.baseCommit === 'string' && manifest.baseCommit.length > 0, 'baseCommit must be a non-empty string');
    out.baseCommit = manifest.baseCommit;
  }
  return out;
}

function scriptKindFor(file) {
  const ext = extname(file).toLowerCase();
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

const isLogicalOrAnd = (kind) => kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.AmpersandAmpersandToken;

function findMixedNullishError(sf) {
  let found = null;
  const visit = (node) => {
    if (found) return;
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      const leftOp = ts.isBinaryExpression(node.left) ? node.left.operatorToken.kind : null;
      const rightOp = ts.isBinaryExpression(node.right) ? node.right.operatorToken.kind : null;
      const bad = (op === ts.SyntaxKind.QuestionQuestionToken && (isLogicalOrAnd(leftOp) || isLogicalOrAnd(rightOp)))
        || (isLogicalOrAnd(op) && (leftOp === ts.SyntaxKind.QuestionQuestionToken || rightOp === ts.SyntaxKind.QuestionQuestionToken));
      if (bad) {
        const { line, character } = sf.getLineAndCharacterOfPosition(node.operatorToken.getStart(sf));
        found = `TS5076 at ${line + 1}:${character + 1}: '??' and '||'/'&&' cannot be mixed without parentheses`;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

export function checkMutantParses(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKindFor(file));
  if (sf.parseDiagnostics?.length) {
    const diag = sf.parseDiagnostics[0];
    const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
    const { line, character } = sf.getLineAndCharacterOfPosition(diag.start ?? 0);
    return { ok: false, reason: `TS${diag.code} at ${line + 1}:${character + 1}: ${msg}` };
  }
  const mixed = findMixedNullishError(sf);
  if (mixed) return { ok: false, reason: mixed };
  return { ok: true };
}

function isCommentLine(line) {
  const trimmed = line.trimStart();
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
}

function countChar(text, char) {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) if (text[i] === char) count += 1;
  return count;
}

const inTrailingComment = (before) => before.includes('//') && countChar(before, "'") % 2 === 0 && countChar(before, '`') % 2 === 0;
const inLiteralForInt = (before, line) => countChar(before, "'") % 2 === 1
  || countChar(before, '`') % 2 === 1
  || countChar(before, '"') % 2 === 1
  || (/\/[^/ ]*$/.test(before) && line.includes('\\u'));

export function generateFaultsForSource(file, source, { group = 'default', classes } = {}) {
  const normFile = normalizeRelFile(file, 'file');
  const originalCheck = checkMutantParses(normFile, source);
  requireThat(originalCheck.ok, `Original source does not parse (${normFile}): ${originalCheck.reason}`);

  const enabled = new Set(classes?.length ? classes : FAULT_CLASSES);
  const lines = source.split('\n');
  const faults = [];
  const skippedUnparsable = [];
  const seenIds = new Set();

  const addCandidate = (kind, lineNumber, startCol, endCol, original, replacement) => {
    const range = { start: { line: lineNumber, column: startCol }, end: { line: lineNumber, column: endCol } };
    const id = computeFaultId({ group, file: normFile, range, kind, original, replacement });
    if (seenIds.has(id)) return;
    const fault = { id, group, file: normFile, range, original, replacement, kind };
    const mutated = applyEdit(source, fault);
    const parse = checkMutantParses(normFile, mutated);
    if (!parse.ok) {
      skippedUnparsable.push({ file: normFile, line: lineNumber, kind, reason: parse.reason });
      return;
    }
    seenIds.add(id);
    faults.push(fault);
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || isCommentLine(line)) continue;

    if (!trimmed.startsWith('import ') && !trimmed.startsWith('export type') && !trimmed.startsWith('type ')) {
      for (const [kind, pattern, replace] of LINE_RULES) {
        if (!enabled.has(kind)) continue;
        pattern.lastIndex = 0;
        for (const match of line.matchAll(pattern)) {
          const start = match.index ?? 0;
          const before = line.slice(0, start);
          if (inTrailingComment(before)) continue;
          if ((kind === 'int-plus-one' || kind === 'int-minus-one') && inLiteralForInt(before, line)) continue;
          const replacement = replace(match);
          if (replacement === match[0]) continue;
          addCandidate(kind, i + 1, start + 1, start + match[0].length + 1, match[0], replacement);
        }
      }
    }

    if (SKIP_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) continue;
    if (enabled.has('stmt-drop') && STMT_PATTERN.test(line)) {
      addCandidate('stmt-drop', i + 1, 1, line.length + 1, line, '');
    } else if (
      enabled.has('attr-drop')
      && normFile.endsWith('x')
      && ATTR_PATTERN.test(line)
      && !/[;,({\[]$/.test(trimmed)
      && (trimmed.includes('=') || trimmed.startsWith('{...') || /^[a-z][A-Za-z]*$/.test(trimmed))
    ) {
      addCandidate('attr-drop', i + 1, 1, line.length + 1, line, '');
    }
  }

  return { faults, skippedUnparsable };
}

export function buildManifest({ root, pkg = '.', group, tests, files, classes, handEdits = [], baseManifest = null, configFile, baseCommit }) {
  const normPkg = normalizeRepoPath(pkg, 'package');
  requireThat(typeof group === 'string' && group.trim().length > 0, 'group must be a non-empty string');
  requireThat(Array.isArray(tests) && tests.length > 0, `Group ${group} must specify at least one test file`);
  requireThat(Array.isArray(files) && files.length > 0, `Group ${group} must specify at least one product target file`);

  const normTests = [...new Set(tests.map((f) => normalizeRelFile(f, 'test')))].sort();
  const { targets: normFiles } = assertProductTargets({ root, pkg: normPkg, testFiles: normTests, targetFiles: files, configFile });

  const targets = baseManifest ? { ...baseManifest.targets } : {};
  const groups = baseManifest ? baseManifest.groups.filter((g) => g.name !== group).map((g) => ({ ...g })) : [];
  groups.push({ name: group, tests: normTests });

  const faults = baseManifest ? [...baseManifest.faults] : [];
  const seenIds = new Set(faults.map((f) => f.id));
  const skippedUnparsable = [];

  for (const file of normFiles) {
    const source = read(join(root, joinRepoPath(normPkg, file)));
    const digest = sha256Hex(source);
    if (Object.hasOwn(targets, file)) {
      requireThat(targets[file] === digest, `Target digest conflict for ${file}`);
    } else {
      targets[file] = digest;
    }
    const generated = generateFaultsForSource(file, source, { group, classes });
    for (const fault of generated.faults) {
      if (!seenIds.has(fault.id)) {
        seenIds.add(fault.id);
        faults.push(fault);
      }
    }
    skippedUnparsable.push(...generated.skippedUnparsable);
  }

  for (const raw of handEdits) {
    const file = normalizeRelFile(raw.file, 'hand.file');
    requireThat(Object.hasOwn(targets, file), `Hand-written fault references file outside manifest targets: ${file}`);
    const range = validateRange(raw.range, 'hand.range');
    const kind = raw.kind ?? 'hand';
    const id = raw.id ?? computeFaultId({ group: raw.group ?? group, file, range, kind, original: raw.original, replacement: raw.replacement });
    const fault = { id, group: raw.group ?? group, file, range, original: raw.original, replacement: raw.replacement, kind };
    const source = read(join(root, joinRepoPath(normPkg, file)));
    applyEdit(source, fault);
    requireThat(!seenIds.has(id), `Duplicate fault id: ${id}`);
    seenIds.add(id);
    faults.push(fault);
  }

  if (baseManifest?.baseCommit && baseCommit && baseManifest.baseCommit !== baseCommit) {
    throw new Error(`Manifest baseCommit (${baseManifest.baseCommit}) does not match current HEAD (${baseCommit})`);
  }
  const pinnedBaseCommit = baseManifest ? baseManifest.baseCommit : baseCommit;

  const manifest = validateManifest({
    schema: FAULT_MANIFEST_SCHEMA,
    package: normPkg,
    ...(pinnedBaseCommit ? { baseCommit: pinnedBaseCommit } : {}),
    groups,
    targets,
    faults,
  });
  return { manifest, skippedUnparsable };
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      pkg: { type: 'string' },
      group: { type: 'string' },
      tests: { type: 'string' },
      out: { type: 'string' },
      append: { type: 'string' },
      hand: { type: 'string' },
      classes: { type: 'string' },
      'vitest-config': { type: 'string' },
    },
  });

  requireThat(values.out && values.group && values.tests && positionals.length > 0,
    'Usage: node tooling/scripts/test-faults-generate.mjs --out <manifest.json> --group <name> --tests <tests.json> [--pkg <dir>] [--classes <a,b>] [--hand <edits.json>] [--append <manifest.json>] [--vitest-config <file>] [--root <dir>] <target1>...');

  const root = values.root ? resolve(values.root) : git(process.cwd(), 'rev-parse', '--show-toplevel');
  const tests = JSON.parse(read(resolve(values.tests)));
  const classes = values.classes ? values.classes.split(',').map((item) => item.trim()).filter(Boolean) : undefined;
  const handEdits = values.hand ? JSON.parse(read(resolve(values.hand))) : [];
  const baseManifest = values.append ? validateManifest(JSON.parse(read(resolve(values.append)))) : null;
  let baseCommit;
  if (existsSync(join(root, '.git'))) {
    try { baseCommit = git(root, 'rev-parse', 'HEAD'); } catch { /* empty repo */ }
  }

  const { manifest, skippedUnparsable } = buildManifest({
    root,
    pkg: values.pkg ?? baseManifest?.package ?? '.',
    group: values.group,
    tests,
    files: positionals,
    classes,
    handEdits,
    baseManifest,
    configFile: values['vitest-config'],
    baseCommit,
  });

  const outPath = resolve(values.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n');

  const byKind = {};
  for (const fault of manifest.faults) byKind[fault.kind] = (byKind[fault.kind] ?? 0) + 1;
  console.log(`${manifest.faults.length} faults written to ${outPath} (skipped unparsable: ${skippedUnparsable.length})`, JSON.stringify(byKind));
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
