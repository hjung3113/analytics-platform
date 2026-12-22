// End-to-end fixtures for the verified-head architecture gate (#4464).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ARCH_DIR = fileURLToPath(new URL('./', import.meta.url));
const GATE_SCRIPT = 'tooling/architecture/check-gate.mjs';
const FIXTURE_SCRIPT = 'tooling/architecture/check-gate.test.mjs';
const SURFACES = 'tooling/architecture/check-boundaries.surfaces.json';
const BASELINE = 'tooling/architecture/check-boundaries.baseline.json';
const SCHEMA_OWNERS = 'tooling/architecture/check-boundaries.schema-owners.json';
const SCHEMA_BASELINE = 'tooling/architecture/check-boundaries.schema-baseline.json';
const GRAPH_BASELINE = 'tooling/architecture/check-boundaries.graph-baseline.json';
const OWNERS = 'tooling/architecture/owners.json';
const NODE_PIN = process.versions.node;
const GATE_FILES = ['check-gate.mjs', 'snapshot.mjs'];

const BASE_OWNERS = {
  roles: { web: { description: 'Web.', allow: [] } },
  owners: { 'apps/web': 'web' },
  serverModules: {
    roles: { 'server-platform': { description: 'Platform.', allow: ['server-platform'] } },
    modules: {},
  },
};

const BASE_SURFACES = {
  surfaces: [
    { target: 'modules/alpha/index.ts#readAlpha', reason: 'Synthetic read', typeOnly: false },
    { target: 'modules/beta/index.ts#readBeta', reason: 'Synthetic removable', typeOnly: true },
  ],
};
const BASE_BASELINE = {
  total: 2,
  pairs: [
    'apps/api/src/modules/beta/a.ts -> modules/alpha/internal.ts',
    'apps/api/src/modules/beta/b.ts -> modules/alpha/internal.ts',
  ],
};
const BASE_SCHEMA_OWNERS = {
  owners: [['widgets', 'alpha']],
  sharedReads: { widgets: 'Synthetic shared read reason' },
  writeExceptions: { 'beta/write.ts -> write widgets': 'Synthetic write exception' },
};
const BASE_SCHEMA_BASELINE = {
  total: 1,
  pairs: ['apps/api/src/modules/beta/read.ts -> import widgets'],
};
const MARKER_FIXTURE =
  "import { execFileSync } from 'node:child_process';\n" +
  "import { appendFileSync } from 'node:fs';\n" +
  "import { test } from 'node:test';\n" +
  "test('m', () => {\n" +
  '  if (!process.env.ARCH_MARKER_FILE) return;\n' +
  "  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();\n" +
  "  appendFileSync(process.env.ARCH_MARKER_FILE, JSON.stringify({ cwd: process.cwd(), sha, node: process.versions.node, hasSummary: Boolean(process.env.GITHUB_STEP_SUMMARY) }) + '\\n');\n" +
  '});\n';
const FAILING_FIXTURE =
  "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\n" +
  "test('f', () => { assert.fail('intentional fixture failure'); });\n";

const TEMPS = [];
let TPL = '';
const tmp = (p) => {
  const d = mkdtempSync(join(tmpdir(), p));
  TEMPS.push(d);
  return d;
};
const git = (cwd, ...args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Gate Test',
      GIT_AUTHOR_EMAIL: 'gate-test@example.invalid',
      GIT_COMMITTER_NAME: 'Gate Test',
      GIT_COMMITTER_EMAIL: 'gate-test@example.invalid',
    },
  }).trim();
const write = (root, rel, val) => {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(
    abs,
    Buffer.isBuffer(val) || typeof val === 'string' ? val : `${JSON.stringify(val, null, 2)}\n`,
  );
};
const syncSources = (dir) => {
  for (const name of GATE_FILES)
    write(dir, `tooling/architecture/${name}`, readFileSync(join(ARCH_DIR, name), 'utf8'));
  write(dir, FIXTURE_SCRIPT, MARKER_FIXTURE);
};
const commit = (cwd, msg) => {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '--allow-empty', '-m', msg);
  return git(cwd, 'rev-parse', 'HEAD');
};
const clone = () => {
  const d = tmp('arch-r-');
  cpSync(TPL, d, { recursive: true });
  syncSources(d);
  return d;
};
const readRuns = (marker) =>
  existsSync(marker)
    ? readFileSync(marker, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];

function fakeBin(scripts) {
  const dir = tmp('arch-bin-');
  for (const [name, body] of Object.entries(scripts)) {
    const abs = join(dir, name);
    writeFileSync(abs, `#!/bin/sh\n${body}\n`);
    chmodSync(abs, 0o755);
  }
  return dir;
}

const worktreePaths = (repo) =>
  git(repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => realpathSync(line.slice(9)));

function runGate(cwd, args, envExtra = {}, script = join(cwd, GATE_SCRIPT)) {
  const marker = join(tmp('arch-m-'), 'runs.log');
  const env = { ...process.env, ARCH_MARKER_FILE: marker, ...envExtra };
  const res = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env });
  return { ...res, output: `${res.stdout ?? ''}${res.stderr ?? ''}`, runs: readRuns(marker) };
}
const runPr = (cwd, base, head, extra = [], envExtra = {}) =>
  runGate(
    cwd,
    [
      '--root',
      cwd,
      '--event',
      'pull_request',
      '--base',
      base,
      '--head',
      head,
      '--fixtures',
      FIXTURE_SCRIPT,
      ...extra,
    ],
    envExtra,
  );
const growthOf = (output) =>
  output
    .split('\n')
    .filter((line) => line.startsWith('[arch-gate]   + '))
    .map((line) => line.slice('[arch-gate]   + '.length))
    .sort();
/** A feature branch off `base` whose only change is `mutate`, run as a PR. */
function policyPr(mutate, envExtra = {}) {
  const repo = clone();
  const base = commit(repo, 'base');
  git(repo, 'checkout', '-b', 'feature');
  mutate(repo);
  const head = commit(repo, 'feat: policy change');
  return { repo, base, head, res: runPr(repo, base, head, [], envExtra) };
}
function extractCiStep() {
  const ci = readFileSync(join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  const marker = '      - name: Architecture gate (verified head and approval)\n';
  const i = ci.indexOf(marker);
  assert.ok(i >= 0, 'ci.yml missing Architecture gate step');
  const runIdx = ci.indexOf('        run: |\n', i);
  const body = [];
  for (const line of ci.slice(runIdx + 15).split('\n')) {
    if (line.length > 0 && !line.startsWith('          ')) break;
    body.push(line.startsWith('          ') ? line.slice(10) : '');
  }
  return body.join('\n');
}

before(() => {
  TPL = tmp('arch-tpl-');
  git(TPL, 'init', '-b', 'main');
  git(TPL, 'config', 'core.autocrlf', 'false');
  write(TPL, '.nvmrc', `${NODE_PIN}\n`);
  write(TPL, 'package.json', { name: 'gate-test-root', private: true });
  write(TPL, 'pnpm-workspace.yaml', 'packages:\n  - apps/*\n');
  write(TPL, 'ops/platform-api/paths.mjs', "export const FEATURE_BACKEND = 'apps/platform-api';\n");
  write(TPL, 'apps/web/package.json', { name: '@test/web', private: true });
  write(TPL, SURFACES, BASE_SURFACES);
  write(TPL, BASELINE, BASE_BASELINE);
  write(TPL, SCHEMA_OWNERS, BASE_SCHEMA_OWNERS);
  write(TPL, SCHEMA_BASELINE, BASE_SCHEMA_BASELINE);
  write(TPL, GRAPH_BASELINE, { total: 0, pairs: [] });
  write(TPL, OWNERS, BASE_OWNERS);
  write(TPL, 'apps/web/src/dev/sample-plugin.ts', 'export const plugin = 1;\n');
  syncSources(TPL);
  commit(TPL, 'template');
});
after(() => {
  for (const d of TEMPS) rmSync(d, { recursive: true, force: true });
});

test('provenance rejects mismatched head, dirty tree, shallow history, ambiguous merge-base, symlinked inputs, and pin mismatches without running fixtures', () => {
  const repo = clone();
  const base = commit(repo, 'base');
  git(repo, 'checkout', '-b', 'feature');
  write(repo, 'apps/web/src/dev/sample-plugin.ts', 'export const plugin = 2;\n');
  const head = commit(repo, 'ordinary change');
  const detached = tmp('arch-det-');
  git(repo, 'worktree', 'add', '--detach', detached, head);
  try {
    const ok = runPr(detached, base, head, ['--merge-nvmrc', join(repo, '.nvmrc')]);
    assert.equal(ok.status, 0, ok.output);
    assert.equal(ok.runs.length, 1);

    const mergeHead = commit(repo, 'synthetic merge');
    git(repo, 'checkout', '--detach', mergeHead);
    const mismatch = runPr(repo, base, head);
    assert.equal(mismatch.status, 2, mismatch.output);
    assert.match(mismatch.output, /head-mismatch/);
    assert.equal(mismatch.runs.length, 0);

    write(detached, 'apps/web/src/dev/sample-plugin.ts', 'export const plugin = 99;\n');
    const dirty1 = runPr(detached, base, head);
    assert.equal(dirty1.status, 2);
    assert.match(dirty1.output, /dirty-checkout/);
    assert.equal(dirty1.runs.length, 0);
    git(detached, 'add', 'apps/web/src/dev/sample-plugin.ts');
    const dirty2 = runPr(detached, base, head);
    assert.equal(dirty2.status, 2);
    assert.match(dirty2.output, /dirty-checkout/);
    assert.equal(dirty2.runs.length, 0);
    git(detached, 'reset', '--hard', head);

    const otherPin = join(tmp('arch-pin-'), '.nvmrc');
    writeFileSync(otherPin, '99.0.0\n');
    const pinDiff = runPr(detached, base, head, ['--merge-nvmrc', otherPin]);
    assert.equal(pinDiff.status, 2, pinDiff.output);
    assert.match(pinDiff.output, /pin-mismatch/);
    assert.equal(pinDiff.runs.length, 0);
  } finally {
    git(repo, 'worktree', 'remove', '--force', detached);
  }

  const pinRepo = clone();
  const pinBase = commit(pinRepo, 'pin base');
  git(pinRepo, 'checkout', '-b', 'pin');
  write(pinRepo, '.nvmrc', '99.1.2\n');
  const pinRes = runPr(pinRepo, pinBase, commit(pinRepo, 'bad pin'));
  assert.equal(pinRes.status, 2);
  assert.match(pinRes.output, /pin-mismatch/);
  assert.equal(pinRes.runs.length, 0);
  write(pinRepo, '.nvmrc', `${NODE_PIN}\nextra\n`);
  const extraRes = runPr(pinRepo, pinBase, commit(pinRepo, 'extra line'));
  assert.equal(extraRes.status, 2);
  assert.match(extraRes.output, /nvmrc/);
  assert.equal(extraRes.runs.length, 0);

  const symRepo = clone();
  const symBase = commit(symRepo, 'sym base');
  git(symRepo, 'checkout', '-b', 'sym');
  write(symRepo, 'real-fixture.mjs', MARKER_FIXTURE);
  unlinkSync(join(symRepo, FIXTURE_SCRIPT));
  symlinkSync('../../real-fixture.mjs', join(symRepo, FIXTURE_SCRIPT));
  const symRes = runPr(symRepo, symBase, commit(symRepo, 'symlink fixture'));
  assert.equal(symRes.status, 2);
  assert.match(symRes.output, /unexpected-git-mode/);
  assert.equal(symRes.runs.length, 0);

  const src = clone();
  const sb = commit(src, 'sb');
  git(src, 'checkout', '-b', 'feat');
  write(src, 'n.txt', 'x\n');
  const sh = commit(src, 'sh');
  const shallow = tmp('arch-sh-');
  git(shallow, 'clone', '--depth=1', '--branch', 'feat', `file://${src}`, shallow);
  const shRes = runPr(shallow, sb, sh);
  assert.equal(shRes.status, 2);
  assert.match(shRes.output, /shallow-history/);
  assert.equal(shRes.runs.length, 0);

  const cc = clone();
  const rc = commit(cc, 'root');
  git(cc, 'checkout', '-b', 'a', rc);
  write(cc, 'a.txt', 'a\n');
  const a1 = commit(cc, 'a1');
  git(cc, 'checkout', '-b', 'b', rc);
  write(cc, 'b.txt', 'b\n');
  const b1 = commit(cc, 'b1');
  git(cc, 'checkout', 'a');
  git(cc, 'merge', '--no-ff', '--no-edit', b1);
  const a2 = git(cc, 'rev-parse', 'HEAD');
  git(cc, 'checkout', 'b');
  git(cc, 'merge', '--no-ff', '--no-edit', a1);
  const b2 = git(cc, 'rev-parse', 'HEAD');
  const ambRes = runPr(cc, a2, b2);
  assert.equal(ambRes.status, 2);
  assert.match(ambRes.output, /invalid-merge-base/);
  assert.equal(ambRes.runs.length, 0);

  const bomPinRepo = clone();
  const bomPinBase = commit(bomPinRepo, 'bom pin base');
  git(bomPinRepo, 'checkout', '-b', 'bom-pin');
  write(
    bomPinRepo,
    '.nvmrc',
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${NODE_PIN}\n`)]),
  );
  const bomPinRes = runPr(bomPinRepo, bomPinBase, commit(bomPinRepo, 'bom nvmrc'));
  assert.equal(bomPinRes.status, 2, bomPinRes.output);
  assert.match(bomPinRes.output, /invalid-nvmrc/);
  assert.equal(bomPinRes.runs.length, 0);

  // --root is bound to the checkout of the running CLI.
  const rootMismatch = runGate(
    repo,
    ['--root', repo, '--event', 'pull_request', '--base', base, '--head', head],
    {},
    join(ARCH_DIR, 'check-gate.mjs'),
  );
  assert.equal(rootMismatch.status, 2, rootMismatch.output);
  assert.match(rootMismatch.output, /--root must match/);
});

test('growth summary lists each new grant on stdout and in the step summary and never fails the job', () => {
  const summaryFile = join(tmp('arch-sum-'), 'summary.md');
  const { res } = policyPr(
    (repo) => {
      const owners = structuredClone(BASE_OWNERS);
      owners.roles.web.allow = ['web'];
      owners.roles.worker = { description: 'Worker.', allow: [] };
      owners.owners = { 'apps/web': 'worker', 'apps/worker': 'worker' };
      write(repo, OWNERS, owners);
      write(repo, SURFACES, {
        surfaces: [
          ...BASE_SURFACES.surfaces,
          { target: 'modules/gamma/index.ts#g', reason: 'Added', typeOnly: false },
        ],
      });
      write(repo, BASELINE, { total: 3, pairs: [...BASE_BASELINE.pairs, 'c.ts -> d.ts'] });
      write(repo, SCHEMA_OWNERS, {
        ...BASE_SCHEMA_OWNERS,
        sharedReads: { ...BASE_SCHEMA_OWNERS.sharedReads, gadgets: 'Another shared read' },
      });
    },
    { GITHUB_STEP_SUMMARY: summaryFile },
  );
  assert.equal(res.status, 0, res.output);
  assert.deepEqual(
    growthOf(res.output),
    [
      `${BASELINE}: pairs: c.ts -> d.ts`,
      `${SCHEMA_OWNERS}: sharedReads: gadgets`,
      `${SURFACES}: surfaces: {"target":"modules/gamma/index.ts#g","typeOnly":false}`,
      `${OWNERS}: owners.apps/web = worker`,
      `${OWNERS}: owners.apps/worker = worker`,
      `${OWNERS}: roles.web.allow: web`,
      `${OWNERS}: roles.worker`,
    ].sort(),
  );
  const summary = readFileSync(summaryFile, 'utf8');
  assert.match(summary, /### Architecture gate/);
  for (const line of growthOf(res.output)) assert.ok(summary.includes(line), line);
  assert.equal(res.runs[0].hasSummary, false, 'fixture child must not inherit GITHUB_STEP_SUMMARY');
});

test('reason, description, formatting and shrink changes add no growth; a rebase onto a newer base needs nothing', () => {
  const { repo, res } = policyPr((dir) => {
    write(
      dir,
      SURFACES,
      `${JSON.stringify({ surfaces: [{ ...BASE_SURFACES.surfaces[0], reason: 'Reworded' }] })}\n`,
    );
    write(dir, BASELINE, { total: 1, pairs: [BASE_BASELINE.pairs[0]] });
    write(dir, SCHEMA_OWNERS, { ...BASE_SCHEMA_OWNERS, sharedReads: { widgets: 'Reworded' } });
    const owners = structuredClone(BASE_OWNERS);
    owners.roles.web.description = 'Reworded.';
    write(dir, OWNERS, owners);
  });
  assert.equal(res.status, 0, res.output);
  assert.deepEqual(growthOf(res.output), []);
  assert.match(res.output, /policy growth since [0-9a-f]+: none/);

  git(repo, 'checkout', 'main');
  write(repo, 'base-move.txt', 'x\n');
  const newBase = commit(repo, 'main move');
  git(repo, 'checkout', 'feature');
  git(repo, 'rebase', 'main');
  const rebased = runPr(repo, newBase, git(repo, 'rev-parse', 'HEAD'));
  assert.equal(rebased.status, 0, rebased.output);
});

test('a policy file new since the merge-base lists all its grants; an unreadable base side is reported and does not fail', () => {
  const fresh = clone();
  unlinkSync(join(fresh, GRAPH_BASELINE));
  const freshBase = commit(fresh, 'no graph baseline yet');
  git(fresh, 'checkout', '-b', 'add');
  write(fresh, GRAPH_BASELINE, { total: 1, pairs: ['direction: a.ts -> b'] });
  const added = runPr(fresh, freshBase, commit(fresh, 'add graph baseline'));
  assert.equal(added.status, 0, added.output);
  assert.deepEqual(growthOf(added.output), [`${GRAPH_BASELINE}: pairs: direction: a.ts -> b`]);

  const repo = clone();
  const base = commit(repo, 'acq base');
  const oid = git(repo, 'rev-parse', `${base}:${SURFACES}`);
  git(repo, 'checkout', '-b', 'acq');
  write(repo, SURFACES, { surfaces: [BASE_SURFACES.surfaces[0]] });
  const head = commit(repo, 'change');
  unlinkSync(join(repo, '.git/objects', oid.slice(0, 2), oid.slice(2)));
  const res = runPr(repo, base, head);
  assert.equal(res.status, 0, res.output);
  assert.deepEqual(
    growthOf(res.output).map((line) => line.split(' (')[0]),
    [`${SURFACES}: not compared`],
  );
  assert.equal(res.runs.length, 1);
});

test('fixtures run only when asked for, and a failing fixture exits 1', () => {
  const repo = clone();
  const head = commit(repo, 'main');
  const plain = runGate(repo, ['--root', repo, '--event', 'push', '--head', head]);
  assert.equal(plain.status, 0, plain.output);
  assert.equal(plain.runs.length, 0);
  assert.match(plain.output, /policy growth: not compared \(no base commit\)/);

  write(repo, FIXTURE_SCRIPT, FAILING_FIXTURE);
  const bad = runGate(repo, [
    '--root',
    repo,
    '--event',
    'push',
    '--head',
    commit(repo, 'fail'),
    '--fixtures',
    FIXTURE_SCRIPT,
  ]);
  assert.equal(bad.status, 1);
  assert.match(bad.output, /intentional fixture failure/);
});

test('non-PR events check provenance and run fixtures without inventing PR ancestry; every policy file must be committed', () => {
  const repo = clone();
  const head = commit(repo, 'main');
  for (const ev of ['push', 'workflow_dispatch', 'release']) {
    const res = runGate(repo, [
      '--root',
      repo,
      '--event',
      ev,
      '--head',
      head,
      '--fixtures',
      FIXTURE_SCRIPT,
    ]);
    assert.equal(res.status, 0, res.output);
    assert.equal(res.runs.length, 1);
  }
  unlinkSync(join(repo, SURFACES));
  const bad = runGate(repo, [
    '--root',
    repo,
    '--event',
    'push',
    '--head',
    commit(repo, 'rm'),
    '--fixtures',
    FIXTURE_SCRIPT,
  ]);
  assert.equal(bad.status, 2);
  assert.match(bad.output, /missing-head-file/);
  assert.equal(bad.runs.length, 0);
});

test('extracted ci.yml step runs cleanly on bash 3.2 and enforces provenance and cleanup', () => {
  const step = extractCiStep();
  assert.equal(spawnSync('/bin/bash', ['-n'], { input: step, encoding: 'utf8' }).status, 0);
  const runStep = (cwd, env, envExtra = {}) => {
    const marker = join(tmp('arch-cm-'), 'runs.log');
    const rt = tmp('arch-rt-');
    const res = spawnSync('/bin/bash', ['-c', step], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, RUNNER_TEMP: rt, ARCH_MARKER_FILE: marker, ...env, ...envExtra },
    });
    return {
      ...res,
      rt,
      output: `${res.stdout ?? ''}${res.stderr ?? ''}`,
      runs: readRuns(marker),
      leftovers: readdirSync(rt).filter((n) => n.startsWith('arch-head.')),
    };
  };
  const repo = clone();
  const base = commit(repo, 'ci base');
  git(repo, 'checkout', '-b', 'ci-pr');
  write(repo, 'apps/web/src/dev/sample-plugin.ts', 'export const plugin = 4;\n');
  const head = commit(repo, 'change');
  // Distinct merge checkout in repo so event-head selection is observable.
  git(repo, 'checkout', '-b', 'ci-merge', base);
  write(repo, 'merge-only.txt', 'merge\n');
  const mergeSha = commit(repo, 'synthetic merge');
  assert.notEqual(mergeSha, head);

  const ok = runStep(repo, {
    ARCH_EVENT: 'pull_request',
    ARCH_BASE_SHA: base,
    ARCH_HEAD_SHA: head,
    ARCH_PUSH_SHA: mergeSha,
  });
  assert.equal(ok.status, 0, ok.output);
  assert.equal(ok.runs.length, 1);
  assert.equal(ok.runs[0].sha, head);
  assert.notEqual(ok.runs[0].sha, mergeSha);
  assert.ok(ok.runs[0].cwd.startsWith(realpathSync(ok.rt)));
  assert.notEqual(ok.runs[0].cwd, realpathSync(repo));
  assert.equal(ok.runs[0].node, NODE_PIN);
  assert.deepEqual(ok.leftovers, []);
  assert.deepEqual(worktreePaths(repo), [realpathSync(repo)]);

  const skipped = runStep(repo, {
    ARCH_EVENT: 'pull_request',
    ARCH_BASE_SHA: base,
    ARCH_HEAD_SHA: head,
    ARCH_PUSH_SHA: mergeSha,
    ARCH_SELF_TESTS: 'false',
  });
  assert.equal(skipped.status, 0, skipped.output);
  assert.equal(skipped.runs.length, 0);
  assert.match(skipped.output, /\[arch-gate\] pass /);

  git(repo, 'checkout', 'ci-pr');
  write(
    repo,
    FIXTURE_SCRIPT,
    `${MARKER_FIXTURE}${FAILING_FIXTURE.replace("import { test } from 'node:test';\n", '')}`,
  );
  const failing = commit(repo, 'failing fixture');
  git(repo, 'checkout', 'ci-merge');
  const fail = runStep(repo, {
    ARCH_EVENT: 'pull_request',
    ARCH_BASE_SHA: base,
    ARCH_HEAD_SHA: failing,
    ARCH_PUSH_SHA: mergeSha,
  });
  assert.equal(fail.status, 1, fail.output);
  assert.equal(fail.runs.length, 1);
  assert.equal(fail.runs[0].sha, failing);
  assert.deepEqual(fail.leftovers, []);
  assert.deepEqual(worktreePaths(repo), [realpathSync(repo)]);

  // Cleanup fallback prunes registration and never masks the gate exit status.
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const rmFailGit = fakeBin({
    git: `if [ "$1" = "worktree" ] && [ "$2" = "remove" ]; then echo "simulated remove failure" >&2; exit 1; fi\nexec "${realGit}" "$@"`,
  });
  const cf1 = runStep(
    repo,
    {
      ARCH_EVENT: 'pull_request',
      ARCH_BASE_SHA: base,
      ARCH_HEAD_SHA: failing,
      ARCH_PUSH_SHA: mergeSha,
    },
    { PATH: `${rmFailGit}:${process.env.PATH}` },
  );
  assert.equal(cf1.status, 1, cf1.output);
  assert.match(cf1.output, /simulated remove failure/);
  assert.deepEqual(cf1.leftovers, []);
  assert.deepEqual(worktreePaths(repo), [realpathSync(repo)]);

  const rmBothFail = fakeBin({
    git: `if [ "$1" = "worktree" ] && [ "$2" = "remove" ]; then echo "simulated remove failure" >&2; exit 1; fi\nexec "${realGit}" "$@"`,
    rm: 'echo "simulated rm failure" >&2; exit 1',
  });
  const cf2 = runStep(
    repo,
    {
      ARCH_EVENT: 'pull_request',
      ARCH_BASE_SHA: base,
      ARCH_HEAD_SHA: failing,
      ARCH_PUSH_SHA: mergeSha,
    },
    { PATH: `${rmBothFail}:${process.env.PATH}` },
  );
  assert.equal(cf2.status, 1, cf2.output);
  assert.match(cf2.output, /simulated remove failure/);
  assert.match(cf2.output, /rm -rf failed/);
  rmSync(cf2.rt, { recursive: true, force: true });
  git(repo, 'worktree', 'prune');
  assert.deepEqual(worktreePaths(repo), [realpathSync(repo)]);

  const sr = clone();
  const sb = commit(sr, 'sb');
  git(sr, 'checkout', '-b', 'sym');
  write(sr, 'real-gate.mjs', readFileSync(join(ARCH_DIR, 'check-gate.mjs'), 'utf8'));
  unlinkSync(join(sr, GATE_SCRIPT));
  symlinkSync('../../real-gate.mjs', join(sr, GATE_SCRIPT));
  const sh = commit(sr, 'sym');
  const sf = runStep(sr, {
    ARCH_EVENT: 'pull_request',
    ARCH_BASE_SHA: sb,
    ARCH_HEAD_SHA: sh,
    ARCH_PUSH_SHA: sb,
  });
  assert.equal(sf.status, 2, sf.output);
  assert.equal(sf.runs.length, 0);
  assert.deepEqual(sf.leftovers, []);
  assert.deepEqual(worktreePaths(sr), [realpathSync(sr)]);
  assert.equal(lstatSync(join(sr, GATE_SCRIPT)).isSymbolicLink(), true);

  for (const ev of ['push', 'workflow_dispatch']) {
    const pr = clone();
    const ph = commit(pr, ev);
    const po = runStep(pr, {
      ARCH_EVENT: ev,
      ARCH_BASE_SHA: '',
      ARCH_HEAD_SHA: '',
      ARCH_PUSH_SHA: ph,
    });
    assert.equal(po.status, 0, po.output);
    assert.equal(po.runs.length, 1);
    assert.equal(po.runs[0].sha, ph);
    assert.equal(po.runs[0].cwd, realpathSync(pr));
    assert.equal(po.runs[0].node, NODE_PIN);
    assert.deepEqual(po.leftovers, []);
  }
});
