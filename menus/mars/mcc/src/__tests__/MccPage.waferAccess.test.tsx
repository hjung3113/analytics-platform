// @vitest-environment jsdom
import { act, Profiler, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CircleGauge } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines } from '@ap/components';
import { groupId, packColumnarRows, spaceId, wallClockEpochMs, type MenuQueryResponse, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useMenuQuery } from '@ap/kernel';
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
const SCOPE_A = 'MEM';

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
const pmProcess = { moduleId: 'target', moduleName: 'PM1', moduleType: 'PM', motion: 'Work', fromId: null, toId: null };

function fixture(req: Parameters<PlatformAdapter['menuQuery']>[0], version = 'v1') {
  const from = String(req.context.from), to = String(req.context.to);
  const chunks = splitMccChunks(wallClockEpochMs(from)!, wallClockEpochMs(to)!);
  if (req.endpoint === 'mcc.summary') {
    return good(chunks.flatMap<MccSummaryRow>(chunk => {
      const stamp = { from: chunk.from, to: chunk.to, version };
      return [
        { ...stamp, ...vtmTransfer, started: 1, busyMs: 4000 },
        { ...stamp, ...pmProcess, started: 1, busyMs: 4000 },
        { ...stamp, moduleId: 'source', moduleName: 'LL1', moduleType: 'LL', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 },
      ];
    }));
  }
  const chunk = chunks.find(part => part.from === (req.params as MccBarsParams).from)!;
  const base = chunk.toMs - 5 * 60_000;
  const bars: MccBarRow[] = [
    { ...vtmTransfer, type: 'bar', id: `${req.context.selection?.[0]}/${chunk.from}/shared`, start: base, end: base + 60_000 },
    { ...pmProcess, type: 'bar', id: `${req.context.selection?.[0]}/${chunk.from}/other`, start: base + 70_000, end: base + 130_000 },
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
    { barId: `${EQ}/${from}/other`, state: 'none', visitId: null },
    { barId: `${EQ}/${from}/shared`, state: 'wafer', visitId: 'v1' },
  ], { dictionary: MCC_WAFER_LINKS_DICTIONARY });
}

let root: Root;
let host: HTMLDivElement;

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
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({}, {
    get: (_, key) => key === 'measureText' ? (value: string) => ({ width: value.length * 6 })
      : key === 'getImageData' ? () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) }) : () => {},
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

function loadStrict(
  menuQuery: PlatformAdapter['menuQuery'],
  extras: { to?: string; basis?: string; reload?: boolean; onRender?: () => void } = {},
) {
  const params = new URLSearchParams({ v: '1', scopeId: SCOPE_A, from: FROM, to: extras.to ?? SHORT_TO });
  params.append('selectedEquipmentIds', EQ);
  if (extras.basis) params.set('basis', extras.basis);
  window.history.replaceState(null, '', `/mars/mcc?${params}`);
  const adapter = testAdapter({ menuQuery, session: () => session });
  const page = extras.onRender
    ? <Profiler id="mcc" onRender={extras.onRender}><MccPage /></Profiler>
    : <MccPage />;
  act(() => root.render(
    <StrictMode>
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          {extras.reload && <SummaryReload />}
          {page}
        </PlatformProvider>
      </I18nProvider>
    </StrictMode>,
  ));
}

async function wait(check: () => void) {
  const deadline = performance.now() + 2_000;
  for (;;) {
    await act(async () => { vi.advanceTimersToNextFrame(); });
    try { check(); return; } catch (error) { if (performance.now() >= deadline) throw error; }
  }
}

const plot = () => host.querySelector<HTMLElement>('section[role="region"][tabindex="0"][aria-label="Motion 시간선"]');
const drawn = () => Number(plot()?.querySelector<HTMLCanvasElement>('canvas[role="img"]')?.getAttribute('width')) > 0;
const key = (value: string) => { act(() => { plot()?.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })); }); };
const namedButton = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === name);
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(i => i.textContent === label);
const closeMenu = () => { act(() => { document.querySelector('[role="menu"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); };
const legendEntries = () => [...(plot()?.querySelectorAll<HTMLElement>('[data-legend-sample="rect"]') ?? [])]
  .map(sample => sample.parentElement?.textContent?.trim() ?? '');

async function openComparePanel() {
  act(() => namedButton('패널 추가')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  const compareItem = () => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
    .find(item => item.textContent?.trim() === 'wafer / Lot 비교');
  await wait(() => expect(compareItem() !== undefined).toBe(true));
  act(() => compareItem()?.click());
}

async function addHighlightInWindow(name: string) {
  const trigger = host.querySelector<HTMLButtonElement>('button[data-highlight-trigger]');
  if (!host.querySelector('[data-floating-window]')) {
    act(() => trigger?.click());
    await wait(() => expect(host.querySelector('[data-floating-window]') !== null).toBe(true));
  }
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).not.toContain('방문 목록 읽는 중'));
  const input = host.querySelector<HTMLInputElement>('[data-floating-window] input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => { setter?.call(input, name); input.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  act(() => { setter?.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })); });
}

it('StrictMode: a second Retry asks only for the links that failed and keeps waiting for the visits already asked', async () => {
  type Deferred = (res: MenuQueryResponse<unknown>) => void;
  let visitsCount = 0;
  let linksCount = 0;
  const heldVisits: Deferred[] = [];

  loadStrict(async req => {
    if (req.endpoint === 'mcc.waferVisits') {
      visitsCount++;
      if (visitsCount === 1) return good(visitRows());
      return new Promise(resolve => { heldVisits.push(resolve); });
    }
    if (req.endpoint === 'mcc.waferLinks') {
      linksCount++;
      if (linksCount === 1) return answer('forbidden');
      if (linksCount === 2) return answer('error');
      return good(chunkLinks((req.params as MccBarsParams).from));
    }
    if (req.endpoint === 'mcc.lotVisits') return good(visitRows());
    if (req.endpoint === 'mcc.visitMotions') return answer('empty');
    return fixture(req);
  }, { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));

  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  await openComparePanel();
  await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));

  // Retry 1: holds visits (Retry 1) and returns ordinary error for links.
  const retry1 = [...(host.querySelector('[role="alert"]')?.querySelectorAll('button') ?? [])]
    .find(b => b.textContent === '다시 읽기');
  expect(retry1 !== undefined).toBe(true);
  await act(async () => retry1?.click());
  await wait(() => expect(heldVisits.length).toBeGreaterThanOrEqual(1));
  await wait(() => expect(host.textContent).toContain('다시 시도'));
  const asked = visitsCount;

  // Retry 2: admits links. The visits of Retry 1 are still on their way, so they are not asked again.
  const retry2 = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '다시 시도');
  expect(retry2 !== undefined).toBe(true);
  await act(async () => retry2?.click());
  await wait(() => expect(linksCount).toBe(3));
  await act(async () => { vi.advanceTimersToNextFrame(); });
  expect(visitsCount).toBe(asked);
  expect(host.textContent).not.toContain('W01');
  expect(host.textContent).not.toContain('L01');

  await act(async () => { heldVisits.splice(0).forEach(resolve => resolve(good(visitRows()))); });
  await wait(() => expect(host.textContent).toContain('W01'));
});

it('StrictMode: recovers both endpoints with one Retry press when links and visits are both refused', async () => {
  type Deferred = (res: MenuQueryResponse<unknown>) => void;
  let visitsMode: 'hold' | 'ok' = 'hold';
  let linksMode: 'forbid' | 'ok' = 'forbid';
  const heldVisits: Deferred[] = [];
  let visitsCalls = 0;
  let linksCalls = 0;
  let lotCalls = 0;

  loadStrict(async req => {
    if (req.endpoint === 'mcc.waferVisits') {
      visitsCalls++;
      if (visitsMode === 'hold') return new Promise(resolve => { heldVisits.push(resolve); });
      return good(visitRows());
    }
    if (req.endpoint === 'mcc.waferLinks') {
      linksCalls++;
      if (linksMode === 'forbid') return answer('forbidden');
      return good(chunkLinks((req.params as MccBarsParams).from));
    }
    if (req.endpoint === 'mcc.lotVisits') { lotCalls++; return good(visitRows()); }
    if (req.endpoint === 'mcc.visitMotions') return answer('empty');
    return fixture(req);
  }, { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));

  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  await openComparePanel();
  // Links is refused first, then held visits is also refused.
  await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));
  await wait(() => expect(heldVisits.length).toBeGreaterThan(0));
  await act(async () => { heldVisits.splice(0).forEach(r => r(answer('forbidden'))); });
  await act(async () => { vi.advanceTimersToNextFrame(); });

  const visitsBefore = visitsCalls;
  const linksBefore = linksCalls;
  visitsMode = 'ok';
  linksMode = 'ok';

  // ONE Retry press retries BOTH visits and links and recovers comparison.
  const retryBtn = [...(host.querySelector('[role="alert"]')?.querySelectorAll('button') ?? [])]
    .find(b => b.textContent === '다시 읽기');
  expect(retryBtn !== undefined).toBe(true);
  await act(async () => retryBtn?.click());
  await wait(() => expect(lotCalls).toBeGreaterThan(0));
  expect(visitsCalls).toBeGreaterThan(visitsBefore);
  expect(linksCalls).toBeGreaterThan(linksBefore);
  expect(host.textContent).not.toContain('비교 데이터를 볼 권한이 없습니다.');
  expect(host.textContent).toContain('W01');
});

it('StrictMode: masks again when visits is refused first and links is refused on the retry', async () => {
  let visitsMode: 'ok' | 'forbid' = 'ok';
  let linksMode: 'ok' | 'forbid' = 'ok';
  let version = 'v1';

  loadStrict(async req => {
    if (req.endpoint === 'mcc.waferVisits') {
      return visitsMode === 'forbid' ? answer('forbidden') : good(visitRows());
    }
    if (req.endpoint === 'mcc.waferLinks') {
      return linksMode === 'forbid' ? answer('forbidden') : good(chunkLinks((req.params as MccBarsParams).from));
    }
    return fixture(req, version);
  }, { basis: 'module', reload: true });
  await wait(() => expect(drawn()).toBe(true));

  await addHighlightInWindow('L01');
  await wait(() => expect(legendEntries().includes('Lot L01')).toBe(true));

  // Refuse visits via summary refresh
  visitsMode = 'forbid';
  version = 'v2';
  act(() => namedButton('Refresh fixture summary')?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).toContain('볼 권한 없음'));
  expect(host.textContent).not.toContain('L01');

  // Retry 1: visits succeeds, links returns forbidden -> stays masked with refusal!
  visitsMode = 'ok';
  linksMode = 'forbid';
  const retryBtn = () => [...(host.querySelector('[data-floating-window]')?.querySelectorAll('button') ?? [])]
    .find(b => b.textContent?.includes('다시 읽기'));
  await act(async () => retryBtn()?.click());
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).toContain('볼 권한 없음'));
  expect(host.textContent).not.toContain('L01');
  expect(host.textContent).not.toContain('W01');

  // Retry 2: both succeed -> restores Lot L01!
  linksMode = 'ok';
  await act(async () => retryBtn()?.click());
  await wait(() => expect(legendEntries().includes('Lot L01')).toBe(true));
  expect(host.textContent).toContain('Lot L01');
});

it('StrictMode: drops a retained menu window on refusal and requires a fresh answer on reopen', async () => {
  const latest = '2026-09-25T10:00:00';
  const oldest = '2026-09-25T09:00:00';
  let oldestMode: 'forbid' | 'ok' = 'forbid';
  let latestMode: 'ok' | 'hold' = 'ok';
  let resolveLatest: (() => void) | undefined;

  loadStrict(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (from === oldest) return oldestMode === 'forbid' ? answer('forbidden') : good(chunkLinks(from));
      if (from === latest && latestMode === 'hold') {
        return new Promise(resolve => { resolveLatest = () => resolve(good(chunkLinks(from))); });
      }
      return good(chunkLinks(from));
    }
    return fixture(req);
  }, { to: TO, basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));

  // Open latest (10:00) bar menu -> completes with W01, then close it.
  act(() => plot()?.focus());
  key('End');
  key('ContextMenu');
  await wait(() => expect(menuItem('wafer W01 강조') !== undefined).toBe(true));
  closeMenu();

  // Open oldest (09:00) bar menu -> refused, then close it.
  act(() => plot()?.focus());
  key('Home');
  for (let frame = 0; frame < 30; frame++) await act(async () => { vi.advanceTimersToNextFrame(); });
  key('ArrowLeft');
  key('ContextMenu');
  await wait(() => expect(host.textContent).toContain('wafer를 볼 권한 없음'));
  closeMenu();

  // Retry: oldest succeeds; latest is held when reopened.
  oldestMode = 'ok';
  latestMode = 'hold';
  await act(async () => namedButton('다시 읽기')?.click());
  await wait(() => expect(host.textContent).not.toContain('wafer를 볼 권한 없음'));

  // Reopen latest (10:00) bar menu -> must NOT show pre-refusal W01 while held.
  act(() => plot()?.focus());
  key('End');
  for (let frame = 0; frame < 30; frame++) await act(async () => { vi.advanceTimersToNextFrame(); });
  key('ContextMenu');
  await wait(() => expect(resolveLatest !== undefined).toBe(true));
  expect(menuItem('wafer W01 강조')).toBeUndefined();
  expect(document.querySelector('[role="menu"]')?.textContent).toContain('wafer 연결 읽는 중');

  await act(async () => resolveLatest?.());
  await wait(() => expect(menuItem('wafer W01 강조') !== undefined).toBe(true));
  closeMenu();
});

it('StrictMode: shows no wafer or Lot name on any surface in the very first refusal commit', async () => {
  let refuseSecond: (() => void) | undefined;
  let firstRefusalCommitText: string | null = null;
  let firstRefusalCommitAria: string[] = [];

  loadStrict(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (from === '2026-09-25T09:30:00') {
        return new Promise(resolve => { refuseSecond = () => resolve(answer('forbidden')); });
      }
      return good(chunkLinks(from));
    }
    return fixture(req);
  }, {
    to: TO,
    basis: 'module',
    onRender: () => {
      // The whole document: the pointer tooltip of the timeline is outside the page's own element.
      const text = document.body.textContent ?? '';
      if (firstRefusalCommitText === null && (text.includes('볼 권한 없음') || text.includes('wafer를 볼 권한 없음'))) {
        firstRefusalCommitText = text;
        firstRefusalCommitAria = [...host.querySelectorAll('[aria-label]')].map(el => el.getAttribute('aria-label') ?? '');
      }
    },
  });
  await wait(() => expect(drawn()).toBe(true));

  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  await addHighlightInWindow('L01');
  await wait(() => expect(legendEntries().includes('Lot L01')).toBe(true));
  await wait(() => expect(refuseSecond !== undefined).toBe(true));
  // Before the refusal the keyboard place of the timeline does say the wafer.
  const spoken = () => plot()?.querySelector(':scope > p.sr-only[aria-live="polite"]')?.textContent;
  expect(spoken()).toContain('W01');
  // The pointer rests on the chosen bar, so the tooltip says the wafer too.
  const tooltip = () => document.querySelector('[role="tooltip"]:not([hidden])')?.textContent ?? '';
  const canvas = plot()?.querySelector('canvas[role="img"]');
  for (let clientX = 120; clientX < 800 && !tooltip().includes('W01'); clientX += 3) {
    act(() => canvas?.dispatchEvent(new MouseEvent('pointermove', { clientX, clientY: 12, bubbles: true })));
  }
  expect(tooltip()).toContain('W01');

  await act(async () => refuseSecond?.());
  await wait(() => expect(firstRefusalCommitText !== null).toBe(true));
  expect(spoken()).not.toBe('');
  expect(firstRefusalCommitText).not.toContain('L01');
  expect(firstRefusalCommitText).not.toContain('W01');
  expect(firstRefusalCommitAria.join(' ')).not.toContain('L01');
  expect(firstRefusalCommitAria.join(' ')).not.toContain('W01');
});

it('StrictMode: takes the wafer row names off the timeline in the very first refusal commit', async () => {
  let refuseSecond: (() => void) | undefined;
  let first: string | null = null;
  loadStrict(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (from === '2026-09-25T09:30:00') return new Promise(resolve => { refuseSecond = () => resolve(answer('forbidden')); });
      return good(chunkLinks(from));
    }
    return fixture(req);
  }, {
    to: TO,
    basis: 'wafer',
    onRender: () => {
      const text = document.body.textContent ?? '';
      if (first === null && text.includes('볼 권한 없음')) first = `${text} ${[...document.querySelectorAll('[title]')].map(el => el.getAttribute('title')).join(' ')}`;
    },
  });
  await wait(() => expect(plot()?.textContent).toContain('W01'));
  await wait(() => expect(refuseSecond !== undefined).toBe(true));
  await act(async () => refuseSecond?.());
  await wait(() => expect(first !== null).toBe(true));
  expect(first).not.toContain('W01');
  expect(first).not.toContain('L01');
});

it('StrictMode: hides saved wafer and Lot names while loading after Retry and on visits too_large, keeping Module unchanged', async () => {
  type Deferred = (res: MenuQueryResponse<unknown>) => void;
  let visitsMode: 'ok' | 'hold' | 'too_large' = 'ok';
  let linksMode: 'ok' | 'forbid-second' | 'hold' = 'forbid-second';
  const heldVisits: Deferred[] = [];
  const heldLinks: Deferred[] = [];

  loadStrict(async req => {
    if (req.endpoint === 'mcc.waferVisits') {
      if (visitsMode === 'hold') return new Promise(resolve => { heldVisits.push(resolve); });
      if (visitsMode === 'too_large') return answer('too_large');
      return good(visitRows());
    }
    if (req.endpoint === 'mcc.waferLinks') {
      const from = (req.params as MccBarsParams).from;
      if (linksMode === 'hold') return new Promise(resolve => { heldLinks.push(resolve); });
      if (linksMode === 'forbid-second' && from === '2026-09-25T09:30:00') {
        return new Promise(resolve => { heldLinks.push(resolve); });
      }
      return good(chunkLinks(from));
    }
    return fixture(req);
  }, { to: TO, basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));

  await addHighlightInWindow('VTM1');
  await addHighlightInWindow('W01');
  await addHighlightInWindow('L01');
  await wait(() => expect(legendEntries().includes('Lot L01')).toBe(true));
  await wait(() => expect(heldLinks.length).toBeGreaterThan(0));

  // Refuse links
  visitsMode = 'hold';
  linksMode = 'hold';
  await act(async () => { heldLinks.splice(0).forEach(r => r(answer('forbidden'))); });
  await wait(() => expect(host.querySelector('[data-floating-window]')?.textContent).toContain('볼 권한 없음'));

  // Press Retry while BOTH visits and links are held (loading) -> NO saved names L01 / W01 on ANY surface!
  const retryBtn = [...(host.querySelector('[data-floating-window]')?.querySelectorAll('button') ?? [])]
    .find(b => b.textContent?.includes('다시 읽기'));
  await act(async () => retryBtn?.click());
  await wait(() => expect(heldVisits.length).toBeGreaterThan(0));
  await act(async () => { vi.advanceTimersToNextFrame(); });

  expect(host.textContent).not.toContain('L01');
  expect(host.textContent).not.toContain('W01');
  expect(host.textContent).toContain('Module VTM1');
  expect(legendEntries().includes('Module VTM1')).toBe(true);
  expect(legendEntries().some(l => l.includes('L01') || l.includes('W01'))).toBe(false);
  const rows = [...host.querySelectorAll<HTMLElement>('[data-floating-window] li[data-rule-id]')];
  expect(rows.find(r => r.dataset.rule === 'Lot · 1번째 줄')?.textContent).toContain('읽는 중');
  expect(rows.find(r => r.dataset.rule === 'wafer · 2번째 줄')?.textContent).toContain('읽는 중');
  const allAria = [...host.querySelectorAll('[aria-label]')].map(el => el.getAttribute('aria-label') ?? '').join(' ');
  expect(allAria).not.toContain('L01');
  expect(allAria).not.toContain('W01');

  // Resolve visits as too_large -> still NO saved names L01 / W01, shows kind + partial/failed status!
  visitsMode = 'too_large';
  await act(async () => { heldVisits.splice(0).forEach(r => r(answer('too_large'))); });
  await act(async () => { heldLinks.splice(0).forEach(r => r(good(chunkLinks('2026-09-25T09:00:00')))); });
  await act(async () => { vi.advanceTimersToNextFrame(); });
  expect(host.textContent).not.toContain('L01');
  expect(host.textContent).not.toContain('W01');
  expect(host.textContent).toContain('Module VTM1');
  expect(rows.find(r => r.dataset.rule === 'Lot · 1번째 줄')?.textContent).toContain('일부를 읽지 못함');
  expect(rows.find(r => r.dataset.rule === 'wafer · 2번째 줄')?.textContent).toContain('일부를 읽지 못함');
});

it('StrictMode: handles chunk_version_changed in comparison the ordinary way after Retry', async () => {
  let version = 'v1';
  let linksMode: 'forbid' | 'changed' | 'ok' = 'forbid';
  const linkReads: string[] = [];
  let summaryReads = 0;

  loadStrict(async req => {
    if (req.endpoint === 'mcc.summary') { summaryReads++; return fixture(req, version); }
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const params = req.params as MccBarsParams;
      linkReads.push(`${params.from}@${params.version}`);
      if (linksMode === 'forbid') return answer('forbidden');
      if (linksMode === 'changed') return { ...answer('error'), message: 'chunk_version_changed' };
      return good(chunkLinks(params.from));
    }
    if (req.endpoint === 'mcc.lotVisits') return good(visitRows());
    if (req.endpoint === 'mcc.visitMotions') return answer('empty');
    return fixture(req, version);
  }, { basis: 'module' });
  await wait(() => expect(drawn()).toBe(true));

  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  await openComparePanel();
  await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));

  linksMode = 'changed';
  linkReads.length = 0;
  const retryBtn = [...(host.querySelector('[role="alert"]')?.querySelectorAll('button') ?? [])]
    .find(b => b.textContent === '다시 읽기');
  await act(async () => retryBtn?.click());
  // Ordinary path: refusal clears, comparison shows changedChunk + «기간 요약 다시 읽기».
  await wait(() => expect(host.textContent).toContain('일부 시간의 데이터가 바뀌었습니다.'));
  expect(host.textContent).not.toContain('비교 데이터를 볼 권한이 없습니다.');
  expect(linkReads).toHaveLength(1);

  version = 'v2';
  linksMode = 'ok';
  const before = summaryReads;
  await act(async () => namedButton('기간 요약 다시 읽기')?.click());
  await wait(() => expect(summaryReads).toBeGreaterThan(before));
  await wait(() => expect(host.textContent).toContain('W01'));
});

it('StrictMode: refresh while a retry runs asks each window once per version', async () => {
  type Deferred = (res: MenuQueryResponse<unknown>) => void;
  let version = 'v1';
  let linksMode: 'forbid' | 'hold' | 'ok' = 'forbid';
  const linkRequests: string[] = [];
  const heldLinks: Deferred[] = [];

  loadStrict(async req => {
    if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
    if (req.endpoint === 'mcc.waferLinks') {
      const params = req.params as MccBarsParams;
      linkRequests.push(`${params.from}@${params.version}`);
      if (linksMode === 'forbid') return answer('forbidden');
      if (linksMode === 'hold') return new Promise(resolve => { heldLinks.push(resolve); });
      return good(chunkLinks(params.from));
    }
    if (req.endpoint === 'mcc.lotVisits') return good(visitRows());
    if (req.endpoint === 'mcc.visitMotions') return answer('empty');
    return fixture(req, version);
  }, { basis: 'module', reload: true });
  await wait(() => expect(drawn()).toBe(true));

  act(() => plot()?.focus());
  key('ArrowRight');
  key('Enter');
  await openComparePanel();
  await wait(() => expect(host.textContent).toContain('비교 데이터를 볼 권한이 없습니다.'));

  // Start Retry on v1 (held), then refresh summary to v2 while v1 retry is still in flight.
  linksMode = 'hold';
  linkRequests.length = 0;
  const retryBtn = [...(host.querySelector('[role="alert"]')?.querySelectorAll('button') ?? [])]
    .find(b => b.textContent === '다시 읽기');
  await act(async () => retryBtn?.click());
  await wait(() => expect(linkRequests).toEqual([`${FROM}@v1`]));

  version = 'v2';
  linksMode = 'ok';
  act(() => namedButton('Refresh fixture summary')?.click());
  await wait(() => expect(host.textContent).toContain('W01'));
  expect(linkRequests).toEqual([`${FROM}@v1`, `${FROM}@v2`]);
});

it.each(['mcc.waferLinks', 'mcc.waferVisits'] as const)(
  'StrictMode: reopening the bar menu does not ask again when %s failed with retryable: false',
  async failingEndpoint => {
    let calls = 0;
    const finalError = { ...answer('error'), recovery: { retryable: false } };
    loadStrict(async req => {
      if (req.endpoint === failingEndpoint) {
        calls += 1;
        return finalError;
      }
      if (req.endpoint === 'mcc.waferVisits') return good(visitRows());
      if (req.endpoint === 'mcc.waferLinks') return good(chunkLinks((req.params as MccBarsParams).from));
      return fixture(req);
    }, { basis: 'module' });
    await wait(() => expect(drawn()).toBe(true));

    const expectedReason = failingEndpoint === 'mcc.waferVisits' ? 'wafer 방문 목록을 읽지 못했습니다.' : 'wafer 연결을 읽지 못함';
    act(() => plot()?.focus());
    key('ArrowRight');
    key('ContextMenu');
    await wait(() => expect(document.querySelector('[role="menu"]')?.textContent).toContain(expectedReason));
    const countAfterFirstOpen = calls;
    expect(countAfterFirstOpen).toBeGreaterThanOrEqual(1);
    closeMenu();

    act(() => plot()?.focus());
    key('ContextMenu');
    await wait(() => expect(document.querySelector('[role="menu"]')?.textContent).toContain(expectedReason));
    expect(calls).toBe(countAfterFirstOpen);
    closeMenu();
  },
);
