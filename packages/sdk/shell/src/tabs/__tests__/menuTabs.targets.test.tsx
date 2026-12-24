import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { card, cards, click, host, main, names, open, row, search, settle, start, title, eachTabsApp } from './test-support';

/** Which tab a pick leads to when more than one could answer it (#4523). */
eachTabsApp();

const inNewTab = async (id: string) => {
  const before = cards().length;
  fireEvent.keyDown(screen.getByRole('button', { name: `메뉴 ${id} 메뉴 동작` }), { key: 'Enter' });
  await click(await screen.findByRole('menuitem', { name: '새 탭으로 열기' }));
  await waitFor(() => { expect(cards().length).toBeGreaterThan(before); });
};
const goOn = async () => {
  await click(document.querySelector<HTMLElement>('nav[aria-label="시스템 레일"] button')!);
  const space = await waitFor(() => document.querySelector<HTMLElement>('[data-switcher-card]')!);
  expect(space.textContent).toContain('이어서');
  await click(space);
  await settle();
};
const part = () => new URLSearchParams(window.location.search).get('part');

describe('which tab a pick leads to (#4523)', () => {
  it('leads to the menu itself rather than to a detail screen under it, also when that is the one on screen', async () => {
    await start('/mars/b-detail?v=1');
    await search('b');
    await waitFor(() => { expect(names()).toEqual(['메뉴 b-detail', '*메뉴 b']); });
    await click(card('메뉴 b-detail'));
    await click(row('b'));
    expect(names()).toEqual(['메뉴 b-detail', '*메뉴 b']);
  });

  it('leads to the menu itself beside another rather than to a detail screen in an earlier tab', async () => {
    await start('/mars/b-detail?v=1');
    await open('a');
    await act(async () => { main.setSide({ menuId: 'b', params: {}, query: '?v=1' }); });
    await search('c');
    await waitFor(() => { expect(cards()).toHaveLength(3); });
    await click(row('b'));
    expect(names()).toEqual(['메뉴 b-detail', '*메뉴 a메뉴 b', '메뉴 c']);
  });

  it('goes on with a system in the tab that left it, not in another of the same menu', async () => {
    await start('/mars/a?v=1&part=1');
    await inNewTab('a');
    await act(async () => { host.navigate('/mars/a?v=1&part=2&returnTo=%2Fmars%2Fb%3Fv%3D1'); });
    await search('news');
    await waitFor(() => { expect(title()).toBe('메뉴 news'); });
    await goOn();
    expect(window.location.search).toContain('returnTo');
    expect([names().findIndex(name => name.startsWith('*')), cards().length, part()]).toEqual([1, 3, '2']);
  });

  it('goes on with a system at the address it was left at where no tab shows that any more', async () => {
    await start('/mars/a?v=1&part=1');
    await inNewTab('a');
    await act(async () => { host.navigate('/mars/a?v=1&part=2'); });
    await search('news');
    await waitFor(() => { expect(title()).toBe('메뉴 news'); });
    await click(cards()[1].parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
    await goOn();
    await waitFor(() => { expect(names()).toEqual(['메뉴 a', '메뉴 news', '*메뉴 a(3)']); });
    expect(part()).toBe('2');
  });
});
