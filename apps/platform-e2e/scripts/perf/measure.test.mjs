// Run: node --test apps/platform-e2e/scripts/perf/measure.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endOfWindow, until, windowReached } from './measure.mjs';

/** A page whose probe answers with `snapshots` in order, then keeps the last one. */
const pageOf = snapshots => {
  const polls = [];
  return {
    polls,
    evaluate: async () => { polls.push(1); return snapshots[Math.min(polls.length, snapshots.length) - 1]; },
  };
};

test('a fixed window polls until a frame reaches its end and does not stop at the first snapshot', async () => {
  const early = { t0: 1000, frames: [984, 1000, 1016], paints: [984, 1000, 1016], done: null };
  const late = { t0: 1000, frames: [...early.frames, 1100, 1300, 1802], paints: [...early.paints, 1100, 1300, 1804], done: null };
  const page = pageOf([early, early, late]);
  const snapshot = await until(page, windowReached(800), { label: 'test window', timeout: 1000 });
  assert.equal(page.polls.length, 3);
  assert.equal(snapshot, late);
  assert.equal(endOfWindow(snapshot, 800).done, 1802);
  assert.equal(endOfWindow(early, 800).done, 1016);
});

test('the window predicate is a Boolean that is false before the end', () => {
  const reached = windowReached(800);
  assert.equal(reached({ t0: null, frames: [] }), false);
  assert.equal(reached({ t0: 1000, frames: [1000, 1016] }), false);
  assert.equal(reached({ t0: 1000, frames: [1000, 1800] }), true);
  assert.equal(typeof reached({ t0: 1000, frames: [1000, 1016] }), 'boolean');
});
