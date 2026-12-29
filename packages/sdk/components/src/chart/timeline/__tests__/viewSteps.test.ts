import { expect, it } from 'vitest';
import { changed, difference, ViewSteps } from '../viewSteps';
import type { TimelineViewState } from '../timelineView';

const state = (left: number, span = 1000): TimelineViewState => ({ time: [left, left + span], rowHeight: 24, topRowId: 'row' });
function move(steps: ViewSteps, before: TimelineViewState, after: TimelineViewState) {
  if (changed(before, after, false)) steps.record(before);
  steps.refresh(saved => changed(saved, after, true));
}

function back(steps: ViewSteps, now: TimelineViewState) {
  const previous = steps.back(saved => changed(saved, now, true));
  return previous && difference(previous, now);
}

it('drops the oldest steps above thirty', () => {
  const steps = new ViewSteps();
  for (let left = 0; left < 32; left++) move(steps, state(left), state(left + 1));
  for (let left = 32; left > 2; left--) expect(back(steps, state(left))).toEqual({ time: [left - 1, left - 1 + 1000] });
  expect(back(steps, state(2))).toBeUndefined();
});

it.each([10, 3000])('does not record time drift within tolerance at span %i', span => {
  const steps = new ViewSteps();
  move(steps, state(0, span), state(0.0009, span));
  expect(steps.canGoBack()).toBe(false);
  move(steps, state(0, span), state(0.01, span));
  expect(steps.canGoBack()).toBe(true);
});

it('does not record 0.002 ms of drift across a 3000 ms span', () => {
  const steps = new ViewSteps();
  move(steps, state(0, 3000), state(0.002, 3000));
  expect(steps.canGoBack()).toBe(false);
});
