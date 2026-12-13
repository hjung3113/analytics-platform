import { ESLint } from 'eslint';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { switchExhaustivenessExceptions } from '../switch-exhaustiveness-exceptions.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const RULE_ID = 'ap-switch/switch-exhaustiveness-check';

// #4032 L2a's reviewed allowances. Prune these rows alongside the list so a
// later change cannot reintroduce a removed allowance without editing this check.
const baseline: Record<string, Record<string, string[]>> = {
  'apps/platform-api/src/modules/log-lifecycle/domain/vf-review-snapshot.ts': {
    'vfInputFieldErrors: error . code': [
      '"invalid_arguments"', '"invalid_date"', '"invalid_enum_value"', '"invalid_intersection_types"',
      '"invalid_return_type"', '"invalid_string"', '"invalid_union_discriminator"', '"invalid_union"',
      '"not_finite"', '"not_multiple_of"',
    ],
  },
  'apps/platform-api/src/modules/log-lifecycle/repositories/lifecycle-read.ts': {
    'stageFilter: condition . op': ['"isNotEmpty"'],
    'processFilter: condition . op': ['"isNotEmpty"'],
  },
  'apps/platform-api/src/modules/log-lifecycle/vf-followup-admission.ts': {
    'admitVfFollowupResult: row . state': ['"cancelled"', '"failed"', '"succeeded"'],
  },
  'menus/log-dev/log-knowledge/src/pages/items/AssessFields.tsx': {
    'AssessControl/submit: result . outcome': ['"error"', '"forbidden"', '"not_found"'],
  },
  'menus/log-dev/log-knowledge/src/pages/items/ItemActivity.tsx': {
    'itemError: result . fieldErrors . find ( error => error . path [ 0 ] === "id" ) ?. code': ['undefined'],
  },
  'menus/log-dev/log-knowledge/src/pages/spec/conceptModel.ts': {
    'reviewOutcome: result . outcome': ['"error"', '"not_found"', '"unknown"'],
  },
  'menus/log-dev/log-models/src/mock/index.ts': {
    'read: f . op': [
      '"after"', '"before"', '"between"', '"contains"', '"endsWith"', '"eq"', '"equals"', '"gt"',
      '"gte"', '"lt"', '"lte"', '"neq"', '"notContains"', '"notEquals"', '"startsWith"',
    ],
  },
  'packages/sdk/components/src/chart/analysisChartShared.ts': {
    'followedChartKey: spec . kind': ['"boxPlot"', '"pareto"', '"scatter"'],
  },
};

it('keeps the production allowance list shrink-only', () => {
  const allowances = Object.fromEntries(
    Object.entries(switchExhaustivenessExceptions).map(([file, { switches }]) => [file, switches]),
  );
  expect(allowances).toEqual(baseline);
});

const importState = 'import type { State } from "./state";';
const missing = 'switch (state.kind) { case "open": break; }';
const partial = 'switch (state.kind) { case "open": case "closed": break; }';
const exhaustive = 'switch (state.kind) { case "open": case "closed": case "pending": break; }';
const read = (body: string) => `export function read(state: State) { ${body} }`;
const fixtures = {
  'missing.ts': `export function read(state: "open" | "closed") { switch (state) { case "open": break; } }`,
  'default.ts': `export function read(state: "open" | "closed") { switch (state) { case "open": default: break; } }`,
  'imported.ts': `${importState}\n${read(missing)}`,
  'allowed.ts': `${importState}\n${read(missing)}`,
  'stale.ts': `${importState}\n${read('return state.kind;')}`,
  'partial.ts': `${importState}\n${read(partial)}`,
  'moved.ts': `${importState}\n${read(exhaustive)}\nexport function other(state: State) { ${missing} }`,
  'ambiguous.ts': `${importState}\n${read(`${exhaustive}\n${missing}`)}`,
  'ambiguous-first.ts': `${importState}\n${read(`${missing}\n${exhaustive}`)}`,
  'formatted.ts': `${importState}\n${read('switch (\n  ( state /* same site */ . kind )\n) { case "open": break; }')}`,
  'quotes.ts': `${importState}\n${read("switch (state['kind']) { case 'open': break; }")}`,
  'extra-member.ts': `${importState}\n${read('switch (state.kind) { default: break; }')}`,
  'member-with-pipe.ts': 'export function read(state: { kind: "closed" | "open | waiting" }) { switch (state.kind) { default: break; } }',
};

const stale = (member: string) => `Stale switch exception for read: state . kind (${member}). Update the shrink-only list. Test fixture.`;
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

    const site = 'read: state . kind';
    const members = ['"closed"', '"pending"'];
    const allowances = {
      'allowed.ts': { [site]: members },
      'stale.ts': { [site]: members },
      'partial.ts': { [site]: members },
      'moved.ts': { [site]: members },
      'ambiguous.ts': { [site]: members },
      'ambiguous-first.ts': { [site]: members },
      'formatted.ts': { [site]: members },
      'quotes.ts': { 'read: state [ "kind" ]': members },
      'extra-member.ts': { [site]: members },
      'member-with-pipe.ts': { [site]: ['"open | waiting"'] },
    };
    vi.doMock('../switch-exhaustiveness-exceptions.js', () => ({
      switchExhaustivenessExceptions: Object.fromEntries(Object.entries(allowances).map(([file, switches]) => [
        path.relative(REPO_ROOT, path.join(src, file)).split(path.sep).join('/'),
        { reason: 'Test fixture.', switches },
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
    ['stale.ts', [stale('"closed"'), stale('"pending"')]],
    ['partial.ts', [stale('"closed"')]],
    ['moved.ts', [stale('"closed"'), stale('"pending"'), unmatched('"closed" | "pending"')]],
    ['ambiguous.ts', [stale('"closed"'), stale('"pending"'), unmatched('"closed" | "pending"')]],
    ['ambiguous-first.ts', [stale('"closed"'), stale('"pending"'), unmatched('"closed" | "pending"')]],
    ['formatted.ts', []],
    ['quotes.ts', []],
    ['extra-member.ts', [unmatched('"open"')]],
    ['member-with-pipe.ts', [unmatched('"closed"')]],
  ] as const)('checks %s', async (file, expected) => {
    const [result] = await eslint.lintFiles([path.join('src', file)]);
    expect(result!.messages.map(({ ruleId, message }) => [ruleId, message])).toEqual(
      expected.map(message => [RULE_ID, message]),
    );
  });
});
