import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { Activity, StrictMode, useState, type ComponentType, type ReactNode } from 'react';
import { beforeEach, expect, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { I18nProvider, PlatformProvider, createRegistry, useUnsavedGuard } from '@ap/kernel';
import { useHostPlatform, useMainTab, useOpenBeside, useRecentScreens } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../../frame/AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { liveTabsKey, resetLiveTabsForTests } from '../liveTabsSession';

/** What a test puts in the page of a menu, none by default. */
export const inPage: { draw: ((name: string) => ReactNode) | null } = { draw: null };
/** The shell with the live tabs over a few synthetic menus, in StrictMode as the app is. */
function Page({ name }: { name: string }) {
  const [note, setNote] = useState('');
  useUnsavedGuard(note !== '');
  return <PlatformPage><input aria-label={`${name} note`} value={note} onChange={event => { setNote(event.target.value); }} />{inPage.draw?.(name)}</PlatformPage>;
}
export const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House,
  component: (() => <Page name={id} />) as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'management' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: ['part', 'tag', 'returnTo'], repeatedPageKeys: ['tag'], ...extra,
});
export const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'a' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }, { id: groupId('home'), label: { ko: '플랫폼', en: 'P' }, icon: House, space: null }],
  menus: [entry('a', { primary: true }), entry('b'), entry('c', { contextResetKeys: ['part'], drill: { levels: [{ key: 'part', label: { ko: '부분', en: 'Part' } }] } }), entry('b-detail', { navHidden: true, parent: 'b' }), entry('item', { path: '/mars/item/:itemId', navHidden: true, parent: 'b' }), entry('news', { path: '/news', group: groupId('home') }), entry('start', { path: '/home', group: groupId('home'), primary: true }),
    entry('main-only', { navHidden: true, parent: 'b', features: { export: false, savedView: false, annotate: false, compare: false, board: false } })],
  retiredMenus: [
    { id: 'old-b', successor: 'b' },
    { id: 'old-c', successor: 'c', page: { part: 'preset' } },
    { id: 'old-item', successor: 'item', paths: ['/legacy/item/:legacyId'], page: { part: 'preset' } },
  ],
  platformHomeMenuId: 'start',
});

export let host: ReturnType<typeof useHostPlatform>;
export let main: ReturnType<typeof useMainTab>;
export let recent: ReturnType<typeof useRecentScreens>;
let openBeside: ReturnType<typeof useOpenBeside>;
/** «옆에 열기» of the first screen, whose menu is `id`: a real opening. Its answer. */
export const beside = async (id: string, period: Parameters<NonNullable<typeof openBeside>['open']>[1] = null) => { let answer = false; await act(async () => { answer = openBeside!.open(id, period); }); await settle(); return answer; };
/** Two openings in one event, as a consumer can write them. */
export const besideTwice = async (first: string, second: string) => { await act(async () => { openBeside!.open(first, null); openBeside!.open(second, null); }); await settle(); };
function Probe() { host = useHostPlatform(); main = useMainTab(); recent = useRecentScreens(); openBeside = useOpenBeside(); return null; }
export const session = testSession(['platform:view']);
export const otherPerson = { ...session, user: { ...session.user, id: 'another-person' } };
/** The errors that the app put on record. */
export const reported = vi.fn(async () => ({ accepted: true }));
const listeners = new Set<() => void>();
/** The server says that its data changed. */
export const publish = () => { act(() => { for (const listener of listeners) listener(); }); };
/** `mode` is what a host does that hides the shell, with the provider left in place. */
export const app = (person = session, { before = null, mode = 'visible', menus = registry }: { before?: ReactNode; mode?: 'visible' | 'hidden'; menus?: typeof registry } = {}) => <StrictMode><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => person, reportClientError: reported, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } })} registry={menus} mainTabs><Probe />{before}<Activity mode={mode}><AppShell><RouteOutlet /></AppShell></Activity></PlatformProvider></I18nProvider></StrictMode>;
export const mount = (menus = registry) => render(app(session, { menus }));
export const start = async (address: string, menus = registry) => { window.history.replaceState(null, '', address); const view = mount(menus); await screen.findAllByRole('heading', { level: 1 }); return view; };
/** Also while a question covers the page and hides it from the accessibility tree. */
export const strip = () => screen.queryByRole('tablist', { name: '열린 탭', hidden: true });
export const cards = () => (strip() ? within(strip()!).getAllByRole('tab', { hidden: true }) : []);
/** A full name ends with the period its screen shows. */
export const withoutPeriod = (name: string | null) => name?.replace(/ · .*?(?=( \(\d+\))?$)/, '');
export const names = () => cards().map(tab => (tab.getAttribute('aria-selected') === 'true' ? '*' : '') + tab.textContent);
export const card = (name: string) => cards().find(tab => tab.textContent === name)!;
export const title = () => screen.getByRole('main').querySelector('h1')?.textContent;
export const row = (id: string) => within(document.getElementById('platform-nav')!).getByRole('link', { name: `메뉴 ${id}` });
export const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
export const click = async (element: HTMLElement) => { fireEvent.click(element); await settle(); };
/** Opens a menu that is not open and waits for its tab. */
export const open = async (id: string) => { const before = cards().length; await click(row(id)); await waitFor(() => { expect(title()).toBe(`메뉴 ${id}`); expect(cards().length).toBeGreaterThan(before); }); };
/** Picks a menu in the palette, also where the sidebar is folded or lists another space. */
export const search = async (id: string) => { await act(async () => { host.setPaletteOpen(true); }); await click(await screen.findByRole('option', { name: new RegExp(`메뉴 ${id}(?!-)`) })); };
export const go = async (move: () => void) => { await act(async () => { const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); }); move(); await popped; }); await settle(); };
export const stored = () => (JSON.parse(sessionStorage.getItem(liveTabsKey(`${window.location.origin}/ ${session.user.id}`))!) as { board: { sheets: { panes: { screen: { menuId: string }; previous: unknown }[] }[] } }).board.sheets
  .map(sheet => sheet.panes.map(pane => [pane.screen.menuId, pane.previous]));

/** One tab and empty storage, until the function it gives is called. */
export function setUpTabsApp() {
  reported.mockClear();
  inPage.draw = null;
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); vi.stubGlobal('innerWidth', 1440);
  return () => { cleanup(); resetLiveTabsForTests(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); };
}
/** jsdom has no layout: everything that is watched is this wide, so the dock draws its places. */
export const stubLayout = () => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly tell: ResizeObserverCallback) {}
    observe(target: Element) { this.tell([{ target, contentRect: new DOMRect(0, 0, 1200, 700) } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {}
    disconnect() {}
  });
};
export const eachTabsApp = () => { beforeEach(setUpTabsApp); };
