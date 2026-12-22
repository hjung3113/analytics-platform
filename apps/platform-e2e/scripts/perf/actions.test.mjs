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
