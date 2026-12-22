import { strict as assert } from 'node:assert';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FullResult, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import ContractReporter from './contract-reporter.ts';

test('report area retains outer contract and nested describe titles (#2010)', () => {
  const outputDir = mkdtempSync(join(tmpdir(), 'contract-reporter-'));
  try {
    const reporter = new ContractReporter({ outputDir });
    reporter.onBegin();
    const example = {
      id: 'nested', title: 'check', parent: { title: 'consumer' },
      location: { file: '/repo/apps/platform-e2e/tests/contract.spec.ts', line: 1, column: 1 },
      titlePath: () => ['', 'chromium', 'contract.spec.ts', '06 §19', 'consumer', 'check'],
      outcome: () => 'expected',
    } as unknown as TestCase;
    reporter.onTestEnd(example, { attachments: [], retry: 0, status: 'passed' } as unknown as TestResult);
    reporter.onEnd({ status: 'passed' } as FullResult);
    const report = JSON.parse(readFileSync(join(outputDir, 'results.json'), 'utf8'));
    assert.equal(report.rows[0].file, 'contract.spec.ts');
    assert.equal(report.rows[0].area, '06 §19 › consumer');
    assert.match(readFileSync(join(outputDir, 'README.md'), 'utf8'), /06 §19 › consumer/);
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
});

type StepLike = { title: string; category: string; error?: { message: string }; steps: StepLike[] };
const step = (title: string, message?: string, steps: StepLike[] = [], category = 'test.step'): StepLike =>
  ({ title, category, ...(message && { error: { message } }), steps });
const assertion = (message?: string) => step('expect', message, [], 'expect');

for (const { name, steps, error, want } of [
  { name: 'a failed step', error: 'width', want: 'T3 flex', steps: [step('T1 plain', undefined, [assertion()]), step('T3 flex', 'width', [assertion('width')])] },
  { name: 'a nested step', error: 'width', want: 'menu › depth 1', steps: [step('menu', 'width', [step('depth 0'), step('depth 1', 'width', [assertion('width')])])] },
  { name: 'a soft assertion in a step that went on', error: 'names', want: 'T2 dates', steps: [step('T1 plain'), step('T2 dates', undefined, [assertion('names')])] },
  { name: 'an earlier step whose error the test caught', error: 'width', want: 'T3 flex', steps: [step('T1 plain', 'caught'), step('T3 flex', 'width', [assertion('width')])] },
  { name: 'an assertion outside any step', error: 'width', want: null, steps: [step('T1 plain'), assertion('width')] },
]) {
  test(`a merged test's report names ${name} (#4451)`, () => {
    const outputDir = mkdtempSync(join(tmpdir(), 'contract-reporter-'));
    try {
      const reporter = new ContractReporter({ outputDir });
      reporter.onBegin();
      const example = {
        id: 'merged', title: 'T1–T8 merged', location: { file: '/repo/tests/fields.spec.ts', line: 1, column: 1 },
        titlePath: () => ['', 'chromium', 'fields.spec.ts', 'T1–T8 merged'], outcome: () => 'unexpected',
      } as unknown as TestCase;
      reporter.onTestEnd(example, { attachments: [], retry: 0, status: 'failed', error: { message: error }, steps } as unknown as TestResult);
      reporter.onEnd({ status: 'failed' } as FullResult);
      const report = JSON.parse(readFileSync(join(outputDir, 'results.json'), 'utf8'));
      assert.equal(report.rows[0].attempts[0].step, want);
      assert.match(readFileSync(join(outputDir, 'README.md'), 'utf8'), new RegExp(`<sub>${want ? `${want} — ` : ''}${error}</sub>`));
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
    }
  });
}

const check = (project: string, file: string, line: number, title: string) => ({
  id: `${project}-${file}-${title}`, title, location: { file: `/repo/tests/${file}`, line, column: 1 },
  titlePath: () => ['', project, file, title], outcome: () => 'expected',
}) as unknown as TestCase;
const [first, loopB, loopA, granted, last] = [
  check('v1', 'a.spec.ts', 9, 'first'), check('v1', 'a.spec.ts', 12, 'loop b'), check('v1', 'a.spec.ts', 12, 'loop a'),
  check('grants', 'b.spec.ts', 3, 'granted'), check('v1', 'd.spec.ts', 1, 'last'),
] as const;
const stated = check('state', 'c.spec.ts', 2, 'stated');
const inBothV1 = check('v1', 'e.spec.ts', 1, 'both, v1');
const inBothState = check('state', 'e.spec.ts', 1, 'both, state');
const suiteOf = (projects: (readonly [string, ...TestCase[]])[]) => {
  const suites = projects.map(([title, ...tests]) => ({ title, allTests: () => tests }));
  return { suites, allTests: () => suites.flatMap(suite => suite.allTests()) } as unknown as Suite;
};
const passed = { attachments: [], retry: 0, status: 'passed' } as unknown as TestResult;

for (const { name, projects } of [
  { name: 'one run', projects: [['v1', first, loopB, loopA, last, inBothV1], ['grants', granted], ['state', stated, inBothState]] },
  // The first shard has no `grants`, so the merge lists the projects as v1, state, grants.
  { name: 'merged shards', projects: [['v1', last, inBothV1], ['state', stated, inBothState], ['v1', first, loopB, loopA], ['grants', granted]] },
] satisfies { name: string; projects: (readonly [string, ...TestCase[]])[] }[]) {
  test(`rows keep file, line and declaration order whatever order tests finish in: ${name} (#4451)`, () => {
    const outputDir = mkdtempSync(join(tmpdir(), 'contract-reporter-'));
    try {
      const reporter = new ContractReporter({ outputDir });
      reporter.onBegin(undefined, suiteOf(projects));
      for (const finished of [inBothV1, last, granted, loopA, inBothState, stated, loopB, first]) reporter.onTestEnd(finished, passed);
      reporter.onEnd({ status: 'passed' } as FullResult);
      const report = JSON.parse(readFileSync(join(outputDir, 'results.json'), 'utf8')) as { rows: { check: string }[] };
      assert.deepEqual(report.rows.map(row => row.check), ['first', 'loop b', 'loop a', 'granted', 'stated', 'last', 'both, state', 'both, v1']);
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
    }
  });
}

for (const { name, tests } of [
  { name: 'a run whose server did not start', tests: [] },
  { name: '`--list`', tests: [first] },
]) {
  test(`${name} keeps the earlier report (#4451)`, () => {
    const outputDir = mkdtempSync(join(tmpdir(), 'contract-reporter-'));
    try {
      writeFileSync(join(outputDir, 'README.md'), 'earlier');
      const reporter = new ContractReporter({ outputDir });
      reporter.onBegin(undefined, suiteOf([['v1', ...tests]]));
      reporter.onEnd({ status: 'failed' } as FullResult);
      assert.equal(readFileSync(join(outputDir, 'README.md'), 'utf8'), 'earlier');
      reporter.onTestEnd(first, passed);
      reporter.onEnd({ status: 'passed' } as FullResult);
      assert.ok(existsSync(join(outputDir, 'evidence')));
      assert.notEqual(readFileSync(join(outputDir, 'README.md'), 'utf8'), 'earlier');
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
    }
  });
}
