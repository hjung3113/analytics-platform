// CI E2E shard job (#2182): prints the Playwright file-and-line filters one shard runs, balanced by recorded time instead of by test count.
// Playwright's `--shard` cuts the sorted test list into equal-count slices; the slow specs (contract-board 7 s a test against ~2 s elsewhere)
// then pile up in two or three shards (3.2 to 7.6 min). Here every test gets its spec file's weight from apps/platform-e2e/shard-weights.json
// (seconds a test, measured from a merged CI report), and the tests go heaviest first to the lightest shard. Every shard lists the same
// tests and computes the same partition, so the shards together cover every test exactly once. Node builtins only.
//
//   node .github/scripts/e2e-shard.mjs <shard> <total> [tests/<spec> ...]    one filter per line; exit 1 falls back to Playwright --shard
//   node .github/scripts/e2e-shard.mjs --self-test

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { validateWeights } from './lib/shard-weights.mjs';
/** Tests of a Playwright `--list --reporter=json` report, one entry per `file:line` (a loop that generates tests shares one line, so one filter covers them all). */
export function testsOf(report) {
  const byKey = new Map();
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      const file = String(spec.file);
      const key = `${file}:${spec.line}`;
      const entry = byKey.get(key) ?? { file, key, count: 0 };
      entry.count += Math.max(1, (spec.tests ?? []).length);
      byKey.set(key, entry);
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  return [...byKey.values()];
}

/** Partition `tests` into `total` shards (index 0..total-1). Pure and deterministic: the same list always gives the same split. */
export function partition(tests, total, weights) {
  // The weights are checked before anything is assigned, so an invalid entry fails every shard job alike (ci.yml then uses native sharding).
  validateWeights(weights);
  // Even one unsafe filename makes the whole inventory go through native sharding.
  for (const { file } of tests) {
    if (!/^(?:[\w.-]+\/)*[\w.-]+$/.test(file)) throw new Error(`cannot weight an unsafe Playwright path: ${file}`);
  }
  const weightOf = (t) => (weights.files[t.file] ?? weights.default) * t.count;
  const order = [...tests].sort((a, b) => weightOf(b) - weightOf(a) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const load = Array.from({ length: total }, () => 0);
  const shards = Array.from({ length: total }, () => []);
  for (const t of order) {
    let at = 0;
    for (let i = 1; i < total; i++) if (load[i] < load[at]) at = i;
    shards[at].push(t.key);
    load[at] += weightOf(t);
  }
  return { shards, load };
}

function locationFilter(key) {
  const [file, line] = key.split(':');
  // Playwright accepts /pattern/flags:line syntax. An explicit regex with
  // no flags matches the exact case and suffix, even for paths containing dots.
  return `//tests/${file.replaceAll('.', '\\.')}$/:${line}`;
}

function selfTest() {
  const assert = (ok, msg) => { if (!ok) { console.error(`self-test failed: ${msg}`); process.exit(1); } };
  const weights = { default: 3, files: { 'slow.spec.ts': 7, 'fast.spec.ts': 1 } };
  const spec = (file, line, tests = 1) => ({ file, line, tests: Array.from({ length: tests }, () => ({})) });
  const report = { suites: [{ specs: [], suites: [{ specs: [
    ...Array.from({ length: 40 }, (_, i) => spec('slow.spec.ts', 10 + i)),
    ...Array.from({ length: 80 }, (_, i) => spec('fast.spec.ts', 10 + i)),
    spec('new.spec.ts', 5, 3), spec('new.spec.ts', 5, 2),
  ] }] }] };
  const tests = testsOf(report);
  assert(tests.length === 121, `one entry per file:line, got ${tests.length}`);
  assert(tests.find((t) => t.key === 'new.spec.ts:5').count === 5, 'a shared line adds up its tests');
  for (const total of [1, 3, 8]) {
    const { shards, load } = partition(tests, total, weights);
    const all = shards.flat();
    assert(all.length === tests.length && new Set(all).size === tests.length, `every test exactly once at ${total} shards`);
    assert(JSON.stringify(partition(tests, total, weights).shards) === JSON.stringify(shards), 'deterministic');
    if (total > 1) assert(Math.max(...load) - Math.min(...load) <= 7 * 3, `balanced at ${total} shards: ${load.join(' ')}`);
  }
  assert(partition([], 4, weights).shards.every((s) => s.length === 0), 'empty list');
  const unsafe = testsOf({ suites: [{ specs: [spec('contract-(shell).spec.ts', 10), spec('fast.spec.ts', 20)] }] });
  let rejected = false;
  try { partition(unsafe, 2, weights); } catch (error) { rejected = error.message.includes('contract-(shell).spec.ts'); }
  assert(rejected, 'unsafe inventory rejects weighted scheduling on every shard');
  const literalFilter = locationFilter('dir/fast.spec.ts:20');
  const pattern = new RegExp(literalFilter.slice(1, literalFilter.lastIndexOf('/')));
  // #3471: the weights are checked before anything is partitioned, so a bad entry fails every shard of a run the same way (native sharding),
  // never only the shards that would have noticed. The message names the entry.
  for (const [label, bad, entry] of [
    ['default = Infinity', { default: Number.POSITIVE_INFINITY, files: {} }, '"default" must be a number of seconds in (0, 600], got Infinity'],
    ['default = "x"', { default: 'x', files: {} }, '"default" must be a number of seconds in (0, 600], got "x"'],
    ['default = 0', { default: 0, files: {} }, '"default" must be a number of seconds in (0, 600], got 0'],
    ['default = -1', { default: -1, files: {} }, '"default" must be a number of seconds in (0, 600], got -1'],
    // Finite but past the cap: the loads would overflow to Infinity and the first shard would take almost the whole suite.
    ['default = 9e307', { default: 9e307, files: {} }, '"default" must be a number of seconds in (0, 600], got 9e+307'],
    ['default = {"toString":0}', { default: { toString: 0 }, files: {} }, '"default" must be a number of seconds in (0, 600], got {"toString":0}'],
    ['a files value of -250', { ...weights, files: { ...weights.files, 'fast.spec.ts': -250 } }, 'files["fast.spec.ts"] must be a number of seconds in (0, 600], got -250'],
    ['a files value of NaN', { ...weights, files: { ...weights.files, 'fast.spec.ts': Number.NaN } }, 'files["fast.spec.ts"] must be a number of seconds in (0, 600], got NaN'],
    ['files is an array', { default: 3, files: [] }, '"files" must be a plain object'],
    ['files is missing', { default: 3 }, '"files" must be a plain object'],
  ]) {
    let message = null;
    try { partition(tests, 4, bad); } catch (error) { message = error.message; }
    assert(message !== null, `weights rejected (${label}): partitioned anyway`);
    assert(message.includes(entry), `weights rejected (${label}): "${message}" does not name "${entry}"`);
  }
  assert(literalFilter.endsWith('/:20') && pattern.test('/repo/tests/dir/fast.spec.ts'), 'weighted filter includes the file and line');
  assert(!pattern.test('/repo/tests/dir/fast-spec.ts') && !pattern.test('/repo/tests/dir/FAST.spec.ts'),
    'weighted filter matches dots and case literally');
  console.log('e2e-shard self-test ok');
}

function main() {
  if (process.argv[2] === '--self-test') return selfTest();
  const shard = Number(process.argv[2]);
  const total = Number(process.argv[3]);
  const specs = process.argv.slice(4);
  if (!Number.isInteger(shard) || !Number.isInteger(total) || shard < 1 || shard > total) throw new Error('usage: e2e-shard.mjs <shard> <total>');
  const weights = JSON.parse(readFileSync('apps/platform-e2e/shard-weights.json', 'utf8'));
  const raw = execFileSync('pnpm', ['--filter', '@ap/platform-e2e', 'exec', 'playwright', 'test', '--list', '--reporter=json', ...specs], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: '' } });
  const report = JSON.parse(raw.slice(raw.indexOf('{')));
  const tests = testsOf(report);
  if (tests.length < total) throw new Error('playwright listed fewer test groups than shards');
  const { shards } = partition(tests, total, weights);
  process.stdout.write(shards[shard - 1].map(locationFilter).join('\n') + '\n');
}

try { main(); } catch (err) { console.error(`e2e-shard: ${err.message}`); process.exit(1); }
