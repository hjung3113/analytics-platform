import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { dragMark, markStep, roundMark } from '../timelineMark';
import { markKey } from '../timelineKeys';
import { SETTLED_MS, TimelineViewStore, type TimelineMove, type TimelineViewState } from '../timelineView';

type Period = readonly [number, number];
type Focus = 'label' | 'bar' | 'elsewhere';
const initial: Period = [0, 20_000];
const raster = { columns: 200, ratio: 1 };
const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Shift+ArrowLeft', 'Shift+ArrowRight', 'Home', 'End', 'Delete', 'Backspace', 'Escape'] as const;
const operations = [
  'axis down', 'axis short', 'axis long', 'release', 'cancel', 'label down', 'label move',
  'wheel', 'zoom', 'pan', 'undo', 'view key', 'mark key', 'escape', 'choose', 'revision',
  'wider', 'narrower', 'hide', 'leave', 'return', 'second',
] as const;
type Operation = (typeof operations)[number];
type Command = [Operation, number];

function scene() {
  const store = new TimelineViewStore({ time: initial });
  const changes: Array<TimelineMove | TimelineViewState | boolean> = [];
  let domain: Period = initial, revision = 0;
  const fit = (state: TimelineViewState): TimelineViewState => {
    if (!state.time) return state;
    const from = Math.max(state.time[0], domain[0]);
    const to = Math.min(state.time[1], domain[1]);
    return { ...state, time: from < to ? [from, to] : domain };
  };
  let continued: TimelineViewStore | undefined;
  const attach = () => store.attach({
    apply: (next, by, run) => {
      if (!store.begin(run ?? 'move', by)) return;
      store.report(fit({ ...store.get(), ...next }));
      if (!run) store.end('move');
    },
    revealBar: () => false, read: () => store.get(),
    effective: saved => fit(saved ?? store.get()), limits: () => ({ domain }),
    continueOn(copy) {
      continued = copy;
      copy.attach({
        apply: () => {}, revealBar: () => false, read: () => copy.get(),
        effective: saved => fit(saved ?? copy.get()), limits: () => ({ domain }),
      }, String(revision));
    },
  }, String(revision));
  let owner = attach();
  store.onMove(move => changes.push(move));
  store.subscribeSettled(state => changes.push(state));
  store.subscribe(state => changes.push(state), { when: 'settled' });
  store.steps.subscribe(() => changes.push(store.steps.canGoBack()));
  return {
    store, changes,
    get owner() { return owner; },
    domain(next: Period) { domain = next; owner.keep(fit(store.get())); },
    keyPeriod(time: Period) { owner.report(fit({ ...store.get(), time })); },
    revise() { owner.revise(String(++revision)); owner.settle(fit(store.get())); },
    attach() { owner = attach(); owner.keep(fit(store.get())); },
    second() {
      continued = undefined;
      owner = attach();
      owner.keep(fit(store.get()));
      return continued as TimelineViewStore | undefined;
    },
    undo() {
      const next = owner.back();
      if (next) store.set(next);
    },
  };
}

function play(commands: Command[]) {
  const real = scene(), baseline = scene();
  const heard: Array<number | null> = [], alsoHeard: Array<number | null> = [];
  const expected: Array<number | null> = [];
  real.store.subscribeMark(mark => heard.push(mark));
  real.store.subscribeMark(mark => alsoHeard.push(mark));
  let mark: number | null = null, domain: Period = initial, saved: number | null = null;
  let label = false, mounted = true, chosen = false, actualChosen = false;
  let axis: { release: number; zoom: boolean } | undefined;
  let focus: Focus = 'elsewhere';
  let hold: ReturnType<typeof real.owner.takeMark>;
  const modelMark = (next: number | null) => {
    if (mark !== next) expected.push(next);
    mark = next;
  };
  const cancelLabel = () => {
    if (!label) return false;
    label = false;
    modelMark(saved !== null && saved >= domain[0] && saved <= domain[1] ? saved : null);
    return true;
  };
  const actualDrag = () => {
    if (!hold) return false;
    hold.finish(true);
    return true;
  };
  const select = () => { const was = actualChosen; actualChosen = false; return was; };
  const escape = {
    endDrag: actualDrag, endPlace: select, markFocused: () => focus === 'label',
    endMark: () => {
      if (real.store.mark === null) return false;
      real.store.setMark(null);
      return true;
    },
  };
  let unregister = real.store.onEscape(escape);
  for (const [op, n] of commands) {
    const visible = baseline.store.get().time ?? domain;
    const span = visible[1] - visible[0];
    const grid = span < 100 ? 1 : span < 1_000 ? 10 : span < 10_000 ? 100 : 1_000;
    const first = Math.ceil(visible[0] / grid) * grid, last = Math.floor(visible[1] / grid) * grid;
    const quantize = (time: number) => Math.min(last, Math.max(first, Math.floor(time / grid + 0.5) * grid));
    const time = visible[0] + ((visible[1] - visible[0]) * n) / 100;
    const person = { by: 'person' } as const;
    const apply = (period: Period, by?: typeof person) => {
      real.store.set({ time: period }, by);
      baseline.store.set({ time: period }, by);
    };
    const volume = 20_000 - n * 100;
    const next: Period = [n * 30, n * 30 + volume];

    switch (op) {
      case 'axis down': if (mounted && !label) axis = { release: time, zoom: false }; break;
      case 'axis short': if (axis) axis.release = time; break;
      case 'axis long': if (axis) axis.zoom = true; break;
      case 'release':
        if (axis?.zoom) apply(next, person);
        else if (axis) {
          const at = quantize(axis.release);
          if (at >= domain[0] && at <= domain[1]) modelMark(at);
          real.owner.setMark(roundMark(axis.release, visible, markStep(visible, raster)));
        }
        axis = undefined;
        if (label) { label = false; hold?.finish(false); }
        break;
      case 'cancel':
      case 'hide':
        axis = undefined;
        if (cancelLabel()) actualDrag();
        break;
      case 'label down':
        if (mounted && !axis && !label && mark !== null && mark >= first && mark <= last) {
          saved = mark;
          hold = real.owner.takeMark(() => { hold = undefined; });
          expect(hold?.start()).toBe(true);
          label = true;
        }
        break;
      case 'label move':
        if (label && saved !== null) {
          const distance = n - 50;
          modelMark(quantize(saved + distance * (visible[1] - visible[0]) / 200));
          real.owner.setMark(dragMark(saved, distance, visible, raster));
        }
        break;
      case 'wheel':
        real.store.set({ time: next }, { ...person, run: 'wheel' });
        if (!label) baseline.store.set({ time: next }, { ...person, run: 'wheel' });
        break;
      case 'zoom':
      case 'view key':
        if (label) expect(real.owner.begin('key:Equal')).toBe(false);
        else if (mounted) {
          for (const each of [real, baseline]) {
            each.owner.begin('key:Equal');
            each.keyPeriod(next);
            each.owner.endKey();
          }
        }
        break;
      case 'pan':
        cancelLabel();
        apply(next);
        break;
      case 'undo':
        real.undo();
        if (!label) baseline.undo();
        break;
      case 'mark key':
        if (mounted && !label) {
          const code = keys[n % keys.length] ?? '';
          const old = mark;
          const offset = [-1, 1, 1, -1, -10, 10][n % keys.length];
          const one = Math.ceil((visible[1] - visible[0]) / 200 / grid) * grid;
          if (offset !== undefined) modelMark(old === null ? quantize((visible[0] + visible[1]) / 2)
            : old < visible[0] ? first : old > visible[1] ? last
              : offset < 0 ? quantize(Math.floor(old / grid) * grid + offset * one)
                : quantize(Math.ceil(old / grid) * grid + offset * one));
          else modelMark(code === 'Home' ? first : code === 'End' ? last : null);
          const result = markKey({ code: code.replace('Shift+', ''), shiftKey: code.startsWith('Shift+') }, visible, raster, old);
          if (result) real.owner.setMark(result.mark);
        }
        break;
      case 'choose': chosen = actualChosen = mounted; break;
      case 'escape': {
        focus = n % 3 === 0 ? 'label' : n % 3 === 1 ? 'bar' : 'elsewhere';
        if (axis) { axis = undefined; break; }
        let ended = true;
        if (!cancelLabel()) {
          if (focus === 'label' && mark !== null && mounted) modelMark(null);
          else if (chosen) chosen = false;
          else if (mark !== null && mounted) modelMark(null);
          else ended = false;
        }
        expect(real.store.escape()).toBe(ended);
        break;
      }
      case 'revision':
        if (mounted) {
          axis = undefined; label = false; modelMark(null);
          real.revise(); baseline.revise();
        }
        break;
      case 'wider':
      case 'narrower':
        if (mounted) {
          domain = op === 'wider' ? [-5_000, 25_000] : [4_000, 16_000];
          if (mark !== null && (mark < domain[0] || mark > domain[1])) {
            label = false;
            modelMark(null);
          }
          real.domain(domain); baseline.domain(domain);
        }
        break;
      case 'leave':
        if (mounted) {
          axis = undefined; cancelLabel(); chosen = actualChosen = false;
          real.owner.detach(); baseline.owner.detach();
          unregister(); mounted = false;
        }
        break;
      case 'second': {
        if (!mounted) break;
        cancelLabel();
        const first = real.second(), unmarked = baseline.second();
        expect(first?.mark, op).toBe(mark);
        expect(first?.get(), op).toEqual(unmarked?.get());
        break;
      }
      case 'return':
        cancelLabel();
        real.attach(); baseline.attach();
        if (!mounted) unregister = real.store.onEscape(escape);
        mounted = true;
        break;
    }
    vi.advanceTimersByTime(n % 4 === 0 ? SETTLED_MS * 2 : 10);
    expect(real.store.mark, op).toBe(mark);
    expect(actualChosen, op).toBe(chosen);
    expect(heard, op).toEqual(expected);
    expect(alsoHeard, op).toEqual(expected);
    expect(real.store.get(), op).toEqual(baseline.store.get());
    expect(real.store.steps.canGoBack(), op).toBe(baseline.store.steps.canGoBack());
    expect(real.changes, op).toEqual(baseline.changes);
  }
  if (label) hold?.finish(false);
  let before: Partial<TimelineViewState> | undefined;
  do {
    before = baseline.store.back();
    expect(real.store.back()).toEqual(before);
    if (before) {
      real.store.set(before);
      baseline.store.set(before);
    }
  } while (before);
}

const seedCount = Number(process.env.AP_MARK_ORDER_SEEDS ?? 12);
it.each(Array.from({ length: seedCount }, (_, index) => index + 1))('follows marked-time orders, seed %d', seed => {
  vi.useFakeTimers();
  try {
    const [commands] = fc.sample(fc.array(fc.tuple(fc.constantFrom(...operations), fc.integer({ min: 0, max: 99 })), {
      minLength: 80, maxLength: 100,
    }), { seed, numRuns: 1 });
    expect(commands).toBeDefined();
    if (commands) play([
      ['axis down', 50], ['release', 50], ['choose', 0], ['label down', 0], ['label move', 80],
      ['escape', 0], ['escape', 0], ['escape', 1], ['axis down', 50], ['release', 50],
      ['label down', 0], ['label move', 70], ['label move', 80], ['revision', 0], ...commands,
    ]);
  } finally {
    vi.useRealTimers();
  }
}, 1_000);
