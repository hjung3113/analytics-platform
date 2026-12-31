import { expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { stepFor, timeChanged, ViewSteps } from '../viewSteps';
import { TimelineViewStore, type TimelineViewState } from '../timelineView';

const state = (left: number, span = 1000): TimelineViewState => ({
  time: [left, left + span],
  rowHeight: 24,
  topRowId: 'row',
});
function move(
  steps: ViewSteps<string>,
  before: TimelineViewState,
  after: TimelineViewState,
) {
  const step = stepFor('lot', before, after, 'wheel');
  if (step) steps.record(step);
}

const available = (steps: ViewSteps<string>) => steps.has(() => true);

it('undoes successive external actions in order, and retires the previous owner', () => {
  fc.assert(fc.property(fc.array(fc.integer(), { minLength: 2, maxLength: 20 }), values => {
    const view = new TimelineViewStore();
    const owner = new AbortController();
    let value: number | undefined;
    for (const next of values) {
      const before = value;
      view.recordUndo(() => { value = before; }, owner.signal);
      value = next;
    }
    expect(view.steps.canGoBack()).toBe(true);
    expect(view.back()).toEqual({});
    expect(value).toBe(values.at(-2));
    owner.abort();
    expect(view.steps.canGoBack()).toBe(false);
    expect(view.back()).toBeUndefined();
    expect(value).toBe(values.at(-2));
  }));
});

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
    move(steps, state(left), state(left + 1));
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

it.each(['newest visible', 'hidden rows only'] as const)(
  'projects only what Undo can use with thirty steps: %s',
  (history) => {
    const lot = new TimelineViewStore(state(0));
    const wafer = lot.share();
    for (let index = 0; index < 30; index++) {
      if (history === 'hidden rows only') {
        wafer.set({ rowHeight: 25 + index }, { by: 'person' });
      } else {
        lot.set({ time: state(index === 29 ? 2 : 0).time });
        lot.set(
          { time: state(1).time, ...(index === 29 && { rowHeight: 32 }) },
          { by: 'person' },
        );
      }
    }
    lot.set({ time: state(0).time });
    const effective = vi.fn((saved?: TimelineViewState) => saved ?? lot.get());
    const target = lot.attach({
      apply: () => {},
      revealBar: () => false,
      read: () => lot.get(),
      effective,
      limits: () => ({ domain: [-1000, 3000] }),
    });
    try {
      const visible = history === 'newest visible';
      expect(lot.steps.canGoBack()).toBe(visible);
      expect(effective).toHaveBeenCalledTimes(visible ? 2 : 0);
      effective.mockClear();
      expect(lot.back()).toEqual(
        visible ? { time: state(2).time, rowHeight: 24 } : undefined,
      );
      expect(effective).toHaveBeenCalledTimes(visible ? 2 : 0);
    } finally {
      target.detach();
    }
    if (history === 'hidden rows only') {
      const returned = lot.attach({
        apply: () => {},
        revealBar: () => false,
        read: () => wafer.get(),
        effective: (saved) => saved ?? wafer.get(),
        limits: () => ({ domain: [-1000, 3000] }),
      }, undefined, wafer);
      try {
        expect(lot.steps.canGoBack()).toBe(true);
      } finally {
        returned.detach();
      }
    }
  },
);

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
