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

function commitAll(root, message) {
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', message], { cwd: root });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
}

test('budget ratchet fails when count exceeds file budget even with PR body raise line', (t) => {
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
  const prBodyFile = join(root, 'pr.md');
  writeFileSync(prBodyFile, 'Summary\nTest-Budget-Raise: packages/alpha: new retry contract\n');
  const fail = spawnSync(process.execPath, [cli, '--root', root, '--check-budget', '--pr-body', prBodyFile, '--summary', summaryFile], { encoding: 'utf8' });
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /OVER budget: packages\/alpha \(2 > 1/);
  assert.match(fail.stderr, /--write-budget/);
  assert.match(fail.stderr, /Test-Budget-Raise: packages\/alpha:/);
  assert.match(readFileSync(summaryFile, 'utf8'), /OVER/);
});

test('Gate B fails when budget file is raised without PR body line and passes with line', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'it("one", () => {});\n',
  });
  const baseWithoutBudget = commitAll(root, 'base without budget');

  // First PR introducing budget passes Gate B even with no PR body line.
  assert.equal(spawnSync(process.execPath, [cli, '--root', root, '--write-budget'], { encoding: 'utf8' }).status, 0);
  const firstPr = spawnSync(
    process.execPath,
    [cli, '--root', root, '--check-budget', '--event', 'pull_request', '--base', baseWithoutBudget],
    { encoding: 'utf8' },
  );
  assert.equal(firstPr.status, 0, firstPr.stderr);

  const baseSha = commitAll(root, 'base with budget');

  // Raise budget by adding one test and rewriting tooling/test-budget.json.
  writeFileSync(join(root, 'packages/alpha/src/a.test.ts'), 'it("one", () => {});\nit("extra", () => {});\n');
  assert.equal(spawnSync(process.execPath, [cli, '--root', root, '--write-budget'], { encoding: 'utf8' }).status, 0);

  const missingLine = spawnSync(
    process.execPath,
    [cli, '--root', root, '--check-budget', '--event', 'pull_request', '--base', baseSha],
    { encoding: 'utf8' },
  );
  assert.equal(missingLine.status, 1, 'raised budget file without PR body line must fail');
  assert.match(missingLine.stderr, /packages\/alpha/);
  assert.match(missingLine.stderr, /--write-budget/);
  assert.match(missingLine.stderr, /Test-Budget-Raise: packages\/alpha:/);

  const prBodyFile = join(root, 'pr.md');
  writeFileSync(prBodyFile, 'Summary\nTest-Budget-Raise: packages/alpha: new retry contract\n');
  const withLine = spawnSync(
    process.execPath,
    [cli, '--root', root, '--check-budget', '--event', 'pull_request', '--base', baseSha, '--pr-body', prBodyFile],
    { encoding: 'utf8' },
  );
  assert.equal(withLine.status, 0, withLine.stderr);
  assert.match(withLine.stdout, /raised \(new retry contract\)/);
});

test('Gate B fails when a new package entry is added without a PR body line and ignores lowering', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'it("one", () => {});\nit("two", () => {});\n',
  });
  assert.equal(spawnSync(process.execPath, [cli, '--root', root, '--write-budget'], { encoding: 'utf8' }).status, 0);
  const baseSha = commitAll(root, 'base');

  // Lower alpha and add beta.
  writeFileSync(join(root, 'packages/alpha/src/a.test.ts'), 'it("one", () => {});\n');
  mkdirSync(join(root, 'packages/beta/src'), { recursive: true });
  writeFileSync(join(root, 'packages/beta/package.json'), '{"name":"@ap/beta"}\n');
  writeFileSync(join(root, 'packages/beta/src/b.test.ts'), 'it("beta", () => {});\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  assert.equal(spawnSync(process.execPath, [cli, '--root', root, '--write-budget'], { encoding: 'utf8' }).status, 0);

  const noLine = spawnSync(
    process.execPath,
    [cli, '--root', root, '--check-budget', '--event', 'pull_request', '--base', baseSha],
    { encoding: 'utf8' },
  );
  assert.equal(noLine.status, 1);
  assert.match(noLine.stderr, /packages\/beta/);
  assert.doesNotMatch(noLine.stderr, /packages\/alpha/);

  const prBodyFile = join(root, 'pr.md');
  writeFileSync(prBodyFile, 'Test-Budget-Raise: packages/beta : new package\n');
  const withLine = spawnSync(
    process.execPath,
    [cli, '--root', root, '--check-budget', '--event', 'pull_request', '--base', baseSha, '--pr-body', prBodyFile],
    { encoding: 'utf8' },
  );
  assert.equal(withLine.status, 0, withLine.stderr);
});

test('non-PR event over budget reports table and exits 0', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'it("one", () => {});\n',
  });
  assert.equal(spawnSync(process.execPath, [cli, '--root', root, '--write-budget'], { encoding: 'utf8' }).status, 0);
  writeFileSync(join(root, 'packages/alpha/src/a.test.ts'), 'it("one", () => {});\nit("extra", () => {});\n');

  const pushRun = spawnSync(
    process.execPath,
    [cli, '--root', root, '--check-budget', '--event', 'push'],
    { encoding: 'utf8' },
  );
  assert.equal(pushRun.status, 0, pushRun.stderr);
  assert.match(pushRun.stdout, /### Test count summary/);
  assert.match(pushRun.stdout, /OVER/);
});

test('unreadable or missing base commit fails closed on pull_request', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'it("one", () => {});\n',
  });
  assert.equal(spawnSync(process.execPath, [cli, '--root', root, '--write-budget'], { encoding: 'utf8' }).status, 0);
  commitAll(root, 'base');

  const badBase = spawnSync(
    process.execPath,
    [cli, '--root', root, '--check-budget', '--event', 'pull_request', '--base', 'deadbeef'],
    { encoding: 'utf8' },
  );
  assert.equal(badBase.status, 1);
  assert.match(badBase.stderr, /base/i);

  const missingBase = spawnSync(
    process.execPath,
    [cli, '--root', root, '--check-budget', '--event', 'pull_request'],
    { encoding: 'utf8' },
  );
  assert.equal(missingBase.status, 1);
  assert.match(missingBase.stderr, /base/i);
});

test('Test-Budget-Raise inside an HTML comment is ignored', (t) => {
  const commented = [
    '<!-- Test-Budget-Raise: packages/alpha : 템플릿 예시 -->',
    '<!--',
    'Test-Budget-Raise: packages/beta: multiline comment',
    '-->',
  ].join('\n');
  assert.equal(parseBudgetRaises(commented).size, 0);

  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'it("one", () => {});\n',
  });
  assert.equal(spawnSync(process.execPath, [cli, '--root', root, '--write-budget'], { encoding: 'utf8' }).status, 0);
  const baseSha = commitAll(root, 'base');

  writeFileSync(join(root, 'packages/alpha/src/a.test.ts'), 'it("one", () => {});\nit("extra", () => {});\n');
  assert.equal(spawnSync(process.execPath, [cli, '--root', root, '--write-budget'], { encoding: 'utf8' }).status, 0);

  const prBodyFile = join(root, 'pr.md');
  writeFileSync(prBodyFile, '<!-- Test-Budget-Raise: packages/alpha : ignored -->\n');
  const run = spawnSync(
    process.execPath,
    [cli, '--root', root, '--check-budget', '--event', 'pull_request', '--base', baseSha, '--pr-body', prBodyFile],
    { encoding: 'utf8' },
  );
  assert.equal(run.status, 1);
  assert.match(run.stderr, /packages\/alpha/);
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
  const baseBudget = {
    schemaVersion: 1,
    packages: { 'packages/alpha': { declarations: 1, cases: 3 } },
    total: { declarations: 1, cases: 3 },
  };
  const raisedBudget = {
    schemaVersion: 1,
    packages: { 'packages/alpha': { declarations: 1, cases: 4 } },
    total: { declarations: 1, cases: 4 },
  };
  assert.equal(checkBudget(counts, baseBudget).ok, false);
  assert.equal(checkBudget(counts, baseBudget, { prBody: 'Test-Budget-Raise: packages/alpha: matrix row\n' }).ok, false);
  assert.equal(checkBudget(counts, raisedBudget, { baseBudget }).ok, false);
  assert.equal(checkBudget(counts, raisedBudget, { baseBudget, prBody: 'Test-Budget-Raise: packages/alpha: matrix row\n' }).ok, true);
});
