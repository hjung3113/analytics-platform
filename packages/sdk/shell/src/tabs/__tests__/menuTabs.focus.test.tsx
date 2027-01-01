import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { card, cards, click, host, main, open, row, search, settle, start, title, eachTabsApp } from './test-support';

/**
 * Where focus is after each way to another tab (#4523): done at once, refused because the person stays with their unsaved input, and done
 * after they gave it up. The rule: a card that was asked for has it, a page that a person arrives on has it, and a refusal gives it back to
 * what was pressed.
 */
eachTabsApp();

const SIDE = { menuId: 'c', params: {}, query: '?v=1' };
/** Presses with the mouse or a key: focus is on it first. */
const press = async (element: HTMLElement) => { act(() => { element.focus(); }); await click(element); };
const closer = (name: string) => card(name).parentElement!.querySelector<HTMLElement>('[data-tab-close]')!;
const button = (name: string) => screen.getByRole('button', { name });
const option = async (name: RegExp) => click(await screen.findByRole('option', { name }));
const menuItem = async (name: string) => click(await screen.findByRole('menuitem', { name }));
const rail = () => document.querySelector<HTMLElement>('nav[aria-label="시스템 레일"]')!;
const switcher = () => within(rail()).getAllByRole('button', { hidden: true })[0];
const rowMenu = (id: string) => button(`메뉴 ${id} 메뉴 동작`);
const beside = async () => { await act(async () => { main.setSide(SIDE); }); await settle(); };
function where() {
  const at = document.activeElement as HTMLElement;
  if (at === document.body) return 'nowhere';
  if (at === document.getElementById('platform-main')) return 'main';
  if (at.dataset.sideScreen !== undefined) return 'side screen';
  if (at.role === 'tab') return `card ${cards().indexOf(at)} ${at.textContent}`;
  if (/^H\d$/.test(at.tagName)) return `title ${at.textContent}`;
  return at === switcher() ? 'switcher' : `${{ A: 'row', INPUT: 'input' }[at.tagName] ?? 'control'} ${at.getAttribute('aria-label') ?? at.textContent}`;
}
const ab = async () => { await start('/mars/a?v=1'); await open('b'); };
const abc = async () => { await ab(); await open('c'); await click(card('메뉴 b')); };

type Row = { name: string; given: () => Promise<void>; when: () => Promise<void>; at: string; stay?: string; leave?: string };
const table: Row[] = [
  { name: 'a card', given: ab, when: () => press(card('메뉴 a')), at: 'card 0 메뉴 a', stay: 'card 0 메뉴 a', leave: 'card 0 메뉴 a' },
  { name: 'closing the shown one of two tabs', given: ab, when: () => press(closer('메뉴 b')), at: 'title 메뉴 a', stay: 'card 1 메뉴 b', leave: 'title 메뉴 a' },
  { name: 'closing the shown one of three tabs', given: abc, when: () => press(closer('메뉴 b')), at: 'card 1 메뉴 c', stay: 'card 1 메뉴 b', leave: 'card 1 메뉴 c' },
  { name: 'closing a hidden tab', given: abc, when: () => press(closer('메뉴 a')), at: 'card 1 메뉴 c' },
  { name: 'closing the hidden tab after the shown one', given: abc, when: () => press(closer('메뉴 c')), at: 'card 0 메뉴 a' },
  { name: 'closing the only hidden tab', given: ab, when: () => press(closer('메뉴 a')), at: 'title 메뉴 b' },
  { name: '«닫기» in a card’s menu', given: abc, when: async () => { act(() => { card('메뉴 b').focus(); }); fireEvent.contextMenu(card('메뉴 b')); await menuItem('탭 닫기'); await settle(); }, at: 'card 1 메뉴 c', stay: 'card 1 메뉴 b', leave: 'card 1 메뉴 c' },
  { name: '«복제» in a card’s menu', given: ab, when: async () => { act(() => { card('메뉴 b').focus(); }); fireEvent.contextMenu(card('메뉴 b')); await menuItem('복제'); await settle(); }, at: 'card 2 메뉴 b(2)', stay: 'card 1 메뉴 b', leave: 'card 2 메뉴 b(2)' },
  { name: 'moving a tab in a card’s menu', given: ab, when: async () => { act(() => { card('메뉴 b').focus(); }); fireEvent.contextMenu(card('메뉴 b')); await menuItem('왼쪽으로 옮기기'); await settle(); }, at: 'card 0 메뉴 b' },
  { name: 'an open tab in the tab list', given: async () => { await abc(); await click(closer('메뉴 c')); }, when: async () => { await press(button('탭 목록, 2개')); await option(/^메뉴 a · /); await settle(); }, at: 'card 0 메뉴 a', stay: 'control 탭 목록, 2개', leave: 'card 0 메뉴 a' },
  { name: 'a closed tab in the tab list', given: async () => { await abc(); await click(closer('메뉴 c')); }, when: async () => { await press(button('탭 목록, 2개')); await option(/^메뉴 c · /); await settle(); }, at: 'card 2 메뉴 c', stay: 'control 탭 목록, 2개', leave: 'card 2 메뉴 c' },
  { name: 'a closed tab from the rail', given: async () => { await ab(); await click(closer('메뉴 a')); }, when: async () => { await press(button('최근 닫은 탭')); await option(/^메뉴 a · /); await settle(); }, at: 'card 0 메뉴 a', stay: 'control 최근 닫은 탭', leave: 'card 0 메뉴 a' },
  { name: 'an open menu in the menu search', given: ab, when: async () => { act(() => { row('b').focus(); }); await search('a'); await settle(); }, at: 'row 메뉴 b', stay: 'input 메뉴 검색', leave: 'card 0 메뉴 a' },
  { name: 'a side screen in the menu search', given: async () => { await ab(); await click(card('메뉴 a')); await beside(); await click(card('메뉴 b')); }, when: async () => { act(() => { row('b').focus(); }); await search('c'); await settle(); }, at: 'side screen', stay: 'input 메뉴 검색', leave: 'side screen' },
  { name: 'the side screen of the shown tab in the menu search', given: async () => { await ab(); await beside(); act(() => { cards()[1].focus(); }); }, when: async () => { await search('c'); await settle(); }, at: 'side screen' },
  { name: 'the side screen of the only tab in the menu search', given: async () => { await start('/mars/a?v=1'); await beside(); }, when: async () => { await search('c'); await settle(); }, at: 'side screen' },
  { name: 'an open menu in the system switcher', given: async () => { await ab(); await press(switcher()); await click(await screen.findByRole('link', { name: '메뉴 news' })); await waitFor(() => { expect(title()).toBe('메뉴 news'); }); await click(card('메뉴 b')); }, when: async () => { await press(switcher()); await click(await screen.findByRole('link', { name: '메뉴 news' })); await settle(); }, at: 'switcher', stay: 'switcher', leave: 'card 2 메뉴 news' },
  { name: 'an open menu in the sidebar', given: ab, when: () => press(row('a')), at: 'row 메뉴 a', stay: 'row 메뉴 a', leave: 'card 0 메뉴 a' },
  { name: 'a side screen in the sidebar', given: async () => { await ab(); await click(card('메뉴 a')); await beside(); await click(card('메뉴 b')); }, when: () => press(row('c')), at: 'side screen', stay: 'row 메뉴 c', leave: 'side screen' },
  { name: 'a new menu in the sidebar', given: ab, when: () => press(row('c')), at: 'title 메뉴 c', stay: 'row 메뉴 c', leave: 'title 메뉴 c' },
  { name: '«새 탭으로 열기» in a row’s menu', given: ab, when: async () => { act(() => { rowMenu('a').focus(); }); fireEvent.keyDown(rowMenu('a'), { key: 'Enter' }); await menuItem('새 탭으로 열기'); await settle(); }, at: 'title 메뉴 a', stay: 'control 메뉴 a 메뉴 동작', leave: 'title 메뉴 a' },
  { name: '«실행 취소» after closing the shown tab', given: async () => { await abc(); await click(closer('메뉴 b')); }, when: () => press(button('실행 취소')), at: 'card 1 메뉴 b', stay: 'main', leave: 'card 1 메뉴 b' },
  { name: '«실행 취소» after closing a hidden tab', given: async () => { await abc(); await click(closer('메뉴 a')); }, when: () => press(button('실행 취소')), at: 'card 1 메뉴 b' },
  { name: 'a card with a side screen, from a route without a menu', given: async () => { await ab(); await beside(); await act(async () => { host.navigate('/nowhere'); }); await settle(); }, when: () => press(cards()[1]), at: 'card 1 메뉴 b메뉴 c' },
];

describe('focus after a way to another tab (#4523)', () => {
  it('keeps the shown tab while Delete closes the hidden ones one after another (#4748)', async () => {
    await abc();
    const address = window.location.href;
    act(() => { card('메뉴 c').focus(); });
    for (const at of ['card 0 메뉴 a', 'title 메뉴 b']) {
      fireEvent.keyDown(document.activeElement!, { key: 'Delete' });
      await settle();
      expect([where(), title(), window.location.href]).toEqual([at, '메뉴 b', address]);
    }
  });

  it('gives focus to the hidden tab that is left where two are closed before the row is drawn again (#4748)', async () => {
    await abc();
    act(() => { card('메뉴 c').focus(); });
    fireEvent.contextMenu(card('메뉴 c'));
    await menuItem('복제');
    await click(card('메뉴 b'));
    const closers = [closer('메뉴 c'), closer('메뉴 a')];
    act(() => { for (const one of closers) one.click(); });
    await settle();
    expect([where(), title()]).toEqual(['card 1 메뉴 c(2)', '메뉴 b']);
  });

  it.each(table)('$name', async ({ given, when, at }) => {
    await given();
    await when();
    await waitFor(() => { expect(where()).toBe(at); });
    await settle();
    expect(where()).toBe(at);
  });

  it.each(table.flatMap(one => [['머무르기', one.stay], ['변경 버리고 이동', one.leave]].flatMap(([answer, at]) => (at === undefined ? [] : [{ ...one, answer: answer!, at }]))))('$name, with unsaved input: $answer', async ({ given, when, answer, at }) => {
    await given();
    const shown = title()!.replace('메뉴 ', '');
    fireEvent.change(screen.getByRole('textbox', { name: `${shown} note` }), { target: { value: 'x' } });
    await when();
    await click(await screen.findByRole('button', { name: answer }));
    await waitFor(() => { expect(where()).toBe(at); });
    await settle();
    expect(where()).toBe(at);
  });
});
