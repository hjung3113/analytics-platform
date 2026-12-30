import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./release-close.sh', import.meta.url));
const version = '1.2.3';
const typed = '../sdk current';
const schemaName = `${typed}-schemas`;
const fold = ['sdk:changelog', '--release', version];

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release-close-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'checkout');
  const log = join(dir, 'pnpm.log');
  mkdirSync(cwd);
  // The wrapper resolves like the SDK tools: against the physical cwd (macOS tmpdir is a link).
  const out = resolve(realpathSync(cwd), typed);
  const schemas = `${out}-schemas`;
  writeFileSync(join(dir, 'pnpm'), `#!/usr/bin/env node
const args = process.argv.slice(2);
require('node:fs').appendFileSync(process.env.PNPM_LOG, JSON.stringify(args) + '\\n');
if (args[0] === process.env.PNPM_FAIL) process.exitCode = 42;
`, { mode: 0o755 });

  function run(failAt = '', arg = `${typed}/`) {
    writeFileSync(log, '');
    const env = { ...process.env, PATH: [dir, process.env.PATH].join(delimiter), PNPM_LOG: log, PNPM_FAIL: failAt };
    const result = spawnSync('bash', [script, 'sdk-records', version, arg], { cwd, env, encoding: 'utf8' });
    assert.ifError(result.error);
    const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    return { ...result, calls };
  }

  return { cwd, out, schemas, run };
}

test('rejects an occupied schemas output before any pnpm call', (t) => {
  const { cwd, run } = setup(t);
  mkdirSync(join(cwd, schemaName));
  writeFileSync(join(cwd, schemaName, '.existing'), 'occupied');
  const result = run();
  assert.equal(result.status, 2, result.stderr);
  assert.deepEqual(result.calls, []);
});

test('builds and verifies both outputs before folding SDK change records', (t) => {
  const { out, schemas, run } = setup(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls, [
    [...fold, '--dry-run'],
    ['sdk:pack', '--version', version, '--out', out],
    ['sdk:schemas', '--version', version, '--out', schemas],
    ['sdk:consumer-check', out],
    ['sdk:api', '--update'],
    fold,
  ]);
});

test('a failed consumer check leaves SDK change records unfolded and reports both paths', (t) => {
  const { out, schemas, run } = setup(t);
  const result = run('sdk:consumer-check');
  assert.equal(result.status, 42, result.stderr);
  assert.equal(result.calls.at(-1)?.[0], 'sdk:consumer-check');
  assert.deepEqual(result.calls.filter(([command]) => command === fold[0]), [[...fold, '--dry-run']]);
  assert.ok(result.stderr.includes(`outputs may remain in ${out} and ${schemas}`), result.stderr);
});

test('a symlinked tarball path uses the sibling of the argument as typed', (t) => {
  const { cwd, schemas, run } = setup(t);
  const target = join(cwd, '..', 'bundles');
  mkdirSync(target);
  symlinkSync(target, join(cwd, typed), 'dir');

  const occupied = join(cwd, schemaName);
  mkdirSync(occupied);
  writeFileSync(join(occupied, 'existing'), 'occupied');
  const blocked = run();
  assert.equal(blocked.status, 2, blocked.stderr);
  assert.deepEqual(blocked.calls, []);

  rmSync(occupied, { recursive: true });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls.find(([command]) => command === 'sdk:schemas'),
    ['sdk:schemas', '--version', version, '--out', schemas]);
});

test('a link followed by .. is folded the way the SDK tools fold it', (t) => {
  const { cwd, run } = setup(t);
  const root = realpathSync(join(cwd, '..'));
  mkdirSync(join(root, 'elsewhere', 'child'), { recursive: true });
  mkdirSync(join(root, 'actual'));
  symlinkSync(join(root, 'elsewhere', 'child'), join(root, 'actual', 'link'), 'dir');
  // path.resolve gives <root>/actual/sdk; the kernel would give <root>/elsewhere/sdk.
  mkdirSync(join(root, 'actual', 'sdk-schemas'));
  writeFileSync(join(root, 'actual', 'sdk-schemas', 'existing'), 'occupied');
  const result = run('', `${join(root, 'actual', 'link')}/../sdk`); // a string: join() would fold the `..` first
  assert.equal(result.status, 2, result.stderr);
  assert.deepEqual(result.calls, []);
});

test('repeated trailing slashes still give the <out-dir>-schemas sibling', (t) => {
  const { out, schemas, run } = setup(t);
  const result = run('', `${typed}//`);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls.find(([command]) => command === 'sdk:pack'), ['sdk:pack', '--version', version, '--out', out]);
  assert.deepEqual(result.calls.find(([command]) => command === 'sdk:schemas'), ['sdk:schemas', '--version', version, '--out', schemas]);
});

test('a path that starts with - stays a path', (t) => {
  const { cwd, run } = setup(t);
  const out = resolve(realpathSync(cwd), '-sdk');
  const result = run('', '-sdk');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls.find(([command]) => command === 'sdk:pack'), ['sdk:pack', '--version', version, '--out', out]);
});

test('an occupied output whose name ends in a newline is refused before any pnpm call', (t) => {
  const { cwd, run } = setup(t);
  mkdirSync(join(cwd, 'sdk\n'));
  writeFileSync(join(cwd, 'sdk\n', 'existing'), 'occupied');
  const result = run('', 'sdk\n');
  assert.equal(result.status, 2, result.stderr);
  assert.deepEqual(result.calls, []);
});

// The lists for the lead: `records` runs at every release that folds menu changes, so it refreshes them by itself.
function setupLists(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'release-lists-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, 'main');
  const log = join(dir, 'calls.log');
  const logCall = (name) => `require('node:fs').appendFileSync(process.env.CALL_LOG, JSON.stringify(['${name}', ...process.argv.slice(2)]) + '\\n');\n`;
  mkdirSync(join(main, 'tooling', 'scripts'), { recursive: true });
  writeFileSync(join(main, 'tooling', 'scripts', 'package.json'), '{"type":"commonjs"}');
  writeFileSync(join(main, 'tooling', 'scripts', 'hotspots.mjs'), `import { appendFileSync } from 'node:fs';
appendFileSync(process.env.CALL_LOG, JSON.stringify(['hotspots', ...process.argv.slice(2)]) + '\\n');
if (process.env.LISTS_FAIL === (process.argv.includes('--report') ? 'report' : 'write')) process.exitCode = 2;
`);
  writeFileSync(join(dir, 'pnpm'), `#!/usr/bin/env node\n${logCall('pnpm')}`, { mode: 0o755 });
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: main, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('worktree', 'add', '-q', '--detach', join(dir, 'release'));
  function run(args, env = {}) {
    writeFileSync(log, '');
    const result = spawnSync('bash', [script, ...args], {
      cwd: join(dir, 'release'), encoding: 'utf8', env: { ...process.env, PATH: [dir, process.env.PATH].join(delimiter), CALL_LOG: log, ...env },
    });
    assert.ifError(result.error);
    return { ...result, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) };
  }
  return { main, dir, run };
}

const foldMenus = ['pnpm', 'menu:changelog', '--release', '--date', '2026-12-29'];

test('records refreshes the lists from the main checkout reports before it folds menu records', (t) => {
  const { main, run } = setupLists(t);
  mkdirSync(join(main, '.review'));
  const result = run(['records', '2026-12-29']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls, [['hotspots'], ['hotspots', '--report', '--reports', join(main, '.review')], foldMenus]);
});

test('records takes other review directories, and hotspots alone uses the same default', (t) => {
  const { main, dir, run } = setupLists(t);
  mkdirSync(join(main, '.review'));
  mkdirSync(join(dir, 'other host'));
  const named = run(['records', '2026-12-29', join(main, '.review'), join(dir, 'other host')]);
  assert.equal(named.status, 0, named.stderr);
  assert.deepEqual(named.calls[1], ['hotspots', '--report', '--reports', join(main, '.review'), '--reports', join(dir, 'other host')]);
  const alone = run(['hotspots']);
  assert.equal(alone.status, 0, alone.stderr);
  assert.deepEqual(alone.calls, [['hotspots'], ['hotspots', '--report', '--reports', join(main, '.review')]]);
});

test('records folds nothing when the reports are missing or a list fails', (t) => {
  const { main, run } = setupLists(t);
  const missing = run(['records', '2026-12-29']);
  assert.equal(missing.status, 2, missing.stderr);
  assert.deepEqual(missing.calls, []);
  assert.match(missing.stderr, /expected a review directory: .*\.review/);
  mkdirSync(join(main, '.review'));
  const lists = [['hotspots'], ['hotspots', '--report', '--reports', join(main, '.review')]];
  for (const [step, calls] of [['write', lists.slice(0, 1)], ['report', lists]]) {
    const failed = run(['records', '2026-12-29'], { LISTS_FAIL: step });
    assert.notEqual(failed.status, 0, step);
    assert.deepEqual(failed.calls, calls, `${step}: menu records stay unfolded`);
  }
});
