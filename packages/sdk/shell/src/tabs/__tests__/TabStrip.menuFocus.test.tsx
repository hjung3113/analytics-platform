import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { card, cards, eachTabsApp, open, settle, start } from './test-support';

eachTabsApp();

async function openTabMenu(name: string) {
  fireEvent.contextMenu(card(name));
  return screen.findByRole('menu');
}

describe('TabStrip context menu focus (#5024)', () => {
  it('reaches the tab menu button from a focused tab and returns focus to that button', async () => {
    const user = userEvent.setup();
    await start('/mars/a?v=1');
    await open('b');
    act(() => card('메뉴 b').focus());
    await user.tab();
    const button = screen.getByRole('button', { name: /^메뉴 b .* 탭 메뉴$/ });
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('menuitem', { name: '복제' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => { expect(button).toHaveFocus(); });
  });

  it('opens, closes and opens the tab menu with each press of its button (#4694)', async () => {
    const user = userEvent.setup();
    await start('/mars/a?v=1');
    await open('b');
    const button = screen.getByRole('button', { name: /^메뉴 b .* 탭 메뉴$/ });
    for (const shown of [true, false, true, false]) {
      await user.click(button);
      await settle();
      expect(screen.queryAllByRole('menu')).toHaveLength(shown ? 1 : 0);
      expect(button).toHaveAttribute('aria-expanded', String(shown));
    }
  });

  it.each(['a right click', 'Shift+F10'])('closes a tab menu opened by %s with one press of its button (#4694)', async how => {
    const user = userEvent.setup();
    await start('/mars/a?v=1');
    await open('b');
    if (how === 'a right click') fireEvent.contextMenu(card('메뉴 b'));
    else { act(() => card('메뉴 b').focus()); fireEvent.keyDown(card('메뉴 b'), { key: 'F10', shiftKey: true }); }
    await screen.findByRole('menu');
    const button = screen.getByRole('button', { name: /^메뉴 b .* 탭 메뉴$/, hidden: true });
    await user.click(button);
    await settle();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('has a Tab stop at once when the card with the focus is closed, before the focus is handed on', async () => {
    await start('/mars/a?v=1');
    await open('b');
    await open('c');
    act(() => card('메뉴 a').focus());
    const stops: number[] = [];
    const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      if (cards().length === 2) stops.push(cards().filter(tab => tab.tabIndex === 0).length);
    });
    try {
      await act(async () => { fireEvent.keyDown(card('메뉴 a'), { key: 'Delete' }); });
      await settle();
    } finally {
      focus.mockRestore();
    }
    expect(stops.length).toBeGreaterThan(0);
    expect(new Set(stops)).toEqual(new Set([1]));
  });

  it('returns focus to the menu button when the context menu opens on the button itself', async () => {
    const user = userEvent.setup();
    await start('/mars/a?v=1');
    await open('b');
    act(() => card('메뉴 b').focus());
    await user.tab();
    const button = screen.getByRole('button', { name: /^메뉴 b .* 탭 메뉴$/ });
    fireEvent.contextMenu(button);
    await screen.findByRole('menu');
    await user.keyboard('{Escape}');
    await waitFor(() => { expect(button).toHaveFocus(); });
  });

  it('keeps focus on an outside input when the tab menu closes on an outside press', async () => {
    const user = userEvent.setup();
    await start('/mars/a?v=1');
    await open('b');
    await openTabMenu('메뉴 b');

    const input = screen.getByRole('textbox', { name: 'b note' });
    await user.click(input);
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
    await settle();

    expect(document.activeElement === input).toBe(true);
    await user.type(input, 'hello');
    expect(input).toHaveValue('hello');
  });

  it('returns focus to the tab on Escape', async () => {
    const user = userEvent.setup();
    await start('/mars/a?v=1');
    await open('b');
    const tab = card('메뉴 b');
    await openTabMenu('메뉴 b');

    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
    await settle();

    expect(document.activeElement === tab).toBe(true);
  });

  it('keeps the menu open on Tab and Shift+Tab', async () => {
    const user = userEvent.setup();
    await start('/mars/a?v=1');
    await open('b');
    await openTabMenu('메뉴 b');

    await user.keyboard('{Tab}');
    await settle();
    expect(screen.queryByRole('menu')).not.toBeNull();

    await user.keyboard('{Shift>}{Tab}{/Shift}');
    await settle();
    expect(screen.queryByRole('menu')).not.toBeNull();
  });

  it('still runs a picked item action on close', async () => {
    const user = userEvent.setup();
    await start('/mars/a?v=1');
    await open('b');
    await openTabMenu('메뉴 b');

    await user.click(screen.getByRole('menuitem', { name: '복제' }));
    await waitFor(() => { expect(cards()).toHaveLength(3); });
    await settle();

    expect(document.activeElement === card('메뉴 b(2)')).toBe(true);
  });

  it('keeps the roving tab stop on the arrow-focused inactive card on both sides and returns it to the selected card on exit (#4694 C4)', async () => {
    const user = userEvent.setup();
    await start('/mars/a?v=1');
    await open('b');
    await open('c');
    const selected = card('메뉴 b');
    await clickTab(selected);
    expect(selected).toHaveAttribute('aria-selected', 'true');

    // Inactive card before the selected card (a)
    act(() => selected.focus());
    await user.keyboard('{ArrowLeft}');
    const before = card('메뉴 a');
    const beforeMenu = screen.getByRole('button', { name: /^메뉴 a .* 탭 메뉴$/ });
    expect(before).toHaveFocus();
    expect(before).toHaveAttribute('tabindex', '0');
    expect(selected).toHaveAttribute('tabindex', '-1');
    await user.tab();
    expect(beforeMenu).toHaveFocus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');
    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
    await waitFor(() => { expect(beforeMenu).toHaveFocus(); });
    await user.tab({ shift: true });
    expect(before).toHaveFocus();
    expect(before).toHaveAttribute('tabindex', '0');

    // Inactive card after the selected card (c)
    await user.keyboard('{ArrowRight}{ArrowRight}');
    const after = card('메뉴 c');
    const afterMenu = screen.getByRole('button', { name: /^메뉴 c .* 탭 메뉴$/ });
    expect(after).toHaveFocus();
    expect(after).toHaveAttribute('tabindex', '0');
    expect(selected).toHaveAttribute('tabindex', '-1');
    await user.tab();
    expect(afterMenu).toHaveFocus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');
    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
    await waitFor(() => { expect(afterMenu).toHaveFocus(); });
    await user.tab({ shift: true });
    expect(after).toHaveFocus();
    expect(after).toHaveAttribute('tabindex', '0');

    // Leaving the strip returns the stop to the selected card.
    const input = screen.getByRole('textbox', { name: 'b note' });
    act(() => input.focus());
    await waitFor(() => {
      expect(selected).toHaveAttribute('tabindex', '0');
      expect(before).toHaveAttribute('tabindex', '-1');
      expect(after).toHaveAttribute('tabindex', '-1');
    });
  });

  it('reorders tabs when a dragged tab is dropped on the ellipsis or close button of another card (#4694 C5)', async () => {
    await start('/mars/a?v=1');
    await open('b');
    const from = card('메뉴 a');
    const targetCard = card('메뉴 b').closest('[data-tab-card]')!;
    const ellipsis = screen.getByRole('button', { name: /^메뉴 b .* 탭 메뉴$/ });
    const closeBtn = targetCard.querySelector<HTMLElement>('[data-tab-close]')!;
    const transfer = { effectAllowed: 'move', setData: () => {}, getData: () => '' };

    fireEvent.dragStart(from, { dataTransfer: transfer });
    fireEvent.dragOver(ellipsis, { dataTransfer: transfer });
    fireEvent.drop(ellipsis, { dataTransfer: transfer });
    await waitFor(() => { expect(cards().map(tab => tab.textContent)).toEqual(['메뉴 b', '메뉴 a']); });

    fireEvent.dragStart(card('메뉴 b'), { dataTransfer: transfer });
    const aClose = card('메뉴 a').closest('[data-tab-card]')!.querySelector<HTMLElement>('[data-tab-close]')!;
    fireEvent.dragOver(aClose, { dataTransfer: transfer });
    fireEvent.drop(aClose, { dataTransfer: transfer });
    await waitFor(() => { expect(cards().map(tab => tab.textContent)).toEqual(['메뉴 a', '메뉴 b']); });
    expect(closeBtn).toBeTruthy();
  });
});

async function clickTab(tab: HTMLElement) {
  fireEvent.click(tab);
  await settle();
}
