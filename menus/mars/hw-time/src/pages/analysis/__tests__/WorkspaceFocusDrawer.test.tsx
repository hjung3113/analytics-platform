// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MenuQuery, PanelInstance } from '@ap/contracts';
import { MOTION_EQUIPMENT_KEY, hwTime, hwTimeOverview } from '../../../endpoints';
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

it('keeps a table-opened detail when its table is removed and closes it only on close', async () => {
  await mount();
  async function addTable() {
    fireEvent.click(within(await openPanelPicker()).getByRole('button', { name: '원본 표' }));
    return within(await screen.findByRole('region', tablePanel));
  }

  const initialTable = await addTable();
  fireEvent.click(await initialTable.findByRole('button', { name: 'PHOTO0103 보기' }));
  await drawer('PHOTO0103');
  fireEvent.click(initialTable.getByRole('button', { name: 'remove table' }));
  await waitFor(() => expect(screen.queryByRole('region', tablePanel)).toBeNull());
  expect(screen.getByRole('dialog', { name: /PHOTO0103/ })).toBeTruthy();
  expect(page().get('focus')).toBe('PHOTO0103');

  const table = await addTable();
  expect(await table.findByRole('button', { name: 'PHOTO0103 보기' })).toBeTruthy();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(page().get('focus')).toBe('PHOTO0103');

  fireEvent.click(within(screen.getByRole('dialog', { name: /PHOTO0103/ })).getByRole('button', { name: '상세 닫기' }));
  expect(page().get('focus')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  await settle();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps heatmap detail when another table is removed', async () => {
  await mount();
  fireEvent.click(within(await openPanelPicker()).getByRole('button', { name: '원본 표' }));
  const table = within(await screen.findByRole('region', tablePanel));
  await openHeatmapDetail();
  await drawer('PHOTO0103');
  fireEvent.click(table.getByRole('button', { name: 'remove table' }));
  await waitFor(() => expect(screen.queryByRole('region', tablePanel)).toBeNull());
  expect(screen.getByRole('dialog', { name: /PHOTO0103/ })).toBeTruthy();
  expect(page().get('focus')).toBe('PHOTO0103');
});

it('keeps heatmap detail when its catalog panel is removed', async () => {
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1', respond, {
    showDetail: true, realChart: 'hw-overview-matrix',
  });
  fireEvent.click(within(await openPanelPicker()).getByRole('button', { name: '설비 × Module 히트맵' }));
  await openHeatmapDetail();
  await drawer('PHOTO0103');
  expect(screen.getByRole('region', { name: 'panel heatmap' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'remove heatmap' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'panel heatmap' })).toBeNull());
  expect(screen.getByRole('dialog', { name: /PHOTO0103/ })).toBeTruthy();
  expect(page().get('focus')).toBe('PHOTO0103');
  expect(page().get('row')).toBe('PHOTO0103 · PM1');
});


it.each(['bad.id', 'PHOTO0103.H1'])('warns and releases invalid equipment focus %s without reading it', async focus => {
  await renderOverview(heatmapLink + `&row=PHOTO0103&focus=${focus}`, respond, { showDetail: true, waitForData: false });

  expect(await screen.findByText('필터 값이 올바르지 않습니다')).toBeTruthy();
  expect(screen.getByText(text => text.includes('열린 행') && text.includes(focus))).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  const remaining = page();
  remaining.delete('focus');
  fireEvent.click(screen.getByRole('button', { name: '초기화' }));

  await screen.findByTestId('hw-current');
  expect(page().get('focus')).toBeNull();
  // Recovery writes the page again and `view` lands last, so compare the entries as a set.
  expect([...page()].sort()).toEqual([...remaining].sort());
  expect(detailReads(focus)).toEqual([]);
});

it.each(['empty', 'ok'] as const)('lets the user clear valid focus when hierarchy has no rows (%s)', async outcome => {
  await renderOverview(heatmapLink + '&focus=PHOTO0103', request => {
    const response = respond(request);
    return request.endpoint === hwTimeOverview.hierarchy.id
      ? { ...response, outcome, data: outcome === 'empty' ? null : [] }
      : response;
  }, { showDetail: true, waitForData: false });

  const detail = within(await drawer('PHOTO0103'));
  expect(detail.getByText('이 단계에 없는 행입니다.')).toBeTruthy();
  expect(detailReads('PHOTO0103')).toEqual([]);
  fireEvent.click(detail.getByRole('button', { name: '행 선택 해제' }));
  await waitFor(() => expect(page().get('focus')).toBeNull());
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('lets the user clear a well-formed equipment ID missing from the focused read', async () => {
  await mount('&focus=PHOTO9999');
  const detail = within(await drawer('PHOTO9999'));
  expect(await detail.findByText('이 단계에 없는 행입니다.')).toBeTruthy();
  fireEvent.click(detail.getByRole('button', { name: '행 선택 해제' }));
  expect(page().get('focus')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('opens heatmap detail with the raw table hidden behind its tab', async () => {
  await renderOverview(heatmapLink + '&pins=table', respond, {
    realWorkspace: true, showDetail: true, realChart: 'hw-overview-matrix',
  });
  const table = await screen.findByRole('tab', { name: '원본 표' });
  const heatmap = await revealPanel('설비 × Module 히트맵');
  await waitFor(() => expect(table.getAttribute('aria-selected')).toBe('false'));
  expect(screen.queryByRole('button', { name: 'PHOTO0103 보기' })).toBeNull();

  fireEvent.click(await heatmapDetailTrigger(heatmap));
  expect(await within(await drawer('PHOTO0103')).findByRole('list', { name: '구성 범례' })).toBeTruthy();
  expect(table.getAttribute('aria-selected')).toBe('false');
  await revealPanel('원본 표');
  expect(screen.getByRole('dialog', { name: /PHOTO0103/ })).toBeTruthy();
});

it('gives the second real raw table local detail while sharing the shell slot', async () => {
  const instances: PanelInstance[] = ['table', 'table-2'].map(id =>
    ({ id, source: { kind: 'declared', panel: 'table' }, inputs: [], outputs: [] }));
  const savedViews = createFakeSavedViewStore([testSavedView({
    id: 'two-tables', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
    page: [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1']],
    chartOptions: {}, layout: null, panels: { version: 1, instances },
  })]);
  let views: SavedViews;
  function Controls() {
    views = useSavedViews();
    return null;
  }
  await renderOverview(heatmapLink, respond, { realWorkspace: true, showDetail: true, savedViews, children: <Controls /> });
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { expect(await views.select('two-tables')).toMatchObject({ ok: true }); });
  const first = await revealPanel('원본 표');
  const firstTrigger = await first.findByRole('button', { name: 'PHOTO0103 보기' });
  fireEvent.click(firstTrigger);
  await drawer('PHOTO0103');
  expect(firstTrigger.closest('[role="row"]')?.getAttribute('aria-current')).toBe('true');

  const second = await revealPanel('원본 표 2');
  const address = window.location.search;
  fireEvent.click(await second.findByRole('button', { name: 'PHOTO0105 보기' }));
  const localDetail = await drawer('PHOTO0105');
  expect(window.location.search).toBe(address);
  expect(screen.getAllByRole('dialog')).toEqual([localDetail]);
  expect(localDetail.closest('aside')).toBeTruthy();

  fireEvent.click(within(localDetail).getByRole('button', { name: '상세 닫기' }));
  expect(await drawer('PHOTO0103')).toBeTruthy();
  expect(window.location.search).toBe(address);
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
});

async function revealPanel(name: string) {
  const tab = await screen.findByRole<HTMLElement>('tab', { name });
  act(() => tab.focus());
  fireEvent.keyDown(tab, { key: 'Enter' });
  return waitFor(() => {
    const panel = document.querySelector<HTMLElement>(`[data-dock-panel="${tab.dataset.tabPanelId}"][data-dock-visible="true"]`);
    expect(panel).toBeTruthy();
    return within(panel!);
  });
}

async function heatmapDetailTrigger(root: ReturnType<typeof within>) {
  fireEvent.click(await root.findByRole('button', { name: '표로 보기' }));
  const cell = within(root.getByRole('table')).getByRole('row', { name: /PM1 PHOTO0103/ });
  return within(cell).getByRole<HTMLButtonElement>('button', { name: '상세' });
}

it('restores valid URL focus without a click and keeps it when a table is removed', async () => {
  await mount('&focus=PHOTO0103');
  expect(await within(await drawer('PHOTO0103')).findByRole('list', { name: '구성 범례' })).toBeTruthy();

  fireEvent.click(within(await openPanelPicker()).getByRole('button', { name: '원본 표' }));
  const table = within(await screen.findByRole('region', tablePanel));
  fireEvent.click(table.getByRole('button', { name: 'remove table' }));
  await waitFor(() => expect(screen.queryByRole('region', tablePanel)).toBeNull());
  expect(screen.getByRole('dialog', { name: /PHOTO0103/ })).toBeTruthy();
  expect(page().get('focus')).toBe('PHOTO0103');
});

it('replaces history for heatmap detail, pushes for table detail, and closes with every other key intact', async () => {
  await mount('&pins=table');
  const initialLength = window.history.length;
  await openHeatmapDetail();
  await drawer('PHOTO0103');
  expect(window.history.length).toBe(initialLength);

  const table = within(await screen.findByRole('region', tablePanel));
  fireEvent.click(await table.findByRole('button', { name: 'PHOTO0105 보기' }));
  const detail = within(await drawer('PHOTO0105'));
  expect(window.history.length).toBe(initialLength + 1);

  const remaining = page();
  remaining.delete('focus');
  fireEvent.click(detail.getByRole('button', { name: '상세 닫기' }));
  expect([...page()]).toEqual([...remaining]);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('follows focus through Back and Forward', async () => {
  await mount('&pins=table');
  const before = window.location.search;
  const table = within(await screen.findByRole('region', tablePanel));
  fireEvent.click(await table.findByRole('button', { name: 'PHOTO0105 보기' }));
  await drawer('PHOTO0105');

  await act(async () => {
    const traversed = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
    window.history.back();
    await traversed;
  });
  expect(window.location.search).toBe(before);
  expect(screen.queryByRole('dialog')).toBeNull();

  await act(async () => {
    const traversed = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
    window.history.forward();
    await traversed;
  });
  expect(await drawer('PHOTO0105')).toBeTruthy();
  expect(page().get('focus')).toBe('PHOTO0105');
});

it('closes keyboard-opened heatmap detail on Escape and returns focus to its trigger', async () => {
  await mount();
  const trigger = await heatmapDetailTrigger(within(screen.getByRole('region', { name: 'panel heatmap' })));
  trigger.focus();
  // jsdom does not synthesize the native button click for Enter.
  if (fireEvent.keyDown(trigger, { key: 'Enter' })) fireEvent.click(trigger, { detail: 0 });
  fireEvent.keyUp(trigger, { key: 'Enter' });
  const detail = await drawer('PHOTO0103');
  expect(detail.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

// #3662: panel settings borrow the shared detail slot; the open equipment detail waits behind them and comes back.
it('keeps the open equipment detail, its URL and history while panel settings borrow the slot (#3662)', async () => {
  await renderOverview(heatmapLink + '&focus=PHOTO0103', respond, {
    realWorkspace: true, showDetail: true, realChart: 'hw-overview-matrix',
  });
  expect(await within(await drawer('PHOTO0103')).findByRole('list', { name: '구성 범례' })).toBeTruthy();
  const search = window.location.search;
  const historyLength = window.history.length;

  const tab = await screen.findByRole('tab', { name: '설비 × Module 히트맵' });
  fireEvent.keyDown(tab, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '패널 설정' }));
  await screen.findByRole('dialog', { name: '설비 × Module 히트맵' });
  expect(screen.queryByRole('dialog', { name: /PHOTO0103/ })).toBeNull();
  expect(window.location.search).toBe(search);

  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '설비 × Module 히트맵' })).toBeNull());
  expect(await within(await drawer('PHOTO0103')).findByRole('list', { name: '구성 범례' })).toBeTruthy();
  expect(window.location.search).toBe(search);
  expect(window.history.length).toBe(historyLength);
});

async function openPanelSettings(name = '설비 × Module 히트맵') {
  const tab = await screen.findByRole('tab', { name });
  fireEvent.keyDown(tab, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '패널 설정' }));
  return screen.findByRole('dialog', { name });
}

it('returns focus to the panel menu when settings close over a detail opened on the screen (#3662 review F1)', async () => {
  await renderOverview(heatmapLink, respond, { realWorkspace: true, showDetail: true, realChart: 'hw-overview-matrix' });
  const heatmap = await revealPanel('설비 × Module 히트맵');
  fireEvent.click(await heatmapDetailTrigger(heatmap));
  const close = within(await drawer('PHOTO0103')).getByRole('button', { name: '상세 닫기' });
  await waitFor(() => expect(document.activeElement).toBe(close));

  await openPanelSettings();
  const trigger = screen.getByRole('button', { name: '설비 × Module 히트맵 동작' });
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(await within(await drawer('PHOTO0103')).findByRole('list', { name: '구성 범례' })).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

it.each(['heatmap', 'table'] as const)('brings the same equipment detail in front of panel settings when the %s opens it again (#3662 review F2)', async source => {
  await renderOverview(heatmapLink + '&pins=table&focus=PHOTO0103', respond, { realWorkspace: true, showDetail: true, realChart: 'hw-overview-matrix' });
  await drawer('PHOTO0103');
  const heatmap = await revealPanel('설비 × Module 히트맵');
  const reopen = source === 'heatmap' ? await heatmapDetailTrigger(heatmap) : undefined;
  await openPanelSettings();

  if (reopen) fireEvent.click(reopen);
  else {
    const table = await revealPanel('원본 표');
    fireEvent.click(await table.findByRole('button', { name: 'PHOTO0103 보기' }));
  }
  expect(await within(await drawer('PHOTO0103')).findByRole('list', { name: '구성 범례' })).toBeTruthy();
  expect(screen.queryByRole('dialog', { name: '설비 × Module 히트맵' })).toBeNull();
  expect(page().get('focus')).toBe('PHOTO0103');
});

it('brings the second table\'s own detail in front of panel settings when that row opens again (#3662 review F2 sibling)', async () => {
  const instances: PanelInstance[] = ['table', 'table-2'].map(id =>
    ({ id, source: { kind: 'declared', panel: 'table' }, inputs: [], outputs: [] }));
  const savedViews = createFakeSavedViewStore([testSavedView({
    id: 'two-tables', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
    page: [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1']],
    chartOptions: {}, layout: null, panels: { version: 1, instances },
  })]);
  let views: SavedViews;
  function Controls() {
    views = useSavedViews();
    return null;
  }
  await renderOverview(heatmapLink, respond, { realWorkspace: true, showDetail: true, savedViews, children: <Controls /> });
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { expect(await views.select('two-tables')).toMatchObject({ ok: true }); });
  const second = await revealPanel('원본 표 2');
  const view = await second.findByRole('button', { name: 'PHOTO0105 보기' });
  fireEvent.click(view);
  await drawer('PHOTO0105');
  await openPanelSettings('원본 표 2');

  fireEvent.click(view);
  expect(await drawer('PHOTO0105')).toBeTruthy();
  expect(screen.queryByRole('dialog', { name: '원본 표 2' })).toBeNull();
});

it.each(['heatmap', 'table'] as const)('keeps the equipment detail already in front when the %s opens it again, without reading it again (#3662 R3)', async source => {
  await renderOverview(heatmapLink + '&pins=table&focus=PHOTO0103', respond, { realWorkspace: true, showDetail: true, realChart: 'hw-overview-matrix' });
  const legend = await within(await drawer('PHOTO0103')).findByRole('list', { name: '구성 범례' });
  const heatmap = await revealPanel('설비 × Module 히트맵');
  const reopen = source === 'heatmap' ? await heatmapDetailTrigger(heatmap) : undefined;
  const table = source === 'table' ? await revealPanel('원본 표') : undefined;
  await settle();
  const reads = requests.filter(request => request.endpoint === hwTime.trend.id || request.endpoint === hwTime.levelRows.id).length;

  if (reopen) fireEvent.click(reopen);
  else fireEvent.click(await table!.findByRole('button', { name: 'PHOTO0103 보기' }));
  await settle();
  expect(within(screen.getByRole('dialog', { name: /PHOTO0103/ })).getByRole('list', { name: '구성 범례' })).toBe(legend);
  expect(requests.filter(request => request.endpoint === hwTime.trend.id || request.endpoint === hwTime.levelRows.id)).toHaveLength(reads);
});
