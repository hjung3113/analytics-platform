// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EQUIPMENT_SELECTION_DIMENSION, type PanelInstance } from '@ap/contracts';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { answer, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

/** What «새 패널» of the bars offers for the raw table, by the tables a view has open (#4493). */
let views: SavedViews;
function Probe() { views = useSavedViews(); return null; }
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const KEY = 'motionEquipment';
type Mode = 'follow' | 'hold';
const table = (id: string, mode: Mode, from = 'held-source'): PanelInstance => ({ id, source: { kind: 'declared', panel: 'table' }, outputs: [],
  inputs: [mode === 'hold' ? { key: KEY, from: `${from}.${KEY}`, mode, value: { shape: 'set', values: ['PHOTO0105'] } } : { key: KEY, from: `${from}.${KEY}`, mode }] });
const chart = (id: string, dimension: string): PanelInstance => ({ id, source: { kind: 'declared', panel: 'moduleMotions' }, inputs: [], outputs: [{ key: KEY, dimension, shape: 'set' }] });
const source = chart('held-source', EQUIPMENT_SELECTION_DIMENSION);
/** A source stored with another dimension: a table connected to it cannot be read. */
const old = chart('held-source-2', 'module');
const broken = (id: string, mode: Mode) => table(id, mode, 'held-source-2');

const FOLLOW = '원본 표', HOLD = '원본 표 · 선택 유지';
it.each<[string, PanelInstance[], string[]]>([
  ['no table', [], [FOLLOW, HOLD]],
  ['a following table', [table('table', 'follow'), source], [HOLD]],
  ['a held table', [table('table', 'hold'), source], [FOLLOW]],
  ['a following and a held table', [table('table', 'follow'), table('table-held', 'hold'), source], []],
  ['two following tables', [table('table', 'follow'), table('table-2', 'follow'), source], [HOLD]],
  ['two held tables', [table('table', 'hold'), table('table-held', 'hold'), source], [FOLLOW]],
  // One that cannot be read counts by the mode it stores.
  ['an unreadable table stored following', [old, broken('table', 'follow')], [HOLD]],
  ['an unreadable table stored held', [old, broken('table', 'hold')], [FOLLOW]],
  ['an unreadable one stored following beside a held one', [old, broken('table', 'follow'), table('table-held', 'hold'), source], []],
  ['an unreadable one stored held beside a following one', [old, broken('table', 'hold'), table('table-2', 'follow'), source], []],
  ['two unreadable tables stored following', [old, broken('table', 'follow'), broken('table-2', 'follow')], [HOLD]],
  ['two unreadable tables stored held', [old, broken('table', 'hold'), broken('table-held', 'hold')], [FOLLOW]],
  ['24 other panels', Array.from({ length: 24 }, (_, index) => ({ ...source, id: `retired-${index}`, source: { kind: 'declared' as const, panel: 'retired' }, outputs: [] })), [FOLLOW, HOLD]],
])('«새 패널» with %s', async (_name, instances, expected) => {
  await openTables(instances);
  await offers(expected);
});

// A hidden table is not in view, so it is offered in both modes, whatever it stores.
it.each<Mode>(['follow', 'hold'])('«새 패널» with a hidden table that is stored to %s', async mode => {
  await openTables([table('table', mode), source]);
  const name = mode === 'hold' ? '원본 표 · 선택 유지 중' : '원본 표';
  fireEvent.keyDown(await screen.findByRole('tab', { name }), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
  await waitFor(() => expect(screen.queryByRole('tab', { name })).toBeNull());
  await settle();
  await offers([FOLLOW, HOLD]);
});

async function openTables(instances: PanelInstance[]) {
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1&motionEquipment=PHOTO0105', answer, { realWorkspace: true, realChart: 'hw-current', showSelectionChips: true, children: <Probe />, savedViews: createFakeSavedViewStore([testSavedView({
    id: 'stored', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
    page: [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1'], [KEY, 'PHOTO0105']], chartOptions: {}, layout: null, panels: { version: 1, instances },
  })]) });
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('stored'); });
  await settle();
}
async function offers(expected: string[]) {
  const tab = await screen.findByRole('tab', { name: '현재 단계' });
  if (tab.getAttribute('aria-selected') !== 'true') { tab.focus(); fireEvent.keyDown(tab, { key: 'Enter' }); }
  const actions = within(await screen.findByRole('group', { name: '다음 분석' }));
  const button = actions.queryByRole('button', { name: '새 패널' });
  if (button) fireEvent.click(button);
  const options = button ? within(await screen.findByRole('dialog', { name: '새 패널' })).getAllByRole('option') : [];
  expect(options.map(option => option.getAttribute('aria-label'))).toEqual(expected);
  expect(options.filter(option => option.getAttribute('aria-disabled') === 'true')).toEqual([]);
}
