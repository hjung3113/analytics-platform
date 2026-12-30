import { expect, it } from 'vitest';
import { TimelineViewStore, type TimelineViewState } from '../timelineView';

type Rows = Omit<TimelineViewState, 'time'>;
type Mode = 0 | 1;
type Step = { mode: Mode; time?: TimelineViewState['time']; rows?: Rows };

it('matches two sharing views to a model through 24 seeded histories', () => {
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
    const views = [lot, new TimelineViewStore(initial[1], lot)] as const;
    const mount = (view: TimelineViewStore) =>
      view.attach({
        apply(next, by) {
          view.begin('move', by);
          view.keep({ ...view.get(), ...next });
          view.end('move');
        },
        read: () => view.get(),
        effective: (saved) => saved ?? view.get(),
        revealBar: () => false,
        limits: () => ({ domain: [-100, 500] }),
      });
    let mode: Mode = 0,
      revision = 0;
    let time: TimelineViewState['time'] = null;
    let rows = [...initial] as [Rows, Rows];
    const history: Step[] = [];
    views[0].revision = views[1].revision = String(revision);
    let mounted = mount(views[mode]);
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
    for (let event = 0; event < 160; event++) {
      const view = views[mode];
      const action = pick(13);
      if (action === 0) {
        mounted.detach();
        mode = other(mode);
        views[mode].revision = String(revision);
        mounted = mount(views[mode]);
      } else if (action === 1) {
        views[mode].revision = String(++revision);
        time = null;
        rows = [...initial];
        history.length = 0;
      } else if (action <= 3) {
        const next = view.back();
        if (next) view.set(next);
        for (let index = history.length - 1; index >= 0; index--) {
          const step = history[index]!;
          if (available(step, mode)) {
            if (step.time !== undefined) time = step.time;
            if (step.rows !== undefined) rows[step.mode] = step.rows;
            history.splice(index, 1);
            break;
          }
          if (!takesRows(step)) history.splice(index, 1);
        }
      } else {
        const by = action <= 7 || action === 12 ? 'person' : 'code';
        const target: Mode = action >= 11 ? other(mode) : mode;
        const start = pick(12) * 10;
        const span = 40 + pick(8) * 10;
        const nextTime = start ? ([start, start + span] as const) : null;
        const nextRows = {
          rowHeight: 10 + pick(5) * 5,
          topRowId: ['a', 'b', null][pick(3)] ?? null,
        };
        const withTime = action !== 5 && action !== 8 && action !== 9;
        const withRows = action !== 4 && action !== 7 && action !== 11;
        if (by === 'person') {
          const timeStep = withTime && !sameTime(time, nextTime) ? { time } : {};
          const rowStep =
            withRows && !sameRows(rows[target], nextRows)
              ? { rows: rows[target] }
              : {};
          if (target !== mode && 'time' in timeStep)
            history.push({ mode, ...timeStep });
          const step =
            target === mode ? { ...timeStep, ...rowStep } : rowStep;
          if ('time' in step || 'rows' in step)
            history.push({ mode: target, ...step });
          if (history.length > 30) history.splice(0, history.length - 30);
        }
        views[target].set(
          { ...(withTime && { time: nextTime }), ...(withRows && nextRows) },
          { by },
        );
        if (withTime) time = nextTime;
        if (withRows) rows[target] = nextRows;
      }
      for (const index of [0, 1] as const) {
        expect(
          views[index].get(),
          `seed ${seed}, event ${event}, mode ${index}`,
        ).toEqual({ time, ...rows[index] });
        expect(views[index].get()).toBe(views[index].get());
        expect(
          views[index].steps.canGoBack(),
          `seed ${seed}, event ${event}, mode ${index}`,
        ).toBe(history.some((step) => available(step, index)));
      }
    }
    mounted.detach();
  }
});

it('shares one thirty-step budget across both modes', () => {
  const lot = new TimelineViewStore();
  const wafer = new TimelineViewStore({ rowHeight: 40 }, lot);
  for (let step = 1; step <= 32; step++) {
    const view = step % 2 === 0 ? wafer : lot;
    view.set({ time: [step, step + 100] }, { by: 'person' });
  }
  for (let step = 32; step > 2; step--) {
    const next = wafer.back();
    expect(next).toEqual({ time: [step - 1, step + 99] });
    wafer.set(next!);
  }
  expect(lot.steps.canGoBack()).toBe(false);
  expect(wafer.steps.canGoBack()).toBe(false);
});
