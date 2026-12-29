import { expect, it, vi } from 'vitest';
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
      expect(second.mock.calls).toEqual([[same]]);
    }
  } finally {
    vi.useRealTimers();
  }
});
