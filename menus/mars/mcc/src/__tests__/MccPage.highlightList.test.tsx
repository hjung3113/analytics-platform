// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CircleGauge } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines } from '@ap/components';
import { groupId, packColumnarRows, spaceId, wallClockEpochMs, type MenuQueryResponse, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useMenuQuery, usePlatformSelector } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import {
  MCC_BARS_DICTIONARY, MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_VISITS_DICTIONARY,
  mcc, splitMccChunks, type MccBarRow, type MccBarsParams, type MccSummaryRow,
} from '../endpoints';
import { MCC_PERMISSION } from '../permission';
import { manifests } from '../index';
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
  for (const [n, rgb] of Object.entries(HL_RGB)) {
    document.documentElement.style.setProperty(`--mcc-highlight-${n}`, rgb.join(' '));
  }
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
  for (const n of Object.keys(HL_RGB)) document.documentElement.style.removeProperty(`--mcc-highlight-${n}`);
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

const chooseHighlight = (label: string) => {
  const button = [...host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')]
    .find(el => el.textContent?.trim() === '강조');
  expect(Boolean(button)).toBe(true);
  act(() => button?.click());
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
  // Upper line (Motion Transfer) appears after lower line (Module VTM1) in the palette.
  expect(entries.indexOf(transfer)).toBeGreaterThan(entries.indexOf(vtm));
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
  const barMenuButton = [...host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')]
    .find(el => el.textContent?.trim() === '강조');
  expect(Boolean(barMenuButton)).toBe(true);
  act(() => barMenuButton?.click());
  await wait(() => expect(Boolean(menuItem(`${label} 강조`))).toBe(true));
  act(() => menuItem(`${label} 강조`)?.click());
  await wait(() => expect(Boolean(refuseSecond)).toBe(true));
  expect(hasHighlight(label)).toBe(true);
  expect(legendEntries().some(e => e.label === label)).toBe(true);
  expect(legendEntries().some(e => e.label === 'Module VTM1')).toBe(true);

  paintedPixels = [];
  await act(async () => refuseSecond?.());
  await wait(() => expect(contains('[role="status"]', `${field} 강조 · wafer를 볼 권한 없음`)).toBe(true));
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
    expect(entries.indexOf(transfer!)).toBeGreaterThan(entries.indexOf(vtm!));
  });
  expect(hasHighlight('Motion Transfer')).toBe(true);
});
