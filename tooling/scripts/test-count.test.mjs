import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  compareCounts,
  countRepo,
  findDeclarationSites,
  formatSummaryMarkdown,
  parseBudgetRaises,
} from './test-count.mjs';

const cli = fileURLToPath(new URL('./test-count.mjs', import.meta.url));

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function makeRepoFixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'test-count-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFiles(root, files);
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  return root;
}

function commitAll(root, message) {
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', message], { cwd: root });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
}

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_STEP_SUMMARY: '', GITHUB_TOKEN: '', REPO: '', PR_NUMBER: '', ...env },
  });
}

function runCliAsync(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      env: { ...process.env, GITHUB_STEP_SUMMARY: '', GITHUB_TOKEN: '', REPO: '', PR_NUMBER: '', ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('findDeclarationSites resolves aliases, default node:test, extend, saved tables, const tables, and t.test subtests', () => {
  const vitestSource = [
    'import { describe, it as check, test as spec, beforeEach } from "vitest";',
    'const CASES = [1, 2, 3] as const;',
    'const EXTRA = Object.freeze(["a", "b"]);',
    'const COMBINED = [...CASES, ...EXTRA];',
    'const runSaved = check.each(CASES);',
    'const runDynamic = spec.for(loadRows());',
    'describe("group", () => {',
    '  beforeEach(() => {});',
    '  check("aliased it", () => {});',
    '  spec.skip("aliased test skipped", () => {});',
    '  runSaved("saved %i", () => {});',
    '  runDynamic("dynamic %s", () => {});',
    '  check.each(COMBINED)("combined %s", () => {});',
    '  check.each`a | b\n  ${1} | ${2}\n  ${3} | ${4}`("tagged", () => {});',
    '  check.each([10, 20])("inline %i", () => {});',
    '});',
  ].join('\n');

  const vitest = findDeclarationSites('sample.test.ts', vitestSource);
  assert.equal(vitest.sites.length, 7);
  assert.equal(vitest.tableSites, 5);
  // CASES(3) + dynamic(1 unresolved) + COMBINED(5) + tagged(2) + inline(2) = 13
  assert.equal(vitest.tableRows, 13);
  assert.equal(vitest.unresolvedTables.length, 1);
  assert.match(vitest.unresolvedTables[0].title, /dynamic/);

  const nodeSource = [
    'import nodeTest from "node:test";',
    'nodeTest("parent", async (t) => {',
    '  await t.test("child one", () => {});',
    '  await t.test("child two", async (sub) => {',
    '    await sub.test("grandchild", () => {});',
    '  });',
    '});',
    'nodeTest.skip("skipped", () => {});',
  ].join('\n');

  const nodeResult = findDeclarationSites('sample.test.mjs', nodeSource);
  assert.equal(nodeResult.sites.length, 5);
  assert.equal(nodeResult.tableSites, 0);
  assert.equal(nodeResult.tableRows, 0);

  const playwrightSource = [
    'import { test as base } from "@playwright/test";',
    'const extended = base.extend({ flag: async ({}, use) => use(true) });',
    'const chained = extended.extend({ other: async ({}, use) => use(false) });',
    'base.use({ locale: "ko" });',
    'base.describe("pw group", () => {',
    '  extended("from extended", async () => {',
    '    await base.step("step ignored", async () => {});',
    '  });',
    '  chained("from chained", async () => {});',
    '});',
  ].join('\n');

  const pw = findDeclarationSites('sample.spec.ts', playwrightSource);
  assert.equal(pw.sites.length, 2);
});

test('findDeclarationSites ignores describe, hooks, comments, strings, shadowed names, and unrelated imports', () => {
  const source = [
    'import { it, test } from "./not-a-runner";',
    'import { it as check } from "vitest";',
    '// check("commented out", () => {});',
    'const str = "check(\\"in string\\", () => {})";',
    'it("unrelated imported it", () => {});',
    'test("unrelated imported test", () => {});',
    'const re = /abc/;',
    're.test("abc");',
    'describe("group", () => {});',
    'test.describe("ignored", () => {});',
    'test.use({});',
    'test.step("ignored", () => {});',
    'check.beforeEach(() => {});',
    'check.afterEach(() => {});',
    'check.beforeAll(() => {});',
    'check.afterAll(() => {});',
    'check.setTimeout(1000);',
    'check("real test", () => {});',
    'check("outer", () => { const fn = (x) => x; fn(1); });',
  ].join('\n');

  const result = findDeclarationSites('ignore.test.ts', source);
  assert.equal(result.sites.length, 2);
  assert.equal(result.sites[0].title, 'real test');
  assert.equal(result.sites[1].title, 'outer');
});

test('discovery matches .(test|spec).[cm]?[jt]sx? and files CI names in node --test lines', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/a.test.js': 'import { test } from "node:test"; test("js", () => {});\n',
    'packages/alpha/b.test.cjs': 'const { test } = require("node:test"); test("cjs", () => {});\n',
    'packages/alpha/c.test.mts': 'import { it } from "vitest"; it("mts", () => {});\n',
    'packages/alpha/d.spec.tsx': 'import { it } from "vitest"; it("tsx", () => {});\n',
    'packages/alpha/e.spec.jsx': 'import { it } from "vitest"; it("jsx", () => {});\n',
    'packages/alpha/tests/origin-guard.ts': 'import { test as base } from "@playwright/test"; export const test = base.extend({});\n',
    'packages/alpha/tests/pw.spec.ts': 'import { test } from "./origin-guard"; test("guarded", () => {});\n',
    'packages/alpha/custom-check.mjs': 'import test from "node:test"; test("ci named", () => {});\n',
    '.github/workflows/ci.yml': 'jobs:\n  t:\n    steps:\n      - run: node --test packages/alpha/custom-check.mjs\n',
  });
  const baseSha = commitAll(root, 'base');

  const working = countRepo(root);
  assert.equal(working.packages['packages/alpha'].files, 7);
  assert.equal(working.packages['packages/alpha'].declarations, 7);

  const fromRef = runCli(['--root', root, '--ref', baseSha, '--json']);
  assert.equal(fromRef.status, 0, fromRef.stderr);
  const parsed = JSON.parse(fromRef.stdout);
  assert.equal(parsed.packages['packages/alpha'].files, 7);
  assert.equal(parsed.packages['packages/alpha'].declarations, 7);
});

test('growth fails without raise line and passes with same-line reason', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'import { it } from "vitest";\nit("one", () => {});\n',
  });
  const baseSha = commitAll(root, 'base');

  writeFileSync(
    join(root, 'packages/alpha/src/a.test.ts'),
    'import { it } from "vitest";\nit("one", () => {});\nit("two", () => {});\n',
  );
  const summaryFile = join(root, 'summary.md');

  const fail = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha, '--summary', summaryFile]);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /packages\/alpha/);
  assert.match(fail.stderr, /Test-Budget-Raise: packages\/alpha:/);
  assert.match(readFileSync(summaryFile, 'utf8'), /OVER/);

  const prBodyFile = join(root, 'pr.md');
  writeFileSync(prBodyFile, 'Summary\nTest-Budget-Raise: packages/alpha: new retry contract\n');
  const pass = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha, '--pr-body', prBodyFile]);
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /raised \(new retry contract\)/);
});

test('blank or HTML-commented reasons (including unclosed comments) fail', (t) => {
  const cases = [
    ['blank then heading', 'Test-Budget-Raise: packages/alpha:\n## Next heading\n'],
    ['whitespace only', 'Test-Budget-Raise: packages/alpha:   \nnext line\n'],
    ['commented out', '<!-- Test-Budget-Raise: packages/alpha: 템플릿 예시 -->\n'],
    ['multiline comment', '<!--\nTest-Budget-Raise: packages/alpha: hidden\n-->\n'],
    ['reason is only a comment', 'Test-Budget-Raise: packages/alpha: <!-- placeholder -->\n'],
    ['unclosed comment', '<!--\nTest-Budget-Raise: packages/alpha: unclosed\n'],
    ['unclosed comment hides later line', 'note <!-- oops\nTest-Budget-Raise: packages/alpha: real reason\n'],
  ];

  for (const [label, body] of cases) {
    assert.equal(parseBudgetRaises(body).size, 0, label);
  }

  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'import { it } from "vitest";\nit("one", () => {});\n',
  });
  const baseSha = commitAll(root, 'base');
  writeFileSync(
    join(root, 'packages/alpha/src/a.test.ts'),
    'import { it } from "vitest";\nit("one", () => {});\nit("two", () => {});\n',
  );

  for (const [label, body] of cases) {
    const prBodyFile = join(root, 'pr.md');
    writeFileSync(prBodyFile, body);
    const run = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha, '--pr-body', prBodyFile]);
    assert.equal(run.status, 1, `expected failure for ${label}`);
    assert.match(run.stderr, /packages\/alpha/, label);
  }
});

test('row growth fails even when declarations stay constant, and unresolved tables count 1 and appear in summary', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'import { it } from "vitest";\nconst ROWS = [1, 2];\nit.each(ROWS)("case %i", () => {});\n',
  });
  const baseSha = commitAll(root, 'base');

  writeFileSync(
    join(root, 'packages/alpha/src/a.test.ts'),
    'import { it } from "vitest";\nconst ROWS = [1, 2, 3];\nit.each(ROWS)("case %i", () => {});\n',
  );
  const fail = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha]);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /rows 2 -> 3/i);

  const prBodyFile = join(root, 'pr.md');
  writeFileSync(prBodyFile, 'Test-Budget-Raise: packages/alpha: added boundary row\n');
  const pass = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha, '--pr-body', prBodyFile]);
  assert.equal(pass.status, 0, pass.stderr);

  // Unresolved table counts as 1 row and is listed in the summary.
  writeFileSync(
    join(root, 'packages/alpha/src/a.test.ts'),
    'import { it } from "vitest";\nit.each(dynamicRows())("dyn %s", () => {});\n',
  );
  const dyn = runCli(['--root', root, '--json']);
  assert.equal(dyn.status, 0, dyn.stderr);
  const data = JSON.parse(dyn.stdout);
  assert.equal(data.packages['packages/alpha'].tableRows, 1);
  assert.equal(data.packages['packages/alpha'].unresolvedTables.length, 1);
  const md = formatSummaryMarkdown(data);
  assert.match(md, /Unresolved tables/);
  assert.match(md, /packages\/alpha\/src\/a\.test\.ts:2/);
});

test('reduction passes and becomes the new lower base automatically', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'import { it } from "vitest";\nit("one", () => {});\nit("two", () => {});\n',
  });
  const base1 = commitAll(root, 'base with 2');

  writeFileSync(
    join(root, 'packages/alpha/src/a.test.ts'),
    'import { it } from "vitest";\nit("one", () => {});\n',
  );
  const reduced = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', base1]);
  assert.equal(reduced.status, 0, reduced.stderr);
  assert.match(reduced.stdout, /lowered/);
  const base2 = commitAll(root, 'base with 1');

  // Re-adding the removed test fails against base2 with no stored budget file needed.
  writeFileSync(
    join(root, 'packages/alpha/src/a.test.ts'),
    'import { it } from "vitest";\nit("one", () => {});\nit("two", () => {});\n',
  );
  const regrown = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', base2]);
  assert.equal(regrown.status, 1);
  assert.match(regrown.stderr, /packages\/alpha/);
});

test('rename of a test file inside a package passes', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/old.test.ts': 'import { it } from "vitest";\nit("one", () => {});\nit.each([1, 2])("r %i", () => {});\n',
  });
  const baseSha = commitAll(root, 'base');

  execFileSync('git', ['mv', 'packages/alpha/src/old.test.ts', 'packages/alpha/src/renamed.test.ts'], { cwd: root });
  const run = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha]);
  assert.equal(run.status, 0, run.stderr);
});

test('new package compares against zero', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'import { it } from "vitest";\nit("one", () => {});\n',
  });
  const baseSha = commitAll(root, 'base');

  writeFiles(root, {
    'packages/beta/package.json': '{"name":"@ap/beta"}\n',
    'packages/beta/src/b.test.ts': 'import { it } from "vitest";\nit("beta", () => {});\n',
  });
  execFileSync('git', ['add', '.'], { cwd: root });

  const fail = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha]);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /packages\/beta/);
  assert.doesNotMatch(fail.stderr, /packages\/alpha/);

  const prBodyFile = join(root, 'pr.md');
  writeFileSync(prBodyFile, 'Test-Budget-Raise: packages/beta: new package\n');
  const pass = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha, '--pr-body', prBodyFile]);
  assert.equal(pass.status, 0, pass.stderr);
});

test('unreadable or missing base commit fails closed on pull_request', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'import { it } from "vitest";\nit("one", () => {});\n',
  });
  commitAll(root, 'base');

  for (const args of [
    ['--root', root, '--check', '--event', 'pull_request', '--base', 'deadbeef'],
    ['--root', root, '--check', '--event', 'pull_request', '--base', '--all'],
    ['--root', root, '--check', '--event', 'pull_request'],
  ]) {
    const run = runCli(args);
    assert.equal(run.status, 1, args.join(' '));
    assert.match(run.stderr, /base/i, args.join(' '));
  }
});

test('live PR body is fetched from GitHub API only when a raise is needed; API failure fails only on growth', async (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'import { it } from "vitest";\nit("one", () => {});\n',
  });
  const baseSha = commitAll(root, 'base');

  let requests = 0;
  let lastRequest = null;
  let nextStatus = 500;
  let nextBody = '';
  const server = createServer((req, res) => {
    requests += 1;
    lastRequest = { url: req.url, auth: req.headers.authorization };
    res.writeHead(nextStatus, { 'content-type': 'application/json' });
    res.end(JSON.stringify(nextStatus === 200 ? { body: nextBody } : { message: 'forbidden' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const apiEnv = {
    GITHUB_API_URL: `http://127.0.0.1:${port}`,
    GITHUB_TOKEN: 'readonly-test-token',
    REPO: 'owner/repo',
    PR_NUMBER: '42',
  };

  // No growth: API failure does not fail the step (and API is not needed).
  const noGrowth = await runCliAsync(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha], apiEnv);
  assert.equal(noGrowth.status, 0, noGrowth.stderr);
  assert.equal(requests, 0);

  // Growth with API failure: fails with a clear message.
  writeFileSync(
    join(root, 'packages/alpha/src/a.test.ts'),
    'import { it } from "vitest";\nit("one", () => {});\nit("two", () => {});\n',
  );
  const apiFail = await runCliAsync(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha], apiEnv);
  assert.equal(apiFail.status, 1);
  assert.equal(requests, 1);
  assert.deepEqual(lastRequest, { url: '/repos/owner/repo/pulls/42', auth: 'Bearer readonly-test-token' });
  assert.match(apiFail.stderr, /GitHub API|HTTP 500/i);
  assert.match(apiFail.stderr, /packages\/alpha/);

  // Re-run after editing PR body: live API sees the new reason and passes.
  nextStatus = 200;
  nextBody = 'Updated body\nTest-Budget-Raise: packages/alpha: added regression test\n';
  const apiPass = await runCliAsync(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha], apiEnv);
  assert.equal(apiPass.status, 0, apiPass.stderr);
  assert.equal(requests, 2);
  assert.match(apiPass.stdout, /raised \(added regression test\)/);
});

test('push and workflow_dispatch events write summary table and exit 0 even on growth', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'import { it } from "vitest";\nit("one", () => {});\n',
  });
  const baseSha = commitAll(root, 'base');
  writeFileSync(
    join(root, 'packages/alpha/src/a.test.ts'),
    'import { it } from "vitest";\nit("one", () => {});\nit("two", () => {});\n',
  );

  for (const event of ['push', 'workflow_dispatch']) {
    const run = runCli(['--root', root, '--event', event, '--base', baseSha]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /### Test count summary/);
    assert.match(run.stdout, /`packages\/alpha`/);
  }
});

test('countRepo attaches collected cases from runner JSON and wall seconds', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'import { it } from "vitest";\nit("one", () => {});\nit.each([1, 2])("two %i", () => {});\n',
    'packages/beta/package.json': '{"name":"@ap/beta"}\n',
    'packages/beta/src/b.test.ts': 'import { test } from "vitest";\ntest("only", () => {});\n',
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
  assert.equal(counts.packages['packages/alpha'].cases, 3);
  assert.equal(counts.packages['packages/alpha'].wallSeconds, 1.25);
  assert.equal(counts.packages['packages/beta'].wallSeconds, 0.5);
  assert.equal(counts.total.cases, 3);
  assert.equal(counts.total.wallSeconds, 1.75);

  const compared = compareCounts(counts, counts);
  assert.equal(compared.ok, true);
});
