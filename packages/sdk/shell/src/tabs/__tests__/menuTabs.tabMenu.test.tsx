import { act, createEvent, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { card, eachTabsApp, open, settle, start } from './test-support';

/** The menu of a tab (#4523): by mouse and by keyboard, with the keyboard and pointer. */
eachTabsApp();

const focused = (name: string) => { const tab = card(name); act(() => { tab.focus(); }); return tab; };
const two = async () => { await start('/mars/a?v=1'); await open('b'); };
const KEYS = [['Shift+F10', { key: 'F10', shiftKey: true }], ['the Menu key', { key: 'ContextMenu' }]] as const;

describe('the menu of a tab (#4523)', () => {
  it.each(KEYS)('opens with %s at the focused tab, and Escape gives the tab its focus back', async (_name, key) => {
    await two();
    const tab = focused('메뉴 a');
    tab.parentElement!.getBoundingClientRect = () => new DOMRect(40, 8, 160, 32);
    const down = createEvent.keyDown(tab, key);
    fireEvent(tab, down);
    expect(down.defaultPrevented).toBe(true);
    const menu = await screen.findByRole('menu', { name: /메뉴 a.* 탭 메뉴/ });
    const at = document.querySelector<HTMLElement>('[style*="--tab-menu-x"]')!.style;
    expect([at.getPropertyValue('--tab-menu-x'), at.getPropertyValue('--tab-menu-y')]).toEqual(['40px', '40px']);
    await settle();
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
    expect(document.activeElement).toBe(tab);
  });

  it.each(KEYS)('stays one menu in its place where the browser sends contextmenu after %s, to the tab or into the menu', async (_name, key) => {
    await two();
    const tab = focused('메뉴 a');
    tab.parentElement!.getBoundingClientRect = () => new DOMRect(40, 8, 160, 32);
    fireEvent.keyDown(tab, key);
    const menu = await screen.findByRole('menu');
    for (const target of [tab, menu]) {
      const sent = createEvent.contextMenu(target, { clientX: 300, clientY: 300 });
      fireEvent(target, sent);
      expect(sent.defaultPrevented).toBe(true);
    }
    await settle();
    expect(screen.getAllByRole('menu')).toEqual([menu]);
    expect(document.querySelector<HTMLElement>('[style*="--tab-menu-x"]')!.style.getPropertyValue('--tab-menu-x')).toBe('40px');
  });

  it('opens no menu for F10 alone', async () => {
    await two();
    fireEvent.keyDown(focused('메뉴 a'), { key: 'F10' });
    await settle();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
