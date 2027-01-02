// @vitest-environment jsdom
import { act } from 'react';
import fc from 'fast-check';
import { createRoot, type Root } from 'react-dom/client';
import { CircleGauge } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines } from '@ap/components';
import { formatInstant, groupId, packColumnarRows, spaceId, wallClockEpochMs, type MenuQueryResponse, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useMenuQuery, usePlatformSelector } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { MCC_MODULE_BASES } from '../basis';
import {
  MCC_BARS_DICTIONARY, MCC_VISIT_MOTIONS_DICTIONARY, MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_VISITS_DICTIONARY,
  mcc, splitMccChunks, type MccBarRow, type MccBarsParams, type MccSummaryRow,
} from '../endpoints';
import { MCC_COMPARE_MESSAGES } from '../messages';
import { MCC_PERMISSION } from '../permission';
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
// Await the lazy dock import before exercising reads or advancing the chart clock.
beforeAll(async () => { await Promise.all(preloadWorkspaceEngines()); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'performance'] });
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function SummaryReload() {
  const { refetch } = useMenuQuery(mcc.summary, {});
  return <button type="button" onClick={refetch}>Refresh fixture summary</button>;
}
function load(menuQuery: PlatformAdapter['menuQuery'], equipment = [EQ], extras: { to?: string; basis?: string; reload?: boolean; queryBar?: boolean } = {}) {
  const params = new URLSearchParams({ v: '1', scopeId, from: FROM, to: extras.to ?? TO });
  for (const id of equipment) params.append('selectedEquipmentIds', id);
  if (extras.basis) params.set('basis', extras.basis);
  window.history.replaceState(null, '', `/mars/mcc?${params}`);
  const adapter = testAdapter({ menuQuery, session: () => session });
  const slots = extras.queryBar ? { contextBar: <section aria-label="조회 조건"><button type="button">기간 선택</button></section> } : undefined;
  act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} slots={slots}>
    <Controls />
    {extras.reload && <SummaryReload />}
    <MccPage />
  </PlatformProvider></I18nProvider>));
}
const contains = (selector: string, text: string) => [...host.querySelectorAll(selector)].some(node => node.textContent?.includes(text));
async function wait(check: () => void) {
  const deadline = performance.now() + 1_000;
  // Drive the chunk store and canvas publication on the test clock, regardless of wall-clock load.
  for (;;) {
    await act(async () => { vi.advanceTimersToNextFrame(); });
    try { check(); return; } catch (error) { if (performance.now() >= deadline) throw error; }
  }
}
const plot = () => host.querySelector<HTMLElement>('section[role="region"][tabindex="0"][aria-label="Motion 시간선"]');
const drawn = () => Number(plot()?.querySelector<HTMLCanvasElement>('canvas[role="img"]')?.getAttribute('width')) > 0;
const key = (value: string) => act(() => { plot()?.dispatchEvent(new KeyboardEvent('keydown', { key: value, code: value, bubbles: true })); });
const namedButton = (name: string) => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === name || button.getAttribute('aria-label') === name);
const resultHome = () => plot()?.closest('[aria-busy]')?.parentElement;
const panelHome = () => plot()?.closest('[role="tabpanel"]');

it('builds the menu title from the complete Module and Motion names', async () => {
  load(async req => req.endpoint === 'mcc.summary' || req.endpoint === 'mcc.bars'
    ? fixture(req, 'bars', { ...moduleInfo, moduleName: 'VTM1 · Alias', motion: 'Transfer · Return' })
    : answer('empty'), [EQ], { to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  expect(document.querySelector('[role="menu"] [id]')?.textContent).toBe('VTM1 · Alias · Transfer · Return');
});

it('formats the highlight walk ordinal with the same grouping as the match count', async () => {
  const count = 1001;
  load(async req => {
    if (req.endpoint === 'mcc.summary') return fixture(req);
    if (req.endpoint !== 'mcc.bars') return answer('empty');
    const origin = wallClockEpochMs(FROM)!;
    return good(packColumnarRows(Array.from({ length: count }, (_, i): MccBarRow => ({
      ...moduleInfo, type: 'bar', id: `bar-${i}`, start: origin + 100 * i, end: origin + 100 * i + 90,
    })), { dictionary: MCC_BARS_DICTIONARY }));
  }, [EQ], { to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  const module = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Module VTM1 강조');
  expect(module !== undefined).toBe(true);
  await act(async () => module?.click());
  expect(contains('[role="status"]', '1,001건')).toBe(true);
  expect(namedButton('다음 강조 막대')?.previousElementSibling?.textContent).toMatch(/\/1,001$/u);
});

it('undoes replacement highlights before a view move and retires the highlight on equipment change', async () => {
  load(async req => req.endpoint === 'mcc.summary' || req.endpoint === 'mcc.bars'
    ? fixture(req) : answer('empty'), [EQ], { to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  act(() => namedButton('확대')?.click());
  await wait(() => expect(namedButton('보기 되돌리기')?.getAttribute('aria-disabled')).toBe('false'));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');

  const pick = (label: string) => {
    act(() => {
      plot()?.focus();
      plot()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', code: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
    });
    const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label);
    expect(entry !== undefined).toBe(true);
    act(() => entry?.click());
  };
  const undo = () => act(() => plot()?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true }),
  ));
  pick('Module VTM1 강조');
  expect(contains('[role="status"]', 'Module VTM1 강조 · 1건')).toBe(true);
  pick('Motion Transfer 강조');
  expect(contains('[role="status"]', 'Motion Transfer 강조 · 1건')).toBe(true);
  undo();
  expect(contains('[role="status"]', 'Module VTM1 강조 · 1건')).toBe(true);
  undo();
  expect(contains('[role="status"]', 'Module VTM1 강조')).toBe(false);
  expect(namedButton('보기 되돌리기')?.getAttribute('aria-disabled')).toBe('false');
  pick('Module VTM1 강조');
  await act(async () => update({ selection: [NEXT_EQ] }));
  await wait(() => expect(drawn()).toBe(true));
  expect(contains('[role="status"]', 'Module VTM1 강조')).toBe(false);
});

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
    const overview = host.querySelector('[role="slider"][aria-label^="전체 기간"]');
    expect(overview?.getAttribute('aria-valuetext') ?? '', host.textContent ?? '').toContain(`2026-09-25 ${visibleFrom} –`);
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
    if (req.endpoint === 'mcc.bars') return new Promise(resolve => { resolveNext ??= () => resolve(fixture(req)); });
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
  await act(async () => resolvePrevious?.());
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

it('tells a null ok chunk as a failure with its original trace', async () => {
  load(async req => req.endpoint === 'mcc.bars'
    ? { ...good(null), correlationId: 'synthetic-null-body' } : fixture(req), [EQ], { to: SHORT_TO });
  await wait(() => {
    expect(contains('[role="alert"]', '데이터를 불러오지 못했습니다')).toBe(true);
    expect(contains('[role="alert"]', 'synthetic-null-body')).toBe(true);
    expect(namedButton('다시 시도')).toBeUndefined();
  });
});

it('shows the shared pending state while reloading a bodyless summary', async () => {
  let finish: (() => void) | undefined;
  let first = true;
  load(async req => {
    if (req.endpoint !== 'mcc.summary') return fixture(req);
    if (first) {
      first = false;
      return { ...answer('empty'), assessments: assessment };
    }
    return new Promise(resolve => { finish = () => resolve(fixture(req)); });
  }, [EQ], { to: SHORT_TO });
  await wait(() => expect(contains('[role="status"]', '기간 요약을 읽지 못했습니다')).toBe(true));
  act(() => namedButton('기간 요약 다시 읽기')?.click());
  await wait(() => {
    expect(finish).toBeDefined();
    expect(contains('[aria-busy="true"]', '같은 조건으로 갱신 중')).toBe(true);
    expect(namedButton('기간 요약 다시 읽기')?.getAttribute('aria-disabled')).toBe('true');
  });
  await act(async () => finish?.());
  await wait(() => {
    expect(drawn()).toBe(true);
    expect(contains('[role="status"]', '기간 요약을 읽지 못했습니다')).toBe(false);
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
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => req.endpoint === 'mcc.bars' && fails
    ? { ...answer('error'), recovery: { retryable: true } } : fixture(req));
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

it('shows no Retry for an HTTP 400 reply without recovery evidence', async () => {
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => req.endpoint === 'mcc.bars'
    ? { ...answer('error'), message: 'http_400' } : fixture(req));
  load(read, [EQ], { to: SHORT_TO });
  await wait(() => {
    expect(contains('[role="alert"]', '데이터를 불러오지 못했습니다')).toBe(true);
    expect(namedButton('다시 시도')).toBeUndefined();
    expect(read.mock.calls.map(([req]) => req.endpoint)).toEqual(['mcc.summary', 'mcc.bars']);
  });
});

it('lists both traces with their own windows under one failure notice', async () => {
  load(async req => req.endpoint === 'mcc.summary' ? fixture(req) : {
    ...answer('timeout'),
    correlationId: (req.params as MccBarsParams).from === FROM ? 'synthetic-first' : 'synthetic-second',
    recovery: { retryable: true },
  }, [EQ], { to: '2026-09-25T10:00:00' });
  await wait(() => expect(host.querySelectorAll('.border-dashed').length).toBeGreaterThanOrEqual(2));
  expect([...host.querySelectorAll('[role="alert"]')].filter(node => node.textContent?.includes('조회 시간이 초과되었습니다'))).toHaveLength(1);
  expect([...host.querySelectorAll('button')].filter(node => node.textContent === '다시 시도')).toHaveLength(1);
  const disclosure = namedButton('읽지 못한 시간');
  expect(disclosure).toBeDefined();
  act(() => disclosure?.click());
  const rows = [...document.querySelectorAll('[role="dialog"][aria-label="읽지 못한 시간"] li')].map(node => node.textContent);
  expect(rows).toEqual([
    expect.stringMatching(/09:00.*09:30.*synthetic-first/u),
    expect.stringMatching(/09:30.*10:00.*synthetic-second/u),
  ]);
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

it.each(MCC_MODULE_BASES.flatMap(basis => (['Transfer', 'Vent'] as const).map(motion => ({ basis, motion }))))(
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
      plot()?.querySelector('[aria-label="선택 요약"]')?.textContent,
      plot()?.querySelector('[role="status"]')?.textContent,
    ];
    const route = `Module VTM1 · Motion ${motion} · 이송 LL1 → PM1`;
    const time = '2026-09-25 09:05:00 – 09:05:04 · 4초';
    expect(tooltip).toBe(`${route} · ${time}`);
    expect(details).toEqual(Array(2).fill(`${route} · wafer 연결 읽는 중 · ${time}`));
    if (motion === 'Vent') expect([...plot()?.querySelectorAll('[data-legend-sample="rect"]') ?? []]
      .map(sample => sample.parentElement?.textContent)).toContain('Vent');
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
  const overview = () => host.querySelector('[role="slider"][aria-label^="전체 기간"]')?.getAttribute('aria-valuetext');
  const initial = overview();
  expect(namedButton('확대')).toBeDefined();
  act(() => namedButton('확대')?.click());
  await wait(() => expect(overview()).not.toBe(initial));
  await wait(() => expect(read.mock.calls.map(([req]) => req.endpoint).sort()).toEqual([
    'mcc.bars', 'mcc.summary', 'mcc.waferLinks', 'mcc.waferVisits',
  ]));
  const callsBeforeBasis = read.mock.calls.length;
  const before = overview();
  const trigger = namedButton('행 기준: Module-Motion');
  expect(trigger).toBeDefined();
  const press = (node: Element | undefined, key: string) => act(() => {
    node?.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
  });
  press(trigger, 'ArrowDown');
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  expect(items.map(item => item.textContent)).toEqual(['Module-Motion', 'Module 타입-Motion', 'Module', 'wafer']);
  expect(items[0]?.getAttribute('aria-checked')).toBe('true');
  press(items[2], 'Enter');
  await wait(() => {
    expect(new URLSearchParams(window.location.search).get('basis')).toBe('module');
    expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('LL1 → PM1');
    expect(overview()).toBe(before);
    expect(read).toHaveBeenCalledTimes(callsBeforeBasis);
  });
});

it.each([
  ['timeout', 'plot'],
  ['malformed', 'plot'],
  ['forbidden', 'plot'],
  ['timeout', 'popover'],
  ['timeout', 'query bar'],
  ['ok', 'plot'],
  ['ok', 'reload'],
] as const)('settles a %s summary refresh with focus on the %s', async (kind, target) => {
  let reload = false;
  let finish: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.summary') {
      const reply = fixture(req);
      if (!reload) return reply;
      return new Promise(resolve => {
        finish = () => resolve(kind === 'ok' ? good((reply.data as MccSummaryRow[]).map(row =>
          row.from === '2026-09-25T10:00:00' ? { ...row, version: 'fixture-v2' } : row))
          : kind === 'malformed' ? good([]) : answer(kind));
      });
    }
    const params = req.params as MccBarsParams;
    return params.from === '2026-09-25T10:00:00' && params.version === 'fixture-v1'
      ? { ...answer('error'), message: 'chunk_version_changed' } : fixture(req);
  }, [EQ], { queryBar: target === 'query bar' });
  const reloadButton = () => namedButton('기간 요약 다시 읽기');
  await wait(() => {
    expect(drawn()).toBe(true);
    expect(reloadButton()).toBeDefined();
  });
  const result = resultHome();
  const panel = panelHome();
  const reloadControl = reloadButton();
  reload = true;
  act(() => {
    reloadControl?.focus();
    reloadControl?.click();
  });
  await wait(() => expect(finish).toBeDefined());
  if (target === 'reload') expect(document.activeElement === reloadControl).toBe(true);
  if (target === 'popover') act(() => namedButton('읽지 못한 시간')?.click());
  const focused = target === 'plot' ? plot()
    : target === 'popover' ? document.querySelector<HTMLElement>('[role="dialog"][aria-label="읽지 못한 시간"]')
      : target === 'query bar' ? namedButton('기간 선택') : reloadControl;
  expect(focused != null).toBe(true);
  act(() => focused?.focus());
  expect(document.activeElement === focused).toBe(true);
  await act(async () => finish?.());
  await wait(() => {
    expect(plot() === null).toBe(kind !== 'ok');
    if (target === 'popover') expect(focused?.isConnected).toBe(false);
    if (kind === 'ok') expect(reloadButton()).toBeUndefined();
    const destination = target === 'reload' ? panel : target === 'query bar' || kind === 'ok' ? focused : result;
    expect(document.activeElement === destination).toBe(true);
  });
});

it('keeps the malformed-summary reload focused while busy and recovers focus when it disappears', async () => {
  let summaries = 0;
  let finish: (() => void) | undefined;
  load(async req => {
    if (req.endpoint !== 'mcc.summary') return fixture(req);
    if (++summaries === 1) return good([]);
    return new Promise(resolve => { finish = () => resolve(fixture(req)); });
  }, [EQ], { to: SHORT_TO });
  await wait(() => expect(namedButton('기간 요약 다시 읽기')).toBeDefined());
  const button = namedButton('기간 요약 다시 읽기');
  const result = button?.closest('[aria-busy]')?.parentElement;
  act(() => {
    button?.focus();
    button?.click();
  });
  await wait(() => {
    expect(finish).toBeDefined();
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(button?.disabled).toBe(false);
    expect(document.activeElement === button).toBe(true);
  });
  act(() => button?.click());
  expect(summaries).toBe(2);
  await act(async () => finish?.());
  await wait(() => {
    expect(drawn()).toBe(true);
    expect(button?.isConnected).toBe(false);
    expect(document.activeElement === result).toBe(true);
  });
});

it('moves focus from the plot to the result when a pending chunk is refused', async () => {
  let refuse: (() => void) | undefined;
  load(async req => req.endpoint === 'mcc.bars' && (req.params as MccBarsParams).from === FROM
    ? new Promise(resolve => { refuse = () => resolve(answer('forbidden')); })
    : fixture(req));
  await wait(() => {
    expect(drawn()).toBe(true);
    expect(refuse).toBeDefined();
  });
  const result = resultHome();
  act(() => plot()?.focus());
  expect(document.activeElement === plot()).toBe(true);
  await act(async () => refuse?.());
  await wait(() => {
    expect(contains('[role="status"]', '권한')).toBe(true);
    expect(plot() === null).toBe(true);
    expect(document.activeElement === result).toBe(true);
  });
});

it.each([true, false])('recovers focus when chunk Retry disappears with surviving bars: %s', async surviving => {
  let requested = false;
  load(async req => {
    if (req.endpoint !== 'mcc.bars' || (req.params as MccBarsParams).from !== FROM) return fixture(req);
    if (requested) return new Promise(() => {});
    requested = true;
    return { ...answer('error'), recovery: { retryable: true } };
  }, [EQ], { to: surviving ? TO : SHORT_TO });
  await wait(() => {
    expect(drawn()).toBe(true);
    expect(namedButton('다시 시도')).toBeDefined();
  });
  const result = resultHome();
  const panel = panelHome();
  const retry = namedButton('다시 시도');
  act(() => {
    retry?.focus();
    retry?.click();
  });
  await wait(() => {
    expect(retry?.isConnected).toBe(false);
    expect(panel?.isConnected).toBe(surviving);
    expect(document.activeElement === (surviving ? panel : result)).toBe(true);
  });
});

it.each(['timeout', 'malformed', 'forbidden', 'removed'] as const)('reconciles the selected bar and keeps recovery focus after %s on summary reload', async kind => {
  let summaries = 0;
  const middle = '2026-09-25T09:30:00';
  const final = '2026-09-25T10:00:00';
  load(async req => {
    if (req.endpoint === 'mcc.summary') {
      summaries++;
      if (summaries === 2) {
        if (kind === 'malformed') return good([]);
        if (kind === 'timeout') return { ...answer(kind), recovery: { retryable: true } };
        if (kind === 'forbidden') return answer(kind);
      }
      const result = fixture(req);
      return good((result.data as MccSummaryRow[]).map(row => summaries > 1 && (row.from === final || kind === 'removed')
        ? { ...row, version: `fixture-v${summaries}` } : row));
    }
    const params = req.params as MccBarsParams;
    if (params.from === final && params.version === 'fixture-v1') return { ...answer('error'), message: 'chunk_version_changed' };
    if (kind === 'removed' && params.from === middle && params.version === 'fixture-v2') {
      const start = wallClockEpochMs(params.to)! - 5 * 60_000;
      return good(packColumnarRows([{ ...moduleInfo, type: 'bar', id: 'replacement', start, end: start + 4000 }], { dictionary: MCC_BARS_DICTIONARY }));
    }
    return fixture(req);
  }, [EQ], { reload: kind === 'forbidden' || kind === 'removed' });
  const overview = () => host.querySelector('[role="slider"][aria-label^="전체 기간"]')?.getAttribute('aria-valuetext');
  const chosen = () => plot()?.querySelector('[aria-label="선택 요약"]')?.textContent;
  const press = (name: string) => act(async () => { const button = namedButton(name); expect(button).toBeDefined(); button?.focus(); button?.click(); });
  await wait(() => {
    expect(drawn()).toBe(true);
    expect(namedButton('기간 요약 다시 읽기')).toBeDefined();
    expect(host.querySelector<HTMLElement>('[aria-label^="전체 기간"] .border-dashed')?.style.getPropertyValue('--timeline-start')).toContain('66.666');
  });
  const initial = overview();
  await press('전체 시간');
  await wait(() => expect(overview()).not.toBe(initial));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('End');
  key('Enter');
  expect(chosen()).toContain('09:55:00');
  const before = overview();
  const result = resultHome();
  await press('기간 요약 다시 읽기');
  if (kind === 'forbidden') {
    await wait(() => {
      expect(contains('[role="status"]', '권한')).toBe(true);
      expect(plot() === null).toBe(true);
      expect(contains('[role="status"]', 'Motion 3건')).toBe(false);
      expect(document.activeElement === result).toBe(true);
    });
    await press('Refresh fixture summary');
    await wait(() => {
      expect(overview()).toBe(initial);
      expect(chosen()).toContain('선택 없음');
    });
    return;
  }
  if (kind !== 'removed') {
    await wait(() => {
      expect(plot() === null).toBe(true);
      expect(namedButton(kind === 'malformed' ? '기간 요약 다시 읽기' : '다시 시도')).toBeDefined();
    });
    await press(kind === 'malformed' ? '기간 요약 다시 읽기' : '다시 시도');
  }
  await wait(() => {
    expect(overview()).toBe(before);
    expect(chosen()).toContain(kind === 'removed' ? '선택 없음' : '09:55:00');
    expect(document.activeElement === result).toBe(true);
  });
  if (kind === 'removed') {
    const fullyLoaded = () => {
      expect(host.querySelector('[role="slider"][aria-label^="전체 기간"]') === null).toBe(false);
      expect(host.querySelector('[aria-label^="전체 기간"] :is(.border-dotted, .border-dashed)') === null).toBe(true);
    };
    await wait(fullyLoaded);
    await press('Refresh fixture summary');
    await wait(() => {
      fullyLoaded();
      expect(chosen()).toContain('선택 없음');
    });
  }
});

it.each([false, true])('reports all chunk failures and retries the entire chosen group (reversed: %s)', async reversed => {
  const end = '2026-09-25T12:00:00';
  const chunks = splitMccChunks(wallClockEpochMs(FROM)!, wallClockEpochMs(end)!);
  const [permanent, transient, secondTransient, other, limit, changed] = [
    FROM, '2026-09-25T09:30:00', '2026-09-25T10:00:00', TO, '2026-09-25T11:00:00', '2026-09-25T11:30:00',
  ];
  const eligible = new Set([transient, secondTransient]);
  const finish = new Map<string, () => void>();
  let retry = false;
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => {
    if (req.endpoint === 'mcc.summary' || retry) return fixture(req);
    const { from } = req.params as MccBarsParams;
    if (from === permanent || eligible.has(from)) await new Promise<void>(resolve => finish.set(from, resolve));
    if (from === permanent) return { ...answer('error'), correlationId: 'synthetic-permanent', recovery: { retryable: false } };
    if (eligible.has(from)) return { ...answer('timeout'), recovery: { retryable: true } };
    if (from === other) return { ...answer('error'), message: 'http_503', recovery: { retryable: true } };
    if (from === limit) return answer('too_large');
    if (from === changed) return { ...answer('error'), message: 'chunk_version_changed' };
    throw new Error('Unexpected fixture window');
  });
  load(read, [EQ], { to: end });
  await wait(() => expect(finish.size).toBe(3));
  const order = reversed ? [transient, secondTransient, permanent] : [permanent, transient, secondTransient];
  for (const from of order) {
    await act(async () => finish.get(from)?.());
    const evidence = from === permanent ? 'synthetic-permanent' : '조회 시간이 초과되었습니다';
    await wait(() => expect(contains('[role="alert"]', evidence)).toBe(true));
  }
  await wait(() => {
    expect(contains('[role="alert"]', '데이터를 불러오지 못했습니다')).toBe(true);
    expect(contains('[role="alert"]', '조회 시간이 초과되었습니다')).toBe(true);
    expect(host.textContent).toContain('조회 범위가 너무 큽니다');
    expect(namedButton('기간 요약 다시 읽기')).toBeDefined();
    expect([...host.querySelectorAll('button')].filter(button => button.textContent === '다시 시도')).toHaveLength(2);
  });
  const timeoutAlert = [...host.querySelectorAll('[role="alert"]')].find(node => node.textContent?.includes('조회 시간이 초과되었습니다'));
  const action = [...(timeoutAlert?.querySelectorAll('button') ?? [])].find(button => button.textContent === '다시 시도');
  expect(action).toBeDefined();
  const originalReads = read.mock.calls.length;
  retry = true;
  act(() => action?.click());
  await wait(() => {
    const resent = read.mock.calls.slice(originalReads).map(([req]) => ({ endpoint: req.endpoint, params: req.params as MccBarsParams }));
    expect(resent.sort((a, b) => a.params.from.localeCompare(b.params.from))).toEqual(
      chunks.filter(chunk => eligible.has(chunk.from))
        .map(({ from, to }) => ({ endpoint: 'mcc.bars', params: { from, to, version: 'fixture-v1' } })),
    );
    expect(contains('[role="alert"]', '조회 시간이 초과되었습니다')).toBe(false);
  });
});

it.each([true, false])('keeps missing intervals apart across an unready chunk (failed: %s) or a state change', async failed => {
  const middle = '2026-09-25T09:30:00';
  const final = '2026-09-25T10:00:00';
  const minute = (offset: number) => wallClockEpochMs(FROM)! + offset * 60_000;
  load(async req => {
    if (req.endpoint === 'mcc.summary') return fixture(req, 'gap');
    const { from } = req.params as MccBarsParams;
    if (from === middle) return failed ? answer('timeout') : new Promise(() => {});
    const all = { id: null, moduleId: null, motion: null, fromId: null, toId: null };
    const pieces: MccBarRow[] = from === final
      ? [{ ...all, type: 'gap', start: minute(60), end: minute(65) },
        { ...all, type: 'unknown', start: minute(65), end: minute(70) }]
      : [{ ...all, type: 'gap', start: minute(25), end: minute(30) }];
    return good(packColumnarRows(pieces, { dictionary: MCC_BARS_DICTIONARY }));
  });
  await wait(() => {
    expect(namedButton('외 2곳')).toBeDefined();
    const overview = host.querySelector('[aria-label^="전체 기간"]');
    expect(overview?.querySelectorAll('.surface-hatched')).toHaveLength(3);
    expect(overview?.querySelectorAll(failed ? '.border-dashed' : '.border-dotted')).toHaveLength(1);
  });
});

it('shows provisional coverage for the accepted summary and confirmed coverage loss for the affected chunk', async () => {
  const trust = { provisional: true, coverage: 0.987, updatedAt: '2026-09-25T09:10:00Z', dataThrough: null, source: 'fixture' };
  load(async req => ({
    ...fixture(req),
    trust: req.endpoint === 'mcc.summary' ? trust : { ...trust, coverage: 0.5 },
    assessments: req.endpoint === 'mcc.summary' ? assessment
      : [{ kind: 'collection', state: 'clear' }, { kind: 'coverage', state: 'confirmed', statusSource: 'fixture', observedAt: trust.updatedAt }],
  }), [EQ], { to: SHORT_TO });
  await wait(() => expect(namedButton('시간별 데이터 신뢰')).toBeDefined());
  act(() => namedButton('시간별 데이터 신뢰')?.click());
  await wait(() => {
    expect(host.textContent).toContain('잠정');
    expect(document.body.textContent).toContain('일부 데이터 빠짐');
  });
  const buttons = [...document.querySelectorAll('button')].filter(button => button.getAttribute('aria-label')?.startsWith('데이터 신뢰'));
  expect(buttons).toHaveLength(2);
  act(() => buttons[0]?.click());
  expect(document.body.textContent).toContain('98.7%');
});

it.each(['dataThrough', 'updatedAt', 'observedAt'] as const)('exposes a chunk with only a %s difference', async field => {
  const current = '2026-09-25T09:10:00Z', earlier = '2026-09-25T09:05:00Z';
  load(async req => {
    const isChunk = req.endpoint === 'mcc.bars';
    return {
      ...fixture(req),
      trust: { provisional: false, coverage: 1, source: 'synthetic',
        updatedAt: isChunk && field === 'updatedAt' ? earlier : current,
        dataThrough: isChunk && field === 'dataThrough' ? earlier : current },
      assessments: [{ kind: 'collection', state: 'clear' },
        { kind: 'coverage', state: 'clear', observedAt: isChunk && field === 'observedAt' ? earlier : current }],
    };
  }, [EQ], { to: SHORT_TO });
  await wait(() => expect(namedButton('시간별 데이터 신뢰')).toBeDefined());
  act(() => namedButton('시간별 데이터 신뢰')?.click());
  const buttons = document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button[aria-label^="데이터 신뢰"]');
  expect(buttons).toHaveLength(1);
  act(() => buttons[0]?.click());
  const expected = formatInstant(earlier, 'ko', undefined, field === 'observedAt' ? 'monthDayMinute' : 'minute');
  expect(document.querySelector('[role="dialog"][aria-label^="데이터 신뢰"]')?.textContent).toContain(expected);
});

it('names two Trust buttons with the same warning by their own times', async () => {
  load(async req => req.endpoint === 'mcc.summary' ? fixture(req) : {
    ...fixture(req), assessments: [{ kind: 'collection', state: 'clear' },
      { kind: 'coverage', state: 'confirmed', statusSource: 'synthetic', observedAt: '2026-09-25T09:10:00Z' }],
  }, [EQ], { to: '2026-09-25T10:00:00' });
  await wait(() => expect(namedButton('시간별 데이터 신뢰')).toBeDefined());
  act(() => namedButton('시간별 데이터 신뢰')?.click());
  await wait(() => {
    const names = [...document.querySelectorAll('[role="dialog"] button[aria-label^="데이터 신뢰"]')].map(node => node.getAttribute('aria-label'));
    expect(names).toEqual([
      expect.stringMatching(/일부 데이터 빠짐.*09:00.*09:30/u),
      expect.stringMatching(/일부 데이터 빠짐.*09:30.*10:00/u),
    ]);
  });
});

it('shows each differing chunk answer trace number in the quality list', async () => {
  load(async req => req.endpoint === 'mcc.summary' ? fixture(req) : {
    ...fixture(req),
    correlationId: 'synthetic-chunk-quality-trace',
    assessments: [{ kind: 'collection', state: 'clear' },
      { kind: 'coverage', state: 'confirmed', statusSource: 'synthetic', observedAt: '2026-09-25T09:10:00Z' }],
  }, [EQ], { to: SHORT_TO });
  await wait(() => expect(namedButton('시간별 데이터 신뢰')).toBeDefined());
  act(() => namedButton('시간별 데이터 신뢰')?.click());
  await wait(() => {
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('추적 번호 synthetic-chunk-quality-trace');
  });
});

it.each(['module-motion', 'type-motion'])('merges an all-Module gap across chunks and discloses the missing-only Module on %s', async basis => {
  const minute = (offset: number) => wallClockEpochMs(FROM)! + offset * 60_000;
  load(async req => {
    if (req.endpoint === 'mcc.summary') return fixture(req);
    const { from } = req.params as MccBarsParams;
    const start = from === FROM ? 25 : 55;
    const pieces: MccBarRow[] = [
      { id: null, type: 'gap', moduleId: null, motion: null, fromId: null, toId: null, start: minute(24), end: minute(36) },
      { moduleId: moduleInfo.moduleId, motion: moduleInfo.motion, fromId: moduleInfo.fromId, toId: moduleInfo.toId,
        type: 'bar', id: from, start: minute(start), end: minute(start) + 4000 },
      ...(from === FROM ? [{ id: null, type: 'gap' as const, moduleId: 'target', motion: null, fromId: null, toId: null, start: minute(12), end: minute(24) }] : []),
    ];
    pieces.sort((a, b) => a.start - b.start);
    return good(packColumnarRows(pieces, { dictionary: MCC_BARS_DICTIONARY }));
  }, [EQ], { to: '2026-09-25T10:00:00', basis });
  await wait(() => {
    expect(namedButton('외 1곳')).toBeDefined();
    expect(contains('[role="status"]', 'PM1 2026-09-25 09:12 ~ 09-25 09:24')).toBe(true);
    expect(host.querySelectorAll('[aria-label^="전체 기간"] .surface-hatched')).toHaveLength(2);
  });
  const open = namedButton('외 1곳');
  expect(open?.tabIndex).toBe(0);
  act(() => {
    open?.focus();
    const activate = open?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    // jsdom leaves native Enter activation to the test.
    if (activate) open?.click();
  });
  const list = document.querySelector('[role="dialog"] ul');
  expect(list?.textContent).toContain('PM1 2026-09-25 09:12');
  expect(list?.textContent).toContain('전체 2026-09-25 09:24 ~ 09-25 09:36');
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await wait(() => {
    expect(document.querySelector('[role="dialog"] ul') === null).toBe(true);
    expect(document.activeElement === open).toBe(true);
  });
  act(() => namedButton('전체 시간')?.click());
  await wait(() => {
    const overview = host.querySelector('[aria-label^="전체 기간"]');
    expect(overview?.getAttribute('aria-valuetext')).toContain('2026-09-25 09:00 –');
  });
  const canvas = plot()?.querySelector('canvas[role="img"]');
  act(() => canvas?.dispatchEvent(new MouseEvent('pointermove', { clientX: 402, clientY: 12, bubbles: true })));
  await wait(() => expect(document.querySelector('[role="tooltip"]:not([hidden])')?.textContent).toContain('09:24:00 – 09:36:00'));
});

it.each([[false, '0 Motions'], [true, '1 Motion']] as const)('uses the English Motion count form when bars are %s', async (bars, count) => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', 'en');
  vi.stubGlobal('localStorage', storage);
  load(async req => fixture(req, bars ? 'bars' : 'empty'), [EQ], { to: SHORT_TO });
  await wait(() => expect([...host.querySelectorAll('[role="status"] span')].some(node => node.textContent === count)).toBe(true));
});

it.each(([undefined, 'wafer'] as const).flatMap(basis =>
  ['remove source', 'replace source', 'remove peer', 'find a changed target'].map(action => [action, basis] as const),
))('keeps the timeline selection when its comparison Lot changes (%s, %s)', async (action, basis) => {
  const origin = wallClockEpochMs(FROM)!;
  const chunks = splitMccChunks(origin, wallClockEpochMs(TO)!);
  const late = chunks.at(-1)!.fromMs + 15 * 60_000;
  const motion = { type: 'bar', moduleId: 'pm', fromId: null, toId: null, motion: 'Purge' } as const;
  const early = { ...motion, id: 'early', motion: 'Vent', start: origin + 2_000, end: origin + 3_000 };
  const bars = ['a', 'b', 'c'].map((id, i) => ({
    ...motion, id, start: late + i * 5_000, end: late + i * 5_000 + 2_000,
  }));
  const visits = bars.map(({ id }) => ({
    visitId: id, waferName: `W-${id}`, lotId: id.toUpperCase(),
    enteredAt: origin, leftAt: late + 30_000, enteredState: 'known', leftState: 'known',
  }));
  let finish: (() => void) | undefined, changed = false;
  await import('../compare/ComparePanel');
  load(async req => {
    switch (req.endpoint) {
      case 'mcc.summary':
        return good(chunks.map(chunk => ({
          ...motion, from: chunk.from, to: chunk.to, version: 'fixture-v1', moduleName: 'PM1', moduleType: 'PM',
          motion: chunk.from === FROM ? 'Vent' : 'Purge', started: chunk.from === FROM ? 1 : 3, busyMs: chunk.from === FROM ? 1_000 : 6_000,
        })));
      case 'mcc.bars':
        if ((req.params as MccBarsParams).from === FROM) return new Promise(resolve => {
          finish = () => resolve(changed ? { ...answer('error'), message: 'chunk_version_changed' }
            : good(packColumnarRows([early], { dictionary: MCC_BARS_DICTIONARY })));
        });
        return good(packColumnarRows(bars, { dictionary: MCC_BARS_DICTIONARY }));
      case 'mcc.waferVisits':
        return good(packColumnarRows(visits, { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
      case 'mcc.waferLinks':
        return good(packColumnarRows((req.params as MccBarsParams).from === FROM
          ? [{ barId: early.id, visitId: 'b', state: 'wafer' }]
          : bars.map(({ id }) => ({ barId: id, visitId: id, state: 'wafer' })),
        { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
      case 'mcc.lotVisits':
        return good(packColumnarRows(visits.filter(({ visitId }) => visitId === (req.params as { visitId: string }).visitId),
          { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
      case 'mcc.visitMotions': {
        const [visitId] = (req.params as { visitIds: string[] }).visitIds;
        const motions = [...visitId === 'b' ? [early] : [], ...bars.filter(({ id }) => id === visitId)];
        return good(packColumnarRows(motions.map(bar => ({ ...bar, visitId })), { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
      }
      default: throw new Error(req.endpoint);
    }
  }, [EQ], { basis });
  const press = (name: string) => act(() => {
    const button = namedButton(name);
    expect(!!button, name).toBe(true);
    button?.click();
  });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight'); key('Enter');
  act(() => namedButton('패널 추가')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  const compareItem = () => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
    .find(item => item.textContent?.trim() === 'wafer / Lot 비교');
  await wait(() => expect(!!compareItem()).toBe(true));
  act(() => compareItem()?.click());
  await wait(() => expect(!!namedButton('시간선에서 보기')).toBe(true));
  key('Home'); key(basis === 'wafer' ? 'ArrowDown' : 'ArrowRight'); key('Enter');
  await wait(() => expect(!!namedButton('Lot B 추가') && !namedButton('Lot B 추가')?.hasAttribute('aria-haspopup')).toBe(true));
  press('Lot B 추가');
  await wait(() => expect(host.textContent?.includes('차이 없음')).toBe(true));
  press('다음 wafer');
  await wait(() => expect(host.textContent?.includes('W-b · 2초')).toBe(true));
  press('이전 Motion');
  await wait(() => expect(host.textContent?.includes('Vent 1번째')).toBe(true));

  if (action === 'replace source') { key(basis === 'wafer' ? 'ArrowDown' : 'End'); key('Enter'); }
  press('시간선에서 보기');
  const finding = () => contains('[role="status"]', '시간선에서 Motion 찾는 중');
  await wait(() => { expect(finding()).toBe(true); expect(!!finish).toBe(true); });
  if (action === 'find a changed target') {
    changed = true;
    await act(async () => finish?.());
    await wait(() => expect(host.textContent).toContain('일부 시간의 데이터가 바뀌었습니다.'));
    await wait(() => expect(finding()).toBe(false));
    expect(contains('[role="status"]', MCC_COMPARE_MESSAGES.jumpMissing.ko)).toBe(true);
    expect([...host.querySelectorAll('button')].filter(node => node.textContent === '기간 요약 다시 읽기')).toHaveLength(1);
    return;
  }
  press(action === 'replace source' ? 'Lot B 바꾸기' : action === 'remove peer' ? 'Lot A · A 제거' : 'Lot B · B 제거');
  const expectedPending = finding();
  const overview = () => host.querySelector('[role="slider"][aria-label^="전체 기간"]');
  const view = () => ['aria-valuenow', 'aria-valuemax'].map(name => overview()?.getAttribute(name));
  const loading = () => !!overview()?.querySelector('[data-timeline-status="loading"]');
  await wait(() => expect(loading()).toBe(true));
  const before = view();
  expect(before.every(value => value != null)).toBe(true);
  await act(async () => finish?.());
  await wait(() => expect(loading()).toBe(false));
  await act(async () => { vi.advanceTimersToNextFrame(); });
  const selection = () => plot()?.querySelector('[aria-label="선택 요약"]')?.textContent;
  await wait(() => expect(selection()).toContain('Motion Vent'));
  expect(view()).toEqual(before);
  expect(finding()).toBe(false);
  expect(expectedPending).toBe(true);
});

it.each((['module', 'wafer'] as const).flatMap(basis => [
  ...(['tab', 'maximized', 'stack'] as const).map(layout => ['remove source', layout] as const),
  ...(['visible', 'tab', 'maximized', 'stack'] as const).map(layout => ['refuse peer', layout] as const),
].map(([action, layout]) => [basis, action, layout] as const)))('keeps the %s timeline selection on %s (%s)', async (basis, action, layout) => {
  if (layout === 'stack') vi.stubGlobal('localStorage', memoryStorage());
  const origin = wallClockEpochMs(FROM)!;
  const chunks = splitMccChunks(origin, wallClockEpochMs(TO)!);
  const late = chunks.at(-1)!.fromMs + 15 * 60_000;
  const motion = { type: 'bar', moduleId: 'pm', fromId: null, toId: null, motion: 'Purge' } as const;
  const early = { ...motion, id: 'early', motion: 'Vent', start: origin + 2_000, end: origin + 3_000 };
  const bars = ['a', 'b', 'c'].map((id, i) => ({
    ...motion, id, start: late + i * 5_000, end: late + i * 5_000 + 2_000,
  }));
  const visits = bars.map(({ id }) => ({
    visitId: id, waferName: `W-${id}`, lotId: id.toUpperCase(),
    enteredAt: origin, leftAt: late + 30_000, enteredState: 'known', leftState: 'known',
  }));
  let finish: (() => void) | undefined;
  let refusePeer: (() => void) | undefined;
  await import('../compare/ComparePanel');
  load(async req => {
    switch (req.endpoint) {
      case 'mcc.summary':
        return good(chunks.map(chunk => ({
          ...motion, from: chunk.from, to: chunk.to, version: 'fixture-v1', moduleName: 'PM1', moduleType: 'PM',
          motion: chunk.from === FROM ? 'Vent' : 'Purge', started: chunk.from === FROM ? 1 : 3, busyMs: chunk.from === FROM ? 1_000 : 6_000,
        })));
      case 'mcc.bars':
        if ((req.params as MccBarsParams).from === FROM) return new Promise(resolve => {
          finish = () => resolve(good(packColumnarRows([early], { dictionary: MCC_BARS_DICTIONARY })));
        });
        return good(packColumnarRows(bars, { dictionary: MCC_BARS_DICTIONARY }));
      case 'mcc.waferVisits':
        return good(packColumnarRows(visits, { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
      case 'mcc.waferLinks':
        return good(packColumnarRows((req.params as MccBarsParams).from === FROM
          ? [{ barId: early.id, visitId: action === 'refuse peer' ? 'a' : 'b', state: 'wafer' }]
          : bars.map(({ id }) => ({ barId: id, visitId: id, state: 'wafer' })),
        { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
      case 'mcc.lotVisits':
        if (action === 'refuse peer' && (req.params as { visitId: string }).visitId === 'b') {
          return new Promise(resolve => { refusePeer = () => resolve(answer('forbidden')); });
        }
        return good(packColumnarRows(visits.filter(({ visitId }) => visitId === (req.params as { visitId: string }).visitId),
          { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
      case 'mcc.visitMotions': {
        const [visitId] = (req.params as { visitIds: string[] }).visitIds;
        const motions = [...visitId === (action === 'refuse peer' ? 'a' : 'b') ? [early] : [], ...bars.filter(({ id }) => id === visitId)];
        return good(packColumnarRows(motions.map(bar => ({ ...bar, visitId })), { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
      }
      default: throw new Error(req.endpoint);
    }
  }, [EQ], { basis });
  const press = (name: string) => act(() => {
    const button = namedButton(name);
    expect(!!button, name).toBe(true);
    button?.click();
  });
  await wait(() => expect(drawn()).toBe(true));
  if (layout === 'stack') {
    act(() => namedButton('높이 방식')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const stack = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find(item => item.textContent?.trim() === '아래로 쌓기');
    await wait(() => expect(stack()).toBeDefined());
    act(() => stack()?.click());
  }
  await wait(() => expect(host.querySelector('[data-panel-workspace]')?.getAttribute('data-workspace-mode'))
    .toBe(layout === 'stack' ? 'stack' : 'fit'));
  act(() => plot()?.focus());
  key('ArrowRight'); key('Enter');
  act(() => namedButton('패널 추가')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  const compareItem = () => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
    .find(item => item.textContent?.trim() === 'wafer / Lot 비교');
  await wait(() => expect(!!compareItem()).toBe(true));
  act(() => compareItem()?.click());
  await wait(() => expect(!!namedButton('시간선에서 보기')).toBe(true));
  key('Home'); key(basis === 'wafer' ? 'ArrowDown' : 'ArrowRight'); key('Enter');
  await wait(() => expect(!!namedButton('Lot B 추가') && !namedButton('Lot B 추가')?.hasAttribute('aria-haspopup')).toBe(true));
  press('Lot B 추가');
  const finding = () => contains('[role="status"]', '시간선에서 Motion 찾는 중');
  const overview = () => host.querySelector('[role="slider"][aria-label^="전체 기간"]');
  const view = () => ['aria-valuenow', 'aria-valuemax'].map(name => overview()?.getAttribute(name));
  const loading = () => !!overview()?.querySelector('[data-timeline-status="loading"]');
  const selection = () => plot()?.querySelector('[aria-label="선택 요약"]')?.textContent;
  let tabBody: HTMLElement | null = null;
  const hideTimeline = async () => {
    if (layout === 'maximized') {
      press('wafer / Lot 비교 최대화');
      await wait(() => expect(plot()?.closest('[aria-hidden="true"]')).toBeTruthy());
    } else if (layout === 'tab') {
      tabBody = plot()?.closest<HTMLElement>('[data-dock-panel]') ?? null;
      expect(tabBody).toBeTruthy();
      act(() => tabBody?.setAttribute('hidden', ''));
    }
  };
  const showTimeline = () => {
    if (layout === 'maximized') press('원래 크기로');
    else act(() => tabBody?.removeAttribute('hidden'));
  };
  const undoJump = async (before: ReturnType<typeof view>) => {
    act(() => plot()?.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
    })));
    await wait(() => {
      expect(view()).toEqual(before);
      expect(selection()).not.toContain('Motion Purge');
      expect(finding()).toBe(false);
    });
  };
  if (action === 'refuse peer') {
    await wait(() => expect(refusePeer).toBeDefined());
    press('이전 Motion');
    const beforeJump = view();
    press('시간선에서 보기');
    await wait(() => {
      expect(finding()).toBe(true);
      expect(view()).not.toEqual(beforeJump);
    });
    const centered = view();
    await hideTimeline();
    if (layout === 'tab' || layout === 'maximized') {
      // The placement exists independently of the pending Lot read.
      await act(async () => finish?.());
      await wait(() => expect(loading()).toBe(false));
    }
    await act(async () => refusePeer?.());
    await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));
    await act(async () => finish?.());
    showTimeline();
    await wait(() => expect(finding()).toBe(false));
    expect(selection()).not.toContain('Motion Purge');
    expect(host.textContent).not.toContain('시간선에서 같은 Motion을 찾지 못했습니다.');
    expect(view()).toEqual(centered);
    await undoJump(beforeJump);
    return;
  }
  await wait(() => expect(host.textContent?.includes('차이 없음')).toBe(true));
  press('다음 wafer');
  await wait(() => expect(host.textContent?.includes('W-b · 2초')).toBe(true));
  press('이전 Motion');
  await wait(() => expect(host.textContent?.includes('Vent 1번째')).toBe(true));

  const beforeJump = view();
  press('시간선에서 보기');
  await wait(() => {
    expect(finding()).toBe(true);
    expect(!!finish).toBe(true);
    expect(view()).not.toEqual(beforeJump);
  });
  await hideTimeline();
  press('Lot B · B 제거');
  expect(finding()).toBe(true);
  showTimeline();
  await wait(() => expect(loading()).toBe(true));
  const before = view();
  expect(before.every(value => value != null)).toBe(true);
  await act(async () => finish?.());
  await wait(() => expect(loading()).toBe(false));
  await act(async () => { vi.advanceTimersToNextFrame(); });
  expect(selection()).not.toContain('Motion Purge');
  expect(view()).toEqual(before);
  expect(finding()).toBe(false);
  await undoJump(beforeJump);
});

it('enables the marked-time slider in the main Motion timeline', async () => {
  load(async req => fixture(req), [EQ], { to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  const mark = plot()?.querySelector<HTMLElement>('[role="slider"][aria-label="시각 선"]');
  expect(mark?.getAttribute('aria-valuetext')).toBe('없음');
});

const visitRows = () => packColumnarRows([
  { visitId: 'v1', waferName: 'W01', lotId: 'L01', enteredAt: wallClockEpochMs(FROM), enteredState: 'known', leftAt: null, leftState: 'outside' },
  { visitId: 'v2', waferName: 'W01', lotId: 'L01', enteredAt: wallClockEpochMs(FROM)! + 60_000, enteredState: 'known', leftAt: null, leftState: 'outside' },
], { dictionary: MCC_WAFER_VISITS_DICTIONARY });
const chunkLinks = (from: string) => packColumnarRows([
  { barId: `${EQ}/${from}`, state: 'wafer', visitId: 'v1' },
  { barId: `${EQ}/${from}`, state: 'wafer', visitId: 'v2' },
], { dictionary: MCC_WAFER_LINKS_DICTIONARY });

it('asks for one chunk of wafer links only after a bar is chosen on Module rows', async () => {
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') return good(chunkLinks((req.params as MccBarsParams).from));
    return fixture(req);
  });
  load(read, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  const waferRequests = () => read.mock.calls.map(([req]) => req.endpoint).filter(endpoint => endpoint.startsWith('mcc.wafer'));
  expect(waferRequests()).toEqual([]);
  plot()?.focus();
  key('ArrowRight');
  key('Enter');
  await wait(() => expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('wafer W01 · Lot L01'));
  expect(waferRequests().sort()).toEqual(['mcc.waferLinks', 'mcc.waferVisits']);
});

it.each(['error', 'forbidden'] as const)('keeps the Module overview when wafer links return %s', async outcome => {
  let publish: (() => void) | undefined;
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      if (!publish) await new Promise<void>(resolve => { publish = resolve; });
      return answer(outcome);
    }
    return fixture(req);
  });
  load(read, [EQ], { to: SHORT_TO, basis: 'wafer' });
  await wait(() => {
    expect(publish).toBeDefined();
    expect(plot()?.textContent).toContain('W01 · L01');
  });
  await act(async () => publish?.());
  const notice = outcome === 'forbidden' ? 'wafer를 볼 권한 없음' : 'wafer 연결을 읽지 못함';
  await wait(() => {
    expect(host.textContent).toContain(notice);
    if (outcome === 'error') expect(plot()?.querySelector('.border-dashed')).toBeTruthy();
    expect(host.querySelector('[role="slider"][aria-label^="전체 기간 띠"] canvas')).toBeTruthy();
    expect(host.querySelector('[role="slider"][aria-label^="전체 기간 띠"] .border-dashed')).toBeNull();
  });
  if (outcome === 'forbidden') await wait(() => expect(plot()?.textContent).not.toContain('W01'));
  await chooseRows('wafer', 'Module');
  expect(host.textContent).not.toContain(notice);
  await chooseRows('Module', 'wafer');
  await wait(() => expect(host.textContent).toContain(notice));
  expect(host.querySelector('[aria-label^="전체 기간"] .surface-hatched')).toBeNull();
});

it('keeps visit rows while moving time and reuses a fully read day across basis switches', async () => {
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') return good(chunkLinks((req.params as MccBarsParams).from));
    return fixture(req);
  });
  load(read, [EQ], { basis: 'wafer' });
  const rows = () => [...plot()?.querySelectorAll('[data-painted-text]') ?? []].map(node => node.previousElementSibling?.textContent);
  await wait(() => {
    expect(rows().slice(0, 2)).toEqual(['W01 · L01 · 2026-09-25 09:00:00', 'W01 · L01 · 2026-09-25 09:01:00']);
    expect(read.mock.calls.filter(([req]) => req.endpoint === 'mcc.waferLinks')).toHaveLength(3);
    expect(plot()?.textContent).not.toContain('읽는 중');
  });
  const before = rows();
  act(() => namedButton('전체 시간')?.click());
  await wait(() => expect(host.querySelector('[role="slider"][aria-label^="전체 기간"]')?.getAttribute('aria-valuetext')).toContain('09:00 –'));
  expect(rows()).toEqual(before);
  const calls = read.mock.calls.length;
  await chooseRows('wafer', 'Module');
  await chooseRows('Module', 'wafer');
  await wait(() => expect(rows()).toEqual(before));
  expect(read).toHaveBeenCalledTimes(calls);
});

async function chooseRows(from: string, to: string) {
  const trigger = namedButton(`행 기준: ${from}`);
  expect(trigger).toBeDefined();
  act(() => trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
  const item = [...document.querySelectorAll('[role="menuitemradio"]')].find(node => node.textContent === to);
  expect(item).toBeDefined();
  act(() => item?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  await wait(() => expect(namedButton(`행 기준: ${to}`)).toBeDefined());
}

it('keeps the same timeline mounted when a selected Module bar loses wafer access', async () => {
  let finish: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') return new Promise(resolve => { finish = () => resolve(answer('forbidden')); });
    return fixture(req);
  }, [EQ], { to: SHORT_TO, basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  const timeline = plot();
  timeline?.focus();
  key('ArrowRight');
  key('Enter');
  await wait(() => expect(finish).toBeDefined());
  await act(async () => finish?.());
  await wait(() => expect(plot()?.textContent).toContain('wafer를 볼 권한 없음'));
  expect(plot()).toBe(timeline);
  expect(document.activeElement).toBe(timeline);
});

it.each(['mcc.waferLinks', 'mcc.waferVisits'] as const)('marks refused wafer time unreadable and retries %s', async endpoint => {
  let allowed = false;
  load(async req => {
    if (req.endpoint === endpoint && !allowed) return answer('forbidden');
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') return good(chunkLinks(FROM));
    return fixture(req);
  }, [EQ], { to: SHORT_TO, basis: 'wafer' });
  await wait(() => expect(host.textContent).toContain('wafer를 볼 권한 없음'));
  expect(plot()?.querySelector('.border-dashed')).toBeTruthy();
  allowed = true;
  const retry = namedButton('다시 읽기');
  expect(retry).toBeDefined();
  act(() => retry?.click());
  await wait(() => expect(plot()?.textContent).toContain('W01 · L01'));
});

it.each(['error', 'forbidden'] as const)('shows a confirmed empty note only on wafer rows after a held read returns %s and is retried', async outcome => {
  const visibleChunk = '2026-09-25T10:00:00';
  const emptyNote = '이 시간에 Motion이 없습니다';
  let finish: (() => void) | undefined;
  let retrying = false;
  load(async req => {
    const from = (req.params as MccBarsParams).from;
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      if (from !== visibleChunk) return good(chunkLinks(from));
      if (retrying) return good(packColumnarRows([], { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
      return new Promise(resolve => { finish = () => resolve(answer(outcome)); });
    }
    if (req.endpoint === 'mcc.summary') {
      const rows = fixture(req).data as MccSummaryRow[];
      return good(rows.map(row => row.from === visibleChunk ? { ...row, started: 0, busyMs: 0 } : row));
    }
    return fixture(req, from === visibleChunk ? 'empty' : 'bars');
  }, [EQ], { basis: 'wafer' });

  await wait(() => {
    expect(drawn()).toBe(true);
    expect(finish).toBeDefined();
    expect(plot()?.textContent).not.toContain(emptyNote);
    expect(namedButton('그 행으로 가기')).toBeUndefined();
  });
  await act(async () => finish?.());
  await wait(() => {
    expect(host.textContent).toContain(outcome === 'forbidden' ? 'wafer를 볼 권한 없음' : 'wafer 연결을 읽지 못함');
    expect(plot()?.textContent).not.toContain(emptyNote);
    expect(namedButton('그 행으로 가기')).toBeUndefined();
  });
  retrying = true;
  act(() => namedButton('다시 읽기')?.click());
  await wait(() => {
    expect(contains('[role="status"]', emptyNote)).toBe(true);
    expect(namedButton('그 행으로 가기')).toBeUndefined();
  });
  await chooseRows('wafer', 'Module');
  await wait(() => {
    expect(drawn()).toBe(true);
    expect(plot()?.textContent).not.toContain(emptyNote);
    expect(namedButton('그 행으로 가기')).toBeUndefined();
  });
});

it('uses an already read wafer chunk when a Module bar is chosen', async () => {
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') return good(chunkLinks(FROM));
    return fixture(req);
  });
  load(read, [EQ], { to: SHORT_TO, basis: 'wafer' });
  await wait(() => expect(plot()?.textContent).toContain('W01 · L01'));
  await chooseRows('wafer', 'Module');
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  await wait(() => expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('wafer W01'));
  expect(read.mock.calls.filter(([req]) => req.endpoint === 'mcc.waferLinks')).toHaveLength(1);
});

it('cancels the waiting first wafer move on a key inside the chart', async () => {
  let finish: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(packColumnarRows([
      { visitId: 'v1', waferName: 'Earlier', lotId: 'L01', enteredAt: null, enteredState: 'outside', leftAt: null, leftState: 'unknown' },
      { visitId: 'v2', waferName: 'Later', lotId: 'L01', enteredAt: wallClockEpochMs(FROM)!, enteredState: 'known', leftAt: null, leftState: 'outside' },
    ], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    if (req.endpoint === 'mcc.waferLinks') return new Promise(resolve => { finish = () => resolve(good(packColumnarRows([
      { barId: `${EQ}/${FROM}`, state: 'wafer', visitId: 'v2' },
    ], { dictionary: MCC_WAFER_LINKS_DICTIONARY }))); });
    return fixture(req);
  }, [EQ], { to: SHORT_TO, basis: 'wafer' });
  await wait(() => expect(finish && drawn()).toBeTruthy());
  const scroll = plot()?.querySelector<HTMLElement>('.overflow-y-auto');
  expect(scroll).toBeDefined();
  Object.defineProperties(scroll!, { clientHeight: { value: 24 }, scrollHeight: { value: 500 } });
  act(() => plot()?.focus());
  key('ArrowRight');
  await act(async () => finish?.());
  await wait(() => expect(plot()?.textContent).toContain('Earlier'));
  for (let frame = 0; frame < 5; frame++) await act(async () => { vi.advanceTimersToNextFrame(); });
  expect(scroll?.scrollTop).toBe(0);
});

it.each(['some', 'all'] as const)('keeps pending Module time pending in the strip after refusal, with %s bars held', async pending => {
  let refuse: (() => void) | undefined;
  load(async req => {
    const from = (req.params as MccBarsParams).from;
    if (req.endpoint === 'mcc.bars' && (pending === 'all' || from === FROM)) return new Promise(() => {});
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      if (from === FROM) return new Promise(resolve => { refuse = () => resolve(answer('forbidden')); });
      return good(chunkLinks(from));
    }
    return fixture(req);
  }, [EQ], { basis: 'wafer' });
  const strip = () => host.querySelector('[role="slider"][aria-label^="전체 기간 띠"]');
  await wait(() => {
    expect(refuse).toBeDefined();
    if (pending === 'some') expect(strip()?.querySelector('.border-dashed')).toBeNull();
  });
  await act(async () => refuse?.());
  await wait(() => {
    expect(host.textContent).toContain('wafer를 볼 권한 없음');
    expect(plot()?.querySelector('.border-dashed')).toBeTruthy();
    expect(strip()?.querySelector('.border-dashed')).toBeNull();
  });
});

const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  .find(item => item.textContent === label);
const pressBarHighlightMenu = () => {
  act(() => {
    plot()?.focus();
    plot()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', code: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
  });
};
const pressMcc = (name: string) => {
  const button = namedButton(name);
  expect(Boolean(button)).toBe(true);
  act(() => button?.click());
};
const chooseHighlight = (label: string) => {
  pressBarHighlightMenu();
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
const moveView = (index: number) => {
  pressMcc(index % 2 ? '축소' : '확대');
  act(() => vi.advanceTimersToNextFrame());
};
const hasHighlight = (name: string) => contains('[role="status"]', `${name} 강조 ·`);

async function selectForHighlight(to = SHORT_TO) {
  load(async req => req.endpoint === 'mcc.summary' || req.endpoint === 'mcc.bars' ? fixture(req) : answer('empty'), [EQ], { to });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
}

it.each([29, 30, 31])('removes its own highlight independently of %i view moves and records the delete for Ctrl+Z', async moves => {
  await selectForHighlight();
  chooseHighlight('Module VTM1 강조');
  for (let index = 0; index < moves; index++) moveView(index);
  const before = timeReadout();
  act(() => namedButton('강조 지우기')?.focus());
  pressMcc('강조 지우기');
  expect(hasHighlight('Module VTM1')).toBe(false);
  expect(timeReadout()).toBe(before);
  expect(document.activeElement === plot()).toBe(true);
  // Ctrl+Z first restores the deleted highlight, then undoes the view move.
  ctrlZFromFocus();
  expect(hasHighlight('Module VTM1')).toBe(true);
  expect(timeReadout()).toBe(before);
  ctrlZFromFocus();
  expect(timeReadout()).not.toBe(before);
});

it.each([
  ['button', 'button'], ['button', 'key'], ['key', 'button'], ['key', 'key'], ['repeat', 'button'],
] as const)('falls back to an earlier line with %s then uses %s', async (firstUndo, secondUndo) => {
  await selectForHighlight();
  chooseHighlight('Module VTM1 강조');
  for (let index = 0; index < 29; index++) moveView(index);
  chooseHighlight('Motion Transfer 강조');
  const button = namedButton('강조 지우기');
  const before = timeReadout();
  act(() => button?.focus());
  if (firstUndo === 'key') ctrlZFromFocus();
  else act(() => {
    button?.click();
    if (firstUndo === 'repeat') button?.click();
  });
  expect(hasHighlight('Module VTM1')).toBe(true);
  expect(document.activeElement === button).toBe(true);
  expect(timeReadout()).toBe(before);
  if (secondUndo === 'button') {
    pressMcc('강조 지우기');
    expect(hasHighlight('Module VTM1')).toBe(false);
    expect(timeReadout()).toBe(before);
  } else if (firstUndo === 'button') {
    ctrlZFromFocus();
    expect(hasHighlight('Motion Transfer')).toBe(true);
    expect(timeReadout()).toBe(before);
  } else {
    ctrlZFromFocus();
    expect(hasHighlight('Module VTM1')).toBe(true);
    expect(timeReadout()).not.toBe(before);
  }
});

it('hands focus back from the removed walk control so consecutive Ctrl+Z also undoes zoom', async () => {
  load(async req => {
    if (req.endpoint === 'mcc.summary') return fixture(req);
    if (req.endpoint !== 'mcc.bars') return answer('empty');
    const origin = wallClockEpochMs(FROM)!;
    return good(packColumnarRows([1, 2, 3].map(index => ({
      ...moduleInfo, type: 'bar', id: `bar-${index}`, start: origin + 330_000 + index * 1000, end: origin + 330_000 + index * 1000 + 900,
    } satisfies MccBarRow)), { dictionary: MCC_BARS_DICTIONARY }));
  }, [EQ], { to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  const initial = timeReadout();
  moveView(0);
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  const zoomed = timeReadout();
  chooseHighlight('Module VTM1 강조');
  await wait(() => expect(namedButton('다음 강조 막대')?.disabled).toBe(false));
  const next = namedButton('다음 강조 막대');
  act(() => { next?.focus(); next?.click(); });
  ctrlZFromFocus();
  expect(hasHighlight('Module VTM1')).toBe(false);
  expect(document.activeElement === plot()).toBe(true);
  expect(timeReadout()).toBe(zoomed);
  ctrlZFromFocus();
  await wait(() => expect(timeReadout()).toBe(initial));
});

it.each(['Module VTM1', 'Motion Transfer', 'dismiss', 'reopen'] as const)('releases a menu read on %s', async action => {
  let menuSignal: AbortSignal | undefined;
  let visitsSignal: AbortSignal | undefined;
  let complete: (() => void) | undefined;
  const read = vi.fn<PlatformAdapter['menuQuery']>(async (req, signal) => {
    if (req.endpoint === 'mcc.waferVisits') {
      visitsSignal = signal;
      return new Promise(resolve => { complete = () => resolve(good(visitRows())); });
    }
    if (req.endpoint === 'mcc.waferLinks') {
      menuSignal = signal;
      return action === 'reopen' ? good(chunkLinks((req.params as MccBarsParams).from)) : new Promise(() => {});
    }
    return fixture(req);
  });
  load(read, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuSignal && complete)).toBe(true));
  if (action === 'reopen') {
    await act(async () => complete?.());
    await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
  }
  if (action === 'dismiss' || action === 'reopen') {
    act(() => document.querySelector('[role="menu"]')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    ));
  } else act(() => menuItem(`${action} 강조`)?.click());
  expect(document.querySelector('[role="menu"]') === null).toBe(true);
  if (action === 'reopen') {
    act(() => plot()?.focus());
    key('ContextMenu');
    await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
  } else {
    await wait(() => {
      expect(menuSignal?.aborted).toBe(true);
      expect(visitsSignal?.aborted).toBe(true);
    });
  }
  for (const endpoint of ['mcc.waferLinks', 'mcc.waferVisits']) {
    expect(read.mock.calls.filter(([req]) => req.endpoint === endpoint)).toHaveLength(1);
  }
});

it.each([...MCC_MODULE_BASES, 'wafer'].flatMap(basis =>
  (['error', 'changed', 'forbidden'] as const).map(outcome => ({ basis, outcome })),
))('recovers linked highlight reads on $basis rows after $outcome', async ({ basis, outcome }) => {
  let finish: (() => void) | undefined;
  let recovered = false;
  let recoveredLinks = 0;
  const field = basis === 'module-motion' || basis === 'wafer' ? 'wafer W01' : 'Lot L01';
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (recovered) recoveredLinks++;
      if (from === FROM || recovered) return good(chunkLinks(from));
      if (from !== '2026-09-25T09:30:00') return good(chunkLinks(from));
      return new Promise(resolve => { finish = () => resolve(outcome === 'changed'
        ? { ...answer('error'), message: 'chunk_version_changed' } : answer(outcome)); });
    }
    return fixture(req);
  }, [EQ], { basis });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem(`${field} 강조`))).toBe(true));
  act(() => menuItem(`${field} 강조`)?.click());
  await wait(() => expect(Boolean(finish)).toBe(true));
  expect(hasHighlight(field)).toBe(true);
  await act(async () => finish?.());
  if (outcome === 'error') {
    await wait(() => expect(contains('[role="status"]', '일부를 읽지 못함')).toBe(true));
    const retry = namedButton('다시 읽기');
    expect(retry?.parentElement?.textContent).toContain(`${field} 강조`);
    recovered = true;
    pressMcc('다시 읽기');
    await wait(() => expect(contains('[role="status"]', '일부를 읽지 못함')).toBe(false));
  } else if (outcome === 'changed') {
    await wait(() => expect(Boolean(namedButton('기간 요약 다시 읽기'))).toBe(true));
  } else {
    await wait(() => expect(host.textContent).toContain('wafer를 볼 권한 없음'));
    expect(hasHighlight(field)).toBe(false);
    recovered = true;
    pressMcc('다시 읽기');
    await wait(() => expect(recoveredLinks).toBeGreaterThan(0));
    await wait(() => expect(host.textContent).not.toContain('wafer를 볼 권한 없음'));
    expect(hasHighlight(field)).toBe(true);
  }
});

const pickCandidate = (value: string, motion = false) => {
  act(() => host.querySelector<HTMLButtonElement>('[data-highlight-trigger]')?.click());
  if (motion) {
    const kind = [...host.querySelectorAll<HTMLElement>('[role="radio"]')].find(radio => radio.textContent?.startsWith('Motion'));
    act(() => kind?.click());
  }
  const option = [...host.querySelectorAll<HTMLElement>('[role="option"][data-candidate-value]')]
    .find(row => row.dataset.candidateValue === value);
  expect(Boolean(option)).toBe(true);
  act(() => option?.click());
  act(() => host.querySelector<HTMLButtonElement>('[data-floating-window] button[aria-label="닫기"]')?.click());
};

it.each(['candidate', 'bar menu'] as const)('recovers the current line through two undos after adding from the %s', async source => {
  await selectForHighlight();
  const addTransfer = () => source === 'candidate' ? pickCandidate('Transfer', true) : chooseHighlight('Motion Transfer 강조');
  const undo = () => {
    act(() => plot()?.focus());
    ctrlZFromFocus();
  };
  chooseHighlight('Module VTM1 강조');
  pickCandidate('target');
  chooseHighlight('Module VTM1 강조');
  pressMcc('강조 지우기');
  addTransfer();
  expect(hasHighlight('Motion Transfer')).toBe(true);
  undo();
  expect(hasHighlight('Module PM1')).toBe(true);
  undo();
  expect(hasHighlight('Module VTM1')).toBe(true);

  // Make PM1 current, then choose the older VTM1 again after adding Transfer.
  pickCandidate('target'); // Delete the checked PM1.
  pickCandidate('target'); // Add it again, making it current.
  expect(hasHighlight('Module PM1')).toBe(true);
  addTransfer();
  chooseHighlight('Module VTM1 강조');
  undo();
  expect(hasHighlight('Module VTM1')).toBe(true);
});

it('follows a single bounded history across generated view and highlight actions', async () => {
  const targets = ['Module VTM1', 'Motion Transfer', 'Module PM1'] as const;
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom('move', 'pick', 'pick-module', 'pick-motion', 'pick-pm', 'button', 'key'),
    { minLength: 40, maxLength: 60 }),
    async generated => {
      await selectForHighlight();
      const initialTime = timeReadout();
      let zoomedTime: string | null | undefined;
      let lines: Array<{ id: number; name: typeof targets[number] }> = [];
      const choices: number[] = [];
      let nextId = 0;
      let zoomed = false;
      const history: (() => void)[] = [];
      const currentLine = () => lines.find(line => line.id === choices.at(-1)) ?? lines[0];
      try {
        // Guarantee an eviction and an explicit remove before exploring arbitrary interleavings.
        for (const action of ['pick', ...Array<string>(30).fill('move'), 'button', ...generated]) {
          if (action.startsWith('pick')) {
            const cur = currentLine();
            const name = action === 'pick-pm' ? targets[2]
              : action === 'pick-motion' || (action === 'pick' && cur?.name === targets[0]) ? targets[1] : targets[0];
            const existing = lines.find(line => line.name === name);
            if (existing) {
              if (name === targets[2]) continue; // Checking that painted candidate again would delete it.
              choices.push(existing.id);
            } else {
              const created = { id: nextId++, name };
              const choicePosition = choices.length;
              history.push(() => {
                lines = lines.filter(line => line.id !== created.id);
                if (choices.at(-1) === created.id) {
                  choices.splice(choicePosition);
                } else {
                  for (let i = choices.length - 1; i >= choicePosition; i--) {
                    if (choices[i] === created.id) choices.splice(i, 1);
                  }
                }
              });
              lines = [created, ...lines];
              choices.push(created.id);
            }
            if (name === targets[2]) pickCandidate('target');
            else chooseHighlight(`${name} 강조`);
          } else if (action === 'move') {
            moveView(zoomed ? 1 : 0);
            history.push(() => { zoomed = !zoomed; });
            zoomed = !zoomed;
            if (zoomed && zoomedTime === undefined) {
              zoomedTime = timeReadout();
              expect(zoomedTime).not.toBe(initialTime);
            }
          } else if (action === 'button' && currentLine()) {
            const targetLine = currentLine()!;
            const position = lines.indexOf(targetLine);
            history.push(() => { lines.splice(position, 0, targetLine); });
            lines = lines.filter(line => line.id !== targetLine.id);
            pressMcc('강조 지우기');
          } else if (action === 'key') {
            history.pop()?.();
            act(() => plot()?.focus());
            ctrlZFromFocus();
          }
          if (history.length > 30) history.shift();
          const shown = currentLine();
          for (const name of targets) expect(hasHighlight(name)).toBe(shown?.name === name);
          expect(timeReadout()).toBe(zoomed ? zoomedTime : initialTime);
        }
      } finally {
        // Give each generated run its own query and chart history.
        act(() => root.unmount());
        root = createRoot(host);
      }
    }), { numRuns: 5, examples: [
      [['pick', 'pick', 'pick', 'button', 'button', 'key', 'key']],
      [['pick-module', 'pick-motion', 'pick-module', 'button', 'pick-pm', 'key', 'key']],
    ] });
  // Up to 460 page steps: 3 s on a workstation, 8 to 16 s on CI runners.
}, 40_000);

const openComparePanel = async () => {
  act(() => namedButton('패널 추가')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  const compareItem = () => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
    .find(item => item.textContent?.trim() === 'wafer / Lot 비교');
  await wait(() => expect(Boolean(compareItem())).toBe(true));
  act(() => compareItem()?.click());
};

const closeHighlightMenu = () => act(() => {
  document.querySelector('[role="menu"]')?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  );
});

const menuItemDisabled = (prefix: string) => {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(node => node.textContent?.includes(prefix));
  return item ? { item, disabled: item.getAttribute('aria-disabled') === 'true' } : undefined;
};

it.each(['none', 'module', 'wafer'].flatMap(initial =>
  (['forbidden', 'changed'] as const).map(outcome => ({ initial, outcome })),
))('isolates bar-only highlights from $outcome link reads when starting with $initial', async ({ initial, outcome }) => {
  let linkMode: 'ok' | 'hold' | 'fail' = initial === 'wafer' ? 'ok' : 'hold';
  let release: (() => void) | undefined;
  let linkCalls = 0;
  const failResponse = () => outcome === 'changed'
    ? { ...answer('error'), message: 'chunk_version_changed' } : answer('forbidden');
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      linkCalls++;
      const from = (req.params as MccBarsParams).from;
      if (linkMode === 'ok') return good(chunkLinks(from));
      if (linkMode === 'fail') return failResponse();
      return new Promise(resolve => { release = () => resolve(failResponse()); });
    }
    return fixture(req);
  }, [EQ], { basis: 'module', to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  if (initial === 'module') {
    key('ContextMenu');
    await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
    act(() => menuItem('Module VTM1 강조')?.click());
    expect(hasHighlight('Module VTM1')).toBe(true);
  } else if (initial === 'wafer') {
    key('ContextMenu');
    await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
    act(() => menuItem('wafer W01 강조')?.click());
    expect(hasHighlight('wafer W01')).toBe(true);
    // Simulate a second chunk or reopen failing with refusal/version-change.
    linkMode = 'fail';
  }
  if (initial === 'wafer') {
    // Re-trigger via a fresh read on a multi-chunk period? Covered below; here verify menu-open refusal/changed.
    act(() => root.unmount());
    root = createRoot(host);
    let failSecond: (() => void) | undefined;
    let refuseAll = false;
    let recovered = false;
    load(async req => {
      if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
      if (req.endpoint === 'mcc.waferLinks') {
        const from = (req.params as MccBarsParams).from;
        if (recovered) return good(chunkLinks(from));
        if (refuseAll) return failResponse();
        if (from !== '2026-09-25T09:30:00') return good(chunkLinks(from));
        return new Promise(resolve => { failSecond = () => { refuseAll = true; resolve(failResponse()); }; });
      }
      return fixture(req);
    }, [EQ], { basis: 'module' });
    await wait(() => expect(drawn()).toBe(true));
    act(() => plot()?.focus());
    key('ArrowRight');
    key('ContextMenu');
    await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
    act(() => menuItem('wafer W01 강조')?.click());
    await wait(() => expect(Boolean(failSecond)).toBe(true));
    await act(async () => failSecond?.());
    const expectedNotice = outcome === 'forbidden' ? 'wafer를 볼 권한 없음' : '일부 시간의 데이터가 바뀌었습니다.';
    if (outcome === 'forbidden') {
      await wait(() => expect(host.textContent).toContain(expectedNotice));
      expect(hasHighlight('wafer W01')).toBe(false);
    } else {
      await wait(() => expect(Boolean(namedButton('기간 요약 다시 읽기'))).toBe(true));
      expect(hasHighlight('wafer W01')).toBe(true);
      expect(contains('[role="status"]', '일부를 읽지 못함')).toBe(true);
    }
    // Module and Motion remain available in the menu while wafer and Lot are disabled.
    act(() => plot()?.focus());
    key('ContextMenu');
    await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
    expect(menuItemDisabled('Module VTM1')?.disabled).toBe(false);
    expect(menuItemDisabled('Motion Transfer')?.disabled).toBe(false);
    expect(menuItemDisabled('wafer')?.disabled).toBe(true);
    expect(menuItemDisabled('Lot')?.disabled).toBe(true);
    expect(menuItemDisabled('wafer')?.item.textContent).toContain(expectedNotice);
    closeHighlightMenu();
    if (outcome === 'forbidden') {
      // Retry refused again keeps notice; retry succeeding clears it and brings wafer highlight back.
      pressMcc('다시 읽기');
      await wait(() => expect(host.textContent).toContain(expectedNotice));
      recovered = true;
      pressMcc('다시 읽기');
      await wait(() => expect(host.textContent).not.toContain(expectedNotice));
      expect(hasHighlight('wafer W01')).toBe(true);
    } else {
      expect(Boolean(namedButton('기간 요약 다시 읽기'))).toBe(true);
    }
    return;
  }
  // Open menu and let link read fail while the menu is open.
  act(() => plot()?.focus());
  key('ContextMenu');
  await wait(() => expect(Boolean(release)).toBe(true));
  await act(async () => release?.());
  const expectedNotice = outcome === 'forbidden' ? 'wafer를 볼 권한 없음' : '일부 시간의 데이터가 바뀌었습니다.';
  await wait(() => {
    expect(menuItemDisabled('wafer')?.disabled).toBe(true);
    expect(menuItemDisabled('Lot')?.disabled).toBe(true);
    expect(menuItemDisabled('wafer')?.item.textContent).toContain(expectedNotice);
    expect(menuItemDisabled('Module VTM1')?.disabled).toBe(false);
    expect(menuItemDisabled('Motion Transfer')?.disabled).toBe(false);
  });
  closeHighlightMenu();
  await wait(() => expect(host.textContent).toContain(expectedNotice));
  if (initial === 'module') {
    expect(hasHighlight('Module VTM1')).toBe(true);
  }
  if (outcome === 'forbidden') {
    // Refused retry keeps notice and Module highlight.
    const callsBefore = linkCalls;
    linkMode = 'fail';
    pressMcc('다시 읽기');
    await wait(() => expect(linkCalls).toBeGreaterThan(callsBefore));
    await wait(() => expect(host.textContent).toContain(expectedNotice));
    if (initial === 'module') expect(hasHighlight('Module VTM1')).toBe(true);
    // Succeeding retry clears notice, re-enables wafer/Lot, and keeps Module highlight + undo working.
    linkMode = 'ok';
    pressMcc('다시 읽기');
    await wait(() => expect(host.textContent).not.toContain(expectedNotice));
    if (initial === 'module') {
      expect(hasHighlight('Module VTM1')).toBe(true);
      pressMcc('강조 지우기');
      expect(hasHighlight('Module VTM1')).toBe(false);
    }
    act(() => plot()?.focus());
    key('ContextMenu');
    await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
    expect(menuItemDisabled('wafer W01')?.disabled).toBe(false);
    closeHighlightMenu();
  } else {
    expect(Boolean(namedButton('기간 요약 다시 읽기'))).toBe(true);
    if (initial === 'module') {
      act(() => plot()?.focus());
      ctrlZFromFocus();
      expect(hasHighlight('Module VTM1')).toBe(false);
    }
  }
});

it('keeps a selected-bar-only refusal silent on module rows until the highlight menu asks for it', async () => {
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') return answer('forbidden');
    return fixture(req);
  }, [EQ], { basis: 'module', to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  await wait(() => expect(plot()?.textContent).toContain('wafer를 볼 권한 없음'));
  // No chart-level recovery button when only a bar is selected.
  expect(namedButton('다시 읽기')).toBeUndefined();
  // Opening the highlight menu reports the refusal with its recovery button and keeps Module/Motion enabled.
  pressBarHighlightMenu();
  await wait(() => expect(Boolean(namedButton('다시 읽기'))).toBe(true));
  expect(menuItemDisabled('wafer')?.disabled).toBe(true);
  expect(menuItemDisabled('Module VTM1')?.disabled).toBe(false);
  closeHighlightMenu();
});

it('says once that the data changed when both bar and link windows changed version', async () => {
  const second = '2026-09-25T10:00:00', changed = { ...answer('error'), message: 'chunk_version_changed' };
  let linksAsked = false;
  load(async req => {
    if (req.endpoint === 'mcc.summary') return fixture(req);
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    const { from } = req.params as MccBarsParams;
    if (req.endpoint === 'mcc.bars') return from === second ? changed : fixture(req);
    linksAsked = true;
    return from === FROM ? changed : good(chunkLinks(from));
  }, [EQ], { basis: 'wafer' });
  await wait(() => expect(linksAsked).toBe(true));
  await wait(() => expect(host.textContent).toContain('일부 시간의 데이터가 바뀌었습니다.'));
  await act(async () => { vi.advanceTimersToNextFrame(); });
  await wait(() => expect([...host.querySelectorAll('button')].filter(node => node.textContent === '기간 요약 다시 읽기')).toHaveLength(1));
  // Once to see and once to hear.
  const times = (node: Element | null) => (node?.textContent?.split('일부 시간의 데이터가 바뀌었습니다.').length ?? 1) - 1;
  const spoken = times(host.querySelector('.sr-only[role="status"][aria-atomic="false"]'));
  expect(spoken).toBe(1);
  expect(times(host) - spoken).toBe(1);
});

it.each([
  ['a changed and an oversized link window beside changed bars', { bars: true, links: ['changed', 'too_large'], visits: 'ok' },
    ['wafer 연결이 너무 많습니다. 조회 기간을 줄이세요.'], 0],
  ['a failed and an oversized link window', { bars: false, links: ['error', 'too_large'], visits: 'ok' },
    ['wafer 연결을 읽지 못함', 'wafer 연결이 너무 많습니다. 조회 기간을 줄이세요.'], 1],
  ['oversized visits', { bars: false, links: ['ok', 'ok'], visits: 'too_large' },
    ['wafer 방문이 너무 많습니다. 조회 기간을 줄이세요.'], 0],
] as const)('names each reason beside what can be done about it: %s', async (_name, state, words, retries) => {
  const changed = { ...answer('error'), message: 'chunk_version_changed' };
  load(async req => {
    if (req.endpoint === 'mcc.summary') return fixture(req);
    if (req.endpoint === 'mcc.waferVisits') return state.visits === 'ok' ? good(visitRows()) : answer(state.visits);
    const { from } = req.params as MccBarsParams;
    if (req.endpoint === 'mcc.bars') return state.bars && from === '2026-09-25T10:00:00' ? changed : fixture(req);
    const link = from === FROM ? state.links[0] : from === '2026-09-25T09:30:00' ? state.links[1] : 'ok';
    return link === 'ok' ? good(chunkLinks(from)) : link === 'changed' ? changed : answer(link);
  }, [EQ], { basis: 'wafer' });
  for (const text of words) {
    await wait(() => expect([...host.querySelectorAll('*')].filter(node => node.textContent?.trim() === text).length).toBeGreaterThan(0));
  }
  const buttons = (label: string) => [...host.querySelectorAll('button')].filter(node => node.textContent?.trim() === label);
  expect(buttons('다시 읽기')).toHaveLength(retries);
  expect(buttons('기간 요약 다시 읽기')).toHaveLength(state.bars ? 1 : 0);
});

it('propagates a cached link version change to another chunk menu while keeping Module active', async () => {
  const firstChunk = FROM;
  const secondChunk = '2026-09-25T10:00:00';
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (from === firstChunk) return { ...answer('error'), message: 'chunk_version_changed' };
      return good(chunkLinks(from));
    }
    return fixture(req);
  }, [EQ], { basis: 'wafer' });
  await wait(() => expect(Boolean(namedButton('기간 요약 다시 읽기'))).toBe(true));
  // Switch to module rows: firstChunk's version change remains cached in useWaferRows.
  await chooseRows('wafer', 'Module');
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  // Select the visible bar in secondChunk (10:00:00) whose own links were ready.
  key('End');
  key('Enter');
  pressBarHighlightMenu();
  await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
  expect(menuItemDisabled('wafer')?.disabled).toBe(true);
  expect(menuItemDisabled('wafer')?.item.textContent).toContain('일부 시간의 데이터가 바뀌었습니다.');
  expect(menuItemDisabled('Lot')?.disabled).toBe(true);
  expect(menuItemDisabled('Module VTM1')?.disabled).toBe(false);
  act(() => menuItem('Module VTM1 강조')?.click());
  expect(hasHighlight('Module VTM1')).toBe(true);
  expect(Boolean(namedButton('기간 요약 다시 읽기'))).toBe(true);
  expect(secondChunk).toBeTruthy();
});

it.each([...MCC_MODULE_BASES, 'wafer'] as const)('keeps Module highlight alive after wafer refusal on %s rows', async basis => {
  let deny: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (basis === 'wafer' ? from === '2026-09-25T09:30:00' : true) {
        return new Promise(resolve => { deny = () => resolve(answer('forbidden')); });
      }
      return good(chunkLinks(from));
    }
    return fixture(req);
  }, [EQ], { basis });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('End');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
  act(() => menuItem('Module VTM1 강조')?.click());
  expect(hasHighlight('Module VTM1')).toBe(true);
  if (basis !== 'wafer') {
    deny = undefined;
    act(() => plot()?.focus());
    key('ContextMenu');
  }
  await wait(() => expect(Boolean(deny)).toBe(true));
  await act(async () => deny?.());
  await wait(() => expect(host.textContent).toContain('wafer를 볼 권한 없음'));
  expect(hasHighlight('Module VTM1')).toBe(true);
  expect(Boolean(namedButton('다시 읽기'))).toBe(true);
  closeHighlightMenu();
  pressMcc('강조 지우기');
  expect(hasHighlight('Module VTM1')).toBe(false);
});

it('keeps an earlier wafer line across refusal and restores it with view steps in order on undo', async () => {
  let denyMenu: (() => void) | undefined;
  let recovered = false;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (recovered || from === FROM) return good(chunkLinks(from));
      return new Promise(resolve => { denyMenu = () => resolve(answer('forbidden')); });
    }
    return fixture(req);
  }, [EQ], { basis: 'module', to: '2026-09-25T09:40:00' });
  await wait(() => expect(drawn()).toBe(true));
  const t0 = timeReadout();
  moveView(0);
  const t1 = timeReadout();
  expect(t1).not.toBe(t0);
  act(() => plot()?.focus());
  key('Home');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
  act(() => menuItem('wafer W01 강조')?.click());
  expect(hasHighlight('wafer W01')).toBe(true);
  moveView(0);
  const t2 = timeReadout();
  expect(t2).not.toBe(t1);
  // Add Module highlight on top of wafer highlight.
  act(() => plot()?.focus());
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
  act(() => menuItem('Module VTM1 강조')?.click());
  expect(hasHighlight('Module VTM1')).toBe(true);
  // Refuse the pending 09:30 link read.
  await wait(() => expect(Boolean(denyMenu)).toBe(true));
  await act(async () => denyMenu?.());
  await wait(() => expect(host.textContent).toContain('wafer를 볼 권한 없음'));
  expect(hasHighlight('Module VTM1')).toBe(true);
  // Retry succeeds: wafer W01 is still in the list below Module VTM1.
  recovered = true;
  pressMcc('다시 읽기');
  await wait(() => expect(host.textContent).not.toContain('wafer를 볼 권한 없음'));
  expect(hasHighlight('Module VTM1')).toBe(true);
  // First Ctrl+Z undoes Module, revealing wafer W01 underneath.
  act(() => plot()?.focus());
  ctrlZFromFocus();
  expect(hasHighlight('Module VTM1')).toBe(false);
  expect(hasHighlight('wafer W01')).toBe(true);
  expect(timeReadout()).toBe(t2);
  // Next Ctrl+Z undoes second zoom.
  ctrlZFromFocus();
  expect(timeReadout()).toBe(t1);
  // Next Ctrl+Z undoes adding wafer W01.
  ctrlZFromFocus();
  expect(hasHighlight('wafer W01')).toBe(false);
  expect(timeReadout()).toBe(t1);
  // Next Ctrl+Z undoes first zoom.
  ctrlZFromFocus();
  expect(timeReadout()).toBe(t0);
});

it('keeps Module underneath when wafer is refused and undoes both before zoom', async () => {
  let denySecond: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (from === FROM) return good(chunkLinks(from));
      if (from !== '2026-09-25T09:30:00') return good(chunkLinks(from));
      return new Promise(resolve => { denySecond = () => resolve(answer('forbidden')); });
    }
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  const t0 = timeReadout();
  moveView(0);
  const t1 = timeReadout();
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
  act(() => menuItem('Module VTM1 강조')?.click());
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
  act(() => menuItem('wafer W01 강조')?.click());
  await wait(() => expect(Boolean(denySecond)).toBe(true));
  await act(async () => denySecond?.());
  await wait(() => expect(hasHighlight('wafer W01')).toBe(false));
  expect(contains('span', 'wafer 강조 · wafer를 볼 권한 없음')).toBe(true);
  expect(timeReadout()).toBe(t1);
  // Ctrl+Z undoes wafer W01 (revealing Module VTM1), then Module VTM1, then zoom back to t0.
  act(() => plot()?.focus());
  ctrlZFromFocus();
  expect(hasHighlight('Module VTM1')).toBe(true);
  expect(timeReadout()).toBe(t1);
  ctrlZFromFocus();
  expect(hasHighlight('Module VTM1')).toBe(false);
  expect(timeReadout()).toBe(t1);
  ctrlZFromFocus();
  expect(timeReadout()).toBe(t0);
});

it.each(['none', 'module', 'wafer'].flatMap(initial =>
  (['forbidden', 'changed'] as const).map(outcome => ({ initial, outcome })),
))('blocks menus on $outcome bars and keeps lines on changed starting from $initial', async ({ initial, outcome }) => {
  let failBars: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') return good(chunkLinks((req.params as MccBarsParams).from));
    if (req.endpoint === 'mcc.bars' && (req.params as MccBarsParams).from === '2026-09-25T09:30:00') {
      return new Promise(resolve => {
        failBars = () => resolve(outcome === 'changed'
          ? { ...answer('error'), message: 'chunk_version_changed' } : answer('forbidden'));
      });
    }
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  await wait(() => expect(Boolean(failBars)).toBe(true));
  act(() => plot()?.focus());
  key('End');
  key('Enter');
  if (initial !== 'none') {
    const label = initial === 'module' ? 'Module VTM1' : 'wafer W01';
    pressBarHighlightMenu();
    await wait(() => expect(Boolean(menuItem(`${label} 강조`))).toBe(true));
    act(() => menuItem(`${label} 강조`)?.click());
    expect(hasHighlight(label)).toBe(true);
  }
  await act(async () => failBars?.());
  if (outcome === 'forbidden') {
    await wait(() => expect(plot()).toBeNull());
  } else {
    await wait(() => expect(Boolean(namedButton('기간 요약 다시 읽기'))).toBe(true));
    expect(hasHighlight('Module VTM1')).toBe(initial === 'module');
    expect(hasHighlight('wafer W01')).toBe(initial === 'wafer');
    pressBarHighlightMenu();
    expect(document.querySelector('[role="menu"]')).toBeNull();
  }
});

it.each(['none', 'module', 'wafer'] as const)('keeps highlight and menu alive when lot comparison is refused (%s)', async initial => {
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') return good(chunkLinks((req.params as MccBarsParams).from));
    if (req.endpoint === 'mcc.lotVisits') return answer('forbidden');
    return fixture(req);
  }, [EQ], { basis: 'module', to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  if (initial !== 'none') {
    const label = initial === 'module' ? 'Module VTM1' : 'wafer W01';
    pressBarHighlightMenu();
    await wait(() => expect(Boolean(menuItem(`${label} 강조`))).toBe(true));
    act(() => menuItem(`${label} 강조`)?.click());
    expect(hasHighlight(label)).toBe(true);
  }
  await openComparePanel();
  await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));
  if (initial === 'module') expect(hasHighlight('Module VTM1')).toBe(true);
  if (initial === 'wafer') expect(hasHighlight('wafer W01')).toBe(true);
  pressBarHighlightMenu();
  await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
  expect(menuItemDisabled('Module VTM1')?.disabled).toBe(false);
  expect(menuItemDisabled('wafer W01')?.disabled).toBe(false);
  closeHighlightMenu();
});

it('returns focus to the plot when Ctrl+Z removes a focused Retry button so a second Ctrl+Z undoes Module', async () => {
  let failSecond: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (from === '2026-09-25T09:30:00') return new Promise(resolve => { failSecond = () => resolve(answer('error')); });
      return good(chunkLinks(from));
    }
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
  act(() => menuItem('Module VTM1 강조')?.click());
  expect(hasHighlight('Module VTM1')).toBe(true);
  act(() => plot()?.focus());
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Lot L01 강조'))).toBe(true));
  act(() => menuItem('Lot L01 강조')?.click());
  await wait(() => expect(Boolean(failSecond)).toBe(true));
  await act(async () => failSecond?.());
  await wait(() => expect(Boolean(namedButton('다시 읽기'))).toBe(true));
  const retry = namedButton('다시 읽기');
  act(() => retry?.focus());
  expect(document.activeElement === retry).toBe(true);
  ctrlZFromFocus();
  expect(hasHighlight('Module VTM1')).toBe(true);
  expect(document.activeElement === plot()).toBe(true);
  ctrlZFromFocus();
  expect(hasHighlight('Module VTM1')).toBe(false);
});

it('returns focus to the plot when ◀ or ▶ becomes disabled at the first or last highlighted bar', async () => {
  load(async req => {
    if (req.endpoint === 'mcc.summary') return fixture(req);
    if (req.endpoint !== 'mcc.bars') return answer('empty');
    const origin = wallClockEpochMs(FROM)!;
    return good(packColumnarRows([1, 2].map(index => ({
      ...moduleInfo, type: 'bar', id: `bar-${index}`, start: origin + 330_000 + index * 1000, end: origin + 330_000 + index * 1000 + 900,
    } satisfies MccBarRow)), { dictionary: MCC_BARS_DICTIONARY }));
  }, [EQ], { to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  chooseHighlight('Module VTM1 강조');
  await wait(() => expect(namedButton('다음 강조 막대')?.disabled).toBe(false));
  const next = namedButton('다음 강조 막대');
  act(() => { next?.focus(); next?.click(); });
  expect(namedButton('다음 강조 막대')?.disabled).toBe(true);
  expect(document.activeElement === plot()).toBe(true);
  const prev = namedButton('이전 강조 막대');
  expect(prev?.disabled).toBe(false);
  act(() => { prev?.focus(); prev?.click(); });
  expect(namedButton('이전 강조 막대')?.disabled).toBe(true);
  expect(document.activeElement === plot()).toBe(true);
  ctrlZFromFocus();
  expect(hasHighlight('Module VTM1')).toBe(false);
});

it('returns focus to the plot when a focused Retry button disappears after succeeding', async () => {
  let failSecond: (() => void) | undefined;
  let recovered = false;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (recovered || from !== '2026-09-25T09:30:00') return good(chunkLinks(from));
      return new Promise(resolve => { failSecond = () => resolve(answer('error')); });
    }
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Lot L01 강조'))).toBe(true));
  act(() => menuItem('Lot L01 강조')?.click());
  await wait(() => expect(Boolean(failSecond)).toBe(true));
  await act(async () => failSecond?.());
  await wait(() => expect(Boolean(namedButton('다시 읽기'))).toBe(true));
  recovered = true;
  const retry = namedButton('다시 읽기');
  act(() => { retry?.focus(); retry?.click(); });
  await wait(() => expect(namedButton('다시 읽기')).toBeUndefined());
  expect(document.activeElement === plot()).toBe(true);
});

it.each(['forbidden', 'changed'] as const)('keeps focus on Remove when %s keeps the highlight line alive', async outcome => {
  let failSecond: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (from !== '2026-09-25T09:30:00') return good(chunkLinks(from));
      return new Promise(resolve => {
        failSecond = () => resolve(outcome === 'changed'
          ? { ...answer('error'), message: 'chunk_version_changed' } : answer('forbidden'));
      });
    }
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
  act(() => menuItem('wafer W01 강조')?.click());
  await wait(() => expect(Boolean(failSecond)).toBe(true));
  const remove = namedButton('강조 지우기');
  act(() => remove?.focus());
  expect(document.activeElement === remove).toBe(true);
  await act(async () => failSecond?.());
  if (outcome === 'forbidden') {
    await wait(() => expect(hasHighlight('wafer W01')).toBe(false));
    expect(contains('span', 'wafer 강조 · wafer를 볼 권한 없음')).toBe(true);
  } else {
    await wait(() => expect(contains('[role="status"]', '일부를 읽지 못함')).toBe(true));
    expect(hasHighlight('wafer W01')).toBe(true);
  }
  expect(document.activeElement === namedButton('강조 지우기')).toBe(true);
});

it('keeps focus in another panel when wafer refusal ends a highlight', async () => {
  let failSecond: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (from !== '2026-09-25T09:30:00') return good(chunkLinks(from));
      return new Promise(resolve => { failSecond = () => resolve(answer('forbidden')); });
    }
    if (req.endpoint === 'mcc.lotVisits') return good(visitRows());
    if (req.endpoint === 'mcc.visitMotions') return answer('empty');
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  pressBarHighlightMenu();
  await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
  act(() => menuItem('wafer W01 강조')?.click());
  await wait(() => expect(Boolean(failSecond)).toBe(true));
  await openComparePanel();
  await wait(() => expect(Boolean(namedButton('wafer / Lot 비교 최대화'))).toBe(true));
  const compareButton = namedButton('wafer / Lot 비교 최대화');
  act(() => compareButton?.focus());
  expect(document.activeElement === compareButton).toBe(true);
  await act(async () => failSecond?.());
  await wait(() => expect(hasHighlight('wafer W01')).toBe(false));
  expect(document.activeElement === compareButton).toBe(true);
});

it('asks a refused Lot comparison again from its own Retry only, not from the timeline Retry', async () => {
  let lotReads = 0;
  let refuseLinks = true;
  let chosenWindow: string | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      chosenWindow ??= from;
      return from !== chosenWindow && refuseLinks ? answer('forbidden') : good(chunkLinks(from));
    }
    if (req.endpoint === 'mcc.lotVisits') { lotReads++; return answer('forbidden'); }
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  await openComparePanel();
  await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));
  const refusedReads = lotReads;
  expect(refusedReads).toBeGreaterThan(0);
  const retries = () => [...host.querySelectorAll('button')].filter(button => button.textContent === '다시 읽기');
  const ofTimeline = () => retries().find(button => !button.closest('[role="alert"]'));
  const ofComparison = () => retries().find(button => button.closest('[role="alert"]'));

  // The highlight menu of a bar in another window meets the refused links.
  act(() => plot()?.focus());
  key('Home');
  // The view moves to the start over some frames; the arrow then takes a bar of that window.
  for (let frame = 0; frame < 30; frame++) await act(async () => { vi.advanceTimersToNextFrame(); });
  key('ArrowLeft');
  key('ContextMenu');
  await wait(() => expect(Boolean(ofTimeline())).toBe(true));
  closeHighlightMenu();
  refuseLinks = false;
  await act(async () => ofTimeline()?.click());
  await wait(() => expect(ofTimeline()).toBeUndefined());
  expect(lotReads).toBe(refusedReads);
  expect(Boolean(ofComparison())).toBe(true);

  await act(async () => ofComparison()?.click());
  await wait(() => expect(lotReads).toBeGreaterThan(refusedReads));
});

it('restarts a refused comparison from the chosen bar while the window of a closed highlight menu stays refused', async () => {
  let lotAllowed = false;
  let chosenWindow: string | undefined;
  const reads: string[] = [];
  const lateRefusals: Array<() => void> = [];
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      chosenWindow ??= from;
      if (from === chosenWindow) return good(chunkLinks(from));
      return lotAllowed ? new Promise(resolve => { lateRefusals.push(() => resolve(answer('forbidden'))); }) : answer('forbidden');
    }
    reads.push(req.endpoint);
    if (req.endpoint === 'mcc.lotVisits') return lotAllowed ? good(visitRows()) : answer('forbidden');
    if (req.endpoint === 'mcc.visitMotions') return answer('empty');
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  await openComparePanel();
  await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));
  act(() => plot()?.focus());
  key('Home');
  for (let frame = 0; frame < 30; frame++) await act(async () => { vi.advanceTimersToNextFrame(); });
  key('ArrowLeft');
  key('ContextMenu');
  await wait(() => expect(host.textContent).toContain('wafer를 볼 권한 없음'));
  closeHighlightMenu();

  lotAllowed = true;
  reads.length = 0;
  const comparisonRetry = [...host.querySelectorAll('button')]
    .find(button => button.textContent === '다시 읽기' && button.closest('[role="alert"]'));
  await act(async () => comparisonRetry?.click());
  await wait(() => expect(host.textContent).not.toContain('비교 데이터를 볼 권한이 없습니다.'));
  await wait(() => expect(reads).toEqual(expect.arrayContaining(['mcc.lotVisits', 'mcc.visitMotions'])));
  // A refusal of the menu's window that still arrives belongs to a question nobody asks any more.
  await act(async () => lateRefusals.forEach(refuse => refuse()));
  expect(host.textContent).not.toContain('비교 데이터를 볼 권한이 없습니다.');
  expect(host.textContent).not.toContain('wafer를 볼 권한 없음');
});

it('C15: offers summary refresh in comparison-only refusal after chunk_version_changed and asks each wanted window once per retry', async () => {
  let version = 'v1';
  let linksMode: 'forbid' | 'changed' | 'ok' = 'forbid';
  const linkReads: string[] = [];
  let summaryReads = 0;
  load(async req => {
    if (req.endpoint === 'mcc.summary') {
      summaryReads++;
      const res = fixture(req);
      const data = Array.isArray(res.data)
        ? (res.data as MccSummaryRow[]).map(row => ({ ...row, version }))
        : res.data;
      return { ...res, data };
    }
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      linkReads.push(`${from}@${(req.params as MccBarsParams).version}`);
      if (linksMode === 'forbid') return answer('forbidden');
      if (linksMode === 'changed') return { ...answer('error'), message: 'chunk_version_changed' };
      return good(chunkLinks(from));
    }
    if (req.endpoint === 'mcc.lotVisits') return good(visitRows());
    if (req.endpoint === 'mcc.visitMotions') return answer('empty');
    return fixture(req);
  }, [EQ], { basis: 'module', to: SHORT_TO });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  await openComparePanel();
  await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));

  // Retry returns chunk_version_changed: must issue exactly ONE link request, and offer «기간 요약 다시 읽기» the ordinary way in comparison.
  linksMode = 'changed';
  linkReads.length = 0;
  const alertBox = () => host.querySelector('[role="alert"]');
  const retryBtn = () => [...(alertBox()?.querySelectorAll('button') ?? [])].find(b => b.textContent === '다시 읽기');
  await act(async () => retryBtn()?.click());
  await wait(() => expect(Boolean(namedButton('기간 요약 다시 읽기'))).toBe(true));
  expect(host.textContent).toContain('일부 시간의 데이터가 바뀌었습니다.');
  expect(host.textContent).not.toContain('비교 데이터를 볼 권한이 없습니다.');
  expect(linkReads).toHaveLength(1);

  // Clicking «기간 요약 다시 읽기» reloads summary and recovers comparison.
  version = 'v2';
  linksMode = 'ok';
  const summariesBefore = summaryReads;
  await act(async () => namedButton('기간 요약 다시 읽기')?.click());
  await wait(() => expect(summaryReads).toBeGreaterThan(summariesBefore));
  await wait(() => expect(host.textContent).toContain('W01'));
});

it('C1: never shows a retained pre-refusal menu window until asked and answered again, asks nothing before Retry, and asks once on Retry', async () => {
  const latest = '2026-09-25T10:00:00', oldest = '2026-09-25T09:00:00';
  let oldestMode: 'forbid' | 'ok' = 'forbid';
  let latestMode: 'ok' | 'hold' = 'ok';
  let resolveLatest: (() => void) | undefined;
  const linkRequests: string[] = [];
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      linkRequests.push(from);
      if (from === oldest) return oldestMode === 'forbid' ? answer('forbidden') : good(chunkLinks(from));
      if (from === latest && latestMode === 'hold') {
        return new Promise(resolve => { resolveLatest = () => resolve(good(chunkLinks(from))); });
      }
      return good(chunkLinks(from));
    }
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));

  // Open latest (10:00) bar menu -> completes with W01, then close it.
  act(() => plot()?.focus());
  key('End');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
  closeHighlightMenu();

  // Move to oldest (09:00) bar menu -> refused, then close it.
  act(() => plot()?.focus());
  key('Home');
  for (let frame = 0; frame < 30; frame++) await act(async () => { vi.advanceTimersToNextFrame(); });
  key('ArrowLeft');
  key('ContextMenu');
  await wait(() => expect(host.textContent).toContain('wafer를 볼 권한 없음'));
  closeHighlightMenu();

  // Between refusal and Retry, nothing is asked even if we wait frames.
  linkRequests.length = 0;
  await act(async () => { vi.advanceTimersToNextFrame(); });
  expect(linkRequests).toEqual([]);

  // Retry: oldest is allowed; latest is NOT wanted while its menu is closed, so only 1 request (first window / notice window) is issued, ONCE.
  oldestMode = 'ok';
  latestMode = 'hold';
  await act(async () => namedButton('다시 읽기')?.click());
  await wait(() => expect(host.textContent).not.toContain('wafer를 볼 권한 없음'));
  expect(linkRequests).toEqual([oldest]);

  // Now reopen latest (10:00) bar menu: its pre-refusal data MUST NOT show until asked and answered in the new epoch!
  act(() => plot()?.focus());
  key('End');
  for (let frame = 0; frame < 30; frame++) await act(async () => { vi.advanceTimersToNextFrame(); });
  key('ContextMenu');
  await wait(() => expect(Boolean(resolveLatest)).toBe(true));
  expect(menuItem('wafer W01 강조')).toBeUndefined();
  expect(menuItemDisabled('wafer')?.item.textContent).toContain('wafer 연결 읽는 중');

  // Once the new-epoch answer arrives, W01 appears.
  await act(async () => resolveLatest?.());
  await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
  closeHighlightMenu();
});

it('C1: ignores an old-epoch link answer arriving late after refusal and Retry', async () => {
  const middle = '2026-09-25T09:30:00', latest = '2026-09-25T10:00:00';
  let phase: 'initial' | 'retry' = 'initial';
  let refuseMiddle: (() => void) | undefined;
  let resolveOldLatest: (() => void) | undefined;
  const retryResolvers: Array<() => void> = [];
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (phase === 'initial') {
        if (from === middle) return new Promise(resolve => { refuseMiddle = () => resolve(answer('forbidden')); });
        if (from === latest) return new Promise(resolve => { resolveOldLatest = () => resolve(good(chunkLinks(from))); });
        return good(chunkLinks(from));
      }
      return new Promise(resolve => { retryResolvers.push(() => resolve(good(chunkLinks(from)))); });
    }
    return fixture(req);
  }, [EQ], { basis: 'wafer' });
  await wait(() => expect(Boolean(refuseMiddle && resolveOldLatest)).toBe(true));

  // Refuse 09:30 while 10:00 is still pending.
  await act(async () => refuseMiddle?.());
  await wait(() => expect(host.textContent).toContain('wafer를 볼 권한 없음'));

  // Press Retry (new Kernel epoch), then deliver the OLD 10:00 answer -> ignored! 10:00 links must stay loading.
  phase = 'retry';
  await act(async () => namedButton('다시 읽기')?.click());
  await wait(() => expect(retryResolvers.length).toBeGreaterThan(0));
  await act(async () => resolveOldLatest?.());
  await act(async () => { vi.advanceTimersToNextFrame(); });
  expect(plot()?.textContent).toContain('읽는 중');
  act(() => plot()?.focus());
  key('End');
  key('ContextMenu');
  expect(menuItem('wafer W01 강조')).toBeUndefined();
  closeHighlightMenu();

  // Delivering new-epoch answers completes wafer links and stops loading.
  await act(async () => { retryResolvers.splice(0).forEach(resolve => resolve()); });
  await wait(() => expect(plot()?.textContent).not.toContain('읽는 중'));
});

it('retries a refused Lot without asking again for the failed windows of an active wafer highlight', async () => {
  let recovered = false;
  let chosenWindow: string | undefined;
  const reads: string[] = [];
  load(async req => {
    reads.push(req.endpoint);
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      chosenWindow ??= from;
      return from === chosenWindow ? good(chunkLinks(from)) : answer(recovered ? 'forbidden' : 'error');
    }
    if (req.endpoint === 'mcc.lotVisits') return recovered ? good(visitRows()) : answer('forbidden');
    if (req.endpoint === 'mcc.visitMotions') return answer('empty');
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  pressBarHighlightMenu();
  await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
  act(() => menuItem('wafer W01 강조')?.click());
  await wait(() => expect(Boolean(namedButton('다시 읽기'))).toBe(true));
  await openComparePanel();
  await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));

  recovered = true;
  reads.length = 0;
  const comparisonRetry = [...host.querySelectorAll('button')]
    .find(button => button.textContent === '다시 읽기' && button.closest('[role="alert"]'));
  await act(async () => comparisonRetry?.click());
  await wait(() => expect(reads).toEqual(expect.arrayContaining(['mcc.lotVisits', 'mcc.visitMotions'])));
  expect(reads).not.toContain('mcc.waferLinks');
  expect(hasHighlight('wafer W01')).toBe(true);
  expect(host.textContent).not.toContain('비교 데이터를 볼 권한이 없습니다.');
});

it('leaves focus alone when the person left the highlight line before a refusal hid it', async () => {
  let failSecond: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (from !== '2026-09-25T09:30:00') return good(chunkLinks(from));
      return new Promise(resolve => { failSecond = () => resolve(answer('forbidden')); });
    }
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
  act(() => menuItem('wafer W01 강조')?.click());
  await wait(() => expect(Boolean(failSecond)).toBe(true));
  const remove = namedButton('강조 지우기');
  act(() => remove?.focus());
  // A press on a place that takes no focus.
  act(() => remove?.blur());
  expect(document.activeElement === document.body).toBe(true);
  await act(async () => failSecond?.());
  await wait(() => expect(hasHighlight('wafer W01')).toBe(false));
  expect(document.activeElement === plot()).toBe(false);
});

it.each(['wafer', 'module'] as const)('after a link refusal walks a Module highlight only where the rows still place its bars (%s)', async basis => {
  let deny: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (basis === 'wafer' && from !== '2026-09-25T09:30:00') return good(chunkLinks(from));
      return new Promise(resolve => { deny = () => resolve(answer('forbidden')); });
    }
    return fixture(req);
  }, [EQ], { basis });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('Home');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
  act(() => menuItem('Module VTM1 강조')?.click());
  const walks = () => ['이전 강조 막대', '다음 강조 막대'].map(name => namedButton(name)?.disabled);
  expect(walks()).toContain(false);
  if (basis === 'module') {
    // Module rows read links only for an open menu.
    deny = undefined;
    act(() => plot()?.focus());
    key('ContextMenu');
  }
  await wait(() => expect(Boolean(deny)).toBe(true));
  await act(async () => deny?.());
  await wait(() => expect(host.textContent).toContain('wafer를 볼 권한 없음'));
  closeHighlightMenu();
  expect(hasHighlight('Module VTM1')).toBe(true);
  if (basis === 'wafer') expect(walks()).toEqual([true, true]);
  else expect(walks()).toContain(false);
});

it.each(['mcc.waferLinks', 'mcc.waferVisits'] as const)('reads again when the highlight menu opens again after %s failed', async endpoint => {
  let failing = true;
  load(async req => {
    if (req.endpoint === endpoint && failing) return answer('error');
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') return good(chunkLinks((req.params as MccBarsParams).from));
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  const expectedReason = endpoint === 'mcc.waferVisits' ? 'wafer 방문 목록을 읽지 못했습니다.' : 'wafer 연결을 읽지 못함';
  await wait(() => expect(menuItemDisabled('wafer')?.item.textContent).toContain(expectedReason));
  closeHighlightMenu();

  failing = false;
  act(() => plot()?.focus());
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('wafer W01 강조'))).toBe(true));
});

it('walks past a window whose bars the wafer rows cannot place', async () => {
  const lost = '2026-09-25T09:30:00';
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      return from === lost ? answer('error') : good(chunkLinks(from));
    }
    return fixture(req);
  }, [EQ], { basis: 'wafer' });
  await wait(() => expect(drawn()).toBe(true));
  await wait(() => expect(Boolean(namedButton('다시 읽기'))).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(Boolean(menuItem('Module VTM1 강조'))).toBe(true));
  act(() => menuItem('Module VTM1 강조')?.click());
  const line = () => namedButton('다음 강조 막대')?.previousElementSibling?.textContent;
  await wait(() => expect(line()).toBe('3/3'));
  // The second of the three bars lies in the lost window: it has no place, and the walk goes over it both ways.
  pressMcc('이전 강조 막대');
  await wait(() => expect(line()).toBe('1/3'));
  expect(namedButton('이전 강조 막대')?.disabled).toBe(true);
  pressMcc('다음 강조 막대');
  await wait(() => expect(line()).toBe('3/3'));
  expect(namedButton('다음 강조 막대')?.disabled).toBe(true);
});

// What the comparison's Retry owes the person: the bar chosen since is read again in one press, whatever its window last answered,
// and no other window is asked again.
it.each(([['error', 'module'], ['error', 'wafer'], ['unknown visit', 'module'], ['unknown visit', 'wafer']] as const))(
  'restarts a refused comparison in one press from a bar whose window answered %s (%s rows)', async (answered, rows) => {
    const latest = '2026-09-25T10:00:00', middle = '2026-09-25T09:30:00', oldest = '2026-09-25T09:00:00';
    let recovered = false;
    const reads: string[] = [];
    load(async req => {
      const from = (req.params as MccBarsParams).from;
      reads.push(req.endpoint === 'mcc.waferLinks' ? `links ${from}` : req.endpoint);
      if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
      if (req.endpoint === 'mcc.waferLinks') {
        if (from === oldest) return answer('error');
        if (from === latest || recovered) return good(chunkLinks(from));
        return answered === 'error' ? answer('error') : good(packColumnarRows([
          { barId: `${EQ}/${from}`, state: 'wafer', visitId: 'v9' },
        ], { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
      }
      if (req.endpoint === 'mcc.lotVisits') return recovered ? good(visitRows()) : answer('forbidden');
      if (req.endpoint === 'mcc.visitMotions') return answer('empty');
      return fixture(req);
    }, [EQ], { basis: 'wafer' });
    await wait(() => expect(drawn()).toBe(true));
    await wait(() => expect(reads.filter(read => read.startsWith('links'))).toHaveLength(3));
    await chooseRows('wafer', 'Module');
    act(() => plot()?.focus());
    key('ArrowRight'); key('Enter');
    await openComparePanel();
    await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));
    act(() => plot()?.focus());
    key('ArrowLeft'); key('Enter');
    if (rows === 'wafer') await chooseRows('Module', 'wafer');

    recovered = true;
    reads.length = 0;
    const comparisonRetry = [...host.querySelectorAll('button')]
      .find(button => button.textContent === '다시 읽기' && button.closest('[role="alert"]'));
    await act(async () => comparisonRetry?.click());
    await wait(() => expect(reads).toEqual(expect.arrayContaining([`links ${middle}`, 'mcc.lotVisits', 'mcc.visitMotions'])));
    expect(reads).not.toContain(`links ${oldest}`);
    expect(host.textContent).not.toContain('비교 데이터를 볼 권한이 없습니다.');
  },
);

it('restarts a refused comparison when the chosen window fails just before the press', async () => {
  const middle = '2026-09-25T09:30:00';
  let failMiddle: (() => void) | undefined;
  let recovered = false;
  const reads: string[] = [];
  load(async req => {
    reads.push(req.endpoint);
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      return from === middle && !recovered ? new Promise(resolve => { failMiddle = () => resolve(answer('error')); }) : good(chunkLinks(from));
    }
    if (req.endpoint === 'mcc.lotVisits') return recovered ? good(visitRows()) : answer('forbidden');
    if (req.endpoint === 'mcc.visitMotions') return answer('empty');
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight'); key('Enter');
  await openComparePanel();
  await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));
  act(() => plot()?.focus());
  key('ArrowLeft'); key('Enter');
  await chooseRows('Module', 'wafer');
  await wait(() => expect(Boolean(failMiddle)).toBe(true));

  recovered = true;
  reads.length = 0;
  // The failure has arrived, but the screen has not drawn it yet.
  await act(async () => { failMiddle?.(); await Promise.resolve(); await Promise.resolve(); });
  const comparisonRetry = [...host.querySelectorAll('button')]
    .find(button => button.textContent === '다시 읽기' && button.closest('[role="alert"]'));
  await act(async () => comparisonRetry?.click());
  await wait(() => expect(reads).toEqual(expect.arrayContaining(['mcc.waferLinks', 'mcc.lotVisits', 'mcc.visitMotions'])));
});

it('does not resend a final link failure that arrives just before the comparison retry press', async () => {
  const middle = '2026-09-25T09:30:00';
  let failMiddle: (() => void) | undefined;
  let recovered = false;
  const reads: string[] = [];
  load(async req => {
    reads.push(req.endpoint);
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      return from === middle && !recovered
        ? new Promise(resolve => { failMiddle = () => resolve({ ...answer('error'), recovery: { retryable: false } }); })
        : good(chunkLinks(from));
    }
    if (req.endpoint === 'mcc.lotVisits') return recovered ? good(visitRows()) : answer('forbidden');
    if (req.endpoint === 'mcc.visitMotions') return answer('empty');
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight'); key('Enter');
  await openComparePanel();
  await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));
  act(() => plot()?.focus());
  key('ArrowLeft'); key('Enter');
  await chooseRows('Module', 'wafer');
  await wait(() => expect(Boolean(failMiddle)).toBe(true));

  recovered = true;
  reads.length = 0;
  // The final failure has arrived in the store, before the screen paints it.
  await act(async () => { failMiddle?.(); await Promise.resolve(); await Promise.resolve(); });
  const comparisonRetry = [...host.querySelectorAll('button')]
    .find(button => button.textContent === '다시 읽기' && button.closest('[role="alert"]'));
  await act(async () => comparisonRetry?.click());
  await wait(() => expect(host.textContent).toContain('wafer 연결을 읽지 못했습니다.'));
  expect(reads).not.toContain('mcc.waferLinks');
});

it('shows the bar menu link failure at once when links fail while visits are still reading', async () => {
  let resolveVisits: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return new Promise(resolve => { resolveVisits = () => resolve(good(visitRows())); });
    if (req.endpoint === 'mcc.waferLinks') return answer('error');
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(menuItemDisabled('wafer')?.item.textContent).toContain('wafer 연결을 읽지 못함'));
  expect(menuItemDisabled('wafer')?.item.textContent).not.toContain('읽는 중');
  expect(Boolean(resolveVisits)).toBe(true);
});

it('shows the bar menu failure at once when the visit list fails while links are still reading', async () => {
  let linksHeld = false;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return answer('error');
    if (req.endpoint === 'mcc.waferLinks') { linksHeld = true; return new Promise(() => {}); }
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  key('ContextMenu');
  await wait(() => expect(menuItemDisabled('wafer')?.item.textContent).toContain('wafer 방문 목록을 읽지 못했습니다.'));
  expect(linksHeld).toBe(true);
});

it('does not read a window over the size limit again when the highlight menu opens again', async () => {
  let requests = 0;
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') { requests++; return answer('too_large'); }
    return fixture(req);
  }, [EQ], { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));
  act(() => plot()?.focus());
  key('ArrowRight');
  for (let opened = 0; opened < 2; opened++) {
    act(() => plot()?.focus());
    key('ContextMenu');
    await wait(() => expect(menuItemDisabled('wafer')?.item.textContent).toContain('조회 기간을 줄이세요'));
    closeHighlightMenu();
  }
  expect(requests).toBe(1);
});
