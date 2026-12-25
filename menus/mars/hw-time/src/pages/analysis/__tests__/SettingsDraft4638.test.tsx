// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EQUIPMENT_SELECTION_DIMENSION, type MenuViewPanels, type PanelInstance } from '@ap/contracts';
import { ViewSelector } from '@ap/components';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

/** A refused edit in the settings of a made chart is unsaved input: a view opened over it asks first (#4638). */
const made: PanelInstance = { id: 'chart-1', inputs: [], outputs: [{ key: 'selection', dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' }],
  source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'equipment', type: 'category' }, measures: [{ field: 'moduleSeconds' }] } } };
const TITLE = 'Module 평균 동작시간 · 설비';
const view = (id: string, panels: MenuViewPanels | null, from = '2026-09-19T09:00:00') => testSavedView({
  id, name: id, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
  context: { roomNames: ['PHOTO'], from, to: '2026-09-26T09:00:00' },
  page: [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1']], chartOptions: {}, layout: null, panels,
});
const own: MenuViewPanels = { version: 1, instances: [made] };

let views: SavedViews;
/** The selector of the shell, which a menu's tests cannot import: it asks when the opened view has changes. */
function Selector() {
  views = useSavedViews();
  const { modified, unapplied } = views.state;
  return <ViewSelector views={[...views.menuViews]} currentId={views.selected?.view.id ?? null} state={modified ? 'modified' : 'clean'} discardsChanges={modified || unapplied || views.unsavedPanels !== null}
    defaultId={null} query="" onQuery={() => {}} filter="all" onFilter={() => {}} userId=""
    onSelect={id => { void views.select(id); }} />;
}
async function mount() {
  await renderOverview('', undefined, { realWorkspace: true, showDetail: true, children: <Selector />, savedViews: createFakeSavedViewStore([
    view('opened', own), view('other period', own, '2026-09-20T09:00:00'), view('other panels', null), view('same screen', own),
  ]) });
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { expect(await views.select('opened')).toMatchObject({ ok: true }); });
  await settle();
  fireEvent.keyDown(await screen.findByRole('tab', { name: TITLE }), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '패널 설정' }));
  await screen.findByRole('dialog', { name: TITLE });
}
const settings = () => screen.queryByRole('dialog', { name: TITLE });
const refuse = async () => {
  fireEvent.click(within(settings()!).getByRole('button', { name: '설비 지우기' }));
  await waitFor(() => expect(views.saveBlocked).toHaveLength(1));
};
const keepsDraft = () => {
  expect(views.saveBlocked).toHaveLength(1);
  expect(within(settings()!).queryByRole('button', { name: '설비 지우기' })).toBeNull();
};
const question = () => screen.queryByRole('dialog', { name: '변경한 내용을 어떻게 할까요?' });
const pick = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: /^저장된 뷰/ }));
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}(?! 동작)`) }));
  await settle();
};

it.each(['other period', 'other panels', 'same screen'])('asks before «%s» is opened over a refused edit of the settings', async name => {
  await mount();
  await refuse();
  await pick(name);
  expect(question()).not.toBeNull();
  fireEvent.click(within(question()!).getByRole('button', { name: '취소' }));
  await waitFor(() => expect(question()).toBeNull());
  expect(views.selected?.view.id).toBe('opened');
  keepsDraft();

  await pick(name);
  fireEvent.click(within(question()!).getByRole('button', { name: '버리고 이동' }));
  await waitFor(() => expect(views.selected?.view.id).toBe(name));
  await settle();
  expect(settings()).toBeNull();
  expect(views.saveBlocked).toEqual([]);
  expect(views.state.modified).toBe(false);
});

it('keeps a refused edit when the view already open is chosen', async () => {
  await mount();
  await refuse();
  await pick('opened');
  expect(question()).toBeNull();
  keepsDraft();
});

it.each(['other period', 'other panels', 'same screen'])('opens «%s» without a question and closes the settings when no edit is refused', async name => {
  await mount();
  await pick(name);
  expect(question()).toBeNull();
  await waitFor(() => expect(views.selected?.view.id).toBe(name));
  await settle();
  expect(settings()).toBeNull();
});

it('is not changed any more once the refused edit is repaired or dropped', async () => {
  await mount();
  await refuse();
  expect(views.state.modified).toBe(true);
  fireEvent.click(within(settings()!).getByRole('button', { name: '설비' }));
  await waitFor(() => expect(views.saveBlocked).toEqual([]));
  expect(views.state.modified).toBe(false);
  await refuse();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(settings()).toBeNull());
  expect(views.state.modified).toBe(false);
});
