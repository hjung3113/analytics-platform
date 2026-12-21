import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { discover } from './test-proof-sources.mjs';
import {
  applyEdit,
  assertProductTargets,
  buildManifest,
  checkMutantParses,
  FAULT_MANIFEST_SCHEMA,
  generateFaultsForSource,
  rangeToOffsets,
  sha256Hex,
  validateManifest,
} from './test-faults-generate.mjs';
import { buildAdvisoryMatrix, greedyCover } from './test-faults-matrix.mjs';
import {
  classifyNewOutcome,
  classifyOldOutcome,
  extractConfigFlag,
  FAULT_PAIR_SCHEMA,
  judgeFault,
  populateWorktreeDeps,
  runPairedReplay,
  validateNewTests,
} from './test-faults-pair.mjs';
import { discoverStrykerFaults, isHitLimitReason, mutantsToEdits, selectStrykerTargets, STRYKER_VERSION } from './test-faults-stryker.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '../..');
const pairCli = join(scriptDir, 'test-faults-pair.mjs');
const matrixCli = join(scriptDir, 'test-faults-matrix.mjs');
const kernelNodeModules = join(repoRoot, 'packages/sdk/kernel/node_modules');
const rootPnpmDir = realpathSync(join(repoRoot, 'node_modules/.pnpm'));

function firstNodeTestFile(pkg) {
  const pkgDir = join(repoRoot, pkg);
  const req = createRequire(join(pkgDir, 'package.json'));
  const vitestEntry = join(dirname(req.resolve('vitest/package.json')), 'vitest.mjs');
  const res = spawnSync(
    process.execPath,
    [vitestEntry, 'list', '--no-cache', '--filesOnly', '--project', 'node'],
    { cwd: pkgDir, encoding: 'utf8' },
  );
  assert.equal(res.status, 0, `vitest list failed for ${pkg}: ${res.stderr}`);
  const files = res.stdout
    .trim()
    .split('\n')
    .map((line) => line.match(/^\[node\]\s+(.+)$/)?.[1])
    .filter(Boolean)
    .sort();
  assert.ok(files.length > 0, `expected at least one node test file in ${pkg}`);
  return files[0];
}

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFiles(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

function gitCmd(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();
}

function initAndCommit(root, message = 'init') {
  if (!existsSync(join(root, '.git'))) gitCmd(root, 'init', '-q', '-b', 'main');
  gitCmd(root, 'add', '.');
  gitCmd(root, 'commit', '-q', '--allow-empty', '-m', message);
  return gitCmd(root, 'rev-parse', 'HEAD');
}

function cloneVitestClosure(destRoot) {
  const vitestReal = realpathSync(join(kernelNodeModules, 'vitest'));
  const startEntry = vitestReal.slice(rootPnpmDir.length + 1).split('/')[0];
  const visited = new Set([startEntry]);
  const queue = [startEntry];
  while (queue.length > 0) {
    const entry = queue.shift();
    const nm = join(rootPnpmDir, entry, 'node_modules');
    let items = [];
    try { items = readdirSync(nm, { withFileTypes: true }); } catch { continue; }
    for (const item of items) {
      const p = join(nm, item.name);
      const sub = item.name.startsWith('@') ? readdirSync(p).map((n) => join(p, n)) : [p];
      for (const s of sub) {
        let st;
        try { st = lstatSync(s); } catch { continue; }
        if (!st.isSymbolicLink()) continue;
        const target = resolve(dirname(s), readlinkSync(s));
        if (!target.startsWith(`${rootPnpmDir}/`)) continue;
        const next = target.slice(rootPnpmDir.length + 1).split('/')[0];
        if (next && !visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
  }
  const destPnpm = join(destRoot, 'node_modules/.pnpm');
  mkdirSync(destPnpm, { recursive: true });
  const cpFlags = process.platform === 'darwin' ? ['-cRP'] : ['-a', '--reflink=auto'];
  for (const entry of visited) {
    execFileSync('cp', [...cpFlags, join(rootPnpmDir, entry), join(destPnpm, entry)]);
  }
  symlinkSync(`.pnpm/${startEntry}/node_modules/vitest`, join(destRoot, 'node_modules/vitest'));
}

function createFixtureRepo(t, { pkgFiles = {}, baseTests, candTests, faultEdits, extraIgnore = 'node_modules\n' }) {
  const root = makeTempDir(t, 'fault-pair-fixture-');
  writeFiles(root, {
    '.gitignore': extraIgnore,
    'package.json': JSON.stringify({ name: 'fixture', private: true, type: 'module', scripts: { test: 'vitest run' } }),
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    'src/math.ts': 'export function isPositive(n: number): boolean {\n  return n > 0;\n}\n',
    ...pkgFiles,
    ...baseTests,
  });
  const baseSha = initAndCommit(root, 'base');
  const targetFile = Object.keys(pkgFiles).find((f) => f.startsWith('src/') && !f.includes('test')) ?? 'src/math.ts';
  const baseTestNames = Object.keys(baseTests).sort();
  const manifest = faultEdits
    ? validateManifest({
      schema: FAULT_MANIFEST_SCHEMA,
      package: '.',
      baseCommit: baseSha,
      groups: [{ name: 'math', tests: baseTestNames }],
      targets: { [targetFile]: sha256Hex(readFileSync(join(root, targetFile), 'utf8')) },
      faults: faultEdits,
    })
    : buildManifest({
      root,
      pkg: '.',
      group: 'math',
      tests: baseTestNames,
      files: [targetFile],
      classes: ['int-minus-one'],
      baseCommit: baseSha,
    }).manifest;

  // Apply candidate test edits and commit.
  for (const file of baseTestNames) {
    if (!Object.hasOwn(candTests, file)) rmSync(join(root, file));
  }
  writeFiles(root, candTests);
  const candSha = initAndCommit(root, 'candidate');
  const newTests = { math: Object.keys(candTests).sort() };
  return { root, baseSha, candSha, manifest, newTests };
}

function cleanReport(files, extra = {}) {
  return {
    vitestVersion: '5.1.2',
    configFile: null,
    reason: 'passed',
    unhandledErrors: [],
    modules: files.map((file) => ({ file, hooks: null, errors: [], cases: [{ name: 'ok', line: 1, state: 'passed', hooks: null, ancestorHooksPassed: true, ancestorErrorsCount: 0, errors: [] }] })),
    ...extra,
  };
}

function failedCaseReport(files, { name = 'checks zero', error = { name: 'AssertionError', message: 'expected false to be true', hasExpected: true, hasActual: true, isDeadline: false, isAssertionOrQuery: true }, hooks = null, ancestorHooksPassed = true, ancestorErrorsCount = 0, modErrors = [] } = {}) {
  return {
    vitestVersion: '5.1.2',
    configFile: null,
    reason: 'failed',
    unhandledErrors: [],
    modules: files.map((file) => ({
      file,
      hooks: null,
      errors: modErrors,
      cases: [{
        name,
        line: 3,
        state: 'failed',
        hooks,
        ancestorHooksPassed,
        ancestorErrorsCount,
        errors: [error],
      }],
    })),
  };
}

// ---------------------------------------------------------------------------
// 1. Required fixture self-tests (real Vitest Node API + disposable worktrees)
// ---------------------------------------------------------------------------
test('pair self-test: removed sole catcher reports lost; same catcher moved/rewritten reports kept', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: {
      'src/math.test.ts': [
        'import { expect, it } from "vitest";',
        'import { isPositive } from "./math";',
        'it("zero is not positive", () => { expect(isPositive(0)).toBe(false); });',
        'it("two is positive", () => { expect(isPositive(2)).toBe(true); });',
      ].join('\n') + '\n',
    },
    candTests: {
      'src/math.test.ts': [
        'import { expect, it } from "vitest";',
        'import { isPositive } from "./math";',
        'it("two is positive", () => { expect(isPositive(2)).toBe(true); });',
      ].join('\n') + '\n',
    },
  });
  cloneVitestClosure(root);

  const lostEvidence = await runPairedReplay({ root, baseRef: baseSha, candidateRef: candSha, manifest, newTests, timeoutMs: 20_000 });
  assert.equal(lostEvidence.schema, FAULT_PAIR_SCHEMA);
  assert.equal(lostEvidence.summary.ok, false);
  assert.equal(lostEvidence.summary.lost, 1);
  assert.equal(lostEvidence.summary.unresolved, 0);
  assert.equal(lostEvidence.faults[0].verdict, 'lost');
  assert.deepEqual(lostEvidence.faults[0].rounds.map((r) => r.sideOrder), [['candidate', 'base'], ['candidate', 'base']]);
  assert.equal(gitCmd(root, 'worktree', 'list').split('\n').length, 1, 'disposable worktrees must be removed');

  // Move and rewrite the sole catcher into a different file and assertion wording -> kept!
  writeFiles(root, {
    'src/math.test.ts': [
      'import { expect, it } from "vitest";',
      'import { isPositive } from "./math";',
      'it("two is positive", () => { expect(isPositive(2)).toBe(true); });',
    ].join('\n') + '\n',
    'src/boundary.test.ts': [
      'import { expect, it } from "vitest";',
      'import { isPositive } from "./math";',
      'it("rejects zero boundary", () => { expect(isPositive(0)).not.toBeTruthy(); });',
    ].join('\n') + '\n',
  });
  const keptSha = initAndCommit(root, 'moved catcher');
  const keptEvidence = await runPairedReplay({
    root,
    baseRef: baseSha,
    candidateRef: keptSha,
    manifest,
    newTests: { math: ['src/boundary.test.ts', 'src/math.test.ts'] },
    timeoutMs: 20_000,
  });
  assert.equal(keptEvidence.summary.ok, true);
  assert.equal(keptEvidence.summary.kept, 1);
  assert.equal(keptEvidence.summary.lost, 0);
  assert.equal(keptEvidence.faults[0].verdict, 'kept');
  assert.ok(keptEvidence.faults[0].rounds[0].new.witnesses.some((w) => w.file === 'src/boundary.test.ts'));
});

test('pair self-test: failed setup on the new side blocks (clean control fail and mutant hook fail)', async (t) => {
  // (a) Real Vitest: beforeAll throws on candidate -> clean control fails the whole run.
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: {
      'src/math.test.ts': 'import { expect, it } from "vitest"; import { isPositive } from "./math"; it("zero", () => expect(isPositive(0)).toBe(false));\n',
    },
    candTests: {
      'src/math.test.ts': 'import { beforeAll, expect, it } from "vitest"; import { isPositive } from "./math"; beforeAll(() => { throw new Error("setup boom"); }); it("zero", () => expect(isPositive(0)).toBe(false));\n',
    },
  });
  cloneVitestClosure(root);
  await assert.rejects(
    runPairedReplay({ root, baseRef: baseSha, candidateRef: candSha, manifest, newTests, timeoutMs: 20_000 }),
    /clean control failed/i,
  );
  assert.equal(gitCmd(root, 'worktree', 'list').split('\n').length, 1, 'worktrees removed on control failure');

  // (b) Hook failure during a mutated run on new side is NEVER a witness -> unresolved.
  const hookFail = classifyNewOutcome(
    ['src/math.test.ts'],
    {
      exitCode: 1,
      timedOut: false,
      interrupted: false,
      report: failedCaseReport(['src/math.test.ts'], { hooks: { beforeEach: 'run' } }),
    },
    ['AssertionError'],
    'hook-test',
  );
  assert.equal(hookFail.outcome, 'error');
  assert.equal(hookFail.witnesses.length, 0);

  // (c) Suite/module error on new side is NEVER a witness.
  const suiteErr = classifyNewOutcome(
    ['src/math.test.ts'],
    {
      exitCode: 1,
      timedOut: false,
      interrupted: false,
      report: failedCaseReport(['src/math.test.ts'], { modErrors: [{ name: 'Error', message: 'suite boom', isDeadline: false }] }),
    },
    ['AssertionError'],
    'suite-test',
  );
  assert.equal(suiteErr.outcome, 'error');
  assert.equal(suiteErr.witnesses.length, 0);
});

test('pair self-test: flaky new witness failing only in one round reports unresolved', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("zero", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("zero", () => expect(1).toBe(1));\n' },
  });
  let candFaultCount = 0;
  const evidence = await runPairedReplay({
    root,
    baseRef: baseSha,
    candidateRef: candSha,
    manifest,
    newTests,
    executeRun: async ({ side, files, phase }) => {
      if (phase !== 'fault') return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
      if (side === 'base') return { exitCode: 1, timedOut: false, interrupted: false, report: failedCaseReport(files) };
      candFaultCount += 1;
      return candFaultCount === 1
        ? { exitCode: 1, timedOut: false, interrupted: false, report: failedCaseReport(files) }
        : { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
    },
  });
  assert.equal(evidence.summary.ok, false);
  assert.equal(evidence.summary.unresolved, 1);
  assert.equal(evidence.faults[0].verdict, 'unresolved');
});

test('pair self-test: interrupted round fails the whole run and cleans up worktrees', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("zero", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("zero", () => expect(1).toBe(1));\n' },
  });
  await assert.rejects(
    runPairedReplay({
      root,
      baseRef: baseSha,
      candidateRef: candSha,
      manifest,
      newTests,
      executeRun: async ({ files, phase }) => {
        if (phase === 'fault') {
          return { exitCode: 1, timedOut: false, interrupted: false, report: cleanReport(files, { reason: 'interrupted' }) };
        }
        return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
      },
    }),
    /interrupted/i,
  );
  assert.equal(gitCmd(root, 'worktree', 'list').split('\n').length, 1);
});

test('pair self-test: manifest with a group missing from new-tests is refused', (t) => {
  const { manifest } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });
  assert.throws(() => validateNewTests(manifest, {}), /missing manifest group "math"/i);
  assert.throws(() => validateNewTests(manifest, { math: [], extra: [] }), /unknown group "extra"/i);
});

test('pair self-test: fault targeting a fixture, test, setup, or config file is refused', (t) => {
  const root = makeTempDir(t, 'fault-fixture-');
  writeFiles(root, {
    'package.json': JSON.stringify({ name: 'fixture', private: true, type: 'module', scripts: { test: 'vitest run' } }),
    'vitest.config.ts': 'import { defineConfig } from "vitest/config"; export default defineConfig({ test: { setupFiles: ["./src/setup.ts"] } });\n',
    'src/setup.ts': 'export const s = 1;\n',
    'src/__fixtures__/sample.ts': 'export const x = 0;\n',
    'src/app.ts': 'export const y = 0;\n',
    'src/app.test.ts': 'import { expect, it } from "vitest"; import { x } from "./__fixtures__/sample"; it("ok", () => expect(x).toBe(0));\n',
  });
  initAndCommit(root);
  symlinkSync(join(repoRoot, 'packages/sdk/components/node_modules'), join(root, 'node_modules'));

  for (const forbidden of ['src/__fixtures__/sample.ts', 'src/setup.ts', 'src/app.test.ts', 'vitest.config.ts']) {
    assert.throws(
      () => assertProductTargets({ root, pkg: '.', testFiles: ['src/app.test.ts'], targetFiles: [forbidden] }),
      /product code|oracle|제품 코드/i,
      `expected refusal for ${forbidden}`,
    );
  }
  assert.deepEqual(
    assertProductTargets({ root, pkg: '.', testFiles: ['src/app.test.ts'], targetFiles: ['src/app.ts'] }).targets,
    ['src/app.ts'],
  );
});

test('pair self-test: config-imported product module stays mutable while setup and inherited configs stay refused', (t) => {
  const root = makeTempDir(t, 'fault-config-import-');
  writeFiles(root, {
    'package.json': JSON.stringify({ name: 'fixture', private: true, type: 'module', scripts: { test: 'vitest run' } }),
    'vitest.config.ts': 'import { defineConfig } from "vitest/config"; import { mode } from "./src/choice.ts"; export default defineConfig({ define: { __MODE__: JSON.stringify(mode()) }, test: { setupFiles: ["./src/setup.ts"] } });\n',
    'vitest.alt.config.ts': 'import { mergeConfig } from "vitest/config"; import base from "./vitest.config.ts"; export default mergeConfig(base, { test: { fsModuleCache: false } });\n',
    'src/choice.ts': 'export const mode = () => "new";\n',
    'src/setup.ts': 'export const s = 1;\n',
    'src/choice.test.ts': 'import { expect, it } from "vitest"; import { mode } from "./choice"; it("ok", () => expect(mode()).toBe("new"));\n',
  });
  initAndCommit(root);
  symlinkSync(join(repoRoot, 'packages/sdk/components/node_modules'), join(root, 'node_modules'));

  assert.deepEqual(
    assertProductTargets({ root, pkg: '.', testFiles: ['src/choice.test.ts'], targetFiles: ['src/choice.ts'] }).targets,
    ['src/choice.ts'],
  );
  for (const forbidden of ['src/setup.ts', 'vitest.config.ts']) {
    assert.throws(
      () => assertProductTargets({ root, pkg: '.', testFiles: ['src/choice.test.ts'], targetFiles: [forbidden] }),
      /product code|oracle|제품 코드/i,
      `expected refusal for ${forbidden}`,
    );
  }
  assert.deepEqual(
    assertProductTargets({ root, pkg: '.', testFiles: ['src/choice.test.ts'], targetFiles: ['src/choice.ts'], configFile: 'vitest.alt.config.ts' }).targets,
    ['src/choice.ts'],
  );
  for (const forbidden of ['src/setup.ts', 'vitest.config.ts', 'vitest.alt.config.ts']) {
    assert.throws(
      () => assertProductTargets({ root, pkg: '.', testFiles: ['src/choice.test.ts'], targetFiles: [forbidden], configFile: 'vitest.alt.config.ts' }),
      /product code|oracle|제품 코드/i,
      `expected refusal for ${forbidden}`,
    );
  }
  assert.throws(
    () => discover(root, { tests: [{ file: 'src/choice.test.ts' }], faults: [{ file: 'vitest.config.ts' }], configFiles: { '.': 'vitest.alt.config.ts' } }),
    /제품 코드/,
  );
});

test('pair self-test: product throw hit by both old and new suites reports kept; mismatched throw is unresolved', async (t) => {
  const src = 'export function parse(n: number): number {\n  if (n < 0) return -1;\n  return n;\n}\n';
  const edit = {
    id: 'throw-edit',
    group: 'math',
    file: 'src/math.ts',
    range: { start: { line: 2, column: 14 }, end: { line: 2, column: 23 } },
    original: 'return -1',
    replacement: 'throw new RangeError("neg")',
    kind: 'hand',
  };
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    pkgFiles: { 'src/math.ts': src },
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; import { parse } from "./math"; it("neg", () => expect(parse(-1)).toBe(-1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; import { parse } from "./math"; it("neg", () => expect(parse(-1)).toBe(-1));\n' },
    faultEdits: [edit],
  });
  cloneVitestClosure(root);

  const evidence = await runPairedReplay({ root, baseRef: baseSha, candidateRef: candSha, manifest, newTests, timeoutMs: 20_000 });
  assert.equal(evidence.summary.ok, true);
  assert.equal(evidence.summary.kept, 1);
  assert.equal(evidence.faults[0].verdict, 'kept');
  assert.deepEqual(evidence.faults[0].rounds[0].old.errorNames, ['RangeError']);

  // A different non-assertion error name on new side is NOT accepted as a witness.
  const mismatch = classifyNewOutcome(
    ['src/math.test.ts'],
    {
      exitCode: 1,
      timedOut: false,
      interrupted: false,
      report: failedCaseReport(['src/math.test.ts'], {
        error: { name: 'TypeError', message: 'unrelated', hasExpected: false, hasActual: false, isDeadline: false, isAssertionOrQuery: false },
      }),
    },
    ['RangeError'],
    'mismatch-test',
  );
  assert.equal(mismatch.outcome, 'error');
});

test('pair self-test: C7 removes --accept-hang; shutdown timeout keeps completed loss and fails unclean exit; real hang needs deterministic witness', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });

  // (a) CLI no longer accepts --accept-hang.
  const badFlag = spawnSync(process.execPath, [pairCli, '--accept-hang', 'foo'], { encoding: 'utf8' });
  assert.notEqual(badFlag.status, 0);
  assert.match(badFlag.stderr, /accept-hang/i);

  // (b) Completed candidate survival with outer timeout (shutdown hang) stays clean/lost and fails unclean exit.
  const shutdownHangRunner = async ({ side, files, phase }) => {
    if (phase !== 'fault') return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
    if (side === 'base') return { exitCode: -1, timedOut: true, interrupted: false, report: failedCaseReport(files) };
    return { exitCode: -1, timedOut: true, interrupted: false, report: cleanReport(files) };
  };
  const shutdownEv = await runPairedReplay({ root, baseRef: baseSha, candidateRef: candSha, manifest, newTests, executeRun: shutdownHangRunner });
  assert.equal(shutdownEv.summary.ok, false);
  assert.equal(shutdownEv.summary.lost, 1);
  assert.equal(shutdownEv.faults[0].verdict, 'lost');
  assert.equal(shutdownEv.faults[0].rounds[0].new.outcome, 'clean');
  assert.ok((shutdownEv.summary.uncleanExits ?? 0) > 0, 'shutdown timeout must record unclean exit');
  assert.equal(Object.hasOwn(shutdownEv, 'acceptedHangs'), false);
  assert.equal(Object.hasOwn(shutdownEv.summary, 'acceptedHang'), false);

  // (c) Incomplete timeout yields deadline on both sides -> unresolved (no hang bucket).
  const incompleteHangRunner = async ({ files, phase }) => {
    if (phase === 'fault') return { exitCode: -1, timedOut: true, interrupted: false, report: null };
    return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
  };
  const unres = await runPairedReplay({ root, baseRef: baseSha, candidateRef: candSha, manifest, newTests, executeRun: incompleteHangRunner });
  assert.equal(unres.summary.ok, false);
  assert.equal(unres.summary.unresolved, 1);
  assert.equal(unres.faults[0].verdict, 'unresolved');
  assert.equal(unres.faults[0].rounds[0].old.outcome, 'deadline');
  assert.equal(unres.faults[0].rounds[0].new.outcome, 'deadline');

  // (d) Real hang caught by deterministic assertion witness on new side -> kept!
  const deterministicHangRunner = async ({ side, files, phase }) => {
    if (phase !== 'fault') return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
    if (side === 'base') return { exitCode: -1, timedOut: true, interrupted: false, report: null };
    return { exitCode: 1, timedOut: false, interrupted: false, report: failedCaseReport(files) };
  };
  const kept = await runPairedReplay({ root, baseRef: baseSha, candidateRef: candSha, manifest, newTests, executeRun: deterministicHangRunner });
  assert.equal(kept.summary.ok, true);
  assert.equal(kept.summary.kept, 1);
  assert.equal(kept.faults[0].verdict, 'kept');
});

// ---------------------------------------------------------------------------
// 2. Dirty tree, target digest drift, verdict matrix, Stryker discovery, advisory matrix
// ---------------------------------------------------------------------------
test('pair refuses dirty tree and target digest drift between base and candidate', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });

  writeFiles(root, { 'dirty.txt': 'uncommitted\n' });
  await assert.rejects(
    runPairedReplay({ root, baseRef: baseSha, candidateRef: candSha, manifest, newTests, executeRun: async ({ files }) => ({ exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) }) }),
    /dirty working tree/i,
  );
  rmSync(join(root, 'dirty.txt'));

  // Commit a product edit on candidate -> refused because target differs between trees.
  writeFiles(root, { 'src/math.ts': 'export function isPositive(n: number): boolean {\n  return n >= 1;\n}\n' });
  const driftedCand = initAndCommit(root, 'drift target');
  await assert.rejects(
    runPairedReplay({ root, baseRef: baseSha, candidateRef: driftedCand, manifest, newTests, executeRun: async ({ files }) => ({ exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) }) }),
    /digest mismatch|differs between base and candidate/i,
  );
});

test('verdict table enforces strict rules and gains never offset losses', () => {
  const mkNew = (outcome, caseName = 'case-a') => (outcome === 'witness'
    ? { outcome, witnesses: [{ file: 'a.test.ts', name: caseName }] }
    : { outcome, witnesses: [] });
  const r = (o1, o2, n1, n2, c1 = 'case-a', c2 = 'case-a') => judgeFault([
    { old: { outcome: o1 }, new: mkNew(n1, c1) },
    { old: { outcome: o2 }, new: mkNew(n2, c2) },
  ]);
  assert.deepEqual(r('clean', 'clean', 'clean', 'clean'), { verdict: 'unprotected', gained: false });
  assert.deepEqual(r('clean', 'clean', 'witness', 'witness'), { verdict: 'unprotected', gained: true });
  assert.deepEqual(r('clean', 'clean', 'witness', 'witness', 'case-a', 'case-b'), { verdict: 'unprotected', gained: false });
  assert.deepEqual(r('failed', 'failed', 'witness', 'witness'), { verdict: 'kept', gained: false });
  assert.deepEqual(r('failed', 'failed', 'witness', 'witness', 'case-a', 'case-b'), { verdict: 'unresolved', gained: false });
  assert.deepEqual(r('failed', 'failed', 'clean', 'clean'), { verdict: 'lost', gained: false });
  assert.deepEqual(r('failed', 'clean', 'witness', 'witness'), { verdict: 'unresolved', gained: false });
  assert.deepEqual(r('failed', 'failed', 'witness', 'clean'), { verdict: 'unresolved', gained: false });
  assert.deepEqual(r('failed', 'failed', 'error', 'error'), { verdict: 'unresolved', gained: false });
  assert.deepEqual(r('deadline', 'deadline', 'deadline', 'deadline'), { verdict: 'unresolved', gained: false });
  assert.deepEqual(r('deadline', 'deadline', 'witness', 'witness'), { verdict: 'kept', gained: false });

  // Old side is lenient: suite/hook error still protects.
  const old = classifyOldOutcome(['a.test.ts'], {
    exitCode: 1,
    timedOut: false,
    interrupted: false,
    report: failedCaseReport(['a.test.ts'], { modErrors: [{ name: 'Error', message: 'boom', isDeadline: false }] }),
  }, 'old-lenient');
  assert.equal(old.outcome, 'failed');
  assert.deepEqual(old.errorNames, []); // Hook/suite error name is not forwarded as an allowed new-side error name.
});

test('manifest generator skips unparsable mutants and validates exact ranges', () => {
  const src = 'const a = x ?? y;\nconst b = 0;\n';
  const { faults, skippedUnparsable } = generateFaultsForSource('src/a.ts', src, { group: 'g', classes: ['nullish-to-or', 'int-plus-one'] });
  assert.ok(faults.length >= 2);
  for (const fault of faults) {
    const mutated = applyEdit(src, fault);
    assert.equal(checkMutantParses('src/a.ts', mutated).ok, true);
  }
  assert.equal(skippedUnparsable.length, 0);

  const mixed = 'const c = a || b ?? d;\n';
  assert.equal(checkMutantParses('src/c.ts', mixed).ok, false);
  const [s, e] = rangeToOffsets(src, { start: { line: 2, column: 11 }, end: { line: 2, column: 12 } });
  assert.equal(src.slice(s, e), '0');
});

test('Stryker discovery includes static mutants, keeps killed + hit-limit edits only, and excludes oracle files', async (t) => {
  assert.equal(isHitLimitReason('Hit limit reached (3701/3700)'), true);
  assert.equal(isHitLimitReason('Hit limit reached (10/10)'), false);
  assert.equal(isHitLimitReason('Timed out after 8000ms'), false);

  const source = 'export const fn = (n: number) => n < 0;\n';
  const converted = mutantsToEdits({
    files: {
      'src/a.ts': {
        source,
        mutants: [
          { mutatorName: 'EqualityOperator', replacement: '<=', status: 'Killed', statusReason: 'AssertionError', location: { start: { line: 1, column: 36 }, end: { line: 1, column: 37 } } },
          { mutatorName: 'ConditionalExpression', replacement: 'true', status: 'Timeout', statusReason: 'Hit limit reached (501/500)', location: { start: { line: 1, column: 34 }, end: { line: 1, column: 39 } } },
          { mutatorName: 'ConditionalExpression', replacement: 'false', status: 'Timeout', statusReason: 'Timeout', location: { start: { line: 1, column: 34 }, end: { line: 1, column: 39 } } },
          { mutatorName: 'EqualityOperator', replacement: '>', status: 'Survived', location: { start: { line: 1, column: 36 }, end: { line: 1, column: 37 } } },
        ],
      },
    },
  }, { group: 'g' });
  assert.equal(converted.edits.length, 2);
  assert.equal(applyEdit(source, converted.edits[0]), 'export const fn = (n: number) => n <= 0;\n');
  assert.equal(applyEdit(source, converted.edits[1]), 'export const fn = (n: number) => true;\n');

  // Verify vitest.k11.config.ts inherited setup is refused as sole mutation target.
  assert.throws(
    () => selectStrykerTargets({
      root: repoRoot,
      pkg: 'packages/sdk/components',
      testFiles: ['src/__tests__/HierarchyNav.test.tsx'],
      configFile: 'vitest.k11.config.ts',
      mutate: ['src/test-setup.ts'],
    }),
    /No product files remain to mutate/,
  );

  // Verify discoverStrykerFaults sets ignoreStatic: false and cleans up sandbox.
  let seenConfig = null;
  let seenSandbox = null;
  const dir = makeTempDir(t, 'stryker-disc-');
  const { manifest, added } = await discoverStrykerFaults({
    root: repoRoot,
    pkg: 'packages/sdk/kernel',
    group: 'probe',
    testFiles: [firstNodeTestFile('packages/sdk/kernel')],
    mutate: ['src/**/*.ts'],
    executeRunner: async ({ config, reportFile, sandboxDir }) => {
      seenConfig = config;
      seenSandbox = sandboxDir;
      const targetFile = config.mutate[0];
      writeFileSync(reportFile, JSON.stringify({
        files: {
          [targetFile]: {
            source,
            mutants: [{
              mutatorName: 'EqualityOperator',
              replacement: '<=',
              status: 'Killed',
              statusReason: 'AssertionError',
              location: { start: { line: 1, column: 36 }, end: { line: 1, column: 37 } },
            }],
          },
        },
      }));
      return { code: 0, signal: null, stdout: '', stderr: '' };
    },
  });
  void dir;
  assert.equal(STRYKER_VERSION, '10.1.1');
  assert.equal(seenConfig.ignoreStatic, false);
  assert.equal(added, 1);
  assert.equal(manifest.faults.length, 1);
  assert.equal(existsSync(seenSandbox), false);
});

test('C9: Stryker sandbox sits at the target package depth so depth-2 and depth-3 split configs load', async () => {
  const cases = [
    {
      pkg: 'platform/admin',
      testFiles: [firstNodeTestFile('platform/admin')],
      mutate: ['src/**/*.ts'],
      expectedDepth: 2,
    },
    {
      pkg: 'packages/sdk/kernel',
      testFiles: [firstNodeTestFile('packages/sdk/kernel')],
      mutate: ['src/**/*.ts'],
      expectedDepth: 3,
    },
  ];
  for (const item of cases) {
    const pkgDir = join(repoRoot, item.pkg);
    const realConfig = readFileSync(join(pkgDir, 'vitest.config.ts'), 'utf8');
    let tempDirName = null;
    let configLoaded = false;
    await discoverStrykerFaults({
      root: repoRoot,
      pkg: item.pkg,
      group: 'c9-depth-probe',
      testFiles: item.testFiles,
      mutate: item.mutate,
      executeRunner: async ({ config }) => {
        tempDirName = config.tempDirName;
        const probeDir = mkdtempSync(join(tempDirName, 'sandbox-'));
        try {
          const probeRel = probeDir.slice(realpathSync(repoRoot).length + 1).replaceAll('\\', '/');
          const ignoreCheck = spawnSync('git', ['check-ignore', '-q', probeRel], { cwd: repoRoot });
          assert.equal(ignoreCheck.status, 0, `sandbox path ${probeRel} must be gitignored`);
          symlinkSync(join(pkgDir, 'node_modules'), join(probeDir, 'node_modules'), 'dir');
          const cfgPath = join(probeDir, 'vitest.config.ts');
          writeFileSync(cfgPath, realConfig);
          const loaded = await import(pathToFileURL(cfgPath).href);
          assert.ok(Array.isArray(loaded.default?.test?.projects), `expected projects array for ${item.pkg}`);
          const depth = probeRel.split('/').length;
          assert.equal(depth, item.expectedDepth, `expected sandbox depth ${item.expectedDepth} for ${item.pkg}, got ${depth} (${probeRel})`);
          configLoaded = true;
        } finally {
          rmSync(probeDir, { recursive: true, force: true });
        }
        return { code: 1, signal: null, stdout: '', stderr: 'C9_PROBE_DONE' };
      },
    }).catch((err) => {
      if (!String(err?.message).includes('C9_PROBE_DONE')) throw err;
    });
    assert.ok(tempDirName, `expected tempDirName for ${item.pkg}`);
    assert.equal(configLoaded, true, `expected config load probe to complete for ${item.pkg}`);
  }
});

test('advisory matrix reads paired evidence and CLI usage prints cleanly', (t) => {
  const evidence = {
    schema: FAULT_PAIR_SCHEMA,
    faults: [
      {
        id: 'f1',
        rounds: [
          { old: { witnesses: [{ file: 'a.test.ts', name: 't1' }, { file: 'a.test.ts', name: 't2' }] }, new: { witnesses: [{ file: 'a.test.ts', name: 't1' }] } },
          { old: { witnesses: [{ file: 'a.test.ts', name: 't1' }, { file: 'a.test.ts', name: 't2' }] }, new: { witnesses: [{ file: 'a.test.ts', name: 't1' }] } },
        ],
      },
      {
        id: 'f2',
        rounds: [
          { old: { witnesses: [{ file: 'a.test.ts', name: 't1' }] }, new: { witnesses: [{ file: 'a.test.ts', name: 't1' }] } },
          { old: { witnesses: [{ file: 'a.test.ts', name: 't1' }] }, new: { witnesses: [{ file: 'a.test.ts', name: 't1' }] } },
        ],
      },
    ],
  };
  const matrix = buildAdvisoryMatrix(evidence, { side: 'base' });
  assert.equal(matrix.advisory, true);
  assert.equal(matrix.summary.caught, 2);
  assert.equal(matrix.summary.minCases, 1);
  assert.deepEqual(matrix.keep.cases, [{ file: 'a.test.ts', name: 't1' }]);
  assert.deepEqual(greedyCover(new Set(['a', 'b']), new Map([['k1', new Set(['a', 'b'])], ['k2', new Set(['a'])]])), ['k1']);

  const dir = makeTempDir(t, 'matrix-cli-');
  const evPath = join(dir, 'pair.json');
  writeFileSync(evPath, JSON.stringify(evidence));
  const res = spawnSync(process.execPath, [matrixCli, '--evidence', evPath], { encoding: 'utf8' });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /advisory matrix \(base\)/);

  const pairUsage = spawnSync(process.execPath, [pairCli], { encoding: 'utf8' });
  assert.notEqual(pairUsage.status, 0);
  assert.match(pairUsage.stderr, /Usage: node tooling\/scripts\/test-faults-pair\.mjs/);
});

// ---------------------------------------------------------------------------
// 3. Review fixes C1–C6, C8 regressions
// ---------------------------------------------------------------------------
test('C1: base must equal manifest baseCommit (no re-stamp on append, Stryker checks HEAD) and self-pair is refused', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });
  const okRunner = async ({ files }) => ({ exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) });

  // Moved base ref (points to candidate instead of manifest.baseCommit).
  await assert.rejects(
    runPairedReplay({ root, baseRef: candSha, candidateRef: candSha, manifest, newTests, executeRun: okRunner }),
    /baseCommit|self-pair|same commit/i,
  );
  // Base ref != manifest.baseCommit even when candidate differs.
  writeFiles(root, { 'notes.txt': 'third commit\n' });
  const thirdSha = initAndCommit(root, 'third');
  await assert.rejects(
    runPairedReplay({ root, baseRef: candSha, candidateRef: thirdSha, manifest, newTests, executeRun: okRunner }),
    /baseCommit/i,
  );
  // Self-pair even when base equals manifest.baseCommit.
  await assert.rejects(
    runPairedReplay({ root, baseRef: baseSha, candidateRef: baseSha, manifest, newTests, executeRun: okRunner }),
    /self-pair|same commit|identical/i,
  );
  // Missing baseCommit refused.
  const { baseCommit: _omit, ...noBase } = manifest;
  await assert.rejects(
    runPairedReplay({ root, baseRef: baseSha, candidateRef: candSha, manifest: noBase, newTests, executeRun: okRunner }),
    /baseCommit/i,
  );
  // Append refuses different baseCommit and never re-stamps.
  assert.throws(
    () => buildManifest({
      root, pkg: '.', group: 'math2', tests: ['src/math.test.ts'], files: ['src/math.ts'],
      classes: ['int-minus-one'], baseManifest: manifest, baseCommit: candSha,
    }),
    /baseCommit/i,
  );
  // Stryker discovery refuses a HEAD that differs from manifest.baseCommit.
  await assert.rejects(
    discoverStrykerFaults({
      root, pkg: '.', group: 'math', testFiles: ['src/math.test.ts'], mutate: ['src/math.ts'], manifest,
      executeRunner: async () => ({ code: 0, signal: null, stdout: '', stderr: '' }),
    }),
    /baseCommit/i,
  );
});

test('C2: CLI validates inputs and --out before writing, refuses tracked/aliased --out, removes nothing up front, writes atomically', (t) => {
  const { root, manifest } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });
  const trackedLock = join(root, 'pnpm-lock.yaml');
  const origLock = readFileSync(trackedLock, 'utf8');
  const bad = spawnSync(process.execPath, [pairCli, '--out', trackedLock], { encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
  assert.equal(readFileSync(trackedLock, 'utf8'), origLock, 'tracked file must not be deleted on CLI error');

  const dir = makeTempDir(t, 'c2-out-');
  const existingUntracked = join(dir, 'keep.json');
  writeFileSync(existingUntracked, '{"keep":true}\n');
  const badUntracked = spawnSync(process.execPath, [pairCli, '--out', existingUntracked], { encoding: 'utf8' });
  assert.notEqual(badUntracked.status, 0);
  assert.equal(readFileSync(existingUntracked, 'utf8'), '{"keep":true}\n', 'existing untracked --out must not be removed up front');

  const manifestPath = join(dir, 'manifest.json');
  const newTestsPath = join(dir, 'new-tests.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  writeFileSync(newTestsPath, JSON.stringify({ math: ['src/math.test.ts'] }));
  const alias = spawnSync(process.execPath, [
    pairCli, '--root', root, '--base', manifest.baseCommit, '--candidate', 'HEAD',
    '--manifest', manifestPath, '--new-tests', newTestsPath, '--out', manifestPath,
  ], { encoding: 'utf8' });
  assert.notEqual(alias.status, 0);
  assert.match(alias.stderr, /input|alias|same path/i);
  assert.equal(JSON.parse(readFileSync(manifestPath, 'utf8')).schema, FAULT_MANIFEST_SCHEMA);

  const trackedOut = spawnSync(process.execPath, [
    pairCli, '--root', root, '--base', manifest.baseCommit, '--candidate', 'HEAD',
    '--manifest', manifestPath, '--new-tests', newTestsPath, '--out', trackedLock,
  ], { encoding: 'utf8' });
  assert.notEqual(trackedOut.status, 0);
  assert.match(trackedOut.stderr, /tracked|untracked/i);
  assert.equal(readFileSync(trackedLock, 'utf8'), origLock);
});

test('C3: cleanup never prunes unrelated worktrees, registers ownership before add, reports failed removal', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });
  // Create a stale unrelated worktree registration.
  const otherWt = join(makeTempDir(t, 'stale-wt-'), 'other');
  gitCmd(root, 'worktree', 'add', '--detach', otherWt, baseSha);
  rmSync(otherWt, { recursive: true, force: true });
  const beforeList = gitCmd(root, 'worktree', 'list', '--porcelain');
  assert.match(beforeList, /prunable/);

  await runPairedReplay({
    root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
    executeRun: async ({ files }) => ({ exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) }),
  });
  const afterList = gitCmd(root, 'worktree', 'list', '--porcelain');
  assert.equal(afterList, beforeList, 'unrelated stale worktree metadata must not be pruned');

  // Inject interruption during add and verify remove is still attempted for that owned path.
  const gitCalls = [];
  await assert.rejects(
    runPairedReplay({
      root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
      executeRun: async ({ files }) => ({ exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) }),
      gitWorktree: async (args) => {
        gitCalls.push(args);
        if (args[0] === 'add') return { code: -1, signal: 'SIGTERM', timedOut: false, stderr: 'interrupted add' };
        return { code: 0, signal: null, timedOut: false, stderr: '' };
      },
    }),
    /add|interrupt/i,
  );
  assert.ok(gitCalls.some((a) => a[0] === 'prune') === false, 'must never call git worktree prune');
  assert.ok(gitCalls.some((a) => a[0] === 'remove'), 'must attempt remove on path owned before interrupted add');

  // Inject a failed remove on a real registered worktree -> must reject.
  await assert.rejects(
    runPairedReplay({
      root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
      executeRun: async ({ files }) => ({ exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) }),
      gitWorktree: async (args, cwd, runDefault) => {
        if (args[0] === 'remove') return { code: 1, signal: null, timedOut: false, stderr: 'EPERM remove' };
        return runDefault(args, cwd);
      },
    }),
    /remove|cleanup/i,
  );
});

test('C4: differing lockfiles record both digests, differing Vitest versions are refused, install failure fails', async (t) => {
  const root = makeTempDir(t, 'c4-lock-');
  writeFiles(root, {
    '.gitignore': 'node_modules\n',
    'package.json': JSON.stringify({ name: 'fixture', private: true, type: 'module', scripts: { test: 'vitest run' } }),
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\npackages: { a: 1 }\n',
    'src/math.ts': 'export function isPositive(n: number): boolean {\n  return n > 0;\n}\n',
    'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n',
  });
  const baseSha = initAndCommit(root, 'base');
  const manifest = buildManifest({
    root, pkg: '.', group: 'math', tests: ['src/math.test.ts'], files: ['src/math.ts'],
    classes: ['int-minus-one'], baseCommit: baseSha,
  }).manifest;
  writeFiles(root, { 'pnpm-lock.yaml': 'lockfileVersion: 9.0\npackages: { a: 2 }\n' });
  const candSha = initAndCommit(root, 'cand-lock');
  const newTests = { math: ['src/math.test.ts'] };

  // Differing lockfiles are accepted and both digests recorded.
  const ev = await runPairedReplay({
    root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
    executeRun: async ({ files }) => ({ exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) }),
  });
  assert.ok(ev.lockfileDigests, 'must record lockfileDigests for both sides');
  assert.notEqual(ev.lockfileDigests.base, ev.lockfileDigests.candidate);

  // Differing Vitest versions refused.
  await assert.rejects(
    runPairedReplay({
      root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
      executeRun: async ({ side, files }) => ({
        exitCode: 0,
        timedOut: false,
        interrupted: false,
        report: cleanReport(files, { vitestVersion: side === 'base' ? '5.1.2' : '5.2.0' }),
      }),
    }),
    /vitest version/i,
  );

  // Failed pnpm install exit status is checked (never silently ignored).
  const fakeBin = makeTempDir(t, 'c4-fake-bin-');
  const fakePnpm = join(fakeBin, 'pnpm');
  writeFileSync(fakePnpm, '#!/bin/sh\necho "offline lockfile error" >&2\nexit 17\n', { mode: 0o755 });
  const prevPath = process.env.PATH;
  process.env.PATH = `${fakeBin}:${prevPath}`;
  try {
    await assert.rejects(
      populateWorktreeDeps(root, root, '0'.repeat(64), () => {}),
      /pnpm install --frozen-lockfile failed.*exit 17/i,
    );
  } finally {
    process.env.PATH = prevPath;
  }
});

test('C5: test script preSteps run in each worktree with the active fault applied', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    extraIgnore: 'node_modules\ngenerated\n',
    pkgFiles: {
      'package.json': JSON.stringify({
        name: 'fixture',
        private: true,
        type: 'module',
        scripts: { test: 'node scripts/gen.mjs && vitest run' },
      }),
      'scripts/gen.mjs': [
        'import { mkdirSync, readFileSync, writeFileSync } from "node:fs";',
        'mkdirSync("generated", { recursive: true });',
        'writeFileSync("generated/math.ts", readFileSync("src/math.ts", "utf8"));',
      ].join('\n') + '\n',
      'src/math.ts': 'export function isPositive(n: number): boolean {\n  return n > 0;\n}\n',
    },
    baseTests: {
      'src/math.test.ts': [
        'import { expect, it } from "vitest";',
        'import { isPositive } from "../generated/math";',
        'it("zero", () => expect(isPositive(0)).toBe(false));',
        'it("two", () => expect(isPositive(2)).toBe(true));',
      ].join('\n') + '\n',
    },
    candTests: {
      'src/math.test.ts': [
        'import { expect, it } from "vitest";',
        'import { isPositive } from "../generated/math";',
        'it("two", () => expect(isPositive(2)).toBe(true));',
      ].join('\n') + '\n',
    },
  });
  cloneVitestClosure(root);

  const ev = await runPairedReplay({ root, baseRef: baseSha, candidateRef: candSha, manifest, newTests, timeoutMs: 20_000 });
  assert.equal(ev.summary.ok, false);
  assert.equal(ev.summary.lost, 1);
  assert.equal(ev.faults[0].verdict, 'lost');
});

test('C6: refuses misnamed file not collected by normal suite and identifies test.projects by (project, file, case)', async (t) => {
  // (a) Misnamed file `src/math.cases.ts` is NOT collected by normal `vitest run`.
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: {
      'src/math.test.ts': 'import { expect, it } from "vitest"; import { isPositive } from "./math"; it("zero", () => expect(isPositive(0)).toBe(false));\n',
    },
    candTests: {
      'src/math.cases.ts': 'import { expect, it } from "vitest"; import { isPositive } from "./math"; it("zero", () => expect(isPositive(0)).toBe(false));\n',
    },
  });
  cloneVitestClosure(root);
  await assert.rejects(
    runPairedReplay({ root, baseRef: baseSha, candidateRef: candSha, manifest, newTests, timeoutMs: 20_000 }),
    /missing requested test file|not collected/i,
  );

  // (b) Package with test.projects (`node` and `jsdom`) runs a single file natively and keeps (project, file, case).
  const projRoot = makeTempDir(t, 'c6-projects-');
  writeFiles(projRoot, {
    '.gitignore': 'node_modules\n',
    'package.json': JSON.stringify({ name: 'proj-fixture', private: true, type: 'module', scripts: { test: 'vitest run' } }),
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    'vitest.config.ts': [
      'import { defineConfig } from "vitest/config";',
      'export default defineConfig({ test: { projects: [',
      '  { test: { name: "node", environment: "node", include: ["src/**/*.node.test.ts"] } },',
      '  { test: { name: "jsdom", environment: "node", exclude: ["**/*.node.test.ts", "**/node_modules/**"] } },',
      '] } });',
    ].join('\n') + '\n',
    'src/math.ts': 'export function isPositive(n: number): boolean {\n  return n > 0;\n}\n',
    'src/math.node.test.ts': 'import { expect, it } from "vitest"; import { isPositive } from "./math"; it("zero", () => expect(isPositive(0)).toBe(false));\n',
    'src/other.test.ts': 'import { expect, it } from "vitest"; it("other", () => expect(1).toBe(1));\n',
  });
  const pBase = initAndCommit(projRoot, 'base');
  cloneVitestClosure(projRoot);
  const pManifest = buildManifest({
    root: projRoot, pkg: '.', group: 'math', tests: ['src/math.node.test.ts'], files: ['src/math.ts'],
    classes: ['int-minus-one'], baseCommit: pBase,
  }).manifest;
  writeFiles(projRoot, {
    'src/math.node.test.ts': 'import { expect, it } from "vitest"; it("noop", () => expect(1).toBe(1));\n',
  });
  const pCand = initAndCommit(projRoot, 'cand');

  const projEv = await runPairedReplay({
    root: projRoot, baseRef: pBase, candidateRef: pCand, manifest: pManifest,
    newTests: { math: ['src/math.node.test.ts'] }, timeoutMs: 20_000,
  });
  assert.equal(projEv.summary.lost, 1);
  assert.deepEqual(projEv.groups[0].baseSpecs, [{ project: 'node', file: 'src/math.node.test.ts' }]);
  assert.equal(projEv.faults[0].rounds[0].old.witnesses[0].project, 'node');
  assert.equal(extractConfigFlag(' --config vitest.alt.config.ts'), 'vitest.alt.config.ts');
  assert.throws(() => extractConfigFlag(' -c=x'), /unsupported|-c=/i);
  assert.equal(extractConfigFlag(' --config=vitest.alt.config.ts'), 'vitest.alt.config.ts');
});

test('C8: new-first skips old side for consistent assertion/query witnesses, runs old for thrown-error witness, supports --jobs N', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });

  // (a) Consistent assertion witness on new side skips old side fault runs.
  const calls = [];
  const evSkip = await runPairedReplay({
    root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
    executeRun: async ({ side, files, phase }) => {
      calls.push(`${side}:${phase}`);
      if (phase === 'fault' && side === 'candidate') return { exitCode: 1, timedOut: false, interrupted: false, report: failedCaseReport(files) };
      return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
    },
  });
  assert.equal(evSkip.summary.ok, true);
  assert.equal(evSkip.summary.kept, 1);
  assert.equal(evSkip.faults[0].verdict, 'kept');
  assert.equal(calls.some((c) => c === 'base:fault'), false, 'old side must be skipped when new has consistent assertion witness');

  // (b) Thrown-error witness (non-assertion) MUST run old side in both rounds to match error name.
  const throwCalls = [];
  const evThrow = await runPairedReplay({
    root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
    executeRun: async ({ side, files, phase }) => {
      throwCalls.push(`${side}:${phase}`);
      if (phase === 'fault') {
        return {
          exitCode: 1,
          timedOut: false,
          interrupted: false,
          report: failedCaseReport(files, {
            error: { name: 'RangeError', message: 'boom', hasExpected: false, hasActual: false, isDeadline: false, isAssertionOrQuery: false },
          }),
        };
      }
      return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
    },
  });
  assert.equal(evThrow.summary.kept, 1);
  assert.equal(throwCalls.filter((c) => c === 'base:fault').length, 2, 'old side must run in both rounds for thrown-error witness');

  // (c) --jobs 2 runs cleanly with isolated worktrees and leaves none behind.
  const evJobs = await runPairedReplay({
    root, baseRef: baseSha, candidateRef: candSha, manifest, newTests, jobs: 2,
    executeRun: async ({ side, files, phase }) => {
      if (phase === 'fault' && side === 'candidate') return { exitCode: 1, timedOut: false, interrupted: false, report: failedCaseReport(files) };
      return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
    },
  });
  assert.equal(evJobs.summary.kept, 1);
  assert.equal(gitCmd(root, 'worktree', 'list').split('\n').length, 1);
});

// ---------------------------------------------------------------------------
// 4. 0Y red-first regressions (C8, C3, C6, C9)
// ---------------------------------------------------------------------------
test('C8 (0Y): disjoint witness sets across rounds with >=2 faults and --jobs 2 run old side and report unresolved', async (t) => {
  const src = 'export function isPositive(n: number): boolean {\n  const a = 0;\n  const b = 1;\n  return n > a && n < b + 10;\n}\n';
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    pkgFiles: { 'src/math.ts': src },
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });
  assert.ok(manifest.faults.length >= 2, 'fixture needs at least 2 faults to allocate 2 candidate slots');
  const twoFaults = manifest.faults.slice(0, 2);
  const twoManifest = { ...manifest, faults: twoFaults };

  const baseFaultCalls = [];
  const candCounts = new Map();
  const ev = await runPairedReplay({
    root, baseRef: baseSha, candidateRef: candSha, manifest: twoManifest, newTests, jobs: 2,
    executeRun: async ({ side, files, phase, faultId }) => {
      if (phase !== 'fault') return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
      if (side === 'base') {
        baseFaultCalls.push(faultId);
        return { exitCode: 1, timedOut: false, interrupted: false, report: failedCaseReport(files, { name: 'old-catcher' }) };
      }
      const n = (candCounts.get(faultId) ?? 0) + 1;
      candCounts.set(faultId, n);
      return {
        exitCode: 1,
        timedOut: false,
        interrupted: false,
        report: failedCaseReport(files, { name: n === 1 ? 'case-alpha' : 'case-beta' }),
      };
    },
  });
  assert.equal(baseFaultCalls.length, 4, 'disjoint witnesses must run old side for both faults in both rounds');
  assert.equal(ev.summary.kept, 0);
  assert.equal(ev.summary.unresolved, 2);
  assert.equal(ev.summary.ok, false);
  assert.ok(ev.faults.every((f) => f.oldSkipped === false && f.verdict === 'unresolved'));
});

test('C8 (0Y): unhandled rejection or other outside error beside an assertion contributes no witness', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });

  // (a) Unhandled rejection alongside an AssertionError test-body failure.
  const withUnhandled = {
    ...failedCaseReport(['src/math.test.ts']),
    unhandledErrors: [{ name: 'TypeError', message: 'unhandled rejection', isDeadline: false }],
  };
  const clsUnhandled = classifyNewOutcome(['src/math.test.ts'], { exitCode: 1, timedOut: false, interrupted: false, report: withUnhandled }, [], 'unhandled');
  assert.equal(clsUnhandled.outcome, 'error');
  assert.equal(clsUnhandled.witnesses.length, 0);

  // (b) Module-level failed hook alongside a passing-hooks assertion failure.
  const withModHookFail = failedCaseReport(['src/math.test.ts']);
  withModHookFail.modules[0].hooks = { afterAll: 'fail' };
  const clsModHook = classifyNewOutcome(['src/math.test.ts'], { exitCode: 1, timedOut: false, interrupted: false, report: withModHookFail }, [], 'mod-hook');
  assert.equal(clsModHook.outcome, 'error');
  assert.equal(clsModHook.witnesses.length, 0);

  // (c) Sibling test case hook failure invalidates the whole round.
  const withSiblingHook = failedCaseReport(['src/math.test.ts']);
  withSiblingHook.modules[0].cases.push({
    name: 'sibling', line: 9, state: 'passed', hooks: { afterEach: 'fail' },
    ancestorHooksPassed: true, ancestorErrorsCount: 0, errors: [],
  });
  const clsSibling = classifyNewOutcome(['src/math.test.ts'], { exitCode: 1, timedOut: false, interrupted: false, report: withSiblingHook }, [], 'sibling-hook');
  assert.equal(clsSibling.outcome, 'error');
  assert.equal(clsSibling.witnesses.length, 0);

  // (d) Mixed AssertionError + unrelated TypeError inside the same failed case is not a witness.
  const mixedCase = failedCaseReport(['src/math.test.ts']);
  mixedCase.modules[0].cases[0].errors.push({ name: 'TypeError', message: 'unrelated', hasExpected: false, hasActual: false, isDeadline: false, isAssertionOrQuery: false });
  const clsMixed = classifyNewOutcome(['src/math.test.ts'], { exitCode: 1, timedOut: false, interrupted: false, report: mixedCase }, [], 'mixed-case');
  assert.equal(clsMixed.outcome, 'error');
  assert.equal(clsMixed.witnesses.length, 0);

  // (e) End-to-end replay never skips old and returns unresolved.
  let baseFaultRuns = 0;
  const ev = await runPairedReplay({
    root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
    executeRun: async ({ side, files, phase }) => {
      if (phase !== 'fault') return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
      if (side === 'base') {
        baseFaultRuns += 1;
        return { exitCode: 1, timedOut: false, interrupted: false, report: failedCaseReport(files) };
      }
      return {
        exitCode: 1,
        timedOut: false,
        interrupted: false,
        report: {
          ...failedCaseReport(files),
          unhandledErrors: [{ name: 'TypeError', message: 'unhandled boom', isDeadline: false }],
        },
      };
    },
  });
  assert.equal(baseFaultRuns, 2);
  assert.equal(ev.summary.kept, 0);
  assert.equal(ev.summary.unresolved, 1);
  assert.equal(ev.summary.ok, false);
});

test('C8 (0Y): fully skipped group still runs base preparation and clean control, failing when base control fails', async (t) => {
  // (a) Injected runner: failing base pre-control rejects even when every fault skips old.
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });
  const basePhases = [];
  await assert.rejects(
    runPairedReplay({
      root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
      executeRun: async ({ side, files, phase }) => {
        if (side === 'base') {
          basePhases.push(phase);
          if (phase === 'pre-control') {
            return { exitCode: 1, timedOut: false, interrupted: false, report: failedCaseReport(files) };
          }
        }
        if (phase === 'fault' && side === 'candidate') {
          return { exitCode: 1, timedOut: false, interrupted: false, report: failedCaseReport(files) };
        }
        return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
      },
    }),
    /clean control failed/i,
  );
  assert.ok(basePhases.includes('pre-control'), 'fully skipped group must run base pre-control');

  // (b) Real Vitest: failing base preStep rejects even when candidate has a consistent assertion witness.
  const real = createFixtureRepo(t, {
    pkgFiles: {
      'package.json': JSON.stringify({
        name: 'fixture',
        private: true,
        type: 'module',
        scripts: { test: 'node scripts/prep.mjs && vitest run' },
      }),
      'scripts/prep.mjs': 'process.exit(1);\n',
    },
    baseTests: {
      'src/math.test.ts': 'import { expect, it } from "vitest"; import { isPositive } from "./math"; it("zero", () => expect(isPositive(0)).toBe(false));\n',
    },
    candTests: {
      'src/math.test.ts': 'import { expect, it } from "vitest"; import { isPositive } from "./math"; it("zero", () => expect(isPositive(0)).toBe(false));\n',
    },
  });
  // Make candidate prep pass while base prep fails.
  writeFiles(real.root, { 'scripts/prep.mjs': 'process.exit(0);\n' });
  const realCand = initAndCommit(real.root, 'cand prep ok');
  cloneVitestClosure(real.root);
  await assert.rejects(
    runPairedReplay({ root: real.root, baseRef: real.baseSha, candidateRef: realCand, manifest: real.manifest, newTests: real.newTests, timeoutMs: 20_000 }),
    /base test preparation failed/i,
  );
});

test('C8 (0Y): duplicate (project, file, name) case ids are refused', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });
  await assert.rejects(
    runPairedReplay({
      root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
      executeRun: async ({ files, phase }) => {
        if (phase !== 'fault') return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
        const dup = failedCaseReport(files, { name: 'same name' });
        dup.modules[0].cases.push({ ...dup.modules[0].cases[0] });
        return { exitCode: 1, timedOut: false, interrupted: false, report: dup };
      },
    }),
    /duplicate.*case/i,
  );
});

test('C8 (0Y): expired findBy/waitFor query or assertion error stays a witness when same case fails in both rounds', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });
  const ev = await runPairedReplay({
    root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
    executeRun: async ({ side, files, phase }) => {
      if (phase === 'fault' && side === 'candidate') {
        return {
          exitCode: 1,
          timedOut: false,
          interrupted: false,
          report: failedCaseReport(files, {
            name: 'waits for badge',
            error: {
              name: 'TestingLibraryElementError',
              message: 'Unable to find an element with the text: Ready',
              hasExpected: false,
              hasActual: false,
              hasMatcherResult: false,
              isDeadline: false,
              isAssertionOrQuery: true,
            },
          }),
        };
      }
      return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
    },
  });
  assert.equal(ev.summary.ok, true);
  assert.equal(ev.summary.kept, 1);
  assert.equal(ev.faults[0].oldSkipped, true);
});

test('C3 (0Y): held sibling job prevents worktree removal while running and leaves unrelated worktree untouched', async (t) => {
  const src = 'export function isPositive(n: number): boolean {\n  const a = 0;\n  const b = 1;\n  const c = 2;\n  return n > a && n < b + c;\n}\n';
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    pkgFiles: { 'src/math.ts': src },
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });
  assert.ok(manifest.faults.length >= 3, 'need at least 3 faults so sibling would otherwise start more work');
  const unrelatedWt = join(makeTempDir(t, 'unrelated-wt-'), 'keep');
  gitCmd(root, 'worktree', 'add', '--detach', unrelatedWt, baseSha);
  const beforeUnrelated = gitCmd(root, 'worktree', 'list', '--porcelain');

  let releaseSibling;
  let resolveEntered;
  const enteredPromise = new Promise((res) => { resolveEntered = res; });
  const siblingGate = new Promise((res) => { releaseSibling = res; });

  let siblingActive = false;
  let siblingCalls = 0;
  let siblingRestoredBeforeRemove = null;
  let removeCalledWhileSiblingActive = false;
  let siblingTree = null;

  const replayPromise = runPairedReplay({
    root, baseRef: baseSha, candidateRef: candSha, manifest, newTests, jobs: 2,
    executeRun: async ({ side, files, phase, tree }) => {
      if (side === 'candidate' && tree.endsWith('candidate-1')) {
        if (phase === 'pre-control') return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
        siblingCalls += 1;
        siblingTree = tree;
        siblingActive = true;
        resolveEntered();
        await siblingGate;
        siblingActive = false;
        return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
      }
      if (side === 'candidate' && tree.endsWith('candidate-0') && phase === 'pre-control') {
        await enteredPromise;
        return { exitCode: 1, timedOut: false, interrupted: false, report: failedCaseReport(files) };
      }
      return { exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) };
    },
    gitWorktree: async (args, cwd, runDefault) => {
      if (args[0] === 'remove') {
        if (siblingActive) removeCalledWhileSiblingActive = true;
        if (siblingTree && args.includes(siblingTree) && existsSync(join(siblingTree, 'src/math.ts'))) {
          siblingRestoredBeforeRemove = readFileSync(join(siblingTree, 'src/math.ts'), 'utf8') === src;
        }
      }
      return runDefault(args, cwd);
    },
  });

  const settledReplay = replayPromise.then(
    () => ({ ok: true, error: null }),
    (error) => ({ ok: false, error }),
  );

  await enteredPromise;
  // Give the event loop a chance to reject slot 0 and prematurely enter cleanup if buggy.
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(removeCalledWhileSiblingActive, false, 'worktree removal must wait for held sibling job');
  releaseSibling();

  const outcome = await settledReplay;
  assert.equal(outcome.ok, false);
  assert.match(String(outcome.error), /clean control failed/i);
  assert.equal(removeCalledWhileSiblingActive, false, 'worktree removal must never run while sibling is active');
  assert.equal(siblingCalls, 1, 'cancelled sibling must not start additional fault work');
  assert.equal(siblingRestoredBeforeRemove, true, 'sibling target file must be restored before worktree removal');
  assert.equal(gitCmd(root, 'worktree', 'list', '--porcelain'), beforeUnrelated, 'unrelated worktree registration must be untouched');
});

test('C3 (0Y): interrupt latched during cleanup rejects and cleanup child survives the signal', async (t) => {
  const { root, baseSha, candSha, manifest, newTests } = createFixtureRepo(t, {
    baseTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
    candTests: { 'src/math.test.ts': 'import { expect, it } from "vitest"; it("ok", () => expect(1).toBe(1));\n' },
  });
  let cleanupResult = null;
  await assert.rejects(
    runPairedReplay({
      root, baseRef: baseSha, candidateRef: candSha, manifest, newTests,
      executeRun: async ({ files }) => ({ exitCode: 0, timedOut: false, interrupted: false, report: cleanReport(files) }),
      gitWorktree: async (args, cwd, runDefault) => {
        if (args[0] === 'remove') {
          const p = runDefault(args, cwd);
          process.emit('SIGINT', 'SIGINT');
          cleanupResult = await p;
          return cleanupResult;
        }
        return runDefault(args, cwd);
      },
    }),
    /interrupt/i,
  );
  assert.ok(cleanupResult && cleanupResult.code === 0 && !cleanupResult.signal, 'cleanup child must survive the signal that triggered cleanup');
  assert.equal(gitCmd(root, 'worktree', 'list').split('\n').length, 1);
});

test('C6 (0Y): refuses -c=, --changed, and --shard flag spellings', () => {
  assert.throws(() => extractConfigFlag(' -c=vitest.alt.config.ts'), /unsupported|-c=/i);
  assert.throws(() => extractConfigFlag(' --changed'), /unsupported|--changed/i);
  assert.throws(() => extractConfigFlag(' --changed=HEAD'), /unsupported|--changed/i);
  assert.throws(() => extractConfigFlag(' --shard=1/2'), /unsupported|--shard/i);
  assert.throws(() => extractConfigFlag(' --shard 1/2'), /unsupported|--shard/i);
  assert.equal(extractConfigFlag(' -c vitest.alt.config.ts'), 'vitest.alt.config.ts');
  assert.equal(extractConfigFlag(' --config=vitest.alt.config.ts'), 'vitest.alt.config.ts');
  assert.equal(extractConfigFlag(' --config vitest.alt.config.ts'), 'vitest.alt.config.ts');
});

test('C9 (0Y): base advisory matrix prints skipped count and omits incomplete uncovered/keep lists', (t) => {
  const evidence = {
    schema: FAULT_PAIR_SCHEMA,
    faults: [
      {
        id: 'f1',
        oldSkipped: true,
        rounds: [
          { old: { outcome: 'skipped', witnesses: [] }, new: { outcome: 'witness', witnesses: [{ file: 'a.test.ts', name: 't1' }] } },
          { old: { outcome: 'skipped', witnesses: [] }, new: { outcome: 'witness', witnesses: [{ file: 'a.test.ts', name: 't1' }] } },
        ],
      },
      {
        id: 'f2',
        oldSkipped: true,
        rounds: [
          { old: { outcome: 'skipped', witnesses: [] }, new: { outcome: 'witness', witnesses: [{ file: 'a.test.ts', name: 't2' }] } },
          { old: { outcome: 'skipped', witnesses: [] }, new: { outcome: 'witness', witnesses: [{ file: 'a.test.ts', name: 't2' }] } },
        ],
      },
    ],
  };

  const base = buildAdvisoryMatrix(evidence, { side: 'base' });
  assert.equal(base.summary.skipped, 2);
  assert.equal(base.summary.complete, false);
  assert.equal(base.summary.uncovered, null);
  assert.equal(base.summary.minCases, null);
  assert.equal(base.summary.minFiles, null);
  assert.equal(base.uncovered, null);
  assert.equal(base.keep, null);

  const cand = buildAdvisoryMatrix(evidence, { side: 'candidate' });
  assert.equal(cand.summary.skipped, 0);
  assert.equal(cand.summary.complete, true);
  assert.equal(cand.summary.caught, 2);
  assert.equal(cand.summary.minCases, 2);

  const dir = makeTempDir(t, 'c9-matrix-');
  const evPath = join(dir, 'pair.json');
  writeFileSync(evPath, JSON.stringify(evidence));
  const res = spawnSync(process.execPath, [matrixCli, '--evidence', evPath], { encoding: 'utf8' });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /skipped/i);
  assert.match(res.stdout, /incomplete/i);
  assert.doesNotMatch(res.stdout, /"uncovered":0/);
});
