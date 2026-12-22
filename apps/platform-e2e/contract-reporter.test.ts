import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FullResult, TestCase, TestResult } from '@playwright/test/reporter';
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
