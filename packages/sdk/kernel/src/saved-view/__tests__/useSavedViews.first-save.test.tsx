import { useState } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type SavedView, type SavedViewSupport } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport } from '../../index';
import { useSavedViews, type SavedViews } from '../../host';
import { createFakeSavedViewStore, noContext, testAdapter, testSpace, type FakeSavedViewStore } from '../../testing';

const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: [], pageKeys: [] };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('g'), primary: true, path: '/', icon: House,
    label: { ko: 'H', en: 'H' }, description: { ko: '', en: '' }, permission: 'platform:view',
    requiresScope: false, context: { ...noContext, time: 'apply' }, savedViews: 'screen',
    query: { mode: 'apply' }, pageType: 'analysis', pageKeys: [],
    features: { export: false, savedView: true, annotate: false, compare: false, board: false },
  }],
});

const panelsOf = (id: string): MenuViewPanels => ({
  version: 1,
  instances: [{ id, source: { kind: 'declared', panel: id }, inputs: [], outputs: [] }],
});

let views!: SavedViews;
let onViewIdChange = vi.fn();

function Harness({ initialPanels = panelsOf('trend') as MenuViewPanels | null, unsaved = true }: { initialPanels?: MenuViewPanels | null; unsaved?: boolean }) {
  useSavedViewSupport(support);
  const [state, setState] = useState(() => ({ value: initialPanels, made: unsaved, lifetime: {} }));
  useSavedViewPanels({
    value: state.value,
    lifetime: state.lifetime,
    unsaved: state.made ? 'easy' : null,
    onOpen: outcome => setState({ value: outcome === 'unreadable' ? null : outcome as MenuViewPanels | null, made: false, lifetime: {} }),
    onViewIdChange: (id, saved, created) => {
      onViewIdChange(id, saved, created);
      if (saved) setState(now => now.value === saved ? { ...now, made: false } : now);
    },
  });
  views = useSavedViews();
  return null;
}

const mount = async (store: FakeSavedViewStore, opts?: { initialPanels?: MenuViewPanels | null; unsaved?: boolean }) => {
  onViewIdChange = vi.fn();
  const rendered = render(
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}>
        <Harness {...opts} />
      </PlatformProvider>
    </I18nProvider>,
  );
  await waitFor(() => expect(views.status).toBe('ready'));
  return rendered;
};

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('startSave().saveAs first-save idempotency and unknown outcome (#4803)', () => {
  it.each(['unavailable', 'throw'] as const)('returns code save-unknown, refreshes while current, and resends the same key on repeat (%s)', async form => {
    const store = createFakeSavedViewStore([]);
    await mount(store);
    const keys: (string | undefined)[] = [];
    const realSave = store.save;
    let lose = true;
    store.save = async (draft, opts) => {
      keys.push(opts?.idempotencyKey);
      const res = await realSave(draft, opts);
      if (lose) {
        lose = false;
        if (form === 'throw') throw new Error('connection lost');
        return { ok: false, reason: 'unavailable' };
      }
      return res;
    };

    const start = views.startSave();
    const listsBefore = store.reads.filter(r => r === 'list').length;
    const first = await act(() => start.saveAs({ name: '새 뷰', kind: 'menu-view' }));
    expect(first).toEqual({ ok: false, reason: 'unavailable', code: 'save-unknown' });
    await waitFor(() => expect(store.reads.filter(r => r === 'list').length).toBeGreaterThan(listsBefore));
    expect(store.rows.size).toBe(1);

    const second = await act(() => start.saveAs({ name: '  새 뷰 ', kind: 'menu-view' }));
    expect(second.ok).toBe(true);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(store.rows.size).toBe(1);
    expect(onViewIdChange).toHaveBeenCalledTimes(1);
    expect(start.overtaken()).toBe(false);
  });

  it('distinguishes not sent (OFF, no code) from sent-unknown (save-unknown) and does not refresh when stale', async () => {
    const store = createFakeSavedViewStore([]);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const { unmount } = await mount(store);

    const start = views.startSave();
    store.loseSave = true;
    store.saveHold = held;
    const pending = start.saveAs({ name: '떠난 뒤 답', kind: 'menu-view' });
    const listsBeforeUnmount = store.reads.filter(r => r === 'list').length;
    unmount();

    // A call after the screen left is not sent: OFF with no code.
    const notSent = await start.saveAs({ name: '안 보냄', kind: 'menu-view' });
    expect(notSent).toEqual({ ok: false, reason: 'unavailable' });
    expect('code' in notSent).toBe(false);

    release();
    const settled = await pending;
    expect(settled).toEqual({ ok: false, reason: 'unavailable', code: 'save-unknown' });
    expect(store.reads.filter(r => r === 'list').length).toBe(listsBeforeUnmount);
  });

  it('keeps panels unsaved (overtaken true) when a repeat returns panels changed elsewhere or unreadable', async () => {
    const store = createFakeSavedViewStore([]);
    await mount(store);
    store.loseSave = true;

    const start = views.startSave();
    expect(await act(() => start.saveAs({ name: '바뀐 패널', kind: 'menu-view' }))).toEqual({ ok: false, reason: 'unavailable', code: 'save-unknown' });
    const [stored] = [...store.rows.values()];
    expect(stored).toBeDefined();
    store.rows.set(stored!.id, { ...stored!, version: 2, panels: panelsOf('other') } as SavedView);
    store.loseSave = false;

    const repeated = await act(() => start.saveAs({ name: '바뀐 패널', kind: 'menu-view' }));
    expect(repeated.ok).toBe(true);
    expect(onViewIdChange).not.toHaveBeenCalled();
    expect(start.overtaken()).toBe(true);
  });

  it('returns invalid/not-found on a repeat of a deleted view, refreshes, and saves a new view on the next press', async () => {
    const store = createFakeSavedViewStore([]);
    await mount(store);
    store.loseSave = true;

    const start = views.startSave();
    expect(await act(() => start.saveAs({ name: '지워진 뷰', kind: 'menu-view' }))).toEqual({ ok: false, reason: 'unavailable', code: 'save-unknown' });
    const [first] = [...store.rows.values()];
    expect(first).toBeDefined();
    store.rows.delete(first!.id);
    store.loseSave = false;

    const listsBefore = store.reads.filter(r => r === 'list').length;
    const gone = await act(() => start.saveAs({ name: '지워진 뷰', kind: 'menu-view' }));
    expect(gone).toEqual({ ok: false, reason: 'invalid', detail: 'not-found' });
    await waitFor(() => expect(store.reads.filter(r => r === 'list').length).toBeGreaterThan(listsBefore));

    const again = await act(() => start.saveAs({ name: '지워진 뷰', kind: 'menu-view' }));
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.value.view.id).not.toBe(first!.id);
    expect(store.rows.size).toBe(1);
  });
});
