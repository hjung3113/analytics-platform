import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const root = new URL('../../../../../../../', import.meta.url);

// Domain IDs in tab work. Workspace entries may hold equipment IDs, covered by
// the held-equipment and Configuration-shaped workspace tests.
const allowedIds = {
  'packages/sdk/components/src/workspace/panels/useWorkspacePanels.ts': ['equipmentId'],
};
const definitionAndExport = [
  'packages/sdk/kernel/src/index.ts',
  'packages/sdk/kernel/src/platform/useTabWork.ts',
];

it('lists every production useTabWork consumer and its permitted domain IDs', () => {
  const candidates = globSync(['apps', 'menus', 'packages', 'platform'].map(dir => `${dir}/**/*.{ts,tsx}`), {
    cwd: fileURLToPath(root),
    exclude: path => /(?:^|\/)(?:node_modules|dist|__tests__|coverage)(?:\/|$)/.test(path),
  });
  const users = candidates.filter(path => {
    if (definitionAndExport.includes(path) || /\.(?:test|spec|d)\.tsx?$/.test(path)) return false;
    const source = readFileSync(new URL(path, root), 'utf8');
    if (!source.includes('useTabWork')) return false;
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.JSX, source);
    for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
      if (token === ts.SyntaxKind.Identifier && scanner.getTokenText() === 'useTabWork') return true;
    }
    return false;
  });
  expect(users.sort()).toEqual(Object.keys(allowedIds).sort());
});

it('limits the receiver and loss predicate to the kept state and the tab address', () => {
  const source = readFileSync(new URL(Object.keys(allowedIds)[0]!, root), 'utf8');
  const cleanup = source.slice(source.indexOf('useLayoutEffect(() => () =>'), source.indexOf('useLayoutEffect(() => () =>') + 500);
  expect(cleanup).toMatch(/\{ hold: _hold, confirm: _confirm, status: _status, \.\.\.address \} = current.now/);
  expect(cleanup).toContain('current.detached = keptValue(current.state.panels)');
  const keep = source.slice(source.indexOf('const keepWork'), source.indexOf('const receive'));
  expect(keep).toContain('keptAddress(at)');
  expect(keep).not.toContain('...at');
});
