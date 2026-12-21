import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const WORKSPACE_ROOT = join(__dirname, '..', '..');
const SELF = 'state/__tests__/durableReads.guard.test.ts';
const TEST_FILE = /\.(test|property\.test)\.(ts|tsx)$/;
const OVERLAY_READ = 'readWorkspaceRecord';

/**
 * Test files that may call the store's overlay reader (`readWorkspaceRecord`) outside the backing-storage
 * helper. Each reason names the reads it keeps. A "was written" or reload check is never one of them.
 */
const OVERLAY_READ_ALLOWED: Readonly<Record<string, string>> = {
  // The overlay reader itself is the subject: pending bytes, refused writes, projection and key resolution.
  'state/__tests__/storage.test.ts': 'reader contract: legacy fallback, scope index and key resolution',
  'state/__tests__/storage.contract.test.ts': 'reader contract: scope index, target switch, other key',
  'state/__tests__/storage.held.test.ts': 'reader contract: refused and held writes overlaid on storage',
  'state/__tests__/storage.projection.property.test.ts': 'reader contract: projecting adapter equals physical reader',
  '__tests__/PanelWorkspace.preferenceEffects.test.tsx': 'refused writes held in memory and dropped on unmount',
  '__tests__/PanelWorkspace.v2Persistence.test.tsx': 'v2 key resolution through the reader',
  '__tests__/arrangement.findings.test.tsx': 'live reads of held handles and refused writes (retarget, other tab, pending sync)',
  // Store clock stamps (`.at`) and `readInput` model the live present/reconcile path, which reads the overlay.
  'state/__tests__/scope.linearized.property.test.ts': 'live scope entry with store clock `.at`',
  'state/__tests__/scope.property.test.ts': 'live scope entry with store clock `.at`',
  'state/__tests__/arrangement.differential.property.test.ts': 'live mount/scope entry with store clock `.at`',
  'state/__tests__/design3.regressions.test.ts': 'seed open before any hold, `readInput` mirrors, owed (pre-deadline) snapshots',
  'state/__tests__/paneRoundTrip.property.test.ts': 'seed open before any hold, `readInput` mirrors, owed (pre-deadline) snapshots',
};

function listTestFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out = listTestFiles(path, out);
    else if (TEST_FILE.test(name)) out.push(path);
  }
  return out;
}

/**
 * Counts calls of the overlay reader under any imported name (`import { readWorkspaceRecord as read }`),
 * and those feeding an `openWorkspace(...)` call: a reload built on the pending overlay (C22).
 */
function overlayReadCalls(sourceText: string): { calls: number; reloads: number } {
  const source = ts.createSourceFile('control.ts', sourceText, ts.ScriptTarget.Latest, true);
  const names = new Set<string>([OVERLAY_READ]);
  let calls = 0;
  let reloads = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isImportSpecifier(node) && node.propertyName?.text === OVERLAY_READ) names.add(node.name.text);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text)) {
      calls += 1;
      for (let outer: ts.Node | undefined = node.parent; outer; outer = outer.parent) {
        if (!ts.isCallExpression(outer)) continue;
        if (ts.isIdentifier(outer.expression) && outer.expression.text === 'openWorkspace') reloads += 1;
        break;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { calls, reloads };
}

describe('durable reads in workspace tests (C22)', () => {
  it('every overlay read in a workspace test file is a named allowance', () => {
    // Controls: comments and strings are ignored; an aliased import still counts as the overlay reader.
    expect(overlayReadCalls('// readWorkspaceRecord(keys, storage, null);').calls).toBe(0);
    expect(overlayReadCalls("const text = 'readWorkspaceRecord(';").calls).toBe(0);
    expect(overlayReadCalls('const r = readWorkspaceRecord(keys, storage, null);').calls).toBe(1);
    expect(overlayReadCalls("import { readWorkspaceRecord as read } from '../store'; const r = read(keys, s, null);").calls).toBe(1);
    expect(overlayReadCalls("import { readBackedRecord } from './backedRecord'; const r = readBackedRecord(s, k);").calls).toBe(0);
    expect(overlayReadCalls('const r = openWorkspace(readWorkspaceRecord(keys, s, null).input, ctx).state;').reloads).toBe(1);
    expect(overlayReadCalls("import { readWorkspaceRecord as read } from '../store'; const r = openWorkspace(read(keys, s, null).input, ctx);").reloads).toBe(1);
    expect(overlayReadCalls("import { readBackedRecord } from './backedRecord'; const r = openWorkspace(readBackedRecord(s, k).input, ctx);").reloads).toBe(0);

    const offenders: string[] = [];
    const seen = new Set<string>();
    for (const file of listTestFiles(WORKSPACE_ROOT)) {
      const rel = relative(WORKSPACE_ROOT, file).replace(/\\/g, '/');
      if (rel === SELF) continue;
      const { calls, reloads } = overlayReadCalls(readFileSync(file, 'utf8'));
      if (calls === 0) continue;
      seen.add(rel);
      if (!OVERLAY_READ_ALLOWED[rel]) offenders.push(`${rel} (${calls} calls)`);
      // No allowance covers a reload: `openWorkspace` always opens backing-storage bytes.
      if (reloads > 0) offenders.push(`${rel} (${reloads} reloads from the overlay)`);
    }
    expect(offenders).toEqual([]);
    // A file that stops reading the overlay drops its allowance; a stale entry would hide the next unreviewed read.
    expect(Object.keys(OVERLAY_READ_ALLOWED).filter((rel) => !seen.has(rel))).toEqual([]);
  });
});
