// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { renderOverview, requests, settle, answer, fixtureMatrix } from './test-support';
import { drawn } from '../../shared/test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

beforeEach(() => { requests.length = 0; vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });
const base = '&moduleType=PM&drillMotion=Pump&drillModule=PM1';
const respond: typeof answer = request => {
  const response = answer(request);
  if (request.endpoint === 'hwTime.equipmentDays') return { ...response, data: { rows: [{ equipmentId: 'PHOTO0103', date: '2026-09-20', judgement: { value: 4, lower: 2, upper: 3, status: 'over' } }] } };
  if (request.endpoint === 'hwTime.boundHistory') return { ...response, data: [] };
  return response;
};

it('shows an empty level summary in the source table panel', async () => {
  await renderOverview('&moduleType=PM&pins=table', request => {
    const response = respond(request);
    return request.endpoint === 'hwTime.levelRows' ? { ...response, outcome: 'empty', data: null } : response;
  });
  const panel = within(await screen.findByRole('region', { name: 'panel table' }));
  expect(await panel.findByText('조건에 맞는 결과가 없습니다', { exact: true })).toBeTruthy();
});

describe('new panel request boundaries', () => {
  it.each(['verdict=bad', 'verdict=OVER', 'date=2026-02-30', 'date=2026-09-18', 'date=2026-09-27'])('rejects %s before any read', async key => {
    await renderOverview(`${base}&${key}&pins=scatter`, respond, { waitForData: false });
    expect(requests).toHaveLength(0);
    expect(screen.getByRole('button', { name: /초기화|복구|지우기/ })).toBeTruthy();
  });
  it('donut and Pareto reuse matrices and hide unavailable creation actions', async () => {
    await renderOverview(`${base}&pins=donut&pins=pareto`, respond);
    expect(screen.getByTestId('hw-verdict-donut')).toBeTruthy();
    const pareto = JSON.parse(screen.getByTestId('hw-pareto').textContent!);
    expect(pareto.kind).toBe('pareto');
    expect(pareto.maxItems).toBe(pareto.items.length);
    expect(screen.queryByRole('button', { name: 'Finding/VOC 만들기' })).toBeNull();
    expect(screen.queryByText('HW Time 분석 지점에서 Finding/VOC를 만드는 목적지·입력 계약 없음')).toBeNull();
    expect(requests.map(request => request.endpoint).sort()).toEqual(['hwTime.hierarchy', 'hwTime.matrix', 'hwTime.motionDays', 'hwTime.runs']);
  });
  it('queries history only when added', async () => {
    await renderOverview(`${base}&pins=boundHistory`, respond);
    expect(requests.filter(request => request.endpoint === 'hwTime.boundHistory')).toHaveLength(1);
    expect(requests.some(request => request.endpoint === 'hwTime.equipmentDays')).toBe(false);
  });
  it('only scatter receives verdict and date query inputs', async () => {
    await renderOverview(`${base}&pins=scatter&verdict=over&date=2026-09-20`, respond);
    const runs = requests.filter(request => request.endpoint === 'hwTime.runs');
    expect(runs).toHaveLength(2);
    expect(runs.map(request => request.params)).toEqual(expect.arrayContaining([
      { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Pump' },
      { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Pump', verdict: 'over', date: '2026-09-20' },
    ]));
  });
  it('drill changes keep both outputs and refetch only panels querying that drill', async () => {
    await renderOverview(`${base}&pins=equipmentDays&pins=boundHistory&verdict=over&date=2026-09-20`, respond);
    const before = requests.length;
    fireEvent.click(within(screen.getByRole('tree', { name: '계층' })).getByText('Vent', { exact: true })); await settle();
    const page = new URLSearchParams(window.location.search);
    expect(page.get('verdict')).toBe('over');
    expect(page.get('date')).toBe('2026-09-20');
    expect(page.get('scopeId')).toBe('MEM');
    expect(page.get('from')).toBe('2026-09-19T09:00:00');
    expect(requests.slice(before).map(request => request.endpoint).sort()).toEqual(['hwTime.boundHistory', 'hwTime.equipmentDays']);
  });
});

it.each(['normal', 'unjudgeable'] as const)('shows the factual Pareto empty state for %s observations', async status => {
  await renderOverview('&moduleType=PM&pins=pareto', request => {
    if (request.endpoint !== 'hwTime.matrix') return answer(request);
    const matrix = fixtureMatrix('PM');
    return { ...answer(request), data: { ...matrix, cells: matrix.cells.map(cell => ({
      ...cell, motions: Object.fromEntries(Object.entries(cell.motions).map(([id, value]) => [id, { ...value, status }])),
    })) } };
  }, { realChart: 'hw-pareto' });
  const body = within(screen.getByRole('region', { name: 'panel pareto' }));
  expect(body.getByText(status === 'normal' ? '상한 초과 0건' : '판정 가능한 HTM 없음')).toBeTruthy();
  expect(body.queryByRole('button', { name: '조건 열기' })).toBeNull();
});

it.each([
  ['current', '&moduleType=PM&drillMotion=Pump&motionBasis=day'],
  ['equipmentDays', `${base}&pins=equipmentDays`],
])('recovers the filtered Motion from the %s day heatmap', async (id, page) => {
  await renderOverview(`${page}&motion=PM/Chuck&date=2026-09-20`, respond, { waitForData: false });
  const body = within(await screen.findByRole('region', { name: `panel ${id}` }));
  expect(await body.findByText('Pump이 표시 조건에서 빠져 있음')).toBeTruthy();
  expect(requests.some(request => request.endpoint === 'hwTime.equipmentDays')).toBe(false);
  const recovery = id === 'current' ? body : within(screen.getByRole('group', { name: '필터로 가려진 결과' }));
  fireEvent.click(body.getByRole('button', { name: '날짜 09-20 필터 해제' }));
  await settle();
  const params = new URLSearchParams(window.location.search);
  expect(params.has('date')).toBe(false);
  expect(body.getByText('Pump이 표시 조건에서 빠져 있음')).toBeTruthy();
  expect(requests.some(request => request.endpoint === 'hwTime.equipmentDays')).toBe(false);
  fireEvent.click(recovery.getByRole('button', { name: '필터에서 다시 표시' }));
  expect(await drawn(() => body.getByTestId('hw-equipment-days'))).toBeTruthy();
});

it.each([
  ['heatmap', 'hw-overview-matrix', '설비 × Module 히트맵'],
  ['donut', 'hw-verdict-donut', '판정 비율 도넛'],
  ['pareto', 'hw-pareto', '상한 초과 파레토'],
])('recovers a populated %s whose Modules were all unchecked', async (id, chart, title) => {
  const verdict = id === 'donut' ? '&verdict=over' : '';
  await renderOverview(`&moduleType=PM&module=~none&pins=${id}${verdict}`, respond, { realChart: chart, waitForData: false });
  const body = within(await screen.findByRole('region', { name: `panel ${id}` }));
  expect(await body.findByText('PM1 · PM2이 표시 조건에서 빠져 있음')).toBeTruthy();
  expect(body.queryByText(/조회는 성공했고 결과가 0건입니다/)).toBeNull();
  if (id === 'donut') {
    const expectedPage = new URLSearchParams(window.location.search);
    expect(expectedPage.get('verdict')).toBe('over');
    expectedPage.delete('verdict');
    const clearVerdict = body.getByRole('button', { name: '판정 상한 초과 필터 해제' });
    fireEvent.click(clearVerdict);
    await settle();
    const page = new URLSearchParams(window.location.search);
    page.sort();
    expectedPage.sort();
    expect(page.toString()).toBe(expectedPage.toString());
    expect(body.queryByRole('button', { name: '판정 상한 초과 필터 해제' })).toBeNull();
    expect(body.getByText('PM1 · PM2이 표시 조건에서 빠져 있음')).toBeTruthy();
  }
  // The bars of the step are hidden by the same checks, so the panels share one action.
  const band = within(screen.getAllByRole('group', { name: '필터로 가려진 결과' }).find(node => within(node).queryByText('PM1 · PM2이 표시 조건에서 빠져 있음'))!);
  fireEvent.click(band.getByRole('button', { name: '필터에서 다시 표시' }));
  expect(await body.findAllByRole('region', { name: title })).not.toHaveLength(0);
});
