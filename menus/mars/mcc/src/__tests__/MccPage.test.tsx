// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CircleGauge } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, packColumnarRows, spaceId, wallClockEpochMs, type MenuQueryResponse, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePlatformSelector } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { MCC_BASES } from '../basis';
import { MCC_BARS_DICTIONARY, MCC_PERMISSION, splitMccChunks, type MccBarRow, type MccBarsParams, type MccSummaryRow } from '../endpoints';
import { manifests } from '../index';
import MccPage from '../MccPage';

const FROM = '2026-09-25T09:00:00';
const TO = '2026-09-25T10:30:00';
const SHORT_TO = '2026-09-25T09:10:00';
const EQ = 'SYNTH01';
const NEXT_EQ = 'SYNTH02';
const scopeId = 'MEM';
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
const fixture = (req: Parameters<PlatformAdapter['menuQuery']>[0], mode: 'bars' | 'empty' | 'gap' = 'bars', barInfo = moduleInfo) => {
  const from = String(req.context.from), to = String(req.context.to);
  const chunks = splitMccChunks(wallClockEpochMs(from)!, wallClockEpochMs(to)!);
  if (req.endpoint === 'mcc.summary') {
    return good(chunks.flatMap<MccSummaryRow>(chunk => {
      const stamp = { from: chunk.from, to: chunk.to, version: 'fixture-v1' };
      if (mode !== 'bars') return [{ ...stamp, moduleId: null, moduleName: null, moduleType: null, motion: null, fromId: null, toId: null, started: 0, busyMs: 0 }];
      return [
        { ...stamp, ...barInfo, started: 1, busyMs: 4000 },
        { ...stamp, moduleId: 'source', moduleName: 'LL1', moduleType: 'LL', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 },
        { ...stamp, moduleId: 'target', moduleName: 'PM1', moduleType: 'PM', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 },
      ];
    }));
  }
  const chunk = chunks.find(part => part.from === (req.params as MccBarsParams).from)!;
  const start = chunk.toMs - 5 * 60_000;
  const bar: MccBarRow = { ...barInfo, type: 'bar', id: `${req.context.selection?.[0]}/${chunk.from}`, start, end: start + 4000 };
  const gap: MccBarRow = { id: null, type: 'gap', moduleId: null, motion: null, fromId: null, toId: null, start, end: start + 60_000 };
  return good(packColumnarRows(mode === 'bars' ? [bar] : mode === 'gap' ? [gap] : [], { dictionary: MCC_BARS_DICTIONARY }));
};

let root: Root;
let host: HTMLDivElement;
let update: ReturnType<typeof useTestContext>;
function useTestContext() { return usePlatformSelector(platform => platform.setGlobal); }
function Controls() { update = useTestContext(); return null; }
const session = testSession([MCC_PERMISSION], { scopes: [{ id: scopeId, label: scopeId, grantedRooms: 1, totalRooms: 1 }] });
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function load(menuQuery: PlatformAdapter['menuQuery'], equipment = [EQ], extras: { to?: string; basis?: string } = {}) {
  const params = new URLSearchParams({ v: '1', scopeId, from: FROM, to: extras.to ?? TO });
  for (const id of equipment) params.append('selectedEquipmentIds', id);
  if (extras.basis) params.set('basis', extras.basis);
  window.history.replaceState(null, '', `/mars/mcc?${params}`);
  const adapter = testAdapter({ menuQuery, session: () => session });
  act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <Controls />
    <MccPage />
  </PlatformProvider></I18nProvider>));
}
const contains = (selector: string, text: string) => [...host.querySelectorAll(selector)].some(node => node.textContent?.includes(text));
const wait = (check: () => void) => vi.waitFor(async () => {
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  check();
});
const plot = () => host.querySelector<HTMLElement>('section[role="region"][tabindex="0"][aria-label="Motion 시간선"]');
const drawn = () => Number(plot()?.querySelector<HTMLCanvasElement>('canvas[role="img"]')?.getAttribute('width')) > 0;
const key = (value: string) => act(() => { plot()?.dispatchEvent(new KeyboardEvent('keydown', { key: value, code: value, bubbles: true })); });
const namedButton = (name: string) => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === name || button.getAttribute('aria-label') === name);

it.each([[[]], [[EQ, NEXT_EQ]]])('prompts for exactly one equipment and sends no read with %j', (equipment) => {
  const read = vi.fn(async req => fixture(req));
  load(read, equipment);
  return wait(() => {
    expect(contains('[role="status"]', '설비 한 대를 선택'), host.textContent).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });
});

it.each([
  [TO, '2026-09-25T10:00:00', '10:10'],
  [SHORT_TO, FROM, '09:00'],
])('reads the summary before the visible chunk and opens the initial window through %s', async (to, firstChunk, visibleFrom) => {
  const read = vi.fn(async req => fixture(req));
  load(read, [EQ], { to });
  await wait(() => {
    expect(read.mock.calls[0]?.[0].endpoint).toBe('mcc.summary');
    expect(read.mock.calls[1]?.[0]).toMatchObject({ endpoint: 'mcc.bars', params: { from: firstChunk } });
    const overview = host.querySelector('[role="img"][aria-label^="전체 기간"]');
    expect(overview?.getAttribute('aria-label')).toContain(` · 2026-09-25 ${visibleFrom} –`);
  });
});

it('discards the previous equipment’s late bar response', async () => {
  let resolvePrevious: (() => void) | undefined;
  let resolveNext: (() => void) | undefined;
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => {
    if (req.endpoint === 'mcc.bars' && req.context.selection?.[0] === EQ) return new Promise(resolve => {
      resolvePrevious ??= () => resolve(good(packColumnarRows([{
        ...moduleInfo, type: 'gap', moduleId: null, id: null, motion: null, fromId: null, toId: null,
        start: wallClockEpochMs((req.params as MccBarsParams).from)!, end: wallClockEpochMs((req.params as MccBarsParams).to)!,
      }], { dictionary: MCC_BARS_DICTIONARY })));
    });
    if (req.endpoint === 'mcc.bars') return new Promise(resolve => { resolveNext = () => resolve(fixture(req)); });
    return fixture(req);
  });
  load(read);
  await wait(() => expect(resolvePrevious).toBeDefined());
  await act(async () => update({ selection: [NEXT_EQ] }));
  await wait(() => {
    expect(resolveNext).toBeDefined();
    expect(read.mock.lastCall?.[0].context.selection).toEqual([NEXT_EQ]);
    expect(plot() === null).toBe(true);
  });
  await act(async () => {
    resolvePrevious?.();
    await new Promise(resolve => setTimeout(resolve, 60));
  });
  expect(plot() === null).toBe(true);
  await act(async () => resolveNext?.());
  await wait(() => expect(drawn()).toBe(true));
  expect(contains('[role="status"]', '데이터 없음')).toBe(false);
});

it('shows a busy status during the first read', async () => {
  const read = vi.fn<PlatformAdapter['menuQuery']>(() => new Promise(() => {}));
  load(read);
  await wait(() => {
    expect(read).toHaveBeenCalled();
    expect(host.querySelector('[role="status"][aria-busy="true"]') === null).toBe(false);
  });
});

it('names an answered empty period as empty', async () => {
  load(async req => fixture(req, 'empty'), [EQ], { to: SHORT_TO });
  await wait(() => expect(contains('[role="status"]', '이 기간에 Motion이 없습니다')).toBe(true));
});

it.each([
  ['mcc.summary', '[role="status"]', '기간 요약을 읽지 못했습니다'],
  ['mcc.bars', '[role="alert"]', '데이터를 불러오지 못했습니다'],
])('treats a null empty envelope from %s as unreadable time', async (endpoint, role, message) => {
  load(async req => req.endpoint === endpoint ? { ...answer('empty'), assessments: assessment } : fixture(req), [EQ], { to: SHORT_TO });
  await wait(() => {
    expect(contains(role, message)).toBe(true);
    expect(contains('[role="status"]', '이 기간에 Motion이 없습니다')).toBe(false);
  });
});

it('names missing data in the status line instead of treating it as empty', async () => {
  load(async req => fixture(req, 'gap'), [EQ], { to: SHORT_TO });
  await wait(() => {
    expect(contains('[role="status"]', '데이터 없음')).toBe(true);
    expect(contains('[role="status"]', '이 기간에 Motion이 없습니다')).toBe(false);
    expect(plot()?.textContent).toContain('데이터 없음');
  });
});

it('uses the dock head for the only title and the timeline tools', async () => {
  load(async req => fixture(req), [EQ], { to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  const group = plot()?.closest('[data-dock-group]');
  expect(group?.querySelector('[role="tab"][aria-label="Motion 시간선"]') != null).toBe(true);
  expect(plot()?.querySelector('h3') === null).toBe(true);
  for (const name of ['조작 방법', '확대', '모든 행 보기', '보기 되돌리기']) {
    expect(group?.querySelector(`[data-dock-chart-toolbar-slot] button[aria-label="${name}"]`) != null).toBe(true);
  }
  expect(group?.querySelector('button[data-workspace-maximize]') != null).toBe(true);
  const layoutMenu = group?.querySelector<HTMLButtonElement>('button[data-dock-group-menu]');
  expect(layoutMenu != null).toBe(true);
  await act(async () => layoutMenu?.click());
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Motion 시간선');
});

it('shows the request duration and a compact wall-clock gap without repeating the equipment', async () => {
  load(async req => {
    if (req.endpoint === 'mcc.summary') return fixture(req, 'gap');
    const start = wallClockEpochMs((req.params as MccBarsParams).from)! + 4_000;
    const gap: MccBarRow = { type: 'gap', id: null, moduleId: null, motion: null, fromId: null, toId: null, start, end: start + 56_000 };
    return good(packColumnarRows([gap], { dictionary: MCC_BARS_DICTIONARY }));
  }, [EQ], { to: '2026-09-26T09:00:00' });
  await wait(() => {
    const status = [...host.querySelectorAll('[role="status"]')].find(node => node.textContent?.includes('Motion 0건'))?.textContent;
    expect(status).toContain('2026-09-25 09:00 ~ 09-26 09:00, 24시간');
    expect(status).toMatch(/데이터 없음 · 전체 2026-09-\d\d \d\d:\d\d:04 ~ 09-\d\d \d\d:\d\d(?: ·|$)/u);
    expect(status).not.toContain(EQ);
  });
});

it('shows chunk refusal without a timeline', async () => {
  load(async req => req.endpoint === 'mcc.bars' ? answer('forbidden') : fixture(req), [EQ], { to: SHORT_TO });
  await wait(() => {
    expect(contains('[role="status"]', '권한')).toBe(true);
    expect(plot() === null).toBe(true);
  });
});

it('marks a failed chunk and retries it from the outcome action', async () => {
  let fails = true;
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => req.endpoint === 'mcc.bars' && fails ? answer('error') : fixture(req));
  load(read, [EQ], { to: SHORT_TO });
  await wait(() => {
    expect(contains('[role="alert"]', '데이터를 불러오지 못했습니다')).toBe(true);
    expect(namedButton('다시 시도')).toBeDefined();
  });
  fails = false;
  act(() => namedButton('다시 시도')?.click());
  await wait(() => {
    expect(plot() !== null).toBe(true);
    expect(contains('[role="alert"]', '데이터를 불러오지 못했습니다')).toBe(false);
    expect(read.mock.calls.map(([req]) => req.endpoint)).toEqual(['mcc.summary', 'mcc.bars', 'mcc.bars']);
  });
});

it('refreshes the summary before trying a changed chunk again', async () => {
  let changed = true;
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => {
    if (req.endpoint === 'mcc.bars' && changed) return { ...answer('error'), message: 'chunk_version_changed' };
    const response = fixture(req);
    if (req.endpoint === 'mcc.summary' && !changed) {
      return good((response.data as MccSummaryRow[]).map(row => ({ ...row, version: 'fixture-v2' })));
    }
    return response;
  });
  load(read, [EQ], { to: SHORT_TO });
  await wait(() => {
    expect(contains('[role="status"]', '일부 시간의 데이터가 바뀌었습니다')).toBe(true);
    expect(namedButton('다시 시도')).toBeUndefined();
    expect(namedButton('기간 요약 다시 읽기')).toBeDefined();
    expect(read.mock.calls.map(([req]) => req.endpoint)).toEqual(['mcc.summary', 'mcc.bars']);
  });
  changed = false;
  act(() => namedButton('기간 요약 다시 읽기')?.click());
  await wait(() => {
    expect(read.mock.calls.map(([req]) => req.endpoint)).toEqual(['mcc.summary', 'mcc.bars', 'mcc.summary', 'mcc.bars']);
    expect(read.mock.calls[3]?.[0].params).toMatchObject({ version: 'fixture-v2' });
    expect(drawn()).toBe(true);
  });
});

it('warns about a malformed basis and does not begin loading', async () => {
  const read = vi.fn(async req => fixture(req));
  load(read, [EQ], { basis: 'invalid-basis' });
  await wait(() => {
    expect(contains('[role="alert"]', 'invalid-basis')).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });
});

it('reaches a bar by keyboard and reads the Module, Motion, times, duration and route', async () => {
  load(async req => fixture(req), [EQ], { to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  plot()?.focus();
  key('ArrowRight');
  key('Enter');
  const text = plot()?.querySelector('[role="status"]')?.textContent;
  for (const value of ['VTM1', 'Transfer', '09:05:00', '09:05:04', '4초', 'LL1 → PM1']) expect(text).toContain(value);
});

it.each(MCC_BASES.flatMap(basis => (['Transfer', 'Vent'] as const).map(motion => ({ basis, motion }))))(
  'reads each $motion bar detail once in the tooltip, selection and live status on the $basis basis',
  async ({ basis, motion }) => {
    load(async req => fixture(req, 'bars', { ...moduleInfo, motion }), [EQ], { to: SHORT_TO, basis });
    await wait(() => expect(drawn()).toBe(true));
    const canvas = plot()?.querySelector('canvas[role="img"]');
    // Five minutes into the ten-minute domain, on the first row of the 600px test plot.
    act(() => canvas?.dispatchEvent(new MouseEvent('pointermove', { clientX: 389, clientY: 12, bubbles: true })));
    await wait(() => expect(document.querySelector('[role="tooltip"]:not([hidden])')?.textContent).toContain('09:05:00'));
    const tooltip = document.querySelector('[role="tooltip"]')?.textContent;
    plot()?.focus();
    key('ArrowRight');
    key('Enter');
    const details = [
      tooltip,
      plot()?.querySelector('[aria-label="선택 요약"]')?.textContent,
      plot()?.querySelector('[role="status"]')?.textContent,
    ];
    expect(details).toEqual(Array(3).fill(
      `Module VTM1 · Motion ${motion} · 이송 LL1 → PM1 · 2026-09-25 09:05:00 – 09:05:04 · 4초`,
    ));
    if (motion === 'Vent') expect(plot()?.textContent).toContain('Vent, Pumping');
  },
);

it('shows overlapping transfers of two routes in separate lanes of the same Module-Motion row', async () => {
  const outgoing = { ...moduleInfo, motion: 'Get' };
  const incoming = { ...outgoing, fromId: outgoing.toId, toId: outgoing.fromId };
  const start = wallClockEpochMs(FROM)! + 5 * 60_000;
  load(async req => {
    if (req.endpoint === 'mcc.summary') {
      const rows = fixture(req, 'bars', outgoing).data as MccSummaryRow[];
      return good([...rows, { ...rows[0]!, ...incoming }]);
    }
    const bars: MccBarRow[] = [
      { ...outgoing, type: 'bar', id: 'outgoing', start, end: start + 4000 },
      { ...incoming, type: 'bar', id: 'incoming', start: start + 1000, end: start + 5000 },
    ];
    return good(packColumnarRows(bars, { dictionary: MCC_BARS_DICTIONARY }));
  }, [EQ], { to: SHORT_TO, basis: 'module-motion' });
  await wait(() => expect(drawn()).toBe(true));
  const canvas = plot()?.querySelector('canvas[role="img"]');
  const tooltip = () => document.querySelector('[role="tooltip"]:not([hidden])')?.textContent;
  // Both routes cover the same x coordinate. Both points are inside the first 24px row.
  for (const [clientY, route] of [[6, 'LL1 → PM1'], [18, 'PM1 → LL1']] as const) {
    act(() => canvas?.dispatchEvent(new MouseEvent('pointermove', { clientX: 390, clientY, bubbles: true })));
    await wait(() => expect(tooltip()).toContain(`Module VTM1 · Motion Get · 이송 ${route}`));
  }
});

it('keeps a chosen bar and zoom when the basis changes without a new read', async () => {
  const read = vi.fn(async req => fixture(req));
  load(read, [EQ], { to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  key('ArrowRight');
  key('Enter');
  const overview = () => host.querySelector('[role="img"][aria-label^="전체 기간"]')?.getAttribute('aria-label');
  const initial = overview();
  expect(namedButton('확대')).toBeDefined();
  act(() => namedButton('확대')?.click());
  await wait(() => expect(overview()).not.toBe(initial));
  const before = overview();
  const trigger = namedButton('행 기준: Module-Motion');
  expect(trigger).toBeDefined();
  const press = (node: Element | undefined, key: string) => act(() => {
    node?.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
  });
  press(trigger, 'ArrowDown');
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  expect(items.map(item => item.textContent)).toEqual(['Module-Motion', 'Module 타입-Motion', 'Module']);
  expect(items[0]?.getAttribute('aria-checked')).toBe('true');
  press(items[2], 'Enter');
  await wait(() => {
    expect(new URLSearchParams(window.location.search).get('basis')).toBe('module');
    expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('LL1 → PM1');
    expect(overview()).toBe(before);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
