// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CircleGauge } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines } from '@ap/components';
import { groupId, packColumnarRows, spaceId, wallClockEpochMs, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useMenuQuery, usePlatformSelector } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import MccPage from '../../MccPage';
import { MCC_MODULE_BASES, type MccScreenBasis } from '../../basis';
import { manifests } from '../../index';
import {
  MCC_BARS_DICTIONARY, MCC_VISIT_MOTIONS_DICTIONARY, MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_VISITS_DICTIONARY, mcc, splitMccChunks, type MccVisitMotionRow,
} from '../../endpoints';
import { MCC_PERMISSION } from '../../permission';

const from = '2026-09-25T09:00:00';
const to = '2026-09-25T09:10:00';
const origin = wallClockEpochMs(from)!;
const registry = createRegistry({
  spaces: [{ id: spaceId('mars'), label: { ko: 'MARS', en: 'MARS' }, description: { ko: 'MARS', en: 'MARS' }, homeMenuId: 'mcc' }],
  groups: [{ id: groupId('mcc'), label: { ko: 'MCC', en: 'MCC' }, icon: CircleGauge, space: spaceId('mars') }],
  permissions: [MCC_PERMISSION], menus: manifests,
});
const scope = (id: string) => ({ id, label: id, grantedRooms: 1, totalRooms: 1 });
const session = testSession([MCC_PERMISSION], { scopes: [scope('first'), scope('second')] });
const pm = { moduleId: 'pm', fromId: null, toId: null };
const visits = ['first', 'second', 'third'].map((visitId, i) => ({
  visitId, waferName: `W${i + 1}`, lotId: i === 2 ? 'L2' : 'L1',
  enteredAt: origin - 1_000, leftAt: origin + 30_000, enteredState: 'known', leftState: 'known',
}));
const bars = [
  { ...pm, id: 'a', start: origin + 2_000, end: origin + 4_000, motion: 'Purge', type: 'bar' as const },
  { ...pm, id: 'b', start: origin + 3_000, end: origin + 5_000, motion: 'Purge', type: 'bar' as const },
  { ...pm, id: 'c', start: origin + 8_000, end: origin + 13_000, motion: 'Purge', type: 'bar' as const },
];
const accepted = (data: unknown) => ({
  outcome: 'ok' as const, data, correlationId: 'synthetic', trust: null,
  assessments: [{ kind: 'collection' as const, state: 'clear' as const }, { kind: 'coverage' as const, state: 'clear' as const }],
});
const refusal = { ...accepted(null), outcome: 'forbidden' as const };
const reply: PlatformAdapter['menuQuery'] = async req => {
  switch (req.endpoint) {
    case 'mcc.summary':
      return accepted([{ ...pm, moduleName: 'PM1', moduleType: 'PM', from, to, version: 'v1', motion: 'Purge', started: 3, busyMs: 9000 }]);
    case 'mcc.bars':
      return accepted(packColumnarRows(bars, { dictionary: MCC_BARS_DICTIONARY }));
    case 'mcc.waferVisits':
      return accepted(packColumnarRows(visits, { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    case 'mcc.waferLinks':
      return accepted(packColumnarRows(bars.map(({ id }, i) => ({
        barId: id, state: 'wafer', visitId: i === 2 ? 'third' : 'first',
      })), { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
    case 'mcc.lotVisits':
      return accepted(packColumnarRows((req.params as { visitId: string }).visitId === 'third' ? visits.slice(2) : visits.slice(0, 2), {
        dictionary: MCC_WAFER_VISITS_DICTIONARY,
      }));
    case 'mcc.visitMotions': {
      const requested = (req.params as { visitIds: string[] }).visitIds;
      const rows: MccVisitMotionRow[] = requested.includes('third') ? [{ ...bars[2]!, visitId: 'third' }] : [
        { ...bars[0]!, id: 'outside', start: origin - 500, end: origin - 499, motion: 'Get', visitId: 'first' },
        { ...bars[0]!, visitId: 'first' },
        { ...bars[1]!, visitId: 'first' },
        { ...bars[2]!, id: 'other', motion: 'Vent', visitId: 'second' },
      ];
      return accepted(packColumnarRows(rows, { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    }
    default:
      throw new Error(req.endpoint);
  }
};

let root: Root;
let host: HTMLDivElement;
let setGlobal: ReturnType<typeof useContextChange>;
function useContextChange() { return usePlatformSelector(platform => platform.setGlobal); }
function Controls() { setGlobal = useContextChange(); return null; }
function Reload() {
  const { refetch } = useMenuQuery(mcc.summary, {});
  return <button type="button" onClick={refetch}>Reload synthetic summary</button>;
}

// `wait` counts frames of the fake clock, which a slow first import of the lazy panel can outrun.
beforeAll(async () => { await Promise.all([...preloadWorkspaceEngines(), import('../../compare/ComparePanel')]); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ImageData', class { data = new Uint8ClampedArray(); });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({}, {
    get: (_, key) => key === 'measureText' ? (value: string) => ({ width: value.length * 6 }) :
      key === 'getImageData' ? () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) }) : () => {},
  }) as never);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  act(() => host.remove());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function load(menuQuery = reply, reload = false, end = to, wafer: boolean | MccScreenBasis = false) {
  const params = new URLSearchParams({ v: '1', scopeId: 'first', from, to: end, selectedEquipmentIds: 'SYNTH' });
  if (wafer) params.set('basis', wafer === true ? 'wafer' : wafer);
  window.history.replaceState(null, '', `/mars/mcc?${params}`);
  const adapter = testAdapter({ menuQuery, session: () => session });
  act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <Controls />{reload && <Reload />}<MccPage />
  </PlatformProvider></I18nProvider>));
}

async function wait(check: () => void) {
  const deadline = performance.now() + 3_000;
  for (;;) {
    await act(async () => { vi.advanceTimersToNextFrame(); });
    try { check(); return; } catch (error) { if (performance.now() >= deadline) throw error; }
  }
}
const named = (name: string) => [...document.querySelectorAll<HTMLElement>('button,[role^="menuitem"]')]
  .find(node => node.getAttribute('aria-label') === name || node.textContent?.trim() === name);
const plot = (name = 'Motion 시간선') => host.querySelector<HTMLElement>(`section[tabindex="0"][aria-label="${name}"]`);
const seen = (value: string) => expect(host.textContent?.includes(value), value).toBe(true);
const key = (element: HTMLElement | null | undefined, value: string, code = value) => act(() => {
  expect(!!element).toBe(true);
  element?.dispatchEvent(new KeyboardEvent('keydown', { key: value, code, bubbles: true }));
  element?.dispatchEvent(new KeyboardEvent('keyup', { key: value, code, bubbles: true }));
});
const click = (name: string) => act(() => {
  const el = named(name);
  expect(!!el, name).toBe(true);
  el?.focus();
  el?.click();
});
async function chooseMain(steps = 1) {
  await wait(() => expect(!!plot()?.querySelector('canvas')).toBe(true));
  act(() => plot()?.focus());
  for (let i = 0; i < steps; i++) key(plot(), 'ArrowRight');
  key(plot(), 'Enter');
}
async function open() {
  await chooseMain();
  await addPanel();
}
async function addPanel() {
  key(named('패널 추가'), 'Enter');
  await wait(() => expect(!!named('wafer / Lot 비교')).toBe(true));
  click('wafer / Lot 비교');
}
async function chooseLastInTimeline() {
  await wait(() => expect(!!plot()?.querySelector('canvas')).toBe(true));
  act(() => plot()?.focus());
  key(plot(), 'End');
  key(plot(), 'Enter');
}
async function addLotFromTimeline(name = 'Lot B 추가') {
  await wait(() => expect(!!named(name) && !named(name)?.hasAttribute('aria-haspopup')).toBe(true));
  click(name);
}
const compare = () => plot('wafer / Lot 비교');
const selected = () => wait(() => seen('PM 1번째 방문 · Purge 1번째'));
const headingHas = (name: string, median: string) => expect(
  [...compare()?.querySelectorAll('button[aria-expanded]') ?? []].some(button => {
    const label = button.getAttribute('aria-label') ?? '';
    return label.includes(name) && label.includes(median);
  }),
).toBe(true);

async function switchRows(current: string, next: string) {
  const trigger = named(`행 기준: ${current}`);
  act(() => trigger?.focus());
  key(trigger, 'ArrowDown');
  await wait(() => expect(named(next)).toBeDefined());
  click(next);
  await wait(() => expect(named(`행 기준: ${next}`)).toBeDefined());
}

it('jumps to the Motion selected by keyboard on wafer rows', async () => {
  load(reply, false, to, 'wafer');
  await open(); await selected();
  key(compare(), 'ArrowRight');
  key(compare(), 'Enter');
  await wait(() => seen('Purge 2번째'));
  click('시간선에서 보기');
  await wait(() => {
    expect(document.activeElement).toBe(plot());
    expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('09:00:03');
    expect(host.textContent).not.toContain('시간선에서 Motion 찾는 중');
  });
});

it('shows the period reason for an out-of-period Motion on wafer rows', async () => {
  load(reply, false, to, 'wafer');
  await open(); await selected();
  click('이전 Motion');
  await wait(() => seen('조회 기간 밖의 Motion입니다.'));
  expect(named('시간선에서 보기')).toBeUndefined();
});

it.each(['Module-Motion', 'Module 타입-Motion', 'Module'])('keeps the jump on switching from wafer to %s', async basis => {
  load(reply, false, to, 'wafer');
  await open(); await selected();
  click('다음 Motion');
  expect(named('시간선에서 보기')).toBeDefined();
  await switchRows('wafer', basis);
  expect(named('시간선에서 보기')).toBeDefined();
  click('시간선에서 보기');
  await wait(() => {
    expect(document.activeElement).toBe(plot());
    expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('09:00:03');
  });
});

it('keeps the jump unavailable with a reason when the wafer visit has no timeline row', async () => {
  load(async req => req.endpoint === 'mcc.waferVisits'
    ? accepted(packColumnarRows([visits[0]!], { dictionary: MCC_WAFER_VISITS_DICTIONARY }))
    : req.endpoint === 'mcc.waferLinks'
      ? accepted(packColumnarRows(bars.map(({ id }) => ({ barId: id, state: 'wafer', visitId: 'first' })),
        { dictionary: MCC_WAFER_LINKS_DICTIONARY }))
      : req.endpoint === 'mcc.visitMotions'
        ? accepted(packColumnarRows([{ ...bars[0]!, visitId: 'first' }, { ...bars[1]!, visitId: 'second' }],
          { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }))
        : reply(req), false, to, 'wafer');
  await open(); await selected();
  click('다음 wafer');
  const jump = named('시간선에서 보기') as HTMLButtonElement | undefined;
  expect(jump?.disabled).toBe(true);
  const reason = document.getElementById(jump?.getAttribute('aria-describedby') ?? '');
  expect(reason?.textContent).toContain('시간선에서 같은 Motion을 찾지 못했습니다.');
  click('wafer / Lot 비교 최대화');
  await wait(() => expect(plot()?.closest('[aria-hidden="true"]')).toBeTruthy());
  act(() => jump?.click());
  expect(plot()?.closest('[aria-hidden="true"]')).toBeTruthy();
  expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('09:00:02');
});

it('keeps the result before the jump on the Motion line and only extrema in View', async () => {
  recordCompareFrames();
  load(); await open(); await selected();
  const line = host.querySelector('[data-compare-motion]');
  const result = line?.querySelector('[data-compare-result] button');
  expect(result?.textContent).toContain('W1 · 2초');
  expect(result?.textContent).not.toContain('1/2');
  expect(!!line?.contains(named('시간선에서 보기') ?? null)).toBe(true);
  key(named('보기'), 'Enter');
  await wait(() => expect(!!named('최소·최대: 끔')).toBe(true));
  expect([...document.querySelectorAll('[role="menuitemradio"]')]).toHaveLength(0);
});

it('reserves full wafer results ahead of the extrema with two Lots and synthetic wafer names', async () => {
  recordCompareFrames(1114);
  load(async req => {
    if (req.endpoint !== 'mcc.waferVisits' && req.endpoint !== 'mcc.lotVisits') return reply(req);
    const long = visits.map((visit, i) => ({ ...visit, waferName: `WF-ABCDEF0${i + 1}` }));
    return accepted(packColumnarRows(req.endpoint === 'mcc.waferVisits' ? long
      : (req.params as { visitId: string }).visitId === 'third' ? long.slice(2) : long.slice(0, 2),
    { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
  });
  await open(); await selected();
  await chooseLastInTimeline(); await addLotFromTimeline();
  const trigger = () => host.querySelector<HTMLButtonElement>('[data-compare-result] button');
  key(named('보기'), 'Enter');
  await wait(() => expect(!!named('최소·최대: 끔')).toBe(true));
  click('최소·최대: 끔');
  await wait(() => {
    expect(trigger()?.textContent).toMatch(/^Lot B가 3초 더 김 · WF-ABCDEF01 · 2초 · 중앙값과 같음 · 최소 · 최대/u);
    expect(trigger()?.querySelector('.whitespace-nowrap')?.textContent).toBe('Lot B가 3초 더 김 · WF-ABCDEF01 · 2초 · 중앙값과 같음');
    expect(trigger()?.querySelector('.truncate')?.textContent).toMatch(/최대 WF-ABCDEF03.*최소 WF-ABCDEF01/u);
  });
  click('wafer 비교');
  await wait(() => expect(trigger()?.querySelector('.whitespace-nowrap')?.textContent)
    .toBe('중앙 3.5초 (2/3) · WF-ABCDEF01 · 2초 · 중앙값보다 −1.5초'));
  act(() => trigger()?.click());
  await wait(() => expect(document.querySelector('[role="dialog"]')?.textContent).toBe(trigger()?.title));
});

it('keeps space before Lot B and shows each wafer’s signed difference from the visible wafer median', async () => {
  const frames = recordCompareFrames();
  load(); await open(); await selected();
  await chooseLastInTimeline(); await addLotFromTimeline();
  await wait(() => expect(frames.pitch()).toBe('80px'));
  await wait(() => expect(frames.labels()).toEqual(expect.arrayContaining(['중앙 2초 (1/2)', '중앙 5초 (1/1)'])));
  click('wafer 비교');
  await wait(() => {
    expect(frames.labels()).toEqual(expect.arrayContaining(['−1.5', '+1.5', '시간 · 차이']));
    expect(host.querySelector('[data-compare-result]')?.textContent).toContain('중앙 3.5초 (2/3)');
  });
});

it('centers 16 px wafer pairs on both sides and gives up the upper line first', async () => {
  const frames = recordCompareFrames();
  load(); await open(); await selected();
  await chooseLastInTimeline(); await addLotFromTimeline();
  click('wafer 비교');
  const left = () => [...compare()?.querySelectorAll<HTMLElement>('.overflow-y-auto .absolute') ?? []]
    .find(node => node.firstElementChild?.textContent === '31초' && node.textContent.endsWith('W1'));
  await wait(() => {
    expect(left()?.style.top).toBe('4px');
    expect(left()?.style.lineHeight).toBe('16px');
    expect(frames.positions('−1.5')).toEqual([12]);
    expect(frames.positions('2초')).toContain(28);
    expect(frames.positions('+1.5')).toEqual([92]);
    expect(frames.labels()).toContain('Purge');
  });
  const shrink = () => act(() => {
    compare()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', shiftKey: true, bubbles: true }));
    compare()?.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowDown', code: 'ArrowDown', shiftKey: true, bubbles: true }));
  });
  shrink();
  await wait(() => expect(parseFloat(frames.pitch() ?? '')).toBeCloseTo(120 / 1.15));
  frames.clear();
  shrink();
  await wait(() => {
    expect(parseFloat(frames.pitch() ?? '')).toBeCloseTo(120 / 1.15 ** 2);
    expect(!!left()).toBe(false);
    expect(frames.positions('−1.5')).toEqual([]);
    expect(frames.positions('2초').some(y => Math.abs(y - 20 / 1.15 ** 2) < 0.01)).toBe(true);
  });
});

function recordCompareFrames(width = 800) {
  const labels = new Map<HTMLCanvasElement, { text: string; x: number; y: number }[]>();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() =>
    DOMRect.fromRect({ width, height: 300 }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return new Proxy({}, {
      get: (_, method) => {
        if (method === 'measureText') return (value: string) => ({ width: value.length * 6 });
        if (method === 'getImageData') return () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) });
        if (method === 'clearRect') return () => labels.set(this, []);
        if (method === 'fillText') return (text: string, x: number, y: number) => {
          const entries = labels.get(this) ?? [];
          entries.push({ text, x, y });
          labels.set(this, entries);
        };
        return () => {};
      },
    }) as never;
  });
  const visible = () => [...compare()?.querySelectorAll('canvas') ?? []].flatMap(canvas => labels.get(canvas) ?? []);
  return {
    clear: () => labels.clear(),
    timelineLabels: () => [...plot()?.querySelectorAll('canvas') ?? []].flatMap(canvas => labels.get(canvas) ?? []).map(({ text }) => text),
    labels: () => visible().map(({ text }) => text),
    timeTicks: () => {
      const axis = compare()?.querySelector('canvas');
      return (axis ? labels.get(axis) ?? [] : []).filter(({ text }) => /^\d+(?:\.\d+)?초$/u.test(text));
    },
    positions: (value: string) => visible().filter(({ text }) => text === value).map(({ y }) => y),
    pitch: () => compare()?.querySelector<HTMLElement>('.overflow-y-auto > .relative')?.style.height,
  };
}

it('draws the whole axis when Motions follow names and through comparison changes', async () => {
  const frames = recordCompareFrames();
  let arrived = false;
  let version = 'v1';
  let firstMotionReads = 0;
  let finishMotions: (() => void) | undefined;
  const motions = new Promise<void>(resolve => { finishMotions = resolve; });
  load(async req => {
    if (req.endpoint === 'mcc.summary') {
      return accepted([{ ...pm, moduleName: 'PM1', moduleType: 'PM', from, to, version, motion: 'Purge', started: 3, busyMs: 9000 }]);
    }
    if (req.endpoint === 'mcc.lotVisits' && (req.params as { visitId: string }).visitId === 'third') {
      return accepted(packColumnarRows([{ ...visits[2]!, leftAt: origin + 60_000 }], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.visitMotions') {
      if ((req.params as { visitIds: string[] }).visitIds.includes('first')) firstMotionReads++;
      await motions;
      arrived = true;
    }
    return reply(req);
  }, true);
  await open();
  await wait(() => expect(frames.labels()).toContain('1초'));
  expect(arrived).toBe(false);
  await wait(() => expect(frames.pitch()).toBe('40px'));
  click('wafer 비교');
  await wait(() => expect(frames.pitch()).toBe('80px'));
  click('Lot 비교');
  await wait(() => expect(frames.pitch()).toBe('40px'));
  await act(async () => finishMotions?.());
  await selected();
  const whole = () => wait(() => expect(frames.labels()).toContain('30초'));
  await whole();
  await chooseLastInTimeline();
  await addLotFromTimeline();
  await wait(() => seen('Lot B가 3초 더 김'));
  await wait(() => expect(frames.labels()).toContain('60초'));
  click('wafer 비교');
  key(named('wafer 3장'), 'Enter');
  await wait(() => expect(!!named('W3')).toBe(true));
  click('W3');
  await whole();
  click('시작 맞춤');
  await wait(() => expect(frames.labels()).toContain('PM 1'));
  click('경과 시간');
  await whole();
  version = 'v2';
  click('Reload synthetic summary');
  await wait(() => expect(firstMotionReads).toBe(2));
  await whole();
});

it('draws each mode at its own height and restores the heights changed with the keyboard', async () => {
  const frames = recordCompareFrames();
  load(); await open(); await selected();
  await wait(() => expect(frames.pitch()).toBe('40px'));
  const grow = () => act(() => {
    compare()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', shiftKey: true, bubbles: true }));
    compare()?.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowUp', code: 'ArrowUp', shiftKey: true, bubbles: true }));
  });
  grow();
  await wait(() => expect(parseFloat(frames.pitch() ?? '')).toBeCloseTo(46));
  click('wafer 비교');
  await wait(() => expect(frames.pitch()).toBe('80px'));
  click('시작 맞춤');
  await wait(() => expect(frames.pitch()).toBe('80px'));
  await wait(() => expect(frames.labels()).toContain('PM1'));
  grow();
  await wait(() => expect(parseFloat(frames.pitch() ?? '')).toBeCloseTo(92));
  click('Lot 비교');
  await wait(() => expect(parseFloat(frames.pitch() ?? '')).toBeCloseTo(46));
  click('wafer 비교');
  await wait(() => expect(parseFloat(frames.pitch() ?? '')).toBeCloseTo(92));
});

it.each([
  ['gap', 'inside'], ['gap', 'outside'], ['unlinked', 'inside'], ['unlinked', 'outside'],
] as const)('draws a hatch and counts uncertainty together for a %s %s the stay', async (kind, where) => {
  recordCompareFrames();
  const context = vi.mocked(HTMLCanvasElement.prototype.getContext).getMockImplementation()!;
  const striped = new Set<HTMLCanvasElement>();
  const hatched = new Map<HTMLCanvasElement, { x: number; y: number }>();
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement, ...args) {
    const ctx = Reflect.apply(context, this, args) as CanvasRenderingContext2D;
    return new Proxy(ctx, {
      get: (target, method) => {
        if (method === 'lineTo') return (x: number, y: number) => { if (x < 0 && y > 0) striped.add(this); };
        if (method === 'drawImage') return (sheet: HTMLCanvasElement, x: number, y: number, wide: number, high: number) => {
          if (striped.has(sheet)) hatched.set(this, { x: x + wide / 2, y: y + high / 2 });
        };
        return Reflect.get(target, method);
      },
    }) as never;
  });
  const inside = where === 'inside';
  const fact: MccVisitMotionRow = {
    ...pm, type: kind, visitId: null, id: kind === 'gap' ? null : 'unlinked',
    motion: kind === 'gap' ? null : 'Purge',
    start: origin + (inside ? 5_000 : 11_000), end: origin + (inside ? 6_000 : 12_000),
  };
  const route: MccVisitMotionRow[] = [
    { ...bars[0]!, visitId: 'first' },
    { ...bars[0]!, id: 'move', moduleId: 'robot', fromId: 'pm', toId: 'pm-b', start: origin + 7_000, end: origin + 8_000, motion: 'Get', visitId: 'first' },
    { ...bars[0]!, id: 'process', moduleId: 'pm-b', motion: 'Process', start: origin + 9_000, end: origin + 10_000, visitId: 'first' },
    fact,
  ].sort((a, b) => a.start - b.start);
  load(req => {
    if (req.endpoint === 'mcc.summary') return Promise.resolve(accepted([
      { ...pm, moduleName: 'PM1', moduleType: 'PM', from, to, version: 'v1', motion: 'Purge', started: 3, busyMs: 9000 },
      { ...pm, moduleId: 'pm-b', moduleName: 'PM2', moduleType: 'PM', from, to, version: 'v1', motion: 'Process', started: 1, busyMs: 1000 },
      { ...pm, moduleId: 'robot', moduleName: 'VTM1', moduleType: 'VTM', from, to, version: 'v1', motion: 'Get', started: 1, busyMs: 1000 },
    ]));
    if (req.endpoint === 'mcc.lotVisits') return Promise.resolve(accepted(packColumnarRows(visits.slice(0, 1), { dictionary: MCC_WAFER_VISITS_DICTIONARY })));
    if (req.endpoint === 'mcc.visitMotions') return Promise.resolve(accepted(packColumnarRows(route, { dictionary: MCC_VISIT_MOTIONS_DICTIONARY })));
    return reply(req);
  });
  await open(); await selected();
  click('모두 합계');
  const canvas = () => compare()?.querySelector<HTMLCanvasElement>('canvas[role="img"]');
  const drawnHatch = () => {
    const plotCanvas = canvas();
    return plotCanvas && hatched.get(plotCanvas);
  };
  await wait(() => expect(!!drawnHatch()).toBe(inside));
  const hatch = drawnHatch();
  if (hatch) {
    const scale = window.devicePixelRatio || 1;
    act(() => canvas()?.dispatchEvent(new MouseEvent('pointermove', {
      bubbles: true, clientX: hatch.x / scale, clientY: hatch.y / scale,
    })));
    await wait(() => expect(document.body.textContent).toMatch(/모름 · .*초/u));
  }
  const table = () => compare()?.querySelector('table');
  click('표로 보기');
  await wait(() => expect(table()?.tBodies[0]?.rows[0]?.cells[1]?.textContent).toBe(inside ? '모름' : '2초 · 1번'));
});

it('draws short stay labels without transfer groups and keeps the full chosen place', async () => {
  const frames = recordCompareFrames(850);
  const route: MccVisitMotionRow[] = [
    { ...bars[0]!, end: origin + 6_000, visitId: 'first' },
    { ...bars[0]!, id: 'move-a', moduleId: 'robot', fromId: 'pm', toId: 'pm-b', start: origin + 7_000, end: origin + 8_000, motion: 'Get', visitId: 'first' },
    { ...bars[0]!, id: 'b-purge', moduleId: 'pm-b', start: origin + 9_000, end: origin + 10_000, visitId: 'first' },
    { ...bars[0]!, id: 'move-b', moduleId: 'robot', fromId: 'pm-b', toId: 'pm', start: origin + 11_000, end: origin + 16_000, motion: 'Get', visitId: 'first' },
    { ...bars[0]!, id: 'c-purge', start: origin + 17_000, end: origin + 21_000, visitId: 'first' },
  ];
  load(req => {
    if (req.endpoint === 'mcc.summary') return Promise.resolve(accepted([
      { ...pm, moduleName: 'PM1', moduleType: 'PM', from, to, version: 'v1', motion: 'Purge', started: 3, busyMs: 9000 },
      { ...pm, moduleId: 'pm-b', moduleName: 'PM2', moduleType: 'PM', from, to, version: 'v1', motion: 'Purge', started: 1, busyMs: 1000 },
      { ...pm, moduleId: 'robot', moduleName: 'VTM1', moduleType: 'VTM', from, to, version: 'v1', motion: 'Get', started: 2, busyMs: 6000 },
    ]));
    if (req.endpoint === 'mcc.visitMotions') return Promise.resolve(accepted(packColumnarRows(route, { dictionary: MCC_VISIT_MOTIONS_DICTIONARY })));
    return reply(req);
  });
  await open(); await selected();
  click('시작 맞춤');
  await wait(() => expect(frames.labels().filter(text => /^(PM|VTM) /u.test(text))).toEqual(['PM 1', 'PM 2', 'PM 3']));
  click('다음 Motion');
  click('다음 Motion');
  await wait(() => seen('PM 2번째 방문 · Purge 1번째'));
});

it('uses compact durations in the result, column, bar description and Motion menu', async () => {
  const frames = recordCompareFrames();
  load(async req => {
    if (req.endpoint !== 'mcc.visitMotions') return reply(req);
    const requested = (req.params as { visitIds: string[] }).visitIds;
    const rows: MccVisitMotionRow[] = requested.includes('third')
      ? [{ ...bars[2]!, end: bars[2]!.start + 2_590, visitId: 'third' }]
      : [
        { ...bars[0]!, end: bars[0]!.start + 2_551, visitId: 'first' },
        { ...bars[1]!, end: bars[1]!.start + 1, visitId: 'first' },
        { ...bars[2]!, id: 'second-purge', end: bars[2]!.start + 2_590, visitId: 'second' },
      ];
    return accepted(packColumnarRows(rows, { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
  });
  await open(); await selected();
  await chooseLastInTimeline(); await addLotFromTimeline();
  const result = () => host.querySelector('[data-compare-result]')?.textContent;
  await wait(() => {
    expect(result()).toContain('Lot B가 0.1초 미만 더 김');
    headingHas('L1', '중앙 2.6초 (2/2)');
    expect(result()).toContain('W1 · 2.6초 · 중앙값보다 −0.1초 미만');
    expect(frames.labels()).toEqual(expect.arrayContaining(['0–2.6초', 'W1 · 2.6초']));
  });
  act(() => compare()?.focus());
  key(compare(), 'ArrowRight');
  key(compare(), 'ArrowLeft');
  await wait(() => {
    const description = compare()?.querySelector('p[role="status"].sr-only')?.textContent;
    expect(description).toContain('2.6초');
    expect(description).toContain('2.551초');
  });
  key(named('Motion 고르기'), 'Enter');
  await wait(() => expect(!!named('W1')).toBe(true));
  act(() => named('W1')?.focus());
  key(named('W1'), 'ArrowRight');
  await wait(() => {
    expect(!!named('PM 1번째 방문 · Purge 1번째 · 2.6초')).toBe(true);
    expect(!!named('PM 1번째 방문 · Purge 2번째 · 0.001초')).toBe(true);
  });
});

it('draws a short unknown entry label and speaks the whole status', async () => {
  const frames = recordCompareFrames();
  load(async req => req.endpoint === 'mcc.lotVisits' ? accepted(packColumnarRows([
    { ...visits[0]!, enteredAt: null, enteredState: 'unknown' }, visits[1]!,
  ], { dictionary: MCC_WAFER_VISITS_DICTIONARY })) : reply(req));
  await open(); await selected();
  click('wafer 비교');
  await wait(() => expect(frames.labels()).toContain('2초 · 시각 모름'));
  act(() => compare()?.focus());
  key(compare(), 'ArrowRight');
  await wait(() => expect(compare()?.querySelector('p[role="status"].sr-only')?.textContent)
    .toContain('2초 · 들어온 시각 모름'));
});

it('labels the route and Lot duration while the dense view keeps wafer names for inspection', async () => {
  const frames = recordCompareFrames();
  load(async req => {
    if (req.endpoint !== 'mcc.visitMotions') return reply(req);
    const rows = [{ ...bars[0]!, visitId: 'first' }, { ...bars[1]!, visitId: 'second' }];
    return accepted(packColumnarRows(rows, { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
  });
  await open(); await selected();
  await wait(() => {
    expect(frames.labels()).toContain('2장 · 전체 시간 중앙 31초 (31~31)');
    expect(frames.labels()).toContain('중앙 2초 (2/2)');
    expect(compare()?.textContent).not.toContain('W2');
    expect(compare()?.textContent).toContain('PM 한 번 · 2장');
  });
  act(() => compare()?.focus());
  key(compare(), 'ArrowDown');
  await wait(() => expect(compare()?.querySelector('p[role="status"].sr-only')?.textContent).toContain('W2'));
});

it('gives the fill Timeline a flex column with available height', async () => {
  load(); await open(); await selected();
  const chart = compare();
  expect(chart?.classList.contains('flex-1')).toBe(true);
  expect(chart?.parentElement?.classList.contains('flex')).toBe(true);
  expect(chart?.parentElement?.classList.contains('flex-col')).toBe(true);
  expect(chart?.parentElement?.classList.contains('min-h-0')).toBe(true);
});

it('shows known whole times alongside wafer names in wafer mode', async () => {
  load(); await open(); await selected();
  click('wafer 비교');
  await wait(() => expect(compare()?.querySelector('.overflow-y-auto')?.textContent).toContain('31초W1'));
});

it('keeps the controls, chosen Motion and results in reading order', async () => {
  load(); await open(); await selected();
  const controls = named('Lot 비교')?.parentElement?.closest('[data-compare-controls]');
  const motion = named('Motion 고르기')?.closest('[data-compare-motion]');
  const result = host.querySelector('[data-compare-result]');
  expect([...controls?.querySelectorAll('button') ?? []].slice(0, 6).map(button => button.textContent))
    .toEqual(['wafer 비교', 'Lot 비교', '정렬: 경로별', '경과 시간', '시작 맞춤', '보기']);
  expect([...motion?.querySelectorAll('button') ?? []].map(button => button.getAttribute('aria-label') ?? button.textContent))
    .toEqual(['같은 순번만', '모두 합계', '이전 Motion', '다음 Motion', '이전 wafer', '다음 wafer', 'Motion 고르기', 'W1 · 2초 · 중앙값과 같음', '시간선에서 보기']);
  expect(!!(controls && motion && controls.compareDocumentPosition(motion) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  expect(!!(motion && result && motion.contains(result))).toBe(true);
  expect(result?.textContent).toContain('중앙값과 같음');
});

it('keeps 24 wafers in one set menu and shows only Lot chips in Lot mode', async () => {
  const lot = [...visits.slice(0, 2), ...Array.from({ length: 22 }, (_, i) =>
    ({ ...visits[0]!, visitId: `extra-${i}`, waferName: `Extra ${i}` }))];
  load(async req => req.endpoint === 'mcc.lotVisits' &&
    (req.params as { visitId: string }).visitId === 'first'
    ? accepted(packColumnarRows(lot, { dictionary: MCC_WAFER_VISITS_DICTIONARY })) : reply(req));
  await open(); await selected();
  const chips = () => [...host.querySelectorAll('[data-compare-chip]')].map(chip => chip.textContent);
  expect(chips()).toEqual(['L1 · 24장 ×']);
  expect(named('Lot B 추가')?.getAttribute('aria-haspopup')).toBe('dialog');
  await chooseLastInTimeline();
  await addLotFromTimeline();
  await wait(() => expect(chips()).toEqual(['Lot A · L1 · 24장 ×', 'Lot B · L2 · 1장 ×']));
  click('wafer 비교');
  expect(chips().length).toBeLessThanOrEqual(2);
  key(named('wafer 25장'), 'Enter');
  await wait(() => expect(document.querySelectorAll('[role="menuitemcheckbox"]')).toHaveLength(25));
  const extra = named('Extra 21 · 읽지 못함');
  expect(extra?.getAttribute('aria-checked')).toBe('true');
  click('Extra 21 · 읽지 못함');
  expect(!!named('wafer 24장')).toBe(true);
  expect(extra?.getAttribute('aria-checked')).toBe('false');
  click('Extra 21 · 읽지 못함');
  expect(!!named('wafer 25장')).toBe(true);
});

it('1. shows every Motion in elapsed order and keeps entry waiting', async () => {
  load(); await open(); await selected();
  click('이전 Motion');
  await wait(() => seen('PM 1번째 방문 · Get 1번째'));
});
it('2. counts overlapping Motions only once in the total', async () => {
  load(); await open(); await selected(); click('모두 합계');
  await wait(() => seen('3초 · 2번'));
});
it('3. shows each wafer with its Lot, without an average row', async () => {
  load(); await open(); await selected();
  expect(!!named('L1 제거')).toBe(true);
  await wait(() => expect(compare()?.textContent?.includes('2행')).toBe(true));
  click('wafer 비교');
  for (const name of ['W1 제거', 'W2 제거']) expect(!!named(name)).toBe(true);
});
it('4. reads the same route place and leaves absent values out of the median', async () => {
  load(); await open(); await selected();
  await wait(() => headingHas('L1', '중앙 2초 (1/2)'));
});
it('5. defaults to the same occurrence and offers all occurrences next to it', async () => {
  load(); await open(); await selected();
  expect(named('같은 순번만')?.getAttribute('aria-checked')).toBe('true');
  click('모두 합계');
  expect(named('모두 합계')?.getAttribute('aria-checked')).toBe('true');
});
it('6. starts with the chosen Motion’s extremes off', async () => {
  load(); await open(); await selected(); key(named('보기'), 'Enter');
  await wait(() => expect(named('최소·최대: 끔')?.getAttribute('aria-checked')).toBe('false'));
  click('최소·최대: 끔');
  expect(compare()?.textContent).not.toMatch(/실선 최대|점선 최소/u);
  await chooseLastInTimeline(); await addLotFromTimeline();
  await wait(() => { seen('실선 최대'); seen('점선 최소'); });
});
it('names tied extremes and the chosen extreme on one result line', async () => {
  load(async req => {
    if (req.endpoint !== 'mcc.visitMotions' || (req.params as { visitIds: string[] }).visitIds.includes('third')) return reply(req);
    const rows: MccVisitMotionRow[] = [
      { ...bars[0]!, visitId: 'first' },
      { ...bars[1]!, visitId: 'second' },
    ];
    return accepted(packColumnarRows(rows, { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
  });
  await open(); await selected();
  const result = () => host.querySelector('[data-compare-result]')?.textContent;
  key(named('보기'), 'Enter');
  await wait(() => expect(!!named('최소·최대: 끔')).toBe(true));
  click('최소·최대: 끔');
  expect(result()).not.toMatch(/최대 W|최소 W/u);
  await chooseLastInTimeline(); await addLotFromTimeline();
  await wait(() => {
    expect(result()).toContain('최대 W3 5초 · 최소 W1 외 1장 2초');
    expect(result()).toContain('W1 · 2초 · 중앙값과 같음 · 최소');
  });
  const line = host.querySelector('[data-compare-result]');
  expect(!!line?.querySelector('button .truncate')).toBe(true);
  const trigger = line?.querySelector('button');
  act(() => trigger?.focus());
  expect(document.activeElement === trigger).toBe(true);
  act(() => trigger?.click());
  await wait(() => expect(document.querySelector('[role="dialog"]')?.textContent)
    .toContain('최대 W3 5초 · 최소 W1 외 1장 2초'));
});

it('7. uses 시작 맞춤 and explains why waiting is left out', async () => {
  load(); await open(); await selected();
  expect(named('경과 시간')?.getAttribute('aria-checked')).toBe('true');
  await wait(() => expect(named('시작 맞춤')?.getAttribute('aria-checked')).toBe('false'));
  click('시작 맞춤');
  await wait(() => seen('동작 시간만 표시 · 이동·대기 제외'));
});
it('8. starts links on selection, opens from the chosen bar and jumps back to it', async () => {
  const read = vi.fn(reply);
  load(read); await chooseMain();
  await wait(() => expect(read.mock.calls.some(([req]) => req.endpoint === 'mcc.waferLinks')).toBe(true));
  key(named('패널 추가'), 'Enter');
  await wait(() => expect(!!named('wafer / Lot 비교')).toBe(true));
  click('wafer / Lot 비교');
  await selected(); click('시간선에서 보기');
  await wait(() => expect(document.activeElement === plot(), document.activeElement?.outerHTML.slice(0, 250)).toBe(true));
});
it.each([
  ['none', 'wafer 없이 한 Motion'],
  ['unknown', '어느 wafer인지 모릅니다.'],
  ['failed', 'wafer 연결을 읽지 못했습니다.'],
])('9. distinguishes a %s wafer link', async (state, text) => {
  load(async req => req.endpoint === 'mcc.waferLinks'
    ? state === 'failed' ? { ...accepted(null), outcome: 'error' } :
      accepted(packColumnarRows(bars.map(({ id }) => ({ barId: id, state, visitId: null })), { dictionary: MCC_WAFER_LINKS_DICTIONARY }))
    : reply(req));
  await open();
  await wait(() => seen(text));
});
it('10. chooses Motions and clears the choice with the keyboard in thin rows', async () => {
  load(); await open(); await selected();
  act(() => compare()?.focus());
  key(compare(), 'ArrowLeft'); key(compare(), 'Enter');
  await wait(() => seen('PM 1번째 방문 · Get 1번째'));
  key(compare(), 'ArrowRight'); key(compare(), 'Enter');
  await selected();
  key(compare(), 'ArrowRight'); key(compare(), 'Enter');
  await wait(() => seen('PM 1번째 방문 · Purge 2번째'));
  key(compare(), 'Escape');
  await wait(() => seen('비교할 Motion을 고르세요.'));
});
it('11. keeps Motion across the period edge and sends the same Scope and period', async () => {
  const read = vi.fn(reply);
  load(read); await open(); await selected(); click('이전 Motion');
  await wait(() => seen('조회 기간 밖의 Motion입니다.'));
  expect(!!named('시간선에서 보기')).toBe(false);
  expect(read.mock.calls.find(([req]) => req.endpoint === 'mcc.visitMotions')?.[0].context)
    .toMatchObject({ scopeId: 'first', from, to, selection: ['SYNTH'] });
});
it.each(['mcc.waferLinks', 'mcc.waferVisits', 'mcc.lotVisits', 'mcc.visitMotions'])('clears the comparison when %s is refused', async endpoint => {
  load(async req => req.endpoint === endpoint ? refusal : reply(req));
  await open();
  await wait(() => seen('비교 데이터를 볼 권한이 없습니다.'));
  expect(!!compare()).toBe(false);
  expect(!!named('L1 제거') || !!named('W1 제거')).toBe(false);
});
it('clears the comparison when the Scope changes', async () => {
  load(); await open(); await selected();
  click('wafer 비교');
  expect(!!named('W1 제거')).toBe(true);
  await act(async () => setGlobal({ scopeId: 'second' }));
  await wait(() => expect(!!named('W1 제거')).toBe(false));
  await act(async () => setGlobal({ selection: ['SYNTH'] }));
  await wait(() => expect(!!plot(), host.textContent?.slice(0, 320)).toBe(true));
  await addPanel();
  await wait(() => seen('시간선에서 막대를 고르세요.'));
});

it('opens while links are loading and shows wafer names before the Motions arrive', async () => {
  let resolveLink: (() => void) | undefined;
  let resolveMotions: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.waferLinks') return new Promise(resolve => { resolveLink = () => { void reply(req).then(resolve); }; });
    if (req.endpoint === 'mcc.visitMotions') return new Promise(resolve => { resolveMotions = () => { void reply(req).then(resolve); }; });
    return reply(req);
  });
  await open();
  await wait(() => seen('wafer 연결 확인 중'));
  await act(async () => resolveLink?.());
  await wait(() => expect(!!named('L1 제거')).toBe(true));
  await wait(() => expect(compare()?.textContent?.includes('2행')).toBe(true));
  click('wafer 비교');
  await wait(() => expect(!!named('W2 제거')).toBe(true));
  expect(host.textContent?.includes('PM 1번째 방문 · Purge 1번째')).toBe(false);
  await act(async () => resolveMotions?.());
  await selected();
});

it('adds a second pass with the same Lot name, keeps A selected and reads only B', async () => {
  recordCompareFrames();
  const repeat = visits.map(visit => ({ ...visit, lotId: 'L1', enteredAt: visit.visitId === 'third' ? origin : visit.enteredAt }));
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => {
    if (req.endpoint === 'mcc.waferVisits') return accepted(packColumnarRows(repeat, { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    if (req.endpoint === 'mcc.lotVisits') {
      return accepted(packColumnarRows((req.params as { visitId: string }).visitId === 'third' ? repeat.slice(2) : repeat.slice(0, 2),
        { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    }
    return reply(req);
  });
  load(read); await open(); await selected(); await chooseLastInTimeline();
  await addLotFromTimeline();
  await wait(() => seen('Lot B가 3초 더 김'));
  await wait(() => {
    headingHas('L1', '중앙 2초 (1/2)');
    headingHas('L1', '중앙 5초 (1/1)');
  });
  expect(host.querySelector('[data-compare-result] button strong:first-child')?.textContent).toBe('Lot B가 3초 더 김');
  expect(read.mock.calls.filter(([req]) => req.endpoint === 'mcc.lotVisits').map(([req]) => req.params))
    .toEqual([{ visitId: 'first' }, { visitId: 'third' }]);
  act(() => compare()?.focus());
  key(compare(), 'ArrowDown'); key(compare(), 'Enter');
  await wait(() => seen('W3 · 5초'));
});

it('leaves the first Lot usable when the other Lot fails and retries only the failed read', async () => {
  let fail = true;
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => req.endpoint === 'mcc.visitMotions' &&
    (req.params as { visitIds: string[] }).visitIds.includes('third') && fail
    ? { ...accepted(null), outcome: 'error' }
    : reply(req));
  load(read); await open(); await selected(); await chooseLastInTimeline();
  await addLotFromTimeline();
  await wait(() => seen('L2 데이터를 읽지 못했습니다.'));
  headingHas('L1', '중앙 2초 (1/2)');
  fail = false;
  click('다시 시도');
  await wait(() => seen('Lot B가 3초 더 김'));
  expect(read.mock.calls.filter(([req]) => req.endpoint === 'mcc.lotVisits')).toHaveLength(2);
});

it('keeps one copy when a new seed turns out to be another wafer of the same Lot pass', async () => {
  let finishFirst: (() => void) | undefined;
  const same = visits.map(visit => ({ ...visit, lotId: 'L1' }));
  load(async req => {
    if (req.endpoint === 'mcc.lotVisits') {
      const data = accepted(packColumnarRows(same, { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
      if ((req.params as { visitId: string }).visitId === 'first') {
        return new Promise(resolve => { finishFirst = () => resolve(data); });
      }
      return data;
    }
    return reply(req);
  });
  await open(); await wait(() => expect(!!finishFirst).toBe(true));
  await chooseLastInTimeline();
  await addLotFromTimeline();
  await wait(() => seen('이미 넣은 Lot입니다.'));
  await act(async () => finishFirst?.());
  await wait(() => expect(!!named('L1 제거')).toBe(true));
  click('wafer 비교');
  key(named('wafer 3장'), 'Enter');
  await wait(() => expect([...document.querySelectorAll('[role="menuitemcheckbox"]')]
    .filter(item => item.textContent?.startsWith('W3'))).toHaveLength(1));
});

function chooseFirstLotAgain() {
  act(() => plot()?.focus());
  key(plot(), 'Home');
  key(plot(), 'ArrowRight');
  key(plot(), 'Enter');
}

it.each(['mode', 'step', 'bar', 'picker', 'add', 'remove'] as const)(
  'retires the duplicate Lot notice on %s and lets a new duplicate selection show it again',
  async action => {
    const notice = '이미 넣은 Lot입니다.';
    load(); await open(); await selected();
    expect(host.textContent).not.toContain(notice);
    chooseFirstLotAgain();
    await wait(() => seen(notice));
    switch (action) {
      case 'mode': click('wafer 비교'); break;
      case 'step': click('다음 Motion'); break;
      case 'bar':
        act(() => compare()?.focus());
        key(compare(), 'ArrowRight'); key(compare(), 'Enter');
        break;
      case 'picker':
        key(named('Motion 고르기'), 'Enter');
        await wait(() => expect(named('W1')).toBeDefined());
        act(() => named('W1')?.focus());
        key(named('W1'), 'ArrowRight');
        await wait(() => expect(named('PM 1번째 방문 · Purge 2번째 · 2초')).toBeDefined());
        click('PM 1번째 방문 · Purge 2번째 · 2초');
        break;
      case 'add':
        await chooseLastInTimeline(); await addLotFromTimeline();
        break;
      case 'remove':
        await chooseLastInTimeline(); await addLotFromTimeline();
        await wait(() => seen('Lot B가 3초 더 김'));
        chooseFirstLotAgain();
        await wait(() => seen(notice));
        click('Lot B · L2 제거');
        break;
    }
    await wait(() => expect(host.textContent).not.toContain(notice));
    await chooseLastInTimeline();
    chooseFirstLotAgain();
    await wait(() => seen(notice));
  },
);

it('retires the duplicate Lot notice when the highlight walk chooses a bar of another Lot', async () => {
  const notice = '이미 넣은 Lot입니다.';
  load(); await open(); await selected();
  chooseFirstLotAgain();
  await wait(() => seen(notice));
  key(plot(), 'ContextMenu');
  const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => /^Module .*강조/.test(node.textContent ?? ''));
  await wait(() => expect(!!item()).toBe(true));
  act(() => item()?.click());
  await wait(() => expect(!!named('다음 강조 막대')).toBe(true));
  const place = () => named('다음 강조 막대')?.previousElementSibling?.textContent;
  for (let step = 0; step < 10 && !named('다음 강조 막대')?.matches(':disabled'); step++) {
    const before = place();
    click('다음 강조 막대');
    expect(place(), `press ${step + 1} from ${before}`).not.toBe(before);
  }
  expect(named('다음 강조 막대')?.matches(':disabled')).toBe(true);
  await wait(() => expect(host.textContent).not.toContain(notice));
});

it('keeps a retired duplicate Lot notice hidden after a summary refresh', async () => {
  const notice = '이미 넣은 Lot입니다.';
  let revision = 'v1';
  const read = vi.fn<PlatformAdapter['menuQuery']>(req => req.endpoint === 'mcc.summary'
    ? Promise.resolve(accepted([{ ...pm, moduleName: 'PM1', moduleType: 'PM', from, to,
      version: revision, motion: 'Purge', started: 3, busyMs: 9000 }]))
    : reply(req));
  load(read, true); await open(); await selected();
  chooseFirstLotAgain();
  await wait(() => seen(notice));
  click('wafer 비교');
  await wait(() => expect(host.textContent).not.toContain(notice));
  const before = read.mock.calls.filter(([req]) => req.endpoint === 'mcc.visitMotions').length;
  revision = 'v2';
  click('Reload synthetic summary');
  await wait(() => {
    expect(read.mock.calls.filter(([req]) => req.endpoint === 'mcc.visitMotions').length).toBeGreaterThan(before);
    seen('W1 · 2초');
    expect(host.textContent).not.toContain(notice);
  });
});

it('keeps an unknown Lot as the clicked wafer only', async () => {
  recordCompareFrames();
  load(async req => {
    if (req.endpoint === 'mcc.lotVisits') return accepted(packColumnarRows([
      { ...visits[0]!, lotId: null },
    ], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    if (req.endpoint === 'mcc.visitMotions') return accepted(packColumnarRows([
      { ...bars[0]!, visitId: 'first' },
    ], { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    return reply(req);
  });
  await open(); await selected();
  await wait(() => headingHas('Lot 모름', '중앙 2초 (1/1)'));
  click('wafer 비교');
  expect(!!named('W2 제거')).toBe(false);
});

it('replaces Lot B while its read is pending and ignores its late answer', async () => {
  let finishOld: (() => void) | undefined;
  const fourth = { ...visits[2]!, visitId: 'fourth', waferName: 'W4', lotId: 'L3' };
  const extraBar = { ...bars[2]!, id: 'd', start: origin + 15_000, end: origin + 21_000 };
  load(async req => {
    if (req.endpoint === 'mcc.bars') return accepted(packColumnarRows([...bars, extraBar], { dictionary: MCC_BARS_DICTIONARY }));
    if (req.endpoint === 'mcc.waferVisits') return accepted(packColumnarRows([...visits, fourth], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    if (req.endpoint === 'mcc.waferLinks') return accepted(packColumnarRows(
      [...bars, extraBar].map(({ id }, i) => ({ barId: id, state: 'wafer', visitId: ['first', 'first', 'third', 'fourth'][i] })),
      { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
    if (req.endpoint === 'mcc.lotVisits' && (req.params as { visitId: string }).visitId === 'fourth') {
      return new Promise(resolve => {
        finishOld = () => resolve(accepted(packColumnarRows([fourth], { dictionary: MCC_WAFER_VISITS_DICTIONARY })));
      });
    }
    return reply(req);
  });
  await open(); await selected(); await chooseLastInTimeline();
  await addLotFromTimeline();
  await wait(() => expect(!!finishOld).toBe(true));
  act(() => plot()?.focus());
  key(plot(), 'ArrowLeft'); key(plot(), 'Enter');
  await addLotFromTimeline('Lot B 바꾸기');
  await wait(() => seen('Lot B가 3초 더 김'));
  await act(async () => finishOld?.());
  click('wafer 비교');
  expect(!!named('W4 제거')).toBe(false);
  key(named('wafer 3장'), 'Enter');
  await wait(() => expect(named('W3')?.getAttribute('aria-checked')).toBe('true'));
  expect(!!named('W4 · 읽지 못함') || !!named('W4')).toBe(false);
  await selected();
});

it('keeps a missing visit as a row marked unreadable', async () => {
  load(async req => {
    const result = await reply(req);
    if (req.endpoint !== 'mcc.visitMotions') return result;
    return accepted(packColumnarRows([{ ...pm, id: 'a', visitId: 'first', type: 'bar', start: origin + 2000,
      end: origin + 4000, motion: 'Purge' }], { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
  });
  await open(); await selected();
  click('wafer 비교');
  expect(named('W2 제거')?.getAttribute('aria-description')).toBe('읽지 못함');
  seen('중앙 2초 (1/2)');
});

it('reads at most fifty wafer visits for a Lot and shows how many were left out', async () => {
  const bigLot = [...visits.slice(0, 2), ...Array.from({ length: 50 }, (_, i) =>
    ({ ...visits[0]!, visitId: `extra-${i}`, waferName: `Extra ${i}` }))];
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => req.endpoint === 'mcc.lotVisits'
    ? accepted(packColumnarRows(bigLot, { dictionary: MCC_WAFER_VISITS_DICTIONARY }))
    : reply(req));
  load(read); await open(); await selected();
  seen('L1에서 2장을 뺐습니다.');
  expect((read.mock.calls.find(([req]) => req.endpoint === 'mcc.visitMotions')?.[0].params as { visitIds: string[] }).visitIds).toHaveLength(50);
});

it('reads both the visits and Motions again after a new summary revision', async () => {
  let version = 'v1';
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => req.endpoint === 'mcc.summary'
    ? accepted([{ ...pm, moduleName: 'PM1', moduleType: 'PM', from, to, version, motion: 'Purge', started: 3, busyMs: 9000 }])
    : reply(req));
  load(read, true); await open(); await selected();
  version = 'v2';
  click('Reload synthetic summary');
  await wait(() => {
    for (const endpoint of ['mcc.waferLinks', 'mcc.waferVisits', 'mcc.lotVisits', 'mcc.visitMotions']) {
      expect(read.mock.calls.filter(([req]) => req.endpoint === endpoint), endpoint).toHaveLength(2);
    }
  });
  await selected();
});

it('moves focus to the next chip and keeps the selected place when the wafer is removed', async () => {
  load(); await open(); await selected();
  click('wafer 비교');
  click('W1 제거');
  expect(document.activeElement === named('W2 제거')).toBe(true);
  await selected();
  click('Lot 비교');
  click('L1 제거');
  expect(document.activeElement === named('Lot 추가'), document.activeElement?.textContent ?? '').toBe(true);
  await selected();
});

it.each(['arrives', 'moved', 'missing', 'cleared', 'closed'])('keeps selection and its read notice independent of subsequent actions (%s)', async event => {
  const end = '2026-09-25T10:10:00';
  const chunks = splitMccChunks(origin, wallClockEpochMs(end)!);
  const early = { ...bars[0]!, id: 'early', motion: 'Vent' };
  const late = { ...bars[0]!, start: origin + 65 * 60_000, end: origin + 65 * 60_000 + 2_000 };
  let finish: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.summary') return accepted(chunks.map((chunk, i) => ({
      ...pm, from: chunk.from, to: chunk.to, version: 'v1', moduleName: 'PM1', moduleType: 'PM',
      motion: i === 0 ? 'Vent' : 'Purge', started: i === 1 ? 0 : 1, busyMs: i === 1 ? 0 : 2_000,
    })));
    if (req.endpoint === 'mcc.bars') {
      const start = (req.params as { from: string }).from;
      if (start === from) return new Promise(resolve => {
        finish = () => resolve(accepted(packColumnarRows(event === 'missing' ? [] : [early], { dictionary: MCC_BARS_DICTIONARY })));
      });
      return accepted(packColumnarRows(start === chunks.at(-1)?.from ? [late] : [], { dictionary: MCC_BARS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.waferLinks') return accepted(packColumnarRows([
      { barId: (req.params as { from: string }).from === from ? 'early' : 'a', state: 'wafer', visitId: 'first' },
    ], { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
    if (req.endpoint === 'mcc.lotVisits') return accepted(packColumnarRows([
      { ...visits[0]!, leftAt: late.end },
    ], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    if (req.endpoint === 'mcc.visitMotions') return accepted(packColumnarRows([
      { ...early, visitId: 'first' }, { ...late, visitId: 'first' },
    ], { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    return reply(req);
  }, false, end);
  await open(); await selected();
  click('이전 Motion');
  click('시간선에서 보기');
  await wait(() => seen('시간선에서 Motion 찾는 중'));
  if (event === 'moved') {
    key(plot(), '=', 'Equal');
    seen('시간선에서 Motion 찾는 중');
  }
  if (event === 'cleared') {
    act(() => plot()?.focus());
    key(plot(), 'Escape');
  }
  if (event === 'closed') {
    const more = [...host.querySelectorAll<HTMLButtonElement>('[data-dock-group-menu]')].at(-1);
    act(() => more?.click());
    await wait(() => expect(!!named('삭제')).toBe(true));
    click('삭제');
  }
  if (event === 'cleared') {
    await wait(() => expect(host.textContent).not.toContain('시간선에서 Motion 찾는 중'));
  }
  await wait(() => expect(!!finish).toBe(true));
  await act(async () => finish?.());
  if (event === 'missing') await wait(() => seen('시간선에서 같은 Motion을 찾지 못했습니다.'));
  await wait(() => {
    const status = plot()?.querySelector('[aria-label="선택 요약"]')?.textContent;
    if (event === 'cleared') expect(status).not.toMatch(/Motion (Vent|Purge)/u);
    else if (event === 'missing') expect(status).not.toContain('Motion Purge');
    else expect(status).toContain('Motion Vent');
  });
});

it.each(['time only', 'time across a hidden height step'] as const)('undoes Lot %s from wafer', async history => {
  const frames = recordCompareFrames();
  load(); await open(); await selected();
  const undo = () => [...compare()!.querySelectorAll('button')].find(button => button.getAttribute('aria-label')?.includes('되돌리기'));
  const available = (enabled: boolean) => wait(() => expect(undo()?.getAttribute('aria-disabled')).toBe(String(!enabled)));
  const zoom = () => key(compare(), '=', 'Equal');
  const back = () => act(() => undo()?.click());
  await wait(() => {
    expect(frames.labels()).toContain('30초');
    expect(frames.pitch()).toBe('40px');
  });
  const wholeTime = frames.timeTicks();
  zoom();
  await available(true);
  await wait(() => expect(frames.timeTicks()).not.toEqual(wholeTime));
  const lotZoom = frames.timeTicks();
  expect(frames.pitch()).toBe('40px');
  if (history !== 'time only') {
    act(() => {
      for (const event of ['keydown', 'keyup']) {
        compare()?.dispatchEvent(new KeyboardEvent(event, { key: 'ArrowUp', code: 'ArrowUp', shiftKey: true, bubbles: true }));
      }
    });
    await wait(() => expect(parseFloat(frames.pitch() ?? '')).toBeCloseTo(46));
  }
  click('wafer 비교');
  await wait(() => expect(frames.pitch()).toBe('80px'));
  await available(true);
  if (history !== 'time only') {
    await wait(() => expect(frames.timeTicks()).toEqual(lotZoom));
    zoom();
    await wait(() => expect(frames.timeTicks()).not.toEqual(lotZoom));
    back();
    await available(true);
    await wait(() => expect(frames.timeTicks()).toEqual(lotZoom));
  }
  back();
  await available(false);
  await wait(() => {
    expect(frames.labels()).toContain('30초');
    expect(frames.timeTicks()).toEqual(wholeTime);
    expect(frames.pitch()).toBe('80px');
  });
  click('Lot 비교');
  await available(history !== 'time only');
  if (history !== 'time only') back();
  await wait(() => {
    expect(frames.labels()).toContain('30초');
    expect(frames.pitch()).toBe('40px');
  });
  await available(false);
});

it.each(['rows only', 'rows and time'] as const)('undoes a Lot step with %s in its owning mode', async parts => {
  const frames = recordCompareFrames();
  load(); await open(); await selected();
  const undo = () => [...compare()!.querySelectorAll('button')].find(button => button.getAttribute('aria-label')?.includes('되돌리기'));
  const available = (enabled: boolean) => wait(() => expect(undo()?.getAttribute('aria-disabled')).toBe(String(!enabled)));
  await wait(() => expect(frames.pitch()).toBe('40px'));
  await wait(() => expect(frames.timeTicks().map(({ text }) => text)).toContain('30초'));
  const wholeTime = frames.timeTicks();
  if (parts === 'rows only') {
    act(() => {
      for (const event of ['keydown', 'keyup']) {
        compare()?.dispatchEvent(new KeyboardEvent(event, { key: 'ArrowUp', code: 'ArrowUp', shiftKey: true, bubbles: true }));
      }
    });
  } else {
    key(compare(), 'ArrowRight');
    key(compare(), 'Enter');
    key(compare(), 'Enter');
  }
  await available(true);
  await wait(() => expect(parseFloat(frames.pitch() ?? '')).toBeGreaterThan(40));
  click('wafer 비교');
  await available(parts === 'rows and time');
  if (parts === 'rows and time') {
    await wait(() => {
      expect(frames.timeTicks().length).toBeGreaterThan(0);
      expect(frames.timeTicks()).not.toEqual(wholeTime);
    });
    act(() => undo()?.click());
    await wait(() => expect(frames.timeTicks()).toEqual(wholeTime));
  }
  await wait(() => expect(frames.pitch()).toBe('80px'));
  click('Lot 비교');
  await available(parts === 'rows only');
  if (parts === 'rows only') act(() => undo()?.click());
  await wait(() => {
    expect(frames.pitch()).toBe('40px');
    expect(frames.labels()).toContain('30초');
  });
});

it.each(['rows only', 'rows and time', 'excluded saved wafer'] as const)(
  'restores the Lot top row after switching modes with %s', async parts => {
    const frames = recordCompareFrames();
    const lot = Array.from({ length: 36 }, (_, index) => index < 2 ? visits[index]! : {
      ...visits[0]!, visitId: `extra-${index}`, waferName: `W${String(index + 10).padStart(2, '0')}`,
    });
    load(async req => req.endpoint === 'mcc.lotVisits'
      ? accepted(packColumnarRows(lot, { dictionary: MCC_WAFER_VISITS_DICTIONARY }))
      : reply(req));
    await open(); await selected();
    const scroll = () => compare()?.querySelector<HTMLElement>('.overflow-y-auto');
    const moveTop = (offset: number) => act(() => {
      const box = scroll();
      if (!box) throw new Error('Missing Lot scroll box');
      box.scrollTop = offset;
      box.dispatchEvent(new Event('scroll'));
    });
    const undo = () => compare()?.querySelector<HTMLButtonElement>('[aria-label="보기 되돌리기"]');
    const enabled = (value: boolean) => wait(() => expect(undo()?.getAttribute('aria-disabled')).toBe(String(!value)));
    await wait(() => expect(parseFloat(frames.pitch() ?? '')).toBeGreaterThan(300));
    const pitch = frames.pitch();
    // The Lot heading and its spacer precede W1, then W2.
    moveTop(20);
    await wait(() => expect(scroll()?.scrollTop).toBe(20));
    if (parts === 'rows only') {
      act(() => {
        for (const event of ['keydown', 'keyup']) {
          compare()?.dispatchEvent(new KeyboardEvent(event, { key: 'ArrowUp', code: 'ArrowUp', shiftKey: true, bubbles: true }));
        }
      });
    } else {
      key(compare(), 'ArrowRight');
      key(compare(), 'Enter');
      key(compare(), 'Enter');
    }
    await enabled(true);
    await wait(() => expect(parseFloat(frames.pitch() ?? '')).toBeGreaterThan(parseFloat(pitch ?? '')));
    const stride = parseFloat(frames.pitch() ?? '') / parseFloat(pitch ?? '') * 10;
    moveTop(3 * stride);
    await wait(() => expect(scroll()?.scrollTop).toBe(3 * stride));
    click('wafer 비교');
    await enabled(parts !== 'rows only');
    if (parts === 'excluded saved wafer') {
      click('W1 제거');
      await wait(() => {
        expect(named('W1 제거')).toBeUndefined();
        expect(named('W2 제거')).toBeDefined();
      });
    }
    if (parts !== 'rows only') act(() => undo()?.click());
    click('Lot 비교');
    await enabled(parts === 'rows only');
    if (parts === 'rows only') act(() => undo()?.click());
    // Excluding W1 moves W2 into the first wafer slot. Otherwise that slot is still W1.
    await wait(() => expect(scroll()?.scrollTop).toBe(20));
  },
);

it('keeps the shared zoom and its step when the summary is read again', async () => {
  const frames = recordCompareFrames();
  let version = 'v1';
  const read = vi.fn<PlatformAdapter['menuQuery']>(async req => req.endpoint === 'mcc.summary'
    ? accepted([{ ...pm, moduleName: 'PM1', moduleType: 'PM', from, to, version, motion: 'Purge', started: 3, busyMs: 9000 }])
    : reply(req));
  load(read, true); await open(); await selected();
  const undo = () => [...compare()!.querySelectorAll('button')].find(button => button.getAttribute('aria-label')?.includes('되돌리기'));
  const available = (enabled: boolean) => wait(() => expect(undo()?.getAttribute('aria-disabled')).toBe(String(!enabled)));
  click('wafer 비교');
  key(compare(), '=', 'Equal');
  await available(true);
  version = 'v2';
  click('Reload synthetic summary');
  await wait(() => expect(read.mock.calls.filter(([req]) => req.endpoint === 'mcc.visitMotions')).toHaveLength(2));
  await selected();
  await available(true);
  click('Lot 비교');
  await available(true);
  act(() => undo()?.click());
  await available(false);
  await wait(() => expect(frames.labels()).toContain('30초'));
});

it.each([
  ['Module', 'wafer', 'ready'], ['Module', 'wafer', 'lost links'], ['wafer', 'Module', 'ready'], ['wafer', 'Module', 'lost links'],
] as const)('continues a pending jump from %s to %s with %s without taking focus', async (fromBasis, toBasis, outcome) => {
  const end = '2026-09-25T10:10:00';
  const chunks = splitMccChunks(origin, wallClockEpochMs(end)!);
  const early = { ...bars[0]!, id: 'early', motion: 'Vent' };
  const late = { ...bars[0]!, start: origin + 65 * 60_000, end: origin + 65 * 60_000 + 2_000 };
  let finish: (() => void) | undefined;
  load(async req => {
    const start = (req.params as { from?: string }).from;
    if (req.endpoint === 'mcc.summary') return accepted(chunks.map((chunk, i) => ({
      ...pm, ...chunk, version: 'v1', moduleName: 'PM1', moduleType: 'PM',
      motion: i === 0 ? 'Vent' : 'Purge', started: i === 1 ? 0 : 1, busyMs: i === 1 ? 0 : 2_000,
    })));
    if (req.endpoint === 'mcc.bars') {
      if (start === from) return new Promise(resolve => {
        finish = () => resolve(accepted(packColumnarRows([early], { dictionary: MCC_BARS_DICTIONARY })));
      });
      return accepted(packColumnarRows(start === chunks.at(-1)?.from ? [late] : [], { dictionary: MCC_BARS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.waferLinks') {
      if (start === from && outcome === 'lost links') return { ...accepted(null), outcome: 'error' };
      return accepted(packColumnarRows(
        start === chunks[1]?.from ? [] : [{ barId: start === from ? 'early' : 'a', state: 'wafer', visitId: 'first' }],
        { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.lotVisits') return accepted(packColumnarRows([
      { ...visits[0]!, leftAt: late.end },
    ], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    if (req.endpoint === 'mcc.visitMotions') return accepted(packColumnarRows([
      { ...early, visitId: 'first' }, { ...late, visitId: 'first' },
    ], { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    return reply(req);
  }, false, end, fromBasis === 'Module' ? 'module' : 'wafer');
  await open(); await selected();
  click('이전 Motion');
  click('시간선에서 보기');
  await wait(() => {
    seen('시간선에서 Motion 찾는 중');
    expect(finish).toBeDefined();
  });
  const timeWindow = () => {
    const slider = plot()?.querySelector('[role="slider"][aria-label^="전체 기간"]');
    return [slider?.getAttribute('aria-valuenow'), slider?.getAttribute('aria-valuemax')];
  };
  const before = timeWindow();
  expect(before.every(value => value != null)).toBe(true);
  await switchRows(fromBasis, toBasis);
  expect(document.activeElement).toBe(named(`행 기준: ${toBasis}`));
  expect(timeWindow()).toEqual(before);
  seen('시간선에서 Motion 찾는 중');
  await act(async () => finish?.());
  await wait(() => {
    const missing = toBasis === 'wafer' && outcome === 'lost links';
    expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('Motion Vent');
    expect(document.activeElement).toBe(named(`행 기준: ${toBasis}`));
    expect(timeWindow()).toEqual(before);
    expect(host.textContent).not.toContain('시간선에서 Motion 찾는 중');
    expect(host.textContent?.includes('시간선에서 같은 Motion을 찾지 못했습니다.')).toBe(missing);
  });
});

it.each([
  ...(['ready', 'error', 'missing'] as const).flatMap(outcome =>
    MCC_MODULE_BASES.flatMap(basis => (['visible', 'stack'] as const).map(layout => [outcome, layout, basis] as const)),
  ),
  ['cleared', 'visible', 'module'] as const,
])('settles a Module jump when its destination becomes %s (%s, %s)', async (outcome, layout, basis) => {
  if (layout === 'stack') vi.stubGlobal('localStorage', memoryStorage());
  const end = '2026-09-25T10:10:00';
  const chunks = splitMccChunks(origin, wallClockEpochMs(end)!);
  const early = { ...bars[0]!, id: 'early', motion: 'Vent' };
  const late = { ...bars[0]!, start: origin + 65 * 60_000, end: origin + 65 * 60_000 + 2_000 };
  let finish: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.summary') return accepted(chunks.map((chunk, i) => ({
      ...pm, from: chunk.from, to: chunk.to, version: 'v1', moduleName: 'PM1', moduleType: 'PM',
      motion: i === 0 ? 'Vent' : 'Purge', started: i === 1 ? 0 : 1, busyMs: i === 1 ? 0 : 2_000,
    })));
    const start = (req.params as { from?: string }).from;
    if (req.endpoint === 'mcc.bars') {
      if (start === from) return new Promise(resolve => {
        finish = () => resolve(outcome === 'error' ? { ...accepted(null), outcome: 'error' }
          : accepted(packColumnarRows(outcome === 'missing' ? [] : [early], { dictionary: MCC_BARS_DICTIONARY })));
      });
      return accepted(packColumnarRows(start === chunks.at(-1)?.from ? [late] : [],
        { dictionary: MCC_BARS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.waferLinks') return accepted(packColumnarRows(
      start === chunks.at(-1)?.from ? [{ barId: 'a', state: 'wafer', visitId: 'first' }] : [],
      { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
    if (req.endpoint === 'mcc.waferVisits' || req.endpoint === 'mcc.lotVisits') return accepted(packColumnarRows([
      { ...visits[0]!, leftAt: late.end },
    ], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    if (req.endpoint === 'mcc.visitMotions') return accepted(packColumnarRows([
      { ...early, visitId: 'first' }, { ...late, visitId: 'first' },
    ], { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    return reply(req);
  }, false, end, basis);
  await wait(() => expect(finish).toBeDefined());
  if (layout === 'stack') {
    await wait(() => expect(named('높이 방식')).toBeDefined());
    key(named('높이 방식'), 'Enter');
    await wait(() => expect(named('아래로 쌓기')).toBeDefined());
    click('아래로 쌓기');
  }
  await open(); await selected();
  click('이전 Motion');
  const timeWindow = () => {
    const slider = plot()?.querySelector('[role="slider"][aria-label^="전체 기간"]');
    return [slider?.getAttribute('aria-valuenow'), slider?.getAttribute('aria-valuemax')];
  };
  const selection = () => plot()?.querySelector('[aria-label="선택 요약"]')?.textContent;
  key(plot(), '=', 'Equal');
  await wait(() => expect(timeWindow().every(value => value != null)).toBe(true));
  const before = timeWindow();
  expect(before.every(value => value != null)).toBe(true);
  click('시간선에서 보기');
  await wait(() => {
    seen('시간선에서 Motion 찾는 중');
    expect(timeWindow()).not.toEqual(before);
    expect(selection()).toBe('고른 막대를 아직 읽지 못했습니다.');
    expect(document.activeElement).toBe(plot());
  });
  if (outcome === 'cleared') {
    key(plot(), 'Escape');
    await wait(() => {
      expect(selection()).toBe('선택 없음');
      expect(host.textContent).not.toContain('시간선에서 Motion 찾는 중');
    });
  }
  await act(async () => finish?.());
  await wait(() => {
    expect(host.textContent).not.toContain('시간선에서 Motion 찾는 중');
    if (outcome === 'cleared') {
      expect(selection()).toBe('선택 없음');
    } else if (outcome === 'ready') {
      expect(selection()).toContain('Motion Vent');
    } else {
      seen('시간선에서 같은 Motion을 찾지 못했습니다.');
      expect(selection()).toBe('고른 막대를 아직 읽지 못했습니다.');
    }
  });
  act(() => plot()?.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
  })));
  await wait(() => {
    expect(timeWindow()).toEqual(before);
    if (outcome === 'ready') expect(selection()).toContain('09:00:02');
    else expect(selection()).not.toContain('10:05:00');
  });
});

it.each((['ready', 'failed', 'missing links', 'missing visit', 'retired version', 'failed bars', 'missing bar', 'refused'] as const).flatMap(outcome =>
  (outcome === 'refused' ? ['visible'] as const : ['visible', 'hidden', 'maximized', 'stack', 'maximized after', 'row only', 'basis switch', 'retry another chunk', 'shared ready', 'shared held'] as const)
    .filter(layout => !['row only', 'basis switch', 'retry another chunk', 'shared ready', 'shared held'].includes(layout) || outcome === 'ready').map(layout => [outcome, layout] as const),
))('settles a wafer jump with %s at the target (%s)', async (outcome, layout) => {
  if (layout === 'stack') vi.stubGlobal('localStorage', memoryStorage());
  const end = '2026-09-25T10:10:00';
  const chunks = splitMccChunks(origin, wallClockEpochMs(end)!);
  const early = { ...bars[0]!, id: 'early', motion: 'Vent' };
  const late = { ...bars[0]!, start: origin + 65 * 60_000, end: origin + 65 * 60_000 + 2_000 };
  const shared = layout === 'shared ready' || layout === 'shared held';
  const separated = shared || layout === 'row only' || layout === 'basis switch';
  if (separated) {
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('overflow-clip') ? (shared ? 64 : 88) : 0;
    });
  }
  const targetVisit = separated ? 'target' : 'first';
  const testVisits = [{ ...visits[0]!, leftAt: late.end }];
  if (separated) {
    testVisits.push(...Array.from({ length: 6 }, (_, i) => ({
      ...visits[0]!, visitId: i === 5 ? targetVisit : `filler-${i}`, waferName: `Z${i}`,
      enteredAt: origin + i, leftAt: late.end,
    })));
  }
  let middleReads = 0;
  let finish: (() => void) | undefined;
  load(async req => {
    const start = (req.params as { from?: string }).from;
    const last = start === chunks.at(-1)?.from;
    if (req.endpoint === 'mcc.summary') return accepted(chunks.map((chunk, i) => ({
      ...pm, ...chunk, version: 'v1', moduleName: 'PM1', moduleType: 'PM',
      motion: i === 0 ? 'Vent' : 'Purge', started: i === 1 ? 0 : 1, busyMs: i === 1 ? 0 : 2_000,
    })));
    if (req.endpoint === 'mcc.bars') {
      if (start === from && (outcome === 'failed bars' || outcome === 'missing bar' || layout === 'basis switch')) {
        return new Promise(resolve => {
          finish = () => resolve(outcome === 'failed bars' ? { ...accepted(null), outcome: 'error' }
            : accepted(packColumnarRows(layout === 'basis switch' ? [early] : [], { dictionary: MCC_BARS_DICTIONARY })));
        });
      }
      return accepted(packColumnarRows(start === from ? [early] : last ? [late] : [], { dictionary: MCC_BARS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.waferLinks') {
      const links = (id: string, visitId = 'first') => packColumnarRows(
        [{ barId: id, state: 'wafer', visitId }], { dictionary: MCC_WAFER_LINKS_DICTIONARY });
      const empty = packColumnarRows([], { dictionary: MCC_WAFER_LINKS_DICTIONARY });
      if (layout === 'retry another chunk' && start === chunks[1]?.from && ++middleReads === 1) {
        return { ...accepted(null), outcome: 'error' };
      }
      if (shared && start === from) {
        const copies = accepted(packColumnarRows(['first', targetVisit].map(visitId => ({
          barId: early.id, state: 'wafer', visitId,
        })), { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
        if (layout === 'shared ready') return copies;
        return new Promise(resolve => { finish = () => resolve(copies); });
      }
      if (start !== from || outcome === 'failed bars' || outcome === 'missing bar') return accepted(last ? links(late.id) : empty);
      if (layout === 'basis switch') return accepted(links(early.id, targetVisit));
      return new Promise(resolve => {
        finish = () => resolve(outcome === 'refused' ? refusal : outcome === 'failed' || outcome === 'retired version'
          ? { ...accepted(null), outcome: 'error', message: outcome === 'retired version' ? 'chunk_version_changed' : undefined }
          : accepted(outcome === 'missing links' ? empty : links(early.id, outcome === 'missing visit' ? 'unknown' : targetVisit)));
      });
    }
    if (req.endpoint === 'mcc.waferVisits' || req.endpoint === 'mcc.lotVisits') return accepted(packColumnarRows(testVisits, { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    if (req.endpoint === 'mcc.visitMotions') return accepted(packColumnarRows([
      ...(shared ? [{ ...early, visitId: 'first' }] : []),
      { ...early, visitId: targetVisit },
      ...(separated ? [{ ...late, id: 'target-purge', start: early.end, end: early.end + 2_000, visitId: targetVisit }] : []),
      { ...late, visitId: 'first' },
    ], { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    return reply(req);
  }, false, end, layout === 'basis switch' || shared ? 'module' : 'wafer');
  if (!shared) await wait(() => expect(finish).toBeDefined());
  if (layout === 'stack') {
    await wait(() => expect(named('높이 방식')).toBeDefined());
    key(named('높이 방식'), 'Enter');
    await wait(() => expect(named('아래로 쌓기')).toBeDefined());
    click('아래로 쌓기');
  }
  if (shared) {
    await chooseMain(2);
    await addPanel();
  } else await open();
  await selected();
  if (shared) {
    await switchRows('Module', 'wafer');
    if (layout === 'shared held') await wait(() => expect(finish).toBeDefined());
  }
  const workspace = host.querySelector('[data-panel-workspace]');
  expect(workspace?.getAttribute('data-workspace-mode')).toBe(layout === 'stack' ? 'stack' : 'fit');
  const timelineTab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
    .find(node => node.textContent?.trim() === 'Motion 시간선');
  expect(timelineTab).toBeDefined();
  if (layout === 'stack') {
    vi.spyOn(timelineTab!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ y: -400, height: 30 }));
  }
  const focusPlot = layout === 'stack' ? vi.spyOn(plot()!, 'focus') : undefined;
  if (separated) {
    click('다음 wafer');
    await wait(() => seen('Z5 ·'));
  }
  click('이전 Motion');
  const timeWindow = () => {
    const slider = plot()?.querySelector('[role="slider"][aria-label^="전체 기간"]');
    return [slider?.getAttribute('aria-valuenow'), slider?.getAttribute('aria-valuemax')];
  };
  const selection = () => plot()?.querySelector('[aria-label="선택 요약"]')?.textContent;
  const initial = timeWindow();
  if (separated) {
    click('전체 시간');
    await wait(() => expect(timeWindow()).toEqual([String(origin), String(origin)]));
  } else {
    key(plot(), '=', 'Equal');
    await wait(() => {
      expect(timeWindow().every(value => value != null)).toBe(true);
      expect(timeWindow()).not.toEqual(initial);
    });
  }
  const scroller = () => plot()?.querySelector<HTMLElement>('.overflow-y-auto');
  const beforeRow = scroller()?.scrollTop;
  const before = timeWindow();
  if (layout === 'maximized') {
    click('wafer / Lot 비교 최대화');
    await wait(() => expect(plot()?.closest('[aria-hidden="true"]')).toBeTruthy());
  }
  click('시간선에서 보기');
  if (shared) {
    await wait(() => expect(scroller()?.scrollTop).toBe(6 * 24));
    const target = scroller()?.scrollTop;
    await act(async () => finish?.());
    await wait(() => {
      expect(host.textContent).not.toContain('시간선에서 Motion 찾는 중');
      expect(scroller()?.scrollTop).toBe(target);
    });
    const undo = () => plot()?.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
    }));
    act(() => { expect(undo()).toBe(false); });
    await wait(() => {
      expect(scroller()?.scrollTop).toBe(beforeRow);
      expect(timeWindow()).toEqual(before);
    });
    act(() => { expect(undo()).toBe(false); });
    await wait(() => expect(timeWindow()).toEqual(initial));
    return;
  }
  if (layout === 'row only') {
    expect(timeWindow()).toEqual(before);
    await wait(() => expect(scroller()?.scrollTop).toBeGreaterThan(beforeRow ?? 0));
  }
  if (layout === 'maximized') expect(document.activeElement).toBe(plot());
  await wait(() => {
    seen('시간선에서 Motion 찾는 중');
    if (separated) expect(timeWindow()).toEqual(before);
    else expect(timeWindow()).not.toEqual(before);
    expect(document.activeElement).toBe(plot());
  });
  if (layout === 'maximized after') {
    if (outcome !== 'failed bars' && outcome !== 'missing bar') expect(selection()).toContain('Motion Vent');
    click('wafer / Lot 비교 최대화');
    await wait(() => expect(plot()?.closest('[aria-hidden="true"]')).toBeTruthy());
  }
  if (layout === 'stack') expect(focusPlot).toHaveBeenCalledWith();
  const panel = plot()?.closest('[data-dock-panel]');
  if (layout === 'hidden') {
    expect(panel).toBeTruthy();
    act(() => panel?.setAttribute('hidden', ''));
    act(() => named('다음 Motion')?.focus());
  }
  if (layout === 'basis switch') {
    await switchRows('Module', 'wafer');
    expect(scroller()?.scrollTop).toBe(0);
  }
  const centered = timeWindow();
  if (layout === 'retry another chunk') {
    const reload = () => [...plot()!.parentElement!.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent?.trim() === '다시 읽기');
    await wait(() => expect(reload()).toBeDefined());
    act(() => reload()?.click());
    await wait(() => expect(middleReads).toBe(2));
    expect(timeWindow()).toEqual(centered);
    seen('시간선에서 Motion 찾는 중');
  }
  await act(async () => finish?.());
  for (let i = 0; i < 5; i++) await act(async () => { vi.advanceTimersToNextFrame(); });
  if (layout === 'hidden') act(() => panel?.removeAttribute('hidden'));
  if (layout === 'maximized after') click('원래 크기로');
  await wait(() => {
    expect(host.textContent).not.toContain('시간선에서 Motion 찾는 중');
    if (outcome === 'ready') expect(selection()).toContain('Motion Vent');
    if (outcome === 'refused') {
      seen('비교 데이터를 볼 권한이 없습니다.');
      expect(selection()).toContain('Motion Vent');
    }
    expect(host.textContent?.includes('시간선에서 같은 Motion을 찾지 못했습니다.')).toBe(outcome !== 'ready' && outcome !== 'refused');
    expect(timeWindow()).toEqual(centered);
    if (layout === 'hidden') expect(document.activeElement).toBe(named('다음 Motion'));
    else if (layout === 'basis switch') expect(document.activeElement).toBe(named('행 기준: wafer'));
    else if (layout !== 'maximized after') expect(document.activeElement).toBe(plot());
  });
  if (layout === 'basis switch') {
    // The first visit stays in the full-period window. The default position would be row 0.
    expect(scroller()?.scrollTop).toBeGreaterThanOrEqual(5 * 24);
    return;
  }
  act(() => plot()?.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
  })));
  await wait(() => {
    expect(timeWindow()).toEqual(before);
    if (outcome === 'ready') expect(selection()).toContain('Motion Vent');
    if (layout === 'row only') expect(scroller()?.scrollTop).toBe(beforeRow);
  });
});

it('starts each time basis whole and restores its own undo history', async () => {
  const frames = recordCompareFrames();
  load(); await open(); await selected();
  const undo = () => [...compare()!.querySelectorAll('button')].find(button => button.getAttribute('aria-label')?.includes('되돌리기'));
  const zoom = () => key(compare(), '=', 'Equal');
  await wait(() => expect(frames.labels()).toContain('30초'));
  zoom();
  await wait(() => expect(undo()).toBeTruthy());
  click('시작 맞춤');
  await wait(() => expect(undo()?.getAttribute('aria-disabled') ?? 'true').toBe('true'));
  await selected();
  zoom();
  await wait(() => expect(undo()?.getAttribute('aria-disabled')).not.toBe('true'));
  click('경과 시간');
  await wait(() => expect(undo()?.getAttribute('aria-disabled')).not.toBe('true'));
  act(() => undo()?.click());
  await wait(() => expect(frames.labels()).toContain('30초'));
  click('시작 맞춤');
  await wait(() => expect(undo()?.getAttribute('aria-disabled')).not.toBe('true'));
});

it('names both Lots immediately and shows which Lot is still reading Motions', async () => {
  let finish: (() => void) | undefined;
  load(req => req.endpoint === 'mcc.visitMotions' && (req.params as { visitIds: string[] }).visitIds.includes('third')
    ? new Promise(resolve => { finish = () => { void reply(req).then(resolve); }; }) : reply(req));
  await open(); await selected(); await chooseLastInTimeline(); await addLotFromTimeline();
  await wait(() => expect(!!finish).toBe(true));
  await wait(() => {
    expect(named('Lot A · L1 제거')?.textContent).toContain('Lot A · L1');
    expect(named('Lot B · L2 제거')?.textContent).toContain('L2 · 읽는 중');
    headingHas('Lot A · L1', '중앙 2초 (1/2)');
  });
  await act(async () => finish?.());
  await wait(() => {
    expect(named('Lot B · L2 제거')?.textContent).not.toContain('읽는 중');
    headingHas('Lot B · L2', '중앙 5초 (1/1)');
  });
});

it.each([-1, 0, 1])('uses the exact sign of the Lot and wafer differences (%s)', async sign => {
  const frames = recordCompareFrames();
  load(req => req.endpoint === 'mcc.visitMotions' && (req.params as { visitIds: string[] }).visitIds.includes('third')
    ? Promise.resolve(accepted(packColumnarRows([{ ...bars[2]!, end: bars[2]!.start + 2000 + sign * 30, visitId: 'third' }], {
        dictionary: MCC_VISIT_MOTIONS_DICTIONARY,
      }))) : reply(req));
  await open(); await selected(); await chooseLastInTimeline(); await addLotFromTimeline();
  await wait(() => seen(sign ? `Lot ${sign > 0 ? 'B' : 'A'}가 0.1초 미만 더 김` : '차이 없음'));
  click('wafer 비교');
  await wait(() => {
    seen(sign ? `중앙값보다 ${sign > 0 ? '−' : '+'}0.1초 미만` : '중앙값과 같음');
    if (sign) expect(frames.labels()).toEqual(expect.arrayContaining(['+0.1초 미만', '−0.1초 미만']));
  });
});

it('makes a wafer without a matching bar readable in the Timeline table', async () => {
  const unknown = { ...visits[0]!, visitId: 'unknown', waferName: 'W4', leftAt: null, leftState: 'unknown' };
  const unread = { ...visits[0]!, visitId: 'unread', waferName: 'W5' };
  load(req => {
    if (req.endpoint === 'mcc.lotVisits') return Promise.resolve(accepted(packColumnarRows(
      [...visits.slice(0, 2), unknown, unread], { dictionary: MCC_WAFER_VISITS_DICTIONARY },
    )));
    if (req.endpoint === 'mcc.visitMotions') return Promise.resolve(accepted(packColumnarRows([
      { ...bars[0]!, visitId: 'first' },
      { ...bars[1]!, motion: 'Vent', visitId: 'second' },
      { ...bars[2]!, motion: 'Vent', visitId: 'unknown' },
    ], { dictionary: MCC_VISIT_MOTIONS_DICTIONARY })));
    return reply(req);
  });
  await open(); await selected();
  click('모두 합계');
  const tableToggle = () => host.querySelector<HTMLButtonElement>('button:not([disabled])[aria-label="표로 보기"]');
  await wait(() => expect(tableToggle()).toBeTruthy());
  act(() => tableToggle()?.click());
  await wait(() => {
    const table = compare()?.querySelector('table');
    expect(table?.textContent).toContain('PM 1번째 방문 · Purge 1번째');
    const displayed = Object.fromEntries([...table?.tBodies[0]?.rows ?? []].map(row => [...row.cells].map(cell => cell.textContent)));
    expect(displayed).toEqual({ W1: '2초 · 1번', W2: '없음', W4: '모름', W5: '읽지 못함' });
  });
});

it('omits the extrema legend when the comparable values tie', async () => {
  load(); await open(); await selected();
  key(named('보기'), 'Enter');
  await wait(() => expect(!!named('최소·최대: 끔')).toBe(true));
  click('최소·최대: 끔');
  await wait(() => expect(compare()?.textContent).not.toMatch(/실선 최대|점선 최소/u));
});

it.each(['remove', 'replace'])('keeps the place when asked to %s the Lot of a non-seed bar during a refresh', async action => {
  let version = 'v1';
  let finish: (() => void) | undefined;
  const member = { ...visits[2]!, visitId: 'fourth', waferName: 'W4' };
  const replacement = { ...visits[2]!, visitId: 'fifth', waferName: 'W5', lotId: 'L3' };
  const extra = { ...bars[0]!, id: 'extra', start: origin + 6_000, end: origin + 7_000 };
  load(async req => {
    if (req.endpoint === 'mcc.summary') return accepted([
      { ...pm, moduleName: 'PM1', moduleType: 'PM', from, to, version, motion: 'Purge', started: 3, busyMs: 9000 },
    ]);
    if (req.endpoint === 'mcc.bars') return accepted(packColumnarRows(
      [...bars.slice(0, 2), extra, bars[2]!], { dictionary: MCC_BARS_DICTIONARY },
    ));
    if (req.endpoint === 'mcc.waferVisits') return accepted(packColumnarRows([...visits, replacement], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    if (req.endpoint === 'mcc.waferLinks') return accepted(packColumnarRows(
      [...bars, extra].map(({ id }, i) => ({ barId: id, state: 'wafer', visitId: ['first', 'first', 'third', 'fifth'][i] })),
      { dictionary: MCC_WAFER_LINKS_DICTIONARY },
    ));
    if (req.endpoint === 'mcc.lotVisits' && (req.params as { visitId: string }).visitId === 'fifth') {
      return accepted(packColumnarRows([replacement], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.visitMotions' && (req.params as { visitIds: string[] }).visitIds.includes('fifth')) {
      return accepted(packColumnarRows([{ ...extra, visitId: 'fifth' }], { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.lotVisits' && (req.params as { visitId: string }).visitId === 'third') {
      const answer = accepted(packColumnarRows([visits[2]!, member], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
      if (version === 'v2') return new Promise(resolve => { finish = () => resolve(answer); });
      return answer;
    }
    if (req.endpoint === 'mcc.visitMotions' && (req.params as { visitIds: string[] }).visitIds.includes('fourth')) {
      return accepted(packColumnarRows([
        { ...bars[2]!, visitId: 'third' }, { ...bars[2]!, id: 'member', visitId: 'fourth' },
      ], { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    }
    return reply(req);
  }, true);
  await open(); await selected(); await chooseLastInTimeline(); await addLotFromTimeline();
  const result = () => host.querySelector('[data-compare-result]')?.textContent;
  await wait(() => seen('Lot B가 3초 더 김'));
  click('다음 wafer');
  await wait(() => expect(result()).toContain('W4 · 5초'));
  version = 'v2';
  click('Reload synthetic summary');
  await wait(() => {
    expect(!!finish).toBe(true);
    expect(result() ?? '').not.toContain('W4 · 5초');
  });
  if (action === 'remove') {
    click('Lot B · L2 제거');
  } else {
    await chooseLastInTimeline();
    key(plot(), 'ArrowLeft'); key(plot(), 'Enter');
    await addLotFromTimeline('Lot B 바꾸기');
    await wait(() => expect(!!named('Lot B · L3 제거')).toBe(true));
  }
  await selected();
  await chooseLastInTimeline();
  await addLotFromTimeline(action === 'remove' ? 'Lot B 추가' : 'Lot B 바꾸기');
  await act(async () => finish?.());
  await wait(() => {
    seen('Lot B가 3초 더 김');
    expect(result() ?? '').not.toContain('W4 · 5초');
    expect(named('시간선에서 보기')).toBeUndefined();
  });
});

it('uses the same Motion and timeline wording in the comparison controls', async () => {
  load(); await open(); await selected();
  expect(!!named('시간선에서 보기')).toBe(true);
  key(named('정렬: 경로별'), 'Enter');
  await wait(() => expect(!!named('고른 Motion이 긴 순')).toBe(true));
  key(named('고른 Motion이 긴 순'), 'Escape');
  click('시작 맞춤');
  await wait(() => seen('동작 시간만 표시 · 이동·대기 제외 · 빈칸은 시작 위치를 맞춘 간격'));
});

it('puts the result and jump in one lane and opens the complete result from either input', async () => {
  load(); await open(); await selected();
  const result = host.querySelector<HTMLButtonElement>('[data-compare-result] button');
  const jump = named('시간선에서 보기');
  expect(result?.closest('[data-compare-result]')?.parentElement).toBe(jump?.parentElement);
  expect(jump?.parentElement).not.toBe(host.querySelector('[data-compare-motion]'));
  act(() => result?.click());
  await wait(() => expect(document.querySelector('[role="dialog"]')?.textContent).toBe(result?.title));
  key(document.querySelector<HTMLElement>('[role="dialog"]'), 'Escape');
  await wait(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  act(() => result?.focus());
  // jsdom does not activate native buttons from a dispatched key event.
  expect(document.activeElement).toBe(result);
  expect(result?.getAttribute('aria-label')).toBe(result?.title);
});

it('names the Timeline table’s wafer column and identifies both Lots only when present', async () => {
  recordCompareFrames();
  load(); await open(); await selected();
  const table = () => compare()?.querySelector('table');
  const tableToggle = () => host.querySelector<HTMLButtonElement>('button:not([disabled])[aria-label="표로 보기"]');
  await wait(() => expect(tableToggle()).toBeTruthy());
  act(() => tableToggle()?.click());
  await wait(() => {
    expect(table()?.tHead?.rows[0]?.cells[0]?.textContent).toBe('wafer');
    expect([...table()?.tBodies[0]?.rows ?? []].map(row => row.cells[0]?.textContent)).toEqual(['W1', 'W2']);
  });
  await chooseLastInTimeline(); await addLotFromTimeline();
  await wait(() => {
    expect([...table()?.tBodies[0]?.rows ?? []].map(row => row.cells[0]?.textContent))
      .toEqual(['Lot A · L1 · W1', 'Lot A · L1 · W2', 'Lot B · L2 · W3']);
  });
  click('wafer 비교');
  await wait(() => {
    expect([...table()?.tBodies[0]?.rows ?? []].map(row => row.cells[0]?.textContent).sort())
      .toEqual(['Lot A · L1 · W1', 'Lot A · L1 · W2', 'Lot B · L2 · W3']);
  });
});

const sourceCases = [
  ['loading', 'hold', 'hold', 'wafer 연결 확인 중'],
  ['empty links', 'empty', 'ok', 'wafer 연결을 읽지 못했습니다.'],
  ['empty visits', 'ok', 'empty', '일부 시간의 데이터가 바뀌었습니다.'],
  ['links failed', 'error', 'ok', 'wafer 연결을 읽지 못했습니다.'],
  ['visits failed', 'ok', 'error', 'wafer 연결을 읽지 못했습니다.'],
  ['both failed', 'error', 'error', 'wafer 연결을 읽지 못했습니다.'],
  ['failed links with empty visits', 'error', 'empty', 'wafer 연결을 읽지 못했습니다.'],
  ['large links', 'too_large', 'ok', 'wafer 연결이 너무 많습니다.'],
  ['large visits', 'ok', 'too_large', 'wafer 방문이 너무 많습니다.'],
  ['refused links', 'forbidden', 'ok', '비교 데이터를 볼 권한이 없습니다.'],
  ['refused visits', 'ok', 'forbidden', '비교 데이터를 볼 권한이 없습니다.'],
  ['malformed links', 'malformed', 'ok', 'wafer 연결을 읽지 못했습니다.'],
  ['missing visit', 'missing', 'ok', '일부 시간의 데이터가 바뀌었습니다.'],
  ['malformed visits', 'ok', 'malformed', 'wafer 연결을 읽지 못했습니다.'],
] as const;

it.each(MCC_MODULE_BASES.flatMap(basis => sourceCases.flatMap(test =>
  ([false, true] as const).map(visitsFirst => [basis, ...test, visitsFirst] as const),
)))(
  'keeps the %s compare result for %s (%s links, %s visits, %s, visits first %s)',
  async (basis, _name, linkOutcome, visitOutcome, message, visitsFirst) => {
    const held = new Map<string, () => void>();
    load(async req => {
      if (req.endpoint !== 'mcc.waferLinks' && req.endpoint !== 'mcc.waferVisits') return reply(req);
      const outcome = req.endpoint === 'mcc.waferLinks' ? linkOutcome : visitOutcome;
      return new Promise(resolve => {
        held.set(req.endpoint, () => {
          if (outcome === 'ok') void reply(req).then(resolve);
          else if (outcome === 'malformed') resolve(accepted({ count: 1, columns: {} }));
          else if (outcome === 'missing') resolve(accepted(packColumnarRows(bars.map(({ id }) => ({
            barId: id, state: 'wafer', visitId: 'missing',
          })), { dictionary: MCC_WAFER_LINKS_DICTIONARY })));
          else if (outcome !== 'hold') resolve({ ...accepted(null), outcome });
        });
      });
    }, false, to, basis);
    await open();
    await wait(() => expect(held.size).toBe(2));
    const [first, second] = visitsFirst
      ? ['mcc.waferVisits', 'mcc.waferLinks'] as const : ['mcc.waferLinks', 'mcc.waferVisits'] as const;
    const firstOutcome = visitsFirst ? visitOutcome : linkOutcome;
    const firstMessage = firstOutcome === 'forbidden' ? '비교 데이터를 볼 권한이 없습니다.'
      : firstOutcome === 'too_large' ? (visitsFirst ? 'wafer 방문이 너무 많습니다.' : 'wafer 연결이 너무 많습니다.')
      : firstOutcome === 'error' || firstOutcome === 'malformed' || (firstOutcome === 'empty' && !visitsFirst)
        ? 'wafer 연결을 읽지 못했습니다.'
      : 'wafer 연결 확인 중';
    await act(async () => held.get(first)?.());
    await wait(() => seen(firstMessage));
    await act(async () => held.get(second)?.());
    await wait(() => seen(message));
    expect(!!named('다시 시도')).toBe(message === 'wafer 연결을 읽지 못했습니다.');
    expect(!!named('기간 요약 다시 읽기')).toBe(message === '일부 시간의 데이터가 바뀌었습니다.');
  },
);

it('keeps a good links answer when only the visits are asked again from Compare', async () => {
  let failVisits = true;
  const read = vi.fn(async (req: Parameters<typeof reply>[0]) =>
    req.endpoint === 'mcc.waferVisits' && failVisits ? { ...accepted(null), outcome: 'error' as const } : reply(req));
  load(read, false, to, 'module');
  await open();
  await wait(() => seen('wafer 연결을 읽지 못했습니다.'));
  failVisits = false;
  read.mockClear();
  click('다시 시도');
  await selected();
  const asked = read.mock.calls.map(([req]) => req.endpoint);
  expect(asked.filter(endpoint => endpoint === 'mcc.waferVisits')).toHaveLength(1);
  expect(asked).not.toContain('mcc.waferLinks');
});

it.each(
  (['empty', 'malformed', 'error', 'final'] as const).flatMap(linkOutcome =>
    (['held', 'malformed', 'error', 'final'] as const).map(visitOutcome => [linkOutcome, visitOutcome] as const),
  ),
)('classifies and retries %s links with %s visits in Compare', async (linkOutcome, visitOutcome) => {
  const linksRetryable = linkOutcome !== 'final';
  const visitsRetryable = visitOutcome === 'malformed' || visitOutcome === 'error';
  let recovered = false;
  let visitsAsked = 0;
  let linksAsked = 0;
  const read = vi.fn(async (req: Parameters<typeof reply>[0]) => {
    if (req.endpoint === 'mcc.waferLinks') {
      linksAsked += 1;
      if (recovered) return reply(req);
      if (linkOutcome === 'empty') return { ...accepted(null), outcome: 'empty' as const };
      if (linkOutcome === 'malformed') return accepted({ count: 1, columns: {} });
      if (linkOutcome === 'error') return { ...accepted(null), outcome: 'error' as const };
      return { ...accepted(null), outcome: 'error' as const, recovery: { retryable: false } };
    }
    if (req.endpoint === 'mcc.waferVisits') {
      visitsAsked += 1;
      if (recovered) return reply(req);
      if (visitOutcome === 'held') return new Promise<ReturnType<typeof reply>>(() => {});
      if (visitOutcome === 'malformed') return accepted({ count: 1, columns: {} });
      if (visitOutcome === 'error') return { ...accepted(null), outcome: 'error' as const };
      return { ...accepted(null), outcome: 'error' as const, recovery: { retryable: false } };
    }
    return reply(req);
  });
  load(read, false, to, 'module');
  await open();
  await wait(() => {
    expect(linksAsked).toBeGreaterThanOrEqual(1);
    expect(visitsAsked).toBeGreaterThanOrEqual(1);
    seen('wafer 연결을 읽지 못했습니다.');
  });
  const expectButton = linksRetryable || visitsRetryable;
  expect(Boolean(named('다시 시도'))).toBe(expectButton);
  if (!expectButton) return;

  recovered = true;
  read.mockClear();
  click('다시 시도');
  await wait(() => {
    const asked = read.mock.calls.map(([req]) => req.endpoint);
    if (linksRetryable) expect(asked).toContain('mcc.waferLinks');
    if (visitsRetryable) expect(asked).toContain('mcc.waferVisits');
  });
  const asked = read.mock.calls.map(([req]) => req.endpoint);
  expect(asked.includes('mcc.waferLinks')).toBe(linksRetryable);
  expect(asked.includes('mcc.waferVisits')).toBe(visitsRetryable);
});

it('jumps on Module rows after wafer access is retried', async () => {
  let allowed = false;
  load(req => req.endpoint === 'mcc.waferLinks' && !allowed ? Promise.resolve(refusal) : reply(req), false, to, true);
  await wait(() => seen('wafer를 볼 권한 없음'));
  allowed = true;
  click('다시 읽기');
  await wait(() => seen('W1 · L1'));
  key(named('행 기준: wafer'), 'ArrowDown');
  await wait(() => expect(named('Module')).toBeDefined());
  click('Module');
  await open();
  await selected();
  click('시간선에서 보기');
  await wait(() => expect(document.activeElement).toBe(plot()));
  expect(host.textContent).not.toContain('시간선에서 같은 Motion을 찾지 못했습니다.');
});

it.each(['mcc.waferLinks', 'mcc.waferVisits', 'mcc.lotVisits', 'mcc.visitMotions'])(
  'recovers from %s refusal in Compare on Module rows', async endpoint => {
    let allowed = false;
    const read = vi.fn(async (req: Parameters<typeof reply>[0]) =>
      req.endpoint === endpoint && !allowed ? refusal : reply(req));
    load(read, false, to, 'module');
    await open();
    await wait(() => seen('비교 데이터를 볼 권한이 없습니다.'));
    allowed = true;
    click('다시 읽기');
    await selected();
    expect(read.mock.calls.filter(([req]) => req.endpoint === endpoint).length).toBeGreaterThan(1);
  },
);

it('retries refused wafer links from the current selection after switching to Module rows', async () => {
  let allowed = false;
  load(req => req.endpoint === 'mcc.waferLinks' && !allowed ? Promise.resolve(refusal) : reply(req), false, to, true);
  await wait(() => seen('wafer를 볼 권한 없음'));
  key(named('행 기준: wafer'), 'ArrowDown');
  await wait(() => expect(named('Module')).toBeDefined());
  click('Module');
  await open();
  await wait(() => seen('비교 데이터를 볼 권한이 없습니다.'));
  await chooseMain(3);
  await wait(() => expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('09:00:08'));
  allowed = true;
  click('다시 읽기');
  await wait(() => expect(named('L2 제거')).toBeDefined());
  expect(named('L1 제거')).toBeUndefined();
});

it.each(['module', 'wafer'] as const)('reloads the summary for a retired link version on %s rows', async basis => {
  let version = 'v0';
  const versions: string[] = [];
  load(async req => {
    if (req.endpoint === 'mcc.summary') {
      return accepted([{ ...pm, moduleName: 'PM1', moduleType: 'PM', from, to, version, motion: 'Purge', started: 3, busyMs: 9000 }]);
    }
    if (req.endpoint === 'mcc.waferLinks') {
      const requested = (req.params as { version: string }).version;
      versions.push(requested);
      if (requested === 'v1') return { ...accepted(null), outcome: 'error', message: 'chunk_version_changed' };
    }
    return reply(req);
  }, true, to, basis);
  await open();
  await selected();
  version = 'v1';
  click('Reload synthetic summary');
  const compareReload = () => [...host.querySelector('[data-compare-controls]')?.parentElement?.querySelectorAll('button') ?? []]
    .find(button => button.textContent?.trim() === '기간 요약 다시 읽기');
  await wait(() => expect(compareReload()).toBeDefined());
  version = 'v2';
  act(() => compareReload()?.click());
  await wait(() => expect(versions).toEqual(['v0', 'v1', 'v2']));
});

it('clears a comparison jump selection when a complete replacement version removes the bar', async () => {
  let version = 'v1';
  load(async req => {
    if (req.endpoint === 'mcc.summary') return accepted([
      { ...pm, moduleName: 'PM1', moduleType: 'PM', from, to, version, motion: 'Purge', started: 3, busyMs: 9000 },
    ]);
    if ((req.params as { version?: string }).version === 'v2') {
      if (req.endpoint === 'mcc.bars') return accepted(packColumnarRows([bars[0]!], { dictionary: MCC_BARS_DICTIONARY }));
      if (req.endpoint === 'mcc.waferLinks') return accepted(packColumnarRows(
        [{ barId: 'a', state: 'wafer', visitId: 'first' }], { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
    }
    return reply(req);
  }, true, to, 'module');
  await open(); await selected();
  click('다음 Motion');
  click('시간선에서 보기');
  const selection = () => plot()?.querySelector('[aria-label="선택 요약"]')?.textContent;
  await wait(() => expect(selection()).toContain('09:00:03'));
  version = 'v2';
  click('Reload synthetic summary');
  await wait(() => {
    expect(selection()).toBe('선택 없음');
    expect(host.textContent).not.toContain('시간선에서 같은 Motion을 찾지 못했습니다.');
  });
  version = 'v3';
  click('Reload synthetic summary');
  await wait(() => {
    const source = plot()?.querySelector('[role="slider"][aria-label^="전체 기간"]');
    expect(source?.querySelector('[data-timeline-status="loading"]')).toBeNull();
    expect(selection()).toBe('선택 없음');
    expect(host.textContent).not.toContain('시간선에서 같은 Motion을 찾지 못했습니다.');
  });
});

it('keeps plot focus when the jump button is activated without receiving focus', async () => {
  load(reply, false, to, 'module');
  await open(); await selected();
  const jump = named('시간선에서 보기');
  expect(jump).toBeDefined();
  act(() => plot()?.focus());
  act(() => jump?.click());
  await act(async () => { vi.advanceTimersByTime(400); });
  expect(document.activeElement).toBe(plot());
});

it('undoes two ready jumps one at a time with Ctrl+Z', async () => {
  const late = { ...bars[1]!, start: origin + 480_000, end: origin + 482_000 };
  load(async req => {
    if (req.endpoint === 'mcc.bars') return accepted(packColumnarRows([bars[0]!, late], { dictionary: MCC_BARS_DICTIONARY }));
    if (req.endpoint === 'mcc.waferLinks') return accepted(packColumnarRows(
      ['a', 'b'].map(barId => ({ barId, state: 'wafer', visitId: 'first' })), { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
    if (req.endpoint === 'mcc.waferVisits' || req.endpoint === 'mcc.lotVisits') return accepted(packColumnarRows(
      [{ ...visits[0]!, leftAt: late.end }], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    if (req.endpoint === 'mcc.visitMotions') return accepted(packColumnarRows(
      [bars[0]!, late].map(bar => ({ ...bar, visitId: 'first' })), { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    return reply(req);
  }, false, to, 'module');
  await open(); await selected();
  const time = () => {
    const slider = plot()?.querySelector('[role="slider"][aria-label^="전체 기간"]');
    return [slider?.getAttribute('aria-valuenow'), slider?.getAttribute('aria-valuemax')];
  };
  const selection = () => plot()?.querySelector('[aria-label="선택 요약"]')?.textContent;
  const whole = time();
  for (let i = 0; i < 10; i++) key(plot(), '=', 'Equal');
  await wait(() => expect(time()).not.toEqual(whole));
  const before = time();
  click('다음 Motion');
  click('시간선에서 보기');
  await wait(() => {
    expect(time()).not.toEqual(before);
    expect(selection()).toContain('09:08:00');
  });
  const first = time();
  click('이전 Motion');
  click('시간선에서 보기');
  await wait(() => {
    expect(time()).not.toEqual(first);
    expect(selection()).toContain('09:00:02');
  });
  const undo = () => act(() => plot()?.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
  })));
  undo();
  await wait(() => expect(time()).toEqual(first));
  undo();
  await wait(() => expect(time()).toEqual(before));
  expect(selection()).toContain('09:00:02');
});

it.each(['module', 'wafer'] as const)('one Undo restores the window before a ready jump from maximized Compare on %s rows', async basis => {
  const frames = recordCompareFrames();
  load(reply, false, to, basis);
  await open(); await selected();
  click('다음 Motion');
  const window = () => {
    const slider = plot()?.querySelector('[role="slider"][aria-label^="전체 기간"]');
    return [slider?.getAttribute('aria-valuenow'), slider?.getAttribute('aria-valuemax')];
  };
  const whole = window();
  for (let i = 0; i < 10; i++) key(plot(), '=', 'Equal');
  await wait(() => {
    expect(frames.timelineLabels().length).toBeGreaterThan(0);
    expect(window().every(value => value != null)).toBe(true);
    expect(window()).not.toEqual(whole);
  });
  const before = window();
  click('wafer / Lot 비교 최대화');
  await wait(() => expect(plot()?.closest('[aria-hidden="true"]')).toBeTruthy());
  click('시간선에서 보기');
  await wait(() => {
    expect(plot()?.closest('[aria-hidden="true"]')).toBeNull();
    expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('Motion Purge');
    expect(window()).not.toEqual(before);
  });
  act(() => plot()?.querySelector<HTMLButtonElement>('[aria-label="보기 되돌리기"]')?.click());
  await wait(() => expect(window()).toEqual(before));
});

it.each(['module', 'wafer'] as const)('focuses the plot with native scrolling from an offscreen stack on %s rows', async basis => {
  vi.stubGlobal('localStorage', memoryStorage());
  load(reply, false, to, basis);
  await wait(() => expect(named('높이 방식')).toBeDefined());
  key(named('높이 방식'), 'Enter');
  await wait(() => expect(named('아래로 쌓기')).toBeDefined());
  click('아래로 쌓기');
  await open();
  await selected();
  const workspace = host.querySelector('[data-panel-workspace]');
  await wait(() => expect(workspace?.getAttribute('data-workspace-mode')).toBe('stack'));
  const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
    .find(node => node.textContent?.trim() === 'Motion 시간선');
  expect(tab).toBeDefined();
  vi.spyOn(tab!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ y: -400, height: 30 }));
  const focus = vi.spyOn(plot()!, 'focus');
  click('시간선에서 보기');
  expect(focus).toHaveBeenCalledWith();
  expect(document.activeElement).toBe(plot());
});

it.each((['in sight', 'out of sight', 'start failed', 'start loading', 'later copy', 'all lost', 'carried wafer copy'] as const).flatMap(outcome =>
  [false, true].map(hidden => [outcome, hidden] as const),
))('jumps with %s (hidden: %s)', async (outcome, hidden) => {
  const frames = recordCompareFrames();
  const end = '2026-09-25T10:10:00';
  const chunks = splitMccChunks(origin, wallClockEpochMs(end)!);
  const minute = 60_000;
  const earlyStart = outcome === 'in sight' ? 52 : outcome === 'out of sight' ? 35 : 29;
  const earlyEnd = earlyStart >= 35 ? earlyStart * minute + 2_000 : 61 * minute;
  const early = { ...bars[0]!, id: 'early', motion: 'Vent', start: origin + earlyStart * minute, end: origin + earlyEnd };
  const late = { ...bars[0]!, start: origin + 65 * minute, end: origin + 65 * minute + 2_000 };
  const lost = { ...accepted(null), outcome: 'error' as const };
  let startArrived = false;
  let release: (() => void) | undefined;
  const held = new Promise<void>(resolve => { release = resolve; });
  load(async req => {
    const start = (req.params as { from?: string }).from;
    const window = chunks.findIndex(chunk => chunk.from === start);
    const belongs = window >= 0 && early.start < wallClockEpochMs(chunks[window]!.to)! &&
      early.end > wallClockEpochMs(chunks[window]!.from)!;
    if (req.endpoint === 'mcc.summary') return accepted(chunks.flatMap((chunk, i) => {
      const earlyHere = early.start < wallClockEpochMs(chunk.to)! && early.end > wallClockEpochMs(chunk.from)!;
      return [
        ...(earlyHere ? [{ ...pm, ...chunk, version: 'v1', moduleName: 'PM1', moduleType: 'PM', motion: 'Vent',
          started: early.start >= wallClockEpochMs(chunk.from)! ? 1 : 0, busyMs: 2_000 }] : []),
        ...(i === 2 || !earlyHere ? [{ ...pm, ...chunk, version: 'v1', moduleName: 'PM1', moduleType: 'PM', motion: 'Purge',
          started: i === 2 ? 1 : 0, busyMs: i === 2 ? 2_000 : 0 }] : []),
      ];
    }));
    if (req.endpoint === 'mcc.bars' || req.endpoint === 'mcc.waferLinks') {
      if (outcome === 'start loading' && window === 0) {
        await held;
        if (req.endpoint === 'mcc.bars') startArrived = true;
      }
      if (outcome === 'later copy' && window < 2) {
        await held;
      }
      if (window === 0 && outcome === 'carried wafer copy' && req.endpoint === 'mcc.waferLinks') return lost;
      if (window === 0 && ['start failed', 'later copy', 'all lost'].includes(outcome)) return lost;
      const copy = belongs && outcome !== 'all lost' && !(outcome === 'later copy' && window === 2);
      const motions = [...(copy ? [early] : []), ...(window === 2 ? [late] : [])];
      return req.endpoint === 'mcc.bars'
        ? accepted(packColumnarRows(motions, { dictionary: MCC_BARS_DICTIONARY }))
        : accepted(packColumnarRows(motions.map(({ id }) => id).sort().map(id => ({ barId: id, state: 'wafer', visitId: 'first' })),
          { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.waferVisits' || req.endpoint === 'mcc.lotVisits') return accepted(packColumnarRows([
      { ...visits[0]!, leftAt: late.end },
    ], { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    if (req.endpoint === 'mcc.visitMotions') return accepted(packColumnarRows([
      { ...early, visitId: 'first' }, { ...late, visitId: 'first' },
    ], { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    return reply(req);
  }, false, end, outcome === 'carried wafer copy' ? 'wafer' : 'module');
  await wait(() => expect(named(outcome === 'carried wafer copy' ? '행 기준: wafer' : '행 기준: Module')).toBeDefined());
  await chooseLastInTimeline();
  const selection = () => plot()?.querySelector('[aria-label="선택 요약"]')?.textContent;
  await wait(() => expect(selection()).toMatch(/Motion (Purge|Vent)/u));
  if (selection()?.includes('Motion Vent')) {
    key(plot(), 'ArrowRight');
    key(plot(), 'Enter');
  }
  await wait(() => expect(selection()).toContain('Motion Purge'));
  await addPanel();
  await wait(() => expect(named('시간선에서 보기'), host.textContent ?? '').toBeDefined());
  click('이전 Motion');
  const before = frames.timelineLabels();
  expect(before.length).toBeGreaterThan(0);
  if (hidden) {
    click('wafer / Lot 비교 최대화');
    await wait(() => expect(plot()?.closest('[aria-hidden="true"]')).toBeTruthy());
  }
  click('시간선에서 보기');
  if (outcome === 'later copy') {
    await wait(() => seen('시간선에서 Motion 찾는 중'));
    await act(async () => release?.());
  }
  await wait(() => {
    if (outcome === 'all lost') {
      seen('시간선에서 같은 Motion을 찾지 못했습니다.');
    } else {
      expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('Motion Vent');
      expect(host.textContent).not.toContain('시간선에서 같은 Motion을 찾지 못했습니다.');
    }
    expect(host.textContent).not.toContain('시간선에서 Motion 찾는 중');
  });
  if (outcome === 'carried wafer copy') seen('wafer 연결을 읽지 못함');
  if (outcome === 'in sight') expect(frames.timelineLabels()).toEqual(before);
  if (outcome === 'out of sight') expect(frames.timelineLabels()).not.toEqual(before);
  await act(async () => release?.());
  if (outcome === 'start loading') await wait(() => {
    expect(startArrived).toBe(true);
    expect(selection()).toContain('Motion Vent');
    expect(host.textContent).not.toContain('시간선에서 같은 Motion을 찾지 못했습니다.');
  });
});

it.each(['read', 'failed', 'removed'] as const)('restores the wafer count after the pending Lot is %s', async outcome => {
  let finishNames: (() => void) | undefined;
  let finishMotions: (() => void) | undefined;
  load(req => {
    if (req.endpoint === 'mcc.lotVisits' && (req.params as { visitId: string }).visitId === 'third') {
      return new Promise(resolve => { finishNames = () => { void reply(req).then(resolve); }; });
    }
    if (req.endpoint === 'mcc.visitMotions' && (req.params as { visitIds: string[] }).visitIds.includes('third')) {
      return new Promise(resolve => {
        finishMotions = () => {
          if (outcome === 'failed') resolve({ ...accepted(null), outcome: 'error' });
          else void reply(req).then(resolve);
        };
      });
    }
    return reply(req);
  });
  await open(); await selected(); click('wafer 비교');
  const trigger = named('wafer 2장');
  expect(!!trigger).toBe(true);
  await chooseLastInTimeline(); await addLotFromTimeline();
  await wait(() => expect(!!finishNames).toBe(true));
  act(() => trigger?.focus());
  const shown = (label: string) => {
    expect(named(label) === trigger, label).toBe(true);
    expect([...trigger?.querySelectorAll('span[aria-hidden="false"]') ?? []].map(node => node.textContent))
      .toEqual([label]);
    expect(document.activeElement === trigger).toBe(true);
  };
  shown('Lot B 읽는 중');
  expect(!!finishMotions).toBe(false);
  await act(async () => finishNames?.());
  await wait(() => expect(!!finishMotions).toBe(true));
  shown('Lot B 읽는 중');
  key(trigger, 'Enter');
  await wait(() => expect(trigger?.getAttribute('aria-expanded')).toBe('true'));
  key(document.activeElement as HTMLElement, 'Escape');
  await wait(() => shown('Lot B 읽는 중'));

  if (outcome === 'removed') {
    click('Lot 비교');
    click('Lot B · L2 제거');
    click('wafer 비교');
    expect(!!named('wafer 2장')).toBe(true);
    await act(async () => finishMotions?.());
    expect(!!named('wafer 2장')).toBe(true);
  } else {
    await act(async () => finishMotions?.());
    await wait(() => shown('wafer 3장'));
  }
});

it('keeps a limited Lot named while the other Lot stays usable in wafer mode', async () => {
  load(req => req.endpoint === 'mcc.lotVisits' && (req.params as { visitId: string }).visitId === 'third'
    ? Promise.resolve({ ...accepted(null), outcome: 'too_large' as const }) : reply(req));
  await open(); await selected(); click('wafer 비교');
  await chooseLastInTimeline(); await addLotFromTimeline();
  const limited = 'Lot B · L2에 비교할 기록이 너무 많습니다.';
  await wait(() => {
    expect([...host.querySelectorAll('[role="status"]')].some(status => status.textContent === limited)).toBe(true);
    seen('W1 · 2초');
  });
  click('다음 Motion');
  await wait(() => seen('PM 1번째 방문 · Purge 2번째'));
});

it('names the empty Lot in its status', async () => {
  load(req => req.endpoint === 'mcc.lotVisits' && (req.params as { visitId: string }).visitId === 'third'
    ? Promise.resolve({ ...accepted(null), outcome: 'empty' as const }) : reply(req));
  await open(); await selected(); click('wafer 비교');
  await chooseLastInTimeline(); await addLotFromTimeline();
  const status = 'Lot B · L2에서 읽을 wafer가 없습니다.';
  await wait(() => {
    expect([...host.querySelectorAll('[role="status"]')].some(node => node.textContent === status)).toBe(true);
    seen('W1 · 2초');
  });
});

it.each(['empty', 'populated'] as const)('shows loading and then %s during an open Compare reread', async outcome => {
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return this.classList.contains('overflow-clip') ? 64 : 0;
  });
  const replacementBars = bars.map(bar => bar.id === 'b' ? { ...bar, moduleId: 'pm2' } : bar);
  let version = 'v1';
  let finish: (() => void) | undefined;
  load(async req => {
    if (req.endpoint === 'mcc.summary') return accepted([
      { ...pm, moduleName: 'PM1', moduleType: 'PM', from, to, version, motion: 'Purge', started: 3, busyMs: 9000 },
      { ...pm, moduleId: 'pm2', moduleName: 'PM2', moduleType: 'PM', from, to, version, motion: 'Purge', started: 1, busyMs: 2000 },
    ]);
    if (req.endpoint === 'mcc.visitMotions') {
      return accepted(packColumnarRows(replacementBars.slice(0, 2).map(bar => ({ ...bar, visitId: 'first' })),
        { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.bars' && (req.params as { version?: string }).version === 'v2') {
      return new Promise(resolve => {
        finish = () => resolve(accepted(packColumnarRows(outcome === 'empty' ? [] : replacementBars, { dictionary: MCC_BARS_DICTIONARY })));
      });
    }
    if (req.endpoint === 'mcc.bars') return accepted(packColumnarRows(replacementBars, { dictionary: MCC_BARS_DICTIONARY }));
    return reply(req);
  }, true, to, 'module');
  await open(); await selected();
  click('다음 Motion');
  const time = () => {
    const slider = plot()?.querySelector('[role="slider"][aria-label^="전체 기간"]');
    return [slider?.getAttribute('aria-valuenow'), slider?.getAttribute('aria-valuemax')];
  };
  const scroll = () => plot()?.querySelector('.overflow-y-auto')?.scrollTop;
  expect(scroll()).toBe(0);
  const initial = time();
  key(plot(), '=', 'Equal');
  await wait(() => expect(time()).not.toEqual(initial));
  const before = time();
  expect(before.every(value => value != null)).toBe(true);
  version = 'v2';
  click('Reload synthetic summary');
  await wait(() => {
    expect(finish).toBeDefined();
    expect(plot()).toBeNull();
    expect(host.querySelector('[role="status"][aria-busy="true"]')).toBeTruthy();
    expect(compare()).toBeTruthy();
  });
  click('시간선에서 보기');
  await wait(() => expect(document.activeElement).toBe(
    [...host.querySelectorAll('[role="tab"]')].find(tab => tab.textContent?.trim() === 'Motion 시간선'),
  ));
  await act(async () => finish?.());
  await wait(() => {
    expect(compare()).toBeTruthy();
    expect(host.querySelector('[role="status"][aria-busy="true"]')).toBeNull();
    if (outcome === 'empty') {
      seen('이 기간에 Motion이 없습니다.');
      expect(plot()).toBeNull();
    } else {
      expect(plot()?.querySelector('[aria-label="선택 요약"]')?.textContent).toContain('09:00:03');
      expect(time()).not.toEqual(before);
      expect(scroll()).toBe(24);
    }
  });
  if (outcome === 'populated') {
    act(() => expect(plot()?.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
    }))).toBe(false));
    await wait(() => {
      expect(time()).toEqual(before);
      expect(scroll()).toBe(0);
    });
  }
});

it.each([false, true])('uses the newest wafer membership for a remembered visit (reassigned: %s)', async reassigned => {
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return this.classList.contains('overflow-clip') ? 88 : 0;
  });
  let version = 'v1';
  let latestLinks = false;
  const testVisits = [visits[0]!, ...Array.from({ length: 6 }, (_, i) => ({
    ...visits[1]!, visitId: i === 5 ? 'target' : `filler-${i}`, waferName: `Z${i}`, enteredAt: origin + i,
  }))];
  const target = bars[1]!;
  load(async req => {
    if (req.endpoint === 'mcc.summary') return accepted([
      { ...pm, moduleName: 'PM1', moduleType: 'PM', from, to, version, motion: 'Purge', started: 2, busyMs: 4000 },
    ]);
    if (req.endpoint === 'mcc.bars') return accepted(packColumnarRows([bars[0]!, target], { dictionary: MCC_BARS_DICTIONARY }));
    if (req.endpoint === 'mcc.waferLinks') {
      latestLinks = (req.params as { version?: string }).version === 'v2';
      return accepted(packColumnarRows([
      { barId: 'a', state: 'wafer', visitId: 'first' },
      { barId: 'b', state: 'wafer', visitId: version === 'v2' && reassigned ? 'first' : 'target' },
          ], { dictionary: MCC_WAFER_LINKS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.waferVisits' || req.endpoint === 'mcc.lotVisits') {
      return accepted(packColumnarRows(testVisits, { dictionary: MCC_WAFER_VISITS_DICTIONARY }));
    }
    if (req.endpoint === 'mcc.visitMotions') return accepted(packColumnarRows([
      { ...bars[0]!, visitId: 'first' }, { ...target, visitId: 'target' },
    ], { dictionary: MCC_VISIT_MOTIONS_DICTIONARY }));
    return reply(req);
  }, true, to, 'module');
  await open(); await selected();
  click('다음 wafer');
  await wait(() => seen('Z5 ·'));
  click('시간선에서 보기');
  const selection = () => plot()?.querySelector('[aria-label="선택 요약"]')?.textContent;
  await wait(() => expect(selection()).toContain('09:00:03'));
  version = 'v2';
  click('Reload synthetic summary');
  await wait(() => {
    expect(latestLinks).toBe(true);
    expect(selection()).toContain(reassigned ? 'W1' : 'Z5');
  });
  await switchRows('Module', 'wafer');
  const scroll = () => plot()?.querySelector('.overflow-y-auto')?.scrollTop;
  await wait(() => {
    expect(selection()).toContain(reassigned ? 'W1' : 'Z5');
    expect(scroll()).toBe(reassigned ? 0 : 144);
  });
});

it('shows none when visits are empty and the bar link state is none', async () => {
  load(async req => {
    if (req.endpoint === 'mcc.waferVisits') return { ...accepted(null), outcome: 'empty' };
    if (req.endpoint === 'mcc.waferLinks') {
      return accepted(packColumnarRows(
        bars.map(({ id }) => ({ barId: id, state: 'none', visitId: null })),
        { dictionary: MCC_WAFER_LINKS_DICTIONARY },
      ));
    }
    return reply(req);
  }, false, to, 'module');
  await open();
  await wait(() => seen('wafer 없이 한 Motion'));
  expect(named('다시 시도')).toBeUndefined();
  expect(named('기간 요약 다시 읽기')).toBeUndefined();
});

it.each([
  ['mcc.waferLinks', false, 'wafer 연결을 읽지 못했습니다.'],
  ['mcc.waferLinks', true, 'wafer 연결을 읽지 못했습니다.'],
  ['mcc.waferVisits', false, 'wafer 연결을 읽지 못했습니다.'],
  ['mcc.waferVisits', true, 'wafer 연결을 읽지 못했습니다.'],
  ['mcc.lotVisits', false, '데이터를 읽지 못했습니다.'],
  ['mcc.lotVisits', true, '데이터를 읽지 못했습니다.'],
  ['mcc.visitMotions', false, '데이터를 읽지 못했습니다.'],
  ['mcc.visitMotions', true, '데이터를 읽지 못했습니다.'],
] as const)('omits Retry for %s when retryable is false (hasRecoveryFalse=%s -> button=%s)', async (endpoint, retryable, sentence) => {
  load(async req => {
    if (req.endpoint !== endpoint) return reply(req);
    return retryable
      ? { ...accepted(null), outcome: 'error' }
      : { ...accepted(null), outcome: 'error', recovery: { retryable: false } };
  }, false, to, 'module');
  await open();
  await wait(() => seen(sentence));
  expect(!!named('다시 시도')).toBe(retryable);
});
