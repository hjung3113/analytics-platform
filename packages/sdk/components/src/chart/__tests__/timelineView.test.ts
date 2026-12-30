import { describe, expect, it, vi } from 'vitest';
import { SETTLED_MS, TimelineViewStore } from '../timeline/timelineView';

it('keeps listener delivery in order when a frame listener changes the period (C12)', () => {
  vi.useFakeTimers();
  try {
    const view = new TimelineViewStore({ time: [0, 300] });
    const first = [100, 200] as const, next = [120, 180] as const;
    const frame = [vi.fn(), vi.fn()], settled = [vi.fn(), vi.fn()], internal = [vi.fn(), vi.fn()];
    view.subscribe(state => {
      if (state.time === first) view.set({ time: next });
    }, { when: 'frame' });
    for (const listener of frame) view.subscribe(listener, { when: 'frame' });
    for (const listener of settled) view.subscribe(listener, { when: 'settled' });
    for (const listener of internal) view.subscribeSettled(listener);
    view.set({ time: first });
    expect(view.get().time).toEqual(next);
    for (const listener of frame) {
      const times = listener.mock.calls.map(([state]) => state.time);
      expect(times.at(-1)).toEqual(next);
      expect(times).toEqual(times.length === 1 ? [next] : [first, next]);
    }
    vi.advanceTimersByTime(SETTLED_MS);
    for (const listener of [...settled, ...internal]) {
      expect(listener.mock.calls.map(([state]) => state.time)).toEqual([next]);
    }
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the newer lifecycle settlement and plot when a listener writes another one (C12)', () => {
  const view = new TimelineViewStore({ time: [0, 300] });
  const first = [100, 200] as const, next = [120, 180] as const;
  const place = { boxLeft: 0, boxWidth: 800, plotLeft: 176, plotWidth: 624 };
  const report = (time: typeof first | typeof next, plotLeft: number) => {
    attachment.settle({ ...view.get(), time }, { ...place, plotLeft });
  };
  const attachment = view.attach({
    apply: ({ time }) => { if (time === next) report(next, 200); },
    revealBar: () => false,
    read: () => view.get(),
    effective: saved => saved ?? view.get(),
    limits: () => ({ domain: [0, 300] }),
  }, 'one');
  const settled = vi.fn(), plots = vi.fn();
  view.subscribeSettled(({ time }) => { if (time === first) view.set({ time: next }); });
  view.subscribeSettled(settled);
  view.subscribePlot(plot => { if (plot?.plotLeft === 190) view.set({ time: next }); });
  view.subscribePlot(plots);
  report(first, 180);
  expect(settled.mock.calls.map(([state]) => state.time)).toEqual([next]);
  expect(view.settledTime).toEqual(next);
  expect(plots.mock.calls.map(([plot]) => plot.plotLeft)).toEqual([200]);

  attachment.reportPlot({ ...place, plotLeft: 190 });
  expect(plots.mock.calls.map(([plot]) => plot.plotLeft)).toEqual([200, 200]);
  expect(view.plot?.plotLeft).toBe(200);
});

it('lets only the current attachment write the plot place (C13)', () => {
  const view = new TimelineViewStore();
  const target = { apply: vi.fn(), revealBar: () => false, read: () => view.get(), effective: (saved?: ReturnType<TimelineViewStore['get']>) => saved ?? view.get(), limits: () => ({ domain: [0, 300] as const }) };
  const place = { boxLeft: 0, boxWidth: 800, plotLeft: 176, plotWidth: 624 };
  const listener = vi.fn();
  view.subscribePlot(listener);
  const attachment = view.attach(target, 'one');
  attachment.reportPlot(place);
  expect(view.plot).toEqual(place);
  attachment.detach();
  attachment.reportPlot(place);
  expect(view.plot).toBeNull();
  expect(listener.mock.calls.map(([plot]) => plot)).toEqual([place, null]);
  expect('reportPlot' in view).toBe(false);
});

it.each(['frame', 'settled'] as const)('tells nobody of the period before once a %s listener has changed the query', when => {
  vi.useFakeTimers();
  try {
    for (const change of ['revise', 'attach'] as const) {
      const view = new TimelineViewStore({ time: [0, 300] });
      const target = { apply: vi.fn(), revealBar: () => false, read: () => view.get(), effective: (saved?: ReturnType<TimelineViewStore['get']>) => saved ?? view.get(), limits: () => ({ domain: [0, 900] as const }) };
      const attachment = view.attach(target, 'one');
      const old = { ...view.get(), time: [100, 200] as const };
      let current = attachment;
      view.subscribe(state => {
        if (state !== old) return;
        if (change === 'revise') attachment.revise('two'); else current = view.attach(target, 'two');
      }, { when });
      const second = vi.fn();
      view.subscribe(second, { when });
      attachment.report(old);
      vi.advanceTimersByTime(SETTLED_MS);
      expect(second).not.toHaveBeenCalled();
      // The new query may stand at the same period: whoever missed the delivery still hears of it.
      const same = { ...old };
      current.report(same);
      vi.advanceTimersByTime(SETTLED_MS);
      expect(second.mock.calls).toEqual([[same, same.time]]);
    }
  } finally {
    vi.useRealTimers();
  }
});

const stubTarget = (view: TimelineViewStore) => ({
  apply: vi.fn(),
  revealBar: () => false,
  read: () => view.get(),
  effective: (saved?: ReturnType<TimelineViewStore['get']>) => saved ?? view.get(),
  limits: () => ({ domain: [0, 300] as const }),
});

it.each([0, SETTLED_MS + 1])('settles back to the last reported period after detach and %s ms wait (A1)', wait => {
  vi.useFakeTimers();
  try {
    const first = [20, 200] as const, kept = [50, 150] as const;
    const view = new TimelineViewStore();
    const pub = vi.fn(), frame = vi.fn(), inner = vi.fn();
    view.subscribe(pub, { when: 'settled' });
    view.subscribe(frame, { when: 'frame' });
    view.subscribeSettled(inner);
    const attachment = view.attach(stubTarget(view), 'q');
    attachment.settle({ ...view.get(), time: [0, 300] });
    attachment.report({ ...view.get(), time: first });
    vi.advanceTimersByTime(wait);
    attachment.keep({ ...view.get(), time: kept });
    attachment.detach();
    expect(view.settledTime).toEqual(kept);
    view.set({ time: [...first] });
    vi.advanceTimersByTime(SETTLED_MS * 3);
    expect(view.settledTime).toEqual(first);
    expect(frame).toHaveBeenCalledTimes(1);
    expect(pub).toHaveBeenCalledTimes(1);
    expect(inner.mock.calls.at(-1)?.[0].time).toEqual(first);
  } finally {
    vi.useRealTimers();
  }
});

it('settles back to the last reported period after replacement (A1)', () => {
  vi.useFakeTimers();
  try {
    const first = [20, 200] as const, kept = [50, 150] as const;
    const view = new TimelineViewStore();
    const firstAttachment = view.attach(stubTarget(view), 'q');
    firstAttachment.report({ ...view.get(), time: first });
    firstAttachment.keep({ ...view.get(), time: kept });
    const replacement = view.attach(stubTarget(view), 'q');
    replacement.settle(view.get());
    expect(view.settledTime).toEqual(kept);
    replacement.report({ ...view.get(), time: first });
    vi.advanceTimersByTime(SETTLED_MS * 3);
    expect(view.settledTime).toEqual(first);
  } finally {
    vi.useRealTimers();
  }
});

it('does not postpone settlement when an unchanged view is reported repeatedly (A2)', () => {
  vi.useFakeTimers();
  try {
    const period = [20, 200] as const;
    const view = new TimelineViewStore(), inner = vi.fn();
    const attachment = view.attach(stubTarget(view), 'q');
    attachment.settle(view.get());
    view.subscribeSettled(inner);
    attachment.report({ ...view.get(), time: period });
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(SETTLED_MS / 3);
      attachment.report({ ...view.get(), time: period });
    }
    expect(inner).toHaveBeenCalledTimes(1);
    expect(view.settledTime).toEqual(period);
  } finally {
    vi.useRealTimers();
  }
});

it('does not settle a period left behind by a detach while still notifying public settled (A3)', () => {
  vi.useFakeTimers();
  try {
    const first = [20, 200] as const, kept = [50, 150] as const;
    const view = new TimelineViewStore(), pub = vi.fn();
    view.subscribe(pub, { when: 'settled' });
    const attachment = view.attach(stubTarget(view), 'q');
    attachment.report({ ...view.get(), time: first });
    attachment.keep({ ...view.get(), time: kept });
    attachment.detach();
    vi.advanceTimersByTime(SETTLED_MS + 1);
    expect(view.settledTime).toEqual(kept);
    expect(pub.mock.calls.map(([state]) => state.time)).toEqual([first]);
  } finally {
    vi.useRealTimers();
  }
});

it('waits a full rest when a public settled listener writes B then A (C2)', () => {
  vi.useFakeTimers();
  try {
    const a = [20, 200] as const, b = [50, 150] as const;
    const view = new TimelineViewStore(), inner = vi.fn();
    let rewritten = false;
    view.subscribe(() => {
      if (rewritten) return;
      rewritten = true;
      view.set({ time: b });
      view.set({ time: a });
    }, { when: 'settled' });
    view.subscribeSettled(inner);
    view.set({ time: a });
    vi.advanceTimersByTime(SETTLED_MS);
    expect(inner).toHaveBeenCalledTimes(1);
    expect(inner.mock.calls[0]?.[0].time).toEqual(a);
    vi.advanceTimersByTime(SETTLED_MS);
    expect(inner).toHaveBeenCalledTimes(2);
    expect(inner.mock.calls[1]?.[0].time).toEqual(a);
    vi.advanceTimersByTime(SETTLED_MS * 2);
    expect(inner).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

describe('public settled listener re-entry table (C2)', () => {
  const a = [20, 200] as const, b = [50, 150] as const, domain = [0, 300] as const;
  const attachDouble = (view: TimelineViewStore) => {
    const attachment = view.attach({
      apply: next => { attachment.report({ ...view.get(), ...next }); },
      revealBar: () => false,
      read: () => view.get(),
      effective: saved => saved ?? view.get(),
      limits: () => ({ domain }),
    }, 'q');
    attachment.settle(view.get());
    return attachment;
  };
  const cases = [
    {
      name: 'nothing',
      write: () => {},
      afterNotice: { settledTime: a, inner: 1, pub: 1, pubAfter: 1 },
      afterRest: { settledTime: a, inner: 1, pub: 1, pubAfter: 1, last: { time: a, topRowId: null, rowHeight: 24 } },
    },
    {
      name: 'same period as a new tuple',
      write: (view: TimelineViewStore) => { view.set({ time: [...a] }); },
      afterNotice: { settledTime: a, inner: 1, pub: 1, pubAfter: 1 },
      afterRest: { settledTime: a, inner: 1, pub: 1, pubAfter: 1, last: { time: a, topRowId: null, rowHeight: 24 } },
    },
    {
      name: 'B',
      write: (view: TimelineViewStore) => { view.set({ time: b }); },
      afterNotice: { settledTime: a, inner: 1, pub: 1, pubAfter: 0 },
      afterRest: { settledTime: b, inner: 2, pub: 2, pubAfter: 1, last: { time: b, topRowId: null, rowHeight: 24 } },
    },
    {
      name: 'B then A',
      write: (view: TimelineViewStore) => { view.set({ time: b }); view.set({ time: a }); },
      afterNotice: { settledTime: a, inner: 1, pub: 1, pubAfter: 0 },
      afterRest: { settledTime: a, inner: 2, pub: 2, pubAfter: 1, last: { time: a, topRowId: null, rowHeight: 24 } },
    },
    {
      name: "A's rows only",
      write: (view: TimelineViewStore) => { view.set({ topRowId: 'r2' }); },
      afterNotice: { settledTime: a, inner: 1, pub: 1, pubAfter: 0 },
      afterRest: { settledTime: a, inner: 2, pub: 2, pubAfter: 1, last: { time: a, topRowId: 'r2', rowHeight: 24 } },
    },
  ] as const;

  const matrix = (['attached', 'none'] as const).flatMap(mode => cases.map(entry => ({ mode, ...entry })));

  it.each(matrix)('settles in order when listener writes $name ($mode)', ({ mode, write, afterNotice, afterRest }) => {
    vi.useFakeTimers();
    try {
      const view = new TimelineViewStore();
      if (mode === 'attached') attachDouble(view);
      const inner = vi.fn(), pub = vi.fn(), pubAfter = vi.fn();
      let wrote = false;
      view.subscribeSettled(inner);
      view.subscribe(pub, { when: 'settled' });
      view.subscribe(() => {
        if (wrote) return;
        wrote = true;
        write(view);
      }, { when: 'settled' });
      view.subscribe(pubAfter, { when: 'settled' });

      view.set({ time: a });
      vi.advanceTimersByTime(SETTLED_MS);
      expect(view.settledTime).toEqual(afterNotice.settledTime);
      expect(inner).toHaveBeenCalledTimes(afterNotice.inner);
      expect(pub).toHaveBeenCalledTimes(afterNotice.pub);
      expect(pubAfter).toHaveBeenCalledTimes(afterNotice.pubAfter);

      vi.advanceTimersByTime(SETTLED_MS);
      expect(view.settledTime).toEqual(afterRest.settledTime);
      expect(inner).toHaveBeenCalledTimes(afterRest.inner);
      expect(pub).toHaveBeenCalledTimes(afterRest.pub);
      expect(pubAfter).toHaveBeenCalledTimes(afterRest.pubAfter);
      expect(inner.mock.calls.at(-1)?.[0]).toEqual(afterRest.last);
      expect(pub.mock.calls.at(-1)?.[0]).toEqual(afterRest.last);
      expect(pubAfter.mock.calls.at(-1)?.[0]).toEqual(afterRest.last);
    } finally {
      vi.useRealTimers();
    }
  });
});
