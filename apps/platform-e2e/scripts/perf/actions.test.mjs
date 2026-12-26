// The action list itself: every action must name something that only a working input can bring (#4493).
// Run: node --test apps/platform-e2e/scripts/perf/*.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actions } from './actions.mjs';

/** Actions whose whole effect is that something left the screen. */
const CLOSES = ['analysis.drill.back', 'analysis.chart.zoomOut', 'view.share.close', 'manage.drawer.close', 'manage.form.close'];

const provesItself = action => {
  if (action.nav || action.first || action.download) return true;
  if (!action.done || action.done === 'settle') return false;
  return !action.done.gone || CLOSES.includes(action.id);
};

test('an action whose end is only quiet, a finished gesture or a closed surface names its effect', () => {
  const missing = actions.filter(action => !provesItself(action) && !action.effect).map(action => action.id);
  assert.deepEqual(missing, []);
});

test('an effect says what is expected and has exactly one check', () => {
  for (const { id, effect, nav } of actions.filter(action => action.effect)) {
    assert.ok(effect.expected, id);
    assert.equal(Boolean(effect.shows) !== (typeof effect.changes === 'function'), true, id);
    // A document load replaces the page: its `first` is the check.
    assert.ok(!nav, id);
  }
});

test('action ids are unique', () => {
  assert.equal(new Set(actions.map(action => action.id)).size, actions.length);
});

/** The CLAS flow chart as its two actions see it: a time axis canvas, a zoom and a reset button. `view.pressed` lists the input the page got. */
async function clasPage(run, { zooms = true } = {}) {
  const view = { axis: 'whole', width: 900, pressed: [] };
  const canvas = { get width() { return view.width; }, height: 40, toDataURL: () => `${view.width} ${view.axis}` };
  const press = name => {
    view.pressed.push(name);
    if (name === '확대 초기화') view.axis = 'whole'; else if (zooms) view.axis = 'zoomed';
  };
  const button = name => ({ first: () => button(name), click: async () => press(name) });
  const page = { evaluate: async (fn, arg) => fn(arg), waitForTimeout: async () => {}, getByRole: (_role, { name }) => button(name) };
  Object.assign(globalThis, { window: {}, document: { querySelector: () => canvas } });
  try { await run(page, view); } finally { delete globalThis.window; delete globalThis.document; }
}
const byId = id => actions.find(action => action.id === id);

test('CLAS zoom in: another drawing at the same size is its effect, and the check sends no input', async () => {
  const { input, effect } = byId('analysis.clas.zoomIn');
  await clasPage(async (page, view) => {
    const before = await effect.changes(page);
    assert.equal(await effect.changes(page), before);
    await input(page);
    assert.notEqual(await effect.changes(page), before);
    assert.notEqual(await effect.changes(page), before);
    assert.deepEqual(view.pressed, ['확대']);
  });
  await clasPage(async (page, view) => {
    const before = await effect.changes(page);
    view.width = 880;
    assert.equal(await effect.changes(page), before);
  });
});

test('CLAS zoom reset: only the drawing from before the zoom of the setup is its effect, and the check sends no input', async () => {
  await clasPage(async (page, view) => {
    const { setup, input, effect } = byId('analysis.clas.zoomReset.drawn');
    await setup(page);
    const before = await effect.changes(page);
    view.axis = 'zoomed, painted again';
    assert.equal(await effect.changes(page), before);
    await input(page);
    assert.notEqual(await effect.changes(page), before);
    assert.deepEqual(view.pressed, ['확대', '확대 초기화']);
  });
});

test('CLAS zoom reset: a zoom that was never drawn fails the setup', async () => {
  await clasPage(page => assert.rejects(byId('analysis.clas.zoomReset.drawn').setup(page), /^Error: analysis\.clas\.zoomReset\.drawn: .*never drawn/), { zooms: false });
});

test('an id whose start or meaning changed is not used again', () => {
  for (const id of ['analysis.clas.zoomReset', 'explorer.search', 'explorer.query', 'shell.language.toEnglish', 'shell.language.toKorean']) assert.equal(byId(id), undefined, id);
});
