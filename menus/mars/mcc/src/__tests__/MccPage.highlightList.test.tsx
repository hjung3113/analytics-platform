// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CircleGauge } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines } from '@ap/components';
import { groupId, packColumnarRows, spaceId, wallClockEpochMs, type MenuQueryResponse, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useMenuQuery, usePlatformSelector } from '@ap/kernel';
import { testAdapter, testSession, useTestMainTab } from '@ap/kernel/testing';
import { readLocalStorage, writeLocalStorage } from '@ap/ui';
import {
  MCC_BARS_DICTIONARY, MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_VISITS_DICTIONARY,
  mcc, splitMccChunks, type MccBarRow, type MccBarsParams, type MccSummaryRow,
} from '../endpoints';
import { MCC_MESSAGES } from '../messages';
import { MCC_PERMISSION } from '../permission';
import { manifests } from '../index';
import * as barHighlight from '../barHighlight';
import MccPage from '../MccPage';

const FROM = '2026-09-25T09:00:00';
const TO = '2026-09-25T10:30:00';
const SHORT_TO = '2026-09-25T09:10:00';
const EQ = 'SYNTH01';
const NEXT_EQ = 'SYNTH02';
const SCOPE_A = 'MEM';
const SCOPE_B = 'FLASH';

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

function twoBarFixture(req: Parameters<PlatformAdapter['menuQuery']>[0], version = 'v1') {
  const from = String(req.context.from), to = String(req.context.to);
  const chunks = splitMccChunks(wallClockEpochMs(from)!, wallClockEpochMs(to)!);
  if (req.endpoint === 'mcc.summary') {
    return good(chunks.flatMap<MccSummaryRow>(chunk => {
      const stamp = { from: chunk.from, to: chunk.to, version };
      return [
        { ...stamp, ...vtmTransfer, started: 1, busyMs: 4000 },
        { ...stamp, ...vtmWork, started: 1, busyMs: 4000 },
        { ...stamp, ...pmProcess, started: 1, busyMs: 4000 },
        { ...stamp, moduleId: 'source', moduleName: 'LL1', moduleType: 'LL', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 },
      ];
    }));
  }
  const chunk = chunks.find(part => part.from === (req.params as MccBarsParams).from)!;
  const base = chunk.toMs - 5 * 60_000;
  // bar-shared matches BOTH Module VTM1 and Motion Transfer;
  // bar-vtm-only matches Module VTM1 (Motion Work);
  // bar-transfer-only matches Motion Transfer (Module PM1).
  const bars: MccBarRow[] = [
    { ...vtmTransfer, type: 'bar', id: `${req.context.selection?.[0]}/${chunk.from}/shared`, start: base, end: base + 60_000 },
    { ...vtmWork, type: 'bar', id: `${req.context.selection?.[0]}/${chunk.from}/vtm-only`, start: base + 70_000, end: base + 130_000 },
    { ...pmProcess, type: 'bar', id: `${req.context.selection?.[0]}/${chunk.from}/transfer-only`, start: base + 140_000, end: base + 200_000 },
  ];
  return good(packColumnarRows(bars, { dictionary: MCC_BARS_DICTIONARY }));
}

function visitRows() {
  return packColumnarRows([
    { visitId: 'v1', waferName: 'W01', lotId: 'L01', enteredAt: wallClockEpochMs(FROM), enteredState: 'known', leftAt: null, leftState: 'outside' },
  ], { dictionary: MCC_WAFER_VISITS_DICTIONARY });
}

function chunkLinks(from: string) {
  return packColumnarRows([
    { barId: `${EQ}/${from}/shared`, state: 'wafer', visitId: 'v1' },
    { barId: `${EQ}/${from}/transfer-only`, state: 'none', visitId: null },
    { barId: `${EQ}/${from}/vtm-only`, state: 'wafer', visitId: 'v1' },
  ], { dictionary: MCC_WAFER_LINKS_DICTIONARY });
}

let root: Root;
let host: HTMLDivElement;
let update: ReturnType<typeof useTestContext>;
let paintedPixels: Uint8ClampedArray[] = [];

function useTestContext() { return usePlatformSelector(platform => platform.setGlobal); }
function Controls() { update = useTestContext(); return null; }
function SummaryReload() {
  const { refetch } = useMenuQuery(mcc.summary, {});
  return <button type="button" onClick={refetch}>Refresh fixture summary</button>;
}

const session = testSession([MCC_PERMISSION], {
  scopes: [
    { id: SCOPE_A, label: SCOPE_A, grantedRooms: 1, totalRooms: 1 },
    { id: SCOPE_B, label: SCOPE_B, grantedRooms: 1, totalRooms: 1 },
  ],
});

beforeAll(async () => { await Promise.all(preloadWorkspaceEngines()); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  paintedPixels = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({}, {
    get: (_, key) => {
      if (key === 'measureText') return (value: string) => ({ width: value.length * 6 });
      if (key === 'getImageData') return () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) });
      if (key === 'putImageData') return (image: ImageData) => { paintedPixels.push(image.data.slice()); };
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function load(menuQuery: PlatformAdapter['menuQuery'], extras: { to?: string; basis?: string; reload?: boolean } = {}) {
  const params = new URLSearchParams({ v: '1', scopeId: SCOPE_A, from: FROM, to: extras.to ?? SHORT_TO });
  params.append('selectedEquipmentIds', EQ);
  if (extras.basis) params.set('basis', extras.basis);
  window.history.replaceState(null, '', `/mars/mcc?${params}`);
  const adapter = testAdapter({ menuQuery, session: () => session });
  act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <Controls />
    {extras.reload && <SummaryReload />}
    <MccPage />
  </PlatformProvider></I18nProvider>));
}

async function wait(check: () => void) {
  const deadline = performance.now() + 1_000;
  for (;;) {
    await act(async () => { vi.advanceTimersToNextFrame(); });
    try { check(); return; } catch (error) { if (performance.now() >= deadline) throw error; }
  }
}

const plot = () => host.querySelector<HTMLElement>('section[role="region"][tabindex="0"][aria-label="Motion 시간선"]');
const drawn = () => Number(plot()?.querySelector<HTMLCanvasElement>('canvas[role="img"]')?.getAttribute('width')) > 0;
const key = (value: string) => act(() => { plot()?.dispatchEvent(new KeyboardEvent('keydown', { key: value, code: value, bubbles: true })); });
const namedButton = (name: string) => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === name || button.getAttribute('aria-label') === name);
const contains = (selector: string, text: string) => [...host.querySelectorAll(selector)].some(node => node.textContent?.includes(text));
const hasHighlight = (name: string) => contains('[role="status"]', `${name} 강조 ·`);
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label);

const pressMcc = (name: string) => {
  const button = namedButton(name);
  expect(Boolean(button)).toBe(true);
  act(() => button?.click());
};

const openBarHighlightMenu = () => {
  act(() => {
    plot()?.focus();
    plot()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', code: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
  });
};

const chooseHighlight = (label: string) => {
  openBarHighlightMenu();
  const item = menuItem(label);
  expect(Boolean(item)).toBe(true);
  act(() => item?.click());
};

const ctrlZFromFocus = () => act(() => {
  document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }),
  );
  vi.advanceTimersToNextFrame();
});

const timeReadout = () => host.querySelector('[role="slider"][aria-label^="전체 기간"]')?.getAttribute('aria-valuetext');

const legendEntries = () => [...plot()?.querySelectorAll<HTMLElement>('[data-legend-sample="rect"]') ?? []]
  .map(sample => ({
    label: sample.parentElement?.textContent?.trim() ?? '',
    color: sample.style.backgroundColor,
  }));

const countRgbPixels = (rgb: readonly [number, number, number]) => {
  let count = 0;
  for (const buf of paintedPixels) {
    for (let i = 0; i < buf.length; i += 4) {
      if (buf[i] === rgb[0] && buf[i + 1] === rgb[1] && buf[i + 2] === rgb[2] && buf[i + 3] === 255) count++;
    }
  }
  return count;
};

async function selectSharedBar(extras: { to?: string; basis?: string; reload?: boolean } = {}) {
  load(async req => req.endpoint === 'mcc.summary' || req.endpoint === 'mcc.bars'
    ? twoBarFixture(req) : answer('empty'), extras);
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
}

it('paints two targets in two colours and lets the upper line win on a shared bar', async () => {
  await selectSharedBar();
  chooseHighlight('Module VTM1 강조');
  await wait(() => expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true));

  paintedPixels = [];
  chooseHighlight('Motion Transfer 강조');
  await wait(() => {
    const entries = legendEntries();
    expect(entries.map(e => e.label)).toContain('Module VTM1');
    expect(entries.map(e => e.label)).toContain('Motion Transfer');
  });

  const entries = legendEntries();
  const vtm = entries.find(e => e.label === 'Module VTM1')!;
  const transfer = entries.find(e => e.label === 'Motion Transfer')!;
  expect(vtm.color).toBe('rgb(0, 180, 255)');
  expect(transfer.color).toBe('rgb(80, 0, 96)');
  // The legend reads like the list: the upper line (Motion Transfer) first.
  expect(entries.indexOf(transfer)).toBeLessThan(entries.indexOf(vtm));
  // Both colours are painted on the canvas; Motion Transfer (2 bars: shared + transfer-only) has more pixels than Module VTM1 (only vtm-only left uncovered).
  await wait(() => {
    expect(countRgbPixels(HL_RGB[1]!)).toBeGreaterThan(0);
    expect(countRgbPixels(HL_RGB[2]!)).toBeGreaterThan(countRgbPixels(HL_RGB[1]!));
  });
});

it('adds no duplicate line when the same target is picked again and adds no undo step', async () => {
  await selectSharedBar();
  chooseHighlight('Module VTM1 강조');
  chooseHighlight('Motion Transfer 강조');
  await wait(() => expect(hasHighlight('Motion Transfer')).toBe(true));

  // Pick Module VTM1 again: stays at 2 highlight legend entries, switches highlightLine to Module VTM1, adds no undo step.
  chooseHighlight('Module VTM1 강조');
  expect(hasHighlight('Module VTM1')).toBe(true);
  const vtmEntries = legendEntries().filter(e => e.label === 'Module VTM1');
  expect(vtmEntries).toHaveLength(1);
  expect(vtmEntries[0]?.color).toBe('rgb(0, 180, 255)');
  expect(legendEntries().some(e => e.label === 'Motion Transfer')).toBe(true);

  // One Ctrl+Z undoes adding Motion Transfer (not the duplicate pick).
  act(() => plot()?.focus());
  ctrlZFromFocus();
  await wait(() => expect(legendEntries().some(e => e.label === 'Motion Transfer')).toBe(false));
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
});

it('undoes highlight additions and zoom in one shared order', async () => {
  await selectSharedBar();
  const initialTime = timeReadout();
  chooseHighlight('Module VTM1 강조');
  pressMcc('확대');
  act(() => vi.advanceTimersToNextFrame());
  const zoomedTime = timeReadout();
  expect(zoomedTime).not.toBe(initialTime);
  chooseHighlight('Motion Transfer 강조');
  await wait(() => {
    expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
    expect(legendEntries().some(e => e.label === 'Motion Transfer')).toBe(true);
  });

  act(() => plot()?.focus());
  ctrlZFromFocus();
  await wait(() => expect(legendEntries().some(e => e.label === 'Motion Transfer')).toBe(false));
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
  expect(timeReadout()).toBe(zoomedTime);

  ctrlZFromFocus();
  await wait(() => expect(timeReadout()).toBe(initialTime));
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);

  ctrlZFromFocus();
  await wait(() => expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(false));
  expect(hasHighlight('Module VTM1')).toBe(false);
});

it('keeps the highlight list across summary refresh and matches the new data', async () => {
  let version = 'v1';
  load(async req => {
    if (req.endpoint !== 'mcc.summary' && req.endpoint !== 'mcc.bars') return answer('empty');
    if (version === 'v1') return twoBarFixture(req, 'v1');
    const from = String(req.context.from), to = String(req.context.to);
    const chunks = splitMccChunks(wallClockEpochMs(from)!, wallClockEpochMs(to)!);
    if (req.endpoint === 'mcc.summary') {
      return good(chunks.flatMap<MccSummaryRow>(chunk => [
        { from: chunk.from, to: chunk.to, version: 'v2', ...vtmTransfer, started: 3, busyMs: 12000 },
        { from: chunk.from, to: chunk.to, version: 'v2', ...pmProcess, started: 1, busyMs: 4000 },
        { from: chunk.from, to: chunk.to, version: 'v2', moduleId: 'source', moduleName: 'LL1', moduleType: 'LL', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 },
      ]));
    }
    const chunk = chunks.find(part => part.from === (req.params as MccBarsParams).from)!;
    const base = chunk.toMs - 5 * 60_000;
    return good(packColumnarRows([
      { ...vtmTransfer, type: 'bar', id: `${EQ}/${chunk.from}/n1`, start: base, end: base + 4000 },
      { ...vtmTransfer, type: 'bar', id: `${EQ}/${chunk.from}/n2`, start: base + 10_000, end: base + 14_000 },
      { ...vtmTransfer, type: 'bar', id: `${EQ}/${chunk.from}/n3`, start: base + 20_000, end: base + 24_000 },
      { ...pmProcess, type: 'bar', id: `${EQ}/${chunk.from}/p1`, start: base + 30_000, end: base + 34_000 },
    ], { dictionary: MCC_BARS_DICTIONARY }));
  }, { reload: true });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  chooseHighlight('Module VTM1 강조');
  expect(contains('[role="status"]', 'Module VTM1 강조 · 2건')).toBe(true);

  version = 'v2';
  pressMcc('Refresh fixture summary');
  await wait(() => expect(contains('[role="status"]', 'Module VTM1 강조 · 3건')).toBe(true));
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
});

it.each(['equipment', 'period', 'scope'] as const)('ends the highlight list when %s changes', async kind => {
  await selectSharedBar();
  chooseHighlight('Module VTM1 강조');
  chooseHighlight('Motion Transfer 강조');
  await wait(() => {
    expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
    expect(legendEntries().some(e => e.label === 'Motion Transfer')).toBe(true);
  });

  if (kind === 'equipment') await act(async () => update({ selection: [NEXT_EQ] }));
  else if (kind === 'period') await act(async () => update({ to: '2026-09-25T09:20:00' }));
  else await act(async () => update({ scopeId: SCOPE_B, selection: [EQ] }));

  await wait(() => expect(drawn()).toBe(true));
  expect(hasHighlight('Module VTM1')).toBe(false);
  expect(hasHighlight('Motion Transfer')).toBe(false);
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(false);
  expect(legendEntries().some(e => e.label === 'Motion Transfer')).toBe(false);
});

it.each([
  { field: 'wafer', name: 'W01', label: 'wafer W01' },
  { field: 'Lot', name: 'L01', label: 'Lot L01' },
] as const)('hides $label name, count and colour on refused links, keeps Module, and restores $label after retry', async ({ field, name, label }) => {
  let refuseSecond: (() => void) | undefined;
  let recovered = false;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (recovered || from !== '2026-09-25T09:30:00') return good(chunkLinks(from));
      return new Promise(resolve => { refuseSecond = () => resolve(answer('forbidden')); });
    }
    return twoBarFixture(req);
  }, { to: TO, basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');

  chooseHighlight('Module VTM1 강조');
  openBarHighlightMenu();
  await wait(() => expect(Boolean(menuItem(`${label} 강조`))).toBe(true));
  act(() => menuItem(`${label} 강조`)?.click());
  await wait(() => expect(Boolean(refuseSecond)).toBe(true));
  expect(hasHighlight(label)).toBe(true);
  expect(legendEntries().some(e => e.label === label)).toBe(true);
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);

  paintedPixels = [];
  await act(async () => refuseSecond?.());
  await wait(() => expect(contains('span', `${field} 강조 · wafer를 볼 권한 없음`)).toBe(true));
  // Refused wafer/Lot line shows NO name, NO count, NO colour, NO legend entry; Module line stays coloured and in legend.
  expect(hasHighlight(label)).toBe(false);
  expect(host.textContent).not.toContain(name);
  expect(legendEntries().some(e => e.label === label)).toBe(false);
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
  expect(countRgbPixels(HL_RGB[2]!)).toBe(0);
  expect(countRgbPixels(HL_RGB[1]!)).toBeGreaterThan(0);

  // Retry succeeds: the same line comes back by itself.
  recovered = true;
  pressMcc('다시 읽기');
  await wait(() => expect(hasHighlight(label)).toBe(true));
  expect(legendEntries().some(e => e.label === label)).toBe(true);
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
});

it('keeps the highlight list when the row basis changes', async () => {
  await selectSharedBar({ basis: 'module-motion' });
  chooseHighlight('Module VTM1 강조');
  chooseHighlight('Motion Transfer 강조');
  await wait(() => {
    expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
    expect(legendEntries().some(e => e.label === 'Motion Transfer')).toBe(true);
  });

  const basisTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="행 기준: Module-Motion"]');
  expect(Boolean(basisTrigger)).toBe(true);
  act(() => { basisTrigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  const moduleItem = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    .find(item => item.textContent?.trim() === 'Module');
  expect(Boolean(moduleItem)).toBe(true);
  act(() => moduleItem?.click());
  await wait(() => expect(drawn()).toBe(true));

  expect(hasHighlight('Motion Transfer')).toBe(true);
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
  expect(legendEntries().some(e => e.label === 'Motion Transfer')).toBe(true);
});

it('falls back to the uppermost on-line when the walked line is deleted', async () => {
  await selectSharedBar();
  chooseHighlight('Module VTM1 강조');
  chooseHighlight('Motion Transfer 강조');
  expect(hasHighlight('Motion Transfer')).toBe(true);

  // Ask for Module VTM1 in menu so highlightLine tracks Module VTM1 while Motion Transfer is uppermost.
  chooseHighlight('Module VTM1 강조');
  expect(hasHighlight('Module VTM1')).toBe(true);

  // Delete Module VTM1 -> falls back to uppermost on-line (Motion Transfer).
  pressMcc('강조 지우기');
  expect(hasHighlight('Motion Transfer')).toBe(true);
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(false);
  expect(legendEntries().some(e => e.label === 'Motion Transfer')).toBe(true);
});

it('moves focus to the plot when deleting the last highlight line', async () => {
  await selectSharedBar();
  chooseHighlight('Module VTM1 강조');
  const removeBtn = namedButton('강조 지우기');
  expect(Boolean(removeBtn)).toBe(true);
  act(() => removeBtn?.focus());
  expect(document.activeElement === removeBtn).toBe(true);
  act(() => removeBtn?.click());
  expect(hasHighlight('Module VTM1')).toBe(false);
  expect(namedButton('강조 지우기')).toBeUndefined();
  expect(document.activeElement === plot()).toBe(true);
});

it('restores a deleted line at its original place and colour on Ctrl+Z', async () => {
  await selectSharedBar();
  chooseHighlight('Module VTM1 강조');
  chooseHighlight('Motion Transfer 강조');
  await wait(() => {
    expect(legendEntries().find(e => e.label === 'Module VTM1')?.color).toBe('rgb(0, 180, 255)');
    expect(legendEntries().find(e => e.label === 'Motion Transfer')?.color).toBe('rgb(80, 0, 96)');
  });

  // Delete the upper line (Motion Transfer).
  pressMcc('강조 지우기');
  await wait(() => expect(legendEntries().some(e => e.label === 'Motion Transfer')).toBe(false));
  expect(hasHighlight('Module VTM1')).toBe(true);

  // Ctrl+Z brings Motion Transfer back on top with its original colour (rgb(80, 0, 96)).
  act(() => plot()?.focus());
  ctrlZFromFocus();
  await wait(() => {
    const entries = legendEntries();
    const vtm = entries.find(e => e.label === 'Module VTM1');
    const transfer = entries.find(e => e.label === 'Motion Transfer');
    expect(vtm?.color).toBe('rgb(0, 180, 255)');
    expect(transfer?.color).toBe('rgb(80, 0, 96)');
    expect(entries.indexOf(transfer!)).toBeLessThan(entries.indexOf(vtm!));
  });
  expect(hasHighlight('Motion Transfer')).toBe(true);
});

it.each(['visits', 'links'] as const)('C1: stays refused across deferred retry (refused again, then allowed) on %s across all surfaces and undo', async endpoint => {
  type Deferred = (res: MenuQueryResponse<unknown>) => void;
  let visitsPhase: 'ok' | 'forbid-next' | 'defer' = 'ok';
  let linksPhase: 'ok' | 'forbid-second' | 'defer' = endpoint === 'links' ? 'forbid-second' : 'ok';
  let summaryVersion = 'v1';
  const pendingVisits: Deferred[] = [];
  const pendingLinks: Deferred[] = [];

  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') {
      if (visitsPhase === 'defer') return new Promise(resolve => { pendingVisits.push(resolve); });
      if (visitsPhase === 'forbid-next') return answer('forbidden');
      return good(visitRows());
    }
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (linksPhase === 'defer') return new Promise(resolve => { pendingLinks.push(resolve); });
      if (linksPhase === 'forbid-second' && from === '2026-09-25T09:30:00') {
        return new Promise(resolve => { pendingLinks.push(resolve); });
      }
      return good(chunkLinks(from));
    }
    return twoBarFixture(req, summaryVersion);
  }, { to: TO, basis: 'module', reload: true });
  await wait(() => expect(drawn()).toBe(true));

  // Open window and add Module VTM1, then Lot L01 (so Lot L01 is also the chart summary line) while readable
  const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
  act(() => trigger?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')).toBeTruthy());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).not.toContain('방문 목록 읽는 중'));
  const input = host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => { setter?.call(input, 'VTM1'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  act(() => { setter?.call(input, 'L01'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  act(() => { setter?.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await wait(() => expect(legendEntries().some(e => e.label === 'Lot L01')).toBe(true));
  expect(hasHighlight('Lot L01')).toBe(true);
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);

  const assertAllSurfacesMasked = (expectRepaintedModule = false) => {
    // Summary bar, window row, legend, pixels, candidates all mask L01/W01; Module VTM1 stays readable
    expect(host.textContent).not.toContain('L01');
    expect(host.textContent).not.toContain('W01');
    expect(legendEntries().some(e => e.label === 'Lot L01')).toBe(false);
    expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
    expect(countRgbPixels(HL_RGB[2]!)).toBe(0);
    if (expectRepaintedModule) expect(countRgbPixels(HL_RGB[1]!)).toBeGreaterThan(0);
    expect(host.querySelector('[data-floating-window]')?.textContent).toContain('볼 권한 없음');
  };

  // Deliver refusal on the target endpoint
  paintedPixels = [];
  if (endpoint === 'links') {
    await wait(() => expect(pendingLinks.length).toBeGreaterThan(0));
    linksPhase = 'defer';
    await act(async () => { pendingLinks.splice(0).forEach(r => r(answer('forbidden'))); });
  } else {
    visitsPhase = 'forbid-next';
    summaryVersion = 'v2';
    pressMcc('Refresh fixture summary');
  }
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).toContain('볼 권한 없음'));
  // After refusal settles, check that no L01 pixels are painted (on links refusal, Module VTM1 repaints immediately)
  if (endpoint === 'visits') paintedPixels = [];
  assertAllSurfacesMasked(endpoint === 'links');

  // Undo while refused must NOT unmask protected data
  const lotRow = [...host.querySelectorAll<HTMLElement>('li[data-rule-id]')].find(r => r.dataset.rule === 'Lot · 1번째 줄');
  expect(lotRow).toBeTruthy();
  const eyeBtn = lotRow?.querySelector<HTMLButtonElement>('button[aria-label*="끄기"]');
  act(() => eyeBtn?.click());
  act(() => {
    lotRow?.focus();
    lotRow?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
  });
  assertAllSurfacesMasked();

  // Click Retry while deferring BOTH endpoints -> clears denial into ordinary loading state, still hiding L01/W01!
  visitsPhase = 'defer';
  linksPhase = 'defer';
  paintedPixels = [];
  const retryButton = () => [...(host.querySelector('[data-floating-window]')?.querySelectorAll('button') ?? [])]
    .find(b => b.textContent?.includes('다시 읽기')) as HTMLButtonElement | undefined;
  expect(retryButton()).toBeTruthy();
  act(() => retryButton()?.click());
  await act(async () => { vi.advanceTimersToNextFrame(); });
  // Pending retry: ordinary loading state, NO saved names L01/W01 on any surface!
  expect(host.textContent).not.toContain('L01');
  expect(host.textContent).not.toContain('W01');
  expect(legendEntries().some(e => e.label === 'Lot L01')).toBe(false);
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
  expect(countRgbPixels(HL_RGB[2]!)).toBe(0);

  // First retry answer: refused again!
  await act(async () => {
    if (endpoint === 'visits') {
      pendingVisits.splice(0).forEach(r => r(answer('forbidden')));
      pendingLinks.splice(0).forEach(r => r(good(chunkLinks('2026-09-25T09:00:00'))));
    } else {
      pendingVisits.splice(0).forEach(r => r(good(visitRows())));
      pendingLinks.splice(0).forEach(r => r(answer('forbidden')));
    }
  });
  await wait(() => expect(Boolean(retryButton())).toBe(true));
  assertAllSurfacesMasked();

  // Second retry: defer first, verify still hiding L01/W01 while loading, then succeed!
  paintedPixels = [];
  act(() => retryButton()?.click());
  await act(async () => { vi.advanceTimersToNextFrame(); });
  expect(host.textContent).not.toContain('L01');
  expect(host.textContent).not.toContain('W01');
  expect(legendEntries().some(e => e.label === 'Lot L01')).toBe(false);

  visitsPhase = 'ok';
  linksPhase = 'ok';
  await act(async () => {
    pendingVisits.splice(0).forEach(r => r(good(visitRows())));
    pendingLinks.splice(0).forEach(r => r(good(chunkLinks('2026-09-25T09:30:00'))));
  });
  await wait(() => expect(legendEntries().some(e => e.label === 'Lot L01')).toBe(true));
  expect(hasHighlight('Lot L01')).toBe(true);
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);
});

it('C9: keeps summary and window agreed when no bar is chosen (single match) and after manual bar selection', async () => {
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') {
      return good(packColumnarRows([
        { visitId: 'v-one', waferName: 'W99', lotId: 'L99', enteredAt: wallClockEpochMs(FROM), enteredState: 'known', leftAt: null, leftState: 'outside' },
      ], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      return good(packColumnarRows([
        { barId: `${EQ}/${from}/shared`, state: 'wafer', visitId: 'v-one' },
        { barId: `${EQ}/${from}/transfer-only`, state: 'none', visitId: null },
        { barId: `${EQ}/${from}/vtm-only`, state: 'none', visitId: null },
      ], { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
    }
    return twoBarFixture(req);
  });
  await wait(() => expect(drawn()).toBe(true));

  // Add single-bar Lot L99 with NO bar selected
  const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
  act(() => trigger?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')).toBeTruthy());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).not.toContain('방문 목록 읽는 중'));
  const input = host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => { setter?.call(input, 'L99'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  await wait(() => expect(contains('[role="status"]', 'Lot L99 강조 · 1건')).toBe(true));

  // Neither summary nor window should claim 1/1 before a bar is chosen; both Next buttons must be enabled
  const summaryNext = namedButton('다음 강조 막대') as HTMLButtonElement | undefined;
  expect(summaryNext).toBeTruthy();
  expect(summaryNext?.disabled).toBe(false);
  expect(summaryNext?.previousElementSibling?.textContent?.trim()).not.toBe('1/1');

  const row = host.querySelector<HTMLElement>('li[data-rule-id]');
  const rowNext = row?.querySelector<HTMLButtonElement>('button[aria-label*="다음 막대"]');
  expect(rowNext?.disabled).toBe(false);
  expect(row?.textContent).toContain('1건');
  expect(row?.textContent).not.toContain('1/1');

  // Clicking summary Next selects the bar -> both show 1/1 and disable Next
  act(() => summaryNext?.click());
  await wait(() => expect(row?.textContent).toContain('1/1'));
  expect(summaryNext?.previousElementSibling?.textContent?.trim()).toBe('1/1');
  expect(summaryNext?.disabled).toBe(true);
  expect(rowNext?.disabled).toBe(true);
});

it('C11: updates line, summary, legend and covered text when a refreshed summary renames a stable moduleId', async () => {
  let renamed = false;
  load(async req => {
    if (req.endpoint !== 'mcc.summary' && req.endpoint !== 'mcc.bars') return answer('empty');
    const from = String(req.context.from), to = String(req.context.to);
    const chunks = splitMccChunks(wallClockEpochMs(from)!, wallClockEpochMs(to)!);
    const modName = renamed ? 'VTM1-RENAMED' : 'VTM1';
    const vtmT = { ...vtmTransfer, moduleName: modName };
    const vtmW = { ...vtmWork, moduleName: modName };
    if (req.endpoint === 'mcc.summary') {
      const version = renamed ? 'v2' : 'v1';
      return good(chunks.flatMap<MccSummaryRow>(chunk => [
        { from: chunk.from, to: chunk.to, version, ...vtmT, started: 1, busyMs: 4000 },
        { from: chunk.from, to: chunk.to, version, ...vtmW, started: 1, busyMs: 4000 },
        { from: chunk.from, to: chunk.to, version, ...pmProcess, started: 1, busyMs: 4000 },
        { from: chunk.from, to: chunk.to, version, moduleId: 'source', moduleName: 'LL1', moduleType: 'LL', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 },
      ]));
    }
    const chunk = chunks.find(part => part.from === (req.params as MccBarsParams).from)!;
    const base = chunk.toMs - 5 * 60_000;
    return good(packColumnarRows([
      { ...vtmT, type: 'bar', id: `${EQ}/${chunk.from}/shared`, start: base, end: base + 60_000 },
      { ...vtmW, type: 'bar', id: `${EQ}/${chunk.from}/vtm-only`, start: base + 70_000, end: base + 130_000 },
      { ...pmProcess, type: 'bar', id: `${EQ}/${chunk.from}/transfer-only`, start: base + 140_000, end: base + 200_000 },
    ], { dictionary: MCC_BARS_DICTIONARY }));
  }, { reload: true });
  await wait(() => expect(drawn()).toBe(true));

  // Add Transfer (lower) then VTM1 (upper, covers 1 bar of Transfer)
  const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
  act(() => trigger?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')).toBeTruthy());
  const input = host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => { setter?.call(input, 'Transfer'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  act(() => { setter?.call(input, 'VTM1'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  await wait(() => expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true));

  // Refresh with renamed moduleName for same moduleId 'robot'
  renamed = true;
  pressMcc('Refresh fixture summary');
  await wait(() => expect(legendEntries().some(e => e.label === 'Module VTM1-RENAMED')).toBe(true));
  expect(hasHighlight('Module VTM1-RENAMED')).toBe(true);
  const rows = [...host.querySelectorAll<HTMLElement>('li[data-rule-id]')];
  expect(rows[0]?.textContent).toContain('Module VTM1-RENAMED');
  expect(rows[1]?.querySelector('[data-covered]')?.textContent).toContain('Module VTM1-RENAMED');
});

it('C12: disables new targets with limit reason in bar menu at 50 lines while keeping existing targets enabled', async () => {
  load(async req => {
    if (req.endpoint === 'mcc.summary') {
      const from = String(req.context.from), to = String(req.context.to);
      const [chunk] = splitMccChunks(wallClockEpochMs(from)!, wallClockEpochMs(to)!);
      const rows: MccSummaryRow[] = [];
      for (let i = 1; i <= 51; i++) {
        rows.push({
          from: chunk!.from, to: chunk!.to, version: 'v1',
          moduleId: `m${i}`, moduleName: `PM${i}`, moduleType: 'PM',
          motion: i === 51 ? 'Work' : null, fromId: null, toId: null,
          started: i === 51 ? 1 : 0, busyMs: i === 51 ? 1000 : 0,
        });
      }
      return good(rows);
    }
    if (req.endpoint === 'mcc.bars') {
      const from = String(req.context.from);
      const base = wallClockEpochMs(from)! + 1000;
      return good(packColumnarRows([
        { type: 'bar', id: 'b1', start: base, end: base + 1000, moduleId: 'm51', motion: 'Work', fromId: null, toId: null },
      ], { dictionary: MCC_BARS_DICTIONARY }));
    }
    return answer('empty');
  });
  await wait(() => expect(drawn()).toBe(true));

  // Fill 50 lines (PM1..PM49 + Motion Work), then turn Motion Work off
  const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
  act(() => trigger?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')).toBeTruthy());
  const input = host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  const names50 = [...Array.from({ length: 49 }, (_, i) => `PM${i + 1}`), 'Work'].join(', ');
  act(() => { setter?.call(input, names50); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await wait(() => expect([...document.querySelectorAll('[role="option"]')].some(el => el.textContent?.includes('검색 결과 50개'))).toBe(true));
  act(() => { [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.includes('검색 결과 50개'))?.click(); });
  await wait(() => expect(host.querySelectorAll('li[data-rule-id]')).toHaveLength(50));
  const workRow = [...host.querySelectorAll<HTMLElement>('li[data-rule-id]')].find(r => r.textContent?.includes('Motion Work'));
  act(() => workRow?.querySelector<HTMLButtonElement>('button[aria-label*="끄기"]')?.click());

  // Select the bar (module PM51, motion Work) and open bar highlight menu via Shift+F10
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  openBarHighlightMenu();

  const pm51Item = menuItem('Module PM51 강조') ?? [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(i => i.textContent?.includes('Module PM51 강조'));
  const workItem = menuItem('Motion Work 강조') ?? [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(i => i.textContent?.includes('Motion Work 강조'));
  expect(pm51Item).toBeTruthy();
  expect(pm51Item?.getAttribute('aria-disabled')).toBe('true');
  expect(pm51Item?.textContent).toContain('50');
  expect(workItem).toBeTruthy();
  expect(workItem?.getAttribute('aria-disabled')).not.toBe('true');
  act(() => workItem?.click());
  await wait(() => expect(workRow?.getAttribute('aria-label')).not.toContain('꺼짐'));
});

it('C1 probe 1: stays masked on same-query refresh with visits held across closed and opened surfaces (including bar menu and tooltip)', async () => {
  type Deferred = (res: MenuQueryResponse<unknown>) => void;
  let visitsMode: 'ok' | 'forbid' | 'defer' = 'ok';
  let summaryVersion = 'v1';
  const pendingVisits: Deferred[] = [];

  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') {
      if (visitsMode === 'forbid') return answer('forbidden');
      if (visitsMode === 'defer') return new Promise(resolve => { pendingVisits.push(resolve); });
      return good(visitRows());
    }
    if (req.endpoint === 'mcc.waferLinks') return good(chunkLinks((req.params as MccBarsParams).from));
    return twoBarFixture(req, summaryVersion);
  }, { to: SHORT_TO, basis: 'module', reload: true });
  await wait(() => expect(drawn()).toBe(true));

  // Select a bar so bar menu and selection description (tooltip/summary) are testable, and add Lot L01 while readable
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
  act(() => trigger?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')).toBeTruthy());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).not.toContain('방문 목록 읽는 중'));
  const input = host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => { setter?.call(input, 'L01'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  act(() => { setter?.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await wait(() => expect(legendEntries().some(e => e.label === 'Lot L01')).toBe(true));

  // Refresh 1: visits returns forbidden -> check closed and opened surfaces (window, bar menu, selection description/tooltip)
  visitsMode = 'forbid';
  summaryVersion = 'v2';
  pressMcc('Refresh fixture summary');
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).toContain('볼 권한 없음'));
  expect(host.textContent).not.toContain('L01');
  expect(host.textContent).not.toContain('W01');
  expect(host.textContent).toContain('wafer를 볼 권한 없음');

  // Refresh 2 (same query): hold the new visits reply! Must hide L01/W01 across ALL surfaces while loading
  visitsMode = 'defer';
  summaryVersion = 'v3';
  paintedPixels = [];
  pressMcc('Refresh fixture summary');
  await wait(() => expect(pendingVisits.length).toBeGreaterThan(0));
  await act(async () => { vi.advanceTimersToNextFrame(); });

  expect(host.textContent).not.toContain('L01');
  expect(host.textContent).not.toContain('W01');
  expect(legendEntries().some(e => e.label === 'Lot L01')).toBe(false);
  expect(countRgbPixels(HL_RGB[1]!)).toBe(0);
  // Check bar menu while visits held: wafer and Lot items must be disabled with loading reason, no names leaked
  await wait(() => expect(drawn()).toBe(true));
  act(() => {
    host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
  act(() => plot()?.focus());
  key('ArrowRight');
  openBarHighlightMenu();
  const menuText = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(i => i.textContent).join(' ');
  expect(menuText).not.toContain('L01');
  expect(menuText).not.toContain('W01');
  expect(menuText).toContain('wafer 연결 읽는 중');
  act(() => { document.querySelector('[role="menu"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });

  // Deliver the held visits reply -> access opens and surfaces restore (legend, summary, selection description, bar menu)
  visitsMode = 'ok';
  await act(async () => { pendingVisits.splice(0).forEach(r => r(good(visitRows()))); });
  await wait(() => expect(legendEntries().some(e => e.label === 'Lot L01')).toBe(true));
  expect(hasHighlight('Lot L01')).toBe(true);
  expect(host.textContent).toContain('W01');
  act(() => plot()?.focus());
  key('ArrowRight');
  openBarHighlightMenu();
  const restoredMenuText = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(i => i.textContent).join(' ');
  expect(restoredMenuText).toContain('wafer W01 강조');
  expect(restoredMenuText).toContain('Lot L01 강조');
  act(() => { document.querySelector('[role="menu"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
});

it('C1 probe 2: turning off the only Lot mid-retry hides its name until visits answers, then shows partial off row', async () => {
  type Deferred = { from: string; resolve: (res: MenuQueryResponse<unknown>) => void };
  let phase: 'initial' | 'defer' = 'initial';
  let holdVisits = false;
  const pendingVisits: Array<(res: MenuQueryResponse<unknown>) => void> = [];
  const pendingLinks: Deferred[] = [];

  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') {
      if (holdVisits) return new Promise(resolve => { pendingVisits.push(resolve); });
      return good(visitRows());
    }
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (phase === 'defer') return new Promise(resolve => { pendingLinks.push({ from, resolve }); });
      if (from === '2026-09-25T09:30:00') return new Promise(resolve => { pendingLinks.push({ from, resolve }); });
      return good(chunkLinks(from));
    }
    return twoBarFixture(req);
  }, { to: TO, basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));

  const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
  act(() => trigger?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')).toBeTruthy());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).not.toContain('방문 목록 읽는 중'));
  const input = host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => { setter?.call(input, 'L01'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  await wait(() => expect(pendingLinks.some(p => p.from === '2026-09-25T09:30:00')).toBe(true));

  // Refuse 09:30 links
  phase = 'defer';
  holdVisits = true;
  await act(async () => { pendingLinks.splice(0).forEach(p => p.resolve(answer('forbidden'))); });
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).toContain('볼 권한 없음'));

  // Begin Retry while deferring visits and links
  const retryBtn = [...(host.querySelector('[data-floating-window]')?.querySelectorAll('button') ?? [])]
    .find(b => b.textContent?.includes('다시 읽기')) as HTMLButtonElement | undefined;
  expect(retryBtn).toBeTruthy();
  act(() => retryBtn?.click());
  await wait(() => expect(pendingVisits.length).toBeGreaterThan(0));

  // Turn off the only Lot while visits is still loading -> name stays hidden!
  const lotRow = host.querySelector<HTMLElement>('li[data-rule-id]');
  act(() => lotRow?.querySelector<HTMLButtonElement>('button[aria-label*="끄기"]')?.click());
  await act(async () => { vi.advanceTimersToNextFrame(); });
  expect(host.textContent).not.toContain('L01');

  // Answer visits -> off Lot L01 restores its name with partial status (no refusal)
  await act(async () => { pendingVisits.splice(0).forEach(r => r(good(visitRows()))); });
  await wait(() => expect(host.textContent).toContain('Lot L01'));
  expect(host.textContent).not.toContain('볼 권한 없음');
});

it.each(['visits', 'links'] as const)('says once on the chart that the data changed when bars and links changed version and %s failed', async failing => {
  const second = '2026-09-25T09:30:00', third = '2026-09-25T10:00:00';
  const changed = { ...answer('error'), message: 'chunk_version_changed' };
  let refused = false, refuseLinks: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return refused && failing === 'visits' ? answer('error') : good(visitRows());
    const { from } = req.params as MccBarsParams;
    if (req.endpoint === 'mcc.bars' && from === third) return changed;
    if (req.endpoint !== 'mcc.waferLinks') return twoBarFixture(req, 'v1');
    if (!refused) return from === second ? new Promise(resolve => { refuseLinks = () => resolve(answer('forbidden')); }) : good(chunkLinks(from));
    return from === FROM || failing === 'visits' ? changed : answer('error');
  }, { to: TO, basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  const floating = () => host.querySelector('[data-floating-window]');
  act(() => host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]')?.click());
  await wait(() => expect(floating()).toBeTruthy());
  await wait(() => expect(floating()?.textContent).not.toContain('방문 목록 읽는 중'));
  const input = floating()!.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => { setter?.call(input, 'L01'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  await wait(() => expect(Boolean(refuseLinks)).toBe(true));
  refused = true;
  await act(async () => refuseLinks?.());
  await wait(() => expect(floating()?.textContent).toContain('볼 권한 없음'));
  act(() => [...floating()!.querySelectorAll('button')].find(button => button.textContent?.trim() === '다시 읽기')?.click());
  await wait(() => expect(floating()?.textContent).toContain('기간 요약 다시 읽기'));
  const under = (text: string) => [...host.querySelectorAll('*')]
    .filter(node => !node.children.length && !node.closest('.sr-only') && node.textContent?.trim() === text && !floating()?.contains(node));
  expect(under('다시 읽기')).toHaveLength(1);
  expect(under('기간 요약 다시 읽기')).toHaveLength(1);
  const sentence = '일부 시간의 데이터가 바뀌었습니다.', said = (node: Element | null) => (node?.textContent?.split(sentence).length ?? 1) - 1;
  const spoken = said(host.querySelector('.sr-only[role="status"][aria-atomic="false"]'));
  expect(spoken).toBe(1);
  expect(said(host) - said(floating()) - spoken).toBe(1);
  expect(under(failing === 'visits' ? 'wafer 방문 목록을 읽지 못했습니다.' : 'wafer 연결을 읽지 못함')).toHaveLength(1);
});

it('C1 probe 3: offers summary refresh the ordinary way on chunk_version_changed after retry and settles after refresh', async () => {
  let summaryVersion = 'v1';
  let linksMode: 'forbid-second' | 'version-changed' | 'ok' = 'forbid-second';
  let resolveForbid: (() => void) | undefined;

  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (linksMode === 'forbid-second' && from === '2026-09-25T09:30:00') {
        return new Promise(resolve => { resolveForbid = () => resolve(answer('forbidden')); });
      }
      if (linksMode === 'version-changed') {
        return { ...answer('error'), message: 'chunk_version_changed' };
      }
      return good(chunkLinks(from));
    }
    return twoBarFixture(req, summaryVersion);
  }, { to: TO, basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));

  const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
  act(() => trigger?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')).toBeTruthy());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).not.toContain('방문 목록 읽는 중'));
  const input = host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => { setter?.call(input, 'L01'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  await wait(() => expect(Boolean(resolveForbid)).toBe(true));

  // Refuse 09:30 links
  linksMode = 'version-changed';
  await act(async () => resolveForbid?.());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).toContain('볼 권한 없음'));

  // Retry gets chunk_version_changed -> goes the ordinary way with «기간 요약 다시 읽기»
  const retryBtn = [...(host.querySelector('[data-floating-window]')?.querySelectorAll('button') ?? [])]
    .find(b => b.textContent?.includes('다시 읽기')) as HTMLButtonElement | undefined;
  act(() => retryBtn?.click());
  await wait(() => {
    const refreshBtn = [...(host.querySelector('[data-floating-window]')?.querySelectorAll('button') ?? [])]
      .find(b => b.textContent?.includes('기간 요약 다시 읽기'));
    expect(Boolean(refreshBtn)).toBe(true);
  });
  expect(host.querySelector('[data-floating-window]')?.textContent).not.toContain('볼 권한 없음');

  // Clicking «기간 요약 다시 읽기» refreshes summary and restores matches
  summaryVersion = 'v2';
  linksMode = 'ok';
  const refreshBtn = [...(host.querySelector('[data-floating-window]')?.querySelectorAll('button') ?? [])]
    .find(b => b.textContent?.includes('기간 요약 다시 읽기')) as HTMLButtonElement | undefined;
  act(() => refreshBtn?.click());
  await wait(() => expect(legendEntries().some(e => e.label === 'Lot L01')).toBe(true));
  expect(hasHighlight('Lot L01')).toBe(true);
});

/** A Lot is highlighted on Module rows and one of its link windows changed version, so the summary has to be read again. */
async function lotWithChangedLinks(after: (req: Parameters<PlatformAdapter['menuQuery']>[0]) => ReturnType<PlatformAdapter['menuQuery']>) {
  let refreshed = false;
  load(async req => {
    if (refreshed) return after(req);
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint !== 'mcc.waferLinks') return twoBarFixture(req);
    const { from } = req.params as MccBarsParams;
    return from === FROM ? good(chunkLinks(from)) : { ...answer('error'), message: 'chunk_version_changed' };
  }, { to: TO, basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  const floating = () => host.querySelector('[data-floating-window]');
  act(() => host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]')?.click());
  await wait(() => expect(floating()).toBeTruthy());
  await wait(() => expect(floating()?.textContent).not.toContain('방문 목록 읽는 중'));
  const input = floating()!.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => { setter?.call(input, 'L01'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  const buttons = (label: string, inside: Element = host) => [...inside.querySelectorAll('button')].filter(node => !node.closest('[inert]') && node.textContent?.trim() === label);
  await wait(() => expect(buttons('기간 요약 다시 읽기', floating()!)).toHaveLength(1));
  return { floating, buttons, refresh: () => { refreshed = true; act(() => buttons('기간 요약 다시 읽기')[0]?.click()); } };
}

it('keeps the visit failure and its Retry above the chart when the refreshed period has no Motion to draw', async () => {
  const { floating, buttons, refresh } = await lotWithChangedLinks(async req => req.endpoint === 'mcc.waferVisits' ? answer('error')
    : req.endpoint === 'mcc.summary' ? good(splitMccChunks(wallClockEpochMs(String(req.context.from))!, wallClockEpochMs(String(req.context.to))!)
      .flatMap(({ from, to }) => ([['robot', 'VTM1', 'VTM'], ['target', 'PM1', 'PM'], ['source', 'LL1', 'LL']] as const).map<MccSummaryRow>(([moduleId, moduleName, moduleType]) =>
        ({ from, to, version: 'v2', moduleId, moduleName, moduleType, motion: null, fromId: null, toId: null, started: 0, busyMs: 0 }))))
    : good(packColumnarRows([], { dictionary: req.endpoint === 'mcc.bars' ? MCC_BARS_DICTIONARY : MCC_WAFER_LINKS_DICTIONARY })));
  act(() => floating()?.querySelector<HTMLButtonElement>('button[aria-label="닫기"]')?.click());
  expect(floating()).toBeNull();
  refresh();
  await wait(() => expect(host.textContent).toContain(MCC_MESSAGES.empty.ko));
  await wait(() => expect(host.textContent).toContain('wafer 방문 목록을 읽지 못했습니다.'));
  expect(host.textContent).toContain('Motion 0건');
  expect(buttons('다시 읽기')).toHaveLength(1);
});

it('keeps focus on Retry in the window when a second failed read adds its words', async () => {
  let failVisits: (() => void) | undefined;
  const { floating, buttons, refresh } = await lotWithChangedLinks(async req => {
    if (req.endpoint === 'mcc.waferVisits') return new Promise(resolve => { failVisits = () => resolve(answer('error')); });
    return req.endpoint === 'mcc.waferLinks' ? answer('error') : twoBarFixture(req, 'v2');
  });
  refresh();
  await wait(() => expect(buttons('다시 읽기', floating()!)).toHaveLength(1));
  const [retry] = buttons('다시 읽기', floating()!);
  act(() => retry?.focus());
  expect(floating()?.textContent).not.toContain('wafer 방문 목록을 읽지 못했습니다.');
  await act(async () => failVisits?.());
  await wait(() => expect(floating()?.textContent).toContain('wafer 방문 목록을 읽지 못했습니다. wafer 연결을 읽지 못함'));
  expect(buttons('다시 읽기', floating()!)).toEqual([retry]);
  expect(document.activeElement === retry).toBe(true);
});

it('opens again when an owed window is let through but too large to send', async () => {
  let summaryVersion = 'v1';
  let linksMode: 'forbid-second' | 'too-large' = 'forbid-second';
  let resolveForbid: (() => void) | undefined;

  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (linksMode === 'forbid-second' && from === '2026-09-25T09:30:00') {
        return new Promise(resolve => { resolveForbid = () => resolve(answer('forbidden')); });
      }
      if (linksMode === 'too-large') {
        return answer('too_large');
      }
      return good(chunkLinks(from));
    }
    return twoBarFixture(req, summaryVersion);
  }, { to: TO, basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));

  const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
  act(() => trigger?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')).toBeTruthy());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).not.toContain('방문 목록 읽는 중'));
  const input = host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => { setter?.call(input, 'L01'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  await wait(() => expect(Boolean(resolveForbid)).toBe(true));

  // Refuse 09:30 links
  linksMode = 'too-large';
  await act(async () => resolveForbid?.());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).toContain('볼 권한 없음'));

  const retryBtn = [...(host.querySelector('[data-floating-window]')?.querySelectorAll('button') ?? [])]
    .find(b => b.textContent?.includes('다시 읽기')) as HTMLButtonElement | undefined;
  act(() => retryBtn?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).toContain('일부를 읽지 못함'));
  expect(legendEntries().some(e => e.label === 'Lot L01')).toBe(true);
  expect(host.textContent).not.toContain('볼 권한 없음');
});

it('C9 probe 4: Escape after stepping from a bar-menu start clears the start instead of resurrecting 1/2', async () => {
  load(async req => req.endpoint === 'mcc.summary' || req.endpoint === 'mcc.bars'
    ? twoBarFixture(req) : answer('empty'));
  await wait(() => expect(drawn()).toBe(true));

  // Focus first bar WITHOUT selecting it, open bar menu via ContextMenu, add Module VTM1
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
  act(() => menuItem('Module VTM1 강조')?.click());
  await wait(() => expect(hasHighlight('Module VTM1')).toBe(true));

  const summaryNext = namedButton('다음 강조 막대') as HTMLButtonElement | undefined;
  expect(summaryNext?.previousElementSibling?.textContent?.trim()).toBe('1/2');

  // Step Next -> 2/2 (selects bar 2)
  act(() => summaryNext?.click());
  await wait(() => expect(summaryNext?.previousElementSibling?.textContent?.trim()).toBe('2/2'));

  // Press Escape on plot -> clears selection AND must NOT resurrect 1/2!
  act(() => plot()?.focus());
  key('Escape');
  // No place is shown, and the count stands once, in the line's own text.
  await wait(() => expect(summaryNext?.previousElementSibling?.getAttribute('aria-label')).toBe('이전 강조 막대'));
  expect(summaryNext?.parentElement?.textContent?.match(/2건/gu)).toHaveLength(1);
});

it('C9 probe 5: adding a second line from another bar keeps the first line start, and re-picking an already-on line keeps its start', async () => {
  load(async req => req.endpoint === 'mcc.summary' || req.endpoint === 'mcc.bars'
    ? twoBarFixture(req) : answer('empty'));
  await wait(() => expect(drawn()).toBe(true));

  // Open highlight window so we can observe both rows' positions simultaneously
  const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
  act(() => trigger?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')).toBeTruthy());

  // Focus bar 1 (shared: VTM1 + Transfer) without selecting, add Module VTM1 -> starts at 1/2
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
  act(() => menuItem('Module VTM1 강조')?.click());
  const rows = () => [...(host.querySelectorAll<HTMLElement>('[data-floating-window] li[data-rule-id]'))];
  await wait(() => expect(rows().find(r => r.dataset.rule === 'Module VTM1')?.textContent).toContain('1/2'));

  // Focus bar 3 (transfer-only: PM1 + Transfer) without selecting, add Motion Transfer -> Transfer starts at 2/2, VTM1 MUST KEEP 1/2!
  act(() => plot()?.focus());
  key('ArrowDown');
  key('ArrowDown');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Motion Transfer 강조'))).toBe(true));
  act(() => menuItem('Motion Transfer 강조')?.click());
  await wait(() => expect(rows().find(r => r.dataset.rule === 'Motion Transfer')?.textContent).toContain('2/2'));
  expect(rows().find(r => r.dataset.rule === 'Module VTM1')?.textContent).toContain('1/2');

  // Re-pick already-on Module VTM1 from bar 2 (vtm-only) -> shows VTM1 under the chart and starts its walk at bar 2 (2/2).
  act(() => plot()?.focus());
  key('ArrowUp');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
  act(() => menuItem('Module VTM1 강조')?.click());
  await wait(() => expect(rows().find(r => r.dataset.rule === 'Module VTM1')?.textContent).toContain('2/2'));
  expect(hasHighlight('Module VTM1')).toBe(true);
});

it('Q1: keeps the exact same paint object after a step, a press on a bar, and an Escape', async () => {
  const spy = vi.spyOn(barHighlight, 'paintHighlights');
  try {
    await selectSharedBar();
    chooseHighlight('Module VTM1 강조');
    await wait(() => expect(hasHighlight('Module VTM1')).toBe(true));
    const paintBefore = spy.mock.results.at(-1)?.value?.paint;
    expect(paintBefore).toBeDefined();
    const callsBefore = spy.mock.calls.length;

    // Step Next
    const summaryNext = namedButton('다음 강조 막대') as HTMLButtonElement | undefined;
    act(() => summaryNext?.click());
    await wait(() => expect(summaryNext?.previousElementSibling?.textContent?.trim()).toBe('2/2'));
    expect(spy.mock.calls.length).toBe(callsBefore);

    // Press on a bar (ArrowDown + Enter)
    act(() => plot()?.focus());
    key('ArrowDown');
    key('Enter');
    await act(async () => { vi.advanceTimersToNextFrame(); });
    expect(spy.mock.calls.length).toBe(callsBefore);

    // Press Escape
    act(() => plot()?.focus());
    key('Escape');
    await act(async () => { vi.advanceTimersToNextFrame(); });
    expect(spy.mock.calls.length).toBe(callsBefore);
    expect(spy.mock.results.at(-1)?.value?.paint).toBe(paintBefore);
  } finally {
    spy.mockRestore();
  }
});

it('Q1: keeps the exact same paint object for a settled Module and Lot list on steps across a window border, a bar press, and Escape', async () => {
  const spy = vi.spyOn(barHighlight, 'paintHighlights');
  try {
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
      if (req.endpoint === 'mcc.waferLinks') return good(chunkLinks((req.params as MccBarsParams).from));
      return twoBarFixture(req);
    }, { to: '2026-09-25T10:00:00', basis: 'module' });
    await wait(() => expect(drawn()).toBe(true));

    // Open highlight window and add both Module VTM1 and Lot L01
    const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
    act(() => trigger?.click());
    await wait(() => expect(host.querySelector('[data-floating-window]')).toBeTruthy());
    await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).not.toContain('방문 목록 읽는 중'));
    const input = host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => { setter?.call(input, 'VTM1, L01'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await wait(() => expect([...document.querySelectorAll('[role="option"]')].some(el => el.textContent?.includes('검색 결과 2개'))).toBe(true));
    act(() => { [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.includes('검색 결과 2개'))?.click(); });
    // Wait until both chunks (09:00 and 09:30) settle -> Lot L01 has 4 bars total (2 per chunk)
    await wait(() => {
      const lotRow = [...host.querySelectorAll<HTMLElement>('li[data-rule-id]')].find(r => r.dataset.rule === 'Lot L01');
      expect(lotRow?.textContent).toContain('4건');
      expect(lotRow?.textContent).not.toContain('읽는 중');
    });

    const paintBefore = spy.mock.results.at(-1)?.value?.paint;
    expect(paintBefore).toBeDefined();
    const callsBefore = spy.mock.calls.length;

    // Step Next on Lot L01 from count-only -> 1/4 -> 2/4 -> 3/4 (crossing the 09:00 / 09:30 window border!)
    const lotRow = () => [...host.querySelectorAll<HTMLElement>('li[data-rule-id]')].find(r => r.dataset.rule === 'Lot L01')!;
    const stepNext = () => lotRow().querySelector<HTMLButtonElement>('button[aria-label*="다음 막대"]')!;
    act(() => stepNext().click());
    await wait(() => expect(lotRow().textContent).toContain('1/4'));
    expect(spy.mock.calls.length).toBe(callsBefore);

    act(() => stepNext().click());
    await wait(() => expect(lotRow().textContent).toContain('2/4'));
    expect(spy.mock.calls.length).toBe(callsBefore);

    act(() => stepNext().click());
    await wait(() => expect(lotRow().textContent).toContain('3/4'));
    expect(spy.mock.calls.length).toBe(callsBefore);

    // Press on a bar (ArrowDown + Enter)
    act(() => plot()?.focus());
    key('ArrowDown');
    key('Enter');
    await act(async () => { vi.advanceTimersToNextFrame(); });
    expect(spy.mock.calls.length).toBe(callsBefore);

    // Press Escape
    act(() => plot()?.focus());
    key('Escape');
    await act(async () => { vi.advanceTimersToNextFrame(); });
    expect(spy.mock.calls.length).toBe(callsBefore);
    expect(spy.mock.results.at(-1)?.value?.paint).toBe(paintBefore);
  } finally {
    spy.mockRestore();
  }
});

it('C21: shows «wafer 이름 모름» in row, legend and chart summary when a present visit has an unknown wafer name', async () => {
  let version = 'v1';
  let unnamed = false;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') {
      return good(packColumnarRows([
        { visitId: 'v1', waferName: unnamed ? null : 'W01', lotId: null, enteredAt: wallClockEpochMs(FROM), enteredState: 'known', leftAt: null, leftState: 'outside' },
      ], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.waferLinks') return good(chunkLinks((req.params as MccBarsParams).from));
    return twoBarFixture(req, version);
  }, { reload: true, basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));

  const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
  act(() => trigger?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')).toBeTruthy());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).not.toContain('방문 목록 읽는 중'));
  const input = host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => { setter?.call(input, 'W01'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  await wait(() => expect(legendEntries().some(e => e.label === 'wafer W01')).toBe(true));

  // Refresh where visit v1 is still present, now with waferName: null
  unnamed = true;
  version = 'v2';
  pressMcc('Refresh fixture summary');
  await wait(() => expect(legendEntries().some(e => e.label === 'wafer 이름 모름')).toBe(true));
  expect(host.textContent).not.toContain('W01');
  const row = host.querySelector<HTMLElement>('[data-floating-window] li[data-rule-id]');
  expect(row?.textContent).toContain('wafer 이름 모름');
  expect(contains('[role="status"]', 'wafer 이름 모름 강조 · 2건')).toBe(true);
});

const tabUrl = `/mars/mcc?v=1&scopeId=${SCOPE_A}&from=${FROM}&to=${SHORT_TO}&selectedEquipmentIds=${EQ}`;
const tabAnswer: PlatformAdapter['menuQuery'] = async req => req.endpoint === 'mcc.summary' || req.endpoint === 'mcc.bars'
  ? twoBarFixture(req) : answer('empty');

function mountTabFixture(menuQuery = tabAnswer, adapterSession = session) {
  let tabs!: NonNullable<ReturnType<typeof useTestMainTab>>;
  function Outlet() {
    tabs = useTestMainTab()!;
    return <><Controls /><SummaryReload /><MccPage key={tabs.tab} /></>;
  }
  const adapter = testAdapter({ session: () => adapterSession, menuQuery });
  act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs>
    <Outlet />
  </PlatformProvider></I18nProvider>));
  return () => tabs;
}

function selectTabBar() {
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
}

function openTabHighlights() {
  act(() => { host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]')?.click(); });
}

it('returns to each of two live MCC tabs with its own list, selected line and undo', async () => {
  window.history.replaceState(null, '', tabUrl);
  const tabs = mountTabFixture();
  await wait(() => expect(drawn()).toBe(true));
  const original = tabs().tab;
  selectTabBar();
  chooseHighlight('Module VTM1 강조');
  chooseHighlight('Motion Transfer 강조');
  chooseHighlight('Module VTM1 강조');
  await wait(() => expect(hasHighlight('Module VTM1')).toBe(true));
  openTabHighlights();
  await wait(() => expect(Boolean(namedButton('Module VTM1 색 바꾸기'))).toBe(true));
  pressMcc('Module VTM1 색 바꾸기');
  const color = document.querySelector<HTMLButtonElement>('button[aria-label="진한 빨강"]');
  expect(Boolean(color)).toBe(true);
  act(() => { color?.click(); });
  pressMcc('Motion Transfer 끄기');

  await act(async () => { tabs().activate('other-mcc', tabUrl, []); });
  await wait(() => expect(drawn()).toBe(true));
  expect(hasHighlight('Module VTM1')).toBe(false);
  selectTabBar();
  chooseHighlight('Motion Transfer 강조');

  await act(async () => { tabs().activate(original, tabUrl, []); });
  await wait(() => expect(drawn()).toBe(true));
  expect(legendEntries().find(entry => entry.label === 'Module VTM1')?.color).toBe('rgb(160, 0, 16)');
  expect(legendEntries().some(entry => entry.label === 'Motion Transfer')).toBe(false);
  expect(hasHighlight('Module VTM1')).toBe(true);
  openTabHighlights();
  await wait(() => expect(Boolean(namedButton('Motion Transfer 켜기'))).toBe(true));
  expect([...host.querySelectorAll('li[data-rule]')].map(line => line.getAttribute('data-rule')))
    .toEqual(['Motion Transfer', 'Module VTM1']);
  act(() => plot()?.focus());
  ctrlZFromFocus();
  await wait(() => expect(legendEntries().some(entry => entry.label === 'Motion Transfer')).toBe(true));

  await act(async () => { tabs().activate('other-mcc', tabUrl, []); });
  await wait(() => expect(hasHighlight('Motion Transfer')).toBe(true));
  expect(legendEntries().some(entry => entry.label === 'Module VTM1')).toBe(false);
});

it.each(['tab close', 'applied query', 'cleared target', 'summary refusal', 'reload', 'different person'] as const)(
  'starts with an empty list and undo after %s and returning to the original query',
  async event => {
    window.history.replaceState(null, '', tabUrl);
    let refused = false;
    const tabs = mountTabFixture(async (req, signal) => refused && req.endpoint === 'mcc.summary'
      ? answer('forbidden') : tabAnswer(req, signal));
    await wait(() => expect(drawn()).toBe(true));
    selectTabBar();
    chooseHighlight('Module VTM1 강조');
    expect(hasHighlight('Module VTM1')).toBe(true);
    const original = tabs().tab;

    if (event === 'tab close') {
      const other = 'mcc-open-while-original-closes';
      await act(async () => { tabs().activate(other, tabUrl, []); });
      expect(tabs().tab).toBe(other);
      await wait(() => expect(hasHighlight('Module VTM1')).toBe(false));
      act(() => { tabs().forget(original); });
      await act(async () => { tabs().activate(original, tabUrl, []); });
    } else if (event === 'applied query' || event === 'cleared target') {
      await act(async () => update({ selection: event === 'applied query' ? [NEXT_EQ] : [] }));
      await wait(() => expect(hasHighlight('Module VTM1')).toBe(false));
      await act(async () => update({ selection: [EQ] }));
    } else if (event === 'summary refusal') {
      refused = true;
      pressMcc('Refresh fixture summary');
      await wait(() => expect(host.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
      refused = false;
      pressMcc('Refresh fixture summary');
    } else if (event === 'reload') {
      act(() => root.unmount());
      root = createRoot(host);
      mountTabFixture();
    } else {
      mountTabFixture(tabAnswer, { ...session, user: { ...session.user, id: 'different-person' } });
    }
    await wait(() => expect(drawn()).toBe(true));
    expect(hasHighlight('Module VTM1')).toBe(false);
    expect(legendEntries().some(entry => entry.label === 'Module VTM1')).toBe(false);
    expect(namedButton('보기 되돌리기')?.getAttribute('aria-disabled')).toBe('true');
  },
);

it('keeps the later selected highlight line when undoing an earlier list edit, and falls back when undo removes it', async () => {
  window.history.replaceState(null, '', tabUrl);
  const tabs = mountTabFixture();
  await wait(() => expect(drawn()).toBe(true));
  const original = tabs().tab;
  selectTabBar();
  chooseHighlight('Module VTM1 강조');
  chooseHighlight('Motion Transfer 강조');
  await wait(() => expect(hasHighlight('Motion Transfer')).toBe(true));

  // Recolor Module VTM1 while Motion Transfer is the selected line.
  openTabHighlights();
  await wait(() => expect(Boolean(namedButton('Module VTM1 색 바꾸기'))).toBe(true));
  pressMcc('Module VTM1 색 바꾸기');
  const color = document.querySelector<HTMLButtonElement>('button[aria-label="진한 빨강"]');
  expect(Boolean(color)).toBe(true);
  act(() => { color?.click(); });
  await wait(() => expect(legendEntries().find(entry => entry.label === 'Module VTM1')?.color).toBe('rgb(160, 0, 16)'));

  // Independently reselect Module VTM1, switch tabs away and back, then undo the recolor.
  chooseHighlight('Module VTM1 강조');
  await wait(() => expect(hasHighlight('Module VTM1')).toBe(true));
  await act(async () => { tabs().activate('other-mcc', tabUrl, []); });
  await wait(() => expect(drawn()).toBe(true));
  await act(async () => { tabs().activate(original, tabUrl, []); });
  await wait(() => expect(drawn()).toBe(true));

  act(() => plot()?.focus());
  ctrlZFromFocus();
  await wait(() => expect(legendEntries().find(entry => entry.label === 'Module VTM1')?.color).toBe('rgb(0, 180, 255)'));
  expect(hasHighlight('Module VTM1')).toBe(true);

  // Undoing the addition of the currently selected line falls back to the remaining visible line.
  chooseHighlight('Motion Transfer 강조');
  await wait(() => expect(hasHighlight('Motion Transfer')).toBe(true));
  act(() => plot()?.focus());
  ctrlZFromFocus();
  await wait(() => expect(legendEntries().some(entry => entry.label === 'Motion Transfer')).toBe(false));
  expect(hasHighlight('Module VTM1')).toBe(true);
});

it('opens 24 named colours in a two-dimensional keyboard grid', async () => {
  await selectSharedBar();
  chooseHighlight('Module VTM1 강조');
  openTabHighlights();
  pressMcc('Module VTM1 색 바꾸기');
  const grid = document.querySelector('[role="radiogroup"][aria-label="색"]');
  const options = Array.from(grid?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []);
  expect(options).toHaveLength(24);
  expect(options.filter(button => button.tabIndex === 0)).toHaveLength(1);
  const selected = grid?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
  expect(selected?.getAttribute('aria-label')).toBe('하늘색');
  act(() => {
    options[5]?.focus();
    options[5]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
  });
  expect(document.activeElement === options[21]).toBe(true);
  act(() => options[21]?.click());
  await act(async () => vi.advanceTimersToNextFrame());
  expect(document.activeElement === namedButton('Module VTM1 색 바꾸기')).toBe(true);
  ctrlZFromFocus();
  expect(legendEntries().find(entry => entry.label === 'Module VTM1')?.color).toBe('rgb(0, 180, 255)');
});

it('persists an own colour and paints it with one undo step after native preview', async () => {
  await selectSharedBar();
  chooseHighlight('Module VTM1 강조');
  openTabHighlights();
  pressMcc('Module VTM1 색 바꾸기');
  const add = document.querySelector<HTMLButtonElement>('button[aria-label="내 색 추가"]');
  expect(Boolean(add)).toBe(true);
  act(() => add?.click());
  const input = document.querySelector<HTMLInputElement>('input[type="color"][aria-label="색 고르기"]');
  expect(Boolean(input)).toBe(true);
  act(() => {
    input!.value = '#bd3469';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await wait(() => expect(countRgbPixels([189, 52, 105])).toBeGreaterThan(0));
  act(() => {
    input!.value = '#23714a';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    input!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await wait(() => expect(countRgbPixels([35, 113, 74])).toBeGreaterThan(0));
  expect(legendEntries().find(entry => entry.label === 'Module VTM1')?.color).toBe('rgb(35, 113, 74)');
  ctrlZFromFocus();
  expect(legendEntries().find(entry => entry.label === 'Module VTM1')?.color).toBe('rgb(0, 180, 255)');

  await act(async () => root.render(null));
  await selectSharedBar();
  chooseHighlight('Module VTM1 강조');
  openTabHighlights();
  pressMcc('Module VTM1 색 바꾸기');
  const saved = document.querySelector<HTMLButtonElement>('button[aria-label="#23714a"]');
  expect(Boolean(saved)).toBe(true);
  act(() => document.querySelector<HTMLButtonElement>('button[aria-label="내 색 추가"]')?.click());
  const duplicate = document.querySelector<HTMLInputElement>('input[type="color"][aria-label="색 고르기"]');
  expect(Boolean(duplicate)).toBe(true);
  act(() => {
    duplicate!.value = '#23714a';
    duplicate!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  pressMcc('Module VTM1 색 바꾸기');
  expect(document.querySelectorAll('button[aria-label="#23714a"]')).toHaveLength(1);
  const remove = document.querySelector<HTMLButtonElement>('button[aria-label="#23714a 지우기"]');
  expect(Boolean(remove)).toBe(true);
  act(() => remove?.click());
  expect(document.querySelector('button[aria-label="#23714a"]') === null).toBe(true);
  expect(legendEntries().find(entry => entry.label === 'Module VTM1')?.color).toBe('rgb(35, 113, 74)');
});

it('refuses malformed hex, cancels with Escape, and selects a matching preset without saving a duplicate', async () => {
  await selectSharedBar();
  chooseHighlight('Module VTM1 강조');
  openTabHighlights();
  pressMcc('Module VTM1 색 바꾸기');
  const addOwn = () => act(() => document.querySelector<HTMLButtonElement>('button[aria-label="내 색 추가"]')?.click());
  const hexInput = () => document.querySelector<HTMLInputElement>('input[aria-label="색 코드"]');
  const enter = (text: string) => act(() => {
    const input = hexInput()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  addOwn();
  expect(Boolean(hexInput())).toBe(true);
  enter('#123xyz');
  expect(hexInput()?.getAttribute('aria-invalid')).toBe('true');
  expect(legendEntries().find(entry => entry.label === 'Module VTM1')?.color).toBe('rgb(0, 180, 255)');
  act(() => hexInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(hexInput() === null).toBe(true);
  expect(document.activeElement?.getAttribute('aria-checked')).toBe('true');

  addOwn();
  enter('#A00010');
  await wait(() => expect(legendEntries().find(entry => entry.label === 'Module VTM1')?.color).toBe('rgb(160, 0, 16)'));
  pressMcc('Module VTM1 색 바꾸기');
  expect(document.querySelector('button[aria-label="#a00010"]') === null).toBe(true);
  expect(document.querySelector('button[aria-label="진한 빨강"]')?.getAttribute('aria-checked')).toBe('true');
});

const OWN_KEY = `mcc:own-highlight-colors:v1:${session.user.id}`;
const storedColors = () => readLocalStorage(OWN_KEY, raw => JSON.parse(raw ?? '[]') as string[], []);
const hexField = () => document.querySelector<HTMLInputElement>('input[aria-label="색 코드"]');
const openOwnColor = (label = 'Module VTM1') => {
  pressMcc(`${label} 색 바꾸기`);
  act(() => document.querySelector<HTMLButtonElement>('button[aria-label="내 색 추가"]')?.click());
};
const typeHex = (text: string) => act(() => {
  const input = hexField()!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const applyHex = (text: string) => {
  typeHex(text);
  act(() => { hexField()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
};
const lineColor = (label: string) => legendEntries().find(entry => entry.label === label)?.color;
const ownSwatch = (name: string) => document.querySelector(`[role="radio"][aria-label="${name}"]`);

it('keeps another window\'s removal when a colour is added after storage had refused one', async () => {
  writeLocalStorage(OWN_KEY, '["#111111"]');
  try {
    await selectSharedBar();
    chooseHighlight('Module VTM1 강조');
    openTabHighlights();
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    openOwnColor();
    applyHex('#222222');
    full.mockRestore();
    // The row has its colour. The list is what is stored, so the refused colour is not offered as kept.
    await wait(() => expect(lineColor('Module VTM1')).toBe('rgb(34, 34, 34)'));
    pressMcc('Module VTM1 색 바꾸기');
    expect(ownSwatch('#111111') !== null).toBe(true);
    expect(ownSwatch('#222222') === null).toBe(true);

    act(() => {
      writeLocalStorage(OWN_KEY, '[]');
      window.dispatchEvent(new StorageEvent('storage', { key: OWN_KEY }));
    });
    expect(ownSwatch('#111111') === null).toBe(true);
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="내 색 추가"]')?.click());
    applyHex('#333333');
    expect(storedColors()).toEqual(['#333333']);
  } finally { writeLocalStorage(OWN_KEY, null); }
});

it('adds to the stored list as it is now, even before word of another window\'s change arrives', async () => {
  writeLocalStorage(OWN_KEY, '["#111111"]');
  try {
    await selectSharedBar();
    chooseHighlight('Module VTM1 강조');
    openTabHighlights();
    openOwnColor();
    writeLocalStorage(OWN_KEY, '["#444444"]');
    applyHex('#333333');
    expect(storedColors()).toEqual(['#444444', '#333333']);
  } finally { writeLocalStorage(OWN_KEY, null); }
});

it.each([
  ['the untouched hex field', 'input[aria-label="색 코드"]', undefined],
  ['the browser colour control', 'input[type="color"]', undefined],
  ['the browser colour control beside an edited hex field', 'input[type="color"]', '#12'],
])('undoes the latest view step from %s', async (_, selector, typed) => {
  await selectSharedBar();
  const initial = timeReadout();
  chooseHighlight('Module VTM1 강조');
  openTabHighlights();
  pressMcc('확대');
  act(() => vi.advanceTimersToNextFrame());
  expect(timeReadout()).not.toBe(initial);
  openOwnColor();
  if (typed) typeHex(typed);
  act(() => document.querySelector<HTMLInputElement>(selector)?.focus());
  expect(document.activeElement?.matches(selector)).toBe(true);
  ctrlZFromFocus();
  await wait(() => expect(timeReadout()).toBe(initial));
});

it.each([
  ['edited', false],
  ['typed back to the opening code', true],
])('leaves the undo keys to the hex field once its text was %s', async (_, back) => {
  await selectSharedBar();
  const initial = timeReadout();
  chooseHighlight('Module VTM1 강조');
  openTabHighlights();
  pressMcc('확대');
  act(() => vi.advanceTimersToNextFrame());
  const zoomed = timeReadout();
  openOwnColor();
  const opened = hexField()?.value ?? '';
  typeHex('#12');
  if (back) typeHex(opened);
  act(() => hexField()?.focus());
  ctrlZFromFocus();
  act(() => vi.advanceTimersToNextFrame());
  expect(zoomed).not.toBe(initial);
  expect(timeReadout()).toBe(zoomed);
});

it('says when another line uses an own colour', async () => {
  try {
    await selectSharedBar();
    chooseHighlight('Module VTM1 강조');
    chooseHighlight('Motion Transfer 강조');
    openTabHighlights();
    openOwnColor();
    applyHex('#345678');
    pressMcc('Motion Transfer 색 바꾸기');
    const used = ownSwatch('#345678 · 다른 강조가 사용 중');
    expect(used !== null).toBe(true);
    expect(used?.parentElement?.querySelector('[data-used-dot]') !== null).toBe(true);
    expect(document.querySelector('button[aria-label="#345678 지우기"]') !== null).toBe(true);
  } finally { writeLocalStorage(OWN_KEY, null); }
});
