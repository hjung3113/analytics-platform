// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { useMenuQuery, usePlatform } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hwTimeOverview } from '../../../endpoints';
import { answer, renderOverview, reveals, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const module = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  HTMLElement.prototype.hasPointerCapture ??= () => false;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

/** Writes any page keys the way the screen does: a check with replace, the rest with a new entry. */
let write: ReturnType<typeof usePlatform>['setPage'];
/** The page values in force, the ones kept out of the visible address (checks, trend) too. */
let values: ReturnType<typeof usePlatform>['pageParams'];
function Writer() { ({ setPage: write, pageParams: values } = usePlatform()); return null; }
const put = async (...args: Parameters<typeof write>) => { act(() => write(...args)); await settle(); };
const open = (search: string, respond?: Parameters<typeof renderOverview>[1]) => renderOverview(search, respond, { children: <Writer />, showDetail: true });
const step = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
async function list() {
  if (!screen.queryByRole('menu')) fireEvent.keyDown(screen.getByRole('button', { name: '최근 본 화면' }), { key: 'Enter' });
  return within(await screen.findByRole('menu', { name: '최근 본 화면' })).getAllByRole('menuitem');
}
const rows = async () => (await list()).map(row => row.textContent!);
const pick = async (index: number) => { fireEvent.click((await list())[index]!); await settle(); };
const back = () => act(async () => { history.back(); await new Promise(resolve => setTimeout(resolve, 60)); });

it('goes straight back to a Module of another Module type with its equipment and range', async () => {
  await open(`${module}&motionEquipment=PHOTO0103&trendRange=09-19/09-19`);
  await put({ moduleType: 'TR', drillMotion: 'Pick', drillModule: 'TR1', motionEquipment: null });
  const seen = await rows();
  expect(seen[0]).toContain('TR › Pick › TR1');
  expect(seen[1]).toContain('PM › Chuck › PM1');
  expect(seen[1]).toContain('PHOTO0103');
  expect(seen[1]).toContain('09-19');
  await pick(1);
  expect(['moduleType', 'drillMotion', 'drillModule', 'motionEquipment', 'trendRange'].flatMap(key => values(key))).toEqual(['PM', 'Chuck', 'PM1', 'PHOTO0103', '09-19/09-19']);
  await back();
  expect(values('drillModule')).toEqual(['TR1']);
});

it('lists the source runs as a screen of their own', async () => {
  await open(module);
  await step('회차 원본 보기');
  await step('설비별 집계 보기');
  const seen = await rows();
  expect(seen).toHaveLength(2);
  expect(seen[1]).toContain('PM › Chuck › PM1 › 회차 원본');
  await pick(1);
  expect(values('tableView')).toEqual(['runs']);
  expect(screen.getByRole('region', { name: '회차 원본' })).toBeTruthy();
});

// Every page value that changes the data on the screen when it comes back is written in its row.
it.each([
  ['Module checks', { module: ['PM1', 'PM2'] }, '선택한 Module: PM1, PM2'],
  ['many Module checks', { module: ['PM1', 'PM2', 'PM3'] }, '선택한 Module: 3개'],
  ['Motion checks', { motion: ['PM/Chuck'] }, '선택한 Motion: PM/Chuck'],
  ['no Module checked', { module: ['~none'] }, '선택한 Module: 선택한 항목 없음'],
  ['both narrowed', { module: ['PM1'], motion: ['PM/Chuck'] }, '선택한 Module: PM1 · 선택한 Motion: PM/Chuck'],
  ['both cleared', { module: ['~none'], motion: ['~none'] }, '선택한 Module: 선택한 항목 없음 · 선택한 Motion: 선택한 항목 없음'],
  ['verdict', { verdict: 'over' }, '판정: 상한 초과'],
  ['date', { date: '2026-09-20' }, '날짜: 2026-09-20'],
  ['trend target', { trend: 'PM2/Chuck' }, 'HTM 추세: PM2/Chuck'],
  ['equipment', { motionEquipment: ['PHOTO0103', 'PHOTO0105', 'PHOTO0106'] }, '설비 3대'],
  ['distribution link', { distributionLink: 'detached' }, '구간 분포 연결 해제됨'],
  ['trend range', { drillMotion: 'Chuck', drillModule: 'PM1', trendRange: '09-19/09-19' }, '추세 구간: 09-19 '],
  ['open equipment details', { focus: 'PHOTO0103' }, '설비 상세: PHOTO0103'],
  ['comparisons, named as on their tabs', { compareSource: ['PHOTO0103/PM/PM1/Chuck', 'PHOTO0105/PM/PM1/Chuck'] }, '설비 비교: PHOTO0103 · PM1 · Chuck, PHOTO0105 · PM1 · Chuck'],
  ['three comparisons, counted', { compareSource: ['PHOTO0103/PM/PM1/Chuck', 'PHOTO0105/PM/PM1/Chuck', 'PHOTO0106/PM/PM1/Chuck'] }, '설비 비교: 3개'],
  ['comparisons that open: one value given twice and one that cannot be read', { compareSource: ['PHOTO0103/PM/PM1/Chuck', 'PHOTO0103/PM/PM1/Chuck', 'broken'] }, '설비 비교: PHOTO0103 · PM1 · Chuck'],
] as const)('says in the row what comes back with it: %s', async (_name, patch, text) => {
  await open('&moduleType=PM');
  await put(patch as Parameters<typeof write>[0], { replace: true });
  await put({ moduleType: 'TR', ...Object.fromEntries(Object.keys(patch).map(key => [key, null])) });
  expect((await rows())[1]).toContain(text);
});

// A tab needs its Module and Motion checked. The row uses the checks it brings back, not the ones on screen.
it.each([
  ['one of two', { module: ['PM2'] }, ['PHOTO0105 · PM2 · Chuck']],
  ['none', { motion: ['PM/Pump'] }, []],
  ['both', {}, ['PHOTO0103 · PM1 · Chuck', 'PHOTO0105 · PM2 · Chuck']],
] as const)('names the comparisons whose tabs its own checks bring back: %s', async (_name, checks, names) => {
  const expectTabs = () => {
    const tablist = screen.queryByRole('tablist', { name: '다른 설비와 비교' });
    expect(tablist ? within(tablist).getAllByRole('tab') : []).toEqual(names.map(name => within(tablist!).getByRole('tab', { name })));
  };
  await open('&moduleType=PM&compareSource=PHOTO0103/PM/PM1/Chuck&compareSource=PHOTO0105/PM/PM2/Chuck');
  await put(checks as unknown as Parameters<typeof write>[0], { replace: true });
  expectTabs();
  await put({ moduleType: 'TR', module: null, motion: null });
  const row = (await rows())[1];
  if (names.length) expect(row).toContain(`설비 비교: ${names.join(', ')}`);
  else expect(row).not.toContain('설비 비교');
  await pick(1);
  expectTabs();
});

it('adds nothing for a screen that shows everything', async () => {
  await open('&moduleType=PM');
  await put({ moduleType: 'TR' });
  expect((await rows())[1]).toMatch(/^PM 본 화면/);
  expect((await rows())[1]).not.toMatch(/선택한|판정|날짜|추세|설비/);
});

it('keeps one row for a screen seen with other checks, with the checks it was left with', async () => {
  await open('&moduleType=PM&module=PM1');
  await put({ moduleType: 'TR' });
  await put({ moduleType: 'PM', module: ['PM2'] });
  await put({ moduleType: 'TR' });
  const seen = await rows();
  expect(seen).toHaveLength(2);
  expect(seen[1]).toContain('선택한 Module: PM2');
  await pick(1);
  expect(values('module')).toEqual(['PM2']);
});

it('returns with Back to the checks that were on before a row was opened', async () => {
  await open('&moduleType=PM&module=PM1');
  await put({ moduleType: 'TR' });
  await put({ module: ['TR1'] }, { replace: true });
  await pick(1);
  expect([values('moduleType'), values('module')]).toEqual([['PM'], ['PM1']]);
  await back();
  expect([values('moduleType'), values('module')]).toEqual([['TR'], ['TR1']]);
});

// The hierarchy on screen stays while it is read again: only whether a step is still there has to wait for the answer.
it('closes a row while the result is read again, and when the new one no longer has its Module; the checks of a row count all along', async () => {
  let answered!: () => void;
  let refreshing = false;
  function Refresh() {
    const hierarchy = useMenuQuery(hwTimeOverview.hierarchy, {});
    return <button onClick={() => hierarchy.refetch()}>Refresh hierarchy</button>;
  }
  await renderOverview('&module=PM2&compareSource=PHOTO0103/PM/PM1/Chuck&compareSource=PHOTO0105/PM/PM2/Chuck', request => {
    const response = answer(request);
    if (!refreshing || request.endpoint !== hwTimeOverview.hierarchy.id) return response;
    return new Promise(resolve => { answered = () => resolve({ ...response, data: (response.data as { id: string }[]).filter(type => type.id !== 'PM') }); });
  }, { children: <><Writer /><Refresh /></> });
  await put({ moduleType: 'PM', drillMotion: 'Chuck', drillModule: 'PM1', module: null, compareSource: null });
  await put({ moduleType: 'TR', drillMotion: 'Pick', drillModule: 'TR1' });
  const overview = async () => { const row = (await list())[2]!; return [row.getAttribute('aria-disabled'), row.textContent!.split('설비 비교: ')[1]]; };
  const named = [null, expect.stringMatching(/^PHOTO0105 · PM2 · Chuck(?!,)/)];
  expect(await overview()).toEqual(named);
  refreshing = true;
  fireEvent.click(screen.getByText('Refresh hierarchy'));
  await settle();
  const state = async () => { const row = (await list())[1]!; return [row.getAttribute('aria-disabled'), row.textContent]; };
  expect(await state()).toEqual(['true', expect.stringContaining('조회 결과 확인 중')]);
  expect(await overview()).toEqual(named);
  answered();
  await settle();
  expect(await state()).toEqual(['true', expect.stringMatching(/PM › Chuck › PM1.*없/)]);
});

it('brings the runs of a picked row to the front and leaves the focus on the path', async () => {
  await open(module);
  await step('회차 원본 보기');
  expect(reveals).toHaveBeenLastCalledWith('run-source', { focus: true });
  await step('Motion: Chuck');
  await pick(1);
  expect(screen.getByRole('region', { name: '회차 원본' })).toBeTruthy();
  expect(reveals).toHaveBeenLastCalledWith('run-source', { focus: false });
  expect(screen.getByRole('tab', { selected: true }).textContent).toBe('run-source');
  expect(screen.getByTestId('workspace').contains(document.activeElement)).toBe(false);
  expect(document.activeElement).not.toBe(document.body);
});
