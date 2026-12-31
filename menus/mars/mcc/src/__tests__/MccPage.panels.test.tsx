// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CircleGauge } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines } from '@ap/components';
import {
  groupId, packColumnarRows, spaceId, wallClockEpochMs,
  type MenuQueryResponse, type PlatformAdapter,
} from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useMenuQuery, usePlatformSelector } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import {
  MCC_BARS_DICTIONARY, MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_VISITS_DICTIONARY,
  mcc, splitMccChunks, type MccBarRow, type MccBarsParams, type MccSummaryRow,
  type MccWaferLinkRow, type MccWaferVisitRow,
} from '../endpoints';
import { manifests } from '../index';
import { MCC_PERMISSION } from '../permission';
import { MCC_RANGE_KEY, parseMccRange } from '../range';
import { BAR_LIST_LIMIT, BAR_SCATTER_LIMIT } from '../rangeBars';
import * as rangeBarTimeModule from '../rangeBarTime';
import MccPage from '../MccPage';

/*
 * State × Event transition table for MCC range panels («막대 목록» and «산점도»):
 *
 * | State \ Event       | drag | settle | clear | zoom | press row | press point | choose on timeline | highlight | refresh | basis change | new period | close & open |
 * | ------------------- | ---- | ------ | ----- | ---- | --------- | ----------- | ------------------ | --------- | ------- | ------------ | ---------- | ------------ |
 * | no range            | YES  | N/A    | N/A   | YES  | YES       | YES         | YES                | YES       | YES     | YES          | YES        | YES          |
 * | range set           | YES  | N/A    | YES   | YES  | YES       | YES         | YES                | YES       | YES     | YES          | YES        | YES          |
 * | dragging            | YES  | YES    | N/A   | N/A  | N/A       | N/A         | N/A                | N/A       | YES     | N/A          | YES        | N/A          |
 * | chunks reading      | YES  | N/A    | N/A   | YES  | YES       | YES         | YES                | YES       | YES     | YES          | YES        | YES          |
 * | chunk failed        | YES  | N/A    | N/A   | YES  | YES       | YES         | YES                | YES       | YES     | YES          | YES        | YES          |
 * | links refused       | YES  | N/A    | N/A   | YES  | YES       | YES         | YES                | YES       | YES     | YES          | YES        | YES          |
 * | over a limit        | YES  | N/A    | N/A   | YES  | YES       | N/A (0 pts) | YES                | YES       | YES     | YES          | YES        | YES          |
 *
 * Unreachable cells (N/A):
 * - settle when not dragging: pointer release without an active drag does not settle a range.
 * - clear when no range is set: the clear-range control is absent.
 * - clear / zoom / press row / press point / choose on timeline / highlight / basis change / close & open while dragging:
 *   pointer capture owns the drag until release or cancel.
 * - press point when over a limit (> 8,000 scatter points): the scatter renders no points and shows the over-limit message.
 */


const FROM = '2026-09-25T09:00:00';
const TO = '2026-09-25T10:00:00';
const NEXT_TO = '2026-09-25T09:30:00';
const EQ = 'SYNTH01';
const scopeId = 'MEM';
const SETTLED_RANGE = '2026-09-25T09:30:00.000~2026-09-25T10:00:00.000';
const GUTTER = 176;
const OVER = BAR_SCATTER_LIMIT + 10;
const LATER = 20 * 60_000;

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
const modPM1 = { moduleId: 'pm1', moduleName: 'PM1', moduleType: 'PM', motion: 'Process', fromId: null, toId: null };
const modVTM = { moduleId: 'vtm1', moduleName: 'VTM1', moduleType: 'VTM', motion: 'Get', fromId: 'll1', toId: 'pm1' };

type FixtureMode = {
  pendingChunk?: number;
  failedChunk?: number;
  refuseLinks?: boolean;
  overLimit?: boolean;
  gapChunk?: number;
  multiWafer?: boolean;
  version?: string;
  onQuery?: (req: Parameters<PlatformAdapter['menuQuery']>[0]) => void;
};

function makeFixture(mode: FixtureMode = {}): PlatformAdapter['menuQuery'] {
  return async req => {
    mode.onQuery?.(req);
    const from = String(req.context.from);
    const to = String(req.context.to);
    const chunks = splitMccChunks(wallClockEpochMs(from)!, wallClockEpochMs(to)!);
    const ver = mode.version ?? 'v1';

    if (req.endpoint === 'mcc.summary') {
      return good(chunks.flatMap<MccSummaryRow>((chunk, idx) => {
        const stamp = { from: chunk.from, to: chunk.to, version: ver };
        if (mode.gapChunk === idx) {
          return [
            { ...stamp, ...modPM1, started: 0, busyMs: 0 },
            { ...stamp, ...modVTM, started: 0, busyMs: 0 },
            { ...stamp, moduleId: 'll1', moduleName: 'LL1', moduleType: 'LL', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 },
          ];
        }
        const started = mode.overLimit && idx === 0 ? OVER : 2;
        const busyMs = mode.overLimit && idx === 0 ? started * 50 : 9000;
        return [
          { ...stamp, ...modPM1, started, busyMs },
          { ...stamp, ...modVTM, started: mode.overLimit && idx === 0 ? 0 : 1, busyMs: mode.overLimit && idx === 0 ? 0 : 2000 },
          { ...stamp, moduleId: 'll1', moduleName: 'LL1', moduleType: 'LL', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 },
        ];
      }));
    }

    if (req.endpoint === 'mcc.bars') {
      const p = req.params as MccBarsParams;
      const idx = chunks.findIndex(part => part.from === p.from);
      const chunk = chunks[idx]!;
      if (mode.pendingChunk === idx) return new Promise(() => {});
      if (mode.failedChunk === idx) return answer('error', null);
      if (mode.gapChunk === idx) {
        const gapRow: MccBarRow = {
          type: 'gap', id: null, start: chunk.fromMs, end: chunk.toMs,
          moduleId: null, motion: null, fromId: null, toId: null,
        };
        return good(packColumnarRows([gapRow], { dictionary: MCC_BARS_DICTIONARY }));
      }
      if (mode.overLimit && idx === 0) {
        const count = OVER;
        const rows: MccBarRow[] = Array.from({ length: count }, (_, i) => ({
          ...modPM1,
          type: 'bar',
          id: `over-${i}`,
          start: chunk.fromMs + i * 100,
          end: chunk.fromMs + i * 100 + 50,
        }));
        return good(packColumnarRows(rows, { dictionary: MCC_BARS_DICTIONARY }));
      }
      // The page opens on the last 20 minutes: the later bars stand in it.
      const at = chunk.fromMs + idx * LATER;
      const rows: MccBarRow[] = [
        { ...modPM1, type: 'bar', id: `b-${idx}-0`, start: at + 60_000, end: at + 64_000 },
        { ...modVTM, type: 'bar', id: `b-${idx}-1`, start: at + 120_000, end: at + 122_000 },
        { ...modPM1, type: 'bar', id: `b-${idx}-2`, start: at + 180_000, end: at + 185_000 },
      ];
      return good(packColumnarRows(rows, { dictionary: MCC_BARS_DICTIONARY }));
    }

    if (req.endpoint === 'mcc.waferVisits') {
      if (mode.refuseLinks) return answer('forbidden', null);
      const visits: MccWaferVisitRow[] = mode.multiWafer
        ? [
          { visitId: 'v-1', waferName: 'WF-2DF4EBA4', lotId: 'LOT-83A1687A', enteredAt: wallClockEpochMs(FROM), enteredState: 'known', leftAt: wallClockEpochMs(TO), leftState: 'known' },
          { visitId: 'v-2', waferName: 'WF-834E4702', lotId: 'LOT-82A166F7', enteredAt: wallClockEpochMs(FROM), enteredState: 'known', leftAt: wallClockEpochMs(TO), leftState: 'known' },
          { visitId: 'v-3', waferName: 'WF-991C3011', lotId: 'LOT-83A1687A', enteredAt: wallClockEpochMs(FROM), enteredState: 'known', leftAt: wallClockEpochMs(TO), leftState: 'known' },
        ]
        : [
          { visitId: 'v-1', waferName: 'W-SYN-01', lotId: 'L-SYN-1', enteredAt: wallClockEpochMs(FROM), enteredState: 'known', leftAt: wallClockEpochMs(TO), leftState: 'known' },
        ];
      return good(packColumnarRows(visits, { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    }

    if (req.endpoint === 'mcc.waferLinks') {
      if (mode.refuseLinks) return answer('forbidden', null);
      const p = req.params as MccBarsParams;
      const idx = chunks.findIndex(part => part.from === p.from);
      if (mode.overLimit && idx === 0) {
        const count = OVER;
        const links: MccWaferLinkRow[] = Array.from({ length: count }, (_, i) => ({
          barId: `over-${i}`,
          state: 'none',
          visitId: null,
        }));
        return good(packColumnarRows(links, { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
      }
      const links: MccWaferLinkRow[] = mode.multiWafer
        ? [
          { barId: `b-${idx}-0`, state: 'wafer', visitId: 'v-1' },
          { barId: `b-${idx}-0`, state: 'wafer', visitId: 'v-2' },
          { barId: `b-${idx}-0`, state: 'wafer', visitId: 'v-3' },
          { barId: `b-${idx}-1`, state: 'none', visitId: null },
          { barId: `b-${idx}-2`, state: 'unknown', visitId: null },
        ]
        : [
          { barId: `b-${idx}-0`, state: 'wafer', visitId: 'v-1' },
          { barId: `b-${idx}-1`, state: 'none', visitId: null },
          { barId: `b-${idx}-2`, state: 'unknown', visitId: null },
        ];
      return good(packColumnarRows(links, { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
    }

    return answer('empty', null);
  };
}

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

beforeAll(async () => { await preloadWorkspaceEngines(); });

const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; },
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const h = this.getAttribute('role') === 'row' ? 32 : 420;
    return new DOMRect(0, 0, 600, h);
  });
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
  if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
  if (originalClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function load(
  menuQuery: PlatformAdapter['menuQuery'],
  extras: { from?: string; to?: string; range?: string; reload?: boolean } = {},
) {
  const params = new URLSearchParams({ v: '1', scopeId, from: extras.from ?? FROM, to: extras.to ?? TO });
  params.append('selectedEquipmentIds', EQ);
  if (extras.range !== undefined) params.set(MCC_RANGE_KEY, extras.range);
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

async function openPanel(label: '막대 목록' | '산점도') {
  const addBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    btn => btn.textContent?.includes('패널 추가') || btn.getAttribute('aria-label')?.includes('패널 추가'),
  );
  expect(addBtn, 'add panel button').toBeTruthy();
  act(() => { addBtn!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await wait(() => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes(label));
    expect(item, `panel menu item ${label}`).toBeTruthy();
    act(() => { item!.click(); });
  });
  await wait(() => {
    expect(host.textContent).toContain(label);
  });
}

async function closePanel(label: '막대 목록' | '산점도') {
  const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(el => el.textContent?.includes(label));
  expect(tab, `tab ${label}`).toBeTruthy();
  act(() => {
    tab!.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }));
    tab!.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    tab!.click();
  });
  let menuBtn: HTMLButtonElement | undefined;
  await wait(() => {
    menuBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      b => b.getAttribute('aria-label') === `${label} 동작`,
    );
    expect(menuBtn, `actions button for ${label}`).toBeTruthy();
  });
  act(() => { menuBtn!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await wait(() => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      el => el.textContent?.trim() === '숨기기' || el.textContent?.trim() === '닫기',
    );
    expect(item, `hide menu item for ${label}`).toBeTruthy();
    act(() => { item!.click(); });
  });
}

function startDrag(canvas: HTMLCanvasElement, fromOffset = 40, toOffset = 140) {
  act(() => {
    canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: GUTTER + fromOffset, clientY: 12, button: 0, buttons: 1, pointerId: 1, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: GUTTER + toOffset, clientY: 12, buttons: 1, pointerId: 1, bubbles: true }));
  });
}

function listRegion() {
  return host.querySelector<HTMLElement>('[data-mcc-list-panel]');
}

const caption = (region: HTMLElement | null) => region?.textContent ?? '';
const listIds = () => [...listRegion()?.querySelectorAll('[role="row"][data-row-id]') ?? []].map(row => row.getAttribute('data-row-id')!);
const chosenRows = () => [...listRegion()?.querySelectorAll('[role="row"][data-row-id][aria-current="true"]') ?? []].map(row => row.getAttribute('data-row-id')!);

function scatterRegion() {
  return host.querySelector<HTMLElement>('[data-mcc-scatter-panel]');
}

describe('MCC range panels — State × Event matrix', () => {
  type State = 'no range' | 'range set' | 'dragging' | 'chunks reading' | 'chunk failed' | 'links refused' | 'over a limit';
  type Event =
    | 'drag' | 'settle' | 'clear' | 'zoom'
    | 'press row' | 'press point' | 'choose on the timeline'
    | 'highlight' | 'refresh' | 'row basis change'
    | 'new period' | 'close and open the panel';

  const reachableCells: readonly (readonly [State, Event])[] = [
    // no range
    ['no range', 'drag'],
    ['no range', 'zoom'],
    ['no range', 'press row'],
    ['no range', 'press point'],
    ['no range', 'choose on the timeline'],
    ['no range', 'highlight'],
    ['no range', 'refresh'],
    ['no range', 'row basis change'],
    ['no range', 'new period'],
    ['no range', 'close and open the panel'],
    // range set
    ['range set', 'drag'],
    ['range set', 'clear'],
    ['range set', 'zoom'],
    ['range set', 'press row'],
    ['range set', 'press point'],
    ['range set', 'choose on the timeline'],
    ['range set', 'highlight'],
    ['range set', 'refresh'],
    ['range set', 'row basis change'],
    ['range set', 'new period'],
    ['range set', 'close and open the panel'],
    // dragging
    ['dragging', 'drag'],
    ['dragging', 'settle'],
    ['dragging', 'refresh'],
    ['dragging', 'new period'],
    // chunks reading
    ['chunks reading', 'drag'],
    ['chunks reading', 'zoom'],
    ['chunks reading', 'press row'],
    ['chunks reading', 'press point'],
    ['chunks reading', 'choose on the timeline'],
    ['chunks reading', 'highlight'],
    ['chunks reading', 'refresh'],
    ['chunks reading', 'row basis change'],
    ['chunks reading', 'new period'],
    ['chunks reading', 'close and open the panel'],
    // chunk failed
    ['chunk failed', 'drag'],
    ['chunk failed', 'zoom'],
    ['chunk failed', 'press row'],
    ['chunk failed', 'press point'],
    ['chunk failed', 'choose on the timeline'],
    ['chunk failed', 'highlight'],
    ['chunk failed', 'refresh'],
    ['chunk failed', 'row basis change'],
    ['chunk failed', 'new period'],
    ['chunk failed', 'close and open the panel'],
    // links refused
    ['links refused', 'drag'],
    ['links refused', 'zoom'],
    ['links refused', 'press row'],
    ['links refused', 'press point'],
    ['links refused', 'choose on the timeline'],
    ['links refused', 'highlight'],
    ['links refused', 'refresh'],
    ['links refused', 'row basis change'],
    ['links refused', 'new period'],
    ['links refused', 'close and open the panel'],
    // over a limit
    ['over a limit', 'drag'],
    ['over a limit', 'zoom'],
    ['over a limit', 'press row'],
    ['over a limit', 'choose on the timeline'],
    ['over a limit', 'highlight'],
    ['over a limit', 'refresh'],
    ['over a limit', 'row basis change'],
    ['over a limit', 'new period'],
    ['over a limit', 'close and open the panel'],
  ];

  it.each(reachableCells)('(%s) × (%s)', async (state, event) => {
    const mode: FixtureMode =
      state === 'chunks reading' ? { pendingChunk: 0 }
      : state === 'chunk failed' ? { failedChunk: 0 }
      : state === 'links refused' ? { refuseLinks: true }
      : state === 'over a limit' ? { overLimit: true }
      : {};
    load(makeFixture(mode), {
      range: state === 'range set' ? SETTLED_RANGE : undefined,
      reload: event === 'refresh',
    });
    const canvas = await waitPlotReady();
    await openPanel('막대 목록');
    await openPanel('산점도');

    const over = state === 'over a limit';
    /** The bars of the fixture that belong to a range of a period, by the chunks that were read. */
    const barsIn = (range: readonly [number, number] | null, chunkCount = 2) => Array.from({ length: chunkCount }, (_, chunk) => chunk)
      .filter(chunk => !(chunk === 0 && (state === 'chunks reading' || state === 'chunk failed')))
      .flatMap(chunk => [60_000, 120_000, 180_000].map((offset, index) => ({ id: `b-${chunk}-${index}`, at: wallClockEpochMs(FROM)! + chunk * (30 * 60_000 + LATER) + offset })))
      .filter(bar => !range || (bar.at >= range[0] && bar.at < range[1])).map(bar => bar.id);
    const partial = state === 'chunks reading' || state === 'chunk failed' ? ' (읽은 것만)' : '';
    /** Both panels show these bars, and mark this one as chosen. */
    const shows = async (ids: readonly string[], chosen: string | null, total = ids.length) => wait(() => {
      expect(caption(listRegion())).toContain(`${total.toLocaleString('ko-KR')}건${partial}`);
      expect(caption(scatterRegion())).toContain(`${total.toLocaleString('ko-KR')}건${partial}`);
      if (over) {
        expect(listIds()[0]).toBe('over-0');
        expect(caption(listRegion())).toContain(`앞의 ${BAR_LIST_LIMIT.toLocaleString('ko-KR')}건`);
        expect(scatterRegion()?.textContent).toContain(`구간을 줄여 ${BAR_SCATTER_LIMIT.toLocaleString('ko-KR')}건 이하`);
      } else expect(listIds()).toEqual(ids);
      expect(chosenRows()).toEqual(chosen === null ? [] : [chosen]);
      if (state === 'links refused') {
        expect(listRegion()?.textContent).toContain('권한 없음');
        expect(listRegion()?.textContent).not.toContain('W-SYN-01');
      }
    });
    const whole = barsIn(null);
    const wholeTotal = over ? OVER + 3 : whole.length;
    const ranged = state === 'range set' ? barsIn([wallClockEpochMs(NEXT_TO)!, wallClockEpochMs(TO)!]) : whole;
    const before = state === 'range set' ? SETTLED_RANGE : null;
    await shows(ranged, null, over ? wholeTotal : ranged.length);

    if (state === 'dragging') startDrag(canvas, 225, 262);

    if (event === 'drag') {
      if (state === 'dragging') {
        act(() => {
          window.dispatchEvent(new PointerEvent('pointermove', { clientX: GUTTER + 280, clientY: 12, buttons: 1, pointerId: 1, bubbles: true }));
        });
      } else startDrag(canvas, 225, 262);
      // Until the hand lets go, the timeline's own summary says the draft and the panels stay with what is settled.
      expect(host.querySelector('section[aria-label="선택 요약"]')?.textContent).toContain('선택 구간');
      expect(urlRange()).toBe(before);
      await shows(ranged, null, over ? wholeTotal : ranged.length);
    } else if (event === 'settle') {
      act(() => {
        window.dispatchEvent(new PointerEvent('pointerup', { clientX: GUTTER + 262, clientY: 12, button: 0, buttons: 0, pointerId: 1, bubbles: true }));
      });
      const settled = parseMccRange(urlRange()!)!;
      const ids = barsIn(settled);
      expect(ids).toEqual(['b-1-0', 'b-1-1']);
      await shows(ids, null);
    } else if (event === 'clear') {
      const clearBtn = listRegion()!.querySelector<HTMLButtonElement>('button[aria-label="구간 해제"]');
      act(() => { clearBtn!.click(); });
      expect(urlRange()).toBeNull();
      await shows(whole, null);
    } else if (event === 'zoom') {
      const shown = plot()!.textContent;
      act(() => {
        canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, clientX: GUTTER + 100, clientY: 20, bubbles: true, cancelable: true }));
      });
      await act(async () => { vi.advanceTimersByTime(250); });
      expect(plot()!.textContent).not.toBe(shown);
      expect(urlRange()).toBe(before);
      await shows(ranged, null, over ? wholeTotal : ranged.length);
    } else if (event === 'press row') {
      const id = listIds()[1]!;
      act(() => { listRegion()!.querySelector<HTMLElement>(`[role="row"][data-row-id="${id}"]`)!.click(); });
      await shows(ranged, id, over ? wholeTotal : ranged.length);
      expect(host.querySelector('section[aria-label="선택 요약"]')?.textContent).toContain('PM1');
      expect(urlRange()).toBe(before);
    } else if (event === 'press point') {
      const tableBtn = scatterRegion()!.querySelector<HTMLButtonElement>('button[aria-label="표로 보기"]');
      act(() => { tableBtn!.click(); });
      const boxes = () => [...scatterRegion()!.querySelectorAll<HTMLElement>('table [role="checkbox"], table input[type="checkbox"]')];
      await wait(() => expect(boxes().length).toBeGreaterThan(0));
      act(() => { boxes()[0]!.click(); });
      await wait(() => expect(chosenRows()).toHaveLength(1));
      await shows(ranged, chosenRows()[0]!, ranged.length);
      expect(urlRange()).toBe(before);
    } else if (event === 'choose on the timeline') {
      act(() => { plot()!.focus(); });
      act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true })); });
      act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })); });
      // The key chooses the first bar in view, which is beyond the list's limit when that is passed.
      if (over) await wait(() => expect(caption(listRegion())).toContain('선택한 막대만 표시'));
      else await shows(ranged, 'b-1-0');
      expect(urlRange()).toBe(before);
    } else if (event === 'highlight') {
      act(() => { host.querySelector<HTMLButtonElement>('[data-highlight-trigger]')!.click(); });
      await shows(ranged, null, over ? wholeTotal : ranged.length);
    } else if (event === 'refresh') {
      act(() => { [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Refresh fixture summary')!.click(); });
      await waitPlotReady();
      expect(urlRange()).toBe(before);
      await shows(ranged, null, over ? wholeTotal : ranged.length);
    } else if (event === 'row basis change') {
      act(() => { setPageRef({ basis: 'module' }); });
      expect(urlRange()).toBe(before);
      await shows(ranged, null, over ? wholeTotal : ranged.length);
    } else if (event === 'new period') {
      act(() => { setGlobalRef({ from: FROM, to: NEXT_TO }); });
      expect(urlRange()).toBeNull();
      // As in every menu, panels nobody pinned close with the query they were opened on. Opened again, they show the new one only.
      await wait(() => { expect(listRegion()).toBeNull(); expect(scatterRegion()).toBeNull(); });
      if (state === 'chunks reading') return;
      await waitPlotReady();
      await openPanel('막대 목록');
      await openPanel('산점도');
      const first = barsIn(null, 1);
      await shows(first, null, over ? OVER : first.length);
    } else if (event === 'close and open the panel') {
      await closePanel('막대 목록');
      await wait(() => expect(listRegion()).toBeNull());
      await openPanel('막대 목록');
      await shows(ranged, null, over ? wholeTotal : ranged.length);
    }
  });
});

describe('MCC range panels — specific contracts', () => {
  it('reads waferLinks only for chunks of listed rows and only while BarList is open', async () => {
    const linkCalls: string[] = [];
    load(makeFixture({
      onQuery: req => {
        if (req.endpoint === 'mcc.waferLinks') linkCalls.push((req.params as MccBarsParams).from);
      },
    }), { range: SETTLED_RANGE });
    await waitPlotReady();
    // Before opening BarList, no waferLinks read
    expect(linkCalls).toHaveLength(0);

    // Opening Scatter alone does not read waferLinks
    await openPanel('산점도');
    await act(async () => { vi.advanceTimersByTime(50); });
    expect(linkCalls).toHaveLength(0);

    // Opening BarList reads waferLinks ONLY for the second chunk (09:30~10:00)
    await openPanel('막대 목록');
    await wait(() => {
      expect(listRegion()?.textContent).toContain('W-SYN-01');
      expect(listRegion()?.textContent).toContain('L-SYN-1');
    });
    expect(linkCalls).toEqual(['2026-09-25T09:30:00']);
    // Distinguishes wafer, none, and unknown in the same list
    expect(listRegion()?.textContent).toContain('없음');
    expect(listRegion()?.textContent).toContain('연결 모름');
  });

  it('marks no row for a chosen bar outside the range, and marks it again once the range is gone', async () => {
    load(makeFixture(), { range: '2026-09-25T09:00:00.000~2026-09-25T09:30:00.000' });
    await waitPlotReady();
    await openPanel('막대 목록');
    act(() => { plot()!.focus(); });
    for (const key of ['ArrowRight', 'Enter']) act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true })); });
    await wait(() => expect(host.querySelector('section[aria-label="선택 요약"]')?.textContent).toContain('PM1'));
    expect(listIds()).toEqual(['b-0-0', 'b-0-1', 'b-0-2']);
    expect(chosenRows()).toEqual([]);
    act(() => { listRegion()!.querySelector<HTMLButtonElement>('button[aria-label="구간 해제"]')!.click(); });
    await wait(() => expect(chosenRows()).toEqual(['b-1-0']));
  });

  it('tells apart source gap (데이터 없음) from empty time', async () => {
    load(makeFixture({ gapChunk: 1 }), { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await openPanel('산점도');
    await wait(() => {
      expect(listRegion()?.textContent).toContain('데이터 없음');
      expect(scatterRegion()?.textContent).toContain('데이터 없음');
    });
  });

  it('has no second selection summary under the scatter panel', async () => {
    load(makeFixture(), { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('산점도');
    await wait(() => {
      expect(scatterRegion()).not.toBeNull();
    });
    expect(scatterRegion()!.querySelector('section[aria-label="선택 요약"]')).toBeNull();
  });

  const useDesktopViewport = () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const h = this.getAttribute('role') === 'row' ? 32 : 700;
      return new DOMRect(0, 0, 1200, h);
    });
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly cb: ResizeObserverCallback) {}
      observe(target: Element) {
        this.cb([{ target, contentRect: new DOMRect(0, 0, 1200, 700) } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    });
  };

  it('places BarList and BarScatter as tabs in one row below while keeping the timeline share', async () => {
    useDesktopViewport();
    load(makeFixture(), { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await openPanel('산점도');
    await wait(() => {
      const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
      const timelineTab = tabs.find(el => el.textContent?.includes('Motion 시간선'));
      const listTab = tabs.find(el => el.textContent?.includes('막대 목록'));
      const scatterTab = tabs.find(el => el.textContent?.includes('산점도'));
      expect(timelineTab).toBeTruthy();
      expect(listTab).toBeTruthy();
      expect(scatterTab).toBeTruthy();
      expect(listTab!.closest('.dv-tabs-container')).toBe(scatterTab!.closest('.dv-tabs-container'));
      expect(timelineTab!.closest('.dv-tabs-container')).not.toBe(listTab!.closest('.dv-tabs-container'));
    });
    const rowSeparators = [...host.querySelectorAll<HTMLElement>('[role="separator"]')]
      .filter(el => el.getAttribute('aria-label')?.endsWith('사이 높이'));
    expect(rowSeparators).toHaveLength(1);
    expect(rowSeparators[0]!.getAttribute('aria-valuenow')).toBe('55');
  });

  it('places the scatter tools in the panel head rather than a second toolbar row', async () => {
    useDesktopViewport();
    load(makeFixture(), { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('산점도');
    await wait(() => {
      expect(scatterRegion()).not.toBeNull();
      expect(scatterRegion()!.querySelector('[role="toolbar"]')).toBeNull();
    });
    const scatterTab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(el => el.textContent?.includes('산점도'));
    const head = scatterTab?.closest('.dv-tabs-and-actions-container');
    expect(head?.querySelector('[data-dock-chart-head] [role="toolbar"]')).not.toBeNull();
  });

  it('renders list rows on one line with truncation when a bar carries several wafers and lots', async () => {
    load(makeFixture({ multiWafer: true }), { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => {
      expect(listRegion()?.textContent).toContain('WF-2DF4EBA4');
      expect(listRegion()?.textContent).toContain('LOT-82A166F7');
    });
    const row = listRegion()!.querySelector<HTMLElement>('[role="row"][data-row-id="b-1-0"]')!;
    for (const col of ['module', 'motion', 'wafer', 'lot']) {
      const cell = row.querySelector<HTMLElement>(`[data-column="${col}"]`);
      const span = cell?.querySelector('span');
      expect(span?.className, `${col} cell span`).toContain('truncate');
    }
    const startCell = row.querySelector<HTMLElement>('[data-column="start"]');
    expect(startCell?.className).toContain('whitespace-nowrap');
  });

  it('says how many counted bars began earlier: taken in by the list, left out by the scatter', async () => {
    // b-0-2 began at 09:03:00 and runs until 09:03:05.
    load(makeFixture(), { range: '2026-09-25T09:03:02.000~2026-09-25T09:35:00.000' });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => { expect(caption(listRegion())).toContain('먼저 시작한 1건 포함'); });
    expect(listRegion()!.querySelector('[role="row"][data-row-id="b-0-2"] [data-column="length"]')?.textContent).toBe('5초');
    await openPanel('산점도');
    await wait(() => { expect(scatterRegion()!.textContent).toContain('먼저 시작한 1건 제외'); });
  });

  it('keeps the partial count and exclusions visible when scatter has zero points while another chunk failed', async () => {
    // Chunk 0 is ready with b-0-2 (09:03:00..09:03:05) as carry-in; chunk 1 fails (total=1, scatterTotal=0).
    load(makeFixture({ failedChunk: 1 }), { range: '2026-09-25T09:03:02.000~2026-09-25T09:35:00.000' });
    await waitPlotReady();
    await openPanel('산점도');
    await wait(() => {
      const text = caption(scatterRegion());
      expect(text).toContain('이 시간의 일부를 읽지 못했습니다.');
      expect(text).toContain('1건 (읽은 것만)');
      expect(text).toContain('먼저 시작한');
    });
  });

  it('clears the chosen bar across timeline, list and scatter on scatter Reset and allows re-selecting the same bar', async () => {
    load(makeFixture(), { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await openPanel('산점도');
    await wait(() => { expect(scatterRegion()).not.toBeNull(); });

    // Controlled scatter offers no Brush button.
    expect(scatterRegion()!.querySelector('button[aria-label="구간 선택"]')).toBeNull();

    // Open scatter table and choose b-1-0 from scatter.
    const tableBtn = scatterRegion()!.querySelector<HTMLButtonElement>('button[aria-label="표로 보기"]')!;
    act(() => { tableBtn.click(); });
    const scatterBox0 = () => [...scatterRegion()!.querySelectorAll<HTMLElement>('table [role="checkbox"], table input[type="checkbox"]')][0]!;
    await wait(() => { expect(scatterBox0()).toBeTruthy(); });
    act(() => { scatterBox0().click(); });
    await wait(() => {
      expect(chosenRows()).toEqual(['b-1-0']);
      expect(scatterBox0().getAttribute('aria-checked')).toBe('true');
    });

    // Press scatter Reset -> clears chosen bar across timeline, list and scatter.
    const resetBtn = scatterRegion()!.querySelector<HTMLButtonElement>('button[aria-label="초기화"]')!;
    act(() => { resetBtn.click(); });
    await wait(() => {
      expect(chosenRows()).toEqual([]);
      expect(scatterBox0().getAttribute('aria-checked')).toBe('false');
    });

    // Re-select the same bar from scatter after Reset.
    act(() => { scatterBox0().click(); });
    await wait(() => {
      expect(chosenRows()).toEqual(['b-1-0']);
      expect(scatterBox0().getAttribute('aria-checked')).toBe('true');
    });

    // Choose in timeline -> scatter and list stay in sync.
    act(() => { resetBtn.click(); });
    await wait(() => { expect(chosenRows()).toEqual([]); });
    act(() => { plot()!.focus(); });
    act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true })); });
    act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })); });
    await wait(() => {
      expect(chosenRows()).toEqual(['b-1-0']);
      expect(scatterBox0().getAttribute('aria-checked')).toBe('true');
    });
  });

  it('shows wafer failure recovery inside BarList when only the list asked for wafer reads and recovers on Retry', async () => {
    let failLinks = true;
    const base = makeFixture();
    const query: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.waferLinks' && failLinks) return answer('error', null);
      return base(req);
    };
    load(query, { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => {
      const region = listRegion()!;
      expect(region.textContent).toContain('읽지 못함');
      const retryBtn = [...region.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('다시 읽기'));
      expect(retryBtn, 'list retry button').toBeTruthy();
    });

    failLinks = false;
    const retryBtn = [...listRegion()!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('다시 읽기'))!;
    act(() => { retryBtn.click(); });
    await wait(() => {
      expect(listRegion()!.textContent).toContain('W-SYN-01');
      expect(listRegion()!.textContent).toContain('L-SYN-1');
    });
  });

  it('shows wafer refusal recovery inside BarList when only the list asked for wafer reads, hides names while refused, and recovers on Retry', async () => {
    let refuse = true;
    const base = makeFixture();
    const query: PlatformAdapter['menuQuery'] = async req => {
      if ((req.endpoint === 'mcc.waferLinks' || req.endpoint === 'mcc.waferVisits') && refuse) return answer('forbidden', null);
      return base(req);
    };
    load(query, { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => {
      const region = listRegion()!;
      expect(region.textContent).toContain('권한 없음');
      expect(region.textContent).not.toContain('W-SYN-01');
      const retryBtn = [...region.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('다시 읽기'));
      expect(retryBtn, 'list refusal retry button').toBeTruthy();
    });

    refuse = false;
    const retryBtn = [...listRegion()!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('다시 읽기'))!;
    act(() => { retryBtn.click(); });
    await wait(() => {
      expect(listRegion()!.textContent).toContain('W-SYN-01');
      expect(listRegion()!.textContent).toContain('L-SYN-1');
    });
  });

  it('omits Retry for too_large wafer reads and offers summary refresh for version change in BarList', async () => {
    const base = makeFixture();
    const tooLargeQuery: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.waferVisits') return answer('too_large', null);
      return base(req);
    };
    load(tooLargeQuery, { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => {
      const region = listRegion()!;
      expect(region.textContent).toContain('wafer 방문이 너무 많습니다. 조회 기간을 줄이세요.');
      expect(accessibleLiveNodes().some(node => node.textContent?.includes('wafer 방문이 너무 많습니다. 조회 기간을 줄이세요.'))).toBe(true);
      const retryBtn = [...region.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('다시 읽기'));
      expect(retryBtn).toBeUndefined();
    });
  });

  it('keeps a healthy list free of notices when another window fails on the timeline (C4)', async () => {
    const base = makeFixture();
    const query: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.waferLinks' && (req.params as MccBarsParams).from === FROM) {
        return answer('error', null);
      }
      return base(req);
    };
    load(query, { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    await openPanel('막대 목록');
    await wait(() => {
      const region = listRegion()!;
      expect(region.textContent).toContain('W-SYN-01');
      const timelineTexts = [...host.querySelectorAll('[role="status"], [role="alert"]')]
        .filter(node => !region.contains(node))
        .map(node => node.textContent ?? '');
      expect(timelineTexts.some(text => text.includes('wafer 연결을 읽지 못함'))).toBe(true);
    });
    const region = listRegion()!;
    expect(region.textContent).not.toContain('wafer 연결을 읽지 못함');
    expect([...region.querySelectorAll<HTMLButtonElement>('button')].some(b => b.textContent?.includes('다시 읽기'))).toBe(false);
  });

  it('drops the version-change notice in BarList after the range moves from a changed window to a healthy window (C4)', async () => {
    const base = makeFixture();
    const query: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.waferLinks' && (req.params as MccBarsParams).from === FROM) {
        return { ...answer('error', null), message: 'chunk_version_changed' };
      }
      return base(req);
    };
    load(query, { range: '2026-09-25T09:00:00.000~2026-09-25T09:30:00.000' });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => {
      const region = listRegion()!;
      expect(region.textContent).toContain('일부 시간의 데이터가 바뀌었습니다.');
      expect([...region.querySelectorAll<HTMLButtonElement>('button')].some(b => b.textContent?.includes('기간 요약 다시 읽기'))).toBe(true);
    });

    act(() => { setPageRef({ [MCC_RANGE_KEY]: SETTLED_RANGE }); });
    await wait(() => {
      const region = listRegion()!;
      expect(region.textContent).toContain('W-SYN-01');
      expect(region.textContent).not.toContain('일부 시간의 데이터가 바뀌었습니다.');
      expect([...region.querySelectorAll<HTMLButtonElement>('button')].some(b => b.textContent?.includes('기간 요약 다시 읽기'))).toBe(false);
    });
  });

  it('refreshes the summary and recovers when the list window itself reports chunk_version_changed (C4)', async () => {
    let version = 'v1';
    const query: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.waferLinks' && version === 'v1' && (req.params as MccBarsParams).from === NEXT_TO) {
        return { ...answer('error', null), message: 'chunk_version_changed' };
      }
      return makeFixture({ version })(req);
    };
    load(query, { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => {
      const region = listRegion()!;
      expect(region.textContent).toContain('일부 시간의 데이터가 바뀌었습니다.');
      expect([...region.querySelectorAll<HTMLButtonElement>('button')].some(b => b.textContent?.includes('기간 요약 다시 읽기'))).toBe(true);
    });

    version = 'v2';
    const refreshBtn = [...listRegion()!.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => b.textContent?.includes('기간 요약 다시 읽기'))!;
    act(() => { refreshBtn.click(); });
    await wait(() => {
      const region = listRegion()!;
      expect(region.textContent).toContain('W-SYN-01');
      expect(region.textContent).not.toContain('일부 시간의 데이터가 바뀌었습니다.');
    });
  });

  it('retries only the list windows when Retry is pressed inside BarList (C4)', async () => {
    const linkCalls: string[] = [];
    const base = makeFixture();
    const query: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.waferLinks') {
        linkCalls.push((req.params as MccBarsParams).from);
        return answer('error', null);
      }
      return base(req);
    };
    load(query, { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    await openPanel('막대 목록');
    await wait(() => {
      const region = listRegion()!;
      expect(linkCalls).toContain(FROM);
      expect(linkCalls).toContain(NEXT_TO);
      expect([...region.querySelectorAll<HTMLButtonElement>('button')].some(b => b.textContent?.includes('다시 읽기'))).toBe(true);
    });

    linkCalls.length = 0;
    const retryBtn = [...listRegion()!.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => b.textContent?.includes('다시 읽기'))!;
    act(() => { retryBtn.click(); });
    await wait(() => {
      expect(linkCalls.length).toBeGreaterThan(0);
    });
    expect(linkCalls).toEqual([NEXT_TO]);
  });

  it('announces a shared missing window once while offering Retry in both timeline and list (C4)', async () => {
    const base = makeFixture();
    const query: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.waferLinks' && (req.params as MccBarsParams).from === NEXT_TO) {
        return answer('error', null);
      }
      return base(req);
    };
    load(query, { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    await openPanel('막대 목록');
    await wait(() => {
      const region = listRegion()!;
      expect(region.textContent).toContain('wafer 연결을 읽지 못함');
      expect([...region.querySelectorAll<HTMLButtonElement>('button')].some(b => b.textContent?.includes('다시 읽기'))).toBe(true);
      const timelineButtons = [...host.querySelectorAll<HTMLButtonElement>('button')]
        .filter(b => !region.contains(b) && b.textContent?.includes('다시 읽기'));
      expect(timelineButtons.length).toBeGreaterThan(0);
    });

    const liveNotices = [...host.querySelectorAll('[role="alert"], [role="status"]')]
      .filter(node => node.textContent?.includes('wafer 연결을 읽지 못함'));
    expect(liveNotices).toHaveLength(1);
    expect(listRegion()!.querySelector('[role="alert"]')).toBeNull();
  });

  it('does not rebuild baseRows when choosing a bar in an off-list window, but rebuilds on refusal or listed-window changes (C8)', async () => {
    let refuse = false;
    let waferName = 'W-SYN-01';
    let version = 'v1';
    const linkCalls: string[] = [];
    const query: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.waferLinks') linkCalls.push((req.params as MccBarsParams).from);
      if (req.endpoint === 'mcc.waferVisits') {
        if (refuse) return answer('forbidden', null);
        return good(packColumnarRows(
          [{ visitId: 'v-1', waferName, lotId: 'L-SYN-1', enteredAt: wallClockEpochMs(FROM), enteredState: 'known', leftAt: wallClockEpochMs(TO), leftState: 'known' }],
          { dictionary: MCC_WAFER_VISITS_DICTIONARY },
        ));
      }
      return makeFixture({ refuseLinks: refuse, version })(req);
    };
    load(query, { range: '2026-09-25T09:00:00.000~2026-09-25T09:30:00.000', reload: true });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => {
      expect(listRegion()!.textContent).toContain('W-SYN-01');
    });

    const spy = vi.spyOn(rangeBarTimeModule, 'rangeBarTime');
    spy.mockClear();

    // Choose b-1-0 on the timeline (in chunk 1, outside the list's chunk 0 range).
    act(() => { plot()!.focus(); });
    act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true })); });
    act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })); });
    await wait(() => {
      expect(linkCalls).toContain(NEXT_TO);
      expect(host.querySelector('section[aria-label="선택 요약"]')?.textContent).toContain('W-SYN-01');
    });
    expect(spy).not.toHaveBeenCalled();

    // New visits update the listed rows.
    waferName = 'W-SYN-02';
    version = 'v2';
    act(() => { [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Refresh fixture summary')!.click(); });
    await wait(() => {
      expect(listRegion()!.textContent).toContain('W-SYN-02');
    });
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(3);

    // Refusal updates the listed rows and hides names.
    spy.mockClear();
    refuse = true;
    version = 'v3';
    act(() => { [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Refresh fixture summary')!.click(); });
    await wait(() => {
      expect(listRegion()!.textContent).toContain('권한 없음');
      expect(listRegion()!.textContent).not.toContain('W-SYN-02');
    });
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('reveals a half-hidden pressed row while leaving an in-view pressed row unmoved (C9)', async () => {
    load(makeFixture(), { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => {
      expect(listIds()).toEqual(['b-1-0', 'b-1-1', 'b-1-2']);
    });

    const viewport = listRegion()!.querySelector<HTMLElement>('[aria-label="스크롤 가능한 행 영역"]')!;
    expect(viewport, 'list viewport').toBeTruthy();
    const row0 = listRegion()!.querySelector<HTMLElement>('[role="row"][data-row-id="b-1-0"]')!;
    const row1 = listRegion()!.querySelector<HTMLElement>('[role="row"][data-row-id="b-1-1"]')!;
    const headerGroup = viewport.querySelector<HTMLElement>('[role="rowgroup"]');
    const scrollToSpy = vi.fn();
    Object.defineProperty(viewport, 'scrollTo', { configurable: true, value: scrollToSpy });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === viewport) return new DOMRect(0, 0, 600, 420);
      if (this === headerGroup) return new DOMRect(0, 0, 600, 32);
      if ((this as HTMLElement).dataset?.rowId === 'b-1-0') return new DOMRect(0, 40, 600, 32);
      if ((this as HTMLElement).dataset?.rowId === 'b-1-1') return new DOMRect(0, 400, 600, 32);
      return new DOMRect(0, 0, 600, this.getAttribute('role') === 'row' ? 32 : 420);
    });

    // Row 0 is wholly in view (top 40..72 inside 32..420): pressing it must not scroll.
    viewport.scrollTop = 12;
    act(() => { viewport.dispatchEvent(new Event('scroll')); });
    act(() => { row0.click(); });
    await wait(() => { expect(chosenRows()).toEqual(['b-1-0']); });
    expect(viewport.scrollTop).toBe(12);
    expect(scrollToSpy).not.toHaveBeenCalled();

    // Row 1 is half-hidden below the bottom edge (top 400..432 vs viewport bottom 420): pressing it reveals it.
    act(() => { row1.click(); });
    await wait(() => { expect(chosenRows()).toEqual(['b-1-1']); });
    expect(scrollToSpy).toHaveBeenCalled();
  });

  function mockDesktopViewport() {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const h = this.getAttribute('role') === 'row' ? 32 : 900;
      return new DOMRect(0, 0, 1440, h);
    });
  }

  function accessibleLiveNodes(root: HTMLElement = host): HTMLElement[] {
    const isAccessible = (el: HTMLElement): boolean => {
      let cur: HTMLElement | null = el;
      while (cur && cur !== root.parentElement) {
        const inert = cur.getAttribute('inert');
        if (cur.getAttribute('aria-hidden') === 'true' || (inert !== null && inert !== 'false') || cur.hasAttribute('hidden')) return false;
        const style = getComputedStyle(cur);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        cur = cur.parentElement;
      }
      return true;
    };
    return [...root.querySelectorAll<HTMLElement>('[role="status"], [role="alert"]')].filter(isAccessible);
  }

  it('announces a list-window failure in the accessible tree when the list is maximized (C10)', async () => {
    mockDesktopViewport();
    let failSecondChunk: (() => void) | undefined;
    const base = makeFixture();
    const query: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.waferLinks' && (req.params as MccBarsParams).from === NEXT_TO) {
        return new Promise(resolve => { failSecondChunk = () => resolve(answer('error', null)); });
      }
      return base(req);
    };
    load(query, { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    await openPanel('막대 목록');
    await wait(() => { expect(Boolean(failSecondChunk)).toBe(true); });
    expect(host.querySelector<HTMLElement>('[data-dock-panel="timeline"]')?.getAttribute('aria-hidden')).toBeNull();

    const maxBtn = host.querySelector<HTMLButtonElement>('button[aria-label="막대 목록 최대화"]');
    expect(maxBtn, 'maximize list button').toBeTruthy();
    act(() => { maxBtn!.click(); });
    await wait(() => {
      const timelineHost = host.querySelector<HTMLElement>('[data-dock-panel="timeline"]');
      expect(timelineHost?.getAttribute('aria-hidden')).toBe('true');
    });

    await act(async () => { failSecondChunk?.(); });
    await wait(() => {
      expect(listRegion()!.textContent).toContain('wafer 연결을 읽지 못함');
    });

    const announced = accessibleLiveNodes().filter(node => node.textContent?.includes('wafer 연결을 읽지 못함'));
    expect(announced).toHaveLength(1);
    expect(announced[0]?.getAttribute('role')).toBe('status');
    expect(listRegion()!.querySelector('[role="alert"], [role="status"]')?.textContent).not.toContain('wafer 연결을 읽지 못함');
  });

  it('announces a shared failure once when both timeline and Highlight window are open (C10)', async () => {
    mockDesktopViewport();
    const base = makeFixture();
    const query: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.waferLinks' && (req.params as MccBarsParams).from === NEXT_TO) {
        return answer('error', null);
      }
      return base(req);
    };
    load(query, { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
    expect(trigger, 'highlight trigger').toBeTruthy();
    act(() => { trigger!.click(); });
    await wait(() => {
      expect(host.querySelector('[aria-label="강조 목록"]')).toBeTruthy();
    });
    // Add a Lot highlight line so Highlight window also surfaces the wafer link failure.
    const search = host.querySelector<HTMLInputElement>('input[role="combobox"]');
    expect(search, 'highlight search').toBeTruthy();
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      set?.call(search, 'L-SYN-1');
      search!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { search!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await wait(() => {
      const floating = host.querySelector<HTMLElement>('[data-floating-window]');
      expect(floating?.textContent).toContain('wafer 연결을 읽지 못함');
    });

    const announced = accessibleLiveNodes().filter(node => node.textContent?.includes('wafer 연결을 읽지 못함'));
    expect(announced).toHaveLength(1);
    expect(announced[0]?.getAttribute('role')).toBe('status');
  });

  it('announces a shared failure once in the accessible tree when list and timeline are both open (C10)', async () => {
    mockDesktopViewport();
    const base = makeFixture();
    const query: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.waferLinks' && (req.params as MccBarsParams).from === NEXT_TO) {
        return answer('error', null);
      }
      return base(req);
    };
    load(query, { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    await openPanel('막대 목록');
    await wait(() => {
      expect(listRegion()!.textContent).toContain('wafer 연결을 읽지 못함');
    });

    const announced = accessibleLiveNodes().filter(node => node.textContent?.includes('wafer 연결을 읽지 못함'));
    expect(announced).toHaveLength(1);
    expect(announced[0]?.getAttribute('role')).toBe('status');
  });

  it('announces version change once when a bar window changed and a link window also changed (C10)', async () => {
    mockDesktopViewport();
    const changed = { ...answer('error', null), message: 'chunk_version_changed' };
    const base = makeFixture();
    const query: PlatformAdapter['menuQuery'] = async req => {
      if (req.endpoint === 'mcc.bars' && (req.params as MccBarsParams).from === FROM) return changed;
      if (req.endpoint === 'mcc.waferLinks' && (req.params as MccBarsParams).from === NEXT_TO) return changed;
      return base(req);
    };
    load(query, { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    await openPanel('막대 목록');
    await wait(() => {
      expect(listRegion()!.textContent).toContain('일부 시간의 데이터가 바뀌었습니다.');
      const announced = accessibleLiveNodes().filter(node => node.textContent?.includes('일부 시간의 데이터가 바뀌었습니다.'));
      expect(announced).toHaveLength(1);
    });
  });

  it('announces wafer refusal once when timeline, Highlight window and list are all open (C10)', async () => {
    mockDesktopViewport();
    const base = makeFixture({ refuseLinks: true });
    load(base, { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    await openPanel('막대 목록');
    const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
    act(() => { trigger!.click(); });
    await wait(() => {
      expect(listRegion()!.textContent).toContain('wafer를 볼 권한 없음');
      const floating = host.querySelector<HTMLElement>('[data-floating-window]');
      expect(floating?.textContent).toContain('wafer를 볼 권한 없음');
    });

    const announced = accessibleLiveNodes().filter(node => node.textContent?.includes('wafer를 볼 권한 없음'));
    expect(announced).toHaveLength(1);
    expect(announced[0]?.getAttribute('role')).toBe('status');
  });

  /** How often a reader hears the sentence: every occurrence in every live region that is not hidden. */
  const heard = (text: string) => accessibleLiveNodes().reduce((sum, node) => sum + (node.textContent ?? '').split(text).length - 1, 0);
  const CHANGED = '일부 시간의 데이터가 바뀌었습니다.';
  const VISITS_FAILED = 'wafer 방문 목록을 읽지 못했습니다.';
  type Reply = MenuQueryResponse<unknown>;
  /** Holds the queries that `match` names until `reply` is called. */
  function held(base: PlatformAdapter['menuQuery'], match: (req: Parameters<PlatformAdapter['menuQuery']>[0]) => boolean) {
    const waiting: ((value: Reply) => void)[] = [];
    const query: PlatformAdapter['menuQuery'] = req => match(req)
      ? new Promise<Reply>(resolve => { waiting.push(resolve); }) as ReturnType<PlatformAdapter['menuQuery']>
      : base(req);
    return { query, waiting, reply: (value: Reply) => act(async () => { waiting.splice(0).forEach(resolve => resolve(value)); }) };
  }
  const windowOf = (req: Parameters<PlatformAdapter['menuQuery']>[0]) => (req.params as MccBarsParams).from;

  it('says once that data changed when bars and links change behind a maximized list (C10)', async () => {
    mockDesktopViewport();
    const changed = { ...answer('error', null), message: 'chunk_version_changed' };
    const hold = held(makeFixture(), req => (req.endpoint === 'mcc.bars' && windowOf(req) === FROM)
      || (req.endpoint === 'mcc.waferLinks' && windowOf(req) === NEXT_TO));
    load(hold.query, { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    await openPanel('막대 목록');
    await wait(() => { expect(hold.waiting.length).toBeGreaterThanOrEqual(2); });
    act(() => { host.querySelector<HTMLButtonElement>('button[aria-label="막대 목록 최대화"]')!.click(); });
    await wait(() => { expect(host.querySelector('[data-dock-panel="timeline"]')?.getAttribute('aria-hidden')).toBe('true'); });
    expect(heard(CHANGED)).toBe(0);

    await hold.reply(changed);
    await wait(() => { expect(listRegion()!.textContent).toContain(CHANGED); });
    expect(heard(CHANGED)).toBe(1);
  });

  /** Adds a Lot line in the Highlight window and turns it off there. */
  async function addLineAndTurnItOff() {
    act(() => { host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]')!.click(); });
    await wait(() => { expect(host.querySelector('input[role="combobox"]')).toBeTruthy(); });
    const search = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'L-SYN-1');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    const eye = () => host.querySelector<HTMLButtonElement>('[data-floating-window] button[aria-label*="끄기"]:not([aria-label*="전체"])');
    await wait(() => { expect(eye()).toBeTruthy(); });
    act(() => { eye()!.click(); });
  }
  const closeHighlight = async () => {
    act(() => { host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]')!.click(); });
    await wait(() => { expect(host.querySelector('[data-floating-window]')).toBeNull(); });
  };

  it.each(['wafer rows', 'Module rows with the list', 'Module rows behind a maximized scatter'] as const)('says a refusal once when the asked line is off: %s (C10)', async where => {
    mockDesktopViewport();
    const hold = held(makeFixture(), req => req.endpoint === 'mcc.waferLinks');
    load(hold.query);
    await waitPlotReady();
    if (where === 'wafer rows') act(() => { setPageRef({ basis: 'wafer' }); });
    if (where === 'Module rows with the list') await openPanel('막대 목록');
    if (where === 'Module rows behind a maximized scatter') {
      // A chosen bar keeps the read of its links wanted after the line is off.
      act(() => { plot()!.focus(); });
      for (const key of ['ArrowRight', 'Enter']) act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
    }
    await addLineAndTurnItOff();
    if (where !== 'wafer rows') await closeHighlight();
    if (where === 'Module rows behind a maximized scatter') {
      await openPanel('산점도');
      act(() => { host.querySelector<HTMLButtonElement>('button[aria-label="산점도 최대화"]')!.click(); });
      await wait(() => { expect(host.querySelector('[data-dock-panel="timeline"]')?.getAttribute('aria-hidden')).toBe('true'); });
    }
    await wait(() => { expect(hold.waiting.length).toBeGreaterThan(0); });
    expect(heard('wafer를 볼 권한 없음')).toBe(0);

    await hold.reply(answer('forbidden', null));
    await wait(() => { expect(host.textContent).toContain('wafer를 볼 권한 없음 · 꺼짐'); });
    expect(heard('wafer를 볼 권한 없음')).toBe(1);
  });

  it('keeps the node of a standing cause when another one arrives, in a region that is not atomic (C10)', async () => {
    mockDesktopViewport();
    const hold = held(makeFixture(), req => req.endpoint === 'mcc.waferLinks');
    const base = hold.query;
    load(req => req.endpoint === 'mcc.waferVisits' ? Promise.resolve(answer('error', null)) as ReturnType<typeof base> : base(req));
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    await wait(() => { expect(heard(VISITS_FAILED)).toBe(1); expect(hold.waiting.length).toBeGreaterThan(0); });
    const node = [...host.querySelectorAll('[role="status"][aria-atomic="false"] > *')].find(item => item.textContent === VISITS_FAILED);
    expect(node).toBeTruthy();
    await hold.reply(answer('error', null));
    await wait(() => { expect(heard('wafer 연결을 읽지 못함')).toBe(1); });
    expect(node!.isConnected).toBe(true);
    expect(heard(VISITS_FAILED)).toBe(1);
  });

  it('says each cause once when visits and the links of another window fail (C10)', async () => {
    mockDesktopViewport();
    const base = makeFixture();
    load(async req => (req.endpoint === 'mcc.waferVisits' || (req.endpoint === 'mcc.waferLinks' && windowOf(req) === FROM))
      ? answer('error', null) : base(req), { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    await openPanel('막대 목록');
    await wait(() => {
      expect(listRegion()!.textContent).toContain(VISITS_FAILED);
      expect(heard('wafer 연결을 읽지 못함')).toBe(1);
    });
    expect(heard(VISITS_FAILED)).toBe(1);
  });

  it('does not say a standing cause again when another surface starts to show it (C10)', async () => {
    mockDesktopViewport();
    const base = makeFixture();
    load(async req => req.endpoint !== 'mcc.waferLinks' ? base(req)
      : windowOf(req) === FROM ? answer('error', null)
        : windowOf(req) === NEXT_TO ? { ...answer('error', null), message: 'chunk_version_changed' } : base(req));
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => { expect(heard('wafer 연결을 읽지 못함')).toBe(1); expect(heard(CHANGED)).toBe(1); });
    const added: string[] = [];
    const observer = new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => added.push(node.textContent ?? ''))));
    const region = host.querySelector('.sr-only[role="status"][aria-atomic="false"]')!;
    observer.observe(region, { childList: true, subtree: true });
    const timelineNotices = () => host.querySelector('[data-dock-panel="timeline"]')!.textContent!.split(CHANGED).length - 1;
    expect(timelineNotices()).toBe(0);

    act(() => { plot()!.focus(); });
    for (const key of ['ArrowRight', 'Enter']) act(() => { plot()!.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true })); });
    const menu = () => [...host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')].find(el => el.textContent?.trim() === '강조');
    await wait(() => { expect(menu()).toBeTruthy(); });
    act(() => { menu()!.click(); });
    await wait(() => { expect(timelineNotices()).toBe(1); });
    observer.disconnect();
    expect(added).toEqual([]);
    // The open menu hides the rest of the page, so the region is read directly.
    expect(region.textContent!.split(CHANGED)).toHaveLength(2);
  });

  it('says a wafer failure while the bars still load, in the region that stays (C10)', async () => {
    mockDesktopViewport();
    const bars = held(makeFixture(), req => req.endpoint === 'mcc.bars');
    const links = held(bars.query, req => req.endpoint === 'mcc.waferLinks');
    load(links.query);
    act(() => { setPageRef({ basis: 'wafer' }); });
    await wait(() => { expect(links.waiting.length).toBeGreaterThan(0); expect(bars.waiting.length).toBeGreaterThan(0); });
    await links.reply(answer('error', null));
    await wait(() => { expect(heard('wafer 연결을 읽지 못함')).toBe(1); });
    const region = accessibleLiveNodes().find(node => node.textContent?.includes('wafer 연결을 읽지 못함'))!;

    await bars.reply(answer('error', null));
    await wait(() => { expect(host.querySelector('[data-dock-panel="timeline"]')).toBeTruthy(); });
    expect(region.isConnected).toBe(true);
    expect(heard('wafer 연결을 읽지 못함')).toBe(1);
  });

  it('renders a list row with length 119,600 ms as 119.6초', async () => {
    const base = makeFixture();
    load(async req => {
      if (req.endpoint === 'mcc.summary') {
        const res = await base(req);
        const rows = (res.data as MccSummaryRow[]).map(row =>
          row.from === NEXT_TO && row.moduleId === 'pm1' ? { ...row, busyMs: 119_600 + 5_000 } : row);
        return { ...res, data: rows };
      }
      if (req.endpoint === 'mcc.bars' && windowOf(req) === NEXT_TO) {
        const start0 = wallClockEpochMs(NEXT_TO)! + LATER + 60_000;
        const rows: MccBarRow[] = [
          { ...modPM1, type: 'bar', id: 'b-1-0', start: start0, end: start0 + 119_600 },
          { ...modVTM, type: 'bar', id: 'b-1-1', start: start0 + 60_000, end: start0 + 62_000 },
          { ...modPM1, type: 'bar', id: 'b-1-2', start: start0 + 120_000, end: start0 + 125_000 },
        ];
        return good(packColumnarRows(rows, { dictionary: MCC_BARS_DICTIONARY }));
      }
      return base(req);
    }, { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => {
      expect(listRegion()!.querySelector('[role="row"][data-row-id="b-1-0"] [data-column="length"]')?.textContent).toBe('119.6초');
    });
  });

  it('shows wafer failure notices without a retry button on timeline, list and Highlight window when retryable is false', async () => {
    mockDesktopViewport();
    const base = makeFixture();
    const finalError = { ...answer('error', null), recovery: { retryable: false } };
    load(async req => (req.endpoint === 'mcc.waferLinks' || req.endpoint === 'mcc.waferVisits') ? finalError : base(req), { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    await openPanel('막대 목록');
    act(() => { host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]')!.click(); });

    const timeline = () => host.querySelector<HTMLElement>('[data-dock-panel="timeline"]')!;
    const floating = () => host.querySelector<HTMLElement>('[data-floating-window]')!;
    await wait(() => {
      expect(timeline().textContent).toContain(VISITS_FAILED);
      expect(timeline().textContent).toContain('wafer 연결을 읽지 못함');
      expect(listRegion()!.textContent).toContain(VISITS_FAILED);
      expect(listRegion()!.textContent).toContain('wafer 연결을 읽지 못함');
      expect(floating().textContent).toContain(VISITS_FAILED);
    });
    const retryButtons = (el: HTMLElement) => [...el.querySelectorAll('button')].filter(b => b.textContent?.trim() === '다시 읽기');
    expect(retryButtons(timeline())).toEqual([]);
    expect(retryButtons(listRegion()!)).toEqual([]);
    expect(retryButtons(floating())).toEqual([]);
  });

  it('shows the link failure notice without a retry button in the Highlight window when a wafer line is on and links fail permanently', async () => {
    mockDesktopViewport();
    const base = makeFixture();
    const finalError = { ...answer('error', null), recovery: { retryable: false } };
    load(async req => req.endpoint === 'mcc.waferLinks' ? finalError : base(req), { range: SETTLED_RANGE });
    await waitPlotReady();
    act(() => { host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]')!.click(); });
    await wait(() => { expect(host.querySelector('input[role="combobox"]')).toBeTruthy(); });
    const search = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'L-SYN-1');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });

    const floating = () => host.querySelector<HTMLElement>('[data-floating-window]')!;
    await wait(() => { expect(floating().textContent).toContain('wafer 연결을 읽지 못함'); });
    const retryButtons = [...floating().querySelectorAll('button')].filter(b => b.textContent?.trim() === '다시 읽기');
    expect(retryButtons).toEqual([]);
  });

  it.each([
    ['final', { ...answer('error', null), recovery: { retryable: false } }, 1],
    ['retryable', answer('error', null), 2],
  ] as const)('sends %s visit failure requests correctly when Highlight opens and reopens', async (_kind, replyVisits, expectedCount) => {
    mockDesktopViewport();
    const base = makeFixture();
    let visitRequests = 0;
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') {
        visitRequests += 1;
        return replyVisits;
      }
      return base(req);
    }, { range: SETTLED_RANGE });
    await waitPlotReady();
    // The list keeps the read in demand, so only the window's own Retry can ask again.
    await openPanel('막대 목록');
    await wait(() => { expect(listRegion()!.textContent).toContain(VISITS_FAILED); });
    expect(visitRequests).toBe(1);

    const floating = () => host.querySelector<HTMLElement>('[data-floating-window]')!;
    act(() => { host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]')!.click(); });
    await wait(() => { expect(visitRequests).toBe(expectedCount); });
    await wait(() => { expect(floating().textContent).toContain(VISITS_FAILED); });

    await closeHighlight();
    act(() => { host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]')!.click(); });
    await wait(() => { expect(visitRequests).toBe(expectedCount * 2 - 1); });
    await wait(() => { expect(floating().textContent).toContain(VISITS_FAILED); });
  });

  it('shows the list cell failure at once when wafer links fail while visits are still reading', async () => {
    mockDesktopViewport();
    const base = makeFixture();
    const holdVisits = held(base, req => req.endpoint === 'mcc.waferVisits');
    load(async req => req.endpoint === 'mcc.waferLinks' ? answer('error', null) : holdVisits.query(req), { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => {
      const waferCell = listRegion()!.querySelector('[role="row"][data-row-id="b-1-0"] [data-column="wafer"]')?.textContent;
      expect(waferCell).toBe('읽지 못함');
    });
    expect(holdVisits.waiting.length).toBeGreaterThan(0);
  });

  it('shows the list cell failure at once when the visit list fails while wafer links are still reading', async () => {
    mockDesktopViewport();
    const base = makeFixture();
    const holdLinks = held(base, req => req.endpoint === 'mcc.waferLinks');
    load(async req => req.endpoint === 'mcc.waferVisits' ? answer('error', null) : holdLinks.query(req), { range: SETTLED_RANGE });
    await waitPlotReady();
    await openPanel('막대 목록');
    await wait(() => {
      const waferCell = listRegion()!.querySelector('[role="row"][data-row-id="b-1-0"] [data-column="wafer"]')?.textContent;
      expect(waferCell).toBe('읽지 못함');
    });
    expect(holdLinks.waiting.length).toBeGreaterThan(0);
  });

  it('asks only for the retryable link window when a final window fails alongside it', async () => {
    mockDesktopViewport();
    const base = makeFixture();
    const asked: string[] = [];
    const finalError = { ...answer('error', null), recovery: { retryable: false } };
    load(async req => {
      if (req.endpoint === 'mcc.waferLinks') {
        const from = windowOf(req);
        asked.push(from);
        return from === FROM ? finalError : answer('error', null);
      }
      return base(req);
    });
    await waitPlotReady();
    act(() => { setPageRef({ basis: 'wafer' }); });
    const retryButton = () => [...host.querySelectorAll<HTMLButtonElement>('[data-dock-panel="timeline"] button')]
      .find(b => b.textContent?.trim() === '다시 읽기');
    await wait(() => { expect(retryButton()).toBeTruthy(); });

    asked.length = 0;
    act(() => { retryButton()!.click(); });
    await wait(() => { expect(asked).toEqual([NEXT_TO]); });
    expect(asked).not.toContain(FROM);
  });
});
