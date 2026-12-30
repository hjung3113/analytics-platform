import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

import {
  ALLOWED_TASKS,
  MAX_AGE_MS,
  MAX_LIST_BYTES,
  artifactNameForSlot,
  findPassedRun,
  isKnownHumanUser,
  isVerifiedPassedRun,
  listFileNameForSlot,
  readPassedList,
  runWithPassedTasks,
  selectMergedPr,
} from './passed-tasks.mjs';

const REPO = 'acme/analytics-platform';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const MERGE_SHA = 'c'.repeat(40);
const TURBO_BIN = resolve(process.cwd(), 'node_modules/.bin/turbo');

function makeGitWorkspace({ aScript = 'node -e "process.exit(0)"', bScript = 'node -e "process.exit(0)"', withBuild = false, bAfterA = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'passed-tasks-ws-'));
  writeFileSync(join(dir, '.gitignore'), 'dist/\n.turbo/\nran.log\n');
  writeFileSync(join(dir, '.npmrc'), 'verify-deps-before-run=false\n');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'tiny-root',
    private: true,
    packageManager: 'pnpm@11.1.1',
    workspaces: ['packages/*'],
  }));
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\nverifyDepsBeforeRun: false\n');
  writeFileSync(join(dir, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\nimporters:\n  .:\n    {}\n  packages/a:\n    {}\n  packages/b:\n    {}\n");
  writeFileSync(join(dir, 'turbo.json'), JSON.stringify({
    globalPassThroughEnv: ['VITEST_MAX_WORKERS'],
    tasks: {
      build: { outputs: ['dist/**'] },
      test: withBuild ? { dependsOn: ['^build'] } : {},
      ...(bAfterA ? { '@t/b#test': { dependsOn: ['@t/a#test'] } } : {}),
      typecheck: { env: ['AP_TSC'] },
    },
  }));

  mkdirSync(join(dir, 'packages/a'), { recursive: true });
  writeFileSync(join(dir, 'packages/a/package.json'), JSON.stringify({
    name: '@t/a',
    scripts: {
      ...(withBuild ? { build: 'node -e "require(\'fs\').mkdirSync(\'dist\',{recursive:true}); require(\'fs\').writeFileSync(\'dist/out.txt\',\'ok\')"' } : {}),
      test: aScript,
      typecheck: aScript,
    },
  }));
  writeFileSync(join(dir, 'packages/a/index.js'), 'export const a = 1;\n');

  mkdirSync(join(dir, 'packages/b'), { recursive: true });
  writeFileSync(join(dir, 'packages/b/package.json'), JSON.stringify({
    name: '@t/b',
    ...(withBuild ? { dependencies: { '@t/a': 'workspace:*' } } : {}),
    scripts: {
      test: bScript,
      typecheck: bScript,
    },
  }));
  writeFileSync(join(dir, 'packages/b/index.js'), 'export const b = 1;\n');

  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  execFileSync('git', ['init', '-q'], { cwd: dir, env: gitEnv });
  execFileSync('git', ['add', '.'], { cwd: dir, env: gitEnv });
  execFileSync('git', ['commit', '-q', '-m', 'init', '--no-gpg-sign'], { cwd: dir, env: gitEnv });
  return dir;
}

function prEnv(overrides = {}) {
  return {
    ...process.env,
    PATH: `${dirname(TURBO_BIN)}:${process.env.PATH}`,
    GITHUB_REPOSITORY: REPO,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_RUN_ID: '200',
    GITHUB_SHA: SHA_A,
    PR_NUMBER: '42',
    PR_HEAD_BRANCH: 'feat/x',
    PR_HEAD_REPO: REPO,
    PR_AUTHOR: 'alice',
    PR_AUTHOR_TYPE: 'User',
    VITEST_MAX_WORKERS: '4',
    ImageOS: 'ubuntu24',
    AP_TSC: '',
    DOCS_ONLY: 'false',
    TURBO_FORCE: 'false',
    ...overrides,
  };
}

function makeRun(overrides = {}) {
  return {
    id: 150,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    event: 'pull_request',
    path: '.github/workflows/ci.yml',
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    head_branch: 'feat/x',
    head_sha: SHA_A,
    actor: { login: 'alice', type: 'User' },
    triggering_actor: { login: 'alice', type: 'User' },
    pull_requests: [{ number: 42 }],
    ...overrides,
  };
}

function makeMergedPr(overrides = {}) {
  return {
    number: 42,
    merged_at: '2026-12-30T00:00:00Z',
    merge_commit_sha: MERGE_SHA,
    base: { ref: 'main', repo: { full_name: REPO } },
    head: { ref: 'feat/x', sha: SHA_A, repo: { full_name: REPO } },
    user: { login: 'alice', type: 'User' },
    ...overrides,
  };
}

test('real Turbo: passed task is skipped on same hash, changed input runs again, nothing left succeeds', () => {
  const dir = makeGitWorkspace({
    aScript: 'node -e "require(\'fs\').appendFileSync(\'ran.log\', \'a\\n\')"',
    bScript: 'node -e "require(\'fs\').appendFileSync(\'ran.log\', \'b\\n\')"',
  });
  const prOutDir = mkdtempSync(join(tmpdir(), 'passed-out-'));
  try {
    const out1 = join(prOutDir, listFileNameForSlot('test-1'));
    const r1 = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
      outFile: out1,
      env: prEnv({ GITHUB_RUN_ID: '100' }),
    });
    assert.equal(r1.exitCode, 0);
    assert.equal(r1.skipped.length, 0);
    assert.equal(r1.ran, 2);
    assert.ok(existsSync(out1), 'first run must write passed list');
    const saved1 = JSON.parse(readFileSync(out1, 'utf8'));
    assert.equal('runAttempt' in saved1, false, 'list must not contain runAttempt');
    assert.deepEqual(Object.keys(saved1.entries[0]).sort(), ['hash', 'passedAt', 'runId', 'taskId']);

    // Second run with the first run's list: both tasks have same hash -> both skipped, nothing runs.
    const out2 = join(dir, '.turbo/cache', listFileNameForSlot('test-1'));
    const r2 = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
      prDir: prOutDir,
      outFile: out2,
      env: prEnv({
        GITHUB_RUN_ID: '200',
        PASSED_EXPECTED_RUN_ID: '100',
        PASSED_EXPECTED_HEAD_SHA: SHA_A,
        PASSED_EXPECTED_PR_NUMBER: '42',
      }),
    });
    assert.equal(r2.exitCode, 0);
    assert.equal(r2.skipped.length, 2);
    assert.equal(r2.ran, 0);
    assert.equal(readFileSync(join(dir, 'packages/a/ran.log'), 'utf8'), 'a\n', '@t/a must not run again');
    assert.equal(readFileSync(join(dir, 'packages/b/ran.log'), 'utf8'), 'b\n', '@t/b must not run again');

    // Change one input in @t/a: only @t/a runs again, @t/b is still skipped.
    writeFileSync(join(dir, 'packages/a/index.js'), 'export const a = 2;\n');
    const r3 = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
      prDir: prOutDir,
      outFile: out2,
      env: prEnv({
        GITHUB_RUN_ID: '300',
        PASSED_EXPECTED_RUN_ID: '100',
        PASSED_EXPECTED_HEAD_SHA: SHA_A,
        PASSED_EXPECTED_PR_NUMBER: '42',
      }),
    });
    assert.equal(r3.exitCode, 0);
    assert.equal(r3.skipped.length, 1);
    assert.equal(r3.skipped[0].taskId, '@t/b#test');
    assert.equal(r3.ran, 1);
    assert.equal(readFileSync(join(dir, 'packages/a/ran.log'), 'utf8'), 'a\na\n', '@t/a must run again');
    assert.equal(readFileSync(join(dir, 'packages/b/ran.log'), 'utf8'), 'b\n', '@t/b stays skipped');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(prOutDir, { recursive: true, force: true });
  }
});

test('real Turbo: failed task is never on the list while its passed sibling is, and failing exit code comes through', () => {
  const dir = makeGitWorkspace({
    bScript: 'node -e "process.exit(2)"',
    bAfterA: true, // Turbo stops a sibling that still runs when a task fails, so the order must not depend on time.
  });
  const outDir = mkdtempSync(join(tmpdir(), 'passed-fail-'));
  try {
    const outFile = join(outDir, listFileNameForSlot('test-1'));
    const res = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
      outFile,
      env: prEnv({ GITHUB_RUN_ID: '101' }),
    });
    assert.equal(res.exitCode, 2, 'exact failing exit code must come through');
    assert.ok(existsSync(outFile), 'passed sibling must still be written on failure');
    const saved = JSON.parse(readFileSync(outFile, 'utf8'));
    assert.deepEqual(saved.entries.map((e) => e.taskId), ['@t/a#test']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('real Turbo: build dependency never gets on the list, and Turbo cache hit counts as passed', () => {
  const dir = makeGitWorkspace({ withBuild: true });
  const outDir = mkdtempSync(join(tmpdir(), 'passed-build-'));
  try {
    const out1 = join(outDir, listFileNameForSlot('test-1'));
    const r1 = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
      outFile: out1,
      env: prEnv({ GITHUB_RUN_ID: '102' }),
    });
    assert.equal(r1.exitCode, 0);
    const saved1 = JSON.parse(readFileSync(out1, 'utf8'));
    assert.ok(saved1.entries.every((e) => e.taskId.endsWith('#test')));
    assert.ok(!saved1.entries.some((e) => e.taskId.endsWith('#build')));

    // Second run with no passed list (only Turbo's own local cache hit): cache hit counts as passed.
    const out2 = join(outDir, 'second.json');
    const r2 = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
      outFile: out2,
      env: prEnv({ GITHUB_RUN_ID: '103' }),
    });
    assert.equal(r2.exitCode, 0);
    const saved2 = JSON.parse(readFileSync(out2, 'utf8'));
    assert.deepEqual(saved2.entries.map((e) => e.taskId).sort(), ['@t/a#test', '@t/b#test']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('real Turbo: same hash skips regardless of worker count, and expired (>7d) entry runs again', () => {
  const dir = makeGitWorkspace();
  const prDir = mkdtempSync(join(tmpdir(), 'passed-settings-'));
  try {
    const outFile = join(prDir, listFileNameForSlot('test-1'));
    const now0 = 1_750_000_000_000;
    const r1 = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
      outFile,
      env: prEnv({ GITHUB_RUN_ID: '100', VITEST_MAX_WORKERS: '4' }),
      now: () => now0,
    });
    assert.equal(r1.exitCode, 0);

    // Same Turbo hash with different worker count -> still skipped (Decision 1: same hash = same result).
    const rWorkers = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
      prDir,
      env: prEnv({
        GITHUB_RUN_ID: '200',
        VITEST_MAX_WORKERS: '2',
        PASSED_EXPECTED_RUN_ID: '100',
        PASSED_EXPECTED_HEAD_SHA: SHA_A,
        PASSED_EXPECTED_PR_NUMBER: '42',
      }),
      now: () => now0 + 1000,
    });
    assert.equal(rWorkers.skipped.length, 2);
    assert.equal(rWorkers.ran, 0);

    // Past 7 days -> nothing skipped.
    const rExpired = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
      prDir,
      env: prEnv({
        GITHUB_RUN_ID: '201',
        VITEST_MAX_WORKERS: '4',
        PASSED_EXPECTED_RUN_ID: '100',
        PASSED_EXPECTED_HEAD_SHA: SHA_A,
        PASSED_EXPECTED_PR_NUMBER: '42',
      }),
      now: () => now0 + MAX_AGE_MS + 1,
    });
    assert.equal(rExpired.skipped.length, 0);
    assert.equal(rExpired.ran, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(prDir, { recursive: true, force: true });
  }
});

test('real Turbo: cold run (TURBO_FORCE), docs-only and manual run ignore list and write nothing', () => {
  const dir = makeGitWorkspace();
  const prDir = mkdtempSync(join(tmpdir(), 'passed-cold-'));
  try {
    const listFile = join(prDir, listFileNameForSlot('test-1'));
    runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
      outFile: listFile,
      env: prEnv({ GITHUB_RUN_ID: '100' }),
    });

    for (const [label, extraEnv] of [
      ['cold', { TURBO_FORCE: 'true' }],
      ['docs-only', { DOCS_ONLY: 'true' }],
      ['manual', { GITHUB_EVENT_NAME: 'workflow_dispatch' }],
    ]) {
      const outFile = join(prDir, `out-${label}.json`);
      const res = runWithPassedTasks({
        cwd: dir,
        slot: 'test-1',
        command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
        prDir,
        outFile,
        env: prEnv({
          GITHUB_RUN_ID: '200',
          PASSED_EXPECTED_RUN_ID: '100',
          PASSED_EXPECTED_HEAD_SHA: SHA_A,
          PASSED_EXPECTED_PR_NUMBER: '42',
          ...extraEnv,
        }),
      });
      assert.equal(res.exitCode, 0, label);
      assert.equal(res.bypassed, true, `${label} must bypass`);
      assert.equal(existsSync(outFile), false, `${label} must write no list`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(prDir, { recursive: true, force: true });
  }
});

test('broken, oversized, foreign, symlinked, or partly wrong list refuses that file; each list stands alone', () => {
  const dir = makeGitWorkspace();
  const baseOutDir = mkdtempSync(join(tmpdir(), 'passed-valid-'));
  try {
    const validFile = join(baseOutDir, listFileNameForSlot('test-1'));
    runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
      outFile: validFile,
      env: prEnv({ GITHUB_RUN_ID: '100' }),
    });
    const validObj = JSON.parse(readFileSync(validFile, 'utf8'));

    const cases = [
      ['broken JSON', '{not json'],
      ['too large (>1 MB)', ' '.repeat(MAX_LIST_BYTES + 1)],
      ['foreign repository', JSON.stringify({ ...validObj, repository: 'evil/repo' })],
      ['foreign PR number', JSON.stringify({ ...validObj, prNumber: 999 })],
      ['foreign runId', JSON.stringify({ ...validObj, runId: 999 })],
      ['unexpected runAttempt field', JSON.stringify({ ...validObj, runAttempt: 1 })],
      ['foreign headSha', JSON.stringify({ ...validObj, headSha: SHA_B })],
      ['wrong slot', JSON.stringify({ ...validObj, slot: 'test-2' })],
      ['partly wrong: one bad hash in second entry', JSON.stringify({
        ...validObj,
        entries: [validObj.entries[0], { ...validObj.entries[1], hash: 'not-hex!' }],
      })],
      ['partly wrong: build task in entry', JSON.stringify({
        ...validObj,
        entries: [validObj.entries[0], { ...validObj.entries[1], taskId: '@t/b#build' }],
      })],
      ['partly wrong: extra field in entry', JSON.stringify({
        ...validObj,
        entries: [validObj.entries[0], { ...validObj.entries[1], settings: {} }],
      })],
    ];

    for (const [label, content] of cases) {
      const badDir = mkdtempSync(join(tmpdir(), 'passed-bad-'));
      try {
        writeFileSync(join(badDir, listFileNameForSlot('test-1')), content, 'utf8');
        const res = runWithPassedTasks({
          cwd: dir,
          slot: 'test-1',
          command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
          prDir: badDir,
          env: prEnv({
            GITHUB_RUN_ID: '200',
            PASSED_EXPECTED_RUN_ID: '100',
            PASSED_EXPECTED_HEAD_SHA: SHA_A,
            PASSED_EXPECTED_PR_NUMBER: '42',
          }),
        });
        assert.equal(res.skipped.length, 0, `${label}: whole file must be refused`);
        assert.equal(res.ran, 2, `${label}: everything must run`);
      } finally {
        rmSync(badDir, { recursive: true, force: true });
      }
    }

    // Empty expected value refuses PR list (Decision 3).
    for (const [label, override] of [
      ['empty headSha', { PASSED_EXPECTED_HEAD_SHA: '' }],
      ['empty prNumber', { PASSED_EXPECTED_PR_NUMBER: '' }],
    ]) {
      const res = runWithPassedTasks({
        cwd: dir,
        slot: 'test-1',
        command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
        prDir: baseOutDir,
        env: prEnv({
          GITHUB_RUN_ID: '200',
          PASSED_EXPECTED_RUN_ID: '100',
          PASSED_EXPECTED_HEAD_SHA: SHA_A,
          PASSED_EXPECTED_PR_NUMBER: '42',
          ...override,
        }),
      });
      assert.equal(res.skipped.length, 0, `${label}: PR list must be refused`);
    }

    // Each list stands alone: valid main list is still used when PR list is corrupt (Decision 3).
    const cacheDir = join(dir, 'standalone-cache');
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, listFileNameForSlot('test-1')), JSON.stringify({
      ...validObj,
      prNumber: null,
      entries: [validObj.entries.find((e) => e.taskId === '@t/a#test')],
    }));
    const corruptPrDir = mkdtempSync(join(tmpdir(), 'passed-corrupt-pr-'));
    try {
      writeFileSync(join(corruptPrDir, listFileNameForSlot('test-1')), '{corrupt');
      const res = runWithPassedTasks({
        cwd: dir,
        slot: 'test-1',
        command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
        cacheDir,
        prDir: corruptPrDir,
        env: prEnv({
          GITHUB_RUN_ID: '200',
          PASSED_EXPECTED_RUN_ID: '100',
          PASSED_EXPECTED_HEAD_SHA: SHA_A,
          PASSED_EXPECTED_PR_NUMBER: '42',
        }),
      });
      assert.deepEqual(res.skipped.map((s) => s.taskId), ['@t/a#test'], 'valid main list still skips @t/a');
      assert.equal(res.ran, 1);
    } finally {
      rmSync(corruptPrDir, { recursive: true, force: true });
    }

    // Reverse isolation: valid PR list is still used when main list is corrupt.
    const corruptMainCache = join(dir, 'corrupt-main-cache');
    mkdirSync(corruptMainCache, { recursive: true });
    writeFileSync(join(corruptMainCache, listFileNameForSlot('test-1')), '{corrupt');
    const validPrOnlyDir = mkdtempSync(join(tmpdir(), 'passed-valid-pr-'));
    try {
      writeFileSync(join(validPrOnlyDir, listFileNameForSlot('test-1')), JSON.stringify({
        ...validObj,
        entries: [validObj.entries.find((e) => e.taskId === '@t/b#test')],
      }));
      const res = runWithPassedTasks({
        cwd: dir,
        slot: 'test-1',
        command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--concurrency=2'],
        cacheDir: corruptMainCache,
        prDir: validPrOnlyDir,
        env: prEnv({
          GITHUB_RUN_ID: '200',
          PASSED_EXPECTED_RUN_ID: '100',
          PASSED_EXPECTED_HEAD_SHA: SHA_A,
          PASSED_EXPECTED_PR_NUMBER: '42',
        }),
      });
      assert.deepEqual(res.skipped.map((s) => s.taskId), ['@t/b#test'], 'valid PR list still skips @t/b when main list is corrupt');
      assert.equal(res.ran, 1);
    } finally {
      rmSync(validPrOnlyDir, { recursive: true, force: true });
    }

    // Wrong filename and symlink are refused by readPassedList directly.
    const symDir = mkdtempSync(join(tmpdir(), 'passed-sym-'));
    try {
      symlinkSync(validFile, join(symDir, listFileNameForSlot('test-1')));
      const symRes = readPassedList(join(symDir, listFileNameForSlot('test-1')), {
        slot: 'test-1',
        expected: { repository: REPO, slot: 'test-1', prNumber: 42, headSha: SHA_A, runId: 100 },
      });
      assert.equal(symRes.ok, false, 'symlinked list file must be refused');

      const wrongName = join(symDir, 'other.json');
      writeFileSync(wrongName, JSON.stringify(validObj), 'utf8');
      const nameRes = readPassedList(wrongName, {
        slot: 'test-1',
        expected: { repository: REPO, slot: 'test-1', prNumber: 42, headSha: SHA_A, runId: 100 },
      });
      assert.equal(nameRes.ok, false, 'wrong filename must be refused');
    } finally {
      rmSync(symDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(baseOutDir, { recursive: true, force: true });
  }
});

test('selection point 7: every refusal one at a time', () => {
  // Human identity checks.
  assert.equal(isKnownHumanUser({ login: 'alice', type: 'User' }), true);
  assert.equal(isKnownHumanUser(null), false, 'missing user refused');
  assert.equal(isKnownHumanUser(undefined), false, 'undefined user refused');
  assert.equal(isKnownHumanUser({ login: 'alice' }), false, 'missing type refused');
  assert.equal(isKnownHumanUser({ login: 'alice', type: 'Organization' }), false, 'non-User type refused');
  assert.equal(isKnownHumanUser({ login: 'renovate[bot]', type: 'Bot' }), false, 'Bot type refused');
  assert.equal(isKnownHumanUser({ login: 'github-actions[bot]', type: 'User' }), false, '[bot] login refused');
  assert.equal(isKnownHumanUser({ login: 'dependabot', type: 'User' }), false, 'dependabot refused');

  // selectMergedPr refusals, one at a time.
  assert.equal(selectMergedPr([makeMergedPr()], { repo: REPO, sha: MERGE_SHA })?.number, 42);
  assert.equal(selectMergedPr([makeMergedPr({ merged_at: null })], { repo: REPO, sha: MERGE_SHA }), null, 'null merged_at');
  assert.equal(selectMergedPr([makeMergedPr({ merge_commit_sha: SHA_B })], { repo: REPO, sha: MERGE_SHA }), null, 'wrong merge_commit_sha');
  assert.equal(selectMergedPr([makeMergedPr({ base: { ref: 'dev', repo: { full_name: REPO } } })], { repo: REPO, sha: MERGE_SHA }), null, 'non-main base');
  assert.equal(selectMergedPr([makeMergedPr({ head: { ref: 'feat/x', sha: SHA_A, repo: { full_name: 'fork/repo' } } })], { repo: REPO, sha: MERGE_SHA }), null, 'fork PR');
  assert.equal(selectMergedPr([makeMergedPr({ user: { login: 'bot[bot]', type: 'Bot' } })], { repo: REPO, sha: MERGE_SHA }), null, 'bot PR author');
  assert.equal(selectMergedPr([makeMergedPr({ user: null })], { repo: REPO, sha: MERGE_SHA }), null, 'missing PR author');
  assert.equal(selectMergedPr([makeMergedPr(), makeMergedPr({ number: 43 })], { repo: REPO, sha: MERGE_SHA }), null, 'ambiguous multiple PRs');

  // isVerifiedPassedRun refusals on pull_request, one at a time.
  const prOpts = { repo: REPO, prNumber: 42, headBranch: 'feat/x' };
  assert.equal(isVerifiedPassedRun(makeRun(), prOpts), true);
  assert.equal(isVerifiedPassedRun(makeRun({ path: '.github/workflows/other.yml' }), prOpts), false, 'wrong workflow path');
  assert.equal(isVerifiedPassedRun(makeRun({ event: 'push' }), prOpts), false, 'wrong event');
  assert.equal(isVerifiedPassedRun(makeRun({ repository: { full_name: 'other/repo' } }), prOpts), false, 'wrong repository');
  assert.equal(isVerifiedPassedRun(makeRun({ head_repository: { full_name: 'fork/repo' } }), prOpts), false, 'fork head_repository');
  assert.equal(isVerifiedPassedRun(makeRun({ head_branch: 'feat/other' }), prOpts), false, 'wrong head_branch');
  assert.equal(isVerifiedPassedRun(makeRun({ head_sha: 'not-a-sha' }), prOpts), false, 'invalid head_sha');
  assert.equal(isVerifiedPassedRun(makeRun({ actor: { login: 'bot[bot]', type: 'Bot' } }), prOpts), false, 'bot actor');
  assert.equal(isVerifiedPassedRun(makeRun({ actor: null }), prOpts), false, 'missing actor');
  assert.equal(isVerifiedPassedRun(makeRun({ actor: { login: 'org', type: 'Organization' } }), prOpts), false, 'non-User actor');
  assert.equal(isVerifiedPassedRun(makeRun({ triggering_actor: { login: 'bot[bot]', type: 'Bot' } }), prOpts), false, 'bot triggering_actor');
  assert.equal(isVerifiedPassedRun(makeRun({ triggering_actor: null }), prOpts), false, 'null triggering_actor');
  const noTriggerActor = makeRun();
  delete noTriggerActor.triggering_actor;
  assert.equal(isVerifiedPassedRun(noTriggerActor, prOpts), false, 'missing triggering_actor refused');
  assert.equal(isVerifiedPassedRun(makeRun({ pull_requests: [{ number: 99 }] }), prOpts), false, 'other PR number');
  assert.equal(isVerifiedPassedRun(makeRun({ pull_requests: [{ number: 42 }, { number: 99 }] }), prOpts), false, 'mixed pull_requests refused on PR');
  assert.equal(isVerifiedPassedRun(makeRun({ pull_requests: [] }), prOpts), false, 'empty pull_requests on PR event');

  // Run state, attempt, and current run ID do not disqualify a verified run.
  assert.equal(isVerifiedPassedRun(makeRun({ id: 200 }), prOpts), true, 'rerun may use its own run ID');
  assert.equal(isVerifiedPassedRun(makeRun({ run_attempt: 2 }), prOpts), true, 'attempt 2 run allowed');
  assert.equal(isVerifiedPassedRun(makeRun({ run_attempt: undefined }), prOpts), true, 'run_attempt not required');
  assert.equal(isVerifiedPassedRun(makeRun({ status: 'in_progress', conclusion: null }), prOpts), true, 'in-progress run allowed');
  assert.equal(isVerifiedPassedRun(makeRun({ status: 'completed', conclusion: 'cancelled' }), prOpts), true, 'cancelled run allowed');
  assert.equal(isVerifiedPassedRun(makeRun({ conclusion: 'failure' }), prOpts), true, 'failed run allowed (passed siblings)');

  // isVerifiedPassedRun on push to main (headSha set).
  const mainOpts = { repo: REPO, prNumber: 42, headBranch: 'feat/x', headSha: SHA_A };
  assert.equal(isVerifiedPassedRun(makeRun({ pull_requests: [] }), mainOpts), true, 'empty pull_requests allowed on merged head');
  assert.equal(isVerifiedPassedRun(makeRun({ pull_requests: [{ number: 42 }] }), mainOpts), true, 'matching pull_requests allowed on merged head');
  assert.equal(isVerifiedPassedRun(makeRun({ pull_requests: [{ number: 42 }, { number: 99 }] }), mainOpts), false, 'mixed pull_requests refused on merged head');
  assert.equal(isVerifiedPassedRun(makeRun({ pull_requests: undefined }), mainOpts), false, 'missing pull_requests refused on merged head');
  assert.equal(isVerifiedPassedRun(makeRun({ pull_requests: '42' }), mainOpts), false, 'non-array pull_requests refused on merged head');
  assert.equal(isVerifiedPassedRun(makeRun({ pull_requests: [{ number: 99 }] }), mainOpts), false, 'non-empty pull_requests naming another PR refused');
  assert.equal(isVerifiedPassedRun(makeRun({ head_sha: SHA_B, pull_requests: [] }), mainOpts), false, 'wrong head_sha refused');
});

test('findPassedRun selects newest unexpired artifact by created_at (<=2 calls PR, <=3 main) and returns artifactId', async () => {
  assert.equal(artifactNameForSlot('typecheck'), 'passed-tasks-typecheck');
  assert.equal(artifactNameForSlot('test-3'), 'passed-tasks-test-3');
  assert.throws(() => artifactNameForSlot('static'));

  const makeArtifact = (overrides = {}) => ({
    id: 500,
    name: 'passed-tasks-typecheck',
    expired: false,
    created_at: '2026-12-30T22:00:00Z',
    workflow_run: { id: 150, head_branch: 'feat/x', head_sha: SHA_A },
    ...overrides,
  });

  // Real order: IDs go down while created_at goes up (18189840140 at 22:18:04Z, 18189718389 at 22:31:47Z),
  // in mixed order, alongside wrong name, other branch, expired, and missing/invalid created_at.
  const prUrls = [];
  const prRes = await findPassedRun({
    slot: 'typecheck',
    env: prEnv({ GITHUB_TOKEN: 'tok', GITHUB_RUN_ID: '200' }),
    fetchImpl: async (url) => {
      prUrls.push(url);
      if (url.includes('/actions/artifacts')) {
        return {
          ok: true,
          json: async () => ({
            artifacts: [
              makeArtifact({ id: 18189840140, created_at: '2026-12-30T22:18:04Z', workflow_run: { id: 140, head_branch: 'feat/x', head_sha: SHA_A } }),
              makeArtifact({ id: 19000000001, created_at: '2026-12-30T23:59:00Z', name: 'passed-tasks-typecheck-other', workflow_run: { id: 195, head_branch: 'feat/x', head_sha: SHA_A } }),
              makeArtifact({ id: 19000000002, created_at: '2026-12-30T23:58:00Z', workflow_run: { id: 194, head_branch: 'feat/other', head_sha: SHA_A } }),
              makeArtifact({ id: 19000000003, created_at: '2026-12-30T23:57:00Z', expired: true, workflow_run: { id: 193, head_branch: 'feat/x', head_sha: SHA_A } }),
              makeArtifact({ id: 19000000004, created_at: undefined, workflow_run: { id: 192, head_branch: 'feat/x', head_sha: SHA_A } }),
              makeArtifact({ id: 19000000005, created_at: 'not-a-date', workflow_run: { id: 191, head_branch: 'feat/x', head_sha: SHA_A } }),
              makeArtifact({ id: 18189718389, created_at: '2026-12-30T22:31:47Z', workflow_run: { id: 150, head_branch: 'feat/x', head_sha: SHA_A } }),
              makeArtifact({ id: 18189999999, created_at: '2026-12-30T21:00:00Z', workflow_run: { id: 120, head_branch: 'feat/x', head_sha: SHA_A } }),
            ],
          }),
        };
      }
      // Run now reports attempt 2 even though artifact was from attempt 1.
      if (url.endsWith('/actions/runs/150')) return { ok: true, json: async () => makeRun({ id: 150, run_attempt: 2 }) };
      throw new Error(`unexpected url: ${url}`);
    },
  });
  assert.equal(prRes.ok, true);
  assert.equal(prRes.apiCalls, 2);
  assert.match(prUrls[0], /\/actions\/artifacts\?name=passed-tasks-typecheck&per_page=100$/);
  assert.equal(prRes.run.id, 150);
  assert.equal(prRes.run.artifactId, 18189718389);
  assert.equal('runAttempt' in prRes.run, false);

  // Artifact without valid created_at is never a candidate.
  const noTimeRes = await findPassedRun({
    slot: 'typecheck',
    env: prEnv({ GITHUB_TOKEN: 'tok', GITHUB_RUN_ID: '200' }),
    fetchImpl: async (url) => {
      if (url.includes('/actions/artifacts')) {
        return {
          ok: true,
          json: async () => ({
            artifacts: [
              makeArtifact({ id: 900, created_at: undefined }),
              makeArtifact({ id: 901, created_at: '' }),
              makeArtifact({ id: 902, created_at: 'invalid' }),
            ],
          }),
        };
      }
      throw new Error(`must not fetch run when no valid created_at: ${url}`);
    },
  });
  assert.equal(noTimeRes.ok, true);
  assert.equal(noTimeRes.run, null);
  assert.equal(noTimeRes.apiCalls, 1);

  // Cancelled run, in-progress run, and rerun finding its own earlier list are all used.
  for (const [label, runOverrides, currentRunId] of [
    ['cancelled run', { id: 155, status: 'completed', conclusion: 'cancelled' }, '200'],
    ['in-progress run', { id: 156, status: 'in_progress', conclusion: null }, '200'],
    ['rerun using own earlier list', { id: 200, run_attempt: 2, status: 'in_progress', conclusion: null }, '200'],
  ]) {
    const res = await findPassedRun({
      slot: 'typecheck',
      env: prEnv({ GITHUB_TOKEN: 'tok', GITHUB_RUN_ID: currentRunId }),
      fetchImpl: async (url) => {
        if (url.includes('/actions/artifacts')) {
          return {
            ok: true,
            json: async () => ({
              artifacts: [makeArtifact({ id: 777, workflow_run: { id: runOverrides.id, head_branch: 'feat/x', head_sha: SHA_A } })],
            }),
          };
        }
        if (url.endsWith(`/actions/runs/${runOverrides.id}`)) return { ok: true, json: async () => makeRun(runOverrides) };
        throw new Error(`unexpected url: ${url}`);
      },
    });
    assert.equal(res.ok, true, label);
    assert.equal(res.run?.id, runOverrides.id, label);
    assert.equal(res.run?.artifactId, 777, label);
  }

  // If that ONE run is refused, no list and no second run lookup.
  const refusedRes = await findPassedRun({
    slot: 'typecheck',
    env: prEnv({ GITHUB_TOKEN: 'tok', GITHUB_RUN_ID: '200' }),
    fetchImpl: async (url) => {
      if (url.includes('/actions/artifacts')) {
        return {
          ok: true,
          json: async () => ({
            artifacts: [
              makeArtifact({ id: 600, created_at: '2026-12-30T22:30:00Z' }),
              makeArtifact({ id: 400, created_at: '2026-12-30T22:00:00Z', workflow_run: { id: 120, head_branch: 'feat/x', head_sha: SHA_A } }),
            ],
          }),
        };
      }
      if (url.endsWith('/actions/runs/150')) return { ok: true, json: async () => makeRun({ id: 150, actor: { login: 'bot[bot]', type: 'Bot' } }) };
      throw new Error(`must not fetch second run: ${url}`);
    },
  });
  assert.equal(refusedRes.ok, true);
  assert.equal(refusedRes.run, null);
  assert.equal(refusedRes.apiCalls, 2);

  // Main push event: at most 3 API calls (pulls -> artifacts -> single run).
  let calls = 0;
  const mainRes = await findPassedRun({
    slot: 'test-1',
    env: {
      GITHUB_REPOSITORY: REPO,
      GITHUB_TOKEN: 'tok',
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_SHA: MERGE_SHA,
      DOCS_ONLY: 'false',
      TURBO_FORCE: 'false',
    },
    fetchImpl: async (url) => {
      calls += 1;
      if (url.includes('/commits/')) return { ok: true, json: async () => [makeMergedPr()] };
      if (url.includes('/actions/artifacts')) {
        return {
          ok: true,
          json: async () => ({
            artifacts: [
              makeArtifact({ id: 700, name: 'passed-tasks-test-1', created_at: '2026-12-30T22:40:00Z', workflow_run: { id: 165, head_branch: 'feat/x', head_sha: SHA_B } }),
              makeArtifact({ id: 600, name: 'passed-tasks-test-1', created_at: '2026-12-30T22:30:00Z', workflow_run: { id: 160, head_branch: 'feat/x', head_sha: SHA_A } }),
            ],
          }),
        };
      }
      if (url.endsWith('/actions/runs/160')) return { ok: true, json: async () => makeRun({ id: 160, pull_requests: [] }) };
      throw new Error(`unexpected url: ${url}`);
    },
  });
  assert.equal(mainRes.ok, true);
  assert.equal(mainRes.apiCalls, 3);
  assert.equal(calls, 3);
  assert.equal(mainRes.run.id, 160);
  assert.equal(mainRes.run.artifactId, 600);
  assert.equal(mainRes.run.prNumber, 42);
});

test('a plan this script cannot read in full, unsupported command, missing summary, or pre-run error runs the exact command', () => {
  const dir = mkdtempSync(join(tmpdir(), 'passed-plan-'));
  const binDir = join(dir, 'bin');
  mkdirSync(binDir, { recursive: true });
  try {
    const good = { taskId: '@t/a#test', task: 'test', package: '@t/a', command: 'node a', hash: '1'.repeat(16) };
    const passed = { version: 1, repository: REPO, prNumber: null, headSha: SHA_A, runId: 100, slot: 'test-1', entries: [{
      taskId: good.taskId, hash: good.hash, passedAt: Date.now(), runId: 100,
    }] };
    mkdirSync(join(dir, 'cache'));
    writeFileSync(join(dir, 'cache', listFileNameForSlot('test-1')), JSON.stringify(passed));
    // Stand-in `pnpm`: prints plan.json for --dry=json, logs arguments, optionally writes a summary or exits non-zero.
    const fakePnpm = join(binDir, 'pnpm');
    writeFileSync(fakePnpm, `#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--dry=json')) {
  if (process.env.FAKE_DRY_SLEEP_MS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_DRY_SLEEP_MS));
  process.stdout.write(readFileSync('plan.json', 'utf8'));
  process.exit(0);
}
appendFileSync('ran.log', args.join(' ') + '\\n');
if (args.includes('--summarize') && existsSync('summary.json')) {
  mkdirSync('.turbo/runs', { recursive: true });
  const raw = JSON.parse(readFileSync('summary.json', 'utf8'));
  const list = Array.isArray(raw) ? raw : [raw];
  list.forEach((s, i) => writeFileSync('.turbo/runs/s-' + Date.now() + '-' + i + '.json', typeof s === 'string' ? s : JSON.stringify(s)));
}
process.exit(Number(process.env.FAKE_EXIT || 0));
`, { mode: 0o755 });
    const fakeEnv = (extra = {}) => prEnv({ PATH: `${binDir}:${process.env.PATH}`, ...extra });
    const run = (tasks, { command = ['pnpm', 'exec', 'turbo', 'run', 'test', '--filter=./x'], summary = null, extraEnv = {}, outFile = '', dryTimeoutMs } = {}) => {
      rmSync(join(dir, '.turbo'), { recursive: true, force: true });
      rmSync(join(dir, 'summary.json'), { force: true });
      writeFileSync(join(dir, 'plan.json'), JSON.stringify({ tasks }));
      if (summary !== null) writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary));
      writeFileSync(join(dir, 'ran.log'), '');
      const res = runWithPassedTasks({ cwd: dir, slot: 'test-1', command, cacheDir: 'cache', outFile, env: fakeEnv(extraEnv), log: () => {}, dryTimeoutMs });
      return { ...res, ran: readFileSync(join(dir, 'ran.log'), 'utf8') };
    };
    assert.deepEqual([run([good]).skipped.length, run([good]).ran], [1, ''], 'the readable plan is used');
    const exact = 'exec turbo run test --filter=./x\n';
    assert.equal(run([]).ran, exact, 'an empty plan');
    assert.equal(run([{ ...good, taskId: '@t/a#build', task: 'build' }]).ran, exact, 'no task of the slot');
    for (const [label, bad] of Object.entries({
      'no hash': { hash: undefined },
      'another hash form': { hash: 'f'.repeat(64) },
      'no package': { package: undefined },
      'selector package': { package: '@t/b...', taskId: '@t/b...#test' },
      'package/taskId mismatch': { package: '@t/other' },
      'no task id': { taskId: undefined },
      'no task': { task: undefined },
      'no command': { command: undefined },
      'non-string command': { command: 123 },
    })) {
      const res = run([good, { ...good, taskId: '@t/b#test', package: '@t/b', ...bad }]);
      assert.equal(res.ran, exact, label);
      assert.equal(res.skipped.length, 0, label);
    }

    // Unsupported command shapes or options fall back to exact command (Decision 2).
    for (const [label, cmd] of [
      ['short -F filter', ['pnpm', 'exec', 'turbo', 'run', 'test', '-F', '@t/a']],
      ['--affected', ['pnpm', 'exec', 'turbo', 'run', 'test', '--affected']],
      ['--force', ['pnpm', 'exec', 'turbo', 'run', 'test', '--force']],
      ['space-separated --filter', ['pnpm', 'exec', 'turbo', 'run', 'test', '--filter', '@t/a']],
      ['passthrough --', ['pnpm', 'exec', 'turbo', 'run', 'test', '--', '--watch']],
      ['wrong task for slot', ['pnpm', 'typecheck', '--concurrency=4']],
    ]) {
      const res = run([good], { command: cmd });
      assert.equal(res.bypassed, true, label);
      assert.equal(res.ran, `${cmd.slice(1).join(' ')}\n`, label);
    }

    // Exit 0 with missing/multiple/incomplete summary runs exact command once (Decision 2).
    const taskB = { taskId: '@t/b#test', task: 'test', package: '@t/b', command: 'node b', hash: '2'.repeat(16) };
    const missingSum = run([good, taskB], { summary: null });
    assert.equal(missingSum.ran, 'exec turbo run test --filter=@t/b --summarize\nexec turbo run test --filter=./x\n', 'missing summary triggers exact command');
    const twoSum = run([good, taskB], { summary: [{ tasks: [] }, { tasks: [] }] });
    assert.equal(twoSum.ran, 'exec turbo run test --filter=@t/b --summarize\nexec turbo run test --filter=./x\n', 'two new summaries trigger exact command');
    const wrongHashSum = run([good, taskB], { summary: { tasks: [{ taskId: '@t/b#test', task: 'test', hash: '3'.repeat(16), execution: { exitCode: 0 } }] } });
    assert.equal(wrongHashSum.ran, 'exec turbo run test --filter=@t/b --summarize\nexec turbo run test --filter=./x\n', 'wrong hash in summary triggers exact command');

    // Only planned tasks can get on the list; failing run preserves exit code and ignores foreign tasks (Decision 2).
    const outForeign = join(dir, 'out-foreign.json');
    const foreignFail = run([taskB], {
      outFile: outForeign,
      extraEnv: { FAKE_EXIT: '23' },
      summary: { tasks: [{ taskId: '@t/foreign#test', task: 'test', hash: '9'.repeat(16), execution: { exitCode: 0 } }] },
    });
    assert.equal(foreignFail.exitCode, 23);
    assert.equal(foreignFail.ran, 'exec turbo run test --filter=./x --summarize\n', 'failing run does not re-run exact command');
    const savedForeign = JSON.parse(readFileSync(outForeign, 'utf8'));
    assert.equal(savedForeign.entries.some((e) => e.taskId === '@t/foreign#test'), false, 'unplanned task must never be written');

    // Summary row without taskId and hash beside a real pass must not reach the list, and the list stays readable.
    const outUndefRow = join(dir, 'undef-out', listFileNameForSlot('test-1'));
    const undefRowRes = run([taskB], {
      outFile: outUndefRow,
      summary: {
        tasks: [
          { execution: { exitCode: 0 } },
          { taskId: '@t/b#test', task: 'test', hash: '2'.repeat(16), execution: { exitCode: 0 } },
        ],
      },
    });
    assert.equal(undefRowRes.exitCode, 0);
    const savedUndef = JSON.parse(readFileSync(outUndefRow, 'utf8'));
    assert.deepEqual(savedUndef.entries.map((e) => e.taskId).sort(), ['@t/a#test', '@t/b#test']);
    const rereadUndef = readPassedList(outUndefRow, {
      slot: 'test-1',
      expected: { repository: REPO, prNumber: 42, headSha: SHA_A, runId: 200 },
    });
    assert.equal(rereadUndef.ok, true, `written list must stay readable: ${rereadUndef.reason}`);

    // Pre-Turbo runsDir scan error falls back to exact command (Decision 3).
    rmSync(join(dir, '.turbo'), { recursive: true, force: true });
    mkdirSync(join(dir, '.turbo'), { recursive: true });
    writeFileSync(join(dir, '.turbo/runs'), 'not a dir');
    writeFileSync(join(dir, 'plan.json'), JSON.stringify({ tasks: [good, taskB] }));
    writeFileSync(join(dir, 'ran.log'), '');
    const scanErrRes = runWithPassedTasks({ cwd: dir, slot: 'test-1', command: ['pnpm', 'exec', 'turbo', 'run', 'test', '--filter=./x'], cacheDir: 'cache', env: fakeEnv(), log: () => {} });
    assert.equal(scanErrRes.exitCode, 0);
    assert.equal(readFileSync(join(dir, 'ran.log'), 'utf8'), exact, 'runsDir scan error falls back to exact command');

    // Dry-run timeout falls back to exact command (Decision 3).
    const timedOut = run([good], { extraEnv: { FAKE_DRY_SLEEP_MS: '500' }, dryTimeoutMs: 100 });
    assert.equal(timedOut.ran, exact, 'timed-out dry run falls back to exact command');

    // Failed write leaves no temporary file in the cache folder (Decision 3).
    const failCacheDir = join(dir, 'fail-cache');
    const outIsDir = join(failCacheDir, listFileNameForSlot('test-1'));
    mkdirSync(outIsDir, { recursive: true });
    run([good], { outFile: outIsDir });
    assert.deepEqual(readdirSync(failCacheDir).filter((f) => f.includes('.tmp-')), [], 'failed write must leave no temp file');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a list that grew to its cap keeps the newest 1,500 entries and stays readable', () => {
  const dir = makeGitWorkspace();
  try {
    const file = join(dir, '.turbo/cache', listFileNameForSlot('test-1'));
    mkdirSync(join(dir, '.turbo/cache'), { recursive: true });
    const at = Date.now() - 60_000;
    const entries = Array.from({ length: 3000 }, (_, i) => ({ taskId: '@t/old#test', hash: i.toString(16).padStart(16, '0'), passedAt: at + i, runId: 100 }));
    writeFileSync(file, JSON.stringify({ version: 1, repository: REPO, prNumber: null, headSha: SHA_A, runId: 100, slot: 'test-1', entries }));
    const res = runWithPassedTasks({ cwd: dir, slot: 'test-1', command: ['pnpm', 'exec', 'turbo', 'run', 'test'], outFile: file, env: prEnv(), log: () => {} });
    assert.equal(res.exitCode, 0);
    const again = readPassedList(file, { slot: 'test-1', expected: { repository: REPO }, allowNullPr: true });
    assert.equal(again.ok, true, again.reason);
    assert.equal(again.entries.length, 1500, 'cap must be exactly 1,500 entries');
    assert.ok(readFileSync(file).length <= MAX_LIST_BYTES / 2);
    const ids = again.entries.map((e) => e.taskId);
    assert.ok(ids.includes('@t/a#test') && ids.includes('@t/b#test'), 'the new results are kept');
    assert.ok(again.entries.some((e) => e.hash === (2999).toString(16).padStart(16, '0')), 'the newest old one is kept');
    assert.ok(!again.entries.some((e) => e.hash === '0'.repeat(16)), 'the oldest one is dropped');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
