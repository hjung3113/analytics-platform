import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

function assemblyCode(path: string): string {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

const directContributionCalls = (code: string) => code.match(/\b\w+Contribution\s*\(/g) ?? [];

it('assembles built-in menu contributions through one entry point', () => {
  const shipped = assemblyCode('../../server.ts');
  expect(shipped).toMatch(/\.\.\.builtInMenuContributions\s*\(/);
  expect(directContributionCalls(shipped)).toEqual([]);
  // The core builder names only the contribution the core owns; products arrive through `opts.menuContributions`.
  expect(directContributionCalls(assemblyCode('../../composition/core-server.ts'))).toEqual(['homeNoticesContribution(']);
});
