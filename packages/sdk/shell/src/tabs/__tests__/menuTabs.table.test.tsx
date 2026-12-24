import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cards, click, eachTabsApp, go, host, main, mount, open, row, search, settle, start, strip } from './test-support';
import { resetLiveTabsForTests } from '../liveTabsSession';
import { nameOf, STATES, TABLE, type Action, type Focus } from './tabTable';

/** The table of the tab moves in the assembled shell (#4523): what is on screen, how many Back steps it took and where focus is. */
eachTabsApp();
// The board draws its panes with a dock that measures itself.
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });

const closer = (at: number) => cards()[at - 1].parentElement!.querySelector<HTMLElement>('[data-tab-close]')!;
const beside = async (menuId: string) => { await act(async () => { main.setSide({ menuId, params: {}, query: '?v=1' }); }); await settle(); };
const board = async () => { await act(async () => { host.navigate('/board'); }); await screen.findByRole('heading', { level: 1, name: '분석 보드' }); await settle(); };
const another = async (menuId: string) => { const before = cards().length; await search(menuId); await waitFor(() => { expect(cards().length).toBeGreaterThan(before); }); await settle(); };

const GIVEN: Record<keyof typeof STATES, () => Promise<unknown>> = {
  'one tab': () => start('/mars/a?v=1'),
  'two tabs': async () => { await start('/mars/a?v=1'); await open('b'); },
  'a menu beside the shown one that another tab shows first': async () => { await start('/mars/a?v=1'); await open('c'); await open('b'); await beside('c'); },
  'a menu only beside another in a hidden tab': async () => { await start('/mars/a?v=1'); await beside('c'); await another('b'); },
  'a detail screen in a hidden tab': async () => { await start('/mars/b-detail?v=1'); await open('a'); },
  'the start screen alone': () => start('/home?v=1'),
  'the start screen next to a tab': async () => { await start('/mars/a?v=1'); await another('start'); },
  'the start screen after the other tab was closed': async () => { await start('/mars/a?v=1'); await another('start'); await click(closer(1)); },
  'a hidden tab just closed': async () => { await start('/mars/a?v=1'); await open('b'); await open('c'); await click(closer(2)); },
  'the shown tab just closed': async () => { await start('/mars/a?v=1'); await open('b'); await open('c'); await click(cards()[1]); await click(closer(2)); },
  'the board from a tab with two screens': async () => { await start('/mars/a?v=1'); await open('b'); await beside('c'); await board(); },
  'the board from the only tab': async () => { await start('/mars/a?v=1'); await board(); },
  'the board from a tab closed since': async () => {
    await start('/mars/a?v=1'); await open('b'); await board(); await click(cards()[0]); await open('c'); await click(closer(2));
    await go(() => { window.history.go(-2); });
  },
  'the board opened anew at its address': async () => {
    await start('/mars/a?v=1'); await open('b');
    cleanup(); resetLiveTabsForTests();
    window.history.pushState(null, '', '/board');
    mount();
    await screen.findByRole('heading', { level: 1, name: '분석 보드' });
    await waitFor(() => { expect(cards()).toHaveLength(2); });
    await settle();
  },
};

const rail = () => document.querySelector<HTMLElement>('nav[aria-label="시스템 레일"]')!;
const press = async (element: HTMLElement) => { act(() => { element.focus(); }); await click(element); };
const cardMenu = async (at: number, item: string) => { const card = cards()[at - 1]; act(() => { card.focus(); }); fireEvent.contextMenu(card); await click(await screen.findByRole('menuitem', { name: item })); };
/** Does it as a person does and gives what focus returns to when it stays with them. */
async function perform(action: Action): Promise<HTMLElement> {
  switch (action.do) {
    case 'pick': {
      if (action.row) { const link = row(action.menu); await press(link); return link; }
      const button = rail().querySelector<HTMLElement>('[aria-keyshortcuts]')!;
      await press(button);
      await click(await screen.findByRole('option', { name: new RegExp(`메뉴 ${action.menu}(?!-)`) }));
      return button;
    }
    case 'resume': {
      const button = rail().querySelector('button')!;
      await press(button);
      const card = await waitFor(() => document.querySelector<HTMLElement>('[data-switcher-card]')!);
      expect(card.textContent).toContain(`이어서: 메뉴 ${action.menu}`);
      await click(card);
      return button;
    }
    case 'new': {
      const button = screen.queryByRole('button', { name: `메뉴 ${action.menu} 메뉴 동작` });
      // The board has no sidebar with the menus of a system: there the strip has «새 탭».
      if (!button) {
        const add = screen.getByRole('button', { name: '새 탭' });
        await press(add);
        await click(await screen.findByRole('option', { name: new RegExp(`메뉴 ${action.menu}(?!-)`) }));
        return add;
      }
      act(() => { button.focus(); });
      fireEvent.keyDown(button, { key: 'Enter' });
      await click(await screen.findByRole('menuitem', { name: '새 탭으로 열기' }));
      return button;
    }
    case 'show': { const card = cards()[action.tab - 1]; await press(card); return card; }
    case 'close': { const button = closer(action.tab); await press(button); return button; }
    case 'duplicate': { const card = cards()[action.tab - 1]; await cardMenu(action.tab, '복제'); return card; }
    case 'reopen': {
      const button = action.undo ? screen.getByRole('button', { name: '실행 취소' }) : screen.getByRole('button', { name: /^(탭 목록|최근 닫은 탭)/ });
      await press(button);
      if (!action.undo) await click(within(screen.getByRole('group', { name: '최근 닫은 탭' })).getAllByRole('option')[0]);
      return button;
    }
  }
}
const menuIn = (text: string | null) => text?.replace(/\(\d+\)/, '').match(/메뉴 [a-z]+(-detail)?/g)?.map(name => name.slice(3)).join('+') ?? '';
/** The cards, or the page where one tab draws none. */
function onScreen() {
  if (strip()) return cards().map(card => (card.getAttribute('aria-selected') === 'true' ? '*' : '') + menuIn(card.textContent)).join('|');
  const side = document.querySelector<HTMLElement>('[data-side-screen]');
  return host.platformScreen === null ? `*${[host.route!.menu.id, ...(side ? [main.side!.menuId] : [])].join('+')}` : 'board';
}
const withoutBoardMark = (after: string) => (after.includes('|') ? after.replace('~', '') : after.startsWith('*') ? after : 'board');
function where(caller: HTMLElement): Focus | string {
  const at = document.activeElement as HTMLElement;
  if (cards().includes(at)) return `card ${cards().indexOf(at) + 1}`;
  if (at.dataset.sideScreen !== undefined) return 'side';
  if (at.tagName === 'H1') return 'title';
  return at === caller ? 'caller' : at.outerHTML.slice(0, 90);
}
/** The entry the person is on: Kernel numbers those it writes, so one it did not write yet is the last one. */
const position = () => (window.history.state as { apIdx?: number } | null)?.apIdx;

describe('each action from each state (#4523)', () => {
  it.each(TABLE.map(row => ({ name: nameOf(row), row })))('$name', async ({ row: [state, action, write, after, focus] }) => {
    await GIVEN[state]();
    const from = { tab: main.tab, at: position(), length: window.history.length };
    const caller = await perform(action);
    await waitFor(() => { expect(onScreen()).toBe(withoutBoardMark(after)); expect(where(caller)).toBe(focus); });
    await settle();
    expect([onScreen(), where(caller)]).toEqual([withoutBoardMark(after), focus]);
    // The names do not tell a new tab from the entry's own one.
    if (write === 'here' || write === 'open') expect(main.tab === from.tab).toBe(write === 'here');
    // A menu picked at its own start with nothing to change writes no entry either.
    const same = write === 'here' && STATES[state].tabs.split('|').includes(after.split('|').find(tab => tab.startsWith('*'))!);
    expect(from.at === undefined ? window.history.length - from.length : position()! - from.at).toBe(write === 'none' || write === 'swap' || same ? 0 : 1);
  });
});
