// @vitest-environment jsdom
import { act } from 'react';
import fc from 'fast-check';
import { createRoot, type Root } from 'react-dom/client';
import { CircleGauge } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines } from '@ap/components';
import { groupId, packColumnarRows, spaceId, wallClockEpochMs, type MenuQueryResponse, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useMenuQuery, usePlatformSelector } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import {
  MCC_BARS_DICTIONARY, MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_VISITS_DICTIONARY,
  mcc, splitMccChunks, type MccBarRow, type MccBarsParams, type MccSummaryRow,
} from '../endpoints';
import { manifests } from '../index';
import { MCC_MESSAGES } from '../messages';
import { MCC_PERMISSION } from '../permission';
import { MCC_RANGE_KEY, formatMccRange, parseMccRange } from '../range';
import MccPage from '../MccPage';

/*
 * State × Event transition table for MCC timeline range selection:
 *
 * States:
 *   - no range
 *   - dragging over none
 *   - dragging over a range
 *   - settled
 *   - invalid link
 *
 * Events:
 *   press, move, release, cancel, key step, type, quick, clear, Back, refresh, basis change, period change
 *
 * Every reachable (state, event) cell is tested below via `it.each`.
 * Unreachable cells (e.g. move/release when not dragging, drag/type/quick/basis/refresh when invalid link
 * blocks the timeline, clear when no range is set, press/key step/type/quick/basis while dragging)
 * cannot be triggered by a person in that state. Clear by keyboard while dragging is the timeline's own: `Timeline.rangeSettle.test.tsx`.
 */

const FROM = '2026-09-25T09:00:00';
const TO = '2026-09-25T10:30:00';
const FIVE_HOURS_TO = '2026-09-25T14:00:00';
const SHORT_TO = '2026-09-25T09:30:00';
const EQ = 'SYNTH01';
const NEXT_EQ = 'SYNTH02';
const scopeId = 'MEM';
const SETTLED_RANGE = '2026-09-25T10:12:00.000~2026-09-25T10:22:00.000';
const SECOND_RANGE = '2026-09-25T10:14:00.000~2026-09-25T10:24:00.000';
const GUTTER = 176;

const registry = createRegistry({
  spaces: [{ id: spaceId('mars'), label: { ko: 'MARS', en: 'MARS' }, description: { ko: 'MARS', en: 'MARS' }, homeMenuId: 'mcc' }],
  groups: [{ id: groupId('mcc'), label: { ko: 'MCC', en: 'MCC' }, icon: CircleGauge, space: spaceId('mars') }],
  permissions: [MCC_PERMISSION],
  menus: manifests,
});

const answer = (outcome: MenuQueryResponse<unknown>['outcome'], data: unknown = null): MenuQueryResponse<unknown> =>
  ({ outcome, data, assessments: [], trust: null, correlationId: 'fixture' });
const assessment = [{ kind: 'collection' as const, state: 'clear' as const }, { kind: 'coverage' as const, state: 'clear' as const }];
const good = (data: unknown) => ({ ...answer('ok', data), assessments: assessment });
const moduleInfo = { moduleId: 'robot', moduleName: 'VTM1', moduleType: 'VTM', motion: 'Transfer', fromId: 'source', toId: 'target' };

const fixture = (req: Parameters<PlatformAdapter['menuQuery']>[0]) => {
  const from = String(req.context.from), to = String(req.context.to);
  const chunks = splitMccChunks(wallClockEpochMs(from)!, wallClockEpochMs(to)!);
  if (req.endpoint === 'mcc.summary') {
    return good(chunks.flatMap<MccSummaryRow>(chunk => {
      const stamp = { from: chunk.from, to: chunk.to, version: 'fixture-v1' };
      return [
        { ...stamp, ...moduleInfo, started: 1, busyMs: 4000 },
        { ...stamp, moduleId: 'source', moduleName: 'LL1', moduleType: 'LL', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 },
        { ...stamp, moduleId: 'target', moduleName: 'PM1', moduleType: 'PM', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 },
      ];
    }));
  }
  if (req.endpoint === 'mcc.bars') {
    const chunk = chunks.find(part => part.from === (req.params as MccBarsParams).from)!;
    const start = chunk.toMs - 5 * 60_000;
    const bar: MccBarRow = { ...moduleInfo, type: 'bar', id: `${req.context.selection?.[0]}/${chunk.from}`, start, end: start + 4000 };
    return good(packColumnarRows([bar], { dictionary: MCC_BARS_DICTIONARY }));
  }
  if (req.endpoint === 'mcc.waferVisits') {
    return good(packColumnarRows([], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
  }
  if (req.endpoint === 'mcc.waferLinks') {
    return good(packColumnarRows([], { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
  }
  return answer('empty', null);
};

let root: Root;
let host: HTMLDivElement;
let setGlobalRef: ReturnType<typeof useTestGlobal>;
let setPageRef: ReturnType<typeof useTestPage>;
function useTestGlobal() { return usePlatformSelector(platform => platform.setGlobal); }
function useTestPage() { return usePlatformSelector(platform => platform.setPage); }
function Controls() {
  setGlobalRef = useTestGlobal();
  setPageRef = useTestPage();
  return null;
}
function SummaryReload() {
  const { refetch } = useMenuQuery(mcc.summary, {});
  return <button type="button" onClick={refetch}>Refresh fixture summary</button>;
}

const session = testSession([MCC_PERMISSION], { scopes: [{ id: scopeId, label: scopeId, grantedRooms: 1, totalRooms: 1 }] });

beforeAll(async () => { await Promise.all([preloadWorkspaceEngines(), import('../compare/ComparePanel')]); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerType: string;
    readonly pointerId: number;
    readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? '';
      this.pointerId = init.pointerId ?? 0;
      this.isPrimary = init.isPrimary ?? true;
    }
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ImageData', class { data: Uint8ClampedArray; constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({}, {
    get: (_, key) => key === 'measureText' ? (value: string) => ({ width: value.length * 6 }) : key === 'getImageData' ? () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) }) : () => {},
  }) as never);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function load(
  menuQuery: PlatformAdapter['menuQuery'] = async req => fixture(req),
  extras: { from?: string; to?: string; equipment?: string[]; range?: string; basis?: string; reload?: boolean } = {},
) {
  const params = new URLSearchParams({ v: '1', scopeId, from: extras.from ?? FROM, to: extras.to ?? TO });
  for (const id of extras.equipment ?? [EQ]) params.append('selectedEquipmentIds', id);
  if (extras.range !== undefined) params.set(MCC_RANGE_KEY, extras.range);
  if (extras.basis !== undefined) params.set('basis', extras.basis);
  window.history.replaceState(null, '', `/mars/mcc?${params}`);
  const adapter = testAdapter({ menuQuery, session: () => session });
  act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <Controls />
    {extras.reload && <SummaryReload />}
    <MccPage />
  </PlatformProvider></I18nProvider>));
}

async function wait(check: () => void) {
  // The real clock: the page is also ready late on a busy machine.
  const deadline = Date.now() + 10_000;
  for (;;) {
    await new Promise(resolve => setImmediate(resolve));
    await act(async () => { vi.advanceTimersByTime(16); });
    try { check(); return; } catch (error) { if (Date.now() >= deadline) throw error; }
  }
}

const plot = () => host.querySelector<HTMLElement>('section[role="region"][tabindex="0"][aria-label="Motion 시간선"]');
const plotCanvas = () => plot()?.querySelector<HTMLCanvasElement>('canvas[role="img"]') ?? null;
const urlRange = () => new URLSearchParams(window.location.search).get(MCC_RANGE_KEY);
const urlBasis = () => new URLSearchParams(window.location.search).get('basis');
const summaryRegion = () => plot()?.querySelector<HTMLElement>('section[aria-label="선택 요약"]') ?? null;

async function waitPlotReady() {
  await wait(() => {
    const canvas = plotCanvas();
    expect(canvas && Number(canvas.getAttribute('width')) > 0).toBe(true);
  });
  const canvas = plotCanvas()!;
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 176));
  const scroll = plot()!.querySelector<HTMLDivElement>('div.overflow-y-auto')!;
  Object.defineProperty(scroll, 'clientWidth', { configurable: true, value: 600 });
  Object.defineProperty(scroll, 'offsetWidth', { configurable: true, value: 600 });
  vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 176));
  await act(async () => { vi.advanceTimersByTime(16); });
  return canvas;
}

function startDrag(canvas: HTMLCanvasElement, fromOffset = 40, toOffset = 140) {
  act(() => {
    canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: GUTTER + fromOffset, clientY: 12, button: 0, buttons: 1, pointerId: 1, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: GUTTER + toOffset, clientY: 12, buttons: 1, pointerId: 1, bubbles: true }));
  });
}

function rangeButton() {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    button => button.textContent?.trim() === '구간' || button.getAttribute('aria-label')?.startsWith('구간'),
  ) ?? null;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function commitInput(input: HTMLInputElement, value: string, via: 'Enter' | 'blur' = 'Enter') {
  setInputValue(input, value);
  act(() => {
    if (via === 'Enter') input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
    else input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
}

function findInputByLabel(labelText: string) {
  const label = [...document.querySelectorAll('label')].find(node => node.textContent?.includes(labelText));
  return label?.querySelector<HTMLInputElement>('input') ?? null;
}

function clickButton(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    node => node.textContent?.trim() === label || node.getAttribute('aria-label') === label,
  );
  expect(button, `button "${label}"`).toBeTruthy();
  act(() => { button!.click(); });
}

describe('range link parsing and formatting (generated round-trip)', () => {
  it('round-trips every valid range, rounding fractional ms to whole ms', () => {
    const minMs = Date.UTC(2000, 0, 1);
    const maxMs = Date.UTC(2099, 11, 31, 23, 59, 59);
    fc.assert(
      fc.property(
        fc.double({ min: minMs, max: maxMs - 10_000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1, max: 10_000, noNaN: true, noDefaultInfinity: true }),
        (from, span) => {
          const to = from + span;
          const encoded = formatMccRange([from, to]);
          expect(encoded).not.toBeNull();
          expect(encoded!).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}~\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/);
          expect(parseMccRange(encoded!)).toEqual([Math.round(from), Math.round(to)]);
        },
      ),
      { numRuns: 100 },
    );
  });

  it.each([
    '',
    'garbage',
    '2026-09-25T09:10:00~2026-09-25T09:20:00',
    '2026-09-25T09:10:00.000Z~2026-09-25T09:20:00.000Z',
    'SYNTH01@2026-09-25T09:10:00.000~2026-09-25T09:20:00.000',
    '2026-09-25T09:20:00.000~2026-09-25T09:10:00.000',
    '2026-09-25T09:10:00.000~2026-09-25T09:10:00.000',
    '2026-02-30T09:10:00.000~2026-02-30T09:20:00.000',
    '2026-09-25T09:10:00.000~2026-09-25T09:20:00.000~2026-09-25T09:30:00.000',
  ])('rejects invalid link value %j', raw => {
    expect(parseMccRange(raw)).toBeNull();
  });

  it('returns null when fractional endpoints round to the same millisecond or reversed', () => {
    expect(formatMccRange([1_000.2, 1_000.4])).toBeNull();
    expect(formatMccRange([2_000, 1_000])).toBeNull();
  });
});

describe('state × event transition table', () => {
  type State = 'no range' | 'dragging over none' | 'dragging over a range' | 'settled' | 'invalid link';
  type Event = 'press' | 'move' | 'release' | 'cancel' | 'key step' | 'type' | 'quick' | 'clear' | 'Back' | 'refresh' | 'basis change' | 'period change';

  const reachableCells: readonly (readonly [State, Event])[] = [
    // no range
    ['no range', 'press'],
    ['no range', 'cancel'],
    ['no range', 'key step'],
    ['no range', 'type'],
    ['no range', 'quick'],
    ['no range', 'Back'],
    ['no range', 'refresh'],
    ['no range', 'basis change'],
    ['no range', 'period change'],
    // dragging over none
    ['dragging over none', 'move'],
    ['dragging over none', 'release'],
    ['dragging over none', 'cancel'],
    ['dragging over none', 'Back'],
    ['dragging over none', 'refresh'],
    ['dragging over none', 'period change'],
    // dragging over a range
    ['dragging over a range', 'move'],
    ['dragging over a range', 'release'],
    ['dragging over a range', 'cancel'],
    ['dragging over a range', 'Back'],
    ['dragging over a range', 'refresh'],
    ['dragging over a range', 'period change'],
    // settled
    ['settled', 'press'],
    ['settled', 'cancel'],
    ['settled', 'key step'],
    ['settled', 'type'],
    ['settled', 'quick'],
    ['settled', 'clear'],
    ['settled', 'Back'],
    ['settled', 'refresh'],
    ['settled', 'basis change'],
    ['settled', 'period change'],
    // invalid link
    ['invalid link', 'clear'],
    ['invalid link', 'Back'],
    ['invalid link', 'period change'],
  ];

  it.each(reachableCells)('(%s) × (%s)', async (state, event) => {
    const pushSpy = vi.spyOn(window.history, 'pushState');

    if (state === 'invalid link') {
      load(async req => fixture(req), { range: 'not-a-range' });
      await wait(() => expect(host.textContent).toContain('not-a-range'));
      expect(plot()).toBeNull();

      if (event === 'clear') {
        clickButton('초기화');
        await waitPlotReady();
        expect(urlRange()).toBeNull();
      } else if (event === 'Back') {
        const validParams = new URLSearchParams({ v: '1', scopeId, from: FROM, to: TO, selectedEquipmentIds: EQ, range: SETTLED_RANGE });
        window.history.replaceState(null, '', `/mars/mcc?${validParams}`);
        act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
        await waitPlotReady();
        expect(urlRange()).toBe(SETTLED_RANGE);
      } else if (event === 'period change') {
        act(() => { setGlobalRef({ from: FROM, to: SHORT_TO }); });
        await waitPlotReady();
        expect(urlRange()).toBeNull();
      }
      return;
    }

    const initialRange = state === 'settled' || state === 'dragging over a range' ? SETTLED_RANGE : undefined;
    load(async req => fixture(req), { range: initialRange, reload: event === 'refresh' });
    const canvas = await waitPlotReady();

    if (state === 'dragging over none' || state === 'dragging over a range') {
      startDrag(canvas, 40, 140);
      expect(urlRange()).toBe(initialRange ?? null);
    }

    pushSpy.mockClear();

    if (state === 'no range') {
      if (event === 'press') {
        act(() => {
          canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: GUTTER + 40, clientY: 12, button: 0, buttons: 1, pointerId: 1, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointerup', { clientX: GUTTER + 40, clientY: 12, button: 0, buttons: 0, pointerId: 1, bubbles: true }));
        });
        expect(urlRange()).toBeNull();
        expect(pushSpy).not.toHaveBeenCalled();
      } else if (event === 'cancel') {
        act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); });
        expect(urlRange()).toBeNull();
      } else if (event === 'key step') {
        act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true, bubbles: true })); });
      act(() => { plot()!.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true, bubbles: true })); });
        expect(urlRange()).not.toBeNull();
        expect(pushSpy).toHaveBeenCalledTimes(1);
      } else if (event === 'type') {
        act(() => { rangeButton()!.click(); });
        commitInput(findInputByLabel('시작')!, '2026-09-25 10:12:00.000');
        expect(urlRange()).toBeNull();
        commitInput(findInputByLabel('끝')!, '2026-09-25 10:22:00.000');
        expect(urlRange()).toBe(SETTLED_RANGE);
        expect(pushSpy).toHaveBeenCalledTimes(1);
      } else if (event === 'quick') {
        act(() => { rangeButton()!.click(); });
        clickButton('마지막 1시간');
        expect(urlRange()).toBe('2026-09-25T09:30:00.000~2026-09-25T10:30:00.000');
        expect(pushSpy).toHaveBeenCalledTimes(1);
      } else if (event === 'Back') {
        act(() => { setPageRef({ [MCC_RANGE_KEY]: SETTLED_RANGE }); });
        expect(urlRange()).toBe(SETTLED_RANGE);
        window.history.replaceState(null, '', `/mars/mcc?v=1&scopeId=${scopeId}&from=${FROM}&to=${TO}&selectedEquipmentIds=${EQ}`);
        act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
        expect(urlRange()).toBeNull();
      } else if (event === 'refresh') {
        clickButton('Refresh fixture summary');
        await waitPlotReady();
        expect(urlRange()).toBeNull();
      } else if (event === 'basis change') {
        act(() => { setPageRef({ basis: 'module' }); });
        expect(urlBasis()).toBe('module');
        expect(urlRange()).toBeNull();
      } else if (event === 'period change') {
        act(() => { setGlobalRef({ from: FROM, to: SHORT_TO }); });
        await waitPlotReady();
        expect(urlRange()).toBeNull();
      }
      return;
    }

    if (state === 'dragging over none' || state === 'dragging over a range') {
      const expectedBefore = state === 'dragging over a range' ? SETTLED_RANGE : null;
      if (event === 'move') {
        act(() => {
          window.dispatchEvent(new PointerEvent('pointermove', { clientX: GUTTER + 200, clientY: 12, buttons: 1, pointerId: 1, bubbles: true }));
        });
        expect(urlRange()).toBe(expectedBefore);
        expect(pushSpy).not.toHaveBeenCalled();
        expect(summaryRegion()?.textContent).toContain('선택 구간');
      } else if (event === 'release') {
        act(() => {
          window.dispatchEvent(new PointerEvent('pointerup', { clientX: GUTTER + 140, clientY: 12, button: 0, buttons: 0, pointerId: 1, bubbles: true }));
        });
        expect(urlRange()).not.toBeNull();
        expect(urlRange()).not.toBe(expectedBefore);
        expect(pushSpy).toHaveBeenCalledTimes(1);
      } else if (event === 'cancel') {
        act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); });
        expect(urlRange()).toBe(expectedBefore);
        expect(pushSpy).not.toHaveBeenCalled();
        if (expectedBefore === null) expect(summaryRegion()?.textContent).not.toContain('선택 구간');
      } else if (event === 'Back') {
        window.history.replaceState(null, '', `/mars/mcc?v=1&scopeId=${scopeId}&from=${FROM}&to=${TO}&selectedEquipmentIds=${EQ}&range=${SECOND_RANGE}`);
        act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
        expect(urlRange()).toBe(SECOND_RANGE);
      } else if (event === 'refresh') {
        clickButton('Refresh fixture summary');
        await waitPlotReady();
        expect(urlRange()).toBe(expectedBefore);
      } else if (event === 'period change') {
        act(() => { setGlobalRef({ from: FROM, to: SHORT_TO }); });
        await waitPlotReady();
        expect(urlRange()).toBeNull();
      }
      return;
    }

    // state === 'settled'
    if (event === 'press') {
      act(() => {
        canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: GUTTER + 40, clientY: 12, button: 0, buttons: 1, pointerId: 1, bubbles: true }));
        window.dispatchEvent(new PointerEvent('pointerup', { clientX: GUTTER + 40, clientY: 12, button: 0, buttons: 0, pointerId: 1, bubbles: true }));
      });
      expect(urlRange()).toBe(SETTLED_RANGE);
      expect(pushSpy).not.toHaveBeenCalled();
    } else if (event === 'cancel') {
      act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); });
      expect(urlRange()).toBe(SETTLED_RANGE);
    } else if (event === 'key step') {
      act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true, bubbles: true })); });
      act(() => { plot()!.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true, bubbles: true })); });
      expect(urlRange()).not.toBe(SETTLED_RANGE);
      expect(pushSpy).toHaveBeenCalledTimes(1);
    } else if (event === 'type') {
      act(() => { rangeButton()!.click(); });
      commitInput(findInputByLabel('시작')!, '2026-09-25 10:14:00.000');
      commitInput(findInputByLabel('끝')!, '2026-09-25 10:24:00.000');
      expect(urlRange()).toBe(SECOND_RANGE);
    } else if (event === 'quick') {
      act(() => { rangeButton()!.click(); });
      clickButton('마지막 1시간');
      expect(urlRange()).toBe('2026-09-25T09:30:00.000~2026-09-25T10:30:00.000');
      expect(pushSpy).toHaveBeenCalledTimes(1);
    } else if (event === 'clear') {
      clickButton('구간 지우기');
      expect(urlRange()).toBeNull();
      expect(pushSpy).toHaveBeenCalledTimes(1);
    } else if (event === 'Back') {
      act(() => { setPageRef({ [MCC_RANGE_KEY]: SECOND_RANGE }); });
      expect(urlRange()).toBe(SECOND_RANGE);
      window.history.replaceState(null, '', `/mars/mcc?v=1&scopeId=${scopeId}&from=${FROM}&to=${TO}&selectedEquipmentIds=${EQ}&range=${SETTLED_RANGE}`);
      act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
      expect(urlRange()).toBe(SETTLED_RANGE);
    } else if (event === 'refresh') {
      clickButton('Refresh fixture summary');
      await waitPlotReady();
      expect(urlRange()).toBe(SETTLED_RANGE);
    } else if (event === 'basis change') {
      act(() => { setPageRef({ basis: 'module' }); });
      expect(urlBasis()).toBe('module');
      expect(urlRange()).toBe(SETTLED_RANGE);
    } else if (event === 'period change') {
      act(() => { setGlobalRef({ from: FROM, to: SHORT_TO }); });
      await waitPlotReady();
      expect(urlRange()).toBeNull();
    }
  });
});

describe('wrong links and context reset', () => {
  it.each([
    ['malformed', 'bad-range'],
    ['reversed', '2026-09-25T10:20:00.000~2026-09-25T10:10:00.000'],
    ['equal ends', '2026-09-25T10:10:00.000~2026-09-25T10:10:00.000'],
    ['at-prefixed', 'SYNTH01@2026-09-25T10:10:00.000~2026-09-25T10:20:00.000'],
    ['before period', '2026-09-25T08:50:00.000~2026-09-25T09:10:00.000'],
    ['after period', '2026-09-25T10:20:00.000~2026-09-25T10:40:00.000'],
  ])('shows PageKeyWarning with raw value and reset for %s range', async (_kind, raw) => {
    load(async req => fixture(req), { range: raw });
    await wait(() => expect(host.textContent).toContain(raw));
    expect(plot()).toBeNull();
    clickButton('초기화');
    await waitPlotReady();
    expect(urlRange()).toBeNull();
  });

  it('clears range silently when equipment changes on this page', async () => {
    load(async req => fixture(req), { range: SETTLED_RANGE });
    await waitPlotReady();
    expect(urlRange()).toBe(SETTLED_RANGE);
    act(() => { setGlobalRef({ selection: [NEXT_EQ] }); });
    await waitPlotReady();
    expect(urlRange()).toBeNull();
  });

  it('the same drag again writes nothing, also when its ends are fractions of a millisecond', async () => {
    load(async req => fixture(req));
    const canvas = await waitPlotReady();
    const pushSpy = vi.spyOn(window.history, 'pushState');
    for (let time = 0; time < 2; time++) {
      startDrag(canvas, 41, 143);
      act(() => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: GUTTER + 143, clientY: 12, button: 0, buttons: 0, pointerId: 1, bubbles: true })); });
      expect(urlRange()).not.toBeNull();
      expect(pushSpy).toHaveBeenCalledTimes(1);
    }
    // The address lists its keys in the order they were written, so the same range after another key is another address.
    act(() => { setPageRef({ basis: 'module' }); });
    expect(pushSpy).toHaveBeenCalledTimes(2);
    startDrag(canvas, 41, 143);
    act(() => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: GUTTER + 143, clientY: 12, button: 0, buttons: 0, pointerId: 1, bubbles: true })); });
    expect(pushSpy).toHaveBeenCalledTimes(2);
  });

  it.each((['drag', 'held key'] as const).flatMap(hand => (['release', 'Escape'] as const).map(end => [hand, end] as const)))(
    'Back during a %s keeps the range it brought: later input and %s change nothing', async (hand, end) => {
      load(async req => fixture(req), { range: SETTLED_RANGE });
      const canvas = await waitPlotReady();
      const pushSpy = vi.spyOn(window.history, 'pushState');
      const key = (type: string, code: string, repeat = false) => act(() => {
        plot()!.dispatchEvent(new KeyboardEvent(type, { key: code, code, shiftKey: code !== 'Escape', repeat, bubbles: true, cancelable: true }));
      });
      const address = (range: string) => {
        window.history.replaceState(null, '', `/mars/mcc?v=1&scopeId=${scopeId}&from=${FROM}&to=${TO}&selectedEquipmentIds=${EQ}&range=${range}`);
        act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
      };
      const settled = summaryRegion()!.textContent;
      if (hand === 'drag') startDrag(canvas); else key('keydown', 'ArrowRight');
      expect(summaryRegion()!.textContent).not.toBe(settled);

      address(SECOND_RANGE);
      const brought = summaryRegion()!.textContent;
      expect(brought).toContain('10:14:00');
      if (hand === 'drag') act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: GUTTER + 220, clientY: 12, buttons: 1, pointerId: 1, bubbles: true })); });
      else key('keydown', 'ArrowRight', true);
      if (end === 'Escape') key('keydown', 'Escape');
      if (hand === 'drag') act(() => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: GUTTER + 220, clientY: 12, button: 0, buttons: 0, pointerId: 1, bubbles: true })); });
      else key('keyup', 'ArrowRight');
      expect(summaryRegion()!.textContent).toBe(brought);
      expect(urlRange()).toBe(SECOND_RANGE);
      expect(pushSpy).not.toHaveBeenCalled();

      // Forward: the range that was settled, not the draft that was left on it.
      address(SETTLED_RANGE);
      expect(summaryRegion()!.textContent).toBe(settled);
    },
  );
});

describe('RangeControl popover and typed times', () => {
  it('validates on Enter and blur, guards IME composition, keeps start draft, and keeps popover open until Escape', async () => {
    load(async req => fixture(req));
    await waitPlotReady();

    const trigger = rangeButton()!;
    expect(trigger.textContent?.trim()).toBe('구간');
    act(() => { trigger.click(); });

    const startInput = findInputByLabel('시작')!;
    const endInput = findInputByLabel('끝')!;
    expect(startInput).toBeTruthy();
    expect(endInput).toBeTruthy();

    // End without start -> error
    commitInput(endInput, '2026-09-25 10:20:00.000');
    expect(document.body.textContent).toContain('시작을 먼저 입력하세요.');
    commitInput(endInput, '');

    // Invalid format on blur -> error
    commitInput(startInput, 'not-a-time', 'blur');
    expect(document.body.textContent).toContain('2026-09-25 09:00:00 형식으로 입력하세요.');

    // Outside query period -> error
    commitInput(startInput, '2026-09-25 08:00:00.000');
    expect(document.body.textContent).toContain('조회한 시간 안에서 입력하세요.');

    // Valid start kept as draft (no URL write yet)
    commitInput(startInput, '2026-09-25 10:12:00.123');
    expect(urlRange()).toBeNull();

    // End less than 1 second after start -> error
    commitInput(endInput, '2026-09-25 10:12:00.500');
    expect(document.body.textContent).toContain('구간은 1초 이상이어야 합니다.');
    commitInput(endInput, '2026-09-25 10:11:00.000');
    expect(document.body.textContent).toContain('시작보다 뒤여야 합니다.');
    expect(urlRange()).toBeNull();

    // The Enter that ends a composition is not the Enter that commits
    setInputValue(endInput, '2026-09-25 10:15:00.456');
    act(() => {
      endInput.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      endInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, bubbles: true }));
      endInput.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    expect(urlRange()).toBeNull();
    act(() => { vi.advanceTimersByTime(100); });

    // Valid end (exact ms, no snapping) -> commits to URL, timeline shows it, popover stays open, trigger accessible name includes range
    commitInput(endInput, '2026-09-25 10:15:00.456');
    expect(urlRange()).toBe('2026-09-25T10:12:00.123~2026-09-25T10:15:00.456');
    expect(findInputByLabel('시작')).toBeTruthy();
    expect(rangeButton()!.getAttribute('aria-label')).toContain('2026-09-25 10:12:00.123');
    expect(rangeButton()!.getAttribute('aria-label')).toContain('2026-09-25 10:15:00.456');
    // Timeline zoomed to the typed range (3m0.333s + 10% padding < 20m initial view), so overview window length changed from 20분
    await wait(() => {
      expect(plot()!.textContent).not.toContain('화면 20분');
    });

    // Start after end -> error
    commitInput(startInput, '2026-09-25 10:15:01.000');
    expect(document.body.textContent).toContain('끝보다 앞이어야 합니다.');

    // Escape closes popover, returns focus to trigger button, and leaves range alone
    act(() => {
      startInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    });
    await wait(() => expect(findInputByLabel('시작')).toBeNull());
    expect(urlRange()).toBe('2026-09-25T10:12:00.123~2026-09-25T10:15:00.456');
    expect(document.activeElement).toBe(rangeButton());
  });

  it('an emptied field holds nothing unseen: no start without a range, the time again with one', async () => {
    load(async req => fixture(req));
    await waitPlotReady();
    act(() => { rangeButton()!.click(); });
    const start = () => findInputByLabel('시작')!, end = () => findInputByLabel('끝')!;
    commitInput(start(), '2026-09-25 10:12:00.123');
    commitInput(start(), '', 'blur');
    commitInput(end(), '2026-09-25 10:15:00.456');
    expect(urlRange()).toBeNull();
    expect(document.body.textContent).toContain('시작을 먼저 입력하세요.');

    commitInput(start(), '2026-09-25 10:12:00.123');
    commitInput(end(), '2026-09-25 10:15:00.456');
    const settled = urlRange();
    expect(settled).not.toBeNull();
    commitInput(end(), '', 'blur');
    expect(end().value).toBe('2026-09-25 10:15:00.456');
    expect(urlRange()).toBe(settled);
  });

  it('reads both fields as they are shown: a later range typed start first is that range, in one entry', async () => {
    load(async req => fixture(req), { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { rangeButton()!.click(); });
    const pushSpy = vi.spyOn(window.history, 'pushState');
    commitInput(findInputByLabel('시작')!, '2026-09-25 10:26:00.000', 'blur');
    expect(document.body.textContent).toContain('끝보다 앞이어야 합니다.');
    expect(urlRange()).toBe(SETTLED_RANGE);
    commitInput(findInputByLabel('끝')!, '2026-09-25 10:28:00.000', 'blur');
    expect(urlRange()).toBe('2026-09-25T10:26:00.000~2026-09-25T10:28:00.000');
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('gives no range while one of the two shown times is wrong, and gives it once that is mended', async () => {
    load(async req => fixture(req));
    await waitPlotReady();
    act(() => { rangeButton()!.click(); });
    const start = () => findInputByLabel('시작')!, end = () => findInputByLabel('끝')!;
    commitInput(start(), '2026-09-25 10:12:00.000');
    commitInput(start(), '2026-09-25 08:00:00.000');
    commitInput(end(), '2026-09-25 10:20:00.000');
    expect(urlRange()).toBeNull();
    expect(start().value).toBe('2026-09-25 08:00:00.000');
    expect(document.body.textContent).toContain('조회한 시간 안에서 입력하세요.');
    commitInput(start(), '2026-09-25 10:14:00.000');
    expect(urlRange()).toBe('2026-09-25T10:14:00.000~2026-09-25T10:20:00.000');
  });

  it('finds no fault in a short range from a link that nobody changed', async () => {
    const short = '2026-09-25T10:20:00.000~2026-09-25T10:20:00.500';
    load(async req => fixture(req), { range: short });
    await waitPlotReady();
    act(() => { rangeButton()!.click(); });
    const start = findInputByLabel('시작')!;
    act(() => { start.focus(); });
    act(() => { start.blur(); });
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(urlRange()).toBe(short);
  });

  it('«구간 해제» hands the focus to the start field, since the button goes away', async () => {
    load(async req => fixture(req), { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { rangeButton()!.click(); });
    clickButton('구간 해제');
    expect(urlRange()).toBeNull();
    expect(document.activeElement).toBe(findInputByLabel('시작'));
  });

  it('forgets a start without an end once a range comes from elsewhere', async () => {
    load(async req => fixture(req));
    await waitPlotReady();
    act(() => { rangeButton()!.click(); });
    commitInput(findInputByLabel('시작')!, '2026-09-25 10:12:00.123');
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); });
    for (const type of ['keydown', 'keyup']) {
      act(() => { plot()!.dispatchEvent(new KeyboardEvent(type, { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true, bubbles: true })); });
    }
    expect(urlRange()).not.toBeNull();
    clickButton('구간 지우기');
    expect(urlRange()).toBeNull();
    act(() => { rangeButton()!.click(); });
    expect(findInputByLabel('시작')!.value).toBe('');
  });

  it('filters quick buttons by query period length and shows clear only when a range is set', async () => {
    // 30-minute period: neither 1h nor 4h quick buttons
    load(async req => fixture(req), { to: SHORT_TO });
    await waitPlotReady();
    act(() => { rangeButton()!.click(); });
    expect(document.body.textContent).not.toContain('마지막 1시간');
    expect(document.body.textContent).not.toContain('마지막 4시간');
    expect(document.body.textContent).not.toContain('구간 해제');

    // 90-minute period: 1h only
    act(() => root.unmount());
    root = createRoot(host);
    load(async req => fixture(req), { to: TO });
    await waitPlotReady();
    act(() => { rangeButton()!.click(); });
    expect(document.body.textContent).toContain('마지막 1시간');
    expect(document.body.textContent).not.toContain('마지막 4시간');

    // 5-hour period: both 1h and 4h, and clear button appears once a range is set
    act(() => root.unmount());
    root = createRoot(host);
    load(async req => fixture(req), { to: FIVE_HOURS_TO });
    await waitPlotReady();
    act(() => { rangeButton()!.click(); });
    expect(document.body.textContent).toContain('마지막 1시간');
    expect(document.body.textContent).toContain('마지막 4시간');
    clickButton('마지막 4시간');
    expect(urlRange()).toBe('2026-09-25T10:00:00.000~2026-09-25T14:00:00.000');
    expect(document.body.textContent).toContain('구간 해제');
    clickButton('구간 해제');
    expect(urlRange()).toBeNull();
  });
});

describe('Compare words on too_large (Rule 8)', () => {
  it.each([
    ['visits', MCC_MESSAGES.waferVisitsTooLarge.ko, MCC_MESSAGES.waferLinksTooLarge.ko],
    ['links', MCC_MESSAGES.waferLinksTooLarge.ko, MCC_MESSAGES.waferVisitsTooLarge.ko],
  ] as const)('shows the right message when only %s is too_large', async (which, expectedText, wrongText) => {
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits' && which === 'visits') return answer('too_large', null);
      if (req.endpoint === 'mcc.waferLinks' && which === 'links') return answer('too_large', null);
      return fixture(req);
    });
    await waitPlotReady();

    // Select a bar via keyboard (ArrowRight + Enter) then open Compare panel
    act(() => {
      plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
      plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
    });

    const addPanelButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      btn => btn.textContent?.includes('패널 추가') || btn.getAttribute('aria-label')?.includes('패널 추가'),
    );
    expect(addPanelButton).toBeTruthy();
    act(() => { addPanelButton!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await wait(() => {
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('wafer / Lot 비교'));
      expect(item).toBeTruthy();
      act(() => { item!.click(); });
    });

    await wait(() => {
      expect(host.textContent).toContain(expectedText);
    });
    expect(host.textContent).not.toContain(wrongText);
  });
});
