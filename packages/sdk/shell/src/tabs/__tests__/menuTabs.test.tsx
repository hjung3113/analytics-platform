import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { formatPeriod } from '@ap/contracts';
import { MAX_LIVE_TABS } from '../liveTabs';
import { liveTabsKey, resetLiveTabsForTests } from '../liveTabsSession';
import { app, card, cards, click, go, host, main, mount, names, open, otherPerson, row, search, session, settle, start, stored, strip, title, eachTabsApp, withoutPeriod } from './test-support';

eachTabsApp();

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

  it('goes to the tab that shows it, as it was left, and the screen, not its title, has the focus that went with the other page', async () => {
    await start('/mars/a?v=1&part=x');
    await open('b');
    await click(row('a'));
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('main')); });
    expect([names(), title(), host.pageParam('part')]).toEqual([['*메뉴 a', '메뉴 b'], '메뉴 a', 'x']);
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

  it('keeps a side screen without the platform’s presentation keys', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await act(async () => { main.setSide({ menuId: 'c', params: {}, query: '?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00&part=p&personal-settings=1' }); });
    await settle();
    const list = sessionStorage.getItem(liveTabsKey(`${window.location.origin}/ ${session.user.id}`));
    expect(list).toContain('&part=p"');
    expect(list).not.toContain('personal-settings');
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
    cleanup(); resetLiveTabsForTests();
    // The tabs up to the last one come from the stored list: opening each draws all the cards again, too slow for a busy machine.
    const key = liveTabsKey(`${window.location.origin}/ ${session.user.id}`);
    const list = JSON.parse(sessionStorage.getItem(key)!);
    const [, b] = list.board.sheets;
    for (let at = 2; at < MAX_LIVE_TABS - 1; at += 1) list.board.sheets.push({ ...b, id: `t${at}` });
    sessionStorage.setItem(key, JSON.stringify(list));
    mount();
    await waitFor(() => { expect(cards()).toHaveLength(MAX_LIVE_TABS - 1); });
    await act(async () => { main.open('last', '/mars/b?v=1'); });
    await settle();
    const address = window.location.href;
    expect(cards()).toHaveLength(MAX_LIVE_TABS);
    await click(row('c'));
    expect([cards().length, window.location.href]).toEqual([MAX_LIVE_TABS, address]);
    expect(document.querySelector('[data-toast-item]')?.textContent).toContain('탭은 20개까지');
    // The undo goes with its toast, so focus is on the card also when it brings nothing back.
    await click(cards()[0].parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
    await act(async () => { main.open('one more', '/mars/b?v=1'); });
    const undo = screen.getByRole('button', { name: '실행 취소' });
    undo.focus();
    await click(undo);
    expect([cards().length, document.activeElement === cards().at(-1)]).toEqual([MAX_LIVE_TABS, true]);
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
    row('b').focus();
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

  it('leaves focus in the page also where the address has no title', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await act(async () => { host.navigate('/share/0123456789AbCdEf'); });
    const closer = cards()[0].parentElement!.querySelector<HTMLElement>('[data-tab-close]')!;
    closer.focus();
    await click(closer);
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('main')); });
    expect([strip(), screen.queryByRole('heading', { level: 1 })]).toEqual([null, null]);
  });

  it('closes two tabs before it is drawn again, and brings neither back', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await open('c');
    const closers = cards().slice(0, 2).map(tab => tab.parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
    act(() => { for (const closer of closers) closer.click(); });
    await settle();
    expect([strip(), title(), stored().length]).toEqual([null, '메뉴 c', 1]);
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

  it('shows no tab as selected on a route without a menu, and a click on one brings back both its screens', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await act(async () => { main.setSide({ menuId: 'c', params: {}, query: '?v=1' }); });
    await act(async () => { host.navigate('/nowhere'); });
    await settle();
    expect(names()).toEqual(['메뉴 a', '메뉴 b메뉴 c']);
    await click(cards()[1]);
    await waitFor(() => { expect(title()).toBe('메뉴 b'); });
    // Nothing opens beside: the first screen stays the one worked in, and by Back focus is not taken there either.
    const side = () => document.querySelector<HTMLElement>('[data-side-screen]');
    expect([names(), side()?.dataset.working]).toEqual([['메뉴 a', '*메뉴 b메뉴 c'], 'false']);
    await go(() => { window.history.go(-1); });
    await go(() => { window.history.go(-1); });
    expect([title(), side()?.dataset.working]).toEqual(['메뉴 b', 'false']);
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

  it('goes on with the shown tab where another deployment left the window as one with a single tab, and keeps the saved view of a tab nobody closed', async () => {
    await start('/mars/a?v=1');
    const view = `platform:saved-view:main-selected:v2:${JSON.stringify([session.user.id, 'a', main.tab])}`;
    const version = `platform:saved-view:open-version:v1:${view}`;
    sessionStorage.setItem(view, 'morning'); sessionStorage.setItem(version, '3:morning');
    await open('b');
    cleanup(); resetLiveTabsForTests();
    // What the other deployment writes for its own one tab. Both keep the window's tab under the same key.
    expect(sessionStorage.getItem(`platform:tab-at:${session.user.id}`)).not.toBeNull();
    sessionStorage.removeItem(`platform:tab-at:${session.user.id}`);
    mount();
    await waitFor(() => { expect(title()).toBe('메뉴 b'); });
    await waitFor(() => { expect(stored()).toHaveLength(1); });
    expect([sessionStorage.getItem(view), sessionStorage.getItem(version)]).toEqual(['morning', '3:morning']);
    await go(() => { window.history.back(); });
    expect([title(), sessionStorage.getItem(view), sessionStorage.getItem(version)]).toEqual(['메뉴 a', 'morning', '3:morning']);
  });

  it('belongs to the person who opened the tabs', async () => {
    const { rerender } = await start('/mars/a?v=1');
    await open('b');
    rerender(app(otherPerson));
    await waitFor(() => { expect(strip()).toBeNull(); });
    expect(screen.queryByRole('button', { name: '최근 닫은 탭' })).toBeNull();
    expect(title()).toBe('메뉴 b');
    rerender(app());
    await waitFor(() => { expect(names()).toEqual(['메뉴 a', '*메뉴 b']); });
  });

  it('shows a tab where it was left, by a click, by Back and from a route without a menu, and leaves a move inside a tab to Kernel', async () => {
    const width = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 700));
    onTestFinished(() => { width.mockRestore(); });
    await start('/mars/a?v=1');
    await act(async () => { main.setSide({ menuId: 'c', params: {}, query: '?v=1' }); });
    await search('b');
    await waitFor(() => { expect(cards()).toHaveLength(2); });
    // In a narrow window the two screens stand over each other, so all three scroll.
    const scrollers = () => ['#platform-main', '[data-side-scroll]', '[data-board-window-area]'].flatMap(selector => document.querySelector(selector) ?? []);
    const down = (to: number) => { for (const element of scrollers()) { fireEvent.wheel(element); element.scrollTop = to; fireEvent.scroll(element); } };
    const tops = () => scrollers().map(({ scrollTop }) => scrollTop);
    const first = () => tops()[0];
    down(300);
    await click(cards()[0]);
    expect(tops()).toEqual([0, 0, 0]);
    down(200);
    await go(() => { window.history.back(); });
    expect([title(), first()]).toEqual(['메뉴 b', 300]);
    await act(async () => { host.navigate('/mars/b?v=1&part=x', { replace: true }); });
    expect(first()).toBe(300);
    await act(async () => { host.navigate('/nowhere'); });
    down(0);
    await click(cards()[1]);
    expect([title(), first()]).toEqual(['메뉴 b', 300]);
    await click(cards()[0]);
    expect(tops()).toEqual([200, 200, 200]);
  });

  it('is one Tab stop, also on a route without a menu visited from a tab that is closed by now', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await act(async () => { host.navigate('/nowhere'); });
    await click(card('메뉴 a'));
    await open('c');
    await click(card('메뉴 b').parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
    const stops = () => cards().map(tab => tab.tabIndex);
    // Closing a card gives its neighbour the focus. While the focus is in the row, the stop is the card that has it: the ⋯ of that card comes next.
    expect(document.activeElement).toBe(card('메뉴 a'));
    expect(stops()).toEqual([0, -1]);
    act(() => { card('메뉴 a').blur(); });
    expect(stops()).toEqual([-1, 0]);
    await go(() => { window.history.go(-2); });
    expect([window.location.pathname, names(), stops()]).toEqual(['/nowhere', ['메뉴 a', '메뉴 c'], [0, -1]]);
  });

  it('has a menu named after its card', async () => {
    await start('/mars/a?v=1');
    await open('b');
    fireEvent.contextMenu(card('메뉴 b'));
    expect(await screen.findByRole('menu', { name: new RegExp('메뉴 b') })).toBeTruthy();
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
    expect(names()).toEqual(['메뉴 a09-25 09:00 ~ 09-26 09:00', '*메뉴 a09-20 → 09-21']);
    await act(async () => { host.setGlobal({ from: '2025-09-25T09:00:00', to: '2025-09-26T09:00:00' }); });
    expect(names()).toEqual([`메뉴 a${formatPeriod('2026-09-25T09:00:00', '2026-09-26T09:00:00', 'ko')}`, `*메뉴 a${formatPeriod('2025-09-25T09:00:00', '2025-09-26T09:00:00', 'ko')}`]);
    const full = () => cards().map(tab => tab.getAttribute('aria-label'));
    expect(full()).toEqual(['메뉴 a · 2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)', '메뉴 a · 2025-09-25 09:00 ~ 2025-09-26 09:00 (24시간)']);
    // The same days with other hours: the words of the query bar already tell them apart, with the length in the full name.
    await act(async () => { host.setGlobal({ from: '2026-09-25T10:00:00', to: '2026-09-26T09:00:00' }); });
    expect(names()).toEqual(['메뉴 a09-25 09:00 ~ 09-26 09:00', '*메뉴 a09-25 10:00 ~ 09-26 09:00']);
    expect(full()).toEqual(['메뉴 a · 2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)', '메뉴 a · 2026-09-25 10:00 ~ 2026-09-26 09:00 (23시간)']);
    // And the same minutes read the same without the seconds, whatever the length says.
    await act(async () => { host.setGlobal({ from: '2026-09-25T09:00:22', to: '2026-09-26T09:00:00' }); });
    expect(names()).toEqual(['메뉴 a09-25 09:00:00 ~ 09-26 09:00:00', '*메뉴 a09-25 09:00:22 ~ 09-26 09:00:00']);
    expect(full()).toEqual(['메뉴 a · 2026-09-25 09:00:00 ~ 2026-09-26 09:00:00', '메뉴 a · 2026-09-25 09:00:22 ~ 2026-09-26 09:00:00']);
    // Also when the lengths are the same.
    await act(async () => { host.setGlobal({ from: '2026-09-25T09:00:22', to: '2026-09-26T09:00:22' }); });
    expect(names()).toEqual(['메뉴 a09-25 09:00:00 ~ 09-26 09:00:00', '*메뉴 a09-25 09:00:22 ~ 09-26 09:00:22']);
    expect(full()).toEqual(['메뉴 a · 2026-09-25 09:00:00 ~ 2026-09-26 09:00:00', '메뉴 a · 2026-09-25 09:00:22 ~ 2026-09-26 09:00:22']);
    // The same period is a copy, told by its number.
    await act(async () => { host.setGlobal({ from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00' }); });
    expect(names()).toEqual(['메뉴 a', '*메뉴 a(2)']);
  });

  it('writes the seconds beside a tab of whole days with the same minutes, whose text is a calendar one', async () => {
    await start('/mars/a?v=1');
    await act(async () => { host.setGlobal({ from: '2026-09-25T00:00:00', to: '2026-09-26T00:00:00' }); });
    fireEvent.keyDown(screen.getByRole('button', { name: '메뉴 a 메뉴 동작' }), { key: 'Enter' });
    await click(await screen.findByRole('menuitem', { name: '새 탭으로 열기' }));
    await waitFor(() => { expect(cards()).toHaveLength(2); });
    await act(async () => { host.setGlobal({ from: '2026-09-25T00:00:01', to: '2026-09-26T00:00:00' }); });
    expect(names()).toEqual(['메뉴 a09-25', '*메뉴 a09-25 00:00:01 ~ 09-26 00:00:00']);
    expect(cards().map(tab => tab.getAttribute('aria-label'))).toEqual(['메뉴 a · 2026-09-25 → 2026-09-25 (1일)', '메뉴 a · 2026-09-25 00:00:01 ~ 2026-09-26 00:00:00']);
  });

  it('says the step past the first one on its card and follows a move of it, with no other tab of its menu there (#4748)', async () => {
    await start('/mars/b?v=1');
    await open('c');
    const at = () => [names(), withoutPeriod(cards()[1].getAttribute('aria-label')), cards()[1].getAttribute('aria-label')!.split(' · ')[1], cards()[1].title === cards()[1].getAttribute('aria-label')];
    expect(at()).toEqual([['메뉴 b', '*메뉴 c'], '메뉴 c', '전체', true]);
    await act(async () => { host.setPage({ part: '1' }); });
    expect(at()).toEqual([['메뉴 b', '*메뉴 c1'], '메뉴 c', '1', true]);
    await click(cards()[0]);
    expect(names()).toEqual(['*메뉴 b', '메뉴 c1']);
  });

  it('shows the full name of the card that the keyboard is on, and finds a tab by its place (#4748)', async () => {
    await start('/mars/b?v=1');
    await open('c');
    await act(async () => { host.setPage({ part: 'x7' }); });
    const full = card('메뉴 cx7').getAttribute('aria-label')!;
    await click(card('메뉴 b'));
    act(() => { card('메뉴 b').focus(); });
    fireEvent.keyDown(card('메뉴 b'), { key: 'ArrowRight' });
    expect((await screen.findByRole('tooltip')).textContent).toBe(full);
    await click(card('메뉴 cx7').parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
    await click(screen.getByRole('button', { name: '최근 닫은 탭' }));
    fireEvent.change(screen.getByRole('combobox', { name: '탭 찾기' }), { target: { value: 'x7' } });
    expect(screen.getAllByRole('option').map(one => one.textContent)).toEqual([full]);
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
