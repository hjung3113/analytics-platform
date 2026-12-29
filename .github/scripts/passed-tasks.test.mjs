import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import {
  ALLOWED_TASKS,
  MAX_AGE_MS,
  MAX_LIST_BYTES,
  artifactNameForSlot,
  findPassedRun,
  isKnownHumanUser,
  listFileNameForSlot,
  readPassedList,
  runWithPassedTasks,
  selectCandidateRuns,
  selectMergedPr,
} from './passed-tasks.mjs';

const REPO = 'acme/analytics-platform';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const MERGE_SHA = 'c'.repeat(40);
const TURBO_BIN = resolve(process.cwd(), 'node_modules/.bin/turbo');

function makeGitWorkspace({ aScript = 'node -e "process.exit(0)"', bScript = 'node -e "process.exit(0)"', withBuild = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'passed-tasks-ws-'));
  writeFileSync(join(dir, '.gitignore'), 'dist/\n.turbo/\nran.log\n');
  writeFileSync(join(dir, '.npmrc'), 'verify-deps-before-run=false\n');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'tiny-root',
    private: true,
    packageManager: 'pnpm@11.1.1',
    workspaces: ['packages/*'],
  }));
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  writeFileSync(join(dir, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\nimporters:\n  .:\n    {}\n  packages/a:\n    {}\n  packages/b:\n    {}\n");
  writeFileSync(join(dir, 'turbo.json'), JSON.stringify({
    globalPassThroughEnv: ['VITEST_MAX_WORKERS'],
    tasks: {
      build: { outputs: ['dist/**'] },
      test: withBuild ? { dependsOn: ['^build'] } : {},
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
    GITHUB_REPOSITORY: REPO,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_RUN_ID: '200',
    GITHUB_RUN_ATTEMPT: '1',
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
      command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
      outFile: out1,
      env: prEnv({ GITHUB_RUN_ID: '100', GITHUB_RUN_ATTEMPT: '1' }),
    });
    assert.equal(r1.exitCode, 0);
    assert.equal(r1.skipped.length, 0);
    assert.equal(r1.ran, 2);
    assert.ok(existsSync(out1), 'first run must write passed list');

    // Second run with the first run's list: both tasks have same hash -> both skipped, nothing runs.
    const out2 = join(dir, '.turbo/cache', listFileNameForSlot('test-1'));
    const r2 = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
      prDir: prOutDir,
      outFile: out2,
      env: prEnv({
        GITHUB_RUN_ID: '200',
        PASSED_EXPECTED_RUN_ID: '100',
        PASSED_EXPECTED_RUN_ATTEMPT: '1',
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
      command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
      prDir: prOutDir,
      outFile: out2,
      env: prEnv({
        GITHUB_RUN_ID: '300',
        PASSED_EXPECTED_RUN_ID: '100',
        PASSED_EXPECTED_RUN_ATTEMPT: '1',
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
    aScript: 'node -e "process.exit(0)"',
    bScript: 'node -e "setTimeout(() => process.exit(2), 300)"',
  });
  const outDir = mkdtempSync(join(tmpdir(), 'passed-fail-'));
  try {
    const outFile = join(outDir, listFileNameForSlot('test-1'));
    const res = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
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
      command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
      outFile: out1,
      env: prEnv({ GITHUB_RUN_ID: '102' }),
    });
    assert.equal(r1.exitCode, 0);
    const saved1 = JSON.parse(readFileSync(out1, 'utf8'));
    assert.ok(saved1.entries.every((e) => ALLOWED_TASKS.has(e.task) && e.task === 'test'));
    assert.ok(!saved1.entries.some((e) => e.task === 'build' || e.taskId.endsWith('#build')));

    // Second run with no passed list (only Turbo's own local cache hit): cache hit counts as passed.
    const out2 = join(outDir, 'second.json');
    const r2 = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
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

test('real Turbo: another worker count or AP_TSC runs again, and expired (>7d) entry runs again', () => {
  const dir = makeGitWorkspace();
  const prDir = mkdtempSync(join(tmpdir(), 'passed-settings-'));
  try {
    const outFile = join(prDir, listFileNameForSlot('test-1'));
    const now0 = 1_750_000_000_000;
    const r1 = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
      outFile,
      env: prEnv({ GITHUB_RUN_ID: '100', VITEST_MAX_WORKERS: '4' }),
      now: () => now0,
    });
    assert.equal(r1.exitCode, 0);

    // Different worker count -> nothing skipped.
    const rWorkers = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
      prDir,
      env: prEnv({
        GITHUB_RUN_ID: '200',
        VITEST_MAX_WORKERS: '2',
        PASSED_EXPECTED_RUN_ID: '100',
        PASSED_EXPECTED_RUN_ATTEMPT: '1',
        PASSED_EXPECTED_HEAD_SHA: SHA_A,
        PASSED_EXPECTED_PR_NUMBER: '42',
      }),
      now: () => now0 + 1000,
    });
    assert.equal(rWorkers.skipped.length, 0);
    assert.equal(rWorkers.ran, 2);

    // Past 7 days -> nothing skipped.
    const rExpired = runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
      prDir,
      env: prEnv({
        GITHUB_RUN_ID: '201',
        VITEST_MAX_WORKERS: '4',
        PASSED_EXPECTED_RUN_ID: '100',
        PASSED_EXPECTED_RUN_ATTEMPT: '1',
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
      command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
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
        command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
        prDir,
        outFile,
        env: prEnv({
          GITHUB_RUN_ID: '200',
          PASSED_EXPECTED_RUN_ID: '100',
          PASSED_EXPECTED_RUN_ATTEMPT: '1',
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

test('broken, oversized, foreign, symlinked, or partly wrong list refuses the whole file and runs everything', () => {
  const dir = makeGitWorkspace();
  const baseOutDir = mkdtempSync(join(tmpdir(), 'passed-valid-'));
  try {
    const validFile = join(baseOutDir, listFileNameForSlot('test-1'));
    runWithPassedTasks({
      cwd: dir,
      slot: 'test-1',
      command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
      outFile: validFile,
      env: prEnv({ GITHUB_RUN_ID: '100', GITHUB_RUN_ATTEMPT: '1' }),
    });
    const validObj = JSON.parse(readFileSync(validFile, 'utf8'));

    const cases = [
      ['broken JSON', '{not json'],
      ['too large (>1 MB)', ' '.repeat(MAX_LIST_BYTES + 1)],
      ['foreign repository', JSON.stringify({ ...validObj, repository: 'evil/repo' })],
      ['foreign PR number', JSON.stringify({ ...validObj, prNumber: 999 })],
      ['foreign runId', JSON.stringify({ ...validObj, runId: 999 })],
      ['foreign runAttempt', JSON.stringify({ ...validObj, runAttempt: 9 })],
      ['foreign headSha', JSON.stringify({ ...validObj, headSha: SHA_B })],
      ['wrong slot', JSON.stringify({ ...validObj, slot: 'test-2' })],
      ['partly wrong: one bad hash in second entry', JSON.stringify({
        ...validObj,
        entries: [validObj.entries[0], { ...validObj.entries[1], hash: 'not-hex!' }],
      })],
      ['partly wrong: build task in entry', JSON.stringify({
        ...validObj,
        entries: [validObj.entries[0], { ...validObj.entries[1], task: 'build', taskId: '@t/b#build' }],
      })],
      ['partly wrong: missing settings key', JSON.stringify({
        ...validObj,
        entries: [validObj.entries[0], { ...validObj.entries[1], settings: { slot: 'test-1' } }],
      })],
    ];

    for (const [label, content] of cases) {
      const badDir = mkdtempSync(join(tmpdir(), 'passed-bad-'));
      try {
        writeFileSync(join(badDir, listFileNameForSlot('test-1')), content, 'utf8');
        const res = runWithPassedTasks({
          cwd: dir,
          slot: 'test-1',
          command: [TURBO_BIN, 'run', 'test', '--concurrency=2'],
          prDir: badDir,
          env: prEnv({
            GITHUB_RUN_ID: '200',
            PASSED_EXPECTED_RUN_ID: '100',
            PASSED_EXPECTED_RUN_ATTEMPT: '1',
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

    // Wrong filename and symlink are refused by readPassedList directly.
    const symDir = mkdtempSync(join(tmpdir(), 'passed-sym-'));
    try {
      symlinkSync(validFile, join(symDir, listFileNameForSlot('test-1')));
      const symRes = readPassedList(join(symDir, listFileNameForSlot('test-1')), {
        slot: 'test-1',
        expected: { repository: REPO, slot: 'test-1', prNumber: 42, headSha: SHA_A, runId: 100, runAttempt: 1 },
      });
      assert.equal(symRes.ok, false, 'symlinked list file must be refused');

      const wrongName = join(symDir, 'other.json');
      writeFileSync(wrongName, JSON.stringify(validObj), 'utf8');
      const nameRes = readPassedList(wrongName, {
        slot: 'test-1',
        expected: { repository: REPO, slot: 'test-1', prNumber: 42, headSha: SHA_A, runId: 100, runAttempt: 1 },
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

  // selectCandidateRuns refusals on pull_request, one at a time.
  const prOpts = { repo: REPO, prNumber: 42, headBranch: 'feat/x', currentRunId: 200 };
  assert.equal(selectCandidateRuns([makeRun()], prOpts).length, 1);
  assert.equal(selectCandidateRuns([makeRun({ path: '.github/workflows/other.yml' })], prOpts).length, 0, 'wrong workflow path');
  assert.equal(selectCandidateRuns([makeRun({ event: 'push' })], prOpts).length, 0, 'wrong event');
  assert.equal(selectCandidateRuns([makeRun({ repository: { full_name: 'other/repo' } })], prOpts).length, 0, 'wrong repository');
  assert.equal(selectCandidateRuns([makeRun({ head_repository: { full_name: 'fork/repo' } })], prOpts).length, 0, 'fork head_repository');
  assert.equal(selectCandidateRuns([makeRun({ actor: { login: 'bot[bot]', type: 'Bot' } })], prOpts).length, 0, 'bot actor');
  assert.equal(selectCandidateRuns([makeRun({ actor: null })], prOpts).length, 0, 'missing actor');
  assert.equal(selectCandidateRuns([makeRun({ actor: { login: 'org', type: 'Organization' } })], prOpts).length, 0, 'non-User actor');
  assert.equal(selectCandidateRuns([makeRun({ triggering_actor: { login: 'bot[bot]', type: 'Bot' } })], prOpts).length, 0, 'bot triggering_actor');
  assert.equal(selectCandidateRuns([makeRun({ triggering_actor: null })], prOpts).length, 0, 'missing triggering_actor');
  assert.equal(selectCandidateRuns([makeRun({ id: 200 })], prOpts).length, 0, 'equal run id');
  assert.equal(selectCandidateRuns([makeRun({ id: 201 })], prOpts).length, 0, 'higher run id');
  assert.equal(selectCandidateRuns([makeRun({ pull_requests: [{ number: 99 }] })], prOpts).length, 0, 'other PR number');
  assert.equal(selectCandidateRuns([makeRun({ pull_requests: [] })], prOpts).length, 0, 'empty pull_requests on PR event');
  assert.equal(selectCandidateRuns([makeRun({ status: 'in_progress' })], prOpts).length, 0, 'incomplete run');
  assert.equal(selectCandidateRuns([makeRun({ conclusion: 'cancelled' })], prOpts).length, 0, 'cancelled run');
  assert.equal(selectCandidateRuns([makeRun({ conclusion: 'failure' })], prOpts).length, 1, 'failed run allowed (passed siblings)');

  // selectCandidateRuns on push to main (headSha set).
  const mainOpts = { repo: REPO, prNumber: 42, headBranch: 'feat/x', headSha: SHA_A };
  assert.equal(selectCandidateRuns([makeRun({ pull_requests: [] })], mainOpts).length, 1, 'empty pull_requests allowed on merged head');
  assert.equal(selectCandidateRuns([makeRun({ pull_requests: [{ number: 42 }] })], mainOpts).length, 1, 'matching pull_requests allowed on merged head');
  assert.equal(selectCandidateRuns([makeRun({ pull_requests: [{ number: 99 }] })], mainOpts).length, 0, 'non-empty pull_requests naming another PR refused');
  assert.equal(selectCandidateRuns([makeRun({ head_sha: SHA_B, pull_requests: [] })], mainOpts).length, 0, 'wrong head_sha refused');

  // Newest run wins.
  const picked = selectCandidateRuns([makeRun({ id: 120 }), makeRun({ id: 180 }), makeRun({ id: 150 })], prOpts);
  assert.deepEqual(picked.map((r) => r.id), [180, 150, 120]);
});

test('findPassedRun stays within API call budget (<=1 PR, <=2 main) and validates slot', async () => {
  assert.equal(artifactNameForSlot('typecheck'), 'passed-tasks-typecheck');
  assert.equal(artifactNameForSlot('test-3'), 'passed-tasks-test-3');
  assert.throws(() => artifactNameForSlot('static'));

  // PR event: at most 1 API call.
  const prRes = await findPassedRun({
    slot: 'typecheck',
    env: prEnv({ GITHUB_TOKEN: 'tok', GITHUB_RUN_ID: '200' }),
    fetchImpl: async () => ({ ok: true, json: async () => ({ workflow_runs: [makeRun({ id: 150, run_attempt: 2 })] }) }),
  });
  assert.equal(prRes.ok, true);
  assert.equal(prRes.apiCalls, 1);
  assert.equal(prRes.run.id, 150);
  assert.equal(prRes.run.runAttempt, 2);

  // Main push event: at most 2 API calls.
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
      return { ok: true, json: async () => ({ workflow_runs: [makeRun({ id: 160, pull_requests: [] })] }) };
    },
  });
  assert.equal(mainRes.ok, true);
  assert.equal(mainRes.apiCalls, 2);
  assert.equal(calls, 2);
  assert.equal(mainRes.run.id, 160);
  assert.equal(mainRes.run.prNumber, 42);
});

test('a plan this script cannot read in full runs the exact command, never an empty success', () => {
  const dir = mkdtempSync(join(tmpdir(), 'passed-plan-'));
  try {
    const good = { taskId: '@t/a#test', task: 'test', package: '@t/a', command: 'node a', hash: '1'.repeat(16) };
    const passed = { version: 1, repository: REPO, prNumber: null, headSha: SHA_A, runId: 100, runAttempt: 1, slot: 'test-1', entries: [{
      taskId: good.taskId, task: 'test', hash: good.hash, passedAt: Date.now(), runId: 100,
      settings: { slot: 'test-1', vitestMaxWorkers: '4', nodeVersion: process.version, os: 'ubuntu24', arch: process.arch, apTsc: '' },
    }] };
    mkdirSync(join(dir, 'cache'));
    writeFileSync(join(dir, 'cache', listFileNameForSlot('test-1')), JSON.stringify(passed));
    // Stands in for Turbo: prints the plan for a dry run, notes the arguments of a real one.
    const fake = join(dir, 'turbo.mjs');
    writeFileSync(fake, `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--dry=json')) process.stdout.write(readFileSync('plan.json', 'utf8'));
else appendFileSync('ran.log', args.join(' ') + '\\n');
`, { mode: 0o755 });
    const run = (tasks) => {
      writeFileSync(join(dir, 'plan.json'), JSON.stringify({ tasks }));
      writeFileSync(join(dir, 'ran.log'), '');
      const res = runWithPassedTasks({ cwd: dir, slot: 'test-1', command: [fake, 'run', 'test', '--filter=./x'], cacheDir: 'cache', env: prEnv(), log: () => {} });
      return { ...res, ran: readFileSync(join(dir, 'ran.log'), 'utf8') };
    };
    assert.deepEqual([run([good]).skipped.length, run([good]).ran], [1, ''], 'the readable plan is used');
    const exact = 'run test --filter=./x\n';
    assert.equal(run([]).ran, exact, 'an empty plan');
    assert.equal(run([{ ...good, taskId: '@t/a#build', task: 'build' }]).ran, exact, 'no task of the slot');
    for (const [label, bad] of Object.entries({
      'no hash': { hash: undefined }, 'another hash form': { hash: 'f'.repeat(64) }, 'no package': { package: undefined }, 'no task id': { taskId: undefined }, 'no command': { command: undefined },
    })) {
      const res = run([good, { ...good, taskId: '@t/b#test', package: '@t/b', ...bad }]);
      assert.equal(res.ran, exact, label);
      assert.equal(res.skipped.length, 0, label);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a list that grew to its cap keeps the newest entries and stays readable', () => {
  const dir = makeGitWorkspace();
  try {
    const file = join(dir, '.turbo/cache', listFileNameForSlot('test-1'));
    mkdirSync(join(dir, '.turbo/cache'), { recursive: true });
    const at = Date.now() - 60_000;
    const settings = { slot: 'test-1', vitestMaxWorkers: '4', nodeVersion: process.version, os: 'ubuntu24', arch: process.arch, apTsc: '' };
    const entries = Array.from({ length: 3000 }, (_, i) => ({ taskId: '@t/old#test', task: 'test', hash: i.toString(16).padStart(16, '0'), passedAt: at + i, runId: 100, settings }));
    writeFileSync(file, JSON.stringify({ version: 1, repository: REPO, prNumber: null, headSha: SHA_A, runId: 100, runAttempt: 1, slot: 'test-1', entries }));
    const res = runWithPassedTasks({ cwd: dir, slot: 'test-1', command: [TURBO_BIN, 'run', 'test'], outFile: file, env: prEnv(), log: () => {} });
    assert.equal(res.exitCode, 0);
    const again = readPassedList(file, { slot: 'test-1', allowNullPr: true });
    assert.equal(again.ok, true, again.reason);
    assert.ok(readFileSync(file).length <= MAX_LIST_BYTES / 2);
    const ids = again.entries.map((e) => e.taskId);
    assert.ok(ids.includes('@t/a#test') && ids.includes('@t/b#test'), 'the new results are kept');
    assert.ok(again.entries.some((e) => e.hash === (2999).toString(16).padStart(16, '0')), 'the newest old one is kept');
    assert.ok(!again.entries.some((e) => e.hash === '0'.repeat(16)), 'the oldest one is dropped');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
