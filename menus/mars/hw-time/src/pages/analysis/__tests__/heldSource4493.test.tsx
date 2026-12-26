// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { AnalysisSelectionChipZone } from '@ap/components';
import { type MenuViewPanels, type PanelInstance } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MOTION_EQUIPMENT_KEY } from '../../../endpoints';
import { answer, HELD_SOURCE_ID, heldOutput, openPanelPicker, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

/** The chart a held table took its values from can be neither deleted nor hidden, whichever way the hold was made (#4493, D7). */
let views: SavedViews;
let setPage: ReturnType<typeof usePlatform>['setPage'];
function Probe() { views = useSavedViews(); setPage = usePlatform().setPage; return null; }

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const chart = 'PM1 · Motion별', table = '원본 표', heldTable = '원본 표 · 선택 유지 중';
const unreadable = '저장된 패널 구성을 읽을 수 없어 기본 패널로 열었습니다.';
async function openView(panels: MenuViewPanels | null, panelsUnreadable?: true) {
  const store = createFakeSavedViewStore([testSavedView({
    id: 'stored', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
    page: [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1']],
    chartOptions: {}, layout: null, panels, panelsUnreadable,
  })]);
  await renderOverview('', answer, { savedViews: store, children: <Probe />, realWorkspace: true, showDetail: true, slots: { contextBar: <AnalysisSelectionChipZone /> } });
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { expect(await views.select('stored')).toMatchObject({ ok: true }); });
  act(() => { setPage({ [MOTION_EQUIPMENT_KEY]: ['PHOTO0105'] }); });
  await settle();
}
async function add(name: string) {
  const picker = within(await openPanelPicker());
  const pin = picker.queryByRole('checkbox', { name: '추가하면 고정', checked: true });
  if (pin) fireEvent.click(pin);
  fireEvent.click(picker.getByRole('option', { name }));
  await settle();
}
async function choose(tab: string, item: string) {
  fireEvent.keyDown(await screen.findByRole('tab', { name: tab }), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
  await settle();
}
/** Whether the chart's «삭제» and «숨기기» are refused with the reason. */
async function refused() {
  fireEvent.keyDown(await screen.findByRole('tab', { name: chart }), { key: 'F10', shiftKey: true });
  const menu = within(await screen.findByRole('menu'));
  const items = ['삭제', '숨기기'].map(name => menu.getByRole('menuitem', { name }).getAttribute('aria-disabled') === 'true'
    && menu.queryByRole('menuitem', { name, description: '이 차트의 선택을 유지 중인 패널이 있습니다' }) !== null);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  return items;
}

it('keeps the source protected when a save replaces panels that could not be read', async () => {
  await openView(null, true);
  await add(chart);
  await add(table);
  expect(await refused()).toEqual([false, false]);
  await choose(table, '분석 선택 유지 · 설비 PHOTO0105');
  expect(await screen.findByRole('tab', { name: heldTable })).toBeTruthy();
  expect(screen.getByText(unreadable)).toBeTruthy();
  expect(await refused()).toEqual([true, true]);
  expect(await act(() => views.saveAs({ name: 'Replaced', kind: 'menu-view' }))).toMatchObject({ ok: true });
  await settle();
  expect(screen.queryByText(unreadable)).toBeNull();
  expect(await refused()).toEqual([true, true]);
  await choose(heldTable, '따라가기로 바꾸기');
  expect(await refused()).toEqual([false, false]);
});

it('keeps a table following after a save replaced panels that could not be read and its chart is deleted', async () => {
  await openView(null, true);
  await add(chart);
  await add(table);
  expect(await act(() => views.saveAs({ name: 'Replaced', kind: 'menu-view' }))).toMatchObject({ ok: true });
  await settle();
  await choose(chart, '삭제');
  expect(screen.queryByRole('tab', { name: chart })).toBeNull();
  await choose(table, '패널 설정');
  const choice = within(await screen.findByRole('dialog', { name: table }));
  // A table that ignores the selection still shows «따라가기» as chosen, but cannot use it.
  expect(choice.getByRole('radio', { name: '무시' }).getAttribute('aria-checked')).toBe('false');
  expect(choice.getByRole<HTMLButtonElement>('radio', { name: '따라가기' })).toMatchObject({ ariaChecked: 'true', disabled: false });
});

it('protects the source of a table held in its settings through the reserved source', async () => {
  const declared = (id: string, panel: string, more: Partial<PanelInstance> = {}): PanelInstance => ({ id, source: { kind: 'declared', panel }, inputs: [], outputs: [], ...more });
  await openView({ version: 1, instances: [
    declared('moduleMotions', 'moduleMotions'),
    declared('table', 'table', { inputs: [{ key: MOTION_EQUIPMENT_KEY, from: `${HELD_SOURCE_ID}.${MOTION_EQUIPMENT_KEY}`, mode: 'follow' }] }),
    declared(HELD_SOURCE_ID, 'moduleMotions', { outputs: [heldOutput] }),
  ] });
  expect(await refused()).toEqual([false, false]);
  await choose(table, '패널 설정');
  fireEvent.click(within(await screen.findByRole('dialog', { name: table })).getByRole('radio', { name: '선택 유지' }));
  expect(await screen.findByRole('tab', { name: heldTable })).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await refused()).toEqual([true, true]);
});
