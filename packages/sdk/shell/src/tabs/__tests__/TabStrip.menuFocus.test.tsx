import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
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
});
