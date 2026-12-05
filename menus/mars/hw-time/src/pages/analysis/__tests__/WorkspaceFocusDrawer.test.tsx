// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MenuQuery } from '@ap/contracts';
import { MOTION_EQUIPMENT_KEY, hwTime } from '../../../endpoints';
import { answer, openPanelPicker, renderOverview, requests, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const heatmapLink = '&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=heatmap';
const equipment = ['PHOTO0103', 'PHOTO0105'];
const series = [{ id: 'PM1', name: 'PM1', color: 'chart-1' }, { id: 'PM2', name: 'PM2', color: 'chart-2' }];
const page = () => new URLSearchParams(window.location.search);
const tablePanel = { name: 'panel table' };

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function respond(request: MenuQuery) {
  const response = answer(request);
  if (request.endpoint !== hwTime.levelRows.id && request.endpoint !== hwTime.tableRows.id) return response;
  const selection = (request.params as { [MOTION_EQUIPMENT_KEY]?: string[] })[MOTION_EQUIPMENT_KEY];
  const rows = equipment.flatMap((equipmentId, index) => !selection || selection.includes(equipmentId)
    ? [{ id: equipmentId, equipmentId, values: { PM1: 12.34 + index, PM2: 56.78 + index }, total: 69.12 + index * 2 }]
    : []);
  return request.endpoint === hwTime.levelRows.id
    ? { ...response, data: { ...response.data as object, series, rows } }
    : { ...response, data: { rows, total: rows.length } };
}

function mount(extra = '') {
  return renderOverview(heatmapLink + extra, respond, { showDetail: true, realChart: 'hw-overview-matrix' });
}

async function openHeatmapDetail() {
  const heatmap = within(screen.getByRole('region', { name: 'panel heatmap' }));
  fireEvent.click(await heatmap.findByRole('button', { name: '표로 보기' }));
  const cell = within(heatmap.getByRole('table')).getByRole('row', { name: /PM1 PHOTO0103/ });
  fireEvent.click(within(cell).getByRole('button', { name: '상세' }));
}

function drawer(equipmentId: string) {
  return screen.findByRole('dialog', { name: new RegExp(equipmentId) });
}

function detailReads(equipmentId: string) {
  return requests.filter(request => request.endpoint === hwTime.levelRows.id
    && (request.params as { [MOTION_EQUIPMENT_KEY]?: string[] })[MOTION_EQUIPMENT_KEY]?.includes(equipmentId));
}

it('opens the equipment and shows its Module values with only the heatmap placed', async () => {
  await mount();
  expect(screen.queryByRole('region', tablePanel)).toBeNull();
  await openHeatmapDetail();

  const detail = within(await drawer('PHOTO0103'));
  const legend = within(await detail.findByRole('list', { name: '구성 범례' }));
  expect(legend.getByText('PM1').parentElement?.textContent).toContain('12.34');
  expect(legend.getByText('PM2').parentElement?.textContent).toContain('56.78');
  expect(page().get('row')).toBe('PHOTO0103 · PM1');
  expect(page().get('focus')).toBe('PHOTO0103');
});

it('opens PHOTO0103 when the linked table follows only PHOTO0105', async () => {
  await mount('&pins=table&pins=moduleMotions&motionEquipment=PHOTO0105');
  const table = within(await screen.findByRole('region', tablePanel));
  expect(await table.findByRole('button', { name: 'PHOTO0105 보기' })).toBeTruthy();
  expect(table.queryByRole('button', { name: 'PHOTO0103 보기' })).toBeNull();

  await openHeatmapDetail();

  expect(await within(await drawer('PHOTO0103')).findByRole('list', { name: '구성 범례' })).toBeTruthy();
  expect(table.queryByText('이 단계에 없는 행입니다.')).toBeNull();
});

it('retries a failed detail read and lets the user clear an empty result', async () => {
  let attempt = 0;
  await renderOverview(heatmapLink, request => {
    const response = respond(request);
    if (request.endpoint !== hwTime.levelRows.id) return response;
    return attempt++ === 0
      ? { ...response, outcome: 'error', data: null, message: 'network_error', recovery: { retryable: true } }
      : { ...response, outcome: 'empty', data: null };
  }, { showDetail: true, realChart: 'hw-overview-matrix' });

  await openHeatmapDetail();
  const detail = within(await drawer('PHOTO0103'));
  fireEvent.click(await detail.findByRole('button', { name: '다시 시도' }));
  expect(await detail.findByText('이 단계에 없는 행입니다.')).toBeTruthy();
  fireEvent.click(detail.getByRole('button', { name: '행 선택 해제' }));
  await waitFor(() => expect(page().get('focus')).toBeNull());
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('opens one workspace drawer from either a heatmap cell or a linked table row', async () => {
  const warn = vi.spyOn(console, 'warn');
  await mount('&pins=table');
  await openHeatmapDetail();
  expect(await within(await drawer('PHOTO0103')).findByRole('list', { name: '구성 범례' })).toBeTruthy();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(detailReads('PHOTO0103').map(request => request.params)).toEqual([{ moduleType: 'PM', motionEquipment: ['PHOTO0103'] }]);

  const table = within(await screen.findByRole('region', tablePanel));
  fireEvent.click(await table.findByRole('button', { name: 'PHOTO0105 보기' }));
  expect(await within(await drawer('PHOTO0105')).findByRole('list', { name: '구성 범례' })).toBeTruthy();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(detailReads('PHOTO0105').map(request => request.params)).toEqual([{ moduleType: 'PM', motionEquipment: ['PHOTO0105'] }]);
  expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('Multiple registrants'));
});

it('clears focus on close and stays closed when the removed table is added again', async () => {
  await mount();
  async function addTable() {
    const picker = within(await openPanelPicker());
    fireEvent.click(picker.getByRole('button', { name: '원본 표' }));
    return within(await screen.findByRole('region', tablePanel));
  }

  const initialTable = await addTable();
  fireEvent.click(initialTable.getByRole('button', { name: 'remove table' }));
  await waitFor(() => expect(screen.queryByRole('region', tablePanel)).toBeNull());

  await openHeatmapDetail();
  const detail = within(await drawer('PHOTO0103'));
  fireEvent.click(detail.getByRole('button', { name: '상세 닫기' }));
  await waitFor(() => expect(page().get('focus')).toBeNull());

  const table = await addTable();
  expect(await table.findByRole('button', { name: 'PHOTO0103 보기' })).toBeTruthy();
  await settle();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(page().get('focus')).toBeNull();
});
