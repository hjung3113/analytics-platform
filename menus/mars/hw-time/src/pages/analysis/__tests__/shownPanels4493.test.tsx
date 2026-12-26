// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EQUIPMENT_SELECTION_DIMENSION, type PanelInstance } from '@ap/contracts';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { answer, openPanelPicker, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

let views: SavedViews;
function Probe() { views = useSavedViews(); return null; }
const KEY = 'motionEquipment';
const declared = (id: string, panel = id): PanelInstance => ({ id, source: { kind: 'declared', panel }, inputs: [], outputs: [] });
const source: PanelInstance = { ...declared('held-source', 'moduleMotions'), outputs: [{ key: KEY, dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' }] };
const held = (id: string): PanelInstance => ({ ...declared(id, 'table'), inputs: [{ key: KEY, from: `held-source.${KEY}`, mode: 'hold', value: { shape: 'set', values: ['PHOTO0105'] } }] });
const made = (id: string): PanelInstance => ({ id, inputs: [], outputs: [{ key: 'selection', dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' }],
  source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'equipment', type: 'category' }, measures: [{ field: 'moduleSeconds' }] } } });
const step3: [string, string][] = [['moduleType', 'PM'], ['drillMotion', 'Chuck']];
const step4: [string, string][] = [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1']];

async function mount(instances: PanelInstance[], page: [string, string][]) {
  await renderOverview(`&${new URLSearchParams(page)}`, answer, { realWorkspace: true, realChart: 'hw-current', showSelectionChips: true, children: <Probe />, savedViews: createFakeSavedViewStore([testSavedView({
    id: 'stored', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' }, page, chartOptions: {}, layout: null, panels: { version: 1, instances },
  })]) });
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { expect(await views.select('stored')).toMatchObject({ ok: true }); });
  await settle();
}
const tabs = () => [...document.querySelectorAll('[role="tab"][data-tab-panel-id]')];
const slots = () => tabs().map(tab => tab.getAttribute('data-tab-panel-id'));
const tab = (slot: string) => tabs().find(each => each.getAttribute('data-tab-panel-id') === slot)!;
const command = async (slot: string, name: string) => {
  fireEvent.keyDown(tab(slot), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name }));
  await settle();
};
const press = async (item: string) => {
  const row = (await openPanelPicker()).querySelector(`[role="option"][data-panel-row="${item}"]`)!;
  expect(row.textContent).toContain('이미 있음');
  expect(row.getAttribute('aria-disabled')).toBeNull();
  fireEvent.click(row);
  await settle();
};

/** One press on an «이미 있음» row of «패널 추가» shows the open panel, under whatever name a view stored it (#4493). */
it.each<[string, string, PanelInstance[], [string, string][]]>([
  ['moduleMotions', 'saved-instance-module_004dotions-2', [declared('moduleMotions-2', 'moduleMotions')], step3],
  ['trend', 'saved-instance-trend-2', [declared('trend-2', 'trend')], [...step3, ['trend', 'PM1/Chuck']]],
  ['table', 'saved-instance-table-held', [source, held('table-held')], step4],
  ['donut', 'donut', [declared('donut')], step3],
])('brings «%s» at %s forward and focuses it', async (item, slot, instances, page) => {
  await mount([...instances, declared('scatter')], page);
  // The raw table opens in a row of its own: the reader moves it into the group it then stands behind.
  if (item === 'table') await command(slot, '구간 분포 묶음으로 옮기기');
  const before = slots();
  expect(before).toContain(slot);
  const other = [...tab(slot).closest('[role="tablist"]')!.querySelectorAll('[role="tab"]')].find(each => each !== tab(slot));
  expect(other, 'shares its group').toBeDefined();
  fireEvent.keyDown(other!, { key: 'Enter' });
  await settle();
  expect(tab(slot).getAttribute('aria-selected')).toBe('false');
  await press(item);
  await waitFor(() => expect(tab(slot).getAttribute('aria-selected')).toBe('true'));
  await waitFor(() => expect(document.activeElement).toBe(tab(slot)));
  expect(slots()).toEqual(before);
  expect(new URLSearchParams(location.search).getAll('pins')).toEqual([]);
  // Showing what is there makes nothing (#4638).
  expect(views.unsavedPanels).toBeNull();
});

it('offers a second made chart beside an open one', async () => {
  await mount([made('chart-1')], step4);
  const picker = within(await openPanelPicker());
  fireEvent.click(picker.getByRole('button', { name: '종류로 만들기' }));
  fireEvent.click(picker.getByRole('radio', { name: '막대' }));
  fireEvent.click(picker.getByRole('radio', { name: 'Module 평균 동작시간' }));
  fireEvent.click(picker.getByRole('radio', { name: '설비' }));
  fireEvent.click(picker.getByRole('button', { name: '더하기' }));
  await settle();
  expect(slots().filter(slot => slot?.startsWith('saved-instance-chart-'))).toHaveLength(2);
});

it.each([['a held table', 'follow'], ['a following table', 'hold']] as const)('opens the raw table in the other mode through «새 패널» beside %s', async (_name, wanted) => {
  const open = wanted === 'follow' ? held('table') : { ...declared('table'), inputs: [{ key: KEY, from: `held-source.${KEY}`, mode: 'follow' as const }] };
  await mount([source, open], [...step4, [KEY, 'PHOTO0105']]);
  const before = slots();
  const front = await screen.findByRole('tab', { name: '현재 단계' });
  if (front.getAttribute('aria-selected') !== 'true') { front.focus(); fireEvent.keyDown(front, { key: 'Enter' }); await settle(); }
  fireEvent.click(within(await screen.findByRole('group', { name: '다음 분석' })).getByRole('button', { name: '새 패널' }));
  fireEvent.click(within(await screen.findByRole('dialog', { name: '새 패널' })).getByRole('option', { name: wanted === 'hold' ? '원본 표 · 선택 유지' : '원본 표' }));
  await settle();
  const added = slots().filter(slot => !before.includes(slot));
  expect(added).toHaveLength(1);
  expect(views.unsavedPanels).toBe('easy');
  await act(async () => { await views.saveAs({ name: 'Both', kind: 'menu-view' }); });
  const saved = views.selected?.view;
  const tables = saved?.kind === 'menu-view' ? saved.panels?.instances.filter(({ source: from }) => from.kind === 'declared' && from.panel === 'table') : [];
  expect(tables?.flatMap(({ inputs }) => inputs.map(({ mode }) => mode)).sort()).toEqual(['follow', 'hold']);
});
