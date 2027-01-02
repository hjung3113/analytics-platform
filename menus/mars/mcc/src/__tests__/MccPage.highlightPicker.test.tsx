// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CircleGauge } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines, useTimelineView } from '@ap/components';
import { groupId, packColumnarRows, spaceId, wallClockEpochMs, type MenuQueryResponse, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import {
  MCC_BARS_DICTIONARY, MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_VISITS_DICTIONARY,
  splitMccChunks, type MccBarRow, type MccBarsParams, type MccSummaryRow, type MccWaferVisitRow,
} from '../endpoints';
import { MCC_PERMISSION } from '../permission';
import { manifests } from '../index';
import * as summaryModule from '../summary';
import MccPage from '../MccPage';
import { EMPTY_HIGHLIGHT_DRAFT, HighlightWindow, type HighlightWindowProps } from '../HighlightWindow';
import { PICKER_ROW_HEIGHT } from '../pickerLayout';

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
  { visitId: 'v2', waferName: 'W03', lotId: 'L398', enteredAt: wallClockEpochMs('2026-09-25T09:02:10'), enteredState: 'known', leftAt: null, leftState: 'outside' },
  { visitId: 'v3', waferName: 'W03', lotId: 'L399', enteredAt: wallClockEpochMs('2026-09-25T09:05:20'), enteredState: 'known', leftAt: null, leftState: 'outside' },
];

function packVisits(rows: readonly MccWaferVisitRow[] = defaultVisits) {
  return packColumnarRows([...rows], { dictionary: MCC_WAFER_VISITS_DICTIONARY });
}

function packLinks(from: string, rows?: { barId: string; state: 'wafer' | 'none' | 'unknown'; visitId: string | null }[]) {
  return packColumnarRows(rows ?? [
    { barId: `${EQ}/${from}/shared`, state: 'wafer', visitId: 'v1' },
    { barId: `${EQ}/${from}/transfer-only`, state: 'wafer', visitId: 'v2' },
    { barId: `${EQ}/${from}/vtm-only`, state: 'wafer', visitId: 'v1' },
  ], { dictionary: MCC_WAFER_LINKS_DICTIONARY });
}

let root: Root;
let host: HTMLDivElement;

const session = testSession([MCC_PERMISSION], {
  scopes: [{ id: SCOPE_A, label: SCOPE_A, grantedRooms: 1, totalRooms: 1 }],
});

beforeAll(async () => { await Promise.all(preloadWorkspaceEngines()); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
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

function load(menuQuery: PlatformAdapter['menuQuery']) {
  const params = new URLSearchParams({ v: '1', scopeId: SCOPE_A, from: FROM, to: SHORT_TO });
  params.append('selectedEquipmentIds', EQ);
  window.history.replaceState(null, '', `/mars/mcc?${params}`);
  const adapter = testAdapter({ session: () => session, menuQuery });
  act(() => root.render(
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter}>
        <MccPage />
      </PlatformProvider>
    </I18nProvider>,
  ));
}

async function wait(check: () => void) {
  for (let i = 0; i < 60; i++) {
    try { check(); return; } catch {
      await act(async () => { vi.advanceTimersByTime(50); await Promise.resolve(); });
    }
  }
  check();
}

const drawn = () => Boolean(host.querySelector('canvas[role="img"]'));
const highlightTrigger = () => host.querySelector<HTMLButtonElement>('[data-highlight-trigger]');
const floatingWindow = () => host.querySelector<HTMLElement>('[data-floating-window]');
const searchInput = () => floatingWindow()?.querySelector<HTMLInputElement>('input[role="combobox"]') ?? null;
const ruleRows = () => [...(floatingWindow()?.querySelectorAll<HTMLLIElement>('li[data-rule-id]') ?? [])];
const listbox = () => document.querySelector<HTMLElement>('[role="listbox"]');
const options = () => [...(listbox()?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
const kindRadios = () => [...document.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="종류"] [role="radio"]')];

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function key(target: EventTarget, keyName: string, init: KeyboardEventInit = {}) {
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...init })); });
}

function pointer(target: EventTarget, type: string, clientX: number, clientY: number) {
  act(() => {
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true,
      buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
    }));
  });
}

function tabbableIn(container: ParentNode): HTMLElement[] {
  const selector = 'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return [...container.querySelectorAll<HTMLElement>(selector)].filter(el => {
    if (el.tabIndex < 0 || el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
    return !el.closest('[hidden], [aria-hidden="true"]');
  });
}

function pressTab(shiftKey = false) {
  const active = (document.activeElement as HTMLElement | null) ?? document.body;
  const ev = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
  act(() => { active.dispatchEvent(ev); });
  if (ev.defaultPrevented) return;
  const stops = tabbableIn(document);
  const idx = stops.indexOf(active);
  const next = shiftKey
    ? stops[idx > 0 ? idx - 1 : stops.length - 1]
    : stops[idx >= 0 && idx + 1 < stops.length ? idx + 1 : 0];
  if (next) {
    act(() => { next.focus(); });
  }
}

function defaultQuery(visits: readonly MccWaferVisitRow[] = defaultVisits): PlatformAdapter['menuQuery'] {
  return async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(packVisits(visits));
    if (req.endpoint === 'mcc.waferLinks') return good(packLinks((req.params as MccBarsParams).from));
    return baseFixture(req);
  };
}

function renderHighlightWindow(
  height: number, chosenCount: number, onGeometryChange = vi.fn(), over: Partial<HighlightWindowProps> = {},
) {
  const candidate = (field: 'Module' | 'Motion', name: string) => ({
    target: { field, value: name, name }, searchName: name, searchFull: name, searchDetail: '',
  });
  const chosenBar: HighlightWindowProps['chosenBar'] = {
    barId: 'synthetic-bar', linksLoading: false,
    targets: Array.from({ length: chosenCount }, (_, i) => ({
      target: { field: 'wafer', value: `visit-${i}`, name: `W${i}` },
    })),
  };
  function WindowFixture() {
    const view = useTimelineView();
    return <HighlightWindow area={{ left: 0, top: 0, width: 800, height }}
      geometry={{ x: 0, y: 0, width: 320, height }} onGeometryChange={onGeometryChange} onClose={vi.fn()}
      view={view} draft={EMPTY_HIGHLIGHT_DRAFT} onDraftChange={vi.fn()} lines={[]} grey={false}
      candidates={[candidate('Module', 'Fixture Module'), candidate('Motion', 'Fixture Motion')]}
      namesKnown waferDenied={false} waferVisitsStatus="ready" chosenBar={chosenBar} notices={[]}
      onAddMany={vi.fn()} onAddChosenBarTarget={vi.fn()} onMove={vi.fn()} onRecolor={vi.fn()} onPreviewColor={vi.fn()}
      colors={{ ownColors: [], addOwn: vi.fn(), removeOwn: vi.fn() }} onSetOff={vi.fn()}
      onRemove={vi.fn()} onRemoveMany={vi.fn()} onSetGrey={vi.fn()} onStep={vi.fn()} {...over} />;
  }
  act(() => root.render(<I18nProvider><WindowFixture /></I18nProvider>));
  return floatingWindow()!.querySelector<HTMLElement>('section[aria-label="강조 줄"]')!;
}

describe('MCC name picker (#4922)', () => {
  const retryNotice = (text: string, kind: 'failed' | 'denied') => ({ kind, text, action: { label: '다시 읽기', run: vi.fn() } });
  it('keeps chosen highlights in sight below thousands of candidates at ordinary height', async () => {
    const manyVisits: MccWaferVisitRow[] = Array.from({ length: 6_835 }, (_, index) => ({
      visitId: `v${index}`,
      waferName: `W${index}`,
      lotId: 'L1',
      enteredAt: wallClockEpochMs('2026-09-25T09:01:00')! + index,
      enteredState: 'known',
      leftAt: null,
      leftState: 'outside',
    }));
    load(defaultQuery(manyVisits));
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(options().length).toBeGreaterThan(0));
    act(() => { options()[0]!.click(); });
    expect(ruleRows()).toHaveLength(1);
    const waferKind = () => kindRadios().find(radio => radio.textContent?.includes('wafer'));
    await wait(() => expect(waferKind()?.textContent).toMatch(/6\D?835/));
    act(() => { waferKind()!.click(); });
    key(searchInput()!, 'ArrowDown');
    const activeId = searchInput()!.getAttribute('aria-activedescendant')!;
    expect(document.getElementById(activeId)?.getAttribute('aria-setsize')).toBe('6835');
    expect(options().length).toBeLessThan(40);

    const pickerPane = listbox()!.closest<HTMLElement>('.overflow-y-auto')!;
    const chosenPane = ruleRows()[0]!.closest<HTMLElement>('.overflow-y-auto')!;
    // A chosen row that shares the candidates' viewport is thousands of rows below its visible area.
    expect(pickerPane.contains(ruleRows()[0]!)).toBe(false);
    const picker = pickerPane.closest('[data-picker-dropdown]')!;
    expect(picker.parentElement === chosenPane.parentElement).toBe(true);
    expect(picker.nextElementSibling === chosenPane).toBe(true);
    expect(picker.classList.contains('mb-2')).toBe(true);
    expect(chosenPane.classList.contains('border-t')).toBe(true);
    expect(document.getElementById(activeId)?.classList.contains('outline-focus-ring')).toBe(true);
  });

  it.each([160, 420])('keeps the two list panes inside the scrollable body and the footer outside at %i px', height => {
    const body = renderHighlightWindow(height, 4);
    const scrollers = [...floatingWindow()!.querySelectorAll('.overflow-y-auto')];
    expect(scrollers).toHaveLength(3);
    expect(scrollers[0] === body).toBe(true);
    expect(scrollers[1]!.contains(listbox())).toBe(true);
    expect(scrollers[2]!.contains(body.querySelector('ul'))).toBe(true);
    expect(body.contains(floatingWindow()!.querySelector('[data-all]'))).toBe(false);
    expect(Boolean(searchInput()!.closest('.sticky'))).toBe(true);
    expect(Boolean(kindRadios()[0]!.closest('.sticky'))).toBe(true);
  });

  it.each(['release', 'Escape'])('resizes the drawn frame while held and preserves both panes through %s', end => {
    const commit = vi.fn();
    const body = renderHighlightWindow(420, 4, commit);
    const frame = floatingWindow()!;
    const picker = listbox()!.closest<HTMLElement>('.overflow-y-auto')!;
    const chosen = body.querySelector('ul')!.closest('.overflow-y-auto');
    const handle = frame.querySelector('[data-resize="s"]')!;
    const search = searchInput()!;
    expect(handle.classList.contains('z-30')).toBe(true);
    expect(frame.style.getPropertyValue('--fw-height')).toBe('420px');
    expect(picker.parentElement!.style.getPropertyValue('--mcc-picker-opening')).toBe('256px');

    pointer(handle, 'pointerdown', 50, 418);
    pointer(handle, 'pointermove', 50, 222);
    expect(frame.style.getPropertyValue('--fw-height')).toBe('224px');
    expect(commit).not.toHaveBeenCalled();
    // jsdom can read the frame's live geometry, but cannot resolve the CSS pane cap.
    expect(picker.parentElement!.style.maxHeight).toBe('');
    expect(picker.parentElement!.style.getPropertyValue('--mcc-picker-opening')).toBe('256px');
    expect(listbox()!.closest('.overflow-y-auto') === picker).toBe(true);
    expect(body.querySelector('ul')!.closest('.overflow-y-auto') === chosen).toBe(true);
    expect(document.activeElement === search).toBe(true);
    expect(body.contains(frame.querySelector('[data-all]'))).toBe(false);

    if (end === 'Escape') {
      key(handle, 'Escape');
      expect(commit).not.toHaveBeenCalled();
    } else {
      pointer(handle, 'pointerup', 50, 222);
      expect(commit).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 0, width: 320, height: 224 });
    }
    expect(listbox()!.closest('.overflow-y-auto') === picker).toBe(true);
    expect(body.querySelector('ul')!.closest('.overflow-y-auto') === chosen).toBe(true);
    expect(document.activeElement === search).toBe(true);
  });

  it.each([[520, 160], [160, 520]])('discards a held reorder across dock resize from %i to %i with a still pointer', async (from, to) => {
    const observers = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) { observers.set(target, this.callback); }
      unobserve() {}
      disconnect() {}
    });
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    for (const name of ['VTM1', 'Transfer', 'PM1']) {
      setInputValue(searchInput()!, name);
      await wait(() => expect(Boolean(options().find(option => option.textContent?.includes(name)))).toBe(true));
      act(() => { options().find(option => option.textContent?.includes(name))!.click(); });
    }
    const rows = ruleRows();
    expect(rows).toHaveLength(3);
    const chosenList = rows[0]!.parentElement!;
    const chart = floatingWindow()!.parentElement!.parentElement!;
    const resize = (height: number) => act(() => {
      observers.get(chart)!([{
        target: chart, contentRect: new DOMRect(0, 0, 800, height),
        borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [],
      }], {} as ResizeObserver);
    });
    const origin = () => floatingWindow()!.dataset.floatingMode === 'fill' ? 160 : 320;
    vi.spyOn(chosenList, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, origin(), 320, 96));
    rows.forEach((row, index) => Object.defineProperties(row, {
      offsetTop: { value: index * 32 }, offsetHeight: { value: 32 },
    }));
    resize(from);
    const picker = listbox()!.closest('.overflow-y-auto');
    const chosen = rows[1]!.closest('.overflow-y-auto');
    const grip = rows[1]!.querySelector('[data-grip]')!;
    const y = origin() + 44;
    pointer(grip, 'pointerdown', 12, y);
    pointer(window, 'pointermove', 22, y);
    act(() => { vi.advanceTimersByTime(20); });
    expect(grip.classList.contains('cursor-grabbing')).toBe(true);
    resize(to);
    act(() => { vi.advanceTimersByTime(20); });
    pointer(window, 'pointerup', 22, y);
    expect(ruleRows().map(row => row.dataset.ruleId)).toEqual(rows.map(row => row.dataset.ruleId));
    expect(rows[1]!.closest('.overflow-y-auto') === chosen).toBe(true);
    expect(listbox()!.closest('.overflow-y-auto') === picker).toBe(true);
  });

  it.each([160, 420])('bounds 3,000 chosen-bar options in the %i px window and pins the active name', height => {
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === listbox()?.closest('.overflow-y-auto')) return new DOMRect(0, 0, 320, height === 160 ? 114 : 270);
      if (this.parentElement?.matches('[role="listbox"]')) {
        const scrollTop = this.closest<HTMLElement>('.overflow-y-auto')?.scrollTop ?? 0;
        return new DOMRect(0, 45 - scrollTop, 320, 85_000);
      }
      return originalRect.call(this);
    });
    renderHighlightWindow(height, 3_000);
    const scroller = listbox()!.closest<HTMLElement>('.overflow-y-auto')!;
    const group = listbox()!.querySelector('[data-chosen-bar-targets]')!;
    expect(group.getAttribute('aria-label')).toBeTruthy();
    const mountedAtTop = options().length;
    expect(mountedAtTop).toBeLessThan(40);
    const search = searchInput()!;
    key(search, 'ArrowDown');
    const activeId = search.getAttribute('aria-activedescendant')!;
    expect(group.contains(document.getElementById(activeId))).toBe(true);
    const strip = kindRadios()[0]!.closest('[data-highlight-kinds]')!.parentElement!;
    const kindsTop = () => strip.style.getPropertyValue('--mcc-kinds-top');
    const stripAtTop = kindsTop();
    const slot = strip.style.getPropertyValue('--mcc-kinds-slot');
    act(() => {
      scroller.scrollTop = PICKER_ROW_HEIGHT * 1500;
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(options().length).toBeLessThan(40);
    expect(options().some(option => option.textContent?.includes('wafer W1500'))).toBe(true);
    expect(kindsTop()).not.toBe(stripAtTop);
    // The place kept between the two groups, which a very short window uses, does not move with the scroll.
    expect(strip.style.getPropertyValue('--mcc-kinds-slot')).toBe(slot);
    expect(document.getElementById(activeId)?.getAttribute('aria-posinset')).toBe('1');
    expect(document.getElementById(activeId)?.getAttribute('aria-setsize')).toBe('3001');
    key(search, 'ArrowUp');
    expect(document.getElementById(search.getAttribute('aria-activedescendant')!)?.textContent).toContain('Fixture Module');
    key(search, 'ArrowDown');
    expect(search.getAttribute('aria-activedescendant')).toBe(activeId);
  });

  it('keeps the arrow-focused kind visible and starts its results at the top in the short window', () => {
    renderHighlightWindow(160, 4);
    const picker = listbox()!.closest<HTMLElement>('.overflow-y-auto')!;
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === picker) return new DOMRect(0, 40, 320, 114);
      if (this.matches('[data-highlight-results-start]')) return new DOMRect(0, 40 + 165 - picker.scrollTop, 320, 68);
      return originalRect.call(this);
    });
    const [module, motion] = kindRadios();
    const reveal = vi.fn();
    const start = listbox()!.querySelector<HTMLElement>('[data-highlight-results-start]');
    if (start) start.scrollIntoView = reveal;
    picker.scrollTop = 100;
    act(() => module!.focus());
    key(module!, 'ArrowRight');
    expect(document.activeElement === motion).toBe(true);
    expect(picker.scrollTop).toBe(121);
    expect(reveal).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
    expect(options().some(option => option.textContent?.includes('Fixture Motion'))).toBe(true);
  });

  it('reveals the focused control when the body shrinks without moving focus', () => {
    const observers = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) { observers.set(target, this.callback); }
      unobserve() {}
      disconnect() {}
    });
    const body = renderHighlightWindow(420, 4);
    const [module] = kindRadios();
    const reveal = vi.fn();
    module!.scrollIntoView = reveal;
    act(() => module!.focus());
    Object.defineProperty(body, 'clientHeight', { value: 150 });
    const notifyResize = () => act(() => {
      observers.get(body)?.([], {} as ResizeObserver);
    });
    notifyResize();
    expect(document.activeElement === module).toBe(true);
    expect(reveal).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
    notifyResize();
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['keeps the active option in sight when a message takes room from the list', 200, 1],
    ['leaves the list where the person scrolled it when a message takes room', 400, 0],
    // The kind strip comes to stand over the option only after this scroll, so a look at the option would call it in sight.
    ['leaves the list where one scroll put the option behind the kind strip', 54, 0],
    ['leaves the list where the person scrolled it while the message already took room', 400, 0, 'late'],
  ])('%s', (_, optionTop, reveals, delivery = 'before') => {
    const observed: { target: Element; callback: ResizeObserverCallback }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) { observed.push({ target, callback: this.callback }); }
      unobserve() {}
      disconnect() {}
    });
    let listHeight = 256;
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('mcc-highlight-list') ? listHeight : 346;
    });
    const body = renderHighlightWindow(420, 4);
    const search = searchInput()!;
    act(() => search.focus());
    key(search, 'ArrowDown');
    const list = listbox()!.closest<HTMLElement>('.overflow-y-auto')!;
    const option = document.getElementById(search.getAttribute('aria-activedescendant')!)!;
    const reveal = vi.fn();
    option.scrollIntoView = reveal;
    list.style.overflowY = 'auto'; // jsdom has no stylesheet.
    list.getBoundingClientRect = () => new DOMRect(0, 0, 320, listHeight);
    option.getBoundingClientRect = () => new DOMRect(0, optionTop, 320, 28);
    act(() => {
      if (reveals === 0) list.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      if (delivery === 'late') listHeight = 230;
      list.dispatchEvent(new Event('scroll'));
    });
    listHeight = 230;
    // The list changes size while the body keeps its own, so only the observers of the list hear of it.
    const ofBody = observed.filter(entry => entry.target === body).map(entry => entry.callback);
    const heard = observed.filter(entry => entry.target === list && ofBody.includes(entry.callback));
    expect(heard).toHaveLength(1);
    act(() => { heard[0]!.callback([], {} as ResizeObserver); });
    expect(reveal).toHaveBeenCalledTimes(reveals);
    clientHeight.mockRestore();
  });

  it('leaves the messages where the person scrolled them while their button has the focus', () => {
    const observed: ResizeObserverCallback[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { observed.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    let width = 320;
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    const resized = (to: number) => act(() => {
      width = to;
      observed.forEach(callback => callback([], {} as ResizeObserver));
    });
    const body = renderHighlightWindow(420, 4, undefined, {
      draft: { text: 'NO_SUCH_A' }, notices: [retryNotice('links failed', 'failed')],
    });
    const retry = body.querySelector<HTMLElement>('[data-picker-messages] button')!;
    const reveal = vi.fn();
    retry.scrollIntoView = reveal;
    act(() => { retry.focus(); });
    act(() => {
      retry.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      body.querySelector('.mcc-highlight-messages')!.dispatchEvent(new Event('scroll'));
    });
    resized(300);
    expect(reveal).not.toHaveBeenCalled();
    key(retry, 'Shift');
    resized(280);
    expect(reveal).toHaveBeenCalledTimes(1);
    clientWidth.mockRestore();
  });

  it('gives the keyboard back to the search box on a click on a name, not on a press that ends elsewhere, so the added line is not scrolled away', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    const press = async (name: string) => {
      await wait(() => expect(options().some(option => option.textContent?.includes(name))).toBe(true));
      const option = options().find(element => element.textContent?.includes(name))!;
      act(() => {
        option.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
        option.click();
      });
    };
    await press('PM1');
    await wait(() => expect(ruleRows()).toHaveLength(1));
    const control = ruleRows()[0]!.querySelector<HTMLElement>('button')!;
    const reveal = vi.fn();
    ruleRows()[0]!.scrollIntoView = reveal;
    control.scrollIntoView = reveal;
    act(() => { control.focus(); });
    await wait(() => expect(options().some(option => option.textContent?.includes('VTM1'))).toBe(true));
    act(() => {
      options().find(option => option.textContent?.includes('VTM1'))!
        .dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(control);
    await press('VTM1');
    await wait(() => expect(ruleRows()).toHaveLength(2));
    expect(document.activeElement).toBe(searchInput());
    expect(reveal).not.toHaveBeenCalled();
  });

  it('reveals the option the search box points at when the body shrinks', async () => {
    const observers = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) { observers.set(target, this.callback); }
      unobserve() {}
      disconnect() {}
    });
    const body = renderHighlightWindow(420, 4);
    const search = searchInput()!;
    act(() => search.focus());
    key(search, 'ArrowDown');
    const option = document.getElementById(search.getAttribute('aria-activedescendant') ?? '')!;
    expect(option.getAttribute('role')).toBe('option');
    const revealOption = vi.fn();
    const revealSearch = vi.fn();
    option.scrollIntoView = revealOption;
    search.scrollIntoView = revealSearch;
    Object.defineProperty(body, 'clientHeight', { value: 150 });
    act(() => { observers.get(body)?.([], {} as ResizeObserver); });
    expect(document.activeElement === search).toBe(true);
    expect(revealOption).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
    expect(revealSearch).not.toHaveBeenCalled();
  });

  it('keeps the picker above the selected names and offers undo in the window', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(searchInput()).toBeTruthy());
    const search = searchInput()!;
    const picker = floatingWindow()!.querySelector<HTMLElement>('[data-picker-dropdown]')!;
    const undo = floatingWindow()!.querySelector<HTMLButtonElement>('button[aria-label="보기 되돌리기"]');
    expect(Boolean(undo)).toBe(true);
    expect(undo?.getAttribute('aria-disabled')).toBe('true');
    expect(search.placeholder).toBe(search.getAttribute('aria-label'));
    expect(picker.classList.contains('absolute')).toBe(false);

    for (const name of ['PM1', 'VTM1']) {
      setInputValue(search, name);
      await wait(() => expect(options().some(el => el.textContent?.includes(name))).toBe(true));
      act(() => { options().find(el => el.textContent?.includes(name))?.click(); });
    }
    expect(ruleRows().map(row => row.dataset.rule)).toEqual(['Module VTM1', 'Module PM1']);
    expect(searchInput() === search).toBe(true);
    expect(picker.isConnected).toBe(true);
    expect(picker.compareDocumentPosition(ruleRows()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(undo?.getAttribute('aria-disabled')).toBe('false');
    act(() => { undo?.click(); });
    expect(ruleRows().map(row => row.dataset.rule)).toEqual(['Module PM1']);
  });

  it('1: opens under search without an empty guide, closes on empty Escape and reopens with candidates', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));

    // Open with no lines -> picker opens immediately, no empty guide text, no old Add button.
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(listbox()).toBeTruthy());
    expect(floatingWindow()?.textContent).not.toContain('이름을 입력하거나 막대를 오른쪽 클릭하세요.');
    expect(floatingWindow()?.querySelector('button[aria-label="추가"]')).toBeNull();

    // Check one option -> adds line, keeps list open.
    const vtmOpt = options().find(el => el.textContent?.trim() === 'VTM1');
    expect(vtmOpt).toBeTruthy();
    act(() => { vtmOpt!.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    expect(listbox()).toBeTruthy();

    key(searchInput()!, 'Escape');
    expect(Boolean(floatingWindow())).toBe(false);
    expect(document.activeElement === highlightTrigger()).toBe(true);

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(listbox()).toBeTruthy());
    expect(ruleRows()).toHaveLength(1);
    expect(document.activeElement === searchInput()).toBe(true);
    key(searchInput()!, 'ArrowDown');
    expect(searchInput()?.getAttribute('aria-activedescendant')).toBeTruthy();
  });

  it('keeps candidates and line positions through nested row controls and keyboard exit via the title', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(listbox()).toBeTruthy());
    setInputValue(searchInput()!, 'VTM1');
    act(() => { options().find(option => option.textContent?.includes('VTM1') && option.hasAttribute('data-candidate-value'))?.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    const picker = listbox();
    const row = ruleRows()[0]!;
    const color = row.querySelector<HTMLButtonElement>('button[aria-label$="색 바꾸기"]')!;
    act(() => { color.click(); });
    await wait(() => expect(document.querySelector('[role="dialog"][aria-label*="Module VTM1"]')).toBeTruthy());
    expect(listbox() === picker).toBe(true);
    expect(ruleRows()[0] === row).toBe(true);
    key(document.activeElement!, 'Escape');
    expect(searchInput()?.value).toBe('VTM1');
    expect(color.getAttribute('aria-expanded')).toBe('false');
    act(() => { color.click(); });
    await wait(() => expect(color.getAttribute('aria-expanded')).toBe('true'));
    const swatch = document.querySelector<HTMLButtonElement>('[role="dialog"] button[role="radio"][aria-checked="false"]')!;
    act(() => { swatch.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true })); swatch.click(); });
    expect(color.getAttribute('aria-expanded')).toBe('false');
    expect(listbox() === picker).toBe(true);
    expect(ruleRows()[0] === row).toBe(true);

    const more = row.querySelector<HTMLButtonElement>('button[aria-label$="더 보기"]')!;
    key(more, 'ArrowDown');
    await wait(() => expect(document.querySelector('[role="menuitem"]')).toBeTruthy());
    expect(listbox() === picker).toBe(true);
    key(document.activeElement!, 'Escape');
    expect(searchInput()?.value).toBe('VTM1');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(ruleRows()[0] === row).toBe(true);

    act(() => { searchInput()?.focus(); });
    for (let i = 0; i < 12 && floatingWindow()?.contains(document.activeElement); i++) pressTab(true);
    expect(floatingWindow()?.contains(document.activeElement)).toBe(false);
    expect(listbox() === picker).toBe(true);
    act(() => { highlightTrigger()?.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(listbox() === picker).toBe(true);
  });

  it('uses the window view for both button and keyboard undo', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const owner = new AbortController();
    function WindowWithSteps() {
      const view = useTimelineView();
      return <HighlightWindow area={{ left: 0, top: 0, width: 800, height: 480 }}
        geometry={{ x: 0, y: 0, width: 320, height: 360 }} onGeometryChange={vi.fn()} onClose={vi.fn()}
        view={view} draft={EMPTY_HIGHLIGHT_DRAFT} onDraftChange={vi.fn()} lines={[]} grey={false}
        candidates={[]} namesKnown waferDenied={false} waferVisitsStatus="ready" chosenBar={null} notices={[]}
        onAddMany={vi.fn()} onAddChosenBarTarget={vi.fn()} onMove={vi.fn()} onRecolor={vi.fn()} onPreviewColor={vi.fn()} colors={{ ownColors: [], addOwn: vi.fn(), removeOwn: vi.fn() }} onSetOff={vi.fn()}
        onRemove={vi.fn()} onRemoveMany={vi.fn()} onSetGrey={vi.fn()} onStep={vi.fn()}
        onFocusedSearch={() => {
          view.recordUndo?.(first, owner.signal);
          view.recordUndo?.(second, owner.signal);
        }} />;
    }
    act(() => root.render(<I18nProvider><WindowWithSteps /></I18nProvider>));
    const undo = floatingWindow()!.querySelector<HTMLButtonElement>('button[aria-label="보기 되돌리기"]')!;
    expect(undo.getAttribute('aria-disabled')).toBe('false');
    act(() => { undo.click(); });
    expect(second).toHaveBeenCalledOnce();
    key(searchInput()!, 'z', { code: 'KeyZ', ctrlKey: true });
    expect(first).toHaveBeenCalledOnce();
    expect(undo.getAttribute('aria-disabled')).toBe('true');
    owner.abort();
  });

  it('2: shows reading state (never 0) for Lot/wafer while visits load, and hides Lot/wafer kinds when wafer access is denied', async () => {
    let resolveVisits: ((reply: MenuQueryResponse<unknown>) => void) | undefined;
    load(req => {
      if (req.endpoint === 'mcc.waferVisits') return new Promise(resolve => { resolveVisits = resolve; });
      if (req.endpoint === 'mcc.waferLinks') return Promise.resolve(good(packLinks((req.params as MccBarsParams).from)));
      return Promise.resolve(baseFixture(req));
    });
    await wait(() => expect(drawn()).toBe(true));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(kindRadios()).toHaveLength(4));

    const lotRadio = kindRadios().find(r => r.textContent?.includes('Lot'))!;
    const waferRadio = kindRadios().find(r => r.textContent?.includes('wafer'))!;
    // While visits are being read, Lot and wafer must NOT show "0".
    expect(lotRadio.textContent).not.toMatch(/Lot\s*0$/);
    expect(waferRadio.textContent).not.toMatch(/wafer\s*0$/);
    expect(lotRadio.textContent).toContain('읽는 중');
    expect(waferRadio.textContent).toContain('읽는 중');

    setInputValue(searchInput()!, 'NO_SUCH_NAME');
    expect(listbox()?.closest('[data-picker-dropdown]')?.textContent?.match(/wafer 방문 목록 읽는 중/g)).toHaveLength(1);

    // Deny wafer access -> Lot and wafer kinds disappear completely.
    act(() => { resolveVisits?.(answer('forbidden')); });
    await wait(() => expect(kindRadios()).toHaveLength(2));
    expect(kindRadios().map(r => r.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('Module'), expect.stringContaining('Motion')]),
    );
    expect(kindRadios().some(r => r.textContent?.includes('Lot') || r.textContent?.includes('wafer'))).toBe(false);
  });

  it('2 & 3: auto-switches kind unless picked for text, distinguishes same-name wafers, paints colour swatch, and never moves rows on check', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(kindRadios().find(r => r.textContent?.includes('wafer'))?.textContent).toContain('3'));

    // Record Module option order before checking the last item ("LL1" or "PM1").
    const beforeLabels = options().map(el => el.textContent?.trim());
    expect(beforeLabels.length).toBeGreaterThanOrEqual(3);
    const lastIdx = beforeLabels.length - 1;
    act(() => { options()[lastIdx]!.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(1));

    // Order of rows in the picker must NOT move after checking!
    const afterLabels = options().map(el => el.textContent?.trim());
    expect(afterLabels).toEqual(beforeLabels);
    expect(options()[lastIdx]?.getAttribute('aria-selected')).toBe('true');

    // Type "W03" -> auto-switches to wafer kind, shows both W03 visits with distinguishing Lot + time.
    setInputValue(searchInput()!, 'W03');
    await wait(() => expect(kindRadios().find(r => r.textContent?.includes('wafer'))?.getAttribute('aria-checked')).toBe('true'));
    const waferOpts = options().filter(el => el.textContent?.includes('W03'));
    expect(waferOpts).toHaveLength(2);
    expect(waferOpts[0]?.textContent).not.toBe(waferOpts[1]?.textContent);
    expect(waferOpts[0]?.textContent).toContain('L398');
    expect(waferOpts[1]?.textContent).toContain('L399');

    // Explicitly pick Module for this same query -> stays on Module even with 0 matches.
    act(() => { kindRadios().find(r => r.textContent?.includes('Module'))?.click(); });
    await wait(() => expect(kindRadios().find(r => r.textContent?.includes('Module'))?.getAttribute('aria-checked')).toBe('true'));
  });

  it('4 & 5: selects and unselects search results in ONE undo step, puts every option inside listbox, and respects Space/IME', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(kindRadios().find(r => r.textContent?.includes('wafer'))?.textContent).toContain('3'));

    // Type "W0" -> matches W01, W03 (L398), W03 (L399) = 3 results.
    setInputValue(searchInput()!, 'W0');
    await wait(() => expect(options().some(el => el.textContent?.includes('검색 결과 3개'))).toBe(true));

    // Every [role="option"] in the document must be inside [role="listbox"].
    const allDocOptions = [...document.querySelectorAll('[role="option"]')];
    expect(allDocOptions.length).toBeGreaterThanOrEqual(4);
    for (const opt of allDocOptions) {
      expect(listbox()?.contains(opt)).toBe(true);
    }

    // Select all 3 via «검색 결과 3개» -> 3 lines added.
    const selectAllOpt = options().find(el => el.textContent?.includes('검색 결과 3개'))!;
    expect(selectAllOpt.getAttribute('aria-selected')).toBe('false');
    act(() => { selectAllOpt.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(3));
    expect(options().find(el => el.textContent?.includes('검색 결과 3개'))?.getAttribute('aria-selected')).toBe('true');

    // Unselect all 3 via «검색 결과 3개» -> 0 lines in ONE undo step!
    act(() => { options().find(el => el.textContent?.includes('검색 결과 3개'))!.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(0));

    // One Ctrl+Z (after clearing text so window undo triggers) restores all 3 lines at once!
    key(searchInput()!, 'Escape');
    expect(searchInput()?.value).toBe('');
    key(floatingWindow()!, 'z', { code: 'KeyZ', ctrlKey: true });
    await wait(() => expect(ruleRows()).toHaveLength(3));

    // One more Ctrl+Z removes all 3 lines at once (proving add-all was ALSO one undo step)!
    key(floatingWindow()!, 'z', { code: 'KeyZ', ctrlKey: true });
    await wait(() => expect(ruleRows()).toHaveLength(0));

    // Keyboard: ArrowDown activates first option, Space toggles it; without active option, Space is not prevented.
    const spaceFree = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    act(() => { searchInput()!.dispatchEvent(spaceFree); });
    expect(spaceFree.defaultPrevented).toBe(false);

    key(searchInput()!, 'ArrowDown');
    await wait(() => expect(searchInput()?.getAttribute('aria-activedescendant')).toBeTruthy());
    const spaceActive = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    act(() => { searchInput()!.dispatchEvent(spaceActive); });
    expect(spaceActive.defaultPrevented).toBe(true);
    await wait(() => expect(ruleRows()).toHaveLength(1));

    // Multi-paste with commas: exact matches listed, unmatched shown in danger alert.
    setInputValue(searchInput()!, 'VTM1, NO_SUCH_NAME');
    await wait(() => expect(floatingWindow()?.querySelector('[role="alert"][data-missing]')?.textContent).toContain('NO_SUCH_NAME'));
    expect(options().some(el => el.textContent?.includes('VTM1'))).toBe(true);
  });

  it('6 & 7: removes bottom-right highlight button, opens chosen-bar block above kinds with toolbar button, and hides it when typing', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));

    // Select a bar via keyboard on timeline plot.
    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(host.textContent).toContain('VTM1'));

    // Point 6: bottom-right «강조» menu button is gone.
    const summaryHighlightBtns = [...host.querySelectorAll<HTMLButtonElement>('button')]
      .filter(b => b.getAttribute('aria-haspopup') === 'menu' && b.textContent?.trim() === '강조');
    expect(summaryHighlightBtns).toHaveLength(0);

    // Point 7: toolbar «강조» opens window with list open and chosen bar's own names above kind choice.
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(listbox()).toBeTruthy());
    const chosenGroup = document.querySelector<HTMLElement>('[data-chosen-bar-targets]');
    expect(chosenGroup).toBeTruthy();
    const chosenRows = [...chosenGroup!.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(chosenRows.length).toBeGreaterThanOrEqual(2);
    expect(chosenRows[0]?.textContent).toContain('Module VTM1');
    expect(chosenRows[1]?.textContent).toContain('Motion');

    // Checking a chosen-bar row adds the highlight line immediately.
    act(() => { chosenRows[0]!.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(1));

    // Typing text hides the chosen-bar block.
    setInputValue(searchInput()!, 'PM1');
    await wait(() => expect(document.querySelector('[data-chosen-bar-targets]')).toBeNull());
  });

  it('C1 & C5: picker is in window DOM (not portaled), Tab reaches clear button and kinds while keeping list open, and ArrowDown reaches chosen-bar rows', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));

    // Select a bar so chosen-bar block is present.
    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(host.textContent).toContain('VTM1'));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(listbox()).toBeTruthy());

    // C5: listbox and kind tabs live inside the floating window's own DOM, not a portaled popover.
    expect(floatingWindow()?.contains(listbox())).toBe(true);
    expect(floatingWindow()?.contains(kindRadios()[0]!)).toBe(true);

    // C1: ArrowDown from search field navigates chosen-bar rows first.
    expect(document.activeElement).toBe(searchInput());
    key(searchInput()!, 'ArrowDown');
    const firstActiveId = searchInput()?.getAttribute('aria-activedescendant');
    expect(firstActiveId).toBeTruthy();
    const firstActiveEl = document.getElementById(firstActiveId!);
    expect(firstActiveEl?.closest('[data-chosen-bar-targets]')).toBeTruthy();

    // Tab reaches the kind group and can leave without moving the list.
    pressTab();
    expect(kindRadios().includes(document.activeElement as HTMLElement)).toBe(true);
    expect(listbox()).toBeTruthy();
    pressTab();
    expect(kindRadios().includes(document.activeElement as HTMLElement)).toBe(false);
    expect(listbox()).toBeTruthy();
  });

  it('C2 & C12: checked = painted (off line turns on in place, sets nav start for offscreen chosen bar, bulk select handles mixed/off in one undo)', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));

    // Select a bar, then pan time away so the bar is offscreen.
    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(host.textContent).toContain('VTM1'));
    // Zoom in and pan right so chosen bar is offscreen.
    key(timeline, '+');
    key(timeline, 'ArrowRight', { shiftKey: true });

    // Open toolbar highlight picker and check Module VTM1 via chosen-bar block.
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-chosen-bar-targets]')).toBeTruthy());
    const chosenOpts = () => [...document.querySelectorAll<HTMLElement>('[data-chosen-bar-targets] [role="option"]')];
    expect(chosenOpts().length).toBeGreaterThanOrEqual(2);
    act(() => { chosenOpts()[0]!.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    // Navigation start is set at the chosen bar -> row shows position (1/N), not just count.
    expect(ruleRows()[0]?.textContent).toMatch(/1\/\d+/);

    // Turn the line off in the highlight window.
    const eyeBtn = ruleRows()[0]!.querySelector<HTMLButtonElement>('button[aria-label*="끄기"]')!;
    act(() => { eyeBtn.click(); });
    await wait(() => expect(ruleRows()[0]?.getAttribute('aria-label')).toContain('꺼짐'));

    // The off line appears unchecked in the chosen-bar block.
    expect(chosenOpts()[0]?.getAttribute('aria-selected')).toBe('false');

    // Activating the off line via keyboard (ArrowDown + Enter) turns it ON in place (still 1 line, not removed, keeps nav start).
    key(searchInput()!, 'ArrowDown');
    key(searchInput()!, 'Enter');
    await wait(() => expect(ruleRows()[0]?.getAttribute('aria-label')).not.toContain('꺼짐'));
    expect(ruleRows()).toHaveLength(1);
    expect(ruleRows()[0]?.textContent).toMatch(/1\/\d+/);

    // C12: With one line off and one absent, search matching both shows mixed/unchecked and bulk-checks both in ONE undo step.
    act(() => { eyeBtn.click(); }); // turn VTM1 off again
    await wait(() => expect(ruleRows()[0]?.getAttribute('aria-label')).toContain('꺼짐'));
    setInputValue(searchInput()!, 'VTM1, PM1');
    await wait(() => expect(options().some(el => el.textContent?.includes('검색 결과 2개'))).toBe(true));
    const vtmOpt = options().find(el => el.textContent?.includes('VTM1'))!;
    expect(vtmOpt.getAttribute('aria-selected')).toBe('false');

    const bulkOpt = options().find(el => el.textContent?.includes('검색 결과 2개'))!;
    act(() => { bulkOpt.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(2));
    expect(ruleRows().every(r => !r.getAttribute('aria-label')?.includes('꺼짐'))).toBe(true);

    // One undo reverts both turning VTM1 on and adding PM1.
    key(searchInput()!, 'Escape');
    expect(searchInput()?.value).toBe('');
    key(floatingWindow()!, 'z', { code: 'KeyZ', ctrlKey: true });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    expect(ruleRows()[0]?.getAttribute('aria-label')).toContain('꺼짐');
  });

  it.each<[string, string, Partial<HighlightWindowProps>]>([
    ['a name that was not found', '찾을 수 없음: NO_SUCH_A, NO_SUCH_B', { draft: { text: 'NO_SUCH_A, NO_SUCH_B' } }],
    ['the line limit', '50', { onAddMany: () => ({ full: true }) as ReturnType<HighlightWindowProps['onAddMany']> }],
    ['a failed read', 'links failed', { notices: [retryNotice('links failed', 'failed')] }],
    ['a refused read', 'wafer refused', { waferDenied: true, notices: [retryNotice('wafer refused', 'denied')] }],
  ])('C3: %s is said in the picker, outside what scrolls with the list', (_, text, over) => {
    const body = renderHighlightWindow(420, 4, undefined, over);
    if (over.onAddMany) act(() => { options().find(option => option.textContent?.includes('Fixture Module'))!.click(); });
    const message = body.querySelector<HTMLElement>('[data-picker-messages]')!;
    expect(message.textContent).toContain(text);
    expect(Boolean(message.querySelector('button'))).toBe(Boolean(over.notices));
    const picker = message.closest('[data-picker-dropdown]')!;
    expect(picker.contains(listbox())).toBe(true);
    // A message inside the list's scroller leaves the view with the list.
    expect(listbox()!.closest('.overflow-y-auto')!.contains(message)).toBe(false);
    expect(picker.contains(body.querySelector('ul'))).toBe(false);
  });

  it('C3: a failed read with its button stands before the unmatched names of a mixed paste', async () => {
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(defaultVisits));
      if (req.endpoint === 'mcc.waferLinks') return answer('error');
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));
    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-picker-messages] button')).toBeTruthy());
    const retry = document.querySelector<HTMLButtonElement>('[data-picker-messages] button')!;

    setInputValue(searchInput()!, 'VTM1, NO_SUCH_NAME');
    await wait(() => expect(document.querySelector('[data-missing]')).toBeTruthy());
    expect(options().some(option => option.textContent?.includes('VTM1'))).toBe(true);
    // The smallest strip holds its first row only.
    const messages = [...document.querySelector('[data-picker-messages]')!.children];
    expect(messages).toHaveLength(2);
    expect(messages[0]!.contains(retry)).toBe(true);
    expect(messages[1]!.textContent).toContain('NO_SUCH_NAME');
  });

  it.each([
    ['reveals the focused chosen row that a late link failure pushed out of a 160 px dock', 'none', 1],
    ['leaves the focused chosen row where the person scrolled it away when a late link failure comes', 'pane', 0],
    ['reveals the focused chosen row after the person scrolled only the candidates', 'candidates', 1],
    ['reveals the focused chosen row after a scroll that no hand made', 'program', 1],
  ])('C18: %s', async (_, scrolled, reveals) => {
    const observed: { target: Element; callback: ResizeObserverCallback }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) { observed.push({ target, callback: this.callback }); }
      unobserve() {}
      disconnect() {}
    });
    // Overlay scrollbars: the body and the list keep their size, and only the picker grows by the message.
    const pickerHeight = () => document.querySelector('.mcc-highlight-messages') ? 88 : 47;
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.matches('.mcc-highlight-body')) return 88;
      if (this.matches('.mcc-highlight-list')) return 47;
      if (this.matches('.mcc-highlight-picker')) return pickerHeight();
      return this.querySelector(':scope > ul') ? 32 : 0;
    });
    let failLinks: (() => void) | undefined;
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(defaultVisits));
      if (req.endpoint === 'mcc.waferLinks') return new Promise(resolve => { failLinks = () => resolve(answer('error')); });
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));
    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(Boolean(failLinks)).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(options().some(option => option.textContent?.includes('Module VTM1'))).toBe(true));
    act(() => { options().find(option => option.textContent?.includes('Module VTM1'))!.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    await wait(() => expect(document.querySelector('.mcc-highlight-messages')).toBeNull());

    const picker = document.querySelector('.mcc-highlight-picker')!;
    const pickerResized = () => act(() => {
      observed.filter(entry => entry.target === picker).forEach(entry => entry.callback([], {} as ResizeObserver));
    });
    pickerResized(); // The reading message left.
    const row = ruleRows()[0]!;
    const pane = row.closest<HTMLElement>('.overflow-y-auto')!;
    const reveal = vi.fn();
    row.scrollIntoView = reveal;
    pane.style.overflowY = 'auto'; // jsdom has no stylesheet.
    pane.getBoundingClientRect = () => new DOMRect(0, pickerHeight() + 8, 320, 33);
    row.getBoundingClientRect = () => new DOMRect(0, pickerHeight() + 8 - pane.scrollTop, 320, 32);
    act(() => { row.focus(); });
    if (scrolled !== 'none') act(() => {
      const scroller = scrolled === 'candidates' ? document.querySelector('.mcc-highlight-list')! : pane;
      if (scrolled !== 'program') scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      if (scroller === pane) pane.scrollTop = 40;
      scroller.dispatchEvent(new Event('scroll'));
    });

    await act(async () => { failLinks?.(); });
    await wait(() => expect(document.querySelector('[data-picker-messages] button')).toBeTruthy());
    pickerResized();
    expect(document.activeElement === row).toBe(true);
    expect(reveal).toHaveBeenCalledTimes(reveals);
  });

  it('C18: reveals the focused chosen row that a growing line above pushed out of its pane', async () => {
    const observed: { target: Element; callback: ResizeObserverCallback }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) { observed.push({ target, callback: this.callback }); }
      unobserve() {}
      disconnect() {}
    });
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    for (const name of ['PM1', 'VTM1']) {
      await wait(() => expect(options().some(option => option.textContent?.includes(name))).toBe(true));
      act(() => { options().find(option => option.textContent?.includes(name))!.click(); });
    }
    await wait(() => expect(ruleRows()).toHaveLength(2));
    // Every pane keeps its size; only the lines inside grow.
    let linesHeight = 64;
    const lines = ruleRows()[0]!.closest('ul')!;
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this === lines ? linesHeight : 33;
    });
    const resized = () => act(() => {
      observed.filter(entry => entry.target === lines).forEach(entry => entry.callback([], {} as ResizeObserver));
    });
    resized();
    const row = ruleRows()[1]!;
    const reveal = vi.fn();
    row.scrollIntoView = reveal;
    act(() => { row.focus(); });
    reveal.mockClear();

    linesHeight = 82;
    resized();
    expect(document.activeElement === row).toBe(true);
    expect(reveal).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
  });

  it('C4: IME gets Escape first, then Escape clears search and closes the window', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(listbox()).toBeTruthy());

    setInputValue(searchInput()!, 'VTM');
    await wait(() => expect(searchInput()?.value).toBe('VTM'));

    // Real composition events: Escape during composition does NOT close picker or clear text.
    act(() => {
      searchInput()!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      searchInput()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }));
      searchInput()!.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    expect(listbox()).toBeTruthy();
    expect(searchInput()?.value).toBe('VTM');

    const picker = listbox();
    // Ordinary Escape clears the text and keeps the list and focus.
    key(searchInput()!, 'Escape');
    expect(listbox() === picker).toBe(true);
    expect(floatingWindow()).toBeTruthy();
    expect(searchInput()?.value).toBe('');
    expect(document.activeElement).toBe(searchInput());

    // Escape on empty search closes the window.
    key(searchInput()!, 'Escape');
    await wait(() => expect(floatingWindow()).toBeNull());
  });

  it('C6: keeps active virtual option mounted when scrolled past overscan and sets aria-posinset/aria-setsize', async () => {
    const manyVisits: MccWaferVisitRow[] = Array.from({ length: 120 }, (_, i) => ({
      visitId: `v${i}`,
      waferName: `W${String(i).padStart(3, '0')}`,
      lotId: `L${Math.floor(i / 10)}`,
      enteredAt: wallClockEpochMs('2026-09-25T09:01:00')! + i * 1000,
      enteredState: 'known',
      leftAt: null,
      leftState: 'outside',
    }));
    load(defaultQuery(manyVisits));
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(kindRadios().find(r => r.textContent?.includes('wafer'))?.textContent).toContain('120'));

    act(() => { kindRadios().find(r => r.textContent?.includes('wafer'))!.click(); });
    await wait(() => expect(options().length).toBeGreaterThan(0));

    // Activate first wafer row.
    key(searchInput()!, 'ArrowDown');
    const activeId = searchInput()?.getAttribute('aria-activedescendant');
    expect(activeId).toBeTruthy();
    const activeEl = document.getElementById(activeId!);
    expect(activeEl).toBeTruthy();
    expect(activeEl?.getAttribute('aria-posinset')).toBe('1');
    expect(activeEl?.getAttribute('aria-setsize')).toBe('120');

    // Scroll far down past overscan.
    const scroller = listbox()!.closest<HTMLElement>('.overflow-y-auto')!;
    act(() => {
      Object.defineProperty(scroller, 'scrollTop', { value: 2500, configurable: true, writable: true });
      scroller.dispatchEvent(new Event('scroll'));
    });

    // Active option MUST still be mounted in the DOM inside listbox!
    const stillMounted = document.getElementById(activeId!);
    expect(stillMounted).toBeTruthy();
    expect(listbox()?.contains(stillMounted)).toBe(true);

    // Adding that name does not pull the viewport back to the pinned option.
    key(searchInput()!, 'Enter');
    expect(ruleRows()).toHaveLength(1);
    expect(scroller.scrollTop).toBe(2500);
  });

  it('C7: chosen-bar block fixes its height at 4.5 rows while links load so arriving names never shift rows below', async () => {
    let resolveLinks: ((reply: MenuQueryResponse<unknown>) => void) | undefined;
    load(req => {
      if (req.endpoint === 'mcc.waferVisits') return Promise.resolve(good(packVisits(defaultVisits)));
      if (req.endpoint === 'mcc.waferLinks') return new Promise(resolve => { resolveLinks = resolve; });
      return Promise.resolve(baseFixture(req));
    });
    await wait(() => expect(drawn()).toBe(true));

    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(host.textContent).toContain('VTM1'));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-chosen-bar-targets]')).toBeTruthy());
    const chosenGroup = document.querySelector<HTMLElement>('[data-chosen-bar-targets]')!;
    const heightWhileLoading = chosenGroup.style.height;
    expect(heightWhileLoading).toBe('134px');

    // Now deliver linked wafers -> height stays fixed at 134px!
    act(() => { resolveLinks?.(good(packLinks(FROM))); });
    await wait(() => expect(chosenGroup.querySelectorAll('[role="option"]').length).toBeGreaterThanOrEqual(4));
    expect(chosenGroup.style.height).toBe(heightWhileLoading);
  });

  it('C10: mixed-kind paste names each row kind, and same-name unknown wafers keep a non-shrinking disambiguator and full title', async () => {
    const collidingVisits: MccWaferVisitRow[] = [
      { visitId: 'vis-alpha', waferName: 'W99', lotId: null, enteredAt: null, enteredState: 'unknown', leftAt: null, leftState: 'outside' },
      { visitId: 'vis-beta', waferName: 'W99', lotId: null, enteredAt: null, enteredState: 'unknown', leftAt: null, leftState: 'outside' },
    ];
    load(async req => {
      if (req.endpoint === 'mcc.summary') {
        const base = baseFixture(req);
        const rows = base.data as MccSummaryRow[];
        // Add a Module named "Transfer" to collide with Motion "Transfer".
        return good([...rows, { ...rows[0]!, moduleId: 'mod-transfer', moduleName: 'Transfer', moduleType: 'PM', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 }]);
      }
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(collidingVisits));
      if (req.endpoint === 'mcc.waferLinks') return good(packLinks((req.params as MccBarsParams).from));
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(kindRadios().find(r => r.textContent?.includes('wafer'))?.textContent).toContain('2'));

    // Multi-paste mixing Module and Motion named "Transfer":
    setInputValue(searchInput()!, 'Transfer, VTM1');
    await wait(() => expect(options().filter(el => el.textContent?.includes('Transfer'))).toHaveLength(2));
    const transferTexts = options().filter(el => el.textContent?.includes('Transfer')).map(el => el.textContent?.trim());
    expect(transferTexts).toEqual(expect.arrayContaining([
      expect.stringContaining('Module'),
      expect.stringContaining('Motion'),
    ]));

    // Same-name unknown wafers: non-shrinking disambiguator element and full title carry visitId.
    setInputValue(searchInput()!, 'W99');
    await wait(() => expect(options().filter(el => el.textContent?.includes('W99'))).toHaveLength(2));
    const w99Opts = options().filter(el => el.textContent?.includes('W99'));
    const disambiguators = w99Opts.map(opt => opt.querySelector<HTMLElement>('[data-disambiguator]'));
    expect(disambiguators[0]?.textContent).toContain('vis-alpha');
    expect(disambiguators[1]?.textContent).toContain('vis-beta');
    expect(disambiguators[0]?.className).toContain('shrink-0');
    expect(disambiguators[1]?.className).toContain('shrink-0');
    const titles = w99Opts.map(opt => [...opt.querySelectorAll('[title]')].map(el => el.getAttribute('title')).join(' '));
    expect(titles[0]).toContain('vis-alpha');
    expect(titles[1]).toContain('vis-beta');
  });

  it('C6: injective DOM IDs resolve active descendant to the exact row Enter acts on for spaces, _, % and Korean', async () => {
    const trickyVisits: MccWaferVisitRow[] = [
      { visitId: 'v-sp', waferName: '웨이퍼 1', lotId: 'L A', enteredAt: wallClockEpochMs('2026-09-25T09:01:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
      { visitId: 'v-us', waferName: '웨이퍼_201', lotId: 'L_20A', enteredAt: wallClockEpochMs('2026-09-25T09:02:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
      { visitId: 'v-pc', waferName: '웨이퍼%201', lotId: 'L%20A', enteredAt: wallClockEpochMs('2026-09-25T09:03:00'), enteredState: 'known', leftAt: null, leftState: 'outside' },
    ];
    load(defaultQuery(trickyVisits));
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(kindRadios().find(r => r.textContent?.includes('Lot'))?.textContent).toContain('3'));

    // Check Lot options: L A, L_20A, L%20A must have distinct DOM IDs and Enter acts on the resolved element.
    act(() => { kindRadios().find(r => r.textContent?.includes('Lot'))!.click(); });
    await wait(() => expect(options()).toHaveLength(3));
    const lotIds = options().map(el => el.id);
    expect(new Set(lotIds).size).toBe(3);

    // ArrowDown to second Lot (L_20A) and assert activeId resolves to L_20A and Enter adds L_20A.
    key(searchInput()!, 'ArrowDown');
    key(searchInput()!, 'ArrowDown');
    const activeLotId = searchInput()?.getAttribute('aria-activedescendant');
    expect(activeLotId).toBeTruthy();
    const activeLotEl = document.getElementById(activeLotId!);
    expect(activeLotEl?.textContent).toContain('L_20A');
    key(searchInput()!, 'Enter');
    await wait(() => expect(ruleRows()).toHaveLength(1));
    expect(ruleRows()[0]?.textContent).toContain('Lot L_20A');

    // Check Korean wafer names with space, _, %:
    act(() => { kindRadios().find(r => r.textContent?.includes('wafer'))!.click(); });
    await wait(() => expect(options()).toHaveLength(3));
    expect(new Set(options().map(el => el.id)).size).toBe(3);
    key(searchInput()!, 'ArrowDown');
    key(searchInput()!, 'ArrowDown');
    const activeWaferId = searchInput()?.getAttribute('aria-activedescendant');
    expect(document.getElementById(activeWaferId!)?.textContent).toContain('웨이퍼_201');
    key(searchInput()!, 'Enter');
    await wait(() => expect(ruleRows()).toHaveLength(2));
    expect(ruleRows()[0]?.textContent).toContain('웨이퍼_201');
  });

  it('C2: offscreen chosen bar with failed links shows reason and 다시 in picker messages, retries on click and window reopen, and records nav start', async () => {
    let linkAttempts = 0;
    let failLinks = true;
    // Give the timeline plot and overview real dimensions so Ctrl+Wheel zoom and Shift+Wheel pan actually move the visible time window.
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return new DOMRect(0, 0, 800, 300);
      return origRect.call(this);
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return 800;
      return 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return 300;
      return 0;
    });
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(defaultVisits));
      if (req.endpoint === 'mcc.waferLinks') {
        linkAttempts += 1;
        if (failLinks) return answer('error');
        return good(packLinks((req.params as MccBarsParams).from));
      }
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));

    // Select the 2nd VTM1 bar (vtm-only in row VTM1 Work at 09:06:10..09:07:10; domain is 09:00..09:10) via keyboard.
    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'ArrowDown');
    key(timeline, 'Enter');
    await wait(() => expect(host.querySelector('section[aria-label="선택 요약"]')?.textContent).toContain('Work'));

    const overviewSlider = () => timeline.querySelector('[data-timeline-track]')?.closest<HTMLElement>('[role="slider"]') ?? null;
    const domainEndMs = wallClockEpochMs(SHORT_TO)!;
    const visibleRange = () => {
      const el = overviewSlider();
      const rawNow = el?.getAttribute('aria-valuenow');
      const rawMax = el?.getAttribute('aria-valuemax');
      if (rawNow == null || rawMax == null) return null;
      const start = Number(rawNow);
      const max = Number(rawMax);
      return { start, end: start + (domainEndMs - max) };
    };
    const vtmOnlyStart = wallClockEpochMs('2026-09-25T09:06:10')!;
    const vtmOnlyEnd = wallClockEpochMs('2026-09-25T09:07:10')!;
    let beforePan: { start: number; end: number } | null = null;
    await wait(() => {
      beforePan = visibleRange();
      expect(beforePan).not.toBeNull();
    });

    // Zoom in and pan left with real wheel inputs so vtm-only (09:06:10..09:07:10) is outside the visible view!
    const canvas = host.querySelector<HTMLCanvasElement>('canvas[role="img"]')!;
    for (let i = 0; i < 4; i++) {
      act(() => {
        canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -300, clientX: 250, clientY: 40, bubbles: true, cancelable: true }));
      });
    }
    for (let i = 0; i < 4; i++) {
      act(() => {
        canvas.dispatchEvent(new WheelEvent('wheel', { shiftKey: true, deltaY: -400, clientX: 300, clientY: 40, bubbles: true, cancelable: true }));
      });
    }
    await wait(() => {
      const after = visibleRange();
      expect(after).not.toBeNull();
      expect(after!.end - after!.start).toBeLessThan(beforePan!.end - beforePan!.start);
      expect(after!.end < vtmOnlyStart || after!.start > vtmOnlyEnd).toBe(true);
    });

    // Wait for initial failed link read, then open Highlight picker: opening must ask again automatically,
    // and once failed must show reason and «다시» in messages (with no dummy rows).
    await wait(() => expect(linkAttempts).toBeGreaterThanOrEqual(1));
    const attemptsBeforeOpen = linkAttempts;
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(linkAttempts).toBeGreaterThan(attemptsBeforeOpen));
    await wait(() => expect(document.querySelector('[data-picker-messages]')?.textContent).toContain('wafer 연결을 읽지 못함'));
    const messagesEl = document.querySelector<HTMLElement>('[data-picker-messages]')!;
    const retryBtn = [...messagesEl.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => b.textContent?.trim() === '다시 읽기');
    expect(retryBtn).toBeTruthy();
    // No dummy disabled wafer/Lot rows inside chosen-bar block.
    expect(document.querySelectorAll('[data-chosen-bar-targets] [role="option"]')).toHaveLength(2);

    // Clicking «다시» retries the read. Reopening the window asks again after a failure.
    const attemptsBeforeClick = linkAttempts;
    act(() => { retryBtn!.click(); });
    await wait(() => expect(linkAttempts).toBeGreaterThan(attemptsBeforeClick));
    await wait(() => expect(document.querySelector('[data-picker-messages]')?.textContent).toContain('wafer 연결을 읽지 못함'));

    const attemptsBeforeReopen = linkAttempts;
    failLinks = false;
    key(searchInput()!, 'Escape');
    await wait(() => expect(floatingWindow()).toBeNull());
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(linkAttempts).toBeGreaterThan(attemptsBeforeReopen));
    await wait(() => expect(document.querySelectorAll('[data-chosen-bar-targets] [role="option"]').length).toBeGreaterThanOrEqual(4));

    // Checking Module VTM1 from chosen-bar block while bar is offscreen sets walk at 2/2 (vtm-only).
    const chosenVtm = [...document.querySelectorAll<HTMLElement>('[data-chosen-bar-targets] [role="option"]')]
      .find(el => el.textContent?.includes('Module VTM1'))!;
    act(() => { chosenVtm.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    expect(ruleRows()[0]?.textContent).toContain('2/2');

    // Prove the shared applyBarHighlight writes lineStarts (removing nextStarts.set must fail this):
    // uncheck Module VTM1, clear selection with Escape on timeline, focus vtm-only without selecting, and trigger highlight via Shift+F10.
    act(() => { chosenVtm.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(0));

    act(() => { timeline.focus(); });
    key(timeline, 'Escape'); // deselect bar
    await wait(() => expect(host.querySelector('section[aria-label="선택 요약"]')?.textContent ?? '').not.toContain('Work'));
    for (let i = 0; i < 6; i++) {
      act(() => {
        canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: 400, clientX: 300, clientY: 40, bubbles: true, cancelable: true }));
      });
    }
    await wait(() => {
      const r = visibleRange();
      expect(r && r.end > vtmOnlyStart).toBe(true);
    });
    key(timeline, 'ArrowRight');
    key(timeline, 'ArrowDown'); // focus vtm-only WITHOUT selecting (selected is null!)
    key(timeline, 'F10', { shiftKey: true });
    await wait(() => expect(document.querySelector('[role="menuitem"]')).toBeTruthy());
    const menuVtm = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('Module VTM1'))!;
    act(() => { menuVtm.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    // Only passes because applyBarHighlight wrote lineStarts.set(lineId, barId)!
    expect(ruleRows()[0]?.textContent).toContain('2/2');
  });

  it('C13: the picker scrolls inside the constrained window and the resize strip remains reachable', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));

    // Select a bar so chosen-bar block is shown.
    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(host.textContent).toContain('VTM1'));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-picker-dropdown]')).toBeTruthy());

    // The south resize strip stays above the window body.
    const southHandle = floatingWindow()?.querySelector<HTMLElement>('[data-resize="s"]');
    expect(southHandle).toBeTruthy();
    expect(southHandle?.className).toContain('z-30');

    const dropdown = document.querySelector<HTMLElement>('[data-picker-dropdown]')!;
    const body = dropdown.closest<HTMLElement>('section[aria-label="강조 줄"]')!;
    const pickerPane = listbox()!.closest('.overflow-y-auto');
    expect(pickerPane === body).toBe(false);

    // Shrink the window and move it to the bottom of the plot.
    const titleBar = floatingWindow()!.querySelector<HTMLElement>('[role="group"][aria-label="강조 창 옮기기"]')!;
    act(() => { titleBar.focus(); });
    for (let i = 0; i < 6; i++) key(titleBar, 'ArrowUp', { altKey: true, shiftKey: true });
    for (let i = 0; i < 8; i++) key(titleBar, 'ArrowDown', { shiftKey: true });
    await wait(() => expect(document.querySelector('[data-picker-dropdown]')).toBeTruthy());

    expect(listbox()!.closest('.overflow-y-auto') === pickerPane).toBe(true);
    expect(pickerPane?.parentElement === dropdown && dropdown.parentElement === body).toBe(true);
  });

  it('keeps a candidate and link recovery reachable in the picker after the dock shrinks to 160 px', async () => {
    const observers = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) { observers.set(target, this.callback); }
      unobserve() {}
      disconnect() {}
    });
    load(async req => {
      if (req.endpoint === 'mcc.waferLinks') return answer('error');
      if (req.endpoint === 'mcc.waferVisits') return new Promise(() => {});
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));
    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-picker-messages] button')).toBeTruthy());
    const pickerPane = listbox()!.closest('.overflow-y-auto');

    const chart = floatingWindow()!.parentElement!.parentElement!;
    const resize = observers.get(chart)!;
    expect(resize).toBeTypeOf('function');
    act(() => {
      resize([{
        target: chart, contentRect: new DOMRect(0, 0, 260, 160),
        borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [],
      }], {} as ResizeObserver);
    });
    expect(floatingWindow()?.getAttribute('data-floating-mode')).toBe('fill');
    const picker = floatingWindow()!.querySelector<HTMLElement>('[data-picker-dropdown]')!;
    const body = picker.closest('section[aria-label]')!;
    const candidate = options().find(option => option.textContent?.includes('Module VTM1'))!;
    expect(Boolean(candidate)).toBe(true);
    expect(candidate.closest('.overflow-y-auto') === pickerPane).toBe(true);
    const retry = picker.querySelector<HTMLButtonElement>('[data-picker-messages] button')!;
    expect(retry.textContent).toContain('다시 읽기');
    expect(pickerPane!.contains(retry)).toBe(false);
    act(() => { candidate.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    const chosenPane = ruleRows()[0]?.closest('.overflow-y-auto');
    expect(chosenPane?.parentElement === body && chosenPane !== pickerPane).toBe(true);
    setInputValue(searchInput()!, 'NO_SUCH_NAME');
    expect(retry.isConnected).toBe(true);
    expect(picker.textContent?.match(/wafer 방문 목록 읽는 중/g)).toHaveLength(1);
  });

  it('C14 & C15: real deferred denial clears active chosen wafer row, moves focus from disappeared kind radio to search input, and never steals moved focus', async () => {
    const TWO_CHUNK_TO = '2026-09-25T09:40:00';
    let resolveSecondLinks: ((reply: MenuQueryResponse<unknown>) => void) | undefined;
    const params = new URLSearchParams({ v: '1', scopeId: SCOPE_A, from: FROM, to: TWO_CHUNK_TO });
    params.append('selectedEquipmentIds', EQ);
    window.history.replaceState(null, '', `/mars/mcc?${params}`);
    const adapter = testAdapter({
      session: () => session,
      menuQuery: req => {
        if (req.endpoint === 'mcc.waferVisits') return Promise.resolve(good(packVisits(defaultVisits)));
        if (req.endpoint === 'mcc.waferLinks') {
          const from = (req.params as MccBarsParams).from;
          if (from === '2026-09-25T09:30:00') return new Promise(resolve => { resolveSecondLinks = resolve; });
          return Promise.resolve(good(packLinks(from)));
        }
        return Promise.resolve(baseFixture(req));
      },
    });
    act(() => root.render(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={adapter}>
          <MccPage />
        </PlatformProvider>
      </I18nProvider>,
    ));
    await wait(() => expect(drawn()).toBe(true));

    // Select a bar in chunk 1 so chosen-bar block has its wafer & Lot rows.
    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(host.textContent).toContain('VTM1'));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelectorAll('[data-chosen-bar-targets] [role="option"]').length).toBeGreaterThanOrEqual(4));

    // Add a wafer line so chunk 2's waferLinks request is dispatched and held in resolveSecondLinks.
    const chosenWafer = [...document.querySelectorAll<HTMLElement>('[data-chosen-bar-targets] [role="option"]')]
      .find(el => el.textContent?.includes('wafer'))!;
    act(() => { chosenWafer.click(); });
    await wait(() => expect(resolveSecondLinks).toBeDefined());

    // Move active descendant onto the chosen wafer row, and move keyboard focus to the wafer kind radio.
    key(searchInput()!, 'ArrowDown');
    key(searchInput()!, 'ArrowDown');
    key(searchInput()!, 'ArrowDown');
    key(searchInput()!, 'ArrowDown');
    const activeWaferId = searchInput()?.getAttribute('aria-activedescendant');
    expect(activeWaferId).toBeTruthy();
    expect(document.getElementById(activeWaferId!)?.textContent).toContain('wafer');

    const waferRadio = kindRadios().find(r => r.textContent?.includes('wafer'))!;
    act(() => { waferRadio.focus(); });
    expect(document.activeElement).toBe(waferRadio);

    // Deliver a REAL forbidden response for chunk 2 -> wafer access is denied unconditionally!
    act(() => { resolveSecondLinks?.(answer('forbidden')); });
    await wait(() => expect(document.querySelectorAll('[data-chosen-bar-targets] [role="option"]')).toHaveLength(2));
    expect(kindRadios()).toHaveLength(2);
    expect(searchInput()?.getAttribute('aria-activedescendant')).toBeNull();
    expect(document.activeElement).toBe(searchInput());
  });

  it.each([
    ['Lot', 'NO_MATCH', null], ['wafer', 'NO_MATCH', null],
    ['Lot', 'Work', 'Motion'], ['wafer', 'Work', 'Motion'],
  ] as const)('Q1: a late refusal ends a %s pick for «%s», so the kind shown after it is nobody\'s choice', async (picked, text, found) => {
    const TWO_CHUNK_TO = '2026-09-25T09:40:00';
    let resolveSecondLinks: ((reply: MenuQueryResponse<unknown>) => void) | undefined;
    const params = new URLSearchParams({ v: '1', scopeId: SCOPE_A, from: FROM, to: TWO_CHUNK_TO });
    params.append('selectedEquipmentIds', EQ);
    window.history.replaceState(null, '', `/mars/mcc?${params}`);
    const adapter = testAdapter({
      session: () => session,
      menuQuery: req => {
        if (req.endpoint === 'mcc.waferVisits') return Promise.resolve(good(packVisits(defaultVisits)));
        if (req.endpoint === 'mcc.waferLinks') {
          const from = (req.params as MccBarsParams).from;
          if (from === '2026-09-25T09:30:00') return new Promise(resolve => { resolveSecondLinks = resolve; });
          return Promise.resolve(good(packLinks(from)));
        }
        return Promise.resolve(baseFixture(req));
      },
    });
    act(() => root.render(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={adapter}>
          <MccPage />
        </PlatformProvider>
      </I18nProvider>,
    ));
    await wait(() => expect(drawn()).toBe(true));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(kindRadios().find(r => r.textContent?.includes('wafer'))?.textContent).toContain('3'));
    act(() => { kindRadios().find(r => r.textContent?.includes('wafer'))!.click(); });
    await wait(() => expect(options().length).toBeGreaterThan(0));
    act(() => { options()[0]!.click(); });
    await wait(() => expect(resolveSecondLinks).toBeDefined());

    setInputValue(searchInput()!, text);
    // Pressing the kind already shown is no pick, so come from another one.
    act(() => { kindRadios().find(r => r.textContent?.includes('Module'))!.click(); });
    act(() => { kindRadios().find(r => r.textContent?.includes(picked))!.click(); });
    expect(listbox()?.textContent).toContain('일치하는 이름이 없습니다.');

    act(() => { resolveSecondLinks?.(answer('forbidden')); });
    await wait(() => expect(kindRadios()).toHaveLength(2));
    expect(listbox()?.textContent).not.toContain('일치하는 이름이 없습니다.');
    if (found) {
      expect(kindRadios().find(r => r.getAttribute('aria-checked') === 'true')?.textContent).toContain(found);
      expect(options().some(el => el.textContent?.includes(text))).toBe(true);
    } else {
      expect(listbox()?.textContent).toContain(`확인하지 못함: ${text}`);
      // A kind the person picks now can be read without the visit list.
      act(() => { kindRadios().find(r => r.textContent?.includes('Motion'))!.click(); });
      expect(listbox()?.textContent).toContain('일치하는 이름이 없습니다.');
    }
  });

  it('C14 negative: denial never steals focus if the user already moved focus away from the disappearing kind radio', async () => {
    const TWO_CHUNK_TO = '2026-09-25T09:40:00';
    let resolveSecondLinks: ((reply: MenuQueryResponse<unknown>) => void) | undefined;
    const params = new URLSearchParams({ v: '1', scopeId: SCOPE_A, from: FROM, to: TWO_CHUNK_TO });
    params.append('selectedEquipmentIds', EQ);
    window.history.replaceState(null, '', `/mars/mcc?${params}`);
    const adapter = testAdapter({
      session: () => session,
      menuQuery: req => {
        if (req.endpoint === 'mcc.waferVisits') return Promise.resolve(good(packVisits(defaultVisits)));
        if (req.endpoint === 'mcc.waferLinks') {
          const from = (req.params as MccBarsParams).from;
          if (from === '2026-09-25T09:30:00') return new Promise(resolve => { resolveSecondLinks = resolve; });
          return Promise.resolve(good(packLinks(from)));
        }
        return Promise.resolve(baseFixture(req));
      },
    });
    act(() => root.render(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={adapter}>
          <MccPage />
        </PlatformProvider>
      </I18nProvider>,
    ));
    await wait(() => expect(drawn()).toBe(true));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(kindRadios().find(r => r.textContent?.includes('wafer'))?.textContent).toContain('3'));
    act(() => { kindRadios().find(r => r.textContent?.includes('wafer'))!.click(); });
    await wait(() => expect(options().length).toBeGreaterThan(0));
    act(() => { options()[0]!.click(); });
    await wait(() => expect(resolveSecondLinks).toBeDefined());

    const waferRadio = kindRadios().find(r => r.textContent?.includes('wafer'))!;
    act(() => { waferRadio.focus(); });
    // Move focus to the window close button BEFORE denial arrives.
    const closeBtn = floatingWindow()!.querySelector<HTMLButtonElement>('button[aria-label="닫기"]')!;
    act(() => { closeBtn.focus(); });
    expect(document.activeElement).toBe(closeBtn);

    act(() => { resolveSecondLinks?.(answer('forbidden')); });
    await wait(() => expect(kindRadios()).toHaveLength(2));
    expect(document.activeElement).toBe(closeBtn);
  });

  it('C2: chosen bar with chunk_version_changed does not auto-refresh summary on open, and too_large says to shorten the period', async () => {
    let summaryCalls = 0;
    let linkCalls = 0;
    let linkReply: () => MenuQueryResponse<unknown> = () => ({ ...answer('error'), message: 'chunk_version_changed' });
    load(async req => {
      if (req.endpoint === 'mcc.summary') summaryCalls += 1;
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(defaultVisits));
      if (req.endpoint === 'mcc.waferLinks') { linkCalls += 1; return linkReply(); }
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));

    // Select a bar in Module basis (no wafer/Lot highlight line yet).
    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(linkCalls).toBe(1));
    const summaryBeforeOpen = summaryCalls;

    // Opening Highlight on a chunk_version_changed bar must NOT auto-refresh mcc.summary.
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-picker-messages]')).toBeTruthy());
    expect(summaryCalls).toBe(summaryBeforeOpen);
    expect(document.querySelector('[data-picker-messages]')?.textContent).toContain('기간 요약 다시 읽기');

    // Close picker and test too_large on a fresh query.
    act(() => { root.unmount(); });
    root = createRoot(host);
    linkCalls = 0;
    linkReply = () => answer('too_large');
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(defaultVisits));
      if (req.endpoint === 'mcc.waferLinks') { linkCalls += 1; return linkReply(); }
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));
    const timeline2 = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline2.focus(); });
    key(timeline2, 'ArrowRight');
    key(timeline2, 'Enter');
    await wait(() => expect(linkCalls).toBe(1));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-picker-messages]')).toBeTruthy());
    expect(linkCalls).toBe(1);
    expect(document.querySelector('[data-picker-messages]')?.textContent).toContain('조회 기간을 줄이세요');
    expect(document.querySelector('[data-picker-messages] button')).toBeNull();
  });

  it('C16: late message appearing after chosen-bar link failure does not shrink the chosen block height', async () => {
    let failLinks: (() => void) | undefined;
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(defaultVisits));
      if (req.endpoint === 'mcc.waferLinks') {
        return new Promise(resolve => { failLinks = () => resolve(answer('error')); });
      }
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));

    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(Boolean(failLinks)).toBe(true));

    // Resize and move the window before the pending link read fails.
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-chosen-bar-targets]')).toBeTruthy());
    const titleBar = floatingWindow()!.querySelector<HTMLElement>('[role="group"][aria-label="강조 창 옮기기"]')!;
    act(() => { titleBar.focus(); });
    for (let i = 0; i < 4; i++) key(titleBar, 'ArrowUp', { altKey: true, shiftKey: true });
    for (let i = 0; i < 2; i++) key(titleBar, 'ArrowDown', { altKey: true, shiftKey: true });
    for (let i = 0; i < 12; i++) key(titleBar, 'ArrowDown', { shiftKey: true });
    await wait(() => expect(document.querySelector('[data-chosen-bar-targets]')).toBeTruthy());

    const chosenEl = document.querySelector<HTMLElement>('[data-chosen-bar-targets]')!;
    const heightBefore = Number.parseFloat(chosenEl.style.height);
    expect(heightBefore).toBeGreaterThan(60);

    // Late link failure shows message in footer -> chosen block height must stay identical (0px shift).
    await act(async () => { failLinks?.(); });
    await wait(() => expect(document.querySelector('[data-picker-messages]')).toBeTruthy());
    const heightAfter = Number.parseFloat(document.querySelector<HTMLElement>('[data-chosen-bar-targets]')!.style.height);
    expect(heightAfter).toBe(heightBefore);
  });

  it('C2: oversized link read shows the same shorten-period cause in both picker messages and disabled context-menu items, while none/unknown keep their own words', async () => {
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return new DOMRect(0, 0, 800, 300);
      return origRect.call(this);
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return 800;
      return 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return 300;
      return 0;
    });
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(defaultVisits));
      if (req.endpoint === 'mcc.waferLinks') return answer('too_large');
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));

    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-picker-messages]')?.textContent).toContain('조회 기간을 줄이세요'));
    expect(document.querySelector('[data-picker-messages] button')).toBeNull();

    // Close Highlight, open right-click menu on the same bar via Shift+F10.
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(floatingWindow()).toBeNull());

    act(() => { timeline.focus(); });
    await wait(() => {
      key(timeline, 'F10', { shiftKey: true });
      expect(document.querySelector('[role="menuitem"]')).toBeTruthy();
    });
    const menuItems = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const waferItem = menuItems.find(el => el.textContent?.includes('wafer 강조'));
    const lotItem = menuItems.find(el => el.textContent?.includes('Lot 강조'));
    expect(waferItem?.getAttribute('aria-disabled')).toBe('true');
    expect(lotItem?.getAttribute('aria-disabled')).toBe('true');
    expect(waferItem?.textContent).toContain('조회 기간을 줄이세요');
    expect(lotItem?.textContent).toContain('조회 기간을 줄이세요');
  });

  it('C2: none and unknown bar link answers keep their own words in the right-click menu', async () => {
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return new DOMRect(0, 0, 800, 300);
      return origRect.call(this);
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return 800;
      return 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return 300;
      return 0;
    });
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(defaultVisits));
      if (req.endpoint === 'mcc.waferLinks') {
        const from = (req.params as MccBarsParams).from;
        return good(packLinks(from, [
          { barId: `${EQ}/${from}/shared`, state: 'none', visitId: null },
          { barId: `${EQ}/${from}/transfer-only`, state: 'wafer', visitId: 'v2' },
          { barId: `${EQ}/${from}/vtm-only`, state: 'unknown', visitId: null },
        ]));
      }
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));

    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    await wait(() => {
      key(timeline, 'F10', { shiftKey: true });
      const waferItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('wafer 강조'));
      expect(waferItem?.textContent).toContain('wafer 없음');
    });
    key(timeline, 'Escape');
    key(timeline, 'ArrowDown');
    await wait(() => {
      key(timeline, 'F10', { shiftKey: true });
      const waferItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('wafer 강조'));
      expect(waferItem?.textContent).toContain('wafer 연결 모름');
    });
  });

  it('arrows to a candidate and requests native nearest reveal for the active option', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));

    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(host.textContent).toContain('VTM1'));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelectorAll('[data-chosen-bar-targets] [role="option"]').length).toBeGreaterThanOrEqual(4));

    const scrollSpy = vi.fn();
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      const chosenCount = document.querySelectorAll('[data-chosen-bar-targets] [role="option"]').length;
      for (let i = 0; i < chosenCount + 2; i++) {
        key(searchInput()!, 'ArrowDown');
      }
      const activeId = searchInput()?.getAttribute('aria-activedescendant');
      expect(activeId).toBeTruthy();
      const activeEl = document.getElementById(activeId!)!;
      expect(activeEl.hasAttribute('data-candidate-value')).toBe(true);
      expect(scrollSpy).toHaveBeenLastCalledWith({ block: 'nearest' });
      expect(scrollSpy.mock.contexts.at(-1) === activeEl).toBe(true);
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it('after scrolling down in the smallest window, a new query starts at the top of the picker', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));

    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(host.textContent).toContain('VTM1'));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-picker-dropdown]')).toBeTruthy());
    const titleBar = floatingWindow()!.querySelector<HTMLElement>('[role="group"][aria-label="강조 창 옮기기"]')!;
    act(() => { titleBar.focus(); });
    for (let i = 0; i < 8; i++) key(titleBar, 'ArrowUp', { altKey: true, shiftKey: true });
    for (let i = 0; i < 8; i++) key(titleBar, 'ArrowLeft', { altKey: true, shiftKey: true });
    for (let i = 0; i < 12; i++) key(titleBar, 'ArrowDown', { shiftKey: true });
    await wait(() => expect(document.querySelector('[data-picker-dropdown]')).toBeTruthy());

    const picker = listbox()!.closest<HTMLElement>('.overflow-y-auto')!;
    picker.scrollTop = 90;

    setInputValue(searchInput()!, 'W0');
    await wait(() => expect(searchInput()!.value).toBe('W0'));
    expect(picker.scrollTop).toBe(0);

    picker.scrollTop = 60;
    setInputValue(searchInput()!, 'W01');
    await wait(() => expect(searchInput()!.value).toBe('W01'));
    expect(picker.scrollTop).toBe(0);
  });

  it('C17: non-selected bar context menu at the end uses the supplied occurrence without calling barId() on earlier bars', async () => {
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return new DOMRect(0, 0, 800, 300);
      return origRect.call(this);
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return 800;
      return 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.closest?.('section[role="region"][aria-label="Motion 시간선"]')) return 300;
      return 0;
    });
    const origDecodeMccBars = summaryModule.decodeMccBars;
    let counting = false;
    const barIdCalls: number[] = [];
    vi.spyOn(summaryModule, 'decodeMccBars').mockImplementation((...args) => {
      const decoded = origDecodeMccBars(...args);
      const origBarId = decoded.chunk.barId;
      return {
        ...decoded,
        chunk: {
          ...decoded.chunk,
          barId: (index: number) => {
            if (counting) barIdCalls.push(index);
            return origBarId(index);
          },
        },
      };
    });
    const LAST_INDEX = 4;
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(defaultVisits));
      if (req.endpoint === 'mcc.waferLinks') {
        const from = (req.params as MccBarsParams).from;
        return good(packLinks(from, Array.from({ length: LAST_INDEX + 1 }, (_, i) => ({
          barId: `${EQ}/${from}/bar-${i}`, state: 'wafer' as const, visitId: i === LAST_INDEX ? 'v2' : 'v1',
        }))));
      }
      if (req.endpoint === 'mcc.bars') {
        const from = (req.params as MccBarsParams).from;
        const fromMs = wallClockEpochMs(from)!;
        const bars: MccBarRow[] = Array.from({ length: LAST_INDEX + 1 }, (_, i) => ({
          ...vtmTransfer, type: 'bar', id: `${EQ}/${from}/bar-${i}`,
          start: i === LAST_INDEX ? fromMs + 120_000 : fromMs + i * 25_000 + 5_000,
          end: i === LAST_INDEX ? fromMs + 590_000 : fromMs + i * 25_000 + 20_000,
        }));
        return good(packColumnarRows(bars, { dictionary: MCC_BARS_DICTIONARY }));
      }
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));

    // Warm up waferLinks once without focusing bar 0, then close the menu so decodeMccWaferLinks does not run during measurement.
    const canvas = host.querySelector<HTMLCanvasElement>('canvas[role="img"]')!;
    await act(async () => { vi.advanceTimersByTime(50); await Promise.resolve(); });
    const rightClickLastBar = () => {
      for (const clientY of [16, 32, 48, 64]) {
        act(() => {
          canvas.dispatchEvent(new MouseEvent('contextmenu', { clientX: 600, clientY, bubbles: true, cancelable: true }));
        });
        if (document.querySelector('[role="menuitem"]')) break;
      }
    };
    rightClickLastBar();
    await wait(() => expect(document.querySelector('[role="menuitem"]')?.textContent).toContain('W03'));
    key(document.activeElement ?? document.body, 'Escape');
    await wait(() => expect(document.querySelector('[role="menuitem"]')).toBeNull());

    // Right-click the unselected last bar (index 4, spanning 20%..98% of row 0) on the canvas.
    counting = true;
    rightClickLastBar();
    counting = false;
    expect(document.querySelector('[role="menuitem"]')).toBeTruthy();
    expect([...document.querySelectorAll('[role="menuitem"]')].some(el => /wafer W03/.test(el.textContent ?? ''))).toBe(true);
    expect(barIdCalls.length).toBeGreaterThan(0);
    expect(barIdCalls.filter(index => index !== LAST_INDEX)).toEqual([]);
  });

  it('C18: activating Retry by keyboard keeps focus inside the picker (on search input) when Retry unmounts', async () => {
    let attempt = 0;
    let resolveThird: ((reply: MenuQueryResponse<unknown>) => void) | undefined;
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(defaultVisits));
      if (req.endpoint === 'mcc.waferLinks') {
        attempt += 1;
        if (attempt <= 2) return answer('error');
        return new Promise(resolve => { resolveThird = resolve; });
      }
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));

    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(host.querySelector('section[aria-label="선택 요약"]')?.textContent).toContain('읽지 못함'));
    expect(attempt).toBe(1);

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(attempt).toBe(2));
    await wait(() => expect(document.querySelector('[data-picker-messages] button')).toBeTruthy());
    const retryBtn = document.querySelector<HTMLButtonElement>('[data-picker-messages] button')!;
    act(() => { retryBtn.focus(); });
    expect(document.activeElement).toBe(retryBtn);

    // Activate Retry while next request stays pending -> button unmounts, focus must land on search input (not body/tabpanel).
    act(() => { retryBtn.click(); });
    await wait(() => expect(Boolean(resolveThird)).toBe(true));
    await wait(() => expect(document.querySelector('[data-picker-messages] button')).toBeNull());
    expect(document.activeElement).toBe(searchInput());
    expect(document.querySelector('[data-picker-dropdown]')).toBeTruthy();
  });

  it('Q2: trailing comma on a single name still searches for that name', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(searchInput()).toBeTruthy());

    setInputValue(searchInput()!, 'PM1,');
    await wait(() => expect(options().some(el => el.textContent?.includes('PM1'))).toBe(true));
    expect(listbox()?.textContent).not.toContain('일치하는 이름이 없습니다.');
    const moduleRadio = kindRadios().find(r => r.textContent?.includes('Module'));
    expect(moduleRadio?.textContent).toContain('1');
  });

  it('Q3: Enter with no active row on an empty field does nothing', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));

    // Also select a bar so chosen-bar rows are shown on open
    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(host.textContent).toContain('VTM1'));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-picker-dropdown]')).toBeTruthy());
    expect(searchInput()?.value).toBe('');

    key(searchInput()!, 'Enter');
    expect(ruleRows()).toHaveLength(0);
  });

  it('Q3: Enter with no active row on several names adds all matches in one undo step, and does nothing on limit or no match', async () => {
    const visits51 = Array.from({ length: 51 }, (_, i): MccWaferVisitRow => ({
      ...defaultVisits[0]!, visitId: `v${i}`, waferName: `W${i}`, lotId: 'L1',
    }));
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(visits51));
      if (req.endpoint === 'mcc.waferLinks') return good(packLinks((req.params as MccBarsParams).from));
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(searchInput()).toBeTruthy());
    await wait(() => expect(kindRadios().find(r => r.textContent?.includes('wafer'))?.textContent).toContain('51'));

    // Several names with matches: Enter adds all in one undo step
    setInputValue(searchInput()!, 'PM1, VTM1');
    await wait(() => expect(options().some(el => el.textContent?.includes('검색 결과'))).toBe(true));
    key(searchInput()!, 'Enter');
    await wait(() => expect(ruleRows()).toHaveLength(2));
    setInputValue(searchInput()!, '');
    key(floatingWindow()!, 'z', { code: 'KeyZ', ctrlKey: true });
    await wait(() => expect(ruleRows()).toHaveLength(0));

    // Nothing matched: Enter adds nothing and existing message stays
    setInputValue(searchInput()!, 'NO_SUCH_A, NO_SUCH_B');
    await wait(() => expect(document.querySelector('[data-picker-messages]')?.textContent).toContain('찾을 수 없음: NO_SUCH_A, NO_SUCH_B'));
    key(searchInput()!, 'Enter');
    expect(ruleRows()).toHaveLength(0);
    expect(document.querySelector('[data-picker-messages]')?.textContent).toContain('찾을 수 없음: NO_SUCH_A, NO_SUCH_B');

    // Limit reached: fill 50 lines, then try several names + Enter -> adds nothing and existing message stays
    setInputValue(searchInput()!, visits51.slice(0, 50).map(v => v.waferName).join(', '));
    await wait(() => expect(options().some(el => el.textContent?.includes('검색 결과 50개'))).toBe(true));
    key(searchInput()!, 'Enter');
    await wait(() => expect(ruleRows()).toHaveLength(50));

    setInputValue(searchInput()!, 'W50, NO_SUCH_Z');
    await wait(() => expect(document.querySelector('[data-picker-messages]')?.textContent).toContain('찾을 수 없음: NO_SUCH_Z'));
    key(searchInput()!, 'Enter');
    expect(ruleRows()).toHaveLength(50);
    expect(document.querySelector('[data-picker-messages]')?.textContent).toContain('찾을 수 없음: NO_SUCH_Z');
  });

  it('Q3: Enter with no active row on a single name adds the first match', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(searchInput()).toBeTruthy());

    setInputValue(searchInput()!, 'PM1');
    await wait(() => expect(options().some(el => el.textContent?.includes('PM1'))).toBe(true));
    key(searchInput()!, 'Enter');
    await wait(() => expect(ruleRows()).toHaveLength(1));
    expect(ruleRows()[0]?.textContent).toContain('Module PM1');
  });

  it('Q4: kind strip hides unselected counts via container query while keeping them in the accessible name', async () => {
    load(defaultQuery());
    await wait(() => expect(drawn()).toBe(true));
    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(kindRadios()).toHaveLength(4));

    const kindGroup = document.querySelector<HTMLElement>('[role="radiogroup"][aria-label="종류"]')!;
    expect(kindGroup.closest('[class*="@container"]')).toBeTruthy();

    const unselected = kindRadios().find(r => r.getAttribute('aria-checked') === 'false')!;
    const countSpan = unselected.querySelector<HTMLElement>('.tabular-nums');
    expect(countSpan).toBeTruthy();
    expect(countSpan?.className).toContain('sr-only');
    expect(countSpan?.className).toContain('group-data-[state=on]:not-sr-only');
    expect(countSpan?.className).toMatch(/@\[.*?\].*:not-sr-only/);
    // Accessible name still contains the count
    expect(unselected.textContent?.trim()).toMatch(/\d+/);
  });

  it('C19: pressing a selected row control keeps the picker, link notice and row in place until the click', async () => {
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(packVisits(defaultVisits));
      if (req.endpoint === 'mcc.waferLinks') return answer('too_large');
      return baseFixture(req);
    });
    await wait(() => expect(drawn()).toBe(true));

    const timeline = host.querySelector<HTMLElement>('section[role="region"][aria-label="Motion 시간선"]')!;
    act(() => { timeline.focus(); });
    key(timeline, 'ArrowRight');
    key(timeline, 'Enter');
    await wait(() => expect(host.querySelector('section[aria-label="선택 요약"]')?.textContent).toContain('wafer 연결을 읽지 못함'));

    act(() => { highlightTrigger()?.click(); });
    await wait(() => expect(document.querySelector('[data-picker-dropdown]')).toBeTruthy());

    // Add two lines while picker stays open
    setInputValue(searchInput()!, 'PM1');
    await wait(() => expect(options().some(el => el.textContent?.includes('PM1'))).toBe(true));
    act(() => { options().find(el => el.textContent?.includes('PM1'))?.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(1));

    setInputValue(searchInput()!, 'VTM1');
    await wait(() => expect(options().some(el => el.textContent?.includes('VTM1'))).toBe(true));
    act(() => { options().find(el => el.textContent?.includes('VTM1'))?.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(2));

    const picker = floatingWindow()!.querySelector('[data-picker-dropdown]');
    const notice = picker?.querySelector('[data-picker-messages]');
    expect(notice?.textContent).toContain('조회 기간을 줄이세요');
    const rowOrderBefore = ruleRows().map(r => r.dataset.ruleId);

    // Press (pointerdown) on PM1's delete X below the picker.
    const pm1Row = ruleRows().find(r => r.textContent?.includes('PM1'))!;
    const deleteBtn = pm1Row.querySelector<HTMLButtonElement>('button[aria-label*="지우기"]')!;
    act(() => { deleteBtn.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true })); });

    expect(document.querySelector('[data-picker-dropdown]') === picker).toBe(true);
    expect(picker?.querySelector('[data-picker-messages]') === notice).toBe(true);
    expect(ruleRows().map(r => r.dataset.ruleId)).toEqual(rowOrderBefore);

    // Completing the click removes PM1
    act(() => { deleteBtn.click(); });
    await wait(() => expect(ruleRows()).toHaveLength(1));
    expect(ruleRows()[0]?.textContent).toContain('VTM1');
  });
});
