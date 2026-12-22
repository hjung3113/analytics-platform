// The facts the app states about itself (`platform:` marks) in a record and a report (#4493).
// Run: node --test apps/platform-e2e/scripts/perf/observation.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { actions } from './actions.mjs';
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
const recordedCommit = win.commits[0];
const commitAt = ms => ({ ...recordedCommit, ts: win.start + ms * 1000, dur: 1 });
/** A drawing of its own, unless `left` repeats another one's. */
const layout = (ms, first, { dock = 'd1', left = ms } = {}) => mark('dock-layout', ms, { dock, first, groups: [{ box: { left } }] });
const read = events => analyze(append(fixture, events), action);
const FIELDS = ['gesture', 'edits', 'rangeDrawn', 'layouts', 'layoutCorrected'];
const stopMs = (win.stopTs - win.start) / 1000;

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
    mark('workspace-edit', 2, { commands: ['engineEdit:resize'] }),
    mark('workspace-edit', 4, { commands: ['show', 'activate'] }),
  ]);
  assert.deepEqual(result.gesture, ['edited', 'refused']);
  assert.deepEqual(result.edits, { count: 2, commands: ['engineEdit:resize', 'show+activate'] });
  assert.equal(read([mark('dock-gesture', 1, { outcome: 'edited' })]).edits, null);
});

test('rangeDrawn is the last range drawn before the recording stopped; marks outside it do not count', () => {
  const drawn = ms => mark('chart-range', ms, { chart: 'trend', axis: 'x0', start: 1, end: 2 });
  assert.equal(read([drawn(1), drawn(2.5), drawn(stopMs + 5)]).rangeDrawn, 2.5);
  assert.equal(read([drawn(-1), drawn(stopMs + 5)]).rangeDrawn, null);
});

const layoutsOf = events => { const { layouts, layoutCorrected } = read(events); return [layouts, layoutCorrected]; };

test('layoutCorrected: a first layout the user saw, redrawn with no input between them', () => {
  assert.deepEqual(layoutsOf([layout(1, true)]), [1, false]);
  assert.deepEqual(layoutsOf([layout(1, true), commitAt(2), layout(3, false)]), [2, true]);
  assert.deepEqual(layoutsOf([layout(1, true), commitAt(2), inputAt(2.5), layout(3, false)]), [2, false]);
  assert.deepEqual(layoutsOf([layout(1, true, { dock: 'd1' }), commitAt(2), layout(3, true, { dock: 'd2' })]), [2, false]);
  // The page opened before this action: nothing here says how it opened.
  assert.deepEqual(layoutsOf([layout(3, false)]), [1, null]);
});

test('a drawing with no Commit before the next one of its dock was never shown', () => {
  assert.deepEqual(layoutsOf([layout(1, true), layout(3, false)]), [1, false]);
  // The next one is then the first drawing the user saw, and a later change corrects it.
  assert.deepEqual(layoutsOf([layout(1, true), layout(2, false), commitAt(3), layout(4, false)]), [2, true]);
  // Another dock's drawing between them neither shows nor hides it.
  assert.deepEqual(layoutsOf([layout(1, true), layout(2, true, { dock: 'd2' }), layout(3, false)]), [2, false]);
  // An unseen detour back to what the user saw is no correction.
  assert.deepEqual(layoutsOf([layout(1, true), commitAt(2), layout(3, false), layout(4, false, { left: 1 })]), [1, false]);
});

test('the last drawing of a dock also needs a Commit before ap:stop', () => {
  assert.deepEqual(layoutsOf([layout(1, true), layout(stopMs - 0.001, false)]), [1, false]);
  assert.deepEqual(layoutsOf([layout(1, true), layout(stopMs - 1, false), commitAt(stopMs + 1)]), [1, false]);
  assert.deepEqual(layoutsOf([layout(stopMs - 0.001, true)]), [null, null]);
});

test('marks between the end of the window and ap:stop are read; marks after ap:stop are not', () => {
  const recording = loadFixture('continuous');
  const drag = { id: 'synthetic.drag', kind: 'continuous' };
  const { start, end, stopTs, pid, tid } = resolveWindow(recording, drag);
  const settled = ts => ({ ...mark('dock-gesture', 0, { outcome: 'edited' }), pid, tid, ts });
  assert.ok(end > start && stopTs > end + 2000);
  const base = analyze(recording, drag);
  const late = analyze(append(recording, [settled(end + 1000)]), drag);
  assert.deepEqual(late, { ...base, gesture: ['edited'] });
  assert.deepEqual(analyze(append(recording, [settled(stopTs + 1000)]), drag), base);
  // A correction after `done` is the case the field exists for.
  const doneMs = (win.end - win.start) / 1000;
  assert.deepEqual(layoutsOf([layout(1, true), layout(doneMs + 40, false), commitAt(doneMs + 41)]), [2, true]);
});

test('panel.resize ends on its separator; panel.resize.release starts there and ends lower', async () => {
  const path = async id => {
    const at = [];
    const mouse = { move: async (x, y) => { at.push([x, y]); }, down: async () => {}, up: async () => {} };
    const locator = { first: () => locator, boundingBox: async () => ({ x: 0, y: 100, width: 1000, height: 12 }) };
    await actions.find(item => item.id === id).input({ mouse, locator: () => locator, waitForTimeout: async () => {}, evaluate: async () => {} });
    return at;
  };
  const [held, released] = [await path('panel.resize'), await path('panel.resize.release')];
  assert.deepEqual(held, [[500, 107], [400, 107], [300, 107], [450, 107], [500, 107]]);
  assert.deepEqual([released[0], released.at(-1)], [[500, 107], [500, 167]]);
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
  const seen = [layout(1, true), commitAt(1.5), layout(2, false), mark('dock-gesture', 1, { outcome: 'refused' }), mark('chart-range', 2, {})];
  assert.match(report([record(1, read(seen)), record(2, read([layout(1, true)]))]), /gesture refused; range drawn 2 ms; layout corrected 1\/2 \|/);
});
