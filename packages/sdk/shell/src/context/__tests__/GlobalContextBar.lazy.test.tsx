import { Suspense, useState, type ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId, type HierarchySource } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, type PlatformMenuEntry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../../frame/AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { GlobalContextBar } from '../LazyGlobalContextBar';

// #1876: a stale lazy shell chunk after a deploy (board host, sidebar hierarchy nav) rejects its import; the region shows a retry, not an empty root.
const { chunkError } = vi.hoisted(() => ({ chunkError: () => new TypeError('Failed to fetch dynamically imported module: /assets/fixture-chunk.js') }));
vi.mock('../../frame/SidebarHierarchyNav', () => { throw chunkError(); });
vi.mock('../../board/BoardHost', () => { throw chunkError(); });

const source: HierarchySource = { listChildren: async () => ({ nodes: [], nextCursor: null }), resolveAncestors: async () => [] } as unknown as HierarchySource;
function Source({ children }: { children: (source: HierarchySource) => ReactNode }) { return children(source); }
const menu = (id: string, over: Partial<PlatformMenuEntry> = {}): PlatformMenuEntry => ({ id, group: groupId('fixture-space'), path: `/${id}`, primary: false, label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House, permission: 'platform:view', requiresScope: false, context: { ...noContext, time: 'apply' }, pageType: 'catalog', features: { export: false, savedView: false, annotate: false, compare: true, board: true } as PlatformMenuEntry['features'], pageKeys: [], component: (() => <p>screen content</p>) as unknown as PlatformMenuEntry['component'], ...over });
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'fixture-home' })],
  groups: [{ id: groupId('fixture-space'), space: spaceId('mars'), label: { ko: '공간', en: 'Space' }, icon: House }],
  menus: [menu('fixture-home', { primary: true, navTree: { label: { ko: '동적 항목', en: 'Dynamic items' }, Source } }), menu('fixture-other')],
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

// The shell's own mount, as `AppShell.chunkFailure.test.tsx` builds it; the bar sits beside the outlet, where a page draws it.
const mountBar = (props: { label?: { visible: string; region: string } } = {}) => render(tree(<GlobalContextBar {...props} />));

// #4380: the bar the Host mounts (`GlobalContextBar` from `@ap/shell`) is a lazy wrapper around `./GlobalContextBar`. The real bar has its own tests.
const { bar } = vi.hoisted(() => ({ bar: vi.fn() }));
vi.mock('../GlobalContextBar', () => ({ GlobalContextBar: bar }));

describe('the lazy GlobalContextBar (#4380)', () => {
  it('keeps the screen that draws it waiting until the bar arrives, then keeps the bar it mounted (and what it holds) through re-renders, and passes its props on', async () => {
    bar.mockImplementation(Draft);
    window.history.replaceState(null, '', '/fixture-home');
    const view = mountBar();
    // The page never shows without its bar: a bar that came later would push it down.
    expect(screen.getByText('screen placeholder')).toBeInTheDocument();
    expect(screen.queryByText('page body')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'type' }));
    expect(screen.getByText('page body')).toBeInTheDocument();
    expect(screen.queryByText('screen placeholder')).toBeNull();
    expect(await screen.findByText('draft 1')).toBeInTheDocument();
    view.rerender(tree(<GlobalContextBar label={{ visible: "a", region: "b" }} />));
    expect(await screen.findByText('draft 1')).toBeInTheDocument();
    expect(bar.mock.lastCall?.[0]).toMatchObject({ label: { visible: 'a', region: 'b' } });
  });
});

/** A bar that holds a draft: a remount would lose it. */
function Draft(props: { label?: { visible: string } }) {
  const [typed, setTyped] = useState(0);
  return <section><button onClick={() => setTyped(typed + 1)}>type</button>draft {typed}</section>;
}
function tree(part: ReactNode) {
  const session = testSession(['platform:view']);
  return <I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })}><AppShell><RouteOutlet /><Suspense fallback={<p>screen placeholder</p>}>{part}<p>page body</p></Suspense></AppShell></PlatformProvider></I18nProvider>;
}
