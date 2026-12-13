import { ESLint } from 'eslint';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { switchExhaustivenessExceptions } from '../switch-exhaustiveness-exceptions.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const RULE_ID = 'ap-switch/switch-exhaustiveness-check';

// #4032 L2a's reviewed paths. Prune each path alongside the allowance list.
const baseline = [
  'apps/platform-api/src/modules/log-lifecycle/domain/vf-review-snapshot.ts',
  'apps/platform-api/src/modules/log-lifecycle/repositories/lifecycle-read.ts',
  'apps/platform-api/src/modules/log-lifecycle/vf-followup-admission.ts',
  'menus/log-dev/log-knowledge/src/pages/items/AssessFields.tsx',
  'menus/log-dev/log-knowledge/src/pages/items/ItemActivity.tsx',
  'menus/log-dev/log-knowledge/src/pages/spec/conceptModel.ts',
  'menus/log-dev/log-models/src/mock/index.ts',
  'packages/sdk/components/src/chart/analysisChartShared.ts',
];

it('keeps the production allowance list shrink-only', () => {
  expect(Object.keys(switchExhaustivenessExceptions).sort()).toEqual(baseline);
  for (const [file, reason] of Object.entries(switchExhaustivenessExceptions)) {
    expect(reason, file).toMatch(/\S/);
  }
});

const importState = 'import type { State } from "./state";';
const missing = 'switch (state.kind) { case "open": break; }';
const exhaustive = 'switch (state.kind) { case "open": case "closed": case "pending": break; }';
const read = (body: string) => `export function read(state: State) { ${body} }`;
const fixtures = {
  'missing.ts': `export function read(state: "open" | "closed") { switch (state) { case "open": break; } }`,
  'default.ts': `export function read(state: "open" | "closed") { switch (state) { case "open": default: break; } }`,
  'imported.ts': `${importState}\n${read(missing)}`,
  'allowed.ts': `${importState}\n${read(missing)}`,
  'allowed-mixed.ts': `${importState}
export function renamed(state: State, getKind: () => State["kind"]) {
  ${exhaustive}
  switch (
    state /* still has a missing case */ . kind
  ) { case "open": case "closed": break; }
  switch (getKind()) { case "open": break; }
}`,
  'stale-exhaustive.ts': `${importState}\n${read(exhaustive)}`,
  'stale-no-switch.ts': `${importState}\n${read('return state.kind;')}`,
  'unlisted-sibling.ts': `${importState}\n${read(missing)}`,
};

const stale = 'Stale switch exception. Remove this path from the shrink-only list. Test fixture.';
const unmatched = (members: string) => `Switch is not exhaustive. Cases not matched: ${members}`;

describe('switch exhaustiveness on saved project sources', () => {
  let cwd: string;
  let eslint: ESLint;

  beforeAll(async () => {
    cwd = await mkdtemp(path.join(REPO_ROOT, 'tooling/eslint/switch-test-'));
    const src = path.join(cwd, 'src');
    await mkdir(src);
    await writeFile(path.join(cwd, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true }, include: ['src'] }));
    await writeFile(path.join(src, 'state.ts'), 'export type State = { kind: "open" | "closed" | "pending" };');
    await Promise.all(Object.entries(fixtures).map(([file, source]) => writeFile(path.join(src, file), source)));

    const allowances = ['allowed.ts', 'allowed-mixed.ts', 'stale-exhaustive.ts', 'stale-no-switch.ts'];
    vi.doMock('../switch-exhaustiveness-exceptions.js', () => ({
      switchExhaustivenessExceptions: Object.fromEntries(allowances.map(file => [
        path.relative(REPO_ROOT, path.join(src, file)).split(path.sep).join('/'),
        'Test fixture.',
      ])),
    }));
    const { switchExhaustiveness } = await import('../switch-exhaustiveness.js');
    eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: [switchExhaustiveness] });
  });

  afterAll(async () => {
    vi.doUnmock('../switch-exhaustiveness-exceptions.js');
    if (cwd) await rm(cwd, { recursive: true });
  });

  it.each([
    ['missing.ts', [unmatched('"closed"')]],
    ['default.ts', [unmatched('"closed"')]],
    ['imported.ts', [unmatched('"closed" | "pending"')]],
    ['allowed.ts', []],
    ['allowed-mixed.ts', []],
    ['stale-exhaustive.ts', [stale]],
    ['stale-no-switch.ts', [stale]],
    ['unlisted-sibling.ts', [unmatched('"closed" | "pending"')]],
  ] as const)('checks %s', async (file, expected) => {
    const [result] = await eslint.lintFiles([path.join('src', file)]);
    expect(result!.messages.map(({ ruleId, message }) => [ruleId, message])).toEqual(
      expected.map(message => [RULE_ID, message]),
    );
  });
});
