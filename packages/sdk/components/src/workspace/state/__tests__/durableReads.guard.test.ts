import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const WORKSPACE_ROOT = join(__dirname, '..', '..');
const GUARD_FILE = 'state/__tests__/durableReads.guard.test.ts';
const TEST_FILE = /\.(test|property\.test)\.(ts|tsx)$/;
const TEST_HELPER_FILE = /(^|\/)__tests__\/.*\.tsx?$/;
const SOURCE_FILE = /\.tsx?$/;
const OVERLAY_READ = 'readWorkspaceRecord';
const OVERLAY_READ_COMMENT = /^\s*\/\/ overlay-read: \S/;
function listFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out = listFiles(path, out);
    else if (SOURCE_FILE.test(name)) out.push(path);
  }
  return out;
}

/** Test files and every `.ts`/`.tsx` helper inside a `__tests__` folder. The guard's own controls are fixtures. */
function isGuardedFile(label: string): boolean {
  return label !== GUARD_FILE && (TEST_FILE.test(basename(label)) || TEST_HELPER_FILE.test(label));
}

function lineOf(source: ts.SourceFile, position: number): number {
  return source.getLineAndCharacterOfPosition(position).line + 1;
}

/** True when a real `// overlay-read: <reason>` comment leads the statement that holds `node`. */
function hasOverlayReadComment(node: ts.Node, text: string): boolean {
  // Climb to the enclosing statement, or to the object-literal property that holds the value.
  let holder: ts.Node = node;
  const leads = (): boolean => (ts.getLeadingCommentRanges(text, holder.getFullStart()) ?? [])
    .some((range) => OVERLAY_READ_COMMENT.test(text.slice(range.pos, range.end)));
  if (leads()) return true;
  while (holder.parent.kind !== ts.SyntaxKind.SourceFile) {
    holder = holder.parent;
    if (leads()) return true;
    if (ts.isStatement(holder) || ts.isPropertyAssignment(holder)) return false;
  }
  return false;
}

/**
 * Lists `label:line` of every occurrence of the overlay-capable store reader that is neither a plain
 * static import specifier nor a direct `readWorkspaceRecord(...)` call led by `// overlay-read: <why>`.
 * The rule works on tokens, not bindings: an alias, a namespace, a bracket, a re-export, a dynamic
 * import and a string mention all fail at their own line.
 */
function unannotatedOverlayReads(sourceText: string, label = 'control.ts'): string[] {
  const source = ts.createSourceFile(label, sourceText, ts.ScriptTarget.Latest, true);
  const offenders: string[] = [];
  const visit = (node: ts.Node): void => {
    if (node.parent !== undefined && ts.isImportSpecifier(node.parent)) {
      // Only the plain specifier passes; `readWorkspaceRecord as x` and the quoted `'readWorkspaceRecord' as x`
      // fail at the specifier's line.
      const named = (ts.isIdentifier(node) || ts.isStringLiteral(node)) && node.text === OVERLAY_READ;
      if (named && (node.parent.propertyName !== undefined || ts.isStringLiteral(node))) offenders.push(`${label}:${lineOf(source, node.parent.getStart(source))}`);
    } else if (ts.isIdentifier(node) && node.text === OVERLAY_READ) {
      const shadow = ts.isParameter(node.parent) && node.parent.name === node;
      const callee = ts.isCallExpression(node.parent) && node.parent.expression === node
        && hasOverlayReadComment(node.parent, sourceText);
      if (!shadow && !callee) offenders.push(`${label}:${lineOf(source, node.getStart(source))}`);
    } else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
      || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node))
      && node.text.includes(OVERLAY_READ)) {
      offenders.push(`${label}:${lineOf(source, node.getStart(source))}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return offenders;
}

describe('durable reads in workspace tests (C22)', () => {
  it('every overlay read in a workspace test or test helper is a plain import or a commented direct call', () => {
    const offenders = listFiles(WORKSPACE_ROOT)
      .map((file) => relative(WORKSPACE_ROOT, file).replace(/\\/g, '/'))
      .filter(isGuardedFile)
      .flatMap((file) => unannotatedOverlayReads(readFileSync(join(WORKSPACE_ROOT, file), 'utf8'), file));
    expect(offenders).toEqual([]);
  });

  it('controls: comments and other readers do not count, a string mention does', () => {
    expect(unannotatedOverlayReads('// readWorkspaceRecord(keys, storage, null);')).toEqual([]);
    expect(unannotatedOverlayReads("const text = 'readWorkspaceRecord(';")).toEqual(['control.ts:1']);
    expect(unannotatedOverlayReads("import { readBackedRecord } from './backedRecord'; const r = readBackedRecord(s, k);")).toEqual([]);
    expect(unannotatedOverlayReads(
      "import { readBackedRecord } from './backedRecord'; const r = openWorkspace(readBackedRecord(s, k).input, ctx).state;",
    )).toEqual([]);
    expect(unannotatedOverlayReads("const other = readWorkspaceRecordish(s, k);")).toEqual([]);
  });

  it('control: an overlay read without the comment fails with its line, named, aliased or namespace', () => {
    expect(unannotatedOverlayReads('const r = readWorkspaceRecord(keys, storage, null);')).toEqual(['control.ts:1']);
    expect(unannotatedOverlayReads(
      "import { readWorkspaceRecord as read } from '../store';\nconst r = read(keys, s, null);",
    )).toEqual(['control.ts:1']);
    expect(unannotatedOverlayReads(
      "import * as store from '../store';\nconst r = store.readWorkspaceRecord(keys, s, null);",
    )).toEqual(['control.ts:2']);
  });

  it('control: the comment on the line directly above passes, elsewhere it does not', () => {
    expect(unannotatedOverlayReads(
      "// overlay-read: reader contract\nconst r = readWorkspaceRecord(keys, storage, null);",
    )).toEqual([]);
    expect(unannotatedOverlayReads(
      "const r = readWorkspaceRecord(keys, storage, null); // overlay-read: same line",
    )).toEqual(['control.ts:1']);
    expect(unannotatedOverlayReads(
      "// overlay-read:\nconst r = readWorkspaceRecord(keys, storage, null);",
    )).toEqual(['control.ts:2']);
    expect(unannotatedOverlayReads(
      "/* overlay-read: block comment */\nconst r = readWorkspaceRecord(keys, storage, null);",
    )).toEqual(['control.ts:2']);
  });

  it('control: a `// overlay-read:` line inside a template literal is not the comment of the next call', () => {
    expect(unannotatedOverlayReads(
      'const text = `first\n// overlay-read: inside a template\n`;\nconst r = readWorkspaceRecord(keys, storage, null);',
    )).toEqual(['control.ts:4']);
  });

  it('control: the dynamic alias, a namespace bracket and an alias from a static namespace fail, annotated or not', () => {
    expect(unannotatedOverlayReads(
      "const { readWorkspaceRecord: loadRecord } = await import('../store');\n// overlay-read: annotated\nconst record = loadRecord(keys, storage, null);",
    )).toEqual(['control.ts:1']);
    expect(unannotatedOverlayReads(
      "const { readWorkspaceRecord } = await import('../store');\nconst record = readWorkspaceRecord(keys, storage, null);",
    )).toEqual(['control.ts:1', 'control.ts:2']);
    expect(unannotatedOverlayReads(
      "import * as store from '../store';\n// overlay-read: annotated\nconst r = store['readWorkspaceRecord'](keys, s, null);",
    )).toEqual(['control.ts:3']);
    expect(unannotatedOverlayReads(
      "import * as store from '../store';\nconst { readWorkspaceRecord: load } = store;\n// overlay-read: annotated\nconst r = load(keys, s, null);",
    )).toEqual(['control.ts:2']);
    expect(unannotatedOverlayReads(
      "const store = await import('../store');\n// overlay-read: annotated\nconst r = store.readWorkspaceRecord(keys, s, null);",
    )).toEqual(['control.ts:3']);
    expect(unannotatedOverlayReads("export { readWorkspaceRecord } from '../store';")).toEqual(['control.ts:1']);
    expect(unannotatedOverlayReads(
      "import { 'readWorkspaceRecord' as loadRecord } from '../store';\n// overlay-read: reason\nconst r = loadRecord(k, s, null);",
    )).toEqual(['control.ts:1']);
  });

  it('control: a legitimate commented direct call passes, the same call without its comment fails', () => {
    const commented = [
      "import { readWorkspaceRecord } from '../store';",
      '// overlay-read: reader contract: pending bytes over storage',
      'const record = readWorkspaceRecord(keys, storage, null);',
    ].join('\n');
    expect(unannotatedOverlayReads(commented)).toEqual([]);
    expect(unannotatedOverlayReads(commented.replace('// overlay-read: reader contract: pending bytes over storage\n', '')))
      .toEqual(['control.ts:2']);
    // A parameter that shadows the imported name is a declaration, not a read; its calls still need the comment.
    expect(unannotatedOverlayReads(
      "function f(readWorkspaceRecord: (k: string, s: unknown, scope: string | null) => unknown) {\n  // overlay-read: local parameter\n  return readWorkspaceRecord(keys, s, null);\n}",
    )).toEqual([]);
    expect(unannotatedOverlayReads(
      "function f(readWorkspaceRecord: (k: string) => string) {\n  return readWorkspaceRecord(keys);\n}",
    )).toEqual(['control.ts:2']);
  });

  it('control: the original T-C8a shape fails inside a file that also holds a legitimate overlay read', () => {
    // A file allowance used to cover every other overlay call in the same file. The rule is per use.
    const shape = [
      "import { openScope } from '../scope';",
      "import { readWorkspaceRecord } from '../store';",
      '// overlay-read: reader contract: pending bytes over storage',
      'const pending = readWorkspaceRecord(keys, storage, null).input;',
      'const record = readWorkspaceRecord(keys, storage, null);',
      'openScope(..., record.input);',
    ].join('\n');
    expect(unannotatedOverlayReads(shape)).toEqual(['control.ts:5']);
    expect(unannotatedOverlayReads(shape.replace(
      'const record = readWorkspaceRecord',
      '// overlay-read: reader contract: pending bytes over storage\nconst record = readWorkspaceRecord',
    ))).toEqual([]);
  });
});
