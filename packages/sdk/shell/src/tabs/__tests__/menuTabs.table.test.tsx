import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Profiler } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app, cards, click, eachTabsApp, go, host, main, mount, open, publish, row, search, settle, start, strip } from './test-support';
import { resetLiveTabsForTests } from '../liveTabsSession';
import { nameOf, PUT_TABLE, STATES, TABLE, type Action, type Focus } from './tabTable';

/** The table of the tab moves in the assembled shell (#4523): what is on screen, how many Back steps it took and where focus is. */
eachTabsApp();
// The board draws its panes with a dock that measures itself.
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });

const closer = (at: number) => cards()[at - 1].parentElement!.querySelector<HTMLElement>('[data-tab-close]')!;
const beside = async (menuId: string) => { await act(async () => { main.setSide({ menuId, params: {}, query: '?v=1' }); }); await settle(); };
const board = async () => { await act(async () => { host.navigate('/nowhere'); }); await screen.findByRole('heading', { level: 1, name: '없는 화면' }); await settle(); };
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
    window.history.pushState(null, '', '/nowhere');
    mount();
    await screen.findByRole('heading', { level: 1, name: '없는 화면' });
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
  return host.route !== null && host.platformScreen === null ? `*${[host.route.menu.id, ...(side ? [main.side!.menuId] : [])].join('+')}` : 'board';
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

it.each(PUT_TABLE)('puts a hidden tab from %s', async (state, at, source, after) => {
  await GIVEN[state]();
  const tab = main.tab;
  const count = main.sides.length;
  const before = window.history.length;
  await cardMenu(at, '지금 탭 옆에 놓기');
  expect(main.tab).toBe(tab);
  expect(window.history.length).toBe(before + 1);
  expect(main.sides.slice(count).map(({ screen }) => screen.menuId)).toEqual(source);
  const pane = main.sides[count].id;
  await waitFor(() => { expect(document.activeElement).toHaveAttribute('data-side-screen', pane); });
  const shown = `*${[host.route!.menu.id, ...main.sides.map(({ screen }) => screen.menuId)].join('+')}`;
  const open = strip() ? cards().map(card => card.getAttribute('aria-selected') === 'true' ? shown : menuIn(card.textContent)).join('|') : shown;
  expect(open).toBe(after);
  const list = screen.getByRole('button', { name: /^(탭 목록|최근 닫은 탭)/ });
  await click(list);
  await click(within(screen.getByRole('group', { name: '최근 닫은 탭' })).getAllByRole('option')[0]);
  expect(main.tab).not.toBe(tab);
  expect([host.route!.menu.id, ...main.sides.map(({ screen }) => screen.menuId)]).toEqual(source);
  await go(() => window.history.back());
  expect(main.sides[count].id).toBe(pane);
});

it('leaves the source open when the browser drops the put write', async () => {
  await GIVEN['two tabs']();
  const before = [main.tab, position(), onScreen()];
  const drop = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
  try {
    await cardMenu(1, '지금 탭 옆에 놓기');
    expect(drop).toHaveBeenCalled();
    expect([main.tab, position(), onScreen()]).toEqual(before);
    expect(main.sides).toEqual([]);
    expect(screen.queryByRole('button', { name: /^최근 닫은 탭/ })).toBeNull();
  } finally {
    drop.mockRestore();
  }
});

it('explains why an otherwise usable tab cannot be put beside the current tab', async () => {
  await start('/mars/main-only?v=1');
  expect(screen.getByRole('textbox', { name: 'main-only note' })).toBeVisible();
  await open('c');
  const source = cards()[0].dataset.sheetId;
  fireEvent.contextMenu(cards()[0]);
  const item = await screen.findByRole('menuitem', { name: '지금 탭 옆에 놓기' });
  expect(item).toHaveAttribute('aria-disabled', 'true');
  expect(item).toHaveAccessibleDescription('이 탭에는 옆에 놓을 수 없는 화면이 있습니다.');
  const before = position();
  const push = vi.spyOn(history, 'pushState');
  try {
    await click(item);
    expect(push).not.toHaveBeenCalled();
    expect(position()).toBe(before);
    expect(main.sides).toEqual([]);
    expect(cards().some(card => card.dataset.sheetId === source)).toBe(true);
    expect(item).toBeVisible();
  } finally { push.mockRestore(); }
});

it.each(['session renewal', 'Back'] as const)('puts at selection so menu cleanup cannot write after %s', async change => {
  await GIVEN['two tabs']();
  await open('c');
  const receiving = main.tab;
  fireEvent.contextMenu(cards()[0]);
  const item = await screen.findByRole('menuitem', { name: '지금 탭 옆에 놓기' });
  const timers: (() => void)[] = [];
  const setTimer = globalThis.setTimeout;
  const delayClose = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) => {
    if (delay !== 0) return setTimer(callback, delay, ...args);
    const timer = setTimer(() => {}, 0);
    timers.push(() => { callback(...args); });
    return timer;
  });
  try { fireEvent.click(item); } finally { delayClose.mockRestore(); }
  try {
    expect(timers.length).toBeGreaterThan(0);
    const selected = [main.tab, main.sides.map(({ screen }) => screen.menuId)];
    if (change === 'Back') {
      await go(() => history.back());
      expect(main.sides).toEqual([]);
    } else {
      const current = host.isCurrentGeneration;
      publish();
      expect(current()).toBe(false);
    }
    const accepted = [main.tab, position(), main.sides];
    await act(async () => { timers.splice(0).forEach(run => { run(); }); });
    expect([main.tab, position(), main.sides]).toEqual(accepted);
    expect(selected).toEqual([receiving, ['a']]);
    expect(main.tab).toBe(receiving);
  } finally {
    await act(async () => { timers.splice(0).forEach(run => { run(); }); });
  }
});

it('commits the side screen with its source in exactly one tab list', async () => {
  let source: string | undefined;
  const commits: { open: boolean; recent: boolean; side: boolean }[] = [];
  window.history.replaceState(null, '', '/mars/a?v=1');
  render(<Profiler id="put" onRender={() => {
    if (source === undefined) return;
    commits.push({
      open: cards().some(card => card.dataset.sheetId === source),
      recent: document.querySelector('button[aria-label="최근 닫은 탭"]') !== null,
      side: document.querySelector('[data-side-screen]:not([hidden])') !== null,
    });
  }}>{app()}</Profiler>);
  await screen.findByRole('heading', { level: 1, name: '메뉴 a' });
  await open('b');
  source = cards()[0].dataset.sheetId;
  await cardMenu(1, '지금 탭 옆에 놓기');
  await waitFor(() => { expect(commits.at(-1)).toEqual({ open: false, recent: true, side: true }); });
  expect(commits.every(({ open, recent, side }) => open !== recent && (!side || recent))).toBe(true);
});

it('keeps the entry and the list when a put is attempted during a leave question that is declined', async () => {
  await GIVEN['two tabs']();
  fireEvent.change(screen.getByRole('textbox', { name: 'b note' }), { target: { value: 'keep this' } });
  fireEvent.contextMenu(cards()[0]);
  const item = await screen.findByRole('menuitem', { name: '지금 탭 옆에 놓기' });
  const before = [main.tab, position(), onScreen()];
  await act(async () => { main.activate('other', '/mars/c?v=1'); });
  const question = await screen.findByRole('alertdialog');
  fireEvent.click(item);
  await click(within(question).getByRole('button', { name: '머무르기' }));
  expect([main.tab, position(), onScreen()]).toEqual(before);
  expect(main.sides).toEqual([]);
  expect(screen.getByRole('textbox', { name: 'b note' })).toHaveValue('keep this');
});

it('keeps the put reason reachable on a menu-less address and omits the item on the shown tab', async () => {
  await GIVEN['two tabs']();
  fireEvent.contextMenu(cards()[1]);
  const menu = await screen.findByRole('menu');
  expect(within(menu).queryByRole('menuitem', { name: '지금 탭 옆에 놓기' })).toBeNull();
  fireEvent.keyDown(menu, { key: 'Escape' });
  await board();
  const card = cards()[0];
  act(() => { card.focus(); });
  fireEvent.keyDown(card, { key: 'F10', shiftKey: true });
  const item = await screen.findByRole('menuitem', { name: '지금 탭 옆에 놓기' });
  expect(item).toHaveAttribute('aria-disabled', 'true');
  expect(item).toHaveAccessibleDescription('지금 탭에 메뉴 화면을 먼저 여세요.');
  const before = position();
  await click(item);
  expect(position()).toBe(before);
  expect(item).toBeVisible();
});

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
