import { expect, it, vi } from 'vitest';
import { storeOf, TimelineViewStore, type TimelineView, type TimelineViewState } from '../timelineView';

type Rows = Omit<TimelineViewState, 'time'>;
type Mode = 0 | 1;
type Step = { mode: Mode; time?: TimelineViewState['time']; rows?: Rows };

it('matches two sharing views to a model through 24 seeded histories', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    playSharingHistories();
  } finally {
    vi.useRealTimers();
  }
});

function playSharingHistories() {
  const initial: [Rows, Rows] = [
    { rowHeight: 10, topRowId: null },
    { rowHeight: 40, topRowId: null },
  ];
  for (let seed = 1; seed <= 24; seed++) {
    let random = seed;
    const pick = (count: number) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return (random >>> 16) % count;
    };
    const lot = new TimelineViewStore(initial[0]);
    const views = [lot, lot.share(initial[1])] as const;
    const mount = (view: TimelineView) => {
      const attachment = lot.attach({
        apply(next, by, run) {
          lot.begin(run ?? 'move', by);
          lot.keep({ ...view.get(), ...next });
          if (!run) lot.end('move');
        },
        read: () => view.get(),
        effective: (saved) => saved ?? view.get(),
        revealBar: () => false,
        limits: () => ({ domain: [-100, 500] }),
      }, String(revision), view);
      const top = lot.takeUndoTop();
      if (top !== undefined) lot.keep({ ...view.get(), topRowId: top });
      return attachment;
    };
    let mode: Mode = 0,
      revision = 0;
    let time: TimelineViewState['time'] = null;
    let rows = [...initial] as [Rows, Rows];
    const history: Step[] = [];
    let mounted: ReturnType<typeof mount> | undefined = mount(views[mode]);
    const requested: [string | null | undefined, string | null | undefined] = [undefined, undefined];
    let wheel: { mode: Mode; time: TimelineViewState['time']; rows: Rows } | undefined;
    const other = (index: Mode): Mode => (index === 0 ? 1 : 0);
    const sameTime = (
      a: TimelineViewState['time'],
      b: TimelineViewState['time'],
    ) => a?.[0] === b?.[0] && a?.[1] === b?.[1];
    const sameRows = (a: Rows, b: Rows) =>
      a.rowHeight === b.rowHeight && a.topRowId === b.topRowId;
    const takesTime = (step: Step) =>
      step.time !== undefined && !sameTime(step.time, time);
    const takesRows = (step: Step) =>
      step.rows !== undefined && !sameRows(step.rows, rows[step.mode]);
    const available = (step: Step, index: Mode) =>
      takesTime(step) || (step.mode === index && takesRows(step));
    const record = (step: Step) => {
      if (step.time === undefined && step.rows === undefined) return;
      history.push(step);
      if (history.length > 30) history.shift();
    };
    const wheelStep = (): Step | undefined => wheel && {
      mode: wheel.mode,
      ...(!sameTime(time, wheel.time) && { time: wheel.time }),
      ...(rows[wheel.mode].rowHeight !== wheel.rows.rowHeight && { rows: wheel.rows }),
    };
    const finishWheel = () => {
      const step = wheelStep();
      if (step) record(step);
      wheel = undefined;
    };
    for (let event = 0; event < 160; event++) {
      const view = views[mode];
      const action = pick(16);
      if (action === 0 || action === 13) {
        if (mounted) {
          finishWheel();
          mounted.detach();
          mounted = undefined;
        }
        if (action === 0) {
          finishWheel();
          mode = other(mode);
          mounted = mount(views[mode]);
          const top = requested[mode];
          if (top !== undefined) rows[mode] = { ...rows[mode], topRowId: top };
          requested[mode] = undefined;
        }
      } else if (action === 1) {
        lot.revision = String(++revision);
        time = null;
        rows = [...initial];
        requested.fill(undefined);
        history.length = 0;
        wheel = undefined;
      } else if (action <= 3 && mounted) {
        finishWheel();
        const next = mounted.back();
        if (next) view.set(next);
        for (let index = history.length - 1; index >= 0; index--) {
          const step = history[index]!;
          if (available(step, mode)) {
            if (step.time !== undefined) time = step.time;
            if (step.rows !== undefined) {
              if (step.mode === mode) rows[mode] = step.rows;
              else {
                rows[step.mode] = { ...rows[step.mode], rowHeight: step.rows.rowHeight };
                requested[step.mode] = step.rows.topRowId;
              }
            }
            history.splice(index, 1);
            break;
          }
          if (!takesRows(step)) history.splice(index, 1);
        }
      } else if (action === 15) {
        finishWheel();
        vi.advanceTimersByTime(150);
      } else if (action >= 4) {
        const by = action <= 7 || action === 12 || action === 14 ? 'person' : 'code';
        const target: Mode = action === 11 || action === 12 ? other(mode) : mode;
        const start = pick(12) * 10;
        const span = 40 + pick(8) * 10;
        const nextTime = start ? ([start, start + span] as const) : null;
        const nextRows = {
          rowHeight: 10 + pick(5) * 5,
          topRowId: ['a', 'b', null][pick(3)] ?? null,
        };
        const withTime = action !== 5 && action !== 8 && action !== 9;
        const withRows = action !== 4 && action !== 7 && action !== 11;
        const run = action === 14 ? 'wheel' : undefined;
        const shown: Mode = mounted ? mode : target;
        if (!run && (shown === target || withTime)) finishWheel();
        if (run) wheel ??= { mode: shown, time, rows: rows[shown] };
        if (!run && by === 'person') {
          record({
            mode: shown,
            ...(withTime && !sameTime(time, nextTime) && { time }),
            ...(shown === target && withRows && !sameRows(rows[target], nextRows) && { rows: rows[target] }),
          });
        }
        views[target].set(
          { ...(withTime && { time: nextTime }), ...(withRows && nextRows) },
          { by, run },
        );
        mode = shown;
        if (withTime) time = nextTime;
        if (withRows) {
          rows[target] = nextRows;
          requested[target] = undefined;
        }
      }
      for (const index of [0, 1] as const) {
        expect(
          views[index].get(),
          `seed ${seed}, event ${event}, mode ${index}`,
        ).toEqual({ time, ...rows[index] });
        expect(views[index].get()).toBe(views[index].get());
      }
      const provisional = wheelStep();
      expect(lot.steps.canGoBack(), `seed ${seed}, event ${event}, shown ${mode}`)
        .toBe(Boolean(provisional && available(provisional, mode)) || history.some(step => available(step, mode)));
    }
    mounted?.detach();
    vi.clearAllTimers();
  }
}

it('shares one thirty-step budget across both modes', () => {
  const lot = new TimelineViewStore();
  const wafer = lot.share({ rowHeight: 40 });
  for (let step = 1; step <= 32; step++) {
    const view = step % 2 === 0 ? wafer : lot;
    view.set({ time: [step, step + 100] }, { by: 'person' });
  }
  for (let step = 32; step > 2; step--) {
    const next = storeOf(wafer).back();
    expect(next).toEqual({ time: [step - 1, step + 99] });
    wafer.set(next!);
  }
  expect(lot.steps.canGoBack()).toBe(false);
  expect(storeOf(wafer).steps.canGoBack()).toBe(false);
});
