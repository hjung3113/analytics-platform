import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const SOURCES = ['packages', 'menus', 'platform', 'apps/platform-web/src'];

// Domain IDs in tab work. Workspace entries may hold equipment IDs, covered by
// the held-equipment and Configuration-shaped workspace tests of `@ap/components`.
const allowedIds = {
  'packages/sdk/components/src/workspace/panels/useWorkspacePanels.ts': ['equipmentId'],
};
const definitionAndExport = [
  'packages/sdk/kernel/src/index.ts',
  'packages/sdk/kernel/src/platform/useTabWork.ts',
];

it('lists every production useTabWork consumer and its permitted domain IDs', () => {
  const candidates = globSync(SOURCES.map(dir => `${dir}/**/*.{ts,tsx}`), {
    cwd: ROOT,
    exclude: file => /(?:^|\/)(?:node_modules|dist|__tests__|coverage)(?:\/|$)/.test(file),
  });
  const users = candidates.filter(file => {
    if (definitionAndExport.includes(file) || /\.(?:test|spec|d)\.tsx?$/.test(file)) return false;
    const source = readFileSync(path.join(ROOT, file), 'utf8');
    if (!source.includes('useTabWork')) return false;
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.JSX, source);
    for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
      if (token === ts.SyntaxKind.Identifier && scanner.getTokenText() === 'useTabWork') return true;
    }
    return false;
  });
  expect(users.sort()).toEqual(Object.keys(allowedIds).sort());
});
