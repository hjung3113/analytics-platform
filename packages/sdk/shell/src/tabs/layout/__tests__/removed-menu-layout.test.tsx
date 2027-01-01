import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testScreen, testSession, testSpace } from '@ap/kernel/testing';
import { AppSidebar } from '../../../frame/AppSidebar';
import { loadTabLayoutDoc } from '../store';
import { legacyBoard as boardOf, legacySheet as sheet, v2Doc, V2_KEY } from '../__fixtures__/legacyBoard';

// #1702 (host-entry-contract §7): stored items of a menu the registry no longer lists are kept and never throw.
// `loadTabLayoutDoc` preserves a stored cell of an absent menu without writing anything back; the sidebar hides a stored recent visit of an absent menu.

const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const apply = { ...noContext, time: 'apply' as const };
const entry = (id: string, path: string, over: Record<string, unknown> = {}) => ({
  id, group: groupId('equipment'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: apply, pageType: 'analysis' as const, features, pageKeys: ['tab'], component: testScreen, ...over,
});
// No menu `ghost` exists anywhere in this registry.
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('equipment'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
  menus: [
    { ...entry('home', '/', { features: { ...features, board: false } }), primary: true },
    entry('alpha', '/alpha', { label: { ko: '알파', en: 'Alpha' } }),
  ],
});
/** A stored cell whose menu the registry does not list. */
const ghost = { menuId: 'ghost', params: {}, query: '' };

beforeEach(() => {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    vi.stubGlobal(name, memoryStorage());
  }
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('a stored tab layout cell of a menu missing from the registry (#1702)', () => {
  it('loadTabLayoutDoc returns the cell and writes nothing', () => {
    const stored = v2Doc(boardOf([sheet('a', { panes: [ghost] })]));
    const raw = JSON.stringify(stored);
    const storage = memoryStorage();
    storage.setItem(V2_KEY, raw);
    const loaded = loadTabLayoutDoc(storage, 'u1', '시트');
    expect(loaded.doc.sheets[0]!.panes.map(p => p.screen)).toEqual([ghost]);
    expect(loaded.notice).toBe(null);
    expect(loaded.readOnly).toBe(false);
    // Reading the stored value back: byte-identical, and no other key appeared.
    expect(storage.getItem(V2_KEY)).toBe(raw);
    expect(storage.length).toBe(1);
  });

  it('the sidebar hides a stored recent visit of the missing menu without throwing', async () => {
    localStorage.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'ghost', url: '/ghost', at: 1 }, { menuId: 'alpha', url: '/alpha', at: 2 }]));
    window.history.replaceState(null, '', '/alpha');
    const session = testSession(['platform:view']);
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}><AppSidebar onToggle={() => {}} /></PlatformProvider></I18nProvider>);
    const recents = await waitFor(() => screen.getByRole('region', { name: '최근 방문' }));
    expect(within(recents).getAllByRole('link')).toHaveLength(1);
    expect(within(recents).getByRole('link', { name: '최근 방문: 알파' })).toBeInTheDocument();
    expect(screen.queryByText(/ghost/)).toBeNull();
  });
});
