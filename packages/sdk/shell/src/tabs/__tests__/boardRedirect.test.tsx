import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import type { PaneScreen } from '@ap/kernel/host';
import { testAdapter } from '@ap/kernel/testing';
import type { Board, LayoutNode, Sheet } from '../../board/boardModel';
import { MAX_LIVE_TABS } from '../liveTabs';
import { AppShell } from '../../frame/AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { card, cards, click, eachTabsApp, go, host, mount, names, open, registry, session, settle, start, title } from './test-support';

/** Old `/board` and `/board?sheet=<id>` addresses redirect to the saved sheet as a tab, or platform home (#4523). */
eachTabsApp();

const KEY = `platform:board:v2:${session.user.id}`;
const at = (menuId: string, more = ''): PaneScreen => ({ menuId, params: {}, query: `?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00${more}` });
function sheet(id: string, name: string, ...screens: PaneScreen[]): Sheet {
  const panes = (screens.length > 0 ? screens : [null]).map((one, i) => ({ id: `p${i}`, screen: one, previous: null }));
  const groups = panes.map((pane): LayoutNode => ({ type: 'group', panes: [pane.id], active: pane.id }));
  return { id, name, panes, selectedPaneId: 'p0', tree: groups.length === 1 ? groups[0] : { type: 'branch', dir: 'row', sizes: groups.map(() => 100 / groups.length), children: groups } };
}
const writeBoard = (sheets: Sheet[], activeSheetId = sheets[0].id) => {
  localStorage.setItem(KEY, JSON.stringify({ v: 2, activeSheetId, sheets } satisfies Board));
};
const toasts = () => [...document.querySelectorAll('[data-toast-item]')].map(one => one.textContent).join('\n');

describe('old /board address redirect', () => {
  it('opens the named saved sheet as a tab and replaces /board?sheet=<id>', async () => {
    writeBoard([sheet('s1', '첫째', at('a')), sheet('s2', '둘째', at('b'), at('c'))], 's1');
    window.history.replaceState(null, '', '/board?sheet=s2');
    mount();
    await waitFor(() => {
      expect(window.location.pathname).toBe('/mars/b');
      expect(title()).toBe('메뉴 b');
    });
    expect(document.querySelectorAll('[data-side-screen]')).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: '분석 보드' })).toBeNull();
    expect(toasts()).toBe('');
  });

  it('replaces the old address so Back returns to the prior screen, not /board', async () => {
    writeBoard([sheet('s1', '첫째', at('b'))], 's1');
    await start('/mars/a?v=1');
    await act(async () => { host.navigate('/board?sheet=s1'); });
    await waitFor(() => {
      expect(window.location.pathname).toBe('/mars/b');
      expect(title()).toBe('메뉴 b');
    });
    expect(names()).toEqual(['메뉴 a', '*메뉴 b']);
    await go(() => { window.history.back(); });
    await waitFor(() => {
      expect(window.location.pathname).toBe('/mars/a');
      expect(title()).toBe('메뉴 a');
    });
  });

  it('shows an already open tab of the named layout instead of opening a duplicate', async () => {
    writeBoard([sheet('s1', '저장됨', at('b'))], 's1');
    await start('/mars/a?v=1');
    await act(async () => { host.navigate('/board?sheet=s1'); });
    await waitFor(() => { expect(title()).toBe('메뉴 b'); });
    expect(cards()).toHaveLength(2);
    // Switch back to tab a, then visit /board?sheet=s1 again
    await click(card('메뉴 a'));
    await waitFor(() => { expect(title()).toBe('메뉴 a'); });
    await act(async () => { host.navigate('/board?sheet=s1'); });
    await waitFor(() => { expect(title()).toBe('메뉴 b'); });
    expect(cards()).toHaveLength(2);
  });

  it.each([
    ['without sheet param', '/board'],
    ['with a missing sheet id', '/board?sheet=gone'],
  ])('opens the active saved sheet %s', async (_label, address) => {
    writeBoard([sheet('s1', '첫째', at('a')), sheet('s2', '둘째', at('c'))], 's2');
    window.history.replaceState(null, '', address);
    mount();
    await waitFor(() => {
      expect(window.location.pathname).toBe('/mars/c');
      expect(title()).toBe('메뉴 c');
    });
  });

  it('falls back to the first openable sheet when the active sheet cannot open', async () => {
    writeBoard([sheet('s1', '빈 시트'), sheet('s2', '없어진 메뉴', at('removed-menu')), sheet('s3', '열림', at('old-b'))], 's2');
    window.history.replaceState(null, '', '/board');
    mount();
    await waitFor(() => {
      expect(window.location.pathname).toBe('/mars/b');
      expect(title()).toBe('메뉴 b');
    });
  });

  it.each([
    ['no saved board', () => {}],
    ['only unopenable sheets', () => { writeBoard([sheet('s1', '빈 시트'), sheet('s2', '없어진 메뉴', at('removed-menu'))], 's1'); }],
    ['newer storage version', () => { localStorage.setItem(KEY, JSON.stringify({ v: 99, activeSheetId: 's1', sheets: [] })); }],
  ])('replaces with platform home without error when %s', async (_label, setup) => {
    setup();
    window.history.replaceState(null, '', '/board?sheet=s1');
    mount();
    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
      expect(title()).toBe('메뉴 start');
    });
    expect(toasts()).toBe('');
  });

  it('shows the tab-limit message and goes home when every tab place is taken', async () => {
    writeBoard([sheet('s1', '저장됨', at('b'))], 's1');
    await start('/mars/a?v=1');
    await open('c');
    // Fill all MAX_LIVE_TABS slots by duplicating the first tab
    for (let n = 2; n < MAX_LIVE_TABS; n++) {
      fireEvent.contextMenu(cards()[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: '복제' }));
      await waitFor(() => { expect(cards()).toHaveLength(n + 1); });
    }
    await act(async () => { host.navigate('/board?sheet=s1'); });
    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
      expect(title()).toBe('메뉴 start');
    });
    expect(toasts()).toContain(`탭은 ${MAX_LIVE_TABS}개까지`);
  });

  it('replaces with platform home when mainTabs is off', async () => {
    writeBoard([sheet('s1', '첫째', at('b'))], 's1');
    window.history.replaceState(null, '', '/board?sheet=s1');
    render(
      <StrictMode><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}>
        <AppShell><RouteOutlet /></AppShell>
      </PlatformProvider></I18nProvider></StrictMode>,
    );
    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
      expect(title()).toBe('메뉴 start');
    });
    expect(toasts()).toBe('');
  });

  it('holds the leave guard of unsaved work when navigating to /board', async () => {
    writeBoard([sheet('s1', '첫째', at('b'))], 's1');
    await start('/mars/a?v=1');
    fireEvent.change(screen.getByLabelText('a note'), { target: { value: 'unsaved' } });
    await act(async () => { host.navigate('/board?sheet=s1'); });
    const dialog = await screen.findByRole('alertdialog');
    // Cancelling stays on /mars/a
    fireEvent.click(dialog.querySelector('button[data-cancel], button')!);
    await settle();
    expect(window.location.pathname).toBe('/mars/a');
    // Trying again and confirming proceeds to the saved sheet tab
    await act(async () => { host.navigate('/board?sheet=s1'); });
    const confirmDialog = await screen.findByRole('alertdialog');
    const buttons = [...confirmDialog.querySelectorAll('button')];
    fireEvent.click(buttons.at(-1)!);
    await waitFor(() => {
      expect(window.location.pathname).toBe('/mars/b');
      expect(title()).toBe('메뉴 b');
    });
  });
});
