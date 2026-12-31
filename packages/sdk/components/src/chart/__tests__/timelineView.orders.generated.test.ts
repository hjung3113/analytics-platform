import { fireEvent } from '@testing-library/dom';
import type { ECharts } from 'echarts/core';
import { expect, it, vi } from 'vitest';
import { alignedGrid, drawnTimes } from '../scatterTimeAxis';
import { bindScatterTimeView } from '../scatterTimeView';
import { plainGesture } from '../timeline/timelineGestures';
import type { TimelineElements } from '../timeline/timelineHost';
import { layoutTimeline } from '../timeline/timelineLayout';
import { createTimelineRenderer, type TimelineState } from '../timeline/timelineRenderer';
import { SETTLED_MS, TimelineViewStore, type TimelineMove, type TimelinePlotBox, type TimelineViewState } from '../timeline/timelineView';
import { recordingContext } from './laneTimelineLod.helpers';

type Period = NonNullable<TimelineViewState['time']>;
type PublicReport = { state: TimelineViewState; range: Period | null };
type Channel = 'frame' | 'public settled' | 'internal settled' | 'plot' | 'move';
type Attachment = ReturnType<TimelineViewStore['attach']>;
const WHOLE: Period = [0, 424_000];
const INITIAL: Period = [100_000, 240_000];
const PERIOD_CHANNELS = ['frame', 'public settled', 'internal settled'] as const;
const CHANNELS: readonly Channel[] = [...PERIOD_CHANNELS, 'plot', 'move'];
const box = (left: number) => ({ boxLeft: left, boxWidth: 600, plotLeft: left + 176, plotWidth: 424 });

function stateOf(revision: string, domain: Period, row = 'row'): TimelineState {
  const data: TimelineState['data'] = { revision, domain: [...domain], chunks: [] };
  return {
    data, layout: layoutTimeline(data, { rows: [{ id: row, label: 'Row' }], placements: new Map() }),
    paint: { palette: [], colorOf: new Map() }, nameOf: () => 'Row', snapLabels: { start: 'Start', end: 'End' }, altFreesSnap: true, headings: [],
    headingTexts: () => ({ count: '', toggle: '' }), onFold: () => {},
    selectedId: null, range: null, overlays: [], height: 120, leastSpan: undefined,
    emptyTimes: [], emptyNames: { loading: '', gap: '', failed: '' },
    formatTick: () => '', gestureOf: plainGesture,
    onFocus: () => {}, onSelect: () => {}, onRange: () => {}, onHover: () => {},
  };
}

function elementsAt(left: number): TimelineElements {
  const root = document.createElement('section'), scroll = document.createElement('div');
  const [canvas, overlay, axis] = [document.createElement('canvas'), document.createElement('canvas'), document.createElement('canvas')] as const;
  const spacer = document.createElement('div'), tooltip = document.createElement('div');
  scroll.append(spacer, canvas, overlay);
  root.append(axis, scroll, tooltip);
  document.body.append(root);
  for (const element of [scroll, canvas, axis]) {
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: left, width: 600, height: 120 }));
  }
  return { root, scroll, canvas, overlay, axis, spacer, tooltip };
}

function play(seed: number, frames: Map<number, FrameRequestCallback>, observed: ReadonlySet<Element>, listeners: ReadonlySet<EventListenerOrEventListenerObject>) {
  let random = seed;
  function pick(limit: number) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return (random >>> 8) % limit;
  }
  const period = (): Period => {
    const start = (50 + pick(100)) * 1000;
    return [start, start + (50 + pick(80)) * 1000];
  };
  const flush = () => {
    for (let turn = 0; frames.size && turn < 5; turn++) {
      for (const id of [...frames.keys()]) {
        const run = frames.get(id);
        frames.delete(id);
        run?.(0);
      }
    }
  };

  const view = new TimelineViewStore({ time: INITIAL });
  const attach = view.attach.bind(view);
  const attachments: Attachment[] = [];
  vi.spyOn(view, 'attach').mockImplementation((...args) => {
    const attachment = attach(...args);
    attachments.push(attachment);
    return attachment;
  });
  const scatter = document.createElement('div');
  document.body.append(scatter);
  let drawn: Period = INITIAL;
  const engine = {
    getDom: () => scatter,
    getOption: () => ({ xAxis: [{ min: drawn[0], max: drawn[1] }] }),
    getZr: () => ({ flush: () => {} }),
    getWidth: () => 600,
    getHeight: () => 120,
    resize: () => {
      drawn = [...view.settledTime!] as Period;
      drawnTimes.set(scatter, { time: view.settledTime, aligned: alignedGrid(scatter, view.plot) });
    },
  } as unknown as ECharts;

  const binding = bindScatterTimeView(engine, view);
  const scatterListeners = listeners.size;
  const events: Record<Channel, unknown[][]> = {
    frame: [[], []], 'public settled': [[], []], 'internal settled': [[], []], plot: [[], []], move: [[], []],
  };
  let nested: { channel: Channel; act: () => void } | undefined;
  /** The value during whose delivery the query changed: it is of the query before. */
  let retired: unknown;
  const subscribe = (channel: Channel, receive: (listener: (value: unknown) => void) => () => void) =>
    events[channel].map((log, index) => receive(value => {
      if (index === 1 && channel !== 'move') expect(value).toEqual(events[channel][0]!.at(-1));
      if (index === 1) expect(value).not.toBe(retired);
      log.push(value);
      if (index === 0 && nested?.channel === channel) {
        const { act } = nested;
        nested = undefined;
        act();
      }
    }));
  const stops = [
    ...subscribe('frame', fn => view.subscribe((state, range) => fn({ state, range }), { when: 'frame' })),
    ...subscribe('public settled', fn => view.subscribe((state, range) => fn({ state, range }), { when: 'settled' })),
    ...subscribe('internal settled', fn => view.subscribeSettled(fn)),
    ...subscribe('plot', fn => view.subscribePlot(fn)),
    ...subscribe('move', fn => view.onMove(fn)),
  ];

  type Owner = {
    left: number; elements: TimelineElements; renderer: ReturnType<typeof createTimelineRenderer>;
    state: TimelineState; attachment: Attachment;
  };
  const mounted = new Set<Owner>();
  let current: Owner | undefined;
  let owners = 0;
  let revision = 'query-0';
  function mount() {
    const left = ++owners * 100;
    const elements = elementsAt(left);
    const state = stateOf(revision, WHOLE);
    const renderer = createTimelineRenderer(elements, state, view);
    current = { left, elements, renderer, state, attachment: attachments.at(-1)! };
    mounted.add(current);
  }
  function detach(owner = current) {
    if (!owner) return;
    owner.renderer.destroy();
    owner.elements.root.remove();
    mounted.delete(owner);
    if (owner === current) current = undefined;
  }
  function revise() {
    if (!current) return;
    revision = `query-${pick(1000) + 1}`;
    current.state = stateOf(revision, [0, 350_000 + pick(70) * 1000]);
    current.renderer.update(current.state);
  }
  function changeData() {
    pick(170);
    if (!current) return;
    current.state = stateOf(revision, current.state.data.domain, `row-${pick(100)}`);
    current.renderer.update(current.state);
  }
  function dragStart() {
    if (!current) return;
    const { canvas } = current.elements;
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: current.left + 376, clientY: 12, button: 0, buttons: 1 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: current.left + 326, clientY: 12, button: 0, buttons: 1 });
  }
  function dragEnd() {
    if (current) fireEvent.pointerUp(current.elements.canvas, { pointerId: 1, buttons: 0 });
  }
  const rest = () => {
    for (let turn = 0; turn < 3; turn++) {
      vi.advanceTimersByTime(SETTLED_MS + 20);
      flush();
    }
  };
  const set = (by: 'person' | 'code') => view.set({ time: period() }, { by });
  const wheel = () => view.set({ time: period() }, { by: 'person', run: 'wheel' });
  /** Another query comes while the first listener hears of a period: from the same timeline, or with a new one. */
  function nestedQuery(channel: (typeof PERIOD_CHANNELS)[number], how: 'revise' | 'attach') {
    if (!current) mount();
    flush();
    nested = { channel, act: () => {
      retired = events[channel][0]!.at(-1);
      if (how === 'revise') revise(); else { revision = `query-${pick(1000) + 1}`; mount(); }
    } };
    view.set({ time: period() });
    flush();
    if (channel !== 'frame') rest();
    expect(nested).toBeUndefined();
  }
  function nestedSet(channel: Channel) {
    const time = period();
    nested = { channel, act: () => { view.set({ time }); } };
    if (channel === 'plot') mount(); else set('code');
    flush();
    if (channel.endsWith('settled')) rest();
    expect(nested).toBeUndefined();
  }
  function tryStalePublish() {
    const stale = attachments.find(owner => owner !== current?.attachment);
    if (!stale) return;
    const before = view.get(), plot = view.plot;
    const bad = { ...before, time: [-20, -10] as const };
    stale.keep(bad);
    stale.report(bad);
    stale.reportPlot(box(-100));
    stale.settle(bad, box(-200));
    stale.revise('retired-query');
    stale.begin('move', 'code');
    stale.end('move');
    stale.detach();
    expect(view.get()).toBe(before);
    expect(view.plot).toBe(plot);
  }

  let movesRead = 0;
  let moving: TimelineMove | undefined;
  const history: string[] = [];
  function step(name: string, action: () => void, timed = false) {
    history.push(name);
    try {
      action();
      flush();
      expect(view.plot).toEqual(current ? box(current.left) : null);
      expect(view.limits?.domain).toEqual(current?.state.data.domain);
      expect(view.revision).toBe(attachments.length ? revision : null);
      expect(observed).toEqual(new Set([...mounted].map(({ elements }) => elements.scroll)));
      const held = [...mounted].some(({ renderer }) => renderer.dragging());
      expect(listeners.size).toBe(scatterListeners + 3 * mounted.size + Number(held));
      expect(frames.size).toBe(0);
      for (const channel of CHANNELS) {
        const [first, second] = events[channel];
        expect(second!.at(-1)).toEqual(first!.at(-1));
      }
      const frame = events.frame[1]!.at(-1) as PublicReport | undefined;
      if (frame) expect(frame.range).toEqual(view.movingTime);
      if (events.plot[1]!.length) expect(events.plot[1]!.at(-1) as TimelinePlotBox | null).toEqual(view.plot);
      if (events['internal settled'][1]!.length) {
        expect((events['internal settled'][1]!.at(-1) as TimelineViewState).time).toEqual(view.settledTime);
      }
      const moves = events.move[1] as TimelineMove[];
      expect(moves).toEqual(events.move[0]);
      for (const move of moves.slice(movesRead)) {
        if (move.phase === 'start') {
          expect(moving).toBeUndefined();
          moving = move;
        } else {
          expect(moving?.by).toBe(move.by);
          moving = undefined;
        }
      }
      movesRead = moves.length;
      if (timed) {
        if (!current?.renderer.dragging()) expect(moving).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
        expect(view.settledTime).toEqual(view.movingTime);
        const settled = events['public settled'][1]!.at(-1) as PublicReport;
        expect(settled.range).toEqual(frame?.range);
        expect((events['internal settled'][1]!.at(-1) as TimelineViewState).time).toEqual(view.movingTime);
        expect(drawn).toEqual(view.movingTime);
        expect(scatter.style.opacity).toBe('');
      }
    } catch (cause) {
      throw new Error(`seed ${seed}, steps: ${history.join(' → ')}\n${String(cause)}`, { cause });
    }
  }

  try {
    // Critical prefixes use random periods, followed by unconstrained operation orders.
    step('attach', mount);
    step('wheel', wheel);
    const endCount = events.move[1]!.length + 1;
    step('replace an active wheel', () => {
      mount();
      expect(events.move[1]).toHaveLength(endCount);
      expect(view.steps.canGoBack()).toBe(true);
      // Only the public settlement of the last drawn frame can still be pending.
      expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
    });
    step('retired attachment attempts to publish', tryStalePublish);
    step('detach current', () => detach());
    step('standalone nested frame set', () => nestedSet('frame'));
    step('settle standalone nested frame', rest, true);
    for (const channel of ['public settled', 'internal settled', 'plot', 'move'] as const) {
      step(`nested ${channel} set`, () => nestedSet(channel));
    }
    for (const channel of PERIOD_CHANNELS) for (const how of ['revise', 'attach'] as const) {
      step(`nested ${channel} ${how}`, () => nestedQuery(channel, how));
    }
    step('finish nested cases', rest, true);

    const actions = {
      attach: mount, 'detach current': () => detach(), 'detach oldest': () => detach(mounted.values().next().value),
      wheel, 'start drag': dragStart, 'end drag': dragEnd,
      'set from code': () => set('code'), 'set from person': () => set('person'),
      'nested frame set': () => nestedSet('frame'), 'nested plot set': () => nestedSet('plot'),
      'nested move set': () => nestedSet('move'),
      'nested query': () => nestedQuery(PERIOD_CHANNELS[pick(PERIOD_CHANNELS.length)]!, pick(2) ? 'revise' : 'attach'), 'nested settled set': () => nestedSet(pick(2) ? 'public settled' : 'internal settled'),
      'change revision': revise, 'change data': changeData,
      'retired publication': tryStalePublish,
      rest,
    };
    const names = Object.keys(actions) as (keyof typeof actions)[];
    for (let at = 0; at < 28; at++) {
      const name = names[pick(names.length)]!;
      step(name, actions[name], name === 'rest');
    }
    step('drain before final detach', () => { dragEnd(); rest(); }, true);
    step('detach every timeline', () => { for (const owner of mounted) detach(owner); });
    step('attempt publication with no attachment', tryStalePublish);
    step('drain after detach', rest, true);
    binding.destroy();
    expect(observed.size).toBe(0);
    expect(listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    for (const stop of stops) stop();
    binding.destroy();
    for (const owner of mounted) detach(owner);
    scatter.remove();
  }
}

it('keeps shared view, move boundaries and scatter aligned across generated event orders', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const frames = new Map<number, FrameRequestCallback>();
  const observed = new Set<Element>();
  const listeners = new Set<EventListenerOrEventListenerObject>();
  let frameId = 0;
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { frames.set(++frameId, run); return frameId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
  const add = window.addEventListener.bind(window), remove = window.removeEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    if (type === 'resize' || type === 'blur') listeners.add(listener);
    add(type, listener, options);
  });
  vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
    if (type === 'resize' || type === 'blur') listeners.delete(listener);
    remove(type, listener, options);
  });
  vi.stubGlobal('ResizeObserver', class {
    #element?: Element;
    observe(element: Element) { this.#element = element; observed.add(element); }
    disconnect() { if (this.#element) observed.delete(this.#element); }
  });
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; }
  });
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  const context = () => new Proxy(recordingContext([]), {
    get: (target, key) => key === 'getImageData' ? () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) }) : Reflect.get(target, key) as unknown,
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(context as never);
  try {
    for (const seed of [4934, 45230, 45231, 45232]) play(seed, frames, observed, listeners);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
