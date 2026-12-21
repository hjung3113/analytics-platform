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
  countRef,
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

test('findDeclarationSites counts runner-named declarations, tables, modifiers, and t.test subtests', () => {
  const vitestSource = [
    'import { describe, it, test, beforeEach } from "vitest";',
    'const CASES = [1, 2, 3] as const;',
    'const EXTRA = Object.freeze(["a", "b"]);',
    'const COMBINED = [...CASES, ...EXTRA];',
    'const itSaved = it.each(CASES);',
    'const testDynamic = test.for(loadRows());',
    'describe("group", () => {',
    '  beforeEach(() => {});',
    '  it("plain it", () => {});',
    '  test.skip("test skipped", () => {});',
    '  itSaved("saved %i", () => {});',
    '  testDynamic("dynamic %s", () => {});',
    '  it.each(COMBINED)("combined %s", () => {});',
    '  it.each`a | b\n  ${1} | ${2}\n  ${3} | ${4}`("tagged", () => {});',
    '  it.each([10, 20])("inline %i", () => {});',
    '});',
  ].join('\n');

  const vitest = findDeclarationSites('sample.test.ts', vitestSource);
  assert.equal(vitest.sites.length, 7);
  assert.deepEqual(vitest.namingViolations, []);

  const nodeSource = [
    'import test from "node:test";',
    'test("parent", async (t) => {',
    '  await t.test("child one", () => {});',
    '  await t.test("child two", async (sub) => {',
    '    await sub.test("grandchild", () => {});',
    '  });',
    '});',
    'test.skip("skipped", () => {});',
  ].join('\n');

  const nodeResult = findDeclarationSites('sample.test.mjs', nodeSource);
  assert.equal(nodeResult.sites.length, 5);
  assert.deepEqual(nodeResult.namingViolations, []);

  const playwrightSource = [
    'import { test as base } from "@playwright/test";',
    'export const test = base.extend({ flag: async ({}, use) => use(true) });',
    'test.use({ locale: "ko" });',
    'test.describe("pw group", () => {',
    '  test("from extended", async () => {',
    '    await test.step("step ignored", async () => {});',
    '  });',
    '  test.fixme("fixme decl", async () => {});',
    '});',
  ].join('\n');

  const pw = findDeclarationSites('sample.spec.ts', playwrightSource);
  assert.equal(pw.sites.length, 2);
  assert.deepEqual(pw.namingViolations, []);
});

test('findDeclarationSites ignores describe, hooks, comments, strings, and regex.test without resolving imports', () => {
  const source = [
    'import { it, test } from "./not-a-runner";',
    '// it("commented out", () => {});',
    'const str = "it(\\"in string\\", () => {})";',
    'it("syntactic it", () => {});',
    'test("syntactic test", () => {});',
    'const re = /abc/;',
    're.test("abc");',
    'describe("group", () => {});',
    'test.describe("ignored", () => {});',
    'test.use({});',
    'test.step("ignored", () => {});',
    'it.beforeEach(() => {});',
    'it.afterEach(() => {});',
    'it.beforeAll(() => {});',
    'it.afterAll(() => {});',
    'it.setTimeout(1000);',
    'it("outer", () => { const fn = (x) => x; fn(1); });',
  ].join('\n');

  const result = findDeclarationSites('ignore.test.ts', source);
  assert.deepEqual(result.sites.map((s) => s.title), [
    'syntactic it',
    'syntactic test',
    'outer',
  ]);
  assert.deepEqual(result.namingViolations, []);
});

test('every tracked JS/TS file is scanned: test-named files plus other files holding a declaration', (t) => {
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
    'packages/alpha/suite-helper.ts': '// No framework import: the test API arrives as an argument.\nexport function run({ it }) { it("helper decl", () => {}); }\n',
    'packages/alpha/no-hint.ts': 'export const split = "a-b"; export const latest = 1;\n',
    'packages/alpha/type-only.ts': 'import type { Page } from "@playwright/test"; export const x = 1;\n',
    'packages/alpha/no-framework.ts': 'export function run(it) { it("not imported", () => {}); }\n',
    'packages/alpha/custom-check.mjs': 'import test from "node:test"; test("ci named", () => {});\n',
  });
  const baseSha = commitAll(root, 'base');
  // Untracked files are not counted by either the working-tree or the --ref path.
  writeFiles(root, { 'packages/alpha/untracked.ts': 'export function run({ it }) { it("untracked", () => {}); }\n' });

  const working = countRepo(root);
  // 6 test/spec files (6 decl) + custom-check.mjs (1), suite-helper.ts (1, no framework import) and
  // no-framework.ts (1) = 9 files, 9 decl. origin-guard.ts and type-only.ts hold no declaration.
  assert.equal(working.packages['packages/alpha'].files, 9);
  assert.equal(working.packages['packages/alpha'].declarations, 9);
  assert.deepEqual(working.namingViolations, []);

  const fromRef = countRef(root, baseSha);
  assert.equal(fromRef.packages['packages/alpha'].files, 9);
  assert.equal(fromRef.packages['packages/alpha'].declarations, 9);

  const cliRef = runCli(['--root', root, '--ref', baseSha, '--json']);
  assert.equal(cliRef.status, 0, cliRef.stderr);
  const parsed = JSON.parse(cliRef.stdout);
  assert.equal(parsed.packages['packages/alpha'].files, 9);
  assert.equal(parsed.packages['packages/alpha'].declarations, 9);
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
    ['comment spanning into heading', 'Test-Budget-Raise: packages/alpha: <!--\n-->## Later heading\n'],
    ['comment spanning into text', 'Test-Budget-Raise: packages/alpha: <!--\n-->next line reason\n'],
    ['fenced code example raise', '```md\nTest-Budget-Raise: packages/alpha: example only\n```\n'],
  ];

  for (const [label, body] of cases) {
    assert.equal(parseBudgetRaises(body).size, 0, label);
  }

  assert.equal(
    parseBudgetRaises('```html\n<!-- unclosed\n```\nTest-Budget-Raise: packages/alpha: real reason\n').get('packages/alpha'),
    'real reason',
    'unclosed comment inside fenced HTML block must not consume a later visible reason',
  );
  assert.equal(
    parseBudgetRaises('~~~html\n<!-- unclosed\n~~~\nTest-Budget-Raise: packages/alpha: tilde reason\n').get('packages/alpha'),
    'tilde reason',
    'unclosed comment inside tilde fence must not consume a later visible reason',
  );
  assert.equal(
    parseBudgetRaises('```<!--```\nTest-Budget-Raise: packages/alpha: after inline code\n').get('packages/alpha'),
    'after inline code',
    'inline backtick span must not open a fence',
  );
  assert.equal(
    parseBudgetRaises('<!-- note -->Test-Budget-Raise: packages/alpha: after inline comment\n').get('packages/alpha'),
    'after inline comment',
    'same-line closed comment before reason keeps the reason visible',
  );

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

test('Playwright modifier declarations count while annotations do not, using the origin-guard fixture shape', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'apps/platform-e2e/package.json': '{"name":"@ap/platform-e2e"}\n',
    'apps/platform-e2e/tests/origin-guard.ts': [
      'import { expect, test as base } from "@playwright/test";',
      'export const test = base.extend<{ sameOriginOnly: void }>({',
      '  sameOriginOnly: [async ({}, use) => { await use(); }, { auto: true }],',
      '});',
      'export { expect };',
    ].join('\n'),
    'apps/platform-e2e/tests/origin-guard.spec.ts': [
      'import { expect, test } from "./origin-guard";',
      'const cond = true;',
      'test.describe("guard", () => {',
      '  test.beforeEach(() => {',
      '    test.skip(cond, "runtime skip annotation");',
      '    test.fail(cond, "runtime fail annotation");',
      '    test.fixme(cond, "runtime fixme annotation");',
      '    test.slow();',
      '    test.slow(cond, "slow annotation");',
      '  });',
      '  test.skip(({ browserName }) => browserName === "webkit", "callback skip");',
      '  test.skip();',
      '  test.fail();',
      '  test.fixme();',
      '  test("plain", async () => { expect(true).toBe(true); });',
      '  test.fail("expected fail", async ({ page }) => { await page.goto("/"); });',
      '  test.skip("skipped decl", async () => {});',
      '  test.fixme("fixme decl", async () => {});',
      '  test.only("only decl", async () => {});',
      '  test.fail("with details", { annotation: [] }, async () => {});',
      '  test.fail(`template ${1}`, async () => {});',
      '});',
    ].join('\n'),
  });
  commitAll(root, 'base');

  const counts = countRepo(root);
  assert.equal(counts.packages['apps/platform-e2e'].declarations, 7);
  assert.equal('tableRows' in counts.packages['apps/platform-e2e'], false);
  assert.equal('tableRows' in counts.total, false);
  const specSource = readFileSync(join(root, 'apps/platform-e2e/tests/origin-guard.spec.ts'), 'utf8');
  const parsed = findDeclarationSites('apps/platform-e2e/tests/origin-guard.spec.ts', specSource);
  assert.deepEqual(parsed.sites.map((s) => s.title), [
    'plain',
    'expected fail',
    'skipped decl',
    'fixme decl',
    'only decl',
    'with details',
    '`template ${1}`',
  ]);
  const md = formatSummaryMarkdown(counts);
  assert.doesNotMatch(md, /\|\s*Rows\s*\|/);
  assert.doesNotMatch(md, /Unresolved tables/);
});

test('table-row changes do not fail when declaration count is unchanged', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'import { it } from "vitest";\nconst ROWS = [1, 2];\nit.each(ROWS)("case %i", () => {});\n',
  });
  const baseSha = commitAll(root, 'base');

  writeFileSync(
    join(root, 'packages/alpha/src/a.test.ts'),
    'import { it } from "vitest";\nconst ROWS = [1, 2, 3, 4];\nit.each(ROWS)("case %i", () => {});\n',
  );
  const pass = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha]);
  assert.equal(pass.status, 0, pass.stderr);
  assert.doesNotMatch(pass.stdout, /\|\s*Rows\s*\|/);
  assert.doesNotMatch(pass.stdout, /Unresolved tables/);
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
  let responses = [];
  const server = createServer((req, res) => {
    requests += 1;
    lastRequest = { url: req.url, auth: req.headers.authorization };
    const next = responses.shift() ?? { status: 500, body: { message: 'unexpected' } };
    if (next.destroy) {
      req.socket.destroy();
      return;
    }
    if (next.destroyAfterHeaders) {
      res.writeHead(next.status, { 'content-type': 'application/json', 'content-length': '128' });
      res.write('{"body":"');
      res.flushHeaders();
      setTimeout(() => req.socket.destroy(), 10);
      return;
    }
    res.writeHead(next.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(next.body));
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

  // Growth with persistent 500: retries bounded times then fails closed.
  writeFileSync(
    join(root, 'packages/alpha/src/a.test.ts'),
    'import { it } from "vitest";\nit("one", () => {});\nit("two", () => {});\n',
  );
  responses = [
    { status: 500, body: { message: 'down' } },
    { status: 502, body: { message: 'bad gateway' } },
    { status: 503, body: { message: 'unavailable' } },
  ];
  const apiFail = await runCliAsync(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha], apiEnv);
  assert.equal(apiFail.status, 1);
  assert.equal(requests, 3);
  assert.deepEqual(lastRequest, { url: '/repos/owner/repo/pulls/42', auth: 'Bearer readonly-test-token' });
  assert.match(apiFail.stderr, /GitHub API|HTTP 503/i);
  assert.match(apiFail.stderr, /packages\/alpha/);

  // Transient 503 then 200: succeeds on retry.
  requests = 0;
  responses = [
    { status: 503, body: { message: 'temporary' } },
    { status: 200, body: { body: 'Updated body\nTest-Budget-Raise: packages/alpha: added regression test\n' } },
  ];
  const retryPass = await runCliAsync(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha], apiEnv);
  assert.equal(retryPass.status, 0, retryPass.stderr);
  assert.equal(requests, 2);
  assert.match(retryPass.stdout, /raised \(added regression test\)/);

  // Transient network error then 200: succeeds on retry.
  requests = 0;
  responses = [
    { destroy: true },
    { status: 200, body: { body: 'Updated body\nTest-Budget-Raise: packages/alpha: network retry\n' } },
  ];
  const netPass = await runCliAsync(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha], apiEnv);
  assert.equal(netPass.status, 0, netPass.stderr);
  assert.equal(requests, 2);
  assert.match(netPass.stdout, /raised \(network retry\)/);

  // 4xx error is not retried and fails closed.
  requests = 0;
  responses = [
    { status: 403, body: { message: 'forbidden' } },
    { status: 200, body: { body: 'Test-Budget-Raise: packages/alpha: should not reach\n' } },
  ];
  const authFail = await runCliAsync(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha], apiEnv);
  assert.equal(authFail.status, 1);
  assert.equal(requests, 1);
  assert.match(authFail.stderr, /HTTP 403/i);

  // 200 interrupted after headers recovers on retry.
  requests = 0;
  responses = [
    { status: 200, destroyAfterHeaders: true },
    { status: 200, body: { body: 'Updated body\nTest-Budget-Raise: packages/alpha: body 200 retry\n' } },
  ];
  const body200Pass = await runCliAsync(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha], apiEnv);
  assert.equal(body200Pass.status, 0, body200Pass.stderr);
  assert.equal(requests, 2);
  assert.match(body200Pass.stdout, /raised \(body 200 retry\)/);

  // 503 interrupted after headers recovers on retry.
  requests = 0;
  responses = [
    { status: 503, destroyAfterHeaders: true },
    { status: 200, body: { body: 'Updated body\nTest-Budget-Raise: packages/alpha: body 503 retry\n' } },
  ];
  const body503Pass = await runCliAsync(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha], apiEnv);
  assert.equal(body503Pass.status, 0, body503Pass.stderr);
  assert.equal(requests, 2);
  assert.match(body503Pass.stdout, /raised \(body 503 retry\)/);

  // Persistent body abort after 200 headers fails closed after bounded retries.
  requests = 0;
  responses = [
    { status: 200, destroyAfterHeaders: true },
    { status: 200, destroyAfterHeaders: true },
    { status: 200, destroyAfterHeaders: true },
  ];
  const bodyPersistFail = await runCliAsync(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha], apiEnv);
  assert.equal(bodyPersistFail.status, 1);
  assert.equal(requests, 3);
  assert.match(bodyPersistFail.stderr, /GitHub API/i);

  // 403 interrupted after headers is still permanent and stops after 1 attempt.
  requests = 0;
  responses = [
    { status: 403, destroyAfterHeaders: true },
    { status: 200, body: { body: 'Test-Budget-Raise: packages/alpha: should not reach\n' } },
  ];
  const authBodyFail = await runCliAsync(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha], apiEnv);
  assert.equal(authBodyFail.status, 1);
  assert.equal(requests, 1);
  assert.match(authBodyFail.stderr, /HTTP 403/i);
});

test('pull_request pairs base with HEAD^1 on a two-parent merge commit and ignores stale BASE_SHA', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/a.test.ts': 'import { it } from "vitest";\nit("one", () => {});\n',
  });
  const base1 = commitAll(root, 'base with 1');

  // Side branch adds a file in beta.
  execFileSync('git', ['checkout', '-qb', 'side'], { cwd: root });
  writeFiles(root, {
    'packages/beta/package.json': '{"name":"@ap/beta"}\n',
    'packages/beta/src/b.test.ts': 'import { it } from "vitest";\nit("b", () => {});\n',
  });
  commitAll(root, 'side adds beta');

  // Main branch advances to 2 tests in alpha.
  execFileSync('git', ['checkout', '-q', '-'], { cwd: root });
  writeFileSync(
    join(root, 'packages/alpha/src/a.test.ts'),
    'import { it } from "vitest";\nit("one", () => {});\nit("two", () => {});\n',
  );
  const base2 = commitAll(root, 'base with 2');

  // Merge commit: HEAD^1 is base2 (alpha=2), HEAD^2 is side (beta=1).
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'merge', '--no-ff', '-qm', 'merge side', 'side'], { cwd: root });

  // Stale BASE_SHA=base1 (alpha=1) would falsely flag alpha as growing, but HEAD^1 is base2 (alpha=2).
  const prBodyFile = join(root, 'pr.md');
  writeFileSync(prBodyFile, 'Test-Budget-Raise: packages/beta: new beta test\n');
  const paired = runCli(['--root', root, '--check', '--event', 'pull_request', '--pr-body', prBodyFile], { BASE_SHA: base1 });
  assert.equal(paired.status, 0, paired.stderr);

  // Explicit --base still overrides HEAD^1 for local use (base1 sees alpha growing 1 -> 2).
  const explicit = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', base1, '--pr-body', prBodyFile]);
  assert.equal(explicit.status, 1);
  assert.match(explicit.stderr, /packages\/alpha/);

  // Without a raise for beta, pairing with HEAD^1 (base2) still catches genuine beta growth even if BASE_SHA=base2 is fine for alpha.
  const missingBeta = runCli(['--root', root, '--check', '--event', 'pull_request'], { BASE_SHA: base2 });
  assert.equal(missingBeta.status, 1);
  assert.match(missingBeta.stderr, /packages\/beta/);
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

test('declaration site rules match runner pattern, modifiers, subtests, and title+body syntactically', () => {
  const source = [
    'import { describe, it, test } from "vitest";',
    'it("plain", () => {});',
    'test("plain test", () => {});',
    'itVerified("custom suffix", () => {});',
    'testSmoke("custom test suffix", () => {});',
    'it_bad("underscore after it", () => {});',
    'testfoo("lowercase after test", () => {});',
    'it.only("only", () => {});',
    'it.fails("fails", () => {});',
    'it.concurrent("concurrent", () => {});',
    'it.sequential("sequential", () => {});',
    'it.shuffle("shuffle", () => {});',
    'it.skipIf(cond)("skipIf", () => {});',
    'it.runIf(cond)("runIf", () => {});',
    'it.each([1, 2])("each %i", () => {});',
    'it.for([1, 2])("for %i", () => {});',
    'it.each`a\n${1}`("tagged each", () => {});',
    'it.for`a\n${1}`("tagged for", () => {});',
    'it.todo("todo with title");',
    'it.todo();',
    'it.skip("skipped with body", () => {});',
    'it.fixme("fixme with body", () => {});',
    'it.fail("fail with body", () => {});',
    'it.skip(cond, "runtime skip");',
    'it.skip(({ browserName }) => browserName === "webkit", "callback skip");',
    'it(dynamicTitle, () => {});',
    'test("prefix " + suffix, () => {});',
    'it(flag ? "a" : "b", () => {});',
    'it.unknownMod("ignored", () => {});',
    'it.describe("ignored", () => {});',
    'it.beforeEach(() => {});',
    'it.step("ignored", () => {});',
    'it.extend({});',
    't.test("outside body ignored", () => {});',
    'test("parent", async (t) => {',
    '  await t.test("subtest", () => {});',
    '  await t.test.skip("skipped subtest", () => {});',
    '  await t.test("no body", "ignored");',
    '});',
  ].join('\n');

  const parsed = findDeclarationSites('rules.test.ts', source);
  assert.deepEqual(parsed.namingViolations, []);
  assert.deepEqual(parsed.sites.map((s) => s.title), [
    'plain',
    'plain test',
    'custom suffix',
    'custom test suffix',
    'only',
    'fails',
    'concurrent',
    'sequential',
    'shuffle',
    'skipIf',
    'runIf',
    'each %i',
    'for %i',
    'tagged each',
    'tagged for',
    'todo with title',
    '',
    'skipped with body',
    'fixme with body',
    'fail with body',
    'dynamicTitle',
    '"prefix " + suffix',
    'flag ? "a" : "b"',
    'parent',
    'subtest',
    'skipped subtest',
  ]);
});

// Grammar: tooling/scripts/AGENTS.md. One test per rule; each is red with its rule switched off.
test('grammar 1: a call of it/test through a registration modifier is one site whatever its arguments', () => {
  const source = [
    'import { it, test } from "vitest";',
    'it("inline body", () => {});',
    'it("named body", verifyProbe);',
    'it("options", { timeout: 1000 }, () => {});',
    'test(() => verify());',
    'it.todo("later");',
    'it.todo();',
    'it.only.concurrent.each([1])("chain %i", () => {});',
    'it.each`a\n${1}`("tagged", () => {});',
    'it.use({ locale: "ko" });',
    'it.setTimeout(1000);',
  ].join('\n');
  const parsed = findDeclarationSites('grammar1.test.ts', source);
  assert.deepEqual(parsed.sites.map((s) => s.title), [
    'inline body', 'named body', 'options', '() => verify()', 'later', '', 'chain %i', 'tagged',
  ]);
  assert.deepEqual(parsed.namingViolations, []);
});

test('grammar 2: an itX/testX call counts only with a literal title and a later non-literal argument', () => {
  const source = [
    'import { itVerified, testSmoke } from "./verified-runners";',
    'const CASES = [1, 2];',
    'itVerified("inline body", () => {});',
    'itVerified("named body", verifyProbe);',
    'itVerified(`template ${CASES.length}`, () => {});',
    'testSmoke("options", { tag: "x" }, () => {});',
    'itVerified(CASES, "title after a table", () => {});',
    'itVerified(titleFor(CASES), () => {});',
    'itVerified("title only");',
    'itVerified();',
    'itVerified(() => {});',
    'itVerified("all literals", { timeout: 1 }, "x", 3, true, null, [1]);',
    'testView(scope, null, ids, at, 0);',
    'testScript(entry, platform, run);',
    'itVerified.describe("group", () => {});',
    'itVerified.beforeEach(() => {});',
    'it_bad("underscore after it", () => {});',
    'testfoo("lowercase after test", () => {});',
  ].join('\n');
  const parsed = findDeclarationSites('grammar2.test.ts', source);
  assert.deepEqual(parsed.sites.map((s) => s.title), [
    'inline body', 'named body', '`template ${CASES.length}`', 'options',
  ]);
  assert.deepEqual(parsed.namingViolations, []);
});

test('grammar 3: skip, fixme and fail are a registration, an annotation, or a violation', () => {
  const registration = [
    'import { test, it } from "@playwright/test";',
    'test.fail("심어 둔 다른 출처 요청 하나가 시험을 실패시킨다", async ({ page }) => {});',
    'test.skip("skipped decl", async () => {});',
    'test.fixme("later");',
    'test.fail("with details", { annotation: [] }, async () => {});',
    'test.fail(`template ${1}`, async () => {});',
    'it.skip(check.id, () => {});',
    '(flag ? it.skip : it)("conditional", () => {});',
  ].join('\n');
  const reg = findDeclarationSites('grammar3-registration.spec.ts', registration);
  assert.deepEqual(reg.sites.map((s) => s.title), [
    '심어 둔 다른 출처 요청 하나가 시험을 실패시킨다', 'skipped decl', 'later', 'with details', '`template ${1}`', 'check.id', 'conditional',
  ]);
  assert.deepEqual(reg.namingViolations, []);

  const annotation = [
    'import { test } from "@playwright/test";',
    'const cond = true;',
    'test.skip();',
    'test.fail();',
    'test.fixme();',
    'test.skip(({ browserName }) => browserName === "webkit", "callback skip");',
    'test.skip(cond, "runtime skip annotation");',
    `test.skip(process.env.AP_ADDRESS_STATE_MEASURE !== '1', 'Opt-in timing and outbox measurement');`,
    'it.skip(flag, "reason", "second reason");',
    'test.skip(() => { it("nested in a callback annotation", () => {}); });',
  ].join('\n');
  const ann = findDeclarationSites('grammar3-annotation.spec.ts', annotation);
  assert.deepEqual(ann.sites.map((s) => s.title), ['nested in a callback annotation']);
  assert.deepEqual(ann.namingViolations, []);

  const violations = [
    'test.skip("not a declaration", "reason string");',
    'test.skip(cond, callback);',
    'it.skip("named body is not a registration", verifyProbe);',
  ];
  const unparsed = findDeclarationSites('grammar3-violation.spec.ts', [
    'import { test, it } from "@playwright/test";',
    'const cond = true;',
    ...violations,
  ].join('\n'));
  assert.deepEqual(unparsed.sites, []);
  assert.deepEqual(unparsed.namingViolations.map((v) => v.line), [3, 4, 5]);
  for (const violation of unparsed.namingViolations) {
    assert.match(violation.reason, /registration/);
    assert.match(violation.reason, /<runner>\.<mod>\("title", \(\) => \{\}\)/);
    assert.match(violation.reason, /<runner>\.<mod>\(condition, "reason"\)/);
  }
});

test('grammar 4 and 5: a subtest needs a non-function title and an inline body, or a literal title and a later non-literal; helpers and tables count once, the rest zero', () => {
  const source = [
    'import test from "node:test";',
    'const names = ["a", "b"];',
    'test("parent", async (t) => {',
    '  for (const name of names) { await t.test(name, () => {}); }',
    '  await t.test("literal title", () => {});',
    '  await t.test("title", { timeout: 1000 }, () => {});',
    '  await t.test("one argument");',
    '  await t.test("no body", "ignored");',
    '  await t.test("all literals", "ignored", 1);',
    '  await t.test(() => {}, "body first");',
    '  await t.test(name, "computed title, no body");',
    '  await t.test.skip("skipped subtest", () => {});',
    '});',
    'const re = /abc/;',
    're.test(names[0]);',
    'it.each([1, 2, 3])("table %i", () => {});',
    'const itSaved = it.each([1, 2]);',
    'const itVerified = it.skipIf(true);',
    'itSaved("saved %i", () => {});',
    'itVerified("conditional", () => {});',
    'itVerified.each([1])("saved table", () => {});',
    'export function runSuite() { return it("helper declaration", () => {}); }',
    'runSuite(); runSuite();',
    'describe("group", () => {});',
    'beforeEach(() => {});',
    'test.step("step ignored", async () => {});',
    'export const extended = base.extend({});',
    'export const testMerged = mergeTests(a, b);',
  ].join('\n');
  const parsed = findDeclarationSites('grammar45.test.ts', source);
  assert.deepEqual(parsed.sites.map((s) => s.title), [
    'parent', 'name', 'literal title', 'title', 'skipped subtest', 'table %i', 'saved %i', 'conditional', 'saved table', 'helper declaration',
  ]);
  assert.deepEqual(parsed.namingViolations, []);
});

test('grammar prefilter: a spec that spells only a suffixed runner name is scanned', (t) => {
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/tests/verified-runners.ts': 'export const itVerified = makeRunner();\n',
    'packages/alpha/src/only-suffixed.spec.ts': 'import { itVerified } from "../tests/verified-runners";\nitVerified("empties rows", () => {});\n',
  });
  commitAll(root, 'base');
  const working = countRepo(root);
  assert.equal(working.packages['packages/alpha'].declarations, 1);
  assert.equal(working.packages['packages/alpha'].files, 1);
  assert.deepEqual(working.namingViolations, []);
});

test('saved conditional runners with valid names count identically to inline forms and growth requires a raise', (t) => {
  const inlineSource = [
    'import { describe, it } from "vitest";',
    'describe("directory", () => {',
    '  it.runIf(process.platform === "linux")("a", () => {});',
    '  it.skipIf(process.platform === "win32")("b", () => {});',
    '  (process.platform === "linux" ? it.skip : it)("c", () => {});',
    '  it.runIf(process.platform === "linux").each([1, 2])("d %i", () => {});',
    '  it("e", () => {});',
    '});',
  ].join('\n');
  const savedSource = [
    'import { describe, it } from "vitest";',
    'const itVerified = it.runIf(process.platform === "linux");',
    'const itNotWin = it.skipIf(process.platform === "win32");',
    'const itCond = process.platform === "linux" ? it.skip : it;',
    'const itVerifiedEach = itVerified.each([1, 2]);',
    'describe("directory", () => {',
    '  itVerified("a", () => {});',
    '  itNotWin("b", () => {});',
    '  itCond("c", () => {});',
    '  itVerifiedEach("d %i", () => {});',
    '  it("e", () => {});',
    '});',
  ].join('\n');

  const inlineParsed = findDeclarationSites('inline.test.ts', inlineSource);
  const savedParsed = findDeclarationSites('saved.test.ts', savedSource);
  assert.equal(inlineParsed.sites.length, 5);
  assert.equal(savedParsed.sites.length, 5);
  assert.deepEqual(inlineParsed.namingViolations, []);
  assert.deepEqual(savedParsed.namingViolations, []);

  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/dir.test.ts': savedSource + '\n',
  });
  const baseSha = commitAll(root, 'base with saved runner');

  writeFileSync(
    join(root, 'packages/alpha/src/dir.test.ts'),
    savedSource.replace('it("e", () => {});', 'it("e", () => {});\n  itVerified("f", () => {});') + '\n',
  );
  const fail = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha]);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /packages\/alpha/);

  const prBodyFile = join(root, 'pr.md');
  writeFileSync(prBodyFile, 'Test-Budget-Raise: packages/alpha: added verified test\n');
  const pass = runCli(['--root', root, '--check', '--event', 'pull_request', '--base', baseSha, '--pr-body', prBodyFile]);
  assert.equal(pass.status, 0, pass.stderr);
});

test('naming rule fails closed with file:line on every event while allowing non-declaring uses', (t) => {
  const cases = [
    {
      kind: 'import rename called',
      source: 'import { it as check } from "vitest";\ncheck("x", () => {});\n',
      expectedLine: 1,
    },
    {
      kind: 'default node:test import called',
      source: 'import nodeTest from "node:test";\nnodeTest("x", () => {});\n',
      expectedLine: 1,
    },
    {
      kind: 'const initialized from it member',
      source: 'import { it } from "vitest";\nconst alias = it.skip;\nalias("x", () => {});\n',
      expectedLine: 2,
    },
    {
      kind: 'const initialized from it.each',
      source: 'import { it } from "vitest";\nconst tbl = it.each([1]);\ntbl("x", () => {});\n',
      expectedLine: 2,
    },
    {
      kind: 'const initialized from derived runner member',
      source: 'import { it } from "vitest";\nconst itVerified = it.runIf(true);\nconst eachVerified = itVerified.each([1]);\neachVerified("x", () => {});\n',
      expectedLine: 3,
    },
    {
      kind: 'const conditional with non-runner',
      source: 'import { it } from "vitest";\nconst maybeRun = Math.random() > 0 ? it : (() => {});\nmaybeRun("x", () => {});\n',
      expectedLine: 2,
    },
    {
      kind: 'const from extend called',
      source: 'import { test as base } from "@playwright/test";\nconst extended = base.extend({});\nextended("x", () => {});\n',
      expectedLine: 2,
    },
    {
      kind: 'const from mergeTests called',
      source: 'import { mergeTests } from "@playwright/test";\nconst merged = mergeTests(a, b);\nmerged("x", () => {});\n',
      expectedLine: 2,
    },
    {
      kind: 'destructuring rename called',
      source: 'const { it: check } = api;\ncheck("x", () => {});\n',
      expectedLine: 1,
    },
    {
      kind: 'parameter destructuring rename called',
      source: 'export function run({ it: check }) {\n  check("x", () => {});\n}\n',
      expectedLine: 1,
    },
    {
      kind: 'require default renamed',
      source: 'const nodeTest = require("node:test");\nnodeTest("x", () => {});\n',
      expectedLine: 1,
    },
    {
      kind: 'object property renames it',
      source: 'import { it } from "vitest";\nconst runners = { run: it };\n',
      expectedLine: 2,
    },
    {
      kind: 'object property renames namespace member',
      source: 'import * as vitest from "vitest";\nconst map = { run: vitest.it };\n',
      expectedLine: 2,
    },
    {
      kind: 'exported renamed binding',
      source: 'import { it as check } from "vitest";\nexport { check };\n',
      expectedLine: 1,
    },
    {
      kind: 'exported const extend outside pattern',
      source: 'import { test as base } from "@playwright/test";\nexport const derived = base.extend({});\n',
      expectedLine: 2,
    },
    {
      kind: 'default export of renamed binding',
      source: 'import { test as foo } from "@playwright/test";\nexport default foo;\n',
      expectedLine: 1,
    },
    {
      kind: 'default export of runner member',
      source: 'import { it } from "vitest";\nexport default it.skip;\n',
      expectedLine: 2,
    },
  ];

  for (const { kind, source, expectedLine } of cases) {
    const parsed = findDeclarationSites('bad.test.ts', source);
    assert.ok(parsed.namingViolations.length >= 1, `${kind}: expected namingViolation`);
    assert.ok(
      parsed.namingViolations.some((item) => item.line === expectedLine),
      `${kind}: expected line ${expectedLine}, got ${JSON.stringify(parsed.namingViolations)}`,
    );
  }

  // Uses that never declare, or keep a valid runner name, stay valid.
  const allowed = [
    'import { test as base, mergeTests } from "@playwright/test";',
    'import { test as originGuard } from "./origin-guard";',
    'import { test as realTest } from "./support";',
    'import { it as unusedAlias, describe, it, expect } from "vitest";',
    'export const test = base.extend({});',
    'const testMerged = mergeTests(originGuard, realTest);',
    'testMerged("ok", () => {});',
    'const linuxOnly = { describe: describe.runIf(true), it, expect };',
    'base.describe("g", () => {});',
    'base.beforeEach(() => {});',
    'const desc = base.describe;',
    'const hook = base.beforeEach;',
    'type Runner = typeof it;',
    'const skipFlag = true;',
    'test.skip(skipFlag, "reason");',
  ].join('\n');
  const allowedParsed = findDeclarationSites('ok.test.ts', allowed);
  assert.deepEqual(allowedParsed.namingViolations, []);

  // CLI must exit non-zero on every event (including push, workflow_dispatch, and without --check).
  const root = makeRepoFixture(t, {
    'package.json': '{"name":"root","private":true}\n',
    'packages/alpha/package.json': '{"name":"@ap/alpha"}\n',
    'packages/alpha/src/bad.test.ts': 'import { it as check } from "vitest";\ncheck("bad", () => {});\n',
  });
  const baseSha = commitAll(root, 'base');

  for (const args of [
    ['--root', root, '--check', '--event', 'pull_request', '--base', baseSha],
    ['--root', root, '--event', 'push', '--base', baseSha],
    ['--root', root, '--event', 'workflow_dispatch', '--base', baseSha],
    ['--root', root],
  ]) {
    const run = runCli(args);
    assert.equal(run.status, 1, `expected non-zero exit for ${args.join(' ')}`);
    assert.match(run.stderr, /packages\/alpha\/src\/bad\.test\.ts:1/, args.join(' '));
  }
});
