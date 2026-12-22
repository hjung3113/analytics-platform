import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { FullConfig, FullResult, Reporter, TestCase, TestResult, TestStep, Suite } from '@playwright/test/reporter';

/**
 * Per-contract pass/fail report with evidence screenshots (#44). Each test is one contract check;
 * its `describe` title is the contract area. Screenshots attached as `evidence:*` — and Playwright's automatic
 * failure screenshot — are copied next to the report so the folder can be read without Playwright.
 * Every attempt is kept: a failure followed by a passing retry is reported as flaky, never as a clean pass.
 */
type Attempt = { retry: number; status: TestResult['status']; step: string | null; error: string | null; evidence: string[] };
type Row = { file: string; area: string; check: string; outcome: ReturnType<TestCase['outcome']>; attempts: Attempt[] };

const MARK: Record<Row['outcome'], string> = {
  expected: '✅ 통과',
  flaky: '⚠️ 불안정(재시도 후 통과)',
  unexpected: '❌ 실패',
  skipped: '⏭ 건너뜀',
};

export default class ContractReporter implements Reporter {
  private readonly outputDir: string;
  private readonly afterReport?: () => void;
  private order: TestCase[] = [];
  private readonly tests = new Map<string, { test: TestCase; attempts: Attempt[] }>();

  /** `afterReport` runs once this run's report is written; a run without results writes none and does not call it. */
  constructor(options: { outputDir?: string; afterReport?: () => void } = {}) {
    this.outputDir = resolve(options.outputDir ?? './contract-report');
    this.afterReport = options.afterReport;
  }

  onBegin(_config?: FullConfig, suite?: Suite) {
    this.order = contractOrder(suite);
  }

  /** Waits for the first result: `--list` and a run whose server did not start must leave the earlier report alone. */
  private clearOutput() {
    rmSync(this.outputDir, { recursive: true, force: true });
    mkdirSync(join(this.outputDir, 'evidence'), { recursive: true });
  }

  onTestEnd(test: TestCase, result: TestResult) {
    if (this.tests.size === 0) this.clearOutput();
    const evidence: string[] = [];
    result.attachments
      .filter(a => (a.name.startsWith('evidence:') || a.name === 'screenshot') && (a.path || a.body))
      .forEach((a, i) => {
        const label = a.name === 'screenshot' ? 'failure' : a.name.slice('evidence:'.length);
        const file = `${test.id}-r${result.retry}-${i}-${slug(label)}.png`;
        const target = join(this.outputDir, 'evidence', file);
        if (a.path) copyFileSync(a.path, target); else writeFileSync(target, a.body!);
        evidence.push(`evidence/${file}`);
      });
    const entry = this.tests.get(test.id) ?? { test, attempts: [] };
    entry.attempts.push({ retry: result.retry, status: result.status, step: failedStep(result), error: result.error?.message?.replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0] ?? null, evidence });
    this.tests.set(test.id, entry);
  }

  onEnd(result: FullResult) {
    if (this.tests.size === 0) return;
    const finished = [...this.tests.values()].sort((a, b) => this.order.indexOf(a.test) - this.order.indexOf(b.test));
    const rows: Row[] = finished.map(({ test, attempts }) => ({
      file: basename(test.location.file),
      area: test.titlePath().slice(3, -1).join(' › '), check: test.title, outcome: test.outcome(), attempts,
    }));
    const count = (o: Row['outcome']) => rows.filter(r => r.outcome === o).length;
    const lines = [
      '# 플랫폼 계약 검사 결과',
      '',
      `전체 ${rows.length}건 — 통과 ${count('expected')} · 불안정 ${count('flaky')} · 실패 ${count('unexpected')} · 건너뜀 ${count('skipped')}. 실행 결과 \`${result.status}\`, ${new Date().toISOString()}`,
      '',
      '| 영역 | 검사 | 결과 | 증거 |',
      '| --- | --- | --- | --- |',
      ...rows.map(r => {
        const multi = r.attempts.length > 1;
        const errors = r.attempts.filter(a => a.error).map(a => `<br><sub>${multi ? `시도 ${a.retry + 1}: ` : ''}${a.step ? `${escape(a.step)} — ` : ''}${escape(a.error!)}</sub>`).join('');
        const shots = r.attempts.flatMap(a => a.evidence.map(e => ({ e, retry: a.retry })))
          .map(({ e, retry }, i) => `[${multi ? `시도${retry + 1}-` : ''}${i + 1}](${e})`).join(' ');
        return `| ${r.area} | ${r.check}${errors} | ${MARK[r.outcome]} | ${shots} |`;
      }),
      '',
    ];
    writeFileSync(join(this.outputDir, 'README.md'), lines.join('\n'));
    writeFileSync(join(this.outputDir, 'results.json'), JSON.stringify({ status: result.status, rows }, null, 2));
    this.afterReport?.();
  }

  printsToStdio() { return false; }
}

/** Project, file, then place in the file: the order one serial run gives, whatever order tests finish in and however CI split them. */
function contractOrder(suite?: Suite): TestCase[] {
  // A merge holds one suite per project and shard, so projects are matched by name.
  const projects = [...new Set((suite?.suites ?? []).map(project => project.title))];
  const rank = (test: TestCase) => projects.indexOf(test.titlePath()[1]!);
  return (suite?.allTests() ?? []).sort((a, b) => rank(a) - rank(b)
    || a.location.file.localeCompare(b.location.file) || a.location.line - b.location.line);
}

/**
 * The named `test.step` path that holds the test's first error, so a test merged from several checks still says which one failed. The
 * error is matched by message: a step may have failed and been caught, and a soft assertion does not fail the step it is in.
 */
function failedStep(result: TestResult): string | null {
  const message = result.error?.message;
  if (message === undefined) return null;
  const find = (steps: readonly TestStep[]): string[] | null => {
    for (const step of steps) {
      const inner = find(step.steps);
      if (inner || step.error?.message === message) return [...(step.category === 'test.step' ? [step.title] : []), ...(inner ?? [])];
    }
    return null;
  };
  return find(result.steps)?.join(' › ') || null;
}

function slug(text: string) {
  return text.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'shot';
}

function escape(text: string) {
  return text.replace(/\|/g, '\\|').replace(/</g, '&lt;');
}
