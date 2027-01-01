// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelineRows, TimelineView } from '@ap/components';
import { Timeline, useTimelineView } from '@ap/components';
import { I18nProvider } from '@ap/kernel';
import * as barHighlight from '../barHighlight';
import type { HighlightTarget } from '../barHighlight';
import type { MccChunkPart } from '../timelineLayers';
import {
  EMPTY_HIGHLIGHT_LIST,
  addHighlight,
  moveHighlight,
  recolorHighlight,
  removeHighlight,
  setHighlightGrey,
  setHighlightOff,
  type HighlightColor,
  type HighlightList,
} from '../highlightList';
import { useHighlightList, useHighlightMatcher } from '../useHighlightList';
import { projectHighlightLine } from './projectHighlightLine';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

type HookApi = ReturnType<typeof useHighlightList>;

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()?.();
  vi.restoreAllMocks();
});

function createUndoView() {
  const stack: Array<{ undo: () => void; signal: AbortSignal }> = [];
  const recordUndo = vi.fn<NonNullable<TimelineView['recordUndo']>>((undo, signal) => {
    const entry = { undo, signal };
    stack.push(entry);
    return () => {
      const idx = stack.indexOf(entry);
      if (idx >= 0) {
        stack.splice(idx, 1);
        if (!entry.signal.aborted) entry.undo();
      }
    };
  });
  const view: TimelineView = {
    get: () => ({ time: [0, 100], topRowId: null, rowHeight: 24 }),
    set: () => {},
    revealBar: () => false,
    recordUndo,
    subscribe: () => () => {},
    onMove: () => () => {},
  };
  const back = () => {
    while (stack.length) {
      const step = stack.pop()!;
      if (step.signal.aborted) continue;
      step.undo();
      return true;
    }
    return false;
  };
  return { view, recordUndo, back, stack };
}

function mountHook(view: TimelineView) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  let api!: HookApi;
  function Probe({ currentView }: { currentView: TimelineView }) {
    api = useHighlightList(currentView);
    return null;
  }
  act(() => { root.render(createElement(Probe, { currentView: view })); });
  const unmount = () => {
    act(() => { root.unmount(); });
    host.remove();
  };
  mounted.push(unmount);
  return { get: () => api, unmount };
}

const target = (value: string): HighlightTarget => ({ field: 'Module', value, name: value });

describe('useHighlightList', () => {
  it('records no undo step when a command changes nothing', () => {
    const { view, recordUndo } = createUndoView();
    const { get } = mountHook(view);

    act(() => {
      get().addMany([target('A')]);
      get().addMany([target('B')]);
    });
    expect(recordUndo).toHaveBeenCalledTimes(2);
    const [b, a] = get().list.lines;

    act(() => {
      get().addMany([target('A')]); // already on
      get().move('missing', null);
      get().move(b!.id, a!.id); // already right before A
      get().move(a!.id, null); // already at end
      get().recolor(b!.id, b!.color);
      get().setOff(b!.id, false);
      get().remove('missing');
      get().setGrey(false);
    });
    expect(recordUndo).toHaveBeenCalledTimes(2);
  });

  it('matches a whole-list undo stack model for any sequence of commands, paired commands, and undos', () => {
    type Op =
      | { kind: 'add'; value: string }
      | { kind: 'move'; idx: number; beforeIdx: number | null }
      | { kind: 'recolor'; idx: number; color: HighlightColor }
      | { kind: 'off'; idx: number; off: boolean }
      | { kind: 'remove'; idx: number }
      | { kind: 'grey'; grey: boolean };

    const opArb: fc.Arbitrary<Op> = fc.oneof(
      fc.record({ kind: fc.constant('add' as const), value: fc.constantFrom('A', 'B', 'C', 'D', 'E', 'F') }),
      fc.record({
        kind: fc.constant('move' as const),
        idx: fc.integer({ min: 0, max: 6 }),
        beforeIdx: fc.option(fc.integer({ min: 0, max: 6 }), { nil: null }),
      }),
      fc.record({
        kind: fc.constant('recolor' as const),
        idx: fc.integer({ min: 0, max: 6 }),
        color: fc.constantFrom<HighlightColor>(1, 2, 3, 4, 5),
      }),
      fc.record({ kind: fc.constant('off' as const), idx: fc.integer({ min: 0, max: 6 }), off: fc.boolean() }),
      fc.record({ kind: fc.constant('remove' as const), idx: fc.integer({ min: 0, max: 6 }) }),
      fc.record({ kind: fc.constant('grey' as const), grey: fc.boolean() }),
    );

    type Event =
      | { type: 'single'; op: Op }
      | { type: 'pair'; first: Op; second: Op }
      | { type: 'undo' };

    const eventArb: fc.Arbitrary<Event> = fc.oneof(
      { weight: 5, arbitrary: opArb.map(op => ({ type: 'single' as const, op })) },
      { weight: 3, arbitrary: fc.tuple(opArb, opArb).map(([first, second]) => ({ type: 'pair' as const, first, second })) },
      { weight: 3, arbitrary: fc.constant({ type: 'undo' as const }) },
    );

    const shape = (list: HighlightList) => ({
      grey: list.grey,
      lines: list.lines.map(({ target: t, color, off }) => ({ field: t.field, value: t.value, name: t.name, color, off })),
    });

    fc.assert(fc.property(fc.array(eventArb, { minLength: 1, maxLength: 40 }), events => {
      const { view, back } = createUndoView();
      const { get, unmount } = mountHook(view);

      let model: HighlightList = EMPTY_HIGHLIGHT_LIST;
      let hookCurrent: HighlightList = EMPTY_HIGHLIGHT_LIST;
      const modelStack: HighlightList[] = [];
      const seenIds = new Set<string>();

      const runOnHookAndModel = (op: Op) => {
        const beforeHook = hookCurrent;
        const beforeModel = model;
        let nextModel: HighlightList;

        switch (op.kind) {
          case 'add': {
            const res = get().addMany([target(op.value)]);
            if (res.added.length === 1) {
              const addedLine = res.added[0]!;
              expect(seenIds.has(addedLine.id)).toBe(false);
              seenIds.add(addedLine.id);
            }
            hookCurrent = res.list;
            nextModel = addHighlight(beforeModel, target(op.value)).list;
            break;
          }
          case 'move': {
            const id = beforeHook.lines[op.idx]?.id ?? 'missing';
            const beforeId = op.beforeIdx === null ? null : (beforeHook.lines[op.beforeIdx]?.id ?? 'missing');
            hookCurrent = get().move(id, beforeId);
            const mId = beforeModel.lines[op.idx]?.id ?? 'missing';
            const mBeforeId = op.beforeIdx === null ? null : (beforeModel.lines[op.beforeIdx]?.id ?? 'missing');
            nextModel = moveHighlight(beforeModel, mId, mBeforeId);
            break;
          }
          case 'recolor': {
            const id = beforeHook.lines[op.idx]?.id ?? 'missing';
            hookCurrent = get().recolor(id, op.color);
            const mId = beforeModel.lines[op.idx]?.id ?? 'missing';
            nextModel = recolorHighlight(beforeModel, mId, op.color);
            break;
          }
          case 'off': {
            const id = beforeHook.lines[op.idx]?.id ?? 'missing';
            hookCurrent = get().setOff(id, op.off);
            const mId = beforeModel.lines[op.idx]?.id ?? 'missing';
            nextModel = setHighlightOff(beforeModel, mId, op.off);
            break;
          }
          case 'remove': {
            const id = beforeHook.lines[op.idx]?.id ?? 'missing';
            hookCurrent = get().remove(id);
            const mId = beforeModel.lines[op.idx]?.id ?? 'missing';
            nextModel = removeHighlight(beforeModel, mId);
            break;
          }
          case 'grey': {
            hookCurrent = get().setGrey(op.grey);
            nextModel = setHighlightGrey(beforeModel, op.grey);
            break;
          }
        }
        if (nextModel !== beforeModel) {
          modelStack.push(beforeModel);
          model = nextModel;
        }
      };

      for (const ev of events) {
        if (ev.type === 'undo') {
          act(() => { back(); });
          hookCurrent = get().list;
          if (modelStack.length) model = modelStack.pop()!;
        } else if (ev.type === 'single') {
          act(() => { runOnHookAndModel(ev.op); });
        } else {
          // Two commands in one event (same React batch before re-render)
          act(() => {
            runOnHookAndModel(ev.first);
            runOnHookAndModel(ev.second);
          });
        }
        expect(shape(get().list)).toEqual(shape(model));
      }

      // Unmount retires all recorded undo steps
      const beforeUnmount = get().list;
      unmount();
      expect(back()).toBe(false);
      expect(get().list).toBe(beforeUnmount);
    }), { numRuns: 60 });
  });

  it('mixes highlight undo steps with timeline zoom steps in one order: zoom, add, zoom, undo three times', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('ImageData', class { data: Uint8ClampedArray; constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({}, {
      get: (_, key) => key === 'measureText' ? (value: string) => ({ width: value.length * 6 }) : key === 'getImageData' ? () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) }) : () => {},
    }) as never);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    let view!: TimelineView;
    let api!: HookApi;

    const data: TimelineData = {
      revision: 'r1',
      domain: [0, 1000],
      chunks: [{
        key: 'c1', from: 0, to: 1000, carried: 0,
        start: Float64Array.of(100), end: Float64Array.of(200),
        barId: () => 'b1',
      }],
    };
    const rows: TimelineRows = {
      rows: [{ id: 'r1', label: 'Row 1' }],
      placements: new Map([['c1', { row: Uint32Array.of(0) }]]),
    };
    const paint: TimelinePaint = {
      palette: [{ label: 'Base', colorToken: 'chart-series-1', emphasis: false }],
      colorOf: new Map([['c1', Uint8Array.of(0)]]),
    };

    function Harness() {
      view = useTimelineView({ initial: { time: [0, 1000] } });
      api = useHighlightList(view);
      return createElement(I18nProvider, null,
        createElement(Timeline, { data, rows, paint, view, ariaLabel: 'MCC timeline' }));
    }

    act(() => { root.render(createElement(Harness)); });
    mounted.push(() => { act(() => { root.unmount(); }); host.remove(); });

    const plot = () => host.querySelector<HTMLElement>('section[tabindex="0"]');
    const undoKey = () => act(() => {
      plot()?.focus();
      plot()?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true }),
      );
    });

    // 1. Zoom 1
    act(() => { view.set({ time: [100, 900] }, { by: 'person' }); });
    expect(view.get().time).toEqual([100, 900]);

    // 2. Add highlight
    act(() => { api.addMany([target('PM1')]); });
    expect(api.list.lines).toHaveLength(1);
    expect(api.list.lines[0]?.target.value).toBe('PM1');

    // 3. Zoom 2
    act(() => { view.set({ time: [200, 600] }, { by: 'person' }); });
    expect(view.get().time).toEqual([200, 600]);

    // Undo 1 -> reverts Zoom 2; highlight remains
    undoKey();
    expect(view.get().time).toEqual([100, 900]);
    expect(api.list.lines).toHaveLength(1);

    // Undo 2 -> reverts Add highlight; Zoom 1 remains
    undoKey();
    expect(api.list.lines).toHaveLength(0);
    expect(view.get().time).toEqual([100, 900]);

    // Undo 3 -> reverts Zoom 1; back to initial [0, 1000]
    undoKey();
    expect(view.get().time).toEqual([0, 1000]);
    expect(api.list.lines).toHaveLength(0);
  });

  it('computes matches once per line and data, not again for changed order, eye, colour or grey', () => {
    const matchSpy = vi.spyOn(barHighlight, 'matchHighlightChunks');
    const { view } = createUndoView();
    const chunk: TimelineChunk = {
      key: 'c1', from: 0, to: 100, carried: 0,
      start: Float64Array.of(10, 20), end: Float64Array.of(15, 25),
      barId: i => `b${i}`,
    };
    const chunks = [chunk];
    const kinds = [
      { id: 0, moduleId: 'm1', motion: 'Transfer', fromId: null, toId: null },
      { id: 1, moduleId: 'm2', motion: 'Put', fromId: null, toId: null },
    ];
    const parts = new Map<string, MccChunkPart>([
      ['c1', { status: 'ready', data: { chunk, columns: { kind: Uint32Array.of(0, 1) } } } as unknown as MccChunkPart],
    ]);
    const base: TimelinePaint = {
      palette: [{ label: 'Base', colorToken: 'chart-series-1', emphasis: false }],
      colorOf: new Map([['c1', Uint8Array.of(0, 0)]]),
    };
    const waferChunks = new Map();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    let api!: HookApi;
    function Probe({ currentChunks }: { currentChunks: readonly TimelineChunk[] }) {
      api = useHighlightList(view);
      const getLineMatch = useHighlightMatcher(currentChunks, parts, kinds, null, waferChunks, false);
      const views = api.list.lines.map(line => projectHighlightLine(line, getLineMatch(line), {
        chunkKeys: currentChunks.map(c => c.key),
        modules: new Map(),
        parts,
        barsFailed: false,
        visits: null,
        visitsStatus: 'ready',
        waferDenied: false,
        waferChunks,
        waferLost: [],
        waferNeedsSummary: false,
        unknownWaferLabel: 'wafer 이름 모름',
        placements: new Map(),
        selectedBarId: null,
        chosenStart: undefined,
      }));
      barHighlight.paintHighlights(
        base,
        views.filter(v => v.status !== 'refused' && v.label !== null).map(v => ({
          id: v.id,
          label: v.label!,
          color: v.line.color,
          off: v.line.off,
          match: v.match,
        })),
        api.list.grey,
      );
      return null;
    }
    act(() => { root.render(createElement(Probe, { currentChunks: chunks })); });
    mounted.push(() => { act(() => { root.unmount(); }); host.remove(); });

    act(() => { api.addMany([target('m1')]); });
    expect(matchSpy).toHaveBeenCalledTimes(1);
    act(() => { api.addMany([target('m2')]); });
    expect(matchSpy).toHaveBeenCalledTimes(2);

    const [line2, line1] = api.list.lines;
    matchSpy.mockClear();

    // Changing order, eye, colour and grey must not recompute matches.
    act(() => { api.move(line1!.id, line2!.id); });
    act(() => { api.setOff(line2!.id, true); });
    act(() => { api.recolor(line1!.id, 4); });
    act(() => { api.setGrey(true); });
    expect(matchSpy).toHaveBeenCalledTimes(0);

    // New chunk data recomputes matches.
    const nextChunks = [chunk];
    act(() => { root.render(createElement(Probe, { currentChunks: nextChunks })); });
    expect(matchSpy).toHaveBeenCalledTimes(2);
  });

  it('records one undo step for addMany with several targets', () => {
    const { view, recordUndo, back } = createUndoView();
    const { get } = mountHook(view);

    act(() => {
      const res = get().addMany([target('PM1'), target('PM2'), target('PM3')]);
      expect(res.added).toHaveLength(3);
    });
    expect(recordUndo).toHaveBeenCalledTimes(1);
    expect(get().list.lines.map(l => l.target.value)).toEqual(['PM1', 'PM2', 'PM3']);

    act(() => { back(); });
    expect(get().list.lines).toHaveLength(0);
  });
});
