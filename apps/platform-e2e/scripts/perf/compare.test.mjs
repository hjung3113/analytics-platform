// Unit tests for the three-site comparison (#4493). Run: node --test apps/platform-e2e/scripts/perf/compare.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyze } from './analyze.mjs';
import { compare, comparisonText, main } from './compare.mjs';
import { finish } from './measure.mjs';
import { OriginLedger } from './origin.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SITES = { main: 'main', same: 'copy', trial: 'trial' };
const KINDS = {
  'open.home': { kind: 'nav', field: 'done', metrics: analyze(JSON.parse(readFileSync(join(here, 'fixtures/nav.json'), 'utf8')), { id: 'n', nav: true, done: 'settle' }) },
  'panel.resize': { kind: 'continuous', field: 'frameP95', metrics: analyze(JSON.parse(readFileSync(join(here, 'fixtures/continuous.json'), 'utf8')), { id: 'c', kind: 'continuous' }) },
  'idle.busy': { kind: 'window', field: 'busy', metrics: analyze(JSON.parse(readFileSync(join(here, 'fixtures/window.json'), 'utf8')), { id: 'w', kind: 'window', windowMs: 200 }) },
};

/** One record as `measure.mjs` writes it, with its primary metric set. */
const record = (site, id, round, value) => ({
  site, id, area: 'analysis', role: 'admin', kind: KINDS[id].kind, round, repeat: 1, absentBefore: null,
  origin: { ok: true, foreign: [], residual: [] }, meta: { loadavg: [1, 1, 1], segment: 1 },
  status: 'ok', ...KINDS[id].metrics, [KINDS[id].field]: value,
});
const VALUES = { main: [100, 110, 105], copy: [102, 109, 101], trial: [101, 112, 106] };
const recordsOf = (values = VALUES, ids = Object.keys(KINDS)) => ids.flatMap(id => (
  Object.entries(values).flatMap(([site, list]) => list.map((value, i) => record(site, id, i + 1, value)))));

/** The file `measure.mjs` itself writes for these records. */
async function results(records, { cpu = 6, profile = false, net = '10mbit', builds = {}, browser = '161.0.8000.1', ledger = new OriginLedger() } = {}) {
  let written;
  await finish({
    ledger, records, rounds: 3, repeat: 1, profileN: 0, browser,
    options: { profile, out: '/out', timeout: 60_000, net, serverMs: 0, cpu },
    sites: Object.keys(VALUES).map(name => ({ name, target: `http://${name}.test`, build: builds[name] ?? 'mock' })),
    mkdirFn: async () => {},
    writeFileFn: async (path, text) => { if (path.endsWith('results.json')) written = text; },
  });
  return JSON.parse(written);
}
const run = (...files) => compare(files.map((data, i) => ({ file: `r${i + 1}.json`, results: data })), SITES);

test('reports each median, the paired differences and the verdict of each action', async () => {
  const { sections, faults } = run(await results(recordsOf()));
  assert.deepEqual(faults, []);
  assert.equal(sections.length, 1);
  assert.deepEqual(sections[0].rows.map(row => row.id), Object.keys(KINDS));
  for (const row of sections[0].rows) {
    assert.deepEqual(row.medians, { main: 105, same: 102, trial: 106 });
    assert.deepEqual(row.trialDiff, { median: 1, min: 1, max: 2 });
    assert.deepEqual(row.sameDiff, { median: -1, min: -4, max: 2 });
    assert.equal(row.verdict, 'inside');
  }
});

test('identical builds are inside the spread, even with no spread at all', async () => {
  const flat = { main: [100, 100, 100], copy: [100, 100, 100], trial: [100, 100, 100] };
  assert.equal(run(await results(recordsOf(flat))).sections[0].rows[0].verdict, 'inside');
  assert.equal(run(await results(recordsOf({ ...VALUES, trial: VALUES.copy }))).sections[0].rows[0].verdict, 'inside');
});

test('a slower or a faster trial is reported as outside and is never a fault', async () => {
  for (const trial of [[300, 310, 305], [10, 11, 12]]) {
    const { sections, faults } = run(await results(recordsOf({ ...VALUES, trial })));
    assert.deepEqual(faults, []);
    assert.equal(sections[0].rows[0].verdict, 'outside');
  }
});

test('names an action missing on one side', async () => {
  const { faults } = run(await results(recordsOf().filter(r => !(r.site === 'trial' && r.id === 'panel.resize'))));
  assert.deepEqual(faults, ['r1.json: panel.resize: no sample on site trial']);
});

test('names a missing, a failed and a metric-less sample with its action, site and round', async () => {
  const records = recordsOf();
  const at = (site, id, round) => records.findIndex(r => r.site === site && r.id === id && r.round === round);
  const { done: _done, ...failed } = records[at('copy', 'open.home', 2)];
  records[at('copy', 'open.home', 2)] = { ...failed, status: 'failed', reason: 'stop timeout' };
  delete records[at('main', 'idle.busy', 1)].busy;
  records.splice(at('trial', 'panel.resize', 3), 1);
  const { sections, faults } = run(await results(records));
  assert.deepEqual(faults, [
    'r1.json: open.home: site copy, round 2: failed (stop timeout)',
    'r1.json: panel.resize: site trial, round 3: missing',
    'r1.json: idle.busy: site main, round 1: no primary metric',
  ]);
  assert.deepEqual(sections[0].rows, []);
});

test('a superseded attempt is not a sample; its retry is', async () => {
  const retried = { ...record('main', 'open.home', 1, 999), status: 'failed', reason: 'locator.click', superseded: true };
  const { sections, faults } = run(await results([...recordsOf(), retried]));
  assert.deepEqual(faults, []);
  assert.equal(sections[0].rows[0].medians.main, 105);
});

test('refuses a profile run, an unfinished run and sites of different build kinds', async () => {
  assert.match(run(await results(recordsOf(), { profile: true })).faults[0], /r1\.json: .*--profile/);
  assert.match(run({ ...await results(recordsOf()), error: 'killed' }).faults[0], /r1\.json: .*killed/);
  assert.match(run({ options: { profile: false }, records: recordsOf() }).faults[0], /r1\.json: states no run conditions/);
  assert.match(run(await results(recordsOf(), { builds: { trial: 'production' } })).faults[0], /r1\.json: .*different builds/);
});

test('refuses a run whose origin check did not pass, although every sample is ok', async () => {
  const foreign = new OriginLedger();
  foreign.record('trial', 'warm', 'http://elsewhere.test/x', 'http://trial.test');
  assert.match(run(await results(recordsOf(), { ledger: foreign })).faults[0], /r1\.json: .*origin.*elsewhere/);
  const gap = new OriginLedger();
  gap.addGap({ site: 'main' });
  assert.match(run(await results(recordsOf(), { ledger: gap })).faults[0], /r1\.json: .*origin check/);
  const { origin: _origin, ...unstated } = await results(recordsOf());
  assert.match(run(unstated).faults[0], /r1\.json: .*origin check/);
});

test('a verdict and the numbers beside it are the same values: no display rounding, no floating-point noise', async () => {
  const half = await results(recordsOf({ main: [16, 16], copy: [16, 16], trial: [16, 15.9] }));
  const [row] = run(half).sections[0].rows;
  assert.deepEqual([row.trialDiff.median, row.spread, row.verdict], [-0.05, 0, 'outside']);
  assert.match(comparisonText(run(half), SITES), /\| -0\.05 \(-0\.1 to 0\) .*\| outside ±0 \|/);
  // 16.1 - 16 and 100.1 - 100 differ in the last bits only.
  const noisy = run(await results(recordsOf({ main: [16, 100], copy: [16, 100.1], trial: [16.1, 100.1] }))).sections[0].rows[0];
  assert.deepEqual([noisy.trialDiff.median, noisy.spread, noisy.verdict], [0.1, 0.1, 'inside']);
});

test('several files: each CPU speed apart, any other difference refused', async () => {
  const slow = await results(recordsOf());
  const fast = await results(recordsOf(), { cpu: 1 });
  const { sections, faults } = run(slow, fast);
  assert.deepEqual(faults, []);
  assert.deepEqual(sections.map(section => section.cpu), [6, 1]);
  assert.match(run(slow, await results(recordsOf(), { cpu: 1, net: 'lan' })).faults[0], /r2\.json: run conditions differ from r1\.json/);
  assert.match(run(slow, await results(recordsOf(), { cpu: 1, browser: '160.0.7900.2' })).faults[0], /r2\.json: run conditions differ from r1\.json/);
  const { browser: _browser, ...unstated } = fast.conditions;
  assert.match(run(slow, { ...fast, conditions: unstated }).faults[0], /r2\.json: run conditions differ from r1\.json/);
  assert.match(run(slow, slow).faults[0], /r2\.json: CPU 6× is already in r1\.json/);
});

test('the command exits by faults only and asks for three different sites', async () => {
  const files = {
    'ok.json': await results(recordsOf({ ...VALUES, trial: [900, 900, 900] })),
    'bad.json': await results(recordsOf().filter(r => r.site !== 'trial')),
  };
  const out = [], err = [];
  const call = argv => main(argv, { read: async path => JSON.stringify(files[path]), log: text => out.push(text), logError: text => err.push(text) });
  const sites = ['--main', 'main', '--same', 'copy', '--trial', 'trial'];
  assert.equal(await call([...sites, 'ok.json']), 0);
  assert.match(out.join('\n'), /open\.home.*outside/);
  assert.deepEqual(err, []);
  assert.equal(await call([...sites, 'bad.json']), 1);
  assert.match(err.join('\n'), /open\.home: no sample on site trial/);
  await assert.rejects(call(['--main', 'main', '--same', 'main', '--trial', 'trial', 'ok.json']), /three different sites/);
  await assert.rejects(call(sites), /results\.json/);
});
