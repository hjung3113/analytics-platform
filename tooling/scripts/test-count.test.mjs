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
      '  test.skip("not a declaration", "reason string");',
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
  const parsed = findDeclarationSites('apps/platform-e2e/tests/origin-guard.spec.ts', specSource, {
    resolveRunnerImport: (spec, orig) => (spec === './origin-guard' && orig === 'test' ? '@playwright/test' : null),
  });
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
