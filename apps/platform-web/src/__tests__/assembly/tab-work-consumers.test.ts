import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const SOURCES = ['packages', 'menus', 'platform', 'apps/platform-web'];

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
    // Parsed, not scanned: a bare scanner reads the code after a `${…}` template as text.
    // A quoted name counts too: `import { 'useTabWork' as x }` and `kernel['useTabWork']` reach the same hook.
    const names = (node: ts.Node): boolean =>
      ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === 'useTabWork') || (ts.forEachChild(node, names) ?? false);
    return names(ts.createSourceFile(file, source, ts.ScriptTarget.Latest));
  });
  expect(users.sort()).toEqual(Object.keys(allowedIds).sort());
});
