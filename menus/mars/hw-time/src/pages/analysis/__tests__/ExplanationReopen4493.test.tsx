// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePlatform, type MenuPlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

/** #4493 D14: opening a view turns every panel back to its front, also when it is the view already open. */
it('closes the explanation when the same view is opened again', async () => {
  const view = testSavedView({
    id: 'a', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
    page: [['pins', 'donut']], chartOptions: {}, layout: null, panels: null,
  });
  let views!: SavedViews;
  function Views() { views = useSavedViews(); return null; }
  await renderOverview('', undefined, { realWorkspace: true, savedViews: createFakeSavedViewStore([view]), children: <Views /> });
  await waitFor(() => expect(views.status).toBe('ready'));
  const open = async () => {
    await act(async () => { expect(await views.select('a')).toMatchObject({ ok: true }); });
    await settle();
  };
  await open();
  const tab = document.querySelector('[role="tab"][data-tab-panel-id="donut"]')!;
  fireEvent.keyDown(tab, { key: 'Enter' });
  fireEvent.keyDown(tab, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '이 패널 만든 방법' }));
  await screen.findByRole('heading', { name: '이 패널 만든 방법' });
  await open();
  await waitFor(() => expect(screen.queryByRole('heading', { name: '이 패널 만든 방법' })).toBeNull());
});

const choose = async (panel: string, item: string) => {
  const tab = document.querySelector(`[role="tab"][data-tab-panel-id="${panel}"]`)!;
  fireEvent.keyDown(tab, { key: 'Enter' });
  fireEvent.keyDown(tab, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
};
const explanation = () => screen.queryByRole('heading', { name: '이 패널 만든 방법' });

it('closes the explanation and the settings when another view with the same conditions and panels is opened', async () => {
  const [first, second] = ['a', 'b'].map(id => testSavedView({
    id, name: id, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
    page: [['pins', 'donut']], chartOptions: {}, layout: null, panels: null,
  }));
  let views!: SavedViews;
  function Views() { views = useSavedViews(); return null; }
  await renderOverview('', undefined, { realWorkspace: true, showDetail: true, savedViews: createFakeSavedViewStore([first!, second!]), children: <Views /> });
  await waitFor(() => expect(views.status).toBe('ready'));
  const open = async (id: string) => {
    await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); });
    await settle();
  };
  await open('a');
  await choose('donut', '이 패널 만든 방법');
  await waitFor(() => expect(explanation()).not.toBeNull());
  await choose('donut', '패널 설정');
  await screen.findByRole('dialog');
  expect(explanation()).not.toBeNull();
  await open('b');
  await waitFor(() => expect(explanation()).toBeNull());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.querySelector('[role="tab"][data-tab-panel-id="donut"]')).not.toBeNull();
});

/** The trend opens in a place of its own at the Module step. It is the same panel, so its explanation stays (#4493). */
it('keeps the explanation of the trend open over a drill to its Module and back', async () => {
  let platform!: MenuPlatform;
  function Probe() { platform = usePlatform(); return null; }
  await renderOverview('&moduleType=PM&drillMotion=Chuck&trend=PM1/Chuck', undefined, { realWorkspace: true, children: <Probe /> });
  const place = () => explanation()?.closest('[data-dock-panel]')?.getAttribute('data-dock-panel');
  await choose('trend', '이 패널 만든 방법');
  await waitFor(() => expect(place()).toBe('trend'));
  const tree = document.querySelector<HTMLElement>('[data-dock-panel="tree"]')!;
  fireEvent.click(within(tree).getAllByText('PM1', { exact: true })[0]!);
  await waitFor(() => expect(platform.pageParam('drillModule')).toBe('PM1'));
  await settle();
  expect(place()).toBe('default-trend');
  // Back has the trend in its address again.
  act(() => window.history.back());
  await waitFor(() => expect(platform.pageParam('drillModule')).toBeNull());
  await settle();
  expect(place()).toBe('trend');
  // Leaving the Module step by a drill closes the trend, and its explanation with it.
  act(() => window.history.forward());
  await waitFor(() => expect(platform.pageParam('drillModule')).toBe('PM1'));
  await settle();
  expect(place()).toBe('default-trend');
  act(() => platform.setPage({ drillModule: null, trend: null }));
  await settle();
  expect(explanation()).toBeNull();
});
