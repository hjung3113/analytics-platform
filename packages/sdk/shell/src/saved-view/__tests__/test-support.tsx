import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import type { ReactNode } from 'react';
import { vi } from 'vitest';
import { groupId, spaceId, type SavedViewSupport } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { ToastProbe, createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView as viewOf, testSession, testSpace, type FakeSavedViewStore } from '@ap/kernel/testing';

// One declaration of menu keys: capture, restore and diagnose all read it the same way.
export const baseSupport: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time', 'roomNames'], pageKeys: [] };
export const period = 'from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
export const menu = (id: string, path: string, over: Record<string, unknown> = {}) => ({ id, group: groupId('testGroup'), primary: id === 'home', label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House, permission: 'platform:view' as const, requiresScope: true, context: { ...noContext, time: 'apply' as const, roomNames: 'apply' as const }, savedViews: 'screen' as const, query: { mode: 'apply' as const, required: { context: ['time' as const] } }, pageKeys: [], pageType: 'analysis' as const, features: { export: false, savedView: true, annotate: false, compare: false }, ...over });
export const registry = createRegistry({
  spaces: [testSpace()], groups: [{ id: groupId('testGroup'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [menu('home', '/'), menu('live', '/live', { query: undefined, primary: false, savedViews: undefined, features: { export: false, savedView: false, annotate: false, compare: false } })],
});
export const session = testSession(['platform:view']);
export const L1 = viewOf({ id: 'l1', name: '포토 뷰', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: [{ id: 'p' }], context: { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'] } } as never);

/** The screen of `registry` at `url`. The body registers the saved view support itself. */
export function mountScreen(store: FakeSavedViewStore | undefined, url: string, body: ReactNode, screenRegistry = registry, adapter = testAdapter({ session: () => session })) {
  window.history.replaceState(null, '', `/${url.replace(/^\//, '')}`);
  return render(<I18nProvider><PlatformProvider registry={screenRegistry} adapter={adapter} savedViews={store}>{body}<ToastProbe /></PlatformProvider></I18nProvider>);
}
export const row = (name: string) => ({ name: new RegExp(`^${name}(?! 동작)`) });
// Switching away from unsaved conditions asks first; the tests drop them.
export async function pick(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('button', row(name)));
  const drop = screen.queryByRole('button', { name: '버리고 이동' });
  if (drop) await user.click(drop);
}
export const selector = () => screen.getByRole('button', { name: /^저장된 뷰:/, hidden: true });
export const toasts = () => Array.from(screen.getByRole('list', { name: 'toasts', hidden: true }).querySelectorAll('li'), li => li.textContent);
export const gateOf = () => { let release: () => void = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };
export const prepareScreen = () => { vi.stubGlobal('localStorage', memoryStorage()); localStorage.setItem('platform:query-bar-collapsed:v1:u1:home', 'false'); /* these tests drive the open editor; the arrival default is pinned in QueryBar.test.tsx (#1892) */ vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); window.sessionStorage.clear(); };
export const resetScreen = () => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); };

export const GROUPS = [
  { group: { id: 'g1', kind: 'custom' as const, name: '야간조', memberCount: 2 }, members: [{ userId: 'u7', displayName: '정하늘', affiliation: '포토' }], capabilities: { canView: true, canEditMembers: true, canRename: true, canDelete: true } },
  { group: { id: 'g2', kind: 'org-team' as const, name: '포토팀', memberCount: 5 }, members: [], capabilities: { canView: true, canEditMembers: false, canRename: false, canDelete: false } },
];
export async function startShare(user: ReturnType<typeof userEvent.setup>, name = '공유 뷰') {
  await user.click(await screen.findByRole('button', { name: '저장' }));
  await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
  await user.type(await screen.findByLabelText('뷰 이름'), name);
  await user.click(screen.getByRole('radio', { name: /공유 대상 지정/ }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
  const picker = await screen.findByRole('dialog', { name: '공유 대상' });
  await user.click(await within(picker).findByRole('checkbox', { name: '야간조 (2명)' }));
  return picker;
}

/**
 * The fake store as a server far away: the commit of an overwrite, its answer and the list can each be held on their own. A held list has not read
 * anything yet; with `listAnswer` held it has read and is on its way back.
 */
export function holdableStore(rows: Parameters<typeof createFakeSavedViewStore>[0]) {
  const store = createFakeSavedViewStore(rows);
  const { update, save, list } = store;
  const held: Partial<Record<'commit' | 'answer' | 'list' | 'listAnswer', ReturnType<typeof gateOf>>> = {};
  const net = {
    /** The version each write to a view went out with, in order. */
    updates: [] as { id: string; expectedVersion: number }[],
    saves: [] as Parameters<typeof save>[0][],
    /** The list reads the store has started and answered. */
    lists: { started: 0, answered: 0 },
    offline: false,
    /** An answer that arrives after the session changed: the HTTP adapter turns it into `unavailable`, whatever the server did. */
    loseAnswers: false,
    hold: (...parts: (keyof typeof held)[]) => { for (const part of parts) held[part] = gateOf(); },
    /** Leaves what already waits behind the gate waiting, and lets later calls through. The answer opens it. */
    takeGate: (part: keyof typeof held) => { const gate = held[part]; delete held[part]; return async () => { gate?.release(); await settle(); }; },
    release: (part: keyof typeof held) => net.takeGate(part)(),
  };
  store.update = async (id, patch, opts) => {
    net.updates.push({ id, expectedVersion: opts.expectedVersion });
    const { commit, answer } = held;
    await commit?.promise;
    const result = await update(id, patch, opts);
    await answer?.promise;
    return net.loseAnswers ? { ok: false, reason: 'unavailable' } : result;
  };
  store.save = async draft => { net.saves.push(draft); return save(draft); };
  store.list = async key => {
    net.lists.started += 1;
    const { list: read, listAnswer } = held;
    await read?.promise;
    if (net.offline) throw new Error('offline');
    const rowsRead = await list(key);
    await listAnswer?.promise;
    net.lists.answered += 1;
    return rowsRead;
  };
  return { store, net };
}
/** Lets every answer that is not held reach the screen. */
export const settle = () => act(async () => { await new Promise(done => setTimeout(done, 20)); });
