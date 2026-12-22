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

/** The CLAS flow chart as its two actions see it: a time axis drawing, a zoom and a reset button. */
async function clasPage(run, { zooms = true } = {}) {
  const view = { axis: 'whole' };
  const canvas = { toDataURL: () => view.axis };
  const press = name => {
    if (name === '확대 초기화') view.axis = 'whole'; else if (zooms) view.axis = 'zoomed';
  };
  const button = name => ({ first: () => button(name), click: async () => press(name) });
  const page = { evaluate: async (fn, arg) => fn(arg), waitForTimeout: async () => {}, getByRole: (_role, { name }) => button(name) };
  Object.assign(globalThis, { window: {}, document: { querySelector: () => canvas } });
  try { await run(page, view); } finally { delete globalThis.window; delete globalThis.document; }
}
const byId = id => actions.find(action => action.id === id);

test('CLAS zoom reset: a zoom that was never drawn fails the setup', async () => {
  await clasPage(page => assert.rejects(byId('analysis.clas.zoomReset.drawn').setup(page), /^Error: analysis\.clas\.zoomReset\.drawn: .*never drawn/), { zooms: false });
  await clasPage(async (page, view) => {
    // The press draws nothing; something else paints the axis once while the setup waits for the zoom.
    page.waitForTimeout = async () => { page.waitForTimeout = async () => {}; view.axis = 'whole, painted again'; };
    await assert.rejects(byId('analysis.clas.zoomReset.drawn').setup(page), /never drawn/);
  }, { zooms: false });
});

test('CLAS zoom reset: only the drawing of the whole range is its effect', async () => {
  await clasPage(async (page, view) => {
    const { setup, input, effect } = byId('analysis.clas.zoomReset.drawn');
    await setup(page);
    const before = await effect.changes(page);
    view.axis = 'zoomed, painted again';
    assert.equal(await effect.changes(page), before);
    await input(page);
    assert.notEqual(await effect.changes(page), before);
  });
});

test('CLAS zoom in: only the drawing that a zoom from the whole range gives is its effect, on every read', async () => {
  const { input, effect } = byId('analysis.clas.zoomIn');
  await clasPage(async page => {
    const before = await effect.changes(page);
    assert.equal(await effect.changes(page), before);
    await input(page);
    assert.notEqual(await effect.changes(page), before);
  });
  // Any press draws the chart anew, so a stray painting is gone after a reset as well.
  await clasPage(async (page, view) => {
    const before = await effect.changes(page);
    view.axis = 'whole, painted again';
    for (let read = 0; read < 3; read++) assert.equal(await effect.changes(page), before);
  });
});

test('an id whose start or meaning changed is not used again', () => {
  for (const id of ['analysis.clas.zoomReset', 'explorer.search']) assert.equal(byId(id), undefined, id);
});
