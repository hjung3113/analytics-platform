import { act, fireEvent, screen, waitFor, type RenderResult } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { app, card, cards, click, eachTabsApp, names, open, otherPerson, settle, start, title } from './test-support';

/** An action that runs later than it was asked for is the asking person’s, not the next one’s (#4523). */
eachTabsApp();

const item = async (name: string) => { fireEvent.click(await screen.findByRole('menuitem', { name })); };
const press = (element: HTMLElement) => { act(() => { element.focus(); }); fireEvent.keyDown(element, { key: 'Enter' }); };
const table: { name: string; ask: () => Promise<void> }[] = [
  { name: '«새 탭으로 열기» in a row’s menu', ask: async () => { press(screen.getByRole('button', { name: '메뉴 a 메뉴 동작' })); await item('새 탭으로 열기'); } },
  { name: '«복제» in a card’s menu', ask: async () => { fireEvent.contextMenu(card('메뉴 b')); await item('복제'); } },
  { name: '«탭 닫기» in a card’s menu', ask: async () => { fireEvent.contextMenu(card('메뉴 b')); await item('탭 닫기'); } },
  { name: 'a menu in the system switcher', ask: async () => {
    fireEvent.click(document.querySelector<HTMLElement>('nav[aria-label="시스템 레일"] button')!);
    fireEvent.click(await screen.findByRole('link', { name: '메뉴 news' }));
  } },
];

describe('another person signs in before the action runs', () => {
  it.each(table)('$name', async ({ ask }) => {
    let view!: RenderResult;
    view = await start('/mars/a?v=1');
    await open('b');
    const length = window.history.length;
    // The menu is still closing: its focus goes back a moment later.
    await ask();
    view.rerender(app(otherPerson));
    await settle();
    await settle();
    expect([title(), cards(), window.history.length]).toEqual(['메뉴 b', [], length]);
    view.rerender(app());
    await waitFor(() => { expect(names()).toEqual(['메뉴 a', '*메뉴 b']); });
  });

  it.each(table)('$name, with nobody else', async ({ ask }) => {
    await start('/mars/a?v=1');
    await open('b');
    await ask();
    await waitFor(() => { expect(names()).not.toEqual(['메뉴 a', '*메뉴 b']); });
  });

  it('«실행 취소» of a closed tab', async () => {
    const view = await start('/mars/a?v=1');
    await open('b');
    await click(card('메뉴 b').parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
    const undo = screen.getByRole('button', { name: '실행 취소' });
    const props = Object.entries(undo).find(([key]) => key.startsWith('__reactProps'))![1] as { onClick: (event: object) => void };
    view.rerender(app(otherPerson));
    await settle();
    // Its toast goes with the session; the action it held is still the first person’s.
    await act(async () => { props.onClick({ currentTarget: undo, preventDefault() {}, stopPropagation() {} }); });
    await settle();
    expect([title(), cards()]).toEqual(['메뉴 a', []]);
  });
});
