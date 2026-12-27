import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { buildQuery, contextCapabilities, emptyGlobal, groupId, spaceId } from '@ap/contracts';
import { useSavedViews } from '../../host';
import { createRegistry, I18nProvider, PlatformProvider } from '../../index';
import { memory } from '../selection-storage';
import { createFakeSavedViewStore, testAdapter, testMenu, testSavedView, testSession, testSpace } from '../../testing';

const period = { from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' };
const query = buildQuery({ ...emptyGlobal, ...period });
const saved = testSavedView({ id: 'saved', context: period });
const label = { ko: '조회', en: 'Query' };
const moduleId = 'module:screen';
const user = '00000000-0000-4000-8000-000000000001';
const legacy = `platform:saved-view:selected:${user}:${moduleId}`;

function setup(overlap: boolean) {
  const menu = (id: string, path: string, primary: boolean) => testMenu({
    id, path, primary, query: { mode: 'apply' }, context: contextCapabilities({ time: 'apply' }), features: { savedView: true },
    savedViewSupport: { menuId: id, menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: [] },
  });
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: moduleId })],
    groups: [{ id: groupId('overview'), space: spaceId('mars'), label, icon: House }],
    menus: [menu(moduleId, '/', true), ...(overlap ? [menu('screen', '/screen', false)] : [])],
  });
  const store = createFakeSavedViewStore([saved]);
  function Probe() {
    const views = useSavedViews();
    return <>
      <output aria-label="selection">{views.status === 'ready' ? views.selected?.view.id ?? 'none' : views.status}</output>
      <button type="button" onClick={() => void views.select(saved.id)}>Select</button>
      <button type="button" onClick={views.clearSelection}>Clear</button>
    </>;
  }
  const tree = (id = user) => {
    const session = testSession(['platform:view'], { user: { id } });
    return <I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} savedViews={store}>
      <Probe />
    </PlatformProvider></I18nProvider>;
  };
  window.history.replaceState(null, '', `/${query}`);
  return tree;
}

const selected = (id: string) => waitFor(() => expect(screen.getByLabelText('selection').textContent).toBe(id));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  memory.clear();
  window.history.replaceState(null, '', '/');
});

it.each([false, true])('restores a colon menu from uniquely owned legacy selection (overlap: %s)', async overlap => {
  window.sessionStorage.setItem(legacy, saved.id);
  const tree = setup(overlap);
  render(tree());
  await selected(overlap ? 'none' : saved.id);
  expect(window.sessionStorage.getItem(legacy)).toBe(saved.id);
});

it.each([false, true])('clears the main selection across a remount and preserves its legacy entry (refused write: %s)', async refused => {
  window.sessionStorage.setItem(legacy, saved.id);
  const tree = setup(false);
  const view = render(tree());
  await selected(saved.id);
  if (refused) {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('Storage refused'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('Storage refused'); });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  view.unmount();
  render(tree());
  await selected('none');
  expect(window.sessionStorage.getItem(legacy)).toBe(saved.id);
});

// A click can come between the paint of the restored selection and the effects of that render, as on a busy page.
it.each([false, true])('keeps a selection cleared as soon as it is painted cleared after a remount (refused write: %s)', async refused => {
  window.sessionStorage.setItem(legacy, saved.id);
  const tree = setup(false);
  const view = render(tree());
  let ownAtClick: string | null | undefined;
  const observer = new MutationObserver(() => {
    if (ownAtClick !== undefined || screen.queryByLabelText('selection')?.textContent !== saved.id) return;
    ownAtClick = window.sessionStorage.getItem(`platform:saved-view:main-selected:v2:${JSON.stringify([user, moduleId])}`);
    if (refused) vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage refused'); });
    screen.getByRole('button', { name: 'Clear' }).click();
  });
  observer.observe(view.container, { childList: true, characterData: true, subtree: true });
  await waitFor(() => expect(ownAtClick).toBeDefined()).finally(() => { observer.disconnect(); });
  // The click came before the effect that takes the selection over.
  expect(ownAtClick).toBeNull();
  await selected('none');
  view.unmount();
  render(tree());
  await waitFor(() => expect(screen.getByLabelText('selection').textContent).not.toBe('loading'));
  expect(screen.getByLabelText('selection').textContent).toBe('none');
  expect(window.sessionStorage.getItem(legacy)).toBe(saved.id);
});

it('isolates the selection when a mounted selector changes to a colliding old identity', async () => {
  const tree = setup(true);
  const first = `platform:saved-view:main-selected:v2:${JSON.stringify([user, moduleId])}`;
  const second = `platform:saved-view:main-selected:v2:${JSON.stringify([`${user}:module`, 'screen'])}`;
  const view = render(tree());
  await selected('none');
  fireEvent.click(screen.getByRole('button', { name: 'Select' }));
  await selected(saved.id);
  window.history.replaceState(null, '', `/screen${query}`);
  view.rerender(tree(`${user}:module`));
  await selected('none');
  expect(window.sessionStorage.getItem(first)).toBe(saved.id);
  expect(window.sessionStorage.getItem(second)).toBeNull();
  expect(window.sessionStorage.getItem(legacy)).toBeNull();
  window.history.replaceState(null, '', `/${query}`);
  view.rerender(tree());
  await selected(saved.id);
});
