// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EQUIPMENT_SELECTION_DIMENSION, type PanelInstance, type PanelInstanceInput } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { answer, openPanelPicker, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

/** What each choice in the settings of the raw table stores in a saved view (#4493). */
let views: SavedViews;
let setPage: ReturnType<typeof usePlatform>['setPage'];
function Probe() { views = useSavedViews(); setPage = usePlatform().setPage; return null; }
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const KEY = 'motionEquipment', from = `held-source.${KEY}`;
const value = { shape: 'set' as const, values: ['PHOTO0105'] };
const follow: PanelInstanceInput = { key: KEY, from, mode: 'follow' }, hold: PanelInstanceInput = { key: KEY, from, mode: 'hold', value };
const source: PanelInstance = { id: 'held-source', source: { kind: 'declared', panel: 'moduleMotions' }, inputs: [], outputs: [{ key: KEY, dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' }] };
const USES = ['filter', 'highlight'] as const;

it.each<[string, PanelInstanceInput, string[], PanelInstanceInput[]]>([
  ['follow', follow, ['강조만'], [{ ...follow, use: 'highlight' }]],
  ['follow', follow, ['강조만', '거르기'], [{ ...follow, use: 'filter' }]],
  ['follow', follow, ['선택 유지'], [hold]],
  ['follow', follow, ['무시'], []],
  ['follow', follow, ['무시', '거르기'], [{ ...follow, from: `current.${KEY}`, use: 'filter' }]],
  ['hold', hold, ['강조만'], [{ ...hold, use: 'highlight' }]],
  ['hold', hold, ['강조만', '거르기'], [hold]],
  ['hold', hold, ['따라가기'], [follow]],
  ['hold', hold, ['무시'], []],
  ...USES.flatMap((use): [string, PanelInstanceInput, string[], PanelInstanceInput[]][] => [
    [`follow, ${use}`, { ...follow, use }, ['선택 유지'], [use === 'filter' ? hold : { ...hold, use }]],
    [`hold, ${use}`, { ...hold, use }, ['따라가기'], [{ ...follow, use }]],
  ]),
])('«%s» %#: %j then %j', async (_name, input, choices, expected) => {
  await renderOverview('', answer, { realWorkspace: true, showDetail: true, children: <Probe />, savedViews: createFakeSavedViewStore([testSavedView({
    id: 'stored', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
    page: [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1']], chartOptions: {}, layout: null,
    panels: { version: 1, instances: [{ id: 'table', source: { kind: 'declared', panel: 'table' }, inputs: [input], outputs: [] }, source] },
  })]) });
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { expect(await views.select('stored')).toMatchObject({ ok: true }); });
  act(() => { setPage({ [KEY]: ['PHOTO0105'] }); });
  await settle();
  fireEvent.keyDown(await screen.findByRole('tab', { name: /^원본 표/ }), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '패널 설정' }));
  for (const choice of choices) {
    fireEvent.click(within(await screen.findByRole('dialog', { name: /^원본 표/ })).getByRole('radio', { name: choice }));
    await settle();
  }
  // Back at «거르기» the table reads what the view stores, also under another name of the source; anything else is hard to make again (#4638).
  expect(views.unsavedPanels).toBe(choices.at(-1) === '거르기' ? null : 'costly');
  expect(await act(() => views.saveAs({ name: 'Edited', kind: 'menu-view' }))).toMatchObject({ ok: true, value: { view: { panels: { instances: expect.arrayContaining([
    { id: 'table', source: { kind: 'declared', panel: 'table' }, inputs: expected, outputs: [] },
  ]) } } } });
});

it('the current step publishes the equipment only while no chart of the user does', async () => {
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1', answer, { realWorkspace: true, showDetail: true });
  await settle();
  const publishes = async () => {
    fireEvent.keyDown(await screen.findByRole('tab', { name: '현재 단계' }), { key: 'F10', shiftKey: true });
    fireEvent.click(await screen.findByRole('menuitem', { name: '패널 설정' }));
    const line = within(await screen.findByRole('dialog', { name: '현재 단계' })).getByText(/^내보내는 선택/).textContent;
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    return line;
  };
  expect(await publishes()).toBe('내보내는 선택 · 설비');
  fireEvent.click(within(await openPanelPicker()).getByRole('option', { name: /· Motion별$/ }));
  await settle();
  expect(await publishes()).toBe('내보내는 선택 · 없음');
});
