import { expect, it } from 'vitest';
import { stepFor, timeChanged, ViewSteps } from '../viewSteps';
import type { TimelineViewState } from '../timelineView';

const state = (left: number, span = 1000): TimelineViewState => ({
  time: [left, left + span],
  rowHeight: 24,
  topRowId: 'row',
});
function move(
  steps: ViewSteps<string>,
  before: TimelineViewState,
  after: TimelineViewState,
  owner = 'lot',
) {
  const step = stepFor(owner, before, after, 'wheel');
  if (step) steps.record(step);
}

const available = (steps: ViewSteps<string>) => steps.has(() => true);

function back(steps: ViewSteps<string>, now: TimelineViewState) {
  return steps.back((step) =>
    step.time !== undefined && timeChanged(step.time, now.time)
      ? 'visible'
      : 'unchanged',
  );
}

it('drops the oldest steps above thirty', () => {
  const steps = new ViewSteps<string>();
  for (let left = 0; left < 32; left++)
    move(steps, state(left), state(left + 1), left % 2 ? 'lot' : 'wafer');
  for (let left = 32; left > 2; left--)
    expect(back(steps, state(left))).toEqual({
      time: [left - 1, left - 1 + 1000],
    });
  expect(back(steps, state(2))).toBeUndefined();
});

it.each([10, 3000])(
  'does not record time drift within tolerance at span %i',
  (span) => {
    const steps = new ViewSteps<string>();
    move(steps, state(0, span), state(0.0009, span));
    expect(available(steps)).toBe(false);
    move(steps, state(0, span), state(0.01, span));
    expect(available(steps)).toBe(true);
  },
);

it('does not record 0.002 ms of drift across a 3000 ms span', () => {
  const steps = new ViewSteps<string>();
  move(steps, state(0, 3000), state(0.002, 3000));
  expect(available(steps)).toBe(false);
});

it('keeps hidden work while taking a visible step and dropping unchanged work', () => {
  const steps = new ViewSteps<string>();
  const hidden = {
    rows: { owner: 'lot', before: { rowHeight: 10, topRowId: null } },
  };
  steps.record({ time: null });
  steps.record(hidden);
  steps.record({ time: [0, 100] });
  expect(
    steps.back((step) =>
      step.rows ? 'hidden' : step.time === null ? 'visible' : 'unchanged',
    ),
  ).toEqual({ time: null });
  expect(steps.back(() => 'visible')).toEqual(hidden);
  expect(steps.back(() => 'visible')).toBeUndefined();
});

it.each([
  ['wheel', { time: [0, 1000] }],
  [
    'drag',
    {
      time: [0, 1000],
      rows: { owner: 'lot', before: { rowHeight: 24, topRowId: 'row' } },
    },
  ],
  [
    'move',
    {
      time: [0, 1000],
      rows: { owner: 'lot', before: { rowHeight: 24, topRowId: 'row' } },
    },
  ],
] as const)('records the parts owned by %s', (kind, expected) => {
  expect(
    stepFor('lot', state(0), { ...state(1), topRowId: 'next' }, kind),
  ).toEqual(expected);
});
