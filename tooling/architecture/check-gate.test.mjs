// End-to-end fixtures for the full verified-head architecture gate (#4464 PR 2, option f).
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
import { loadBaseline } from './baseline.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ARCH_DIR = fileURLToPath(new URL('./', import.meta.url));
const GATE_SCRIPT = 'tooling/architecture/check-gate.mjs';
const FIXTURE_SCRIPT = 'tooling/architecture/check-gate.test.mjs';
const SURFACES = 'tooling/architecture/check-boundaries.surfaces.json';
const BASELINE = 'tooling/architecture/check-boundaries.baseline.json';
const SCHEMA_OWNERS = 'tooling/architecture/check-boundaries.schema-owners.json';
const SCHEMA_BASELINE = 'tooling/architecture/check-boundaries.schema-baseline.json';
const OWNERS = 'tooling/architecture/owners.json';
const OLD_SURFACES = 'ops/platform-api/scripts/check-boundaries.surfaces.json';
const OLD_BASELINE = 'ops/platform-api/scripts/check-boundaries.baseline.json';
const OLD_SCHEMA_OWNERS = 'ops/platform-api/scripts/check-boundaries.schema-owners.json';
const OLD_SCHEMA_BASELINE = 'ops/platform-api/scripts/check-boundaries.schema-baseline.json';
const TRAILER_KEY = 'Architecture-Policy-Growth';
const NODE_PIN = process.versions.node;
const GATE_FILES = ['check-gate.mjs', 'snapshot.mjs', 'policy-approval.mjs', 'owners.mjs'];

const BASE_OWNERS = {
  schemaVersion: 1,
  devToolRoles: [],
  roles: {
    web: {
      description: 'Web.',
      allow: [],
      allowDev: [],
      allowPeer: [],
      allowedPeerExternals: [],
      allowedEntryFields: [],
      allowedExports: [],
    },
  },
  ownerPublicEntries: {},
  owners: { 'apps/web': 'web' },
  rootManifest: {
    role: 'web',
    disposition: 'workspace-root',
    allowedFields: ['name', 'private'],
  },
  supportedContexts: {},
  nonWorkspaceManifestDispositions: {},
  ignoredTopLevelDirs: ['ops', 'tooling'],
  packageShapedPrefixes: ['apps/', 'menus/', 'packages/', 'platform/'],
  devMockRoots: { directories: ['apps/web/src/dev'], menuMockSubdir: 'src/mock', reason: 'Dev.' },
  allowedExternalAliases: [],
  serverModules: {
    root: 'apps/platform-api/src/modules',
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
const amend = (cwd, msg) => {
  git(cwd, 'commit', '--amend', '--allow-empty', '-m', msg);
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

function runGate(cwd, args, envExtra = {}) {
  const marker = join(tmp('arch-m-'), 'runs.log');
  const env = {
    ...process.env,
    ARCH_MARKER_FILE: marker,
    ARCH_GATE_TEST_ALLOW_EXTERNAL_ROOT: '1',
    ...envExtra,
  };
  for (const [k, v] of Object.entries(envExtra)) if (v === undefined) delete env[k];
  const res = spawnSync(process.execPath, [join(ARCH_DIR, 'check-gate.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
    env,
  });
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
function printDigest(cwd, base, head) {
  const res = runGate(cwd, [
    '--root',
    cwd,
    '--event',
    'pull_request',
    '--base',
    base,
    '--head',
    head,
    '--print-digest',
  ]);
  assert.equal(res.status, 0, res.output);
  const m = /digest:\s*([0-9a-f]{64})/.exec(res.output);
  assert.ok(m, res.output);
  return m[1];
}
function growthRepo(tag) {
  const repo = clone();
  const base = commit(repo, `base ${tag}`);
  git(repo, 'checkout', '-b', 'feature');
  write(repo, SURFACES, {
    surfaces: [
      ...BASE_SURFACES.surfaces,
      { target: 'modules/gamma/index.ts#g', reason: 'Added', typeOnly: false },
    ],
  });
  return { repo, base, head: commit(repo, 'feat: add surface') };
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

  // --root is bound to the running CLI checkout unless test harness opts out.
  const rootMismatch = runGate(
    repo,
    ['--root', repo, '--event', 'pull_request', '--base', base, '--head', head],
    { ARCH_GATE_TEST_ALLOW_EXTERNAL_ROOT: undefined },
  );
  assert.equal(rootMismatch.status, 2, rootMismatch.output);
  assert.match(rootMismatch.output, /--root must match/);
  assert.equal(rootMismatch.runs.length, 0);

  // --local is refused whenever CI is present (any value, including empty).
  for (const ciVal of ['', '1', 'true']) {
    const refused = runGate(
      repo,
      [
        '--root',
        repo,
        '--event',
        'pull_request',
        '--base',
        base,
        '--head',
        head,
        '--print-digest',
        '--local',
      ],
      { CI: ciVal },
    );
    assert.equal(refused.status, 2, `CI=${JSON.stringify(ciVal)}:\n${refused.output}`);
    assert.match(refused.output, /--local is not permitted in CI/);
  }
  const localOk = runGate(
    repo,
    [
      '--root',
      repo,
      '--event',
      'pull_request',
      '--base',
      base,
      '--head',
      head,
      '--print-digest',
      '--local',
    ],
    { CI: undefined },
  );
  assert.equal(localOk.status, 0, localOk.output);
  assert.match(localOk.output, /digest:\s*[0-9a-f]{64}/);
});

test('base advance with fixed head and merge-base invalidates approval digest', () => {
  const { repo, base, head } = growthRepo('base-adv');
  const oldDigest = printDigest(repo, base, head);
  const approved = amend(repo, `feat\n\n${TRAILER_KEY}: #1 v2 ${oldDigest} ok`);
  assert.equal(runPr(repo, base, approved).status, 0);

  git(repo, 'checkout', 'main');
  write(repo, 'base-move.txt', 'x\n');
  const advBase = commit(repo, 'main move');
  git(repo, 'checkout', approved);
  assert.equal(git(repo, 'merge-base', advBase, approved), base);
  const stale = runPr(repo, advBase, approved);
  assert.equal(stale.status, 1, stale.output);
  assert.match(stale.output, /trailer-digest-mismatch/);
  assert.equal(stale.runs.length, 1);

  const newDigest = printDigest(repo, advBase, approved);
  assert.notEqual(newDigest, oldDigest);
  assert.equal(
    runPr(repo, advBase, amend(repo, `feat\n\n${TRAILER_KEY}: #1 v2 ${newDigest} ok`)).status,
    0,
  );
});

test('partial base absence fails exit 2 and joint-absence bootstrap requires approval', () => {
  const pRepo = clone();
  unlinkSync(join(pRepo, BASELINE));
  const pBase = commit(pRepo, 'partial base');
  git(pRepo, 'checkout', '-b', 'fix');
  write(pRepo, BASELINE, BASE_BASELINE);
  const pRes = runPr(pRepo, pBase, commit(pRepo, 'restore'));
  assert.equal(pRes.status, 2);
  assert.match(pRes.output, /partial-base-state/);
  assert.equal(pRes.runs.length, 1);

  const bRepo = clone();
  for (const f of [SURFACES, BASELINE, SCHEMA_OWNERS, SCHEMA_BASELINE]) unlinkSync(join(bRepo, f));
  const bBase = commit(bRepo, 'empty base');
  git(bRepo, 'checkout', '-b', 'boot');
  write(bRepo, SURFACES, BASE_SURFACES);
  write(bRepo, BASELINE, BASE_BASELINE);
  write(bRepo, SCHEMA_OWNERS, BASE_SCHEMA_OWNERS);
  write(bRepo, SCHEMA_BASELINE, BASE_SCHEMA_BASELINE);
  const bHead = commit(bRepo, 'bootstrap');
  const noTr = runPr(bRepo, bBase, bHead);
  assert.equal(noTr.status, 1);
  assert.match(noTr.output, /missing-trailer/);
  const d = printDigest(bRepo, bBase, bHead);
  assert.equal(
    runPr(bRepo, bBase, amend(bRepo, `boot\n\n${TRAILER_KEY}: #4464 v2 ${d} boot`)).status,
    0,
  );

  // Owners-only base absence bootstraps independently of the legacy four-file set.
  const oRepo = clone();
  unlinkSync(join(oRepo, OWNERS));
  const oBase = commit(oRepo, 'owners absent base');
  git(oRepo, 'checkout', '-b', 'owners-boot');
  write(oRepo, OWNERS, BASE_OWNERS);
  const oHead = commit(oRepo, 'owners bootstrap');
  const oNoTr = runPr(oRepo, oBase, oHead);
  assert.equal(oNoTr.status, 1, oNoTr.output);
  assert.match(oNoTr.output, /missing-trailer/);
  const oDigest = printDigest(oRepo, oBase, oHead);
  assert.equal(
    runPr(oRepo, oBase, amend(oRepo, `owners boot\n\n${TRAILER_KEY}: #4464 v2 ${oDigest} boot`))
      .status,
    0,
  );

  const dRepo = clone();
  const dBase = commit(dRepo, 'del base');
  git(dRepo, 'checkout', '-b', 'del');
  unlinkSync(join(dRepo, SURFACES));
  const dRes = runPr(dRepo, dBase, commit(dRepo, 'delete'));
  assert.equal(dRes.status, 1);
  assert.match(dRes.output, /missing-head-file/);

  // Pre-move merge base under ops/platform-api/scripts/ resolves without false bootstrap.
  const mRepo = clone();
  for (const f of [SURFACES, BASELINE, SCHEMA_OWNERS, SCHEMA_BASELINE]) unlinkSync(join(mRepo, f));
  write(mRepo, OLD_SURFACES, BASE_SURFACES);
  write(mRepo, OLD_BASELINE, BASE_BASELINE);
  write(mRepo, OLD_SCHEMA_OWNERS, BASE_SCHEMA_OWNERS);
  write(mRepo, OLD_SCHEMA_BASELINE, BASE_SCHEMA_BASELINE);
  const oldBase = commit(mRepo, 'pre-move base');
  git(mRepo, 'checkout', '-b', 'move');
  for (const f of [OLD_SURFACES, OLD_BASELINE, OLD_SCHEMA_OWNERS, OLD_SCHEMA_BASELINE])
    unlinkSync(join(mRepo, f));
  write(mRepo, SURFACES, BASE_SURFACES);
  write(mRepo, BASELINE, BASE_BASELINE);
  write(mRepo, SCHEMA_OWNERS, BASE_SCHEMA_OWNERS);
  write(mRepo, SCHEMA_BASELINE, BASE_SCHEMA_BASELINE);
  const moveOk = runPr(mRepo, oldBase, commit(mRepo, 'unchanged move'));
  assert.equal(moveOk.status, 0, moveOk.output);
  assert.equal(moveOk.runs.length, 1);

  git(mRepo, 'checkout', '-b', 'move-grow', oldBase);
  for (const f of [OLD_SURFACES, OLD_BASELINE, OLD_SCHEMA_OWNERS, OLD_SCHEMA_BASELINE])
    unlinkSync(join(mRepo, f));
  write(mRepo, SURFACES, BASE_SURFACES);
  write(mRepo, BASELINE, BASE_BASELINE);
  write(mRepo, SCHEMA_OWNERS, BASE_SCHEMA_OWNERS);
  write(mRepo, SCHEMA_BASELINE, {
    total: 2,
    pairs: [...BASE_SCHEMA_BASELINE.pairs, 'apps/api/src/modules/beta/new.ts -> import widgets'],
  });
  const mgHead = commit(mRepo, 'move with rule-13 growth');
  const mgDigest = printDigest(mRepo, oldBase, mgHead);
  const mgRes = runPr(
    mRepo,
    oldBase,
    amend(mRepo, `move with rule-13 growth\n\n${TRAILER_KEY}: #1 v2 ${mgDigest} override`),
  );
  assert.equal(mgRes.status, 1, mgRes.output);
  assert.match(mgRes.output, /strict-baseline-growth/);
  assert.equal(mgRes.runs.length, 1);

  // Present but broken canonical base file stays terminal instead of falling back.
  const cRepo = clone();
  write(cRepo, OLD_SURFACES, BASE_SURFACES);
  write(cRepo, SURFACES, '{broken json\n');
  const cBase = commit(cRepo, 'broken canonical base');
  git(cRepo, 'checkout', '-b', 'c-fix');
  write(cRepo, SURFACES, BASE_SURFACES);
  const cRes = runPr(cRepo, cBase, commit(cRepo, 'fix canonical'));
  assert.equal(cRes.status, 2, cRes.output);
  assert.match(cRes.output, /invalid-json/);
  assert.equal(cRes.runs.length, 1);
});

test('formatting and pure shrink pass free; rule 13 schema baseline is strictly shrink-only', () => {
  const repo = clone();
  const base = commit(repo, 'fmt base');
  git(repo, 'checkout', '-b', 'shrink');
  write(repo, SURFACES, `${JSON.stringify({ surfaces: [BASE_SURFACES.surfaces[0]] })}\n`);
  write(repo, BASELINE, { total: 1, pairs: [BASE_BASELINE.pairs[0]] });
  const ok = runPr(repo, base, commit(repo, 'shrink'));
  assert.equal(ok.status, 0, ok.output);
  assert.equal(ok.runs.length, 1);

  const sRepo = clone();
  const sBase = commit(sRepo, 's base');
  git(sRepo, 'checkout', '-b', 's-grow');
  write(sRepo, SCHEMA_BASELINE, {
    total: 2,
    pairs: [...BASE_SCHEMA_BASELINE.pairs, 'apps/api/src/modules/beta/new.ts -> import widgets'],
  });
  const sHead = commit(sRepo, 'grow');
  const d = printDigest(sRepo, sBase, sHead);
  const sRes = runPr(sRepo, sBase, amend(sRepo, `grow\n\n${TRAILER_KEY}: #1 v2 ${d} override`));
  assert.equal(sRes.status, 1);
  assert.match(sRes.output, /strict-baseline-growth/);
  assert.equal(sRes.runs.length, 1);
});

test('JSON intake rejects duplicate raw keys and preserves own-property reason maps without null coercion', () => {
  const r1 = clone();
  const b1 = commit(r1, 'b1');
  git(r1, 'checkout', '-b', 'dup');
  write(
    r1,
    SCHEMA_OWNERS,
    '{"owners":[["widgets","alpha"]],"sharedReads":{"widgets":"a","\\u0077idgets":"b"}}\n',
  );
  const d1 = runPr(r1, b1, commit(r1, 'dup escaped'));
  assert.equal(d1.status, 2);
  assert.match(d1.output, /duplicate JSON key/);
  assert.equal(d1.runs.length, 1);

  const r2 = clone();
  write(
    r2,
    SCHEMA_OWNERS,
    '{"owners":[["widgets","alpha"]],"sharedReads":{"widgets":"a","widgets":"b"}}\n',
  );
  const b2 = commit(r2, 'dup base');
  git(r2, 'checkout', '-b', 'fix');
  write(r2, SCHEMA_OWNERS, BASE_SCHEMA_OWNERS);
  const d2 = runPr(r2, b2, commit(r2, 'fix'));
  assert.equal(d2.status, 2);
  assert.match(d2.output, /duplicate JSON key/);

  const r3 = clone();
  const b3 = commit(r3, 'b3');
  git(r3, 'checkout', '-b', 'null');
  write(r3, SCHEMA_OWNERS, {
    owners: [['widgets', 'alpha']],
    sharedReads: { widgets: 'r' },
    writeExceptions: null,
  });
  const d3 = runPr(r3, b3, commit(r3, 'null'));
  assert.equal(d3.status, 2);
  assert.match(d3.output, /invalid-policy/);
  assert.equal(d3.runs.length, 1);
  write(r3, SCHEMA_OWNERS, {
    owners: [['widgets', 'alpha']],
    sharedReads: { widgets: 'Synthetic shared read reason' },
  });
  assert.equal(runPr(r3, b3, commit(r3, 'omitted')).status, 0);

  const r4 = clone();
  const b4 = commit(r4, 'b4');
  git(r4, 'checkout', '-b', 'proto');
  write(
    r4,
    SCHEMA_OWNERS,
    '{"owners":[["widgets","alpha"]],"sharedReads":{"widgets":"Synthetic shared read reason","__proto__":"own"}}\n',
  );
  const d4 = runPr(r4, b4, commit(r4, 'proto'));
  assert.equal(d4.status, 1);
  assert.match(d4.output, /missing-trailer/);

  // Leading UTF-8 BOM is preserved and rejected consistently with the legacy reader.
  const bomRepo = clone();
  const bomBase = commit(bomRepo, 'bom base');
  git(bomRepo, 'checkout', '-b', 'bom');
  const bomBytes = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(`${JSON.stringify(BASE_BASELINE, null, 2)}\n`),
  ]);
  write(bomRepo, BASELINE, bomBytes);
  assert.throws(() => loadBaseline(join(bomRepo, BASELINE)), SyntaxError);
  const bomRes = runPr(bomRepo, bomBase, commit(bomRepo, 'bom baseline'));
  assert.equal(bomRes.status, 2, bomRes.output);
  assert.match(bomRes.output, /invalid-json/);
  assert.equal(bomRes.runs.length, 1);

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
});

test('trailer verification enforces exactly-one matching keyed trailer across commits', () => {
  const { repo, base, head } = growthRepo('trailers');
  const d = printDigest(repo, base, head);
  const stale = '0'.repeat(64);
  const check = (msg, status, re) => {
    const res = runPr(repo, base, amend(repo, msg));
    assert.equal(res.status, status, `${re}:\n${res.output}`);
    if (re) assert.match(res.output, re);
    assert.equal(res.runs.length, 1);
  };
  check(`feat\n\n${TRAILER_KEY}: #1 v2 ${d} body\n\nTrailing.`, 1, /missing-trailer/);
  check(`feat\n\n${TRAILER_KEY}: #1 v2 ${stale} stale`, 1, /trailer-digest-mismatch/);
  check(`feat\n\n${TRAILER_KEY}: `, 1, /malformed-trailer/);
  check(`feat\n\n${TRAILER_KEY}:    `, 1, /malformed-trailer/);
  check(`feat\n\n${TRAILER_KEY}: #1 v2 ${d} ok\n${TRAILER_KEY}: `, 1, /malformed-trailer/);
  check(
    `feat\n\n${TRAILER_KEY}: #1 v2 ${d} ok\n${TRAILER_KEY}: #1 v2 ${stale} s`,
    1,
    /trailer-digest-mismatch/,
  );
  check(
    `feat\n\n${TRAILER_KEY}: #1 v2 ${d} a\n${TRAILER_KEY}: #1 v2 ${d} b`,
    1,
    /duplicate-trailer/,
  );
  check(`feat\n\n${TRAILER_KEY}: #1 v2 ${d} ok`, 0, null);
  write(repo, 'apps/web/src/dev/second.ts', 'export const s = 1;\n');
  const across = runPr(repo, base, commit(repo, `chore\n\n${TRAILER_KEY}: #1 v2 ${d} dup`));
  assert.equal(across.status, 1);
  assert.match(across.output, /duplicate-trailer/);
});

test('post-provenance acquisition failure runs fixtures once and keeps exit 2; failing fixture exits 1', () => {
  const repo = clone();
  const base = commit(repo, 'acq base');
  const oid = git(repo, 'rev-parse', `${base}:${SURFACES}`);
  const obj = join(repo, '.git/objects', oid.slice(0, 2), oid.slice(2));
  assert.ok(existsSync(obj));
  git(repo, 'checkout', '-b', 'acq');
  write(repo, 'apps/web/src/dev/sample-plugin.ts', 'export const plugin = 3;\n');
  const head = commit(repo, 'change');
  unlinkSync(obj);
  const summaryFile = join(tmp('arch-sum-'), 'summary.md');
  const res = runPr(repo, base, head, [], { GITHUB_STEP_SUMMARY: summaryFile });
  assert.equal(res.status, 2);
  assert.match(res.output, /git-command-failed/);
  assert.equal(res.runs.length, 1, 'fixtures must run once even when acquisition fails');
  assert.equal(res.runs[0].hasSummary, false, 'fixture child must not inherit GITHUB_STEP_SUMMARY');
  assert.match(readFileSync(summaryFile, 'utf8'), /### Architecture gate \(full\)/);

  // Nonzero base ls-tree runs in the policy phase: fixtures run once and exit stays 2.
  const lsRepo = clone();
  const lsBase = commit(lsRepo, 'ls base');
  git(lsRepo, 'checkout', '-b', 'ls-feat');
  write(lsRepo, 'apps/web/src/dev/sample-plugin.ts', 'export const plugin = 5;\n');
  const lsHead = commit(lsRepo, 'ls change');
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const lsBin = fakeBin({
    git: `if [ "$1" = "ls-tree" ] && [ "$2" = "-r" ] && [ "$3" = "-z" ] && [ "$4" = "${lsBase}" ]; then echo "simulated ls-tree failure" >&2; exit 128; fi\nexec "${realGit}" "$@"`,
  });
  const lsRes = runPr(lsRepo, lsBase, lsHead, [], { PATH: `${lsBin}:${process.env.PATH}` });
  assert.equal(lsRes.status, 2, lsRes.output);
  assert.match(lsRes.output, /simulated ls-tree failure/);
  assert.equal(lsRes.runs.length, 1, 'fixtures must run once when base ls-tree fails');

  const fRepo = clone();
  const fBase = commit(fRepo, 'f base');
  git(fRepo, 'checkout', '-b', 'f');
  write(fRepo, FIXTURE_SCRIPT, FAILING_FIXTURE);
  const fRes = runPr(fRepo, fBase, commit(fRepo, 'fail'));
  assert.equal(fRes.status, 1);
  assert.match(fRes.output, /intentional fixture failure/);
});

test('non-PR events run full check and fixtures without inventing PR ancestry', () => {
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
  assert.equal(bad.runs.length, 1);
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

  git(repo, 'checkout', 'ci-pr');
  write(repo, SURFACES, {
    surfaces: [
      ...BASE_SURFACES.surfaces,
      { target: 'm/d.ts#d', reason: 'Unapproved', typeOnly: false },
    ],
  });
  const unapproved = commit(repo, 'grow');
  git(repo, 'checkout', 'ci-merge');
  const fail = runStep(repo, {
    ARCH_EVENT: 'pull_request',
    ARCH_BASE_SHA: base,
    ARCH_HEAD_SHA: unapproved,
    ARCH_PUSH_SHA: mergeSha,
  });
  assert.equal(fail.status, 1, fail.output);
  assert.equal(fail.runs.length, 1);
  assert.equal(fail.runs[0].sha, unapproved);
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
      ARCH_HEAD_SHA: unapproved,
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
      ARCH_HEAD_SHA: unapproved,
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
