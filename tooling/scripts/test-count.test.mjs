import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildBudget,
  checkBudget,
  countRepo,
  findDeclarationSites,
  formatSummaryMarkdown,
  parseBudgetRaises,
} from './test-count.mjs';

const cli = fileURLToPath(new URL('./test-count.mjs', import.meta.url));

function makeRepoFixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'test-count-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  return root;
}

test('AST counter counts real declarations and ignores describe/hooks/comments/strings', () => {
  const source = [
    '// it("commented out", () => {});',
    'const sample = "test(\\"string\\", () => {})";',
    'test.use({ locale: "ko" });',
    'test.beforeEach(() => {});',
    'test.describe("group", () => {',
    '  it("single", () => {',
    '    it("nested call ignored", () => {});',
    '  });',
    '  it.skip("skipped still declared", () => {});',
    '  it.each([1, 2, 3])("row %i", (n) => { expect(n).toBeGreaterThan(0); });',
    '  test.for(["a", "b"])("for %s", () => {});',
    '  it.each`a | b\n  ${1} | ${2}`("tagged", () => {});',
    '  test("plain", () => {});',
    '});',
  ].join('\n');

  const result = findDeclarationSites('sample.spec.ts', source);
  assert.equal(result.sites.length, 6);
  assert.equal(result.tableSites, 3);
  assert.equal(result.literalRows, 5);
});

test('countRepo attaches collected cases from JSON reports and wall seconds', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'it("one", () => {});\nit.each([1, 2])("two %i", () => {});\n',
    'packages/beta/package.json': '{"name":"@ap/beta"}\n',
    'packages/beta/src/b.test.ts': 'test("only", () => {});\n',
  });
  const reportPath = join(root, 'alpha-report.json');
  writeFileSync(reportPath, JSON.stringify({
    testResults: [
      {
        name: join(root, 'packages/alpha/src/a.test.ts'),
        assertionResults: [{ title: 'one' }, { title: 'two 1' }, { title: 'two 2' }],
      },
    ],
  }));
  const timingsPath = join(root, 'timings.json');
  writeFileSync(timingsPath, JSON.stringify({ 'packages/alpha': 1.25 }));

  const counts = countRepo(root, {
    reports: [reportPath],
    timingsPath,
    timingEntries: ['packages/beta=0.5'],
  });

  assert.equal(counts.packages['packages/alpha'].declarations, 2);
  assert.equal(counts.packages['packages/alpha'].cases, 3);
  assert.equal(counts.packages['packages/alpha'].wallSeconds, 1.25);
  assert.equal(counts.packages['packages/beta'].declarations, 1);
  assert.equal(counts.packages['packages/beta'].cases, null);
  assert.equal(counts.packages['packages/beta'].wallSeconds, 0.5);
  assert.equal(counts.total.declarations, 3);
  assert.equal(counts.total.cases, 3);
  assert.equal(counts.total.wallSeconds, 1.75);

  const md = formatSummaryMarkdown(counts, buildBudget(counts));
  assert.match(md, /\| Package \| Files \| Declarations \| Budget \| Cases \| Wall \(s\) \| Status \|/);
  assert.match(md, /`packages\/alpha` \| 1 \| 2 \| 2 \| 3 \| 1\.25 \| ok \|/);
});

test('budget ratchet fails when a fixture adds one test over budget unless PR body raises it', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'it("one", () => {});\n',
  });

  const write = spawnSync(process.execPath, [cli, '--root', root, '--write-budget'], { encoding: 'utf8' });
  assert.equal(write.status, 0, write.stderr);

  const pass = spawnSync(process.execPath, [cli, '--root', root, '--check-budget'], { encoding: 'utf8' });
  assert.equal(pass.status, 0, pass.stderr);

  writeFileSync(join(root, 'packages/alpha/src/a.test.ts'), 'it("one", () => {});\nit("extra", () => {});\n');
  const summaryFile = join(root, 'summary.md');
  const fail = spawnSync(process.execPath, [cli, '--root', root, '--check-budget', '--summary', summaryFile], { encoding: 'utf8' });
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /OVER budget: packages\/alpha \(2 > 1/);
  assert.match(readFileSync(summaryFile, 'utf8'), /OVER/);

  const prBodyFile = join(root, 'pr.md');
  writeFileSync(prBodyFile, 'Summary\nTest-Budget-Raise: packages/alpha: new retry contract\n');
  const raised = spawnSync(process.execPath, [cli, '--root', root, '--check-budget', '--pr-body', prBodyFile], { encoding: 'utf8' });
  assert.equal(raised.status, 0, raised.stderr);
  assert.match(raised.stdout, /raised \(new retry contract\)/);
});

test('budget check always fails for a missing package and detects lowered packages', () => {
  const counts = {
    packages: {
      'packages/alpha': { files: 1, declarations: 2, cases: null, wallSeconds: null },
      'packages/new': { files: 1, declarations: 1, cases: null, wallSeconds: null },
    },
    total: { files: 2, declarations: 3, cases: null, wallSeconds: null },
  };
  const budget = {
    schemaVersion: 1,
    packages: {
      'packages/alpha': { declarations: 5, cases: null },
    },
    total: { declarations: 5, cases: null },
  };

  const result = checkBudget(counts, budget, { prBody: 'Test-Budget-Raise: packages/new: allowed?\n' });
  assert.equal(result.ok, false);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0].pkg, 'packages/new');
  assert.equal(result.lowered.length, 1);
  assert.equal(result.lowered[0].pkg, 'packages/alpha');

  const raises = parseBudgetRaises('- Test-Budget-Raise: `packages/alpha`: added case\n');
  assert.equal(raises.get('packages/alpha'), 'added case');
});

test('budget check fails when collected cases exceed a numeric case budget', () => {
  const counts = {
    packages: { 'packages/alpha': { files: 1, declarations: 1, cases: 4, wallSeconds: null } },
    total: { files: 1, declarations: 1, cases: 4, wallSeconds: null },
  };
  const budget = {
    schemaVersion: 1,
    packages: { 'packages/alpha': { declarations: 1, cases: 3 } },
    total: { declarations: 1, cases: 3 },
  };
  assert.equal(checkBudget(counts, budget).ok, false);
  assert.equal(checkBudget(counts, budget, { prBody: 'Test-Budget-Raise: packages/alpha: matrix row\n' }).ok, true);
});
