// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ApiResponse, MenuQuery } from '@ap/contracts';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it } from 'vitest';
import HwTimePage from '../../../HwTimePage';
import { answer, registry, renderOverview, requests, session } from '../test-support';
import { drawn } from '../../../shared/test-support';

beforeEach(() => { requests.length = 0; });
afterEach(cleanup);

const types = () => screen.queryAllByRole('treeitem').filter(node => node.getAttribute('aria-level') === '1').map(node => node.getAttribute('data-id'));

function selectedEquipment(request: MenuQuery) {
  const fixture = answer(request);
  if (request.endpoint !== 'hwTime.hierarchy' || !request.context.selection?.length) return fixture;
  const type = request.context.selection?.includes('CVD0150')
    ? { id: 'AL', motions: ['Equalize'], modules: ['AL1'], modulesByMotion: { Equalize: ['AL1'] } }
    : { id: 'TR', motions: ['Pick'], modules: ['TR1'], modulesByMotion: { Pick: ['TR1'] } };
  return { ...fixture, data: [type] };
}

it('shows no hierarchy nodes before applying a query', async () => {
  await renderOverview('', answer, { applied: false, waitForData: false });
  expect(types()).toEqual([]);
  expect(requests).toHaveLength(0);
  expect(screen.getByText('아직 조회하지 않았습니다')).toBeTruthy();
});

it('shows a queried type outside the former catalog and its returned Motion and Module', async () => {
  await renderOverview('&selectedEquipmentIds=CVD0150&moduleType=AL&drillMotion=Equalize', selectedEquipment, { waitForData: false });
  const tree = await drawn(() => screen.getByRole('tree', { name: '계층' }));
  expect(types()).toContain('AL');
  expect(within(tree).getByRole('treeitem', { name: 'Equalize' })).toBeTruthy();
  expect(within(tree).getByRole('treeitem', { name: 'AL1' })).toBeTruthy();
});

it('shows the existing guidance when the query returns no equipment', async () => {
  await renderOverview('', request => request.endpoint === 'hwTime.hierarchy'
    ? { ...answer(request), outcome: 'empty', data: null } : answer(request), { waitForData: false });
  expect(await screen.findByText('조건에 맞는 결과가 없습니다')).toBeTruthy();
  expect(screen.getByText('위 조회 조건의 안내를 확인하세요.')).toBeTruthy();
  expect(types()).toEqual([]);
  expect(requests.map(request => request.endpoint)).toEqual(['hwTime.hierarchy']);
});

it('only shows the types of the selected equipment', async () => {
  await renderOverview('&selectedEquipmentIds=PHOTO0103', selectedEquipment, { waitForData: false });
  await screen.findByRole('tree', { name: '계층' });
  expect(types()).toEqual(['TR']);
});

it('shows the affected count and keeps the list in Details when the raw table is pinned', async () => {
  const affectedEquipmentIds = ['PHOTO0103', 'PHOTO0105'];
  const authorizedEquipmentIds = [...affectedEquipmentIds, 'PHOTO0106'];
  const refusal: ApiResponse<never> = { outcome: 'error', data: null, assessments: [], trust: null,
    correlationId: 'time-domain-fixture', message: 'time_domain_unverified', recovery: { affectedEquipmentIds, authorizedEquipmentIds } };
  const adapter = testAdapter({
    session: () => session,
    validateScope: async () => ({ status: 'valid', grantedRooms: ['PHOTO'] }),
    listEquipmentFacts: async () => ({ version: 'fixture', items: authorizedEquipmentIds.map(equipmentId => ({ equipmentId, room: 'PHOTO', axes: {} })) }),
    menuQuery: async request => request.endpoint === 'hwTime.matrix' || request.endpoint === 'hwTime.tableRows' ? refusal : answer(request),
  });
  window.history.replaceState(null, '', '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&pins=table&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><HwTimePage params={{}} /></PlatformProvider></I18nProvider>);

  const banner = await screen.findByRole('group', { name: '위젯 상태 요약' });
  expect(banner.hasAttribute('data-outcome-compact')).toBe(true);
  expect(within(banner).getByText('집계 불가 ·', { exact: true })).toBeTruthy();
  expect(within(banner).getByText('영향 설비 2대')).toBeTruthy();
  fireEvent.click(within(banner).getByRole('button', { name: '자세히' }));
  const details = await screen.findByRole('dialog', { name: '데이터를 불러오지 못했습니다' });
  expect(within(details).getByText(/시간 기준이 확인되지 않아 함께 집계할 수 없습니다/)).toBeTruthy();
  expect(within(details).getByText('영향 설비 PHOTO0103, PHOTO0105')).toBeTruthy();
});
