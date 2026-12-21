import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { FAULT_CLASSES, generateFaultsForSource } from './test-faults-generate.mjs';
import { buildKillMatrix, greedyCover } from './test-faults-matrix.mjs';
import { applyFaultEdits, buildIsolatedEnv, replayFaults } from './test-faults-replay.mjs';
import { buildStrykerConfig, STRYKER_VERSION } from './test-faults-stryker.mjs';
import { compareFaults, formatVerifyLine, isCaught, loadStrykerStatuses, loadXkillStatuses } from './test-faults-verify.mjs';

const verifyCli = fileURLToPath(new URL('./test-faults-verify.mjs', import.meta.url));
const strykerScript = fileURLToPath(new URL('./test-faults-stryker.mjs', import.meta.url));

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeStrykerReport(mutants, testFiles = {}) {
  return {
    testFiles,
    files: {
      'src/a.ts': { mutants },
    },
  };
}

test('stryker config writer pins version in header and defaults to perTest without bail', (t) => {
  const root = makeTempDir(t, 'stryker-conf-');
  const scriptSource = readFileSync(strykerScript, 'utf8');
  assert.match(scriptSource, new RegExp(`@stryker-mutator/core@${STRYKER_VERSION.replaceAll('.', '\\.')}`));

  const conf = buildStrykerConfig({
    root,
    pkg: 'packages/sdk/kernel',
    name: 'ctx',
    testFiles: ['src/context/__tests__/a.test.ts'],
    mutate: ['src/context/a.ts'],
  });
  assert.equal(conf.testRunner, 'vitest');
  assert.equal(conf.coverageAnalysis, 'perTest');
  assert.equal(conf.disableBail, true);
  assert.equal(conf.ignoreStatic, true);
  assert.ok(conf.mutate.includes('!src/**/__tests__/**'));
  assert.equal(conf.tempDirName, '../../../.review/stryker-ctx');

  const toggled = buildStrykerConfig({
    root,
    pkg: 'packages/sdk/kernel',
    name: 'ctx',
    testFiles: ['src/context/__tests__/a.test.ts'],
    mutate: ['src/context/a.ts'],
    staticMutants: true,
    bail: true,
    concurrency: 1,
  });
  assert.equal(toggled.ignoreStatic, false);
  assert.equal(toggled.disableBail, false);
  assert.equal(toggled.concurrency, 1);
});

test('scripted fault generator covers all required classes and skips comments/types/string ints', () => {
  const source = [
    '// Object.hasOwn(a, b) ?? 1',
    'import { foo } from "./foo";',
    'export type Foo = { n: 2 };',
    'export async function run(map: Record<string, unknown>, items: number[]) {',
    '  const ok = Object.hasOwn(map, "k");',
    '  const store = Object.create(null) as Record<string, number>;',
    '  const val = store.x ?? 3;',
    '  const data = await Promise.resolve(val);',
    '  const isNone = data === null;',
    '  const hit = items.find((n) => n === 1);',
    '  const msg = "number 9 stays";',
    '  doWork(msg);',
    '  return (',
    '    <Button',
    '      disabled',
    '      aria-label="ok"',
    '    />',
    '  );',
    '}',
  ].join('\n');

  const faults = generateFaultsForSource('src/comp.tsx', source, { group: 'ui' });
  const seen = new Set(faults.map((f) => f.cls));
  for (const cls of FAULT_CLASSES) {
    assert.ok(seen.has(cls), `expected fault class ${cls}, got ${[...seen].join(', ')}`);
  }
  assert.ok(!faults.some((f) => f.line === 1));
  assert.ok(!faults.some((f) => f.line === 2));
  assert.ok(!faults.some((f) => f.line === 3));
  assert.ok(!faults.some((f) => (f.cls === 'int-plus-one' || f.cls === 'int-minus-one') && f.line === 11));

  const tsOnly = generateFaultsForSource('src/comp.ts', '  disabled\n', { group: 'pure' });
  assert.ok(!tsOnly.some((f) => f.cls === 'attr-drop'));
});

test('kill matrix computes unique kills, zero-kill tests and greedy cover at case and site levels', () => {
  const testFiles = {
    'src/a.test.ts': {
      tests: [
        { id: 't1', name: 'case 1', location: { start: { line: 5 } } },
        { id: 't2', name: 'case 2', location: { start: { line: 6 } } },
        { id: 't3', name: 'case 3', location: { start: { line: 20 } } },
        { id: 't4', name: 'zero', location: { start: { line: 30 } } },
      ],
    },
  };
  const mutants = [
    { id: '1', mutatorName: 'Cond', status: 'Killed', location: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } }, killedBy: ['t1'] },
    { id: '2', mutatorName: 'Cond', status: 'Killed', location: { start: { line: 2, column: 1 }, end: { line: 2, column: 2 } }, killedBy: ['t1', 't2'] },
    { id: '3', mutatorName: 'Cond', status: 'Killed', location: { start: { line: 3, column: 1 }, end: { line: 3, column: 2 } }, killedBy: ['t2', 't3'] },
    { id: '4', mutatorName: 'Cond', status: 'Timeout', location: { start: { line: 4, column: 1 }, end: { line: 4, column: 2 } } },
  ];
  const xkill = {
    'baseline:g': { total: 4 },
    'real:fix-1': { failed: [['src/a.test.ts', 'case 3', 'assertion']], suite_err: [] },
  };
  const siteMap = new Map([
    ['src/a.test.ts', [
      { line: 4, end: 10, title: 'table' },
      { line: 19, end: 25, title: 'scenario' },
      { line: 29, end: 35, title: 'zero' },
    ]],
  ]);

  const matrix = buildKillMatrix({
    groups: [{ group: 'g', stryker: [{ tag: 'P', report: makeStrykerReport(mutants, testFiles) }], xkill: [xkill] }],
    siteMap,
  });

  assert.equal(matrix.all.S.uniqueKillCases, 1);
  assert.equal(matrix.all.S.zeroKillCases, 1);
  assert.equal(matrix.all.SXH.zeroKillCases, 1);
  assert.equal(matrix.all.SXH.zeroKillSites, 1);
  assert.equal(matrix.all.SXH.status.Timeout, 1);
  assert.equal(matrix.all.SXH.minCases, 2);
  assert.equal(matrix.all.SXH.minSites, 2);
  assert.deepEqual(matrix.zeroKillCases, [['src/a.test.ts', 'zero']]);

  const cover = greedyCover(new Set(['a', 'b', 'c']), new Map([
    ['k1', new Set(['a', 'b'])],
    ['k2', new Set(['b', 'c'])],
    ['k3', new Set(['a'])],
  ]));
  assert.deepEqual(cover, ['k1', 'k2']);
});

test('verifier treats Timeout as caught and exits non-zero when a fault is lost', (t) => {
  assert.equal(isCaught('Killed'), true);
  assert.equal(isCaught('Timeout'), true);
  assert.equal(isCaught('Survived'), false);

  const dir = makeTempDir(t, 'verify-fixture-');
  const sBefore = join(dir, 's-before.json');
  const sAfter = join(dir, 's-after.json');
  const xBefore = join(dir, 'x-before.json');
  const xAfter = join(dir, 'x-after.json');

  const m = (id, line, status) => ({
    id,
    mutatorName: 'ConditionalExpression',
    replacement: 'true',
    status,
    location: { start: { line, column: 1 }, end: { line, column: 5 } },
  });

  writeFileSync(sBefore, JSON.stringify(makeStrykerReport([
    m('1', 10, 'Timeout'),
    m('2', 20, 'Killed'),
    m('3', 30, 'Survived'),
  ])));
  writeFileSync(sAfter, JSON.stringify(makeStrykerReport([
    m('1', 10, 'Survived'), // lost Timeout mutant
    m('2', 20, 'Killed'),
    m('3', 30, 'Killed'),   // gained
  ])));
  writeFileSync(xBefore, JSON.stringify({
    'baseline:g': { total: 2 },
    'own-key:src/a.ts:1:0': { failed: [['src/a.test.ts', 't', 'msg']] },
    'drop-await:src/a.ts:2:0': { error: 'Timeout' },
  }));
  writeFileSync(xAfter, JSON.stringify({
    'baseline:g': { total: 2 },
    'own-key:src/a.ts:1:0': { failed: [['src/a.test.ts', 't', 'msg']] },
    'drop-await:src/a.ts:2:0': { failed: [['src/a.test.ts', 't', 'msg']] },
  }));

  const sRes = compareFaults(loadStrykerStatuses([sBefore]), loadStrykerStatuses([sAfter]));
  assert.equal(sRes.caughtBefore, 2);
  assert.equal(sRes.caughtAfter, 2);
  assert.equal(sRes.lost, 1);
  assert.equal(sRes.gained, 1);
  assert.equal(formatVerifyLine('Stryker', sRes), 'Stryker: caught before 2, caught after 2, lost 1, gained 1');

  const xRes = compareFaults(loadXkillStatuses([xBefore]), loadXkillStatuses([xAfter]));
  assert.equal(xRes.lost, 0);
  assert.equal(xRes.caughtBefore, 2);
  assert.equal(xRes.caughtAfter, 2);

  const failedRun = spawnSync(process.execPath, [
    verifyCli,
    '--stryker-before', sBefore,
    '--stryker-after', sAfter,
    '--scripted-before', xBefore,
    '--scripted-after', xAfter,
  ], { encoding: 'utf8' });
  assert.equal(failedRun.status, 1);
  assert.match(failedRun.stdout, /^Stryker: caught before 2, caught after 2, lost 1, gained 1$/m);
  assert.match(failedRun.stdout, /^Scripted: caught before 2, caught after 2, lost 0, gained 0$/m);
  assert.match(failedRun.stdout, /LOST src\/a\.ts:10:1-10:5:ConditionalExpression:true -> Survived/);

  const okRun = spawnSync(process.execPath, [
    verifyCli,
    '--scripted-before', xBefore,
    '--scripted-after', xAfter,
  ], { encoding: 'utf8' });
  assert.equal(okRun.status, 0);
  assert.match(okRun.stdout, /^Scripted: caught before 2, caught after 2, lost 0, gained 0$/m);
});

test('replay runs faults in an isolated copy without touching the source repo', async (t) => {
  const root = makeTempDir(t, 'replay-fixture-');
  const write = (rel, text) => {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  };
  write('package.json', '{"name":"fixture","private":true}\n');
  write('src/math.ts', 'export const limit = 1;\nexport const flag = true;\n');
  write('src/math.test.ts', 'it("checks limit", () => {});\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });

  assert.equal(
    applyFaultEdits('a\nb\nc', { id: 'f', line: 2, old: 'b', new: 'B', more: [{ line: 3, old: 'c', new: 'C' }] }),
    'a\nB\nC',
  );
  assert.throws(() => applyFaultEdits('a\nb', { id: 'f', line: 2, old: 'WRONG', new: 'B' }));

  const env = buildIsolatedEnv(root, '/tmp/isolated', '/tmp/isolated', '/tmp/scratch');
  assert.equal(env.GIT_DIR, undefined);
  assert.equal(env.DATABASE_URL, undefined);

  const faults = [
    { id: 'int-plus-one:src/math.ts:1:0', group: 'g', cls: 'int-plus-one', file: 'src/math.ts', line: 1, old: 'export const limit = 1;', new: 'export const limit = 2;' },
    { id: 'hang:src/math.ts:2:0', group: 'g', cls: 'hand', file: 'src/math.ts', line: 2, old: 'export const flag = true;', new: 'export const flag = false;' },
  ];
  const observed = [];
  const { results } = await replayFaults({
    root,
    pkg: '.',
    faults,
    testsByGroup: new Map([['g', ['src/math.test.ts']]]),
    runGroup: async (_tests, cwd) => {
      assert.notEqual(cwd, root);
      const source = readFileSync(join(cwd, 'src/math.ts'), 'utf8');
      observed.push(source);
      if (source.includes('limit = 2')) return { failed: [['src/math.test.ts', 'checks limit', 'expected 2 to be 1']], suite_err: [], total: 1 };
      if (source.includes('flag = false')) return { error: 'Timeout' };
      return { failed: [], suite_err: [], total: 1 };
    },
  });

  // Original repo untouched.
  assert.equal(readFileSync(join(root, 'src/math.ts'), 'utf8'), 'export const limit = 1;\nexport const flag = true;\n');
  assert.equal(results['baseline:g'].total, 1);
  assert.equal(results['int-plus-one:src/math.ts:1:0'].failed.length, 1);
  assert.equal(results['hang:src/math.ts:2:0'].error, 'Timeout');
  assert.ok(observed.length === 3);
  assert.ok(existsSync(join(root, 'src/math.ts')));
});
