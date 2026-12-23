import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { useState, type ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, formatPeriod, groupId, spaceId } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { I18nProvider, PlatformProvider, createRegistry, useUnsavedGuard } from '@ap/kernel';
import { useHostPlatform, useMainTab } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../../frame/AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { MAX_LIVE_TABS } from '../liveTabs';
import { liveTabsKey, resetLiveTabsForTests } from '../liveTabsSession';

function Page({ name }: { name: string }) {
  const [note, setNote] = useState('');
  useUnsavedGuard(note !== '');
  return <PlatformPage><input aria-label={`${name} note`} value={note} onChange={event => { setNote(event.target.value); }} /></PlatformPage>;
}
const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House,
  component: (() => <Page name={id} />) as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'overview' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: ['part'], ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'a' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }, { id: groupId('home'), label: { ko: '플랫폼', en: 'P' }, icon: House, space: null }],
  menus: [entry('a', { primary: true }), entry('b'), entry('c'), entry('b-detail', { navHidden: true, parent: 'b' }), entry('start', { path: '/home', group: groupId('home'), primary: true })],
  platformHomeMenuId: 'start',
});

let host: ReturnType<typeof useHostPlatform>;
let main: ReturnType<typeof useMainTab>;
function Probe() { host = useHostPlatform(); main = useMainTab(); return null; }
const session = testSession(['platform:view']);
const app = (person = session) => <I18nProvider><PlatformProvider adapter={testAdapter({ session: () => person })} registry={registry} mainTabs><Probe /><AppShell><RouteOutlet /></AppShell></PlatformProvider></I18nProvider>;
const mount = () => render(app());
const start = async (address: string) => { window.history.replaceState(null, '', address); const view = mount(); await screen.findAllByRole('heading', { level: 1 }); return view; };
/** Also while a question covers the page and hides it from the accessibility tree. */
const strip = () => screen.queryByRole('tablist', { name: '열린 탭', hidden: true });
const cards = () => (strip() ? within(strip()!).getAllByRole('tab', { hidden: true }) : []);
/** A full name ends with the period its screen shows. */
const withoutPeriod = (name: string | null) => name?.split(' · ')[0];
const names = () => cards().map(tab => (tab.getAttribute('aria-selected') === 'true' ? '*' : '') + tab.textContent);
const card = (name: string) => cards().find(tab => tab.textContent === name)!;
const title = () => screen.getByRole('main').querySelector('h1')?.textContent;
const row = (id: string) => within(document.getElementById('platform-nav')!).getByRole('link', { name: `메뉴 ${id}` });
const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
const click = async (element: HTMLElement) => { fireEvent.click(element); await settle(); };
/** Opens a menu that is not open and waits for its tab. */
const open = async (id: string) => { const before = cards().length; await click(row(id)); await waitFor(() => { expect(title()).toBe(`메뉴 ${id}`); expect(cards().length).toBeGreaterThan(before); }); };
/** Picks a menu in the palette, also where the sidebar is folded or lists another space. */
const search = async (id: string) => { await act(async () => { host.setPaletteOpen(true); }); await click(await screen.findByRole('option', { name: new RegExp(`메뉴 ${id}(?!-)`) })); };
const go = async (move: () => void) => { await act(async () => { const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); }); move(); await popped; }); await settle(); };
const stored = () => (JSON.parse(sessionStorage.getItem(liveTabsKey(`${window.location.origin}/ ${session.user.id}`))!) as { board: { sheets: { panes: { screen: { menuId: string }; previous: unknown }[] }[] } }).board.sheets
  .map(sheet => sheet.panes.map(pane => [pane.screen.menuId, pane.previous]));

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); vi.stubGlobal('innerWidth', 1440);
});
afterEach(() => { cleanup(); resetLiveTabsForTests(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('a menu picked by its name (#4523)', () => {
  it('opens in a tab of its own, one Back step from the one before', async () => {
    await start('/mars/a?v=1&part=x');
    expect(strip()).toBeNull();
    const length = window.history.length;
    await open('b');
    expect([names(), window.history.length]).toEqual([['메뉴 a', '*메뉴 b'], length + 1]);
    expect(document.activeElement?.textContent).toBe('메뉴 b');
    await go(() => { window.history.back(); });
    expect([names(), title(), host.pageParam('part')]).toEqual([['*메뉴 a', '메뉴 b'], '메뉴 a', 'x']);
  });

  it('goes to the tab that shows it, as it was left, and nobody arrives', async () => {
    await start('/mars/a?v=1&part=x');
    await open('b');
    await click(row('a'));
    expect([names(), title(), host.pageParam('part'), document.activeElement?.tagName]).toEqual([['*메뉴 a', '메뉴 b'], '메뉴 a', 'x', 'BODY']);
    expect(card('메뉴 a').parentElement!.dataset.flash).toBe('true');
    expect(stored()).toEqual([[['a', null]], [['b', null]]]);
  });

  it('counts a detail screen without a row of its own as the menu it belongs to', async () => {
    await start('/mars/b-detail?v=1');
    await open('a');
    await click(row('b'));
    expect([names(), title()]).toEqual([['*메뉴 b-detail', '메뉴 a'], '메뉴 b-detail']);
  });

  it('leads to its own start in the tab that shows it', async () => {
    await start('/mars/a?v=1&part=x');
    await open('b');
    await click(card('메뉴 a'));
    await click(row('a'));
    expect([names(), host.pageParam('part')]).toEqual([['*메뉴 a', '메뉴 b'], null]);
  });

  it('takes the place of a start screen that is all its tab showed', async () => {
    await start('/home?v=1');
    await act(async () => { host.navigate('/mars/a?v=1'); });
    await go(() => { window.history.back(); });
    await search('c');
    await waitFor(() => { expect(title()).toBe('메뉴 c'); });
    expect(strip()).toBeNull();
  });

  it('leads to the side screen where only that shows it, and brings the person there', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await act(async () => { main.setSide({ menuId: 'c', params: {}, query: '?v=1' }); });
    await settle();
    await click(card('메뉴 a'));
    const side = () => document.querySelector<HTMLElement>('[data-side-screen]');
    expect(side()).toBeNull();
    await click(row('c'));
    expect([names(), document.activeElement === side(), side()!.dataset.working]).toEqual([['메뉴 a', '*메뉴 b메뉴 c'], true, 'true']);
  });

  it('opens once more from the row’s own menu, with a number that stays', async () => {
    await start('/mars/a?v=1');
    for (const count of [2, 3]) {
      fireEvent.keyDown(screen.getByRole('button', { name: '메뉴 a 메뉴 동작' }), { key: 'Enter' });
      await click(await screen.findByRole('menuitem', { name: '새 탭으로 열기' }));
      await waitFor(() => { expect(cards()).toHaveLength(count); });
    }
    expect(cards().map(tab => withoutPeriod(tab.getAttribute('aria-label')))).toEqual(['메뉴 a', '메뉴 a (2)', '메뉴 a (3)']);
    cards()[1].focus();
    fireEvent.keyDown(cards()[1], { key: 'Delete' });
    await settle();
    expect(cards().map(tab => withoutPeriod(tab.getAttribute('aria-label')))).toEqual(['메뉴 a', '메뉴 a (3)']);
  });

  it('leaves a click for the browser’s own tab alone', async () => {
    await start('/mars/a?v=1');
    await open('b');
    // jsdom follows no link; what counts is that nothing here answers.
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    act(() => { row('c').dispatchEvent(click); });
    expect([click.defaultPrevented, names()]).toEqual([false, ['메뉴 a', '*메뉴 b']]);
  });

  it('opens no more than the limit, and says so', async () => {
    await start('/mars/a?v=1');
    await open('b');
    for (let at = 2; at < MAX_LIVE_TABS; at += 1) await act(async () => { main.open(`t${at}`, '/mars/b?v=1'); });
    await settle();
    const address = window.location.href;
    expect(cards()).toHaveLength(MAX_LIVE_TABS);
    await click(row('c'));
    expect([cards().length, window.location.href]).toEqual([MAX_LIVE_TABS, address]);
    expect(document.querySelector('[data-toast-item]')?.textContent).toContain('탭은 20개까지');
  });
});

describe('the tab strip (#4523)', () => {
  it('shows a tab as it was left with a side screen, without moving focus there', async () => {
    await start('/mars/a?v=1');
    await act(async () => { main.setSide({ menuId: 'c', params: {}, query: '?v=1' }); });
    expect((document.activeElement as HTMLElement).dataset.working).toBe('true');
    await search('b');
    await waitFor(() => { expect(cards()).toHaveLength(2); });
    const first = cards()[0];
    first.focus();
    await click(first);
    expect([names()[0], document.activeElement === first, document.querySelector<HTMLElement>('[data-side-screen]')!.dataset.working]).toEqual(['*메뉴 a메뉴 c', true, 'false']);
    expect(stored()).toEqual([[['a', null], ['c', null]], [['b', null]]]);
  });

  it('closes the shown tab for its neighbour in the same entry, and undo puts it back and shows it', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await open('c');
    await click(card('메뉴 b'));
    const length = window.history.length;
    fireEvent.keyDown(card('메뉴 b'), { key: 'Delete' });
    card('메뉴 b').focus();
    fireEvent.keyDown(card('메뉴 b'), { key: 'Delete' });
    await settle();
    expect([names(), title(), window.history.length, document.activeElement === card('메뉴 c')]).toEqual([['메뉴 a', '*메뉴 c'], '메뉴 c', length, true]);
    await click(screen.getByRole('button', { name: '실행 취소' }));
    expect([names(), title()]).toEqual([['메뉴 a', '*메뉴 b', '메뉴 c'], '메뉴 b']);
  });

  it('closes a hidden tab without touching the shown one, and Back to it opens it again in its place', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await open('c');
    const address = window.location.href;
    await click(card('메뉴 b').parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
    expect([names(), window.location.href]).toEqual([['메뉴 a', '*메뉴 c'], address]);
    await go(() => { window.history.back(); });
    expect([names(), title()]).toEqual([['메뉴 a', '*메뉴 b', '메뉴 c'], '메뉴 b']);
  });

  it.each([['머무르기', ['메뉴 a', '*메뉴 b'], '메뉴 b'], ['변경 버리고 이동', [], '메뉴 a']])('asks before unsaved input goes with a closed tab: %s', async (answer, left, shown) => {
    await start('/mars/a?v=1');
    await open('b');
    fireEvent.change(screen.getByRole('textbox', { name: 'b note' }), { target: { value: 'x' } });
    await click(card('메뉴 b').parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
    expect(names()).toEqual(['메뉴 a', '*메뉴 b']);
    await click(screen.getByRole('button', { name: answer }));
    await waitFor(() => { expect(title()).toBe(shown); });
    expect(names()).toEqual(left);
  });

  it('keeps the last closed tabs within reach when one tab is left', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await click(card('메뉴 a').parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
    expect(strip()).toBeNull();
    await click(within(screen.getByRole('navigation', { name: '시스템 레일' })).getByRole('button', { name: '최근 닫은 탭' }));
    await click(screen.getByRole('option', { name: /^메뉴 a · / }));
    await waitFor(() => { expect(names()).toEqual(['*메뉴 a', '메뉴 b']); });
  });

  it('shows no tab as selected on the board, and a click on one brings back both its screens', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await act(async () => { main.setSide({ menuId: 'c', params: {}, query: '?v=1' }); });
    await act(async () => { host.navigate('/board'); });
    await settle();
    expect(names()).toEqual(['메뉴 a', '메뉴 b메뉴 c']);
    await click(cards()[1]);
    await waitFor(() => { expect(title()).toBe('메뉴 b'); });
    expect([names(), document.querySelector('[data-side-screen]') !== null]).toEqual([['메뉴 a', '*메뉴 b메뉴 c'], true]);
  });

  it('is there again after a reload, and starts a tab for an address pasted then', async () => {
    await start('/mars/a?v=1');
    await open('b');
    cleanup(); resetLiveTabsForTests();
    mount();
    await waitFor(() => { expect(names()).toEqual(['메뉴 a', '*메뉴 b']); });
    cleanup(); resetLiveTabsForTests();
    window.history.pushState(null, '', '/mars/c?v=1');
    mount();
    await waitFor(() => { expect(names()).toEqual(['메뉴 a', '메뉴 b', '*메뉴 c']); });
  });

  it('belongs to the person who opened the tabs', async () => {
    const { rerender } = await start('/mars/a?v=1');
    await open('b');
    const other = { ...session, user: { ...session.user, id: 'another-person' } };
    rerender(app(other));
    await waitFor(() => { expect(strip()).toBeNull(); });
    expect(screen.queryByRole('button', { name: '최근 닫은 탭' })).toBeNull();
    expect(title()).toBe('메뉴 b');
    rerender(app());
    await waitFor(() => { expect(names()).toEqual(['메뉴 a', '*메뉴 b']); });
  });

  it('shows a tab where it was left, and one that shows another menu by now from its top', async () => {
    await start('/mars/a?v=1');
    await open('b');
    const main = screen.getByRole('main');
    const scroll = (top: number) => { main.scrollTop = top; fireEvent.scroll(main); };
    scroll(300);
    await click(card('메뉴 a'));
    expect(main.scrollTop).toBe(0);
    fireEvent.pointerDown(main);
    scroll(100);
    await click(card('메뉴 b'));
    expect(main.scrollTop).toBe(300);
    await click(card('메뉴 a'));
    expect(main.scrollTop).toBe(100);
    await click(card('메뉴 b'));
    await act(async () => { host.navigate('/mars/c?v=1'); });
    fireEvent.pointerDown(main);
    scroll(50);
    await click(card('메뉴 a'));
    expect(main.scrollTop).toBe(100);
    await go(() => { window.history.go(-2); });
    expect([title(), main.scrollTop]).toEqual(['메뉴 b', 0]);
  });

  it('comes back from the board where it was left, and holds that place against a page that moves by itself', async () => {
    await start('/mars/a?v=1');
    await open('b');
    const main = screen.getByRole('main');
    main.scrollTop = 300;
    fireEvent.scroll(main);
    await act(async () => { host.navigate('/board'); });
    main.scrollTop = 0;
    await click(card('메뉴 b'));
    expect(main.scrollTop).toBe(300);
    main.scrollTop = 345;
    fireEvent.scroll(main);
    await click(card('메뉴 a'));
    await click(card('메뉴 b'));
    expect(main.scrollTop).toBe(300);
  });

  it('is named with its period as the query bar writes it, and follows a change of it', async () => {
    await start('/mars/a?v=1');
    await open('b');
    const at = async (from: string, to: string) => {
      await act(async () => { host.setGlobal({ from, to }); });
      expect(names()).toEqual(['메뉴 a', '*메뉴 b']);
      expect(card('메뉴 b').getAttribute('aria-label')).toBe(`메뉴 b · ${formatPeriod(from, to, 'ko')}`);
    };
    await at('2026-09-25T09:00:00', '2026-09-26T09:00:00');
    await at('2026-09-20T00:00:00', '2026-09-22T00:00:00');
  });

  it('tells two tabs of one menu apart by their periods, as the query bar writes them', async () => {
    await start('/mars/a?v=1');
    await act(async () => { host.setGlobal({ from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00' }); });
    fireEvent.keyDown(screen.getByRole('button', { name: '메뉴 a 메뉴 동작' }), { key: 'Enter' });
    await click(await screen.findByRole('menuitem', { name: '새 탭으로 열기' }));
    await waitFor(() => { expect(cards()).toHaveLength(2); });
    await act(async () => { host.setGlobal({ from: '2026-09-20T00:00:00', to: '2026-09-22T00:00:00' }); });
    expect(names()).toEqual(['메뉴 a09-25 → 09-27', '*메뉴 a09-20 → 09-21']);
  });

  it('opens a tab from its own button for one pick only', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await click(screen.getByRole('button', { name: '새 탭' }));
    await click(await screen.findByRole('option', { name: /메뉴 a/ }));
    await waitFor(() => { expect(names()).toHaveLength(3); });
    await click(screen.getByRole('button', { name: '새 탭' }));
    await act(async () => { host.setPaletteOpen(false); });
    await act(async () => { host.setPaletteOpen(true); });
    await click(await screen.findByRole('option', { name: /메뉴 b/ }));
    expect([names().length, title()]).toEqual([3, '메뉴 b']);
  });

  it('finds a tab by its name in the list', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await open('c');
    await click(card('메뉴 a').parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
    await click(screen.getByRole('button', { name: '탭 목록, 2개' }));
    const box = screen.getByRole('combobox', { name: '탭 찾기' });
    expect(screen.getAllByRole('option').map(one => withoutPeriod(one.textContent))).toEqual(['메뉴 b', '메뉴 c', '메뉴 a']);
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.getByText('맞는 탭이 없습니다')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'B' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => { expect(title()).toBe('메뉴 b'); });
  });
});
