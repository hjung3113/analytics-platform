import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const WORKSPACE_ROOT = join(__dirname, '..', '..');
const TEST_FILE = /\.(test|property\.test)\.(ts|tsx)$/;
const OVERLAY_READ = 'readWorkspaceRecord';
const OVERLAY_READ_COMMENT = /^\s*\/\/ overlay-read: \S/;

function listTestFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out = listTestFiles(path, out);
    else if (TEST_FILE.test(name)) out.push(path);
  }
  return out;
}

/**
 * Lists `label:line` of every call to the overlay-capable store reader that has no
 * `// overlay-read: <why>` comment on the line directly above. Calls are matched through their
 * import bindings: named, aliased (`as read`) and namespace (`store.readWorkspaceRecord`).
 */
function unannotatedOverlayReads(sourceText: string, label = 'control.ts'): string[] {
  const source = ts.createSourceFile(label, sourceText, ts.ScriptTarget.Latest, true);
  const lines = sourceText.split('\n');
  const names = new Set<string>([OVERLAY_READ]);
  const namespaces = new Set<string>();
  const offenders: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportSpecifier(node) && (node.propertyName?.text ?? node.name.text) === OVERLAY_READ) names.add(node.name.text);
    if (ts.isNamespaceImport(node)) namespaces.add(node.name.text);
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const direct = ts.isIdentifier(callee) && names.has(callee.text);
      const namespaced = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
        && namespaces.has(callee.expression.text) && callee.name.text === OVERLAY_READ;
      if (direct || namespaced) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
        if (!OVERLAY_READ_COMMENT.test(lines[line - 1] ?? '')) offenders.push(`${label}:${line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return offenders;
}

describe('durable reads in workspace tests (C22)', () => {
  it('every overlay read in a workspace test file carries an overlay-read comment', () => {
    const offenders = listTestFiles(WORKSPACE_ROOT).flatMap((file) =>
      unannotatedOverlayReads(readFileSync(file, 'utf8'), relative(WORKSPACE_ROOT, file).replace(/\\/g, '/')));
    expect(offenders).toEqual([]);
  });

  it('controls: comments and strings are ignored, other readers do not count', () => {
    expect(unannotatedOverlayReads('// readWorkspaceRecord(keys, storage, null);')).toEqual([]);
    expect(unannotatedOverlayReads("const text = 'readWorkspaceRecord(';")).toEqual([]);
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
    )).toEqual(['control.ts:2']);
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
