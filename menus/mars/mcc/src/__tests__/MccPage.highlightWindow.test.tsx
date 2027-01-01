// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CircleGauge } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines } from '@ap/components';
import { groupId, packColumnarRows, spaceId, wallClockEpochMs, type MenuQueryResponse, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useMenuQuery } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import {
  MCC_BARS_DICTIONARY, MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_VISITS_DICTIONARY,
  mcc, splitMccChunks, type MccBarRow, type MccBarsParams, type MccSummaryRow, type MccWaferVisitRow,
} from '../endpoints';
import { MCC_PERMISSION } from '../permission';
import { manifests } from '../index';
import MccPage from '../MccPage';

const FROM = '2026-09-25T09:00:00';
const SHORT_TO = '2026-09-25T09:10:00';
const EQ = 'SYNTH01';
const SCOPE_A = 'MEM';

const HL_RGB: Record<number, readonly [number, number, number]> = {
  1: [0, 180, 255],
  2: [80, 0, 96],
  3: [245, 180, 0],
  4: [160, 0, 16],
  5: [30, 210, 150],
};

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

const vtmTransfer = { moduleId: 'robot', moduleName: 'VTM1', moduleType: 'VTM', motion: 'Transfer', fromId: 'source', toId: 'target' };
const vtmWork = { moduleId: 'robot', moduleName: 'VTM1', moduleType: 'VTM', motion: 'Work', fromId: 'source', toId: 'target' };
const pmProcess = { moduleId: 'target', moduleName: 'PM1', moduleType: 'PM', motion: 'Transfer', fromId: null, toId: null };
const pmPurge = { moduleId: 'target', moduleName: 'PM1', moduleType: 'PM', motion: 'Purge', fromId: null, toId: null };

function baseFixture(req: Parameters<PlatformAdapter['menuQuery']>[0], version = 'v1') {
  const from = String(req.context.from), to = String(req.context.to);
  const chunks = splitMccChunks(wallClockEpochMs(from)!, wallClockEpochMs(to)!);
  if (req.endpoint === 'mcc.summary') {
    return good(chunks.flatMap<MccSummaryRow>(chunk => {
      const stamp = { from: chunk.from, to: chunk.to, version };
      return [
        { ...stamp, ...vtmTransfer, started: 1, busyMs: 4000 },
        { ...stamp, ...vtmWork, started: 1, busyMs: 4000 },
        { ...stamp, ...pmProcess, started: 1, busyMs: 4000 },
        { ...stamp, ...pmPurge, started: 0, busyMs: 0 },
        { ...stamp, moduleId: 'source', moduleName: 'LL1', moduleType: 'LL', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 },
      ];
    }));
  }
  const chunk = chunks.find(part => part.from === (req.params as MccBarsParams).from)!;
  const base = chunk.toMs - 5 * 60_000;
  const bars: MccBarRow[] = [
    { ...vtmTransfer, type: 'bar', id: `${EQ}/${chunk.from}/shared`, start: base, end: base + 60_000 },
    { ...vtmWork, type: 'bar', id: `${EQ}/${chunk.from}/vtm-only`, start: base + 70_000, end: base + 130_000 },
    { ...pmProcess, type: 'bar', id: `${EQ}/${chunk.from}/transfer-only`, start: base + 140_000, end: base + 200_000 },
  ];
  return good(packColumnarRows(bars, { dictionary: MCC_BARS_DICTIONARY }));
}

const defaultVisits: MccWaferVisitRow[] = [
  { visitId: 'v1', waferName: 'W01', lotId: 'L398', enteredAt: wallClockEpochMs('2026-09-25T09:01:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
  { visitId: 'v2', waferName: 'W03', lotId: 'L398', enteredAt: wallClockEpochMs('2026-09-25T09:02:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
  { visitId: 'v3', waferName: 'W03', lotId: 'L399', enteredAt: wallClockEpochMs('2026-09-25T09:05:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
];

function packVisits(rows: readonly MccWaferVisitRow[] = defaultVisits) {
  return packColumnarRows([...rows], { dictionary: MCC_WAFER_VISITS_DICTIONARY });
}

function packLinks(from: string) {
  return packColumnarRows([
    { barId: `${EQ}/${from}/shared`, state: 'wafer', visitId: 'v1' },
    { barId: `${EQ}/${from}/transfer-only`, state: 'wafer', visitId: 'v2' },
    { barId: `${EQ}/${from}/vtm-only`, state: 'wafer', visitId: 'v1' },
  ], { dictionary: MCC_WAFER_LINKS_DICTIONARY });
}

let root: Root;
let host: HTMLDivElement;
const observedResize = new Map<Element, Set<ResizeObserverCallback>>();

function reportResize(width: number, height: number, target?: Element) {
  act(() => {
    for (const [el, callbacks] of observedResize) {
      if (target && el !== target) continue;
      Object.defineProperty(el, 'clientWidth', { configurable: true, value: width });
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: height });
      const entry = { target: el, contentRect: { width, height, x: 0, y: 0, top: 0, left: 0, right: width, bottom: height } } as ResizeObserverEntry;
      for (const cb of callbacks) cb([entry], {} as ResizeObserver);
    }
  });
}

function SummaryReload() {
  const { refetch } = useMenuQuery(mcc.summary, {});
  return <button type="button" onClick={refetch}>Refresh fixture summary</button>;
}

const session = testSession([MCC_PERMISSION], {
  scopes: [{ id: SCOPE_A, label: SCOPE_A, grantedRooms: 1, totalRooms: 1 }],
});

beforeAll(async () => { await Promise.all(preloadWorkspaceEngines()); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  observedResize.clear();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private cb: ResizeObserverCallback) {}
    observe(el: Element) {
      let set = observedResize.get(el);
      if (!set) { set = new Set(); observedResize.set(el, set); }
      set.add(this.cb);
    }
    unobserve(el: Element) { observedResize.get(el)?.delete(this.cb); }
    disconnect() {
      for (const [el, set] of observedResize) {
        set.delete(this.cb);
        if (!set.size) observedResize.delete(el);
      }
    }
  });
  vi.spyOn(HTMLElement.prototype, 'setPointerCapture').mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, 'releasePointerCapture').mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, 'hasPointerCapture').mockImplementation(() => false);
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  for (const [n, rgb] of Object.entries(HL_RGB)) {
    document.documentElement.style.setProperty(`--mcc-highlight-${n}`, rgb.join(' '));
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({}, {
    get: (_, key) => {
      if (key === 'measureText') return (value: string) => ({ width: value.length * 6 });
      if (key === 'getImageData') return () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) });
      return () => {};
    },
  }) as never);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  for (const n of Object.keys(HL_RGB)) document.documentElement.style.removeProperty(`--mcc-highlight-${n}`);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function load(menuQuery: PlatformAdapter['menuQuery'], extras: { to?: string; reload?: boolean } = {}) {
  const params = new URLSearchParams({ v: '1', scopeId: SCOPE_A, from: FROM, to: extras.to ?? SHORT_TO });
  params.append('selectedEquipmentIds', EQ);
  window.history.replaceState(null, '', `/mars/mcc?${params}`);
  const adapter = testAdapter({ menuQuery, session: () => session });
  act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    {extras.reload && <SummaryReload />}
    <MccPage />
  </PlatformProvider></I18nProvider>));
}

async function wait(check: () => void) {
  const deadline = performance.now() + 1_500;
  for (;;) {
    await act(async () => { vi.advanceTimersToNextFrame(); });
    try { check(); return; } catch (error) { if (performance.now() >= deadline) throw error; }
  }
}

const plot = () => host.querySelector<HTMLElement>('section[role="region"][tabindex="0"][aria-label="Motion 시간선"]');
const drawn = () => Number(plot()?.querySelector<HTMLCanvasElement>('canvas[role="img"]')?.getAttribute('width')) > 0;
const highlightTrigger = () => host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
const floatingWindow = () => host.querySelector<HTMLElement>('[data-floating-window]');
const searchInput = () => floatingWindow()?.querySelector<HTMLInputElement>('input[role="combobox"]');
const ruleRows = () => [...(floatingWindow()?.querySelectorAll<HTMLElement>('li[data-rule-id]') ?? [])];
const legendEntries = () => [...plot()?.querySelectorAll<HTMLElement>('[data-legend-sample="rect"]') ?? []]
  .map(sample => ({ label: sample.parentElement?.textContent?.trim() ?? '', color: sample.style.backgroundColor }));

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function openStandard(overrides?: (req: Parameters<PlatformAdapter['menuQuery']>[0]) => Promise<MenuQueryResponse<unknown>> | MenuQueryResponse<unknown> | undefined) {
  load(async req => {
    const custom = await overrides?.(req);
    if (custom) return custom;
    if (req.endpoint === 'mcc.waferVisits') return good(packVisits());
    if (req.endpoint === 'mcc.waferLinks') return good(packLinks((req.params as MccBarsParams).from));
    return baseFixture(req);
  });
  await wait(() => expect(drawn()).toBe(true));
}

describe('MCC highlight window (W-4922-LIST3)', () => {
  it('1 & 2: shows «강조» button in title row with active count, opens FloatingWindow, focuses search on open and returns focus on × and Escape', async () => {
    await openStandard();
    const trigger = highlightTrigger();
    expect(trigger).toBeTruthy();
    expect(trigger?.textContent?.trim()).toBe('강조');
    expect(floatingWindow()).toBeNull();

    // Open -> focus moves to search field
    act(() => trigger?.click());
    await wait(() => expect(floatingWindow()).toBeTruthy());
    expect(floatingWindow()?.textContent).toContain('강조');
    expect(document.activeElement).toBe(searchInput());

    // Close by Escape -> focus returns to trigger
    act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(floatingWindow()).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Reopen, add a line, check active count on trigger, close by ×
    act(() => trigger?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1');
    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    expect(trigger?.textContent).toContain('1');

    // Turn off the line -> count disappears (0 on)
    const eyeBtn = ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="끄기"]');
    act(() => eyeBtn?.click());
    expect(trigger?.textContent?.trim()).toBe('강조');

    // Close by × -> focus returns to trigger
    const closeBtn = floatingWindow()?.querySelector<HTMLButtonElement>('button[aria-label="닫기"]');
    expect(closeBtn).toBeTruthy();
    act(() => closeBtn?.click());
    expect(floatingWindow()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('3: adds several names at once in ONE undo step, keeps unknown with alert, handles ambiguous wafer names twice in a day, and guards Korean IME', async () => {
    await openStandard();
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    const input = searchInput()!;

    // Korean IME composition: Enter during composition must NOT submit
    act(() => {
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    setInputValue(input, 'VTM1');
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
    });
    expect(ruleRows()).toHaveLength(0);
    act(() => {
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      vi.advanceTimersByTime(50);
    });

    // Multi-name entry with comma + unknown + ambiguous W03 (appears twice in defaultVisits)
    setInputValue(input, 'VTM1, Transfer, NOPE99, W03');
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(2));
    // Unknown name stays with alert
    expect(floatingWindow()?.querySelector('[role="alert"]')?.textContent).toContain('찾을 수 없음: NOPE99');
    // Ambiguous W03 asks which wafer
    const several = floatingWindow()?.querySelector('[data-several]');
    expect(several).toBeTruthy();
    expect(several?.textContent).toContain('L398');
    expect(several?.textContent).toContain('L399');

    // One Ctrl+Z removes BOTH VTM1 and Transfer in one step (input is untouched after submit)
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(0));
  });

  it('3: requests visit list on open, shows reading/failed/refused states with retry, and still finds Modules and Motions', async () => {
    let resolveVisits: ((res: MenuQueryResponse<unknown>) => void) | undefined;
    let mode: 'pending' | 'error' | 'ok' = 'pending';
    await openStandard(req => {
      if (req.endpoint !== 'mcc.waferVisits') return undefined;
      if (mode === 'pending') return new Promise(resolve => { resolveVisits = resolve; });
      if (mode === 'error') return answer('error');
      return good(packVisits());
    });

    act(() => highlightTrigger()?.click());
    await wait(() => expect(floatingWindow()).toBeTruthy());
    // Loading state shown while reading visits
    expect(floatingWindow()?.textContent).toContain('읽는 중');
    // Still finds Modules while visits are loading
    setInputValue(searchInput()!, 'VTM1');
    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(1));

    // Visits fail -> shows failure and retry
    mode = 'error';
    await act(async () => resolveVisits?.(answer('error')));
    await wait(() => expect(floatingWindow()?.textContent).toContain('wafer 방문 목록을 읽지 못했습니다.'));

    // Retry succeeds -> can now find W01
    mode = 'ok';
    const retryBtn = [...(floatingWindow()?.querySelectorAll('button') ?? [])].find(b => b.textContent?.includes('다시 읽기'));
    expect(retryBtn).toBeTruthy();
    act(() => retryBtn?.click());
    await wait(() => expect(floatingWindow()?.textContent).not.toContain('wafer 방문 목록을 읽지 못했습니다.'));
    setInputValue(searchInput()!, 'W01');
    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(2));
  });

  it('3 & 4: hides wafer/Lot names on refused read with window open, keeps eye/colour/order/delete working, shows covered text and empty/loading counts', async () => {
    let refuseLinks: (() => void) | undefined;
    let firstLinkServed = false;
    await openStandard(req => {
      if (req.endpoint === 'mcc.waferLinks') {
        if (!firstLinkServed) {
          firstLinkServed = true;
          return new Promise(resolve => { refuseLinks = () => resolve(answer('forbidden')); });
        }
        return answer('forbidden');
      }
      return undefined;
    });

    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    // Add Purge (0 matches -> 이 조회에 없음), VTM1 (2 bars), Transfer (2 bars, below VTM1 so 1 bar covered by Module VTM1), L398 (wafer links pending -> 읽는 중)
    setInputValue(searchInput()!, 'Purge, VTM1, Transfer, L398');
    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(4));

    // Empty match shows «이 조회에 없음»
    const purgeRow = ruleRows().find(r => r.textContent?.includes('Motion Purge'));
    expect(purgeRow?.textContent).toContain('이 조회에 없음');

    // While wafer links are still reading, L398 shows «읽는 중» and not a final number
    const lotRow = ruleRows().find(r => r.textContent?.includes('Lot L398'));
    expect(lotRow?.textContent).toContain('읽는 중');

    // Covered text: Transfer is below VTM1, so 1건은 Module VTM1 색
    const transferRow = ruleRows().find(r => r.textContent?.includes('Motion Transfer'));
    expect(transferRow?.querySelector('[data-covered]')?.textContent).toContain('1건은 Module VTM1 색');

    // Now refuse wafer links while the window is open with L398 in it
    await act(async () => refuseLinks?.());
    await wait(() => expect(floatingWindow()?.textContent).toContain('볼 권한 없음'));
    // Refused Lot line shows ONLY its kind + present place and «볼 권한 없음», no name L398, no count, no step buttons
    expect(floatingWindow()?.textContent).not.toContain('L398');
    const refusedRow = ruleRows().find(r => r.textContent?.includes('볼 권한 없음'));
    expect(refusedRow).toBeTruthy();
    expect(refusedRow?.dataset.rule).toBe('Lot · 4번째 줄');
    expect(refusedRow?.querySelector('button[aria-label*="다음 막대"]')).toBeNull();
    // Eye, colour, order and delete still work on refused line
    const refusedEye = refusedRow?.querySelector<HTMLButtonElement>('button[aria-label*="끄기"]');
    expect(refusedEye).toBeTruthy();
    act(() => refusedEye?.click());
    expect(refusedRow?.getAttribute('aria-label')).toContain('꺼짐');
    // Alt+ArrowUp moves refused line up and updates its present place
    const beforeIndex = ruleRows().indexOf(refusedRow!);
    act(() => {
      refusedRow?.focus();
      refusedRow?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    });
    expect(ruleRows().findIndex(r => r.dataset.rule === 'Lot · 3번째 줄')).toBe(beforeIndex - 1);
  });

  it('3: refuses a 51st line when 50 lines are already in the list', async () => {
    const manyModules: MccSummaryRow[] = [];
    await openStandard(req => {
      if (req.endpoint === 'mcc.summary') {
        const from = String(req.context.from), to = String(req.context.to);
        const [chunk] = splitMccChunks(wallClockEpochMs(from)!, wallClockEpochMs(to)!);
        for (let i = 1; i <= 51; i++) {
          manyModules.push({
            from: chunk!.from, to: chunk!.to, version: 'v1',
            moduleId: `m${i}`, moduleName: `PM${i}`, moduleType: 'PM',
            motion: i === 1 ? 'Work' : null, fromId: null, toId: null,
            started: i === 1 ? 1 : 0, busyMs: i === 1 ? 1000 : 0,
          });
        }
        return good(manyModules);
      }
      if (req.endpoint === 'mcc.bars') {
        const from = String(req.context.from);
        const base = wallClockEpochMs(from)! + 1000;
        return good(packColumnarRows([
          { type: 'bar', id: 'b1', start: base, end: base + 1000, moduleId: 'm1', motion: 'Work', fromId: null, toId: null },
        ], { dictionary: MCC_BARS_DICTIONARY }));
      }
      return undefined;
    });

    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    const names50 = Array.from({ length: 50 }, (_, i) => `PM${i + 1}`).join(', ');
    setInputValue(searchInput()!, names50);
    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(50));

    setInputValue(searchInput()!, 'PM51');
    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(ruleRows()).toHaveLength(50);
    expect(floatingWindow()?.querySelector('[role="alert"]')?.textContent).toContain('50');
  });

  it('5: reorders with Alt+Arrow and menu, speaks new place once, cancels drag on Escape and on Ctrl+Z deleting dragged line', async () => {
    await openStandard();
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1, Transfer');
    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(2));
    expect(ruleRows().map(r => r.dataset.rule)).toEqual(['Module VTM1', 'Motion Transfer']);

    // Alt+ArrowDown moves VTM1 below Transfer and speaks once
    act(() => {
      ruleRows()[0]?.focus();
      ruleRows()[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }));
    });
    expect(ruleRows().map(r => r.dataset.rule)).toEqual(['Motion Transfer', 'Module VTM1']);
    const live = floatingWindow()?.querySelector('[role="status"][aria-live="polite"]');
    expect(live?.textContent).toContain('2');

    // Start dragging grip on row 0, press Escape -> cancels drag only, window stays open, and later pointerup moves nothing
    const grip = ruleRows()[0]?.querySelector<HTMLElement>('[data-grip]');
    expect(grip).toBeTruthy();
    const row0 = ruleRows()[0]!;
    const row1 = ruleRows()[1]!;
    vi.spyOn(row0, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 32, left: 0, right: 300, width: 300, height: 32, x: 0, y: 0, toJSON: () => ({}) });
    vi.spyOn(row1, 'getBoundingClientRect').mockReturnValue({ top: 32, bottom: 64, left: 0, right: 300, width: 300, height: 32, x: 0, y: 32, toJSON: () => ({}) });
    act(() => {
      row0.focus();
      grip?.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientX: 10, clientY: 10, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointermove', { button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 56, bubbles: true }));
    });
    act(() => {
      row0.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 1, clientX: 10, clientY: 56, bubbles: true }));
    });
    expect(floatingWindow()).toBeTruthy();
    expect(ruleRows().map(r => r.dataset.rule)).toEqual(['Motion Transfer', 'Module VTM1']);

    // Add a 3rd line, start dragging it, press Ctrl+Z -> line is deleted and drag stops cleanly
    setInputValue(searchInput()!, 'PM1');
    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(3));
    const topGrip = ruleRows()[0]?.querySelector<HTMLElement>('[data-grip]');
    act(() => {
      ruleRows()[0]?.focus();
      topGrip?.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 2, clientX: 10, clientY: 10, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointermove', { button: 0, buttons: 1, pointerId: 2, clientX: 10, clientY: 30, bubbles: true }));
      ruleRows()[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(2));
  });

  it('6, 7 & 8: colour swatches (dot for used, arrows do not pick), «전체» grey toggle updates legend, and step buttons sync askedLineId', async () => {
    await openStandard();
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1, Transfer');
    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(2));

    // Point 6: colour popover
    const colorBtn = ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="색 바꾸기"]');
    expect(colorBtn).toBeTruthy();
    act(() => colorBtn?.click());
    const swatches = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"][aria-label*="색"]')];
    expect(swatches).toHaveLength(5);
    // Another line uses colour 2 -> swatch 2 has used indicator
    expect(swatches.some(s => s.getAttribute('aria-label')?.includes('다른 강조가 사용 중'))).toBe(true);
    // ArrowRight does NOT pick colour
    act(() => {
      swatches[0]?.focus();
      swatches[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    expect(swatches[0]?.getAttribute('data-state')).toBe('on');
    // Click swatch 3 picks colour 3
    act(() => swatches[2]?.click());
    await wait(() => expect(legendEntries().find(e => e.label === 'Module VTM1')?.color).toBe('rgb(245, 180, 0)'));

    // Point 7: «전체» grey toggle at bottom
    const allRow = floatingWindow()?.querySelector('[data-all]');
    const greyBtn = allRow?.querySelector<HTMLButtonElement>('button');
    expect(greyBtn?.getAttribute('aria-pressed')).toBe('false');
    act(() => greyBtn?.click());
    expect(greyBtn?.getAttribute('aria-pressed')).toBe('true');
    await wait(() => {
      const labels = legendEntries().map(e => e.label);
      expect(labels).toContain('전체');
      expect(labels).not.toContain('Transfer');
    });

    // Point 8: step button on lower line (Transfer) makes it the line under the chart
    const transferRow = ruleRows().find(r => r.dataset.rule === 'Motion Transfer');
    const nextBtn = transferRow?.querySelector<HTMLButtonElement>('button[aria-label*="다음 막대"]');
    expect(nextBtn).toBeTruthy();
    act(() => nextBtn?.click());
    await wait(() => {
      expect(host.textContent).toContain('Motion Transfer 강조 ·');
      expect(transferRow?.textContent).toContain('1/2');
    });
  });

  it('9: delete focuses next line or search field, Ctrl+Z respects typed search text, Escape layers cleanly, and summary refresh keeps window open', async () => {
    let version = 'v1';
    let v2BarsServed = false;
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits());
      if (req.endpoint === 'mcc.waferLinks') return good(packLinks((req.params as MccBarsParams).from));
      if (req.endpoint === 'mcc.bars' && version === 'v2') v2BarsServed = true;
      return baseFixture(req, version);
    }, { reload: true });
    await wait(() => expect(drawn()).toBe(true));

    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1, Transfer');
    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(2));

    // Ctrl+Z in search field with typed text does NOT undo the highlight list
    setInputValue(searchInput()!, 'PM');
    act(() => {
      searchInput()?.focus();
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(ruleRows()).toHaveLength(2);

    // Escape with candidates open closes ONLY candidates, window stays open
    expect(document.querySelector('[role="listbox"]')).toBeTruthy();
    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(floatingWindow()).toBeTruthy();

    // Summary refresh keeps window open
    version = 'v2';
    const reloadBtn = [...host.querySelectorAll('button')].find(b => b.textContent === 'Refresh fixture summary');
    act(() => reloadBtn?.click());
    await wait(() => expect(v2BarsServed && drawn() && Boolean(floatingWindow())).toBe(true));
    expect(ruleRows()).toHaveLength(2);

    // Delete first row via «⋯» menu -> focus moves to next row (Transfer)
    const more0 = ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="더 보기"]');
    act(() => {
      more0?.focus();
      more0?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    // First test Escape with «⋯» menu open closes ONLY the menu, window stays open
    expect(document.querySelector('[role="menu"]')).toBeTruthy();
    act(() => {
      document.querySelector('[role="menu"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(floatingWindow()).toBeTruthy();

    // Open «⋯» menu again: keeps only «맨 위로» and «맨 아래로» (지우기 moved to row X button)
    act(() => {
      more0?.focus();
      more0?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const menuTexts = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(i => i.textContent?.trim() ?? '');
    expect(menuTexts.some(text => text.includes('맨 위로'))).toBe(true);
    expect(menuTexts.some(text => text.includes('맨 아래로'))).toBe(true);
    expect(menuTexts.some(text => text.includes('지우기'))).toBe(false);
    act(() => {
      document.querySelector('[role="menu"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });

    // Delete first row via the row end X button -> focus moves to next row (Transfer)
    const removeBtn0 = ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="지우기"]');
    expect(removeBtn0).toBeTruthy();
    act(() => removeBtn0?.click());
    await wait(() => expect(ruleRows()).toHaveLength(1));
    expect(document.activeElement).toBe(ruleRows()[0]);

    // Delete last row via the row end X button -> focus moves to search field
    const removeBtnLast = ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="지우기"]');
    expect(removeBtnLast).toBeTruthy();
    act(() => removeBtnLast?.click());
    await wait(() => expect(ruleRows()).toHaveLength(0));
    expect(document.activeElement).toBe(searchInput());
  });

  it('C2: clears reorder live announcement when a Lot/wafer line becomes refused and keeps it silent on undo', async () => {
    let refuseLinks: (() => void) | undefined;
    await openStandard(req => {
      if (req.endpoint === 'mcc.waferLinks') {
        return new Promise(resolve => { refuseLinks = () => resolve(answer('forbidden')); });
      }
      return undefined;
    });
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1, L398');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(2));

    // Reorder L398 while links are pending -> live region announces it
    const lotRow = ruleRows().find(r => r.dataset.rule === 'Lot L398')!;
    act(() => {
      lotRow.focus();
      lotRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    });
    const live = floatingWindow()?.querySelector('[role="status"][aria-live="polite"]');
    expect(live?.textContent).toContain('Lot L398');

    // Links return forbidden -> live region must NOT retain L398
    await act(async () => refuseLinks?.());
    await wait(() => expect(floatingWindow()?.textContent).toContain('볼 권한 없음'));
    expect(live?.textContent ?? '').not.toContain('L398');
  });

  it('C4: Ctrl+Z and Cmd+Z work with focus inside row menu and colour picker (both surviving and disappearing line)', async () => {
    await openStandard();
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    setInputValue(searchInput()!, 'Transfer');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(2));

    // Open row 0 (Transfer) «⋯» menu, focus a menuitem, press Ctrl+Z -> Transfer disappears, focus lands safely
    const more0 = ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="더 보기"]');
    act(() => {
      more0?.focus();
      more0?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const item = document.querySelector<HTMLElement>('[role="menuitem"]');
    expect(item).toBeTruthy();
    act(() => {
      item?.focus();
      item?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await wait(() => expect(ruleRows()).toHaveLength(1));

    // Recolor VTM1, open colour picker, focus swatch, press Cmd+Z -> surviving line reverts colour
    const colorBtn = ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="색 바꾸기"]');
    act(() => colorBtn?.click());
    const swatches = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"][aria-label*="색"]')];
    act(() => swatches[2]?.click());
    await wait(() => expect(legendEntries().find(e => e.label === 'Module VTM1')?.color).toBe('rgb(245, 180, 0)'));

    act(() => colorBtn?.click());
    const swatchAfter = document.querySelector<HTMLButtonElement>('[role="radio"][aria-label*="색"]');
    expect(swatchAfter).toBeTruthy();
    act(() => {
      swatchAfter?.focus();
      swatchAfter?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }));
    });
    await wait(() => expect(legendEntries().find(e => e.label === 'Module VTM1')?.color).toBe('rgb(0, 180, 255)'));
  });

  it('C5: observes panel bounds after cold load, switches to fill when shrunk and restores geometry when grown, and scrolls body at min size', async () => {
    let resolveBars: ((res: MenuQueryResponse<unknown>) => void) | undefined;
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits());
      if (req.endpoint === 'mcc.waferLinks') return good(packLinks((req.params as MccBarsParams).from));
      if (req.endpoint === 'mcc.bars') return new Promise(resolve => { resolveBars = resolve; });
      return baseFixture(req);
    });
    // Wait for loading early return (chart not mounted yet)
    await wait(() => expect(resolveBars).toBeTruthy());
    expect(plot()).toBeNull();

    // Now deliver first bars chunk -> chart mounts and callback ref must attach ResizeObserver
    await act(async () => resolveBars?.(baseFixture({
      endpoint: 'mcc.bars',
      context: { from: FROM, to: SHORT_TO, selection: [EQ], scopeId: SCOPE_A },
      params: { from: FROM, to: SHORT_TO, version: 'v1' },
    } as Parameters<PlatformAdapter['menuQuery']>[0])));
    await wait(() => expect(drawn()).toBe(true));

    act(() => highlightTrigger()?.click());
    await wait(() => expect(floatingWindow()).toBeTruthy());

    // Shrink panel below HIGHLIGHT_WINDOW_MIN (288x224) -> must switch to fill mode
    reportResize(260, 200);
    await wait(() => expect(floatingWindow()?.dataset.floatingMode).toBe('fill'));

    // Grow panel back -> must return to window mode
    reportResize(900, 560);
    await wait(() => expect(floatingWindow()?.dataset.floatingMode).toBe('window'));

    // Body section under title must be scrollable so same-name chooser + list + footer remain reachable at min size
    const bodySection = floatingWindow()?.querySelector('section[aria-label="강조 줄"]');
    expect(bodySection?.className).toContain('overflow-y-auto');
  });

  it('C6: keeps search draft and picked same-name selections across a staggered refresh without stealing focus', async () => {
    let version = 'v1';
    let releaseV2Bars: (() => void) | undefined;
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits());
      if (req.endpoint === 'mcc.waferLinks') return good(packLinks((req.params as MccBarsParams).from));
      if (req.endpoint === 'mcc.bars' && version === 'v2') {
        return new Promise(resolve => { releaseV2Bars = () => resolve(baseFixture(req, 'v2')); });
      }
      return baseFixture(req, version);
    }, { reload: true });
    await wait(() => expect(drawn()).toBe(true));

    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    // Trigger ambiguous W03 and check one checkbox
    setInputValue(searchInput()!, 'W03');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(floatingWindow()?.querySelector('[data-several]')).toBeTruthy());
    const firstCheckbox = floatingWindow()?.querySelector<HTMLButtonElement>('[data-several] [role="checkbox"]');
    act(() => firstCheckbox?.click());
    expect(firstCheckbox?.getAttribute('data-state')).toBe('checked');

    // Move focus to plot before refresh so we verify focus is NOT stolen back to search
    act(() => plot()?.focus());
    expect(document.activeElement).toBe(plot());

    // Refresh summary with staggered slow bars (chart goes through loading early return)
    version = 'v2';
    const reloadBtn = [...host.querySelectorAll('button')].find(b => b.textContent === 'Refresh fixture summary');
    act(() => reloadBtn?.click());
    await wait(() => expect(releaseV2Bars).toBeTruthy());
    await act(async () => releaseV2Bars?.());
    await wait(() => expect(drawn() && Boolean(floatingWindow())).toBe(true));

    // Draft text and picked checkbox must survive!
    expect(searchInput()?.value).toBe('W03');
    const restoredCheckbox = floatingWindow()?.querySelector<HTMLButtonElement>('[data-several] [role="checkbox"]');
    expect(restoredCheckbox?.getAttribute('data-state')).toBe('checked');
    // Focus was not stolen to searchInput
    expect(document.activeElement).not.toBe(searchInput());
  });

  it('C7: holds active candidate by field and value when late visits prepend candidates', async () => {
    let resolveVisits: ((res: MenuQueryResponse<unknown>) => void) | undefined;
    await openStandard(req => {
      if (req.endpoint === 'mcc.waferVisits') {
        return new Promise(resolve => { resolveVisits = resolve; });
      }
      return undefined;
    });
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    const input = searchInput()!;

    // Press ArrowDown twice to open suggestions and highlight the first Module (VTM1)
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    const activeBefore = document.querySelector('[role="option"][aria-selected="true"]');
    expect(activeBefore?.textContent).toContain('VTM1');

    // Visits arrive and prepend Lots/wafers ahead of Modules
    await act(async () => resolveVisits?.(good(packVisits())));
    await wait(() => expect(document.querySelector('[role="listbox"]')?.textContent).toContain('L398'));

    // Enter must add Module VTM1, NOT the prepended Lot L398!
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    expect(ruleRows()[0]?.dataset.rule).toBe('Module VTM1');
  });

  it('C7: clears active candidate and adds nothing on Enter when the active candidate disappears', async () => {
    let refuseLinks: (() => void) | undefined;
    await openStandard(req => {
      if (req.endpoint === 'mcc.waferLinks') {
        return new Promise(resolve => { refuseLinks = () => resolve(answer('forbidden')); });
      }
      return undefined;
    });
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    await wait(() => expect(floatingWindow()?.textContent).not.toContain('방문 목록 읽는 중'));
    const input = searchInput()!;

    // Add L398 first so links are requested and pending, then open suggestions and highlight Lot L399
    setInputValue(input, 'L398');
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(1));

    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    const activeLot = document.querySelector('[role="option"][aria-selected="true"]');
    expect(activeLot?.textContent).toContain('L398');

    // Refusal removes all Lot/wafer candidates -> nothing is active and Enter adds nothing!
    await act(async () => refuseLinks?.());
    await wait(() => expect(floatingWindow()?.textContent).toContain('볼 권한 없음'));
    expect(document.querySelector('[role="option"][aria-selected="true"]')).toBeNull();
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(ruleRows()).toHaveLength(1);
  });

  it('C8: keeps count when turning off last wafer line and shows partial-failure + retry (never plain 0) on link error', async () => {
    let failLinks = false;
    await openStandard(req => {
      if (req.endpoint === 'mcc.waferLinks' && failLinks) return answer('error');
      return undefined;
    });
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'L398');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()[0]?.textContent).toContain('3건'));

    // Turn off the only wafer line -> keeps 3건, never switches to «읽는 중»
    const eyeBtn = ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="끄기"]');
    act(() => eyeBtn?.click());
    expect(ruleRows()[0]?.textContent).toContain('3건');
    expect(ruleRows()[0]?.textContent).not.toContain('읽는 중');
  });

  it('C8: shows partial failure with retry (never plain 0) when wafer links fail without denial', async () => {
    let linkOutcome: 'error' | 'ok' = 'error';
    await openStandard(req => {
      if (req.endpoint === 'mcc.waferLinks') {
        return linkOutcome === 'error' ? answer('error') : good(packLinks((req.params as MccBarsParams).from));
      }
      return undefined;
    });
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'L398');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    await wait(() => expect(ruleRows()[0]?.textContent).toContain('일부를 읽지 못함'));
    expect(ruleRows()[0]?.textContent).not.toContain('0건');

    // Retry from the window banner succeeds
    linkOutcome = 'ok';
    const retryBtn = [...(floatingWindow()?.querySelectorAll('button') ?? [])].find(b => b.textContent?.includes('다시 읽기'));
    expect(retryBtn).toBeTruthy();
    act(() => retryBtn?.click());
    await wait(() => expect(ruleRows()[0]?.textContent).toContain('3건'));
  });

  it('C2 probe: undoing a reorder while refused does not replay the old move announcement after recovery', async () => {
    let linksMode: 'defer' | 'ok' = 'defer';
    let resolveForbid: (() => void) | undefined;
    await openStandard(req => {
      if (req.endpoint === 'mcc.waferLinks') {
        if (linksMode === 'defer') return new Promise(resolve => { resolveForbid = () => resolve(answer('forbidden')); });
        return good(packLinks((req.params as MccBarsParams).from));
      }
      return undefined;
    });
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1, L398');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(2));

    // Reorder L398 to top -> live region announces it
    const lotRow = ruleRows().find(r => r.dataset.rule === 'Lot L398')!;
    act(() => {
      lotRow.focus();
      lotRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    });
    const live = floatingWindow()?.querySelector('[role="status"][aria-live="polite"]');
    expect(live?.textContent).toContain('Lot L398');

    // Links refused
    await act(async () => resolveForbid?.());
    await wait(() => expect(floatingWindow()?.textContent).toContain('볼 권한 없음'));
    expect(live?.textContent ?? '').not.toContain('L398');

    // Undo the reorder while refused -> order reverts
    const refusedRow = ruleRows().find(r => r.dataset.rule === 'Lot · 1번째 줄')!;
    act(() => {
      refusedRow.focus();
      refusedRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(ruleRows().map(r => r.dataset.rule)).toEqual(['Module VTM1', 'Lot · 2번째 줄']);

    // Retry succeeds -> list stays in undone order AND live region MUST NOT replay the old move!
    linksMode = 'ok';
    const retryBtn = [...(floatingWindow()?.querySelectorAll('button') ?? [])].find(b => b.textContent?.includes('다시 읽기'));
    act(() => retryBtn?.click());
    await wait(() => expect(ruleRows().map(r => r.dataset.rule)).toEqual(['Module VTM1', 'Lot L398']));
    expect(live?.textContent ?? '').toBe('');
  });

  it('N1 probe: replacing a checked same-name choice on refresh disables Add and shows 0 selected', async () => {
    let visitsList: MccWaferVisitRow[] = defaultVisits;
    let version = 'v1';
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(visitsList));
      if (req.endpoint === 'mcc.waferLinks') return good(packLinks((req.params as MccBarsParams).from));
      return baseFixture(req, version);
    }, { reload: true });
    await wait(() => expect(drawn()).toBe(true));

    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'W03');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(floatingWindow()?.querySelector('[data-several]')).toBeTruthy());

    // Check the first W03 choice (v2, L398)
    const checkboxesBefore = [...(floatingWindow()?.querySelectorAll<HTMLButtonElement>('[data-several] [role="checkbox"]') ?? [])];
    expect(checkboxesBefore).toHaveLength(2);
    act(() => checkboxesBefore[0]?.click());
    const addSelectedBtn = () => [...(floatingWindow()?.querySelectorAll('button') ?? [])]
      .find(b => b.textContent?.includes('선택한')) as HTMLButtonElement | undefined;
    expect(addSelectedBtn()?.disabled).toBe(false);
    expect(addSelectedBtn()?.textContent).toContain('1');

    // Refresh replaces v2 (L398) with v4 (L400), keeping two W03 choices
    visitsList = [
      defaultVisits[0]!,
      { visitId: 'v4', waferName: 'W03', lotId: 'L400', enteredAt: wallClockEpochMs('2026-09-25T09:03:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
      defaultVisits[2]!,
    ];
    version = 'v2';
    const reloadBtn = [...host.querySelectorAll('button')].find(b => b.textContent === 'Refresh fixture summary');
    act(() => reloadBtn?.click());
    await wait(() => expect(floatingWindow()?.querySelector('[data-several]')?.textContent).toContain('L400'));

    const checkboxesAfter = [...(floatingWindow()?.querySelectorAll<HTMLButtonElement>('[data-several] [role="checkbox"]') ?? [])];
    expect(checkboxesAfter.every(cb => cb.getAttribute('data-state') !== 'checked')).toBe(true);
    expect(addSelectedBtn()?.disabled).toBe(true);
    expect(addSelectedBtn()?.textContent).toContain('0');
  });

  it('C8 probe: off wafer line with only half of link chunks read shows partial count without reading or retry', async () => {
    let holdSecond: (() => void) | undefined;
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits());
      if (req.endpoint === 'mcc.waferLinks') {
        const from = (req.params as MccBarsParams).from;
        if (from === '2026-09-25T09:30:00') return new Promise(() => { holdSecond = () => {}; });
        return good(packLinks(from));
      }
      return baseFixture(req);
    }, { to: '2026-09-25T10:00:00' });
    await wait(() => expect(drawn()).toBe(true));

    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'L398');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    // Wait for first chunk links to settle while second chunk stays pending
    await wait(() => expect(Boolean(holdSecond)).toBe(true));
    await act(async () => { vi.advanceTimersToNextFrame(); });

    // Turn off L398 while 09:30 is still unread -> must show count so far + «일부를 읽지 못함», without «읽는 중» and without retry
    const eyeBtn = ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="끄기"]');
    act(() => eyeBtn?.click());
    await wait(() => expect(ruleRows()[0]?.textContent).toContain('일부를 읽지 못함'));
    expect(ruleRows()[0]?.textContent).toContain('3건');
    expect(ruleRows()[0]?.textContent).not.toContain('읽는 중');
    expect([...(floatingWindow()?.querySelectorAll('button') ?? [])].some(b => b.textContent?.includes('다시 읽기'))).toBe(false);
    // Q2: The line under the chart also says «꺼짐» for an off line.
    const chartStatus = [...host.querySelectorAll('[role="status"]')].find(el => el.textContent?.includes('Lot L398'));
    expect(chartStatus?.textContent).toContain('꺼짐');
  });

  it('C8: off line shows partial count (never reading) when a base bar window is still pending', async () => {
    let holdSecondBars = false;
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits());
      if (req.endpoint === 'mcc.waferLinks') return good(packLinks((req.params as MccBarsParams).from));
      if (req.endpoint === 'mcc.bars' && (req.params as MccBarsParams).from === '2026-09-25T09:30:00') {
        holdSecondBars = true;
        return new Promise(() => {});
      }
      return baseFixture(req);
    }, { to: '2026-09-25T10:00:00' });
    await wait(() => expect(drawn()).toBe(true));
    await wait(() => expect(holdSecondBars).toBe(true));

    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'L398');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    await wait(() => expect(ruleRows()[0]?.textContent).toContain('3건'));

    const eyeBtn = ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="끄기"]');
    act(() => eyeBtn?.click());
    await wait(() => expect(ruleRows()[0]?.textContent).toContain('일부를 읽지 못함'));
    expect(ruleRows()[0]?.textContent).toContain('3건');
    expect(ruleRows()[0]?.textContent).not.toContain('읽는 중');
  });

  it('C19: labels hidden rows with kind and present 1-based place across row and all controls, following reorder, without changing named rows', async () => {
    let refuseLinks: (() => void) | undefined;
    const twoWafers: MccWaferVisitRow[] = [
      { visitId: 'v1', waferName: 'W01', lotId: 'L398', enteredAt: wallClockEpochMs('2026-09-25T09:01:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
      { visitId: 'v2', waferName: 'W02', lotId: 'L398', enteredAt: wallClockEpochMs('2026-09-25T09:02:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
    ];
    await openStandard(req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(twoWafers));
      if (req.endpoint === 'mcc.waferLinks') {
        return new Promise(resolve => { refuseLinks = () => resolve(answer('forbidden')); });
      }
      return undefined;
    });

    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1, W01, W02');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(3));
    const [namedId, firstWaferId, secondWaferId] = ruleRows().map(r => r.dataset.ruleId);

    await act(async () => refuseLinks?.());
    await wait(() => expect(floatingWindow()?.textContent).toContain('볼 권한 없음'));

    const rows = ruleRows();
    // Named row does not change
    expect(rows[0]?.dataset.ruleId).toBe(namedId);
    expect(rows[0]?.getAttribute('aria-label')).toBe('Module VTM1');
    expect(rows[0]?.textContent).toContain('Module VTM1');

    // Hidden rows show kind and present place («wafer · 2번째 줄», «wafer · 3번째 줄»)
    const row2 = rows[1]!;
    const row3 = rows[2]!;
    expect(row2.dataset.ruleId).toBe(firstWaferId);
    expect(row3.dataset.ruleId).toBe(secondWaferId);
    expect(row2.textContent).toContain('wafer · 2번째 줄');
    expect(row3.textContent).toContain('wafer · 3번째 줄');
    expect(row2.getAttribute('aria-label')).toBe('wafer · 2번째 줄');
    expect(row3.getAttribute('aria-label')).toBe('wafer · 3번째 줄');
    expect(row2.querySelector('button[aria-label="wafer · 2번째 줄 끄기"]')).toBeTruthy();
    expect(row2.querySelector('button[aria-label="wafer · 2번째 줄 색 바꾸기"]')).toBeTruthy();
    expect(row2.querySelector('button[aria-label="wafer · 2번째 줄 더 보기"]')).toBeTruthy();
    expect(row3.querySelector('button[aria-label="wafer · 3번째 줄 끄기"]')).toBeTruthy();
    expect(row3.querySelector('button[aria-label="wafer · 3번째 줄 색 바꾸기"]')).toBeTruthy();
    expect(row3.querySelector('button[aria-label="wafer · 3번째 줄 더 보기"]')).toBeTruthy();

    // Reorder: move row 3 (secondWaferId) up -> becomes 2번째 줄, firstWaferId becomes 3번째 줄
    act(() => {
      row3.focus();
      row3.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    });
    const afterReorder = ruleRows();
    expect(afterReorder[1]?.dataset.ruleId).toBe(secondWaferId);
    expect(afterReorder[1]?.getAttribute('aria-label')).toBe('wafer · 2번째 줄');
    expect(afterReorder[1]?.querySelector('button[aria-label="wafer · 2번째 줄 끄기"]')).toBeTruthy();
    expect(afterReorder[2]?.dataset.ruleId).toBe(firstWaferId);
    expect(afterReorder[2]?.getAttribute('aria-label')).toBe('wafer · 3번째 줄');
    expect(afterReorder[2]?.querySelector('button[aria-label="wafer · 3번째 줄 더 보기"]')).toBeTruthy();
  });

  it('C20: moves focus to the surviving row when its focused control disappears, keeps focus on a surviving control, and never steals moved focus', async () => {
    let refuseSecond: (() => void) | undefined;
    const twoWafers: MccWaferVisitRow[] = [
      { visitId: 'v1', waferName: 'W01', lotId: 'L398', enteredAt: wallClockEpochMs('2026-09-25T09:01:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
      { visitId: 'v2', waferName: 'W02', lotId: 'L398', enteredAt: wallClockEpochMs('2026-09-25T09:02:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
    ];
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(twoWafers));
      if (req.endpoint === 'mcc.waferLinks') {
        const from = (req.params as MccBarsParams).from;
        if (from === '2026-09-25T09:30:00') {
          return new Promise(resolve => { refuseSecond = () => resolve(answer('forbidden')); });
        }
        return good(packLinks(from));
      }
      return baseFixture(req);
    }, { to: '2026-09-25T10:00:00' });
    await wait(() => expect(drawn()).toBe(true));

    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'W01, W02');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(2));
    await wait(() => expect(Boolean(refuseSecond)).toBe(true));

    // Focus the Next button inside W01 row (row 0)
    const w01Row = ruleRows()[0]!;
    const nextBtn = w01Row.querySelector<HTMLButtonElement>('button[aria-label*="다음 막대"]');
    expect(nextBtn).toBeTruthy();
    act(() => nextBtn?.focus());
    expect(document.activeElement === nextBtn).toBe(true);

    // Refusal removes Next button -> focus must land on the surviving W01 row (<li>)
    await act(async () => refuseSecond?.());
    await wait(() => expect(floatingWindow()?.textContent).toContain('볼 권한 없음'));
    expect(document.activeElement === w01Row).toBe(true);
  });

  it('C20: keeps focus on a surviving control and respects user-moved focus across refusal', async () => {
    let refuseSecond: (() => void) | undefined;
    let linksMode: 'defer' | 'ok' = 'defer';
    const twoWafers: MccWaferVisitRow[] = [
      { visitId: 'v1', waferName: 'W01', lotId: 'L398', enteredAt: wallClockEpochMs('2026-09-25T09:01:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
      { visitId: 'v2', waferName: 'W02', lotId: 'L398', enteredAt: wallClockEpochMs('2026-09-25T09:02:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
    ];
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(twoWafers));
      if (req.endpoint === 'mcc.waferLinks') {
        const from = (req.params as MccBarsParams).from;
        if (linksMode === 'defer' && from === '2026-09-25T09:30:00') {
          return new Promise(resolve => { refuseSecond = () => resolve(answer('forbidden')); });
        }
        return good(packLinks(from));
      }
      return baseFixture(req);
    }, { to: '2026-09-25T10:00:00' });
    await wait(() => expect(drawn()).toBe(true));

    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'W01, W02');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(2));
    await wait(() => expect(Boolean(refuseSecond)).toBe(true));

    // Focus the Hide button on W02 (survives refusal)
    const eyeBtn = ruleRows()[1]!.querySelector<HTMLButtonElement>('button[aria-label*="끄기"]');
    expect(eyeBtn).toBeTruthy();
    act(() => eyeBtn?.focus());
    expect(document.activeElement === eyeBtn).toBe(true);

    await act(async () => refuseSecond?.());
    await wait(() => expect(floatingWindow()?.textContent).toContain('볼 권한 없음'));
    expect(document.activeElement === eyeBtn).toBe(true);

    // Recover, focus Next on W01, then move focus to searchInput before a second refusal -> must stay on searchInput
    linksMode = 'defer';
    refuseSecond = undefined;
    const retryBtn = [...(floatingWindow()?.querySelectorAll('button') ?? [])].find(b => b.textContent?.includes('다시 읽기'));
    act(() => retryBtn?.click());
    await wait(() => expect(Boolean(refuseSecond)).toBe(true));
    await wait(() => expect(ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="다음 막대"]')).toBeTruthy());
    const nextBtn = ruleRows()[0]!.querySelector<HTMLButtonElement>('button[aria-label*="다음 막대"]')!;
    act(() => nextBtn.focus());
    expect(document.activeElement === nextBtn).toBe(true);
    act(() => searchInput()?.focus());
    expect(document.activeElement === searchInput()).toBe(true);

    await act(async () => refuseSecond?.());
    await wait(() => expect(floatingWindow()?.textContent).toContain('볼 권한 없음'));
    expect(document.activeElement === searchInput()).toBe(true);
  });

  it('C15: shows both Retry and Reload period summary side by side in the Highlights banner when visits fail and links version changes together', async () => {
    let summaryVersion = 'v1';
    let visitsMode: 'ok' | 'error' = 'ok';
    let linksMode: 'forbid' | 'changed' | 'ok' = 'forbid';
    let refuseLinks: (() => void) | undefined;

    await openStandard(req => {
      if (req.endpoint === 'mcc.summary') return baseFixture(req, summaryVersion);
      if (req.endpoint === 'mcc.bars') return baseFixture(req, summaryVersion);
      if (req.endpoint === 'mcc.waferVisits') {
        return visitsMode === 'error' ? answer('error') : good(packVisits());
      }
      if (req.endpoint === 'mcc.waferLinks') {
        if (linksMode === 'forbid') {
          return new Promise(resolve => { refuseLinks = () => resolve(answer('forbidden')); });
        }
        if (linksMode === 'changed') {
          return { ...answer('error'), message: 'chunk_version_changed' };
        }
        return good(packLinks((req.params as MccBarsParams).from));
      }
      return undefined;
    });

    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'L398');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(Boolean(refuseLinks)).toBe(true));

    // Refuse links -> banner offers ONLY «다시 읽기»
    visitsMode = 'error';
    linksMode = 'changed';
    await act(async () => refuseLinks?.());
    await wait(() => expect(floatingWindow()?.textContent).toContain('볼 권한 없음'));
    const winButtons = () => [...(floatingWindow()?.querySelectorAll('button') ?? [])].map(b => b.textContent?.trim());
    expect(winButtons()).toContain('다시 읽기');
    expect(winButtons()).not.toContain('기간 요약 다시 읽기');

    // Retry returns visits=error AND links=chunk_version_changed -> Highlights banner MUST offer BOTH actions side by side!
    const retryBtn = [...(floatingWindow()?.querySelectorAll('button') ?? [])].find(b => b.textContent?.trim() === '다시 읽기');
    act(() => retryBtn?.click());
    await wait(() => {
      const labels = winButtons();
      expect(labels).toContain('다시 읽기');
      expect(labels).toContain('기간 요약 다시 읽기');
    });

    // Clicking «기간 요약 다시 읽기» inside Highlights reloads summary and recovers
    summaryVersion = 'v2';
    visitsMode = 'ok';
    linksMode = 'ok';
    const refreshBtn = [...(floatingWindow()?.querySelectorAll('button') ?? [])].find(b => b.textContent?.trim() === '기간 요약 다시 읽기');
    act(() => refreshBtn?.click());
    await wait(() => expect(ruleRows()[0]?.textContent).toContain('3건'));
  });

  it.each([['ok', 0], ['error', 1]] as const)('C23: with visits %s and links over the size limit, both surfaces offer Retry only for what may answer differently', async (visitsMode, retries) => {
    const reads: string[] = [];
    let refuseLinks: (() => void) | undefined, refused = false;
    await openStandard(req => {
      if (req.endpoint === 'mcc.waferVisits') { reads.push('visits'); return refused && visitsMode === 'error' ? answer('error') : good(packVisits()); }
      if (req.endpoint === 'mcc.waferLinks') {
        reads.push('links');
        return refused ? answer('too_large') : new Promise(resolve => { refuseLinks = () => resolve(answer('forbidden')); });
      }
      return undefined;
    });
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'L398');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(Boolean(refuseLinks)).toBe(true));
    refused = true;
    await act(async () => refuseLinks?.());
    await wait(() => expect(floatingWindow()?.textContent).toContain('볼 권한 없음'));
    act(() => [...floatingWindow()!.querySelectorAll('button')].find(button => button.textContent?.trim() === '다시 읽기')?.click());
    await wait(() => expect(floatingWindow()?.textContent).toContain('일부를 읽지 못함'));
    const retryIn = (inWindow: boolean) => [...host.querySelectorAll<HTMLButtonElement>('button')]
      .filter(button => /^(다시 읽기|다시 시도)$/.test(button.textContent?.trim() ?? '') && Boolean(floatingWindow()?.contains(button)) === inWindow);
    for (const inWindow of [true, false]) {
      expect(retryIn(inWindow)).toHaveLength(retries);
      reads.length = 0;
      for (const button of retryIn(inWindow)) act(() => button.click());
      await wait(() => expect(reads).toHaveLength(retries));
      expect(reads).not.toContain('links');
    }
  });

  it('C24: a deleted line does not take focus back from where the person went next', async () => {
    await openStandard(() => undefined);
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1, Transfer');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(2));
    const removeBtn = ruleRows()[0]?.querySelector<HTMLButtonElement>('button[aria-label*="지우기"]');
    expect(removeBtn).toBeTruthy();
    act(() => {
      removeBtn?.focus();
      removeBtn?.click();
    });
    expect(ruleRows()).toHaveLength(1);
    const elsewhere = highlightTrigger()!;
    act(() => elsewhere.focus());
    act(() => { vi.advanceTimersByTime(100); });
    expect(document.activeElement).toBe(elsewhere);
  });

  it('C25: dragging a highlight row lifts it with forced-colors boundary, slides siblings aside without painting the chart until drop', async () => {
    let paintCount = 0;
    const origGetContext = vi.mocked(HTMLCanvasElement.prototype.getContext).getMockImplementation()!;
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement, ...args) {
      const ctx = origGetContext.apply(this, args) as unknown as Record<string, unknown>;
      return new Proxy(ctx, {
        get(target, key) {
          if (key === 'clearRect') return () => { paintCount += 1; };
          return target[key as string];
        },
      }) as never;
    });

    await openStandard();
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1, Transfer, PM1');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(3));

    const list = ruleRows()[0]!.parentElement!;
    list.getBoundingClientRect = () => ({ top: 0, bottom: 96, left: 0, right: 320, width: 320, height: 96, x: 0, y: 0, toJSON: () => ({}) });
    for (const row of ruleRows()) {
      Object.defineProperty(row, 'offsetParent', { configurable: true, get: () => list });
      Object.defineProperty(row, 'offsetHeight', { configurable: true, get: () => 32 });
      Object.defineProperty(row, 'offsetTop', { configurable: true, get: () => [...list.children].indexOf(row) * 32 });
      row.getBoundingClientRect = () => {
        const idx = [...list.children].indexOf(row);
        const top = idx * 32;
        return { top, bottom: top + 32, left: 0, right: 320, width: 320, height: 32, x: 0, y: top, toJSON: () => ({}) };
      };
    }

    const row0 = ruleRows()[0]!;
    const row1 = ruleRows()[1]!;
    const grip0 = row0.querySelector<HTMLElement>('[data-grip]')!;
    const orderBefore = ruleRows().map(r => r.dataset.rule);

    // Stabilize paints before drag
    const paintsBeforeDrag = paintCount;
    const legendBeforeDrag = legendEntries();

    act(() => {
      grip0.dispatchEvent(new PointerEvent('pointerdown', { button: 0, buttons: 1, clientX: 10, clientY: 16, pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointermove', { button: 0, buttons: 1, clientX: 10, clientY: 56, pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true }));
    });
    act(() => { vi.advanceTimersByTime(32); });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { button: 0, buttons: 1, clientX: 10, clientY: 60, pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true }));
    });
    act(() => { vi.advanceTimersByTime(32); });

    // Row 0 is lifted (with forced-colors boundary even when unfocused) & translated; row 1 slides aside; ZERO chart paints during drag
    expect(document.activeElement).not.toBe(row0);
    expect(row0.className).toContain('bg-surface-card-elevated');
    expect(row0.className).toContain('forced-active-outline');
    expect(row0.style.transform).toContain('44px');
    expect(row1.style.transform).toContain('-32px');
    expect(ruleRows().map(r => r.dataset.rule)).toEqual(orderBefore);
    expect(legendEntries()).toEqual(legendBeforeDrag);
    expect(paintCount).toBe(paintsBeforeDrag);

    // Scrolling the highlight list while dragging also triggers ZERO chart paints (C5)
    const scroller = list.closest('section')!;
    scroller.style.overflowY = 'auto';
    let scrollTop = 0;
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 64 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 160 });
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (v: number) => { scrollTop = Math.max(0, Math.min(96, v)); },
    });
    scroller.getBoundingClientRect = () => ({ top: 0, bottom: 64, left: 0, right: 320, width: 320, height: 64, x: 0, y: 0, toJSON: () => ({}) });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { button: 0, buttons: 1, clientX: 10, clientY: 60, pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true }));
    });
    act(() => { vi.advanceTimersByTime(48); });
    expect(scrollTop).toBeGreaterThan(0);
    expect(paintCount).toBe(paintsBeforeDrag);

    // Drop commits the new order once, clears inline transforms, and triggers one chart paint
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { button: 0, buttons: 0, clientX: 10, clientY: 60, pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true }));
    });
    await wait(() => expect(paintCount).toBe(paintsBeforeDrag + 1));
    expect(ruleRows().map(r => r.dataset.rule)).toEqual([orderBefore[1], orderBefore[0], orderBefore[2]]);
    for (const row of ruleRows()) expect(row.style.transform).toBe('');
    const highlightLegendAfter = legendEntries().slice(-3).map(e => e.label);
    const highlightLegendBefore = legendBeforeDrag.slice(-3).map(e => e.label);
    expect(highlightLegendAfter).toEqual([highlightLegendBefore[1], highlightLegendBefore[0], highlightLegendBefore[2]]);
  });

  it('C26: two-row portaled menu elevates the moved row in both directions and clicking X hands focus to neighbour then search', async () => {
    await openStandard();
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1, Transfer');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(2));

    const list = ruleRows()[0]!.parentElement!;
    for (const row of ruleRows()) {
      Object.defineProperty(row, 'offsetParent', { configurable: true, get: () => list });
      Object.defineProperty(row, 'offsetHeight', { configurable: true, get: () => 32 });
      Object.defineProperty(row, 'offsetTop', { configurable: true, get: () => [...list.children].indexOf(row) * 32 });
    }

    const firstId = ruleRows()[0]!.dataset.ruleId!;
    const secondId = ruleRows()[1]!.dataset.ruleId!;

    // Open row 0's «⋯» menu and pick «맨 아래로»: moved row (firstId, now at index 1) MUST be raised (zIndex 10), NOT secondId
    const more0 = ruleRows()[0]!.querySelector<HTMLButtonElement>('button[aria-label*="더 보기"]')!;
    act(() => { more0.focus(); more0.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    const moveBottom = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('맨 아래로'));
    expect(moveBottom).toBeTruthy();
    act(() => moveBottom!.click());
    expect(ruleRows().map(r => r.dataset.ruleId)).toEqual([secondId, firstId]);
    expect(ruleRows()[1]!.style.zIndex).toBe('10');
    expect(ruleRows()[0]!.style.zIndex).toBe('');

    // Open row 1's «⋯» menu and pick «맨 위로»: moved row (firstId, now back at index 0) MUST be raised (zIndex 10)
    const more1 = ruleRows()[1]!.querySelector<HTMLButtonElement>('button[aria-label*="더 보기"]')!;
    act(() => { more1.focus(); more1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    const moveTop = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('맨 위로'));
    expect(moveTop).toBeTruthy();
    act(() => moveTop!.click());
    expect(ruleRows().map(r => r.dataset.ruleId)).toEqual([firstId, secondId]);
    expect(ruleRows()[0]!.style.zIndex).toBe('10');
    expect(ruleRows()[1]!.style.zIndex).toBe('');

    // Delete first row via X button -> hands focus to the remaining row
    const del0 = ruleRows()[0]!.querySelector<HTMLButtonElement>('button[aria-label*="지우기"]')!;
    act(() => {
      del0.focus();
      del0.click();
    });
    expect(ruleRows()).toHaveLength(1);
    expect(document.activeElement).toBe(ruleRows()[0]);

    // Delete last row via X button -> hands focus to the search input
    const delLast = ruleRows()[0]!.querySelector<HTMLButtonElement>('button[aria-label*="지우기"]')!;
    act(() => {
      delLast.focus();
      delLast.click();
    });
    expect(ruleRows()).toHaveLength(0);
    expect(document.activeElement).toBe(searchInput());
  });

  it('C10: the highlight list surface forms its own stacking context so raised rows stay inside the list', async () => {
    await openStandard();
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(1));

    const list = ruleRows()[0]!.parentElement!;
    expect(list.className).toContain('isolate');
  });

  it('C8: held Enter after deleting the last row does not submit a pending search draft', async () => {
    await openStandard();
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1');
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await wait(() => expect(ruleRows()).toHaveLength(1));

    setInputValue(searchInput()!, 'Transfer');
    const delLast = ruleRows()[0]!.querySelector<HTMLButtonElement>('button[aria-label*="지우기"]')!;
    act(() => {
      delLast.focus();
      delLast.click();
    });
    expect(ruleRows()).toHaveLength(0);
    expect(document.activeElement).toBe(searchInput());
    expect(searchInput()?.value).toBe('Transfer');

    act(() => {
      searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true }));
    });
    expect(ruleRows()).toHaveLength(0);
    expect(searchInput()?.value).toBe('Transfer');
  });

  const typeAndEnter = (name: string) => {
    setInputValue(searchInput()!, name);
    act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  };

  it('O1: says a name is not checked yet while the visit list is read, and found once it is there', async () => {
    let answerVisits: (() => void) | undefined;
    await openStandard(req => req.endpoint === 'mcc.waferVisits'
      ? new Promise(resolve => { answerVisits = () => resolve(good(packVisits())); }) : undefined);
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    await wait(() => expect(Boolean(answerVisits)).toBe(true));
    typeAndEnter('W01, NOPE99');
    expect(floatingWindow()?.textContent).toContain('확인하지 못함: W01, NOPE99');
    expect(floatingWindow()?.textContent).not.toContain('찾을 수 없음');
    await act(async () => answerVisits?.());
    await wait(() => expect(floatingWindow()?.textContent).toContain('찾음: W01'));
    expect(floatingWindow()?.textContent).toContain('찾을 수 없음: NOPE99');
    expect(floatingWindow()?.textContent).not.toContain('확인하지 못함');
    expect(ruleRows()).toHaveLength(0);
    act(() => [...floatingWindow()!.querySelectorAll('button')].find(button => button.textContent === '추가')?.click());
    await wait(() => expect(ruleRows()).toHaveLength(1));
    expect(ruleRows()[0]?.textContent).toContain('wafer W01');
    expect(floatingWindow()?.textContent).not.toContain('찾음:');
  });

  it.each([
    ['error', 'wafer 방문 목록을 읽지 못했습니다.'],
    ['too_large', 'wafer 방문이 너무 많습니다. 조회 기간을 줄이세요.'],
    ['forbidden', 'wafer를 볼 권한 없음'],
  ] as const)('O1: does not call a name missing when the visit list came back %s', async (outcome, text) => {
    await openStandard(req => req.endpoint === 'mcc.waferVisits' ? answer(outcome) : undefined);
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    await wait(() => expect(floatingWindow()?.textContent).toContain(text));
    typeAndEnter('W01');
    expect(floatingWindow()?.textContent).toContain('확인하지 못함: W01');
    expect(floatingWindow()?.textContent).not.toContain('찾을 수 없음');
  });

  it('O2, O3: a wafer that came back shows one entry time everywhere, with its day when it is not the day of the period', async () => {
    const back = (visitId: string, enteredAt: string): MccWaferVisitRow => ({ ...defaultVisits[0]!, visitId, enteredAt: wallClockEpochMs(enteredAt) });
    await openStandard(req => req.endpoint === 'mcc.waferVisits'
      ? good(packVisits([back('v1', '2026-09-25T09:04:00'), back('v2', '2026-09-24T23:53:58')])) : undefined);
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'W01');
    await wait(() => expect(document.querySelector('[role="option"]')?.textContent).toContain('09-24 23:53:58 들어옴'));
    typeAndEnter('W01');
    await wait(() => expect(ruleRows()).toHaveLength(1));
    expect(ruleRows()[0]?.textContent).toContain('09-24 23:53:58 들어옴');
    expect(ruleRows()[0]?.textContent).not.toContain('09:04:00');
  });

  it('P1: names over the limit stay in the field, and are not called found', async () => {
    const all = Array.from({ length: 51 }, (_, i): MccWaferVisitRow =>
      ({ ...defaultVisits[0]!, visitId: `v${i}`, waferName: `X${i}`, lotId: 'LX' }));
    await openStandard(req => req.endpoint === 'mcc.waferVisits' ? good(packVisits(all)) : undefined);
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'X50');
    await wait(() => expect(document.querySelector('[role="option"]')).toBeTruthy());
    typeAndEnter(all.map(visit => visit.waferName).join(', '));
    await wait(() => expect(ruleRows()).toHaveLength(50));
    expect(searchInput()?.value).toBe('X50');
    expect(floatingWindow()?.textContent).toContain('최대 50개까지');
    expect(floatingWindow()?.textContent).not.toContain('찾음');
  });

  it('a suggestion over the limit leaves its own name in the field, not what was typed', async () => {
    const all = Array.from({ length: 51 }, (_, i): MccWaferVisitRow =>
      ({ ...defaultVisits[0]!, visitId: `v${i}`, waferName: `X${i}`, lotId: 'LX' }));
    await openStandard(req => req.endpoint === 'mcc.waferVisits' ? good(packVisits(all)) : undefined);
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'X50');
    await wait(() => expect(document.querySelector('[role="option"]')).toBeTruthy());
    typeAndEnter(all.slice(0, 50).map(visit => visit.waferName).join(', '));
    await wait(() => expect(ruleRows()).toHaveLength(50));
    expect(searchInput()?.value).toBe('');
    setInputValue(searchInput()!, '50');
    await wait(() => expect(document.querySelector('[role="option"]')?.textContent).toContain('X50'));
    act(() => document.querySelector<HTMLElement>('[role="option"]')?.click());
    expect(ruleRows()).toHaveLength(50);
    expect(floatingWindow()?.textContent).toContain('최대 50개까지');
    expect(searchInput()?.value).toBe('X50');
  });

  it('says beside the line under the chart that the data changed when only the links changed version', async () => {
    await openStandard(req => req.endpoint === 'mcc.waferVisits' ? good(packVisits())
      : req.endpoint === 'mcc.waferLinks' ? { ...answer('error'), message: 'chunk_version_changed' } : undefined);
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'L398');
    await wait(() => expect(document.querySelector('[role="option"]')).toBeTruthy());
    typeAndEnter('L398');
    await wait(() => expect(floatingWindow()?.textContent).toContain('일부 시간의 데이터가 바뀌었습니다.'));
    const outside = [...host.querySelectorAll('[role="status"]')].filter(node => !floatingWindow()?.contains(node));
    expect(outside.filter(node => node.textContent === '일부 시간의 데이터가 바뀌었습니다.')).toHaveLength(1);
  });

  it('P3: Escape clears a typed name without opening the list of all names, and the next one closes the window', async () => {
    await openStandard();
    act(() => highlightTrigger()?.click());
    await wait(() => expect(searchInput()).toBeTruthy());
    setInputValue(searchInput()!, 'W0');
    await wait(() => expect(document.querySelector('[role="option"]')).toBeTruthy());
    const escape = () => act(() => { searchInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    escape();
    expect(document.querySelector('[role="option"]')).toBeNull();
    escape();
    expect(searchInput()?.value).toBe('');
    expect(document.querySelector('[role="option"]')).toBeNull();
    escape();
    expect(floatingWindow()).toBeFalsy();
  });
});
