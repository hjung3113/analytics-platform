import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

it('assembles built-in menu contributions through one entry point', () => {
  const source = readFileSync(new URL('../../server.ts', import.meta.url), 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  expect(code).toMatch(/\.\.\.builtInMenuContributions\s*\(/);
  expect(code.match(/\b\w+Contribution\s*\(/g) ?? []).toEqual([]);
});
