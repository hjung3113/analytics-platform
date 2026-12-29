// `pnpm gen:menu` output passes the live checks with no hand edit to owners.json (#4464):
// the real generator, the boundary check and the gate, then the remover, on a copy of this tree.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MENUS_TS } from '../gen-menu/src/generate.ts';
import { PROBE_GROUPS_ROW, insertGroupsRow } from '../gen-menu/src/probe-support.ts';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI = join(REPO_ROOT, 'tooling/gen-menu/src/cli.ts');
const OWNERS = 'tooling/architecture/owners.json';
const repo = mkdtempSync(join(tmpdir(), 'arch-gen-'));
after(() => rmSync(repo, { recursive: true, force: true }));

const env = { ...process.env, FEATURE_LINT_BASE: 'HEAD' };
for (const key of ['CI', 'GITHUB_EVENT_NAME', 'GITHUB_STEP_SUMMARY', 'NODE_TEST_CONTEXT'])
  delete env[key];
const node = (...args) => {
  const res = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env });
  return { ...res, output: `${res.stdout}${res.stderr}` };
};
const git = (...args) =>
  execFileSync(
    'git',
    ['-c', 'user.name=Arch Test', '-c', 'user.email=arch@example.invalid', ...args],
    { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  ).trim();
const commit = () => {
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'step');
  return git('rev-parse', 'HEAD');
};

function copyTree() {
  const listed = (...args) =>
    execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\0')
      .filter(Boolean);
  // A shared clone, then the edits this checkout has not committed.
  execFileSync('git', ['clone', '-q', '--shared', REPO_ROOT, repo]);
  git('checkout', '-q', '--detach', listed('rev-parse', 'HEAD')[0].trim());
  for (const rel of [
    ...listed('diff', '--name-only', '--no-renames', '-z', 'HEAD'),
    ...listed('ls-files', '-z', '-o', '--exclude-standard'),
  ]) {
    rmSync(join(repo, rel), { force: true });
    if (existsSync(join(REPO_ROOT, rel)))
      cpSync(join(REPO_ROOT, rel), join(repo, rel), { recursive: true, verbatimSymlinks: true });
  }
  for (const rel of ['node_modules', 'apps/platform-api/node_modules'])
    symlinkSync(join(REPO_ROOT, rel), join(repo, rel));
  // Two sidebar groups declared by hand, one per placement.
  insertGroupsRow(repo);
  const menus = readFileSync(join(repo, MENUS_TS), 'utf8');
  writeFileSync(
    join(repo, MENUS_TS),
    menus.replace(
      PROBE_GROUPS_ROW,
      `${PROBE_GROUPS_ROW}\n${PROBE_GROUPS_ROW.replaceAll('genProbe', 'genDesk')}`,
    ),
  );
  // The gate binds the runtime to the committed pin.
  writeFileSync(join(repo, '.nvmrc'), `${process.versions.node}\n`);
  git('config', 'core.hooksPath', '/dev/null');
  return commit();
}

test('gen:menu output passes the live checks, and --remove restores the tree', () => {
  const base = copyTree();
  const owners = () => readFileSync(join(repo, OWNERS), 'utf8');
  const before = owners();
  const labels = ['--label-ko', '확인', '--label-en', 'Probe'];
  for (const args of [['genProbe'], ['genDesk', '--platform']]) {
    const made = node(CLI, ...args, ...labels, '--root', repo);
    assert.equal(made.status, 0, made.output);
  }
  const rows = [
    '    "menus/mars/gen-probe": "menu",\n',
    '    "platform/gen-desk": "platform-feature",\n',
  ];
  // Only the two rows are added; the rest of the file keeps its bytes.
  assert.equal(
    rows.reduce((text, row) => text.replace(row, ''), owners()),
    before,
  );

  const boundaries = node(join(repo, 'tooling/architecture/check-boundaries.mjs'));
  assert.equal(boundaries.status, 0, boundaries.output);
  const head = commit();
  const gate = node(
    join(repo, 'tooling/architecture/check-gate.mjs'),
    ...['--root', repo, '--event', 'pull_request', '--base', base, '--head', head],
  );
  assert.equal(gate.status, 0, gate.output);
  assert.match(gate.output, /\+ tooling\/architecture\/owners\.json: owners\.platform\/gen-desk/);

  for (const group of ['genDesk', 'genProbe']) {
    const removed = node(CLI, group, '--remove', '--root', repo);
    assert.equal(removed.status, 0, removed.output);
  }
  git('add', '-A');
  assert.equal(git('diff', '--cached', '--name-only', base), '');
});
