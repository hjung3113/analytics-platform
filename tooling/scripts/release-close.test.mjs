import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./release-close.sh', import.meta.url));
const version = '1.2.3';
const out = '../sdk current';
const schemas = `${out}-schemas`;
const fold = ['sdk:changelog', '--release', version];

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release-close-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'checkout');
  const log = join(dir, 'pnpm.log');
  mkdirSync(cwd);
  writeFileSync(join(dir, 'pnpm'), `#!/usr/bin/env node
const args = process.argv.slice(2);
require('node:fs').appendFileSync(process.env.PNPM_LOG, JSON.stringify(args) + '\\n');
if (args[0] === process.env.PNPM_FAIL) process.exitCode = 42;
`, { mode: 0o755 });

  function run(failAt = '') {
    writeFileSync(log, '');
    const env = { ...process.env, PATH: [dir, process.env.PATH].join(delimiter), PNPM_LOG: log, PNPM_FAIL: failAt };
    const result = spawnSync('bash', [script, 'sdk-records', version, `${out}/`], { cwd, env, encoding: 'utf8' });
    assert.ifError(result.error);
    const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    return { ...result, calls };
  }

  return { cwd, run };
}

test('rejects an occupied schemas output before any pnpm call', (t) => {
  const { cwd, run } = setup(t);
  mkdirSync(join(cwd, schemas));
  writeFileSync(join(cwd, schemas, '.existing'), 'occupied');
  const result = run();
  assert.equal(result.status, 2, result.stderr);
  assert.deepEqual(result.calls, []);
});

test('builds and verifies both outputs before folding SDK change records', (t) => {
  const { run } = setup(t);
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
  const { run } = setup(t);
  const result = run('sdk:consumer-check');
  assert.equal(result.status, 42, result.stderr);
  assert.equal(result.calls.at(-1)?.[0], 'sdk:consumer-check');
  assert.deepEqual(result.calls.filter(([command]) => command === fold[0]), [[...fold, '--dry-run']]);
  assert.ok(result.stderr.includes(`outputs may remain in ${out} and ${schemas}`), result.stderr);
});

test('a symlinked tarball path uses the sibling of the argument as typed', (t) => {
  const { cwd, run } = setup(t);
  const target = join(cwd, '..', 'bundles');
  mkdirSync(target);
  symlinkSync(target, join(cwd, out), 'dir');

  const occupied = join(cwd, schemas);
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
