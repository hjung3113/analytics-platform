// The facts the app states about itself (`platform:` marks) in a record and a report (#4493).
// Run: node --test apps/platform-e2e/scripts/perf/observation.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { analyze, resolveWindow } from './analyze.mjs';
import { installProbe } from './probe.mjs';
import { markdown, summarize } from './report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const loadFixture = name => JSON.parse(readFileSync(join(here, 'fixtures', `${name}.json`), 'utf8'));
const append = (recording, extraEvents) => ({ meta: { ...recording.meta }, events: [...recording.events, ...extraEvents] });

const fixture = loadFixture('discrete');
const action = { id: 'synthetic.discrete', kind: 'discrete', done: { role: 'text' } };
const win = resolveWindow(fixture, action);
const recordedMark = fixture.events.find(e => e.name === 'ap:t0');
const recordedInput = fixture.events.find(e => e.name === 'EventDispatch' && e.args.data.type === 'pointerdown');
/** A copy of a recorded mark, `ms` after the input. Chromium writes a mark's detail as JSON text. */
const mark = (name, ms, detail) => ({
  ...recordedMark, name: `platform:${name}`, ts: win.start + ms * 1000,
  args: { data: { ...recordedMark.args.data, detail: JSON.stringify(detail) } },
});
const inputAt = ms => ({ ...recordedInput, ts: win.start + ms * 1000 });
const layout = (ms, first, dock = 'd1') => mark('dock-layout', ms, { dock, first, groups: [] });
const read = events => analyze(append(fixture, events), action);
const FIELDS = ['gesture', 'edits', 'rangeDrawn', 'layouts', 'layoutCorrected'];
const endMs = (win.end - win.start) / 1000;

test('a build without the marks has null, and every other value of a record is the recorded one', () => {
  const base = analyze(fixture, action);
  for (const field of FIELDS) assert.equal(base[field], null, field);
  const other = read([mark('mock-menu-query', 1, { key: 'x' })]);
  assert.deepEqual(other, base);
  const marked = read([mark('dock-gesture', 1, { outcome: 'edited' }), layout(1, true)]);
  for (const field of FIELDS) { delete marked[field]; delete base[field]; }
  assert.deepEqual(marked, base);
});

test('gestures and accepted edits are listed in time order; a refused edit leaves edits null', () => {
  const result = read([
    mark('dock-gesture', 3, { kind: 'split', boundary: 'x', outcome: 'refused' }),
    mark('dock-gesture', 1, { kind: 'split', boundary: 'x', outcome: 'edited' }),
    mark('workspace-edit', 2, { command: 'engineEdit', kind: 'resize' }),
    mark('workspace-edit', 4, { command: 'reset', kind: null }),
  ]);
  assert.deepEqual(result.gesture, ['edited', 'refused']);
  assert.deepEqual(result.edits, { count: 2, commands: ['engineEdit:resize', 'reset'] });
  assert.equal(read([mark('dock-gesture', 1, { outcome: 'edited' })]).edits, null);
});

test('rangeDrawn is the last range drawn inside the window; marks outside it do not count', () => {
  const drawn = ms => mark('chart-range', ms, { chart: 'trend', axis: 'x0', start: 1, end: 2 });
  assert.equal(read([drawn(1), drawn(2.5), drawn(endMs + 5)]).rangeDrawn, 2.5);
  assert.equal(read([drawn(-1), drawn(endMs + 5)]).rangeDrawn, null);
});

test('layoutCorrected: a first layout redrawn with no input between them', () => {
  assert.deepEqual([read([layout(1, true)])].map(r => [r.layouts, r.layoutCorrected]), [[1, false]]);
  const corrected = read([layout(1, true), layout(3, false)]);
  assert.deepEqual([corrected.layouts, corrected.layoutCorrected], [2, true]);
  assert.equal(read([layout(1, true), inputAt(2), layout(3, false)]).layoutCorrected, false);
  assert.equal(read([layout(1, true, 'd1'), layout(3, true, 'd2')]).layoutCorrected, false);
  // The page opened before this action: nothing here says how it opened.
  const later = read([layout(3, false)]);
  assert.deepEqual([later.layouts, later.layoutCorrected], [1, null]);
});

test('the probe opts the page in before the app loads', () => {
  const window = { addEventListener() {} };
  const document = { addEventListener() {}, documentElement: null };
  const context = vm.createContext({ window, document, performance, sessionStorage: { getItem: () => null, removeItem() {} }, location: {}, history: {}, requestAnimationFrame() {} });
  try { vm.runInContext(`(${installProbe})()`, context); } catch { /* the rest of the probe needs a page */ }
  assert.equal(window.__platformObserve, true);
});

test('the report names what the app stated in the notes, and nothing for a build without it', () => {
  const record = (round, metrics) => ({ site: 'a', id: 'x', area: 'analysis', role: 'admin', kind: 'discrete', round, repeat: 1, status: 'ok', ...metrics });
  const report = records => markdown(summarize(records, { repeat: 1 }), records, { rounds: 2, repeat: 1, cpu: 6, sites: [{ name: 'a', target: 'http://app.test' }], origin: null });
  const plain = [record(1, analyze(fixture, action)), record(2, analyze(fixture, action))];
  assert.doesNotMatch(report(plain), /gesture|layout corrected|range drawn/);
  const seen = [layout(1, true), layout(2, false), mark('dock-gesture', 1, { outcome: 'refused' }), mark('chart-range', 2, {})];
  assert.match(report([record(1, read(seen)), record(2, read([layout(1, true)]))]), /gesture refused; range drawn 2 ms; layout corrected 1\/2 \|/);
});
