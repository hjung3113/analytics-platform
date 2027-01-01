import { StrictMode, useLayoutEffect, useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createRegistry, I18nProvider, PlatformProvider, useTabWork } from '@ap/kernel';
import type { PaneScreen } from '@ap/kernel/host';
import { testAdapter, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { House } from 'lucide-react';
import type { LayoutNode, Sheet, TabLayoutDoc } from '../layout/model';
import { resetTabLayoutSessionsForTests } from '../layout/session';
import { MAX_LIVE_TABS } from '../liveTabs';
import { AppShell } from '../../frame/AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { card, cards, click, eachTabsApp, entry, go, host, inPage, main, mount, names, open, registry, session, settle, start, title } from './test-support';

/** Old `/board` and `/board?sheet=<id>` addresses redirect to the saved sheet as a tab, or platform home (#4523). */
eachTabsApp();

const KEY = `platform:board:v2:${session.user.id}`;
const unavailable = async () => ({ ok: false as const, reason: 'unavailable' as const });
const stateHost = { addressMode: 'state' as const, addressStates: { put: unavailable, open: unavailable } };
const at = (menuId: string, more = ''): PaneScreen => ({ menuId, params: {}, query: `?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00${more}` });
function sheet(id: string, name: string, ...screens: PaneScreen[]): Sheet {
  const panes = (screens.length > 0 ? screens : [null]).map((one, i) => ({ id: `p${i}`, screen: one, previous: null }));
  const groups = panes.map((pane): LayoutNode => ({ type: 'group', panes: [pane.id], active: pane.id }));
  return { id, name, panes, selectedPaneId: 'p0', tree: groups.length === 1 ? groups[0] : { type: 'branch', dir: 'row', sizes: groups.map(() => 100 / groups.length), children: groups } };
}
const writeBoard = (sheets: Sheet[], activeSheetId = sheets[0].id) => {
  localStorage.setItem(KEY, JSON.stringify({ v: 2, activeSheetId, sheets } satisfies TabLayoutDoc));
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

  it('falls back to platform home when neither requested nor active sheet can open (C4: never a third sheet)', async () => {
    writeBoard([sheet('s1', '빈 시트'), sheet('s2', '없어진 메뉴', at('removed-menu')), sheet('s3', '열림', at('old-b'))], 's2');
    window.history.replaceState(null, '', '/board');
    mount();
    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
      expect(title()).toBe('메뉴 start');
    });
  });

  it.each([
    ['no saved board', () => {}],
    ['only unopenable sheets', () => { writeBoard([sheet('s1', '빈 시트'), sheet('s2', '없어진 메뉴', at('removed-menu'))], 's1'); }],
  ])('replaces with platform home silently when %s', async (_label, setup) => {
    setup();
    window.history.replaceState(null, '', '/board?sheet=s1');
    mount();
    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
      expect(title()).toBe('메뉴 start');
    });
    expect(toasts()).toBe('');
  });

  it.each([
    ['newer storage version', () => { const raw = JSON.stringify({ v: 99, activeSheetId: 's1', sheets: [] }); localStorage.setItem(KEY, raw); return raw; }, '더 새 버전'],
    ['corrupt storage', () => { const raw = '{broken-json'; localStorage.setItem(KEY, raw); return raw; }, '읽을 수 없어'],
  ])('shows the storage notice and goes home without touching stored bytes when %s (C6)', async (_label, setup, expectedNotice) => {
    resetTabLayoutSessionsForTests();
    const raw = setup();
    window.history.replaceState(null, '', '/board?sheet=s1');
    mount();
    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
      expect(title()).toBe('메뉴 start');
    });
    expect(toasts()).toContain(expectedNotice);
    expect(localStorage.getItem(KEY)).toBe(raw);
  });

  it('shows the unreadable storage notice and goes home when storage throws (C6)', async () => {
    resetTabLayoutSessionsForTests();
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    window.history.replaceState(null, '', '/board');
    mount();
    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
      expect(title()).toBe('메뉴 start');
    });
    expect(toasts()).toContain('저장 공간을 읽을 수 없어');
  });

  it.each([
    ['v1', {}],
    ['state', stateHost],
  ])('C1 (%s mode): picks the first permitted screen when the first saved screen is denied, and falls back home for denied-only', async (_mode, providerProps) => {
    resetTabLayoutSessionsForTests();
    const reg = createRegistry({
      spaces: [testSpace({ homeMenuId: 'a' })],
      groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }, { id: groupId('home'), label: { ko: '플랫폼', en: 'P' }, icon: House, space: null }],
      menus: [
        entry('a', { primary: true }),
        entry('b'),
        entry('secret', { permission: 'console:access' as const }),
        entry('start', { path: '/home', group: groupId('home'), primary: true }),
      ],
      platformHomeMenuId: 'start',
    });
    writeBoard([sheet('s1', '혼합', at('secret'), at('b'))], 's1');
    const rawBefore = localStorage.getItem(KEY);
    window.history.replaceState(null, '', '/board?sheet=s1');
    const view = render(
      <StrictMode><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={reg} mainTabs {...providerProps}>
        <AppShell><RouteOutlet /></AppShell>
      </PlatformProvider></I18nProvider></StrictMode>,
    );
    await waitFor(() => {
      expect(window.location.pathname).toBe('/mars/b');
      expect(title()).toBe('메뉴 b');
    });
    expect(document.querySelectorAll('[data-side-screen]')).toHaveLength(1);
    expect(localStorage.getItem(KEY)).toBe(rawBefore);
    view.unmount();

    // Denied-only layout falls back to home without stranding at /board
    resetTabLayoutSessionsForTests();
    writeBoard([sheet('s2', '권한없음', at('secret'))], 's2');
    const rawDenied = localStorage.getItem(KEY);
    window.history.replaceState(null, '', '/board?sheet=s2');
    render(
      <StrictMode><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={reg} mainTabs {...providerProps}>
        <AppShell><RouteOutlet /></AppShell>
      </PlatformProvider></I18nProvider></StrictMode>,
    );
    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
      expect(title()).toBe('메뉴 start');
    });
    expect(localStorage.getItem(KEY)).toBe(rawDenied);
  });

  it('C2: guards home fallback when the active tab holds retained costly work, shows stayed page on Stay, and replaces once on Leave', async () => {
    resetTabLayoutSessionsForTests();
    function CostlyWork() {
      const work = useTabWork<string>();
      const [held, setHeld] = useState(work?.left ?? '');
      useLayoutEffect(() => { work?.keep(held, held !== ''); });
      return <button type="button" onClick={() => { setHeld('important'); }}>make-work</button>;
    }
    inPage.draw = name => (name === 'a' ? <CostlyWork /> : null);
    await start('/mars/a?v=1');
    fireEvent.click(screen.getByRole('button', { name: 'make-work' }));
    await settle();
    expect(main.unsavedWork.read('main', 'made')).toBe(true);

    // No saved board: navigating to /board keeps costly work on arrival, then home fallback must guard!
    await act(async () => { host.navigate('/board'); });
    const dialog = await screen.findByRole('alertdialog');
    // Clicking Stay keeps work and renders the stayed page with a button to go home (not blank)
    fireEvent.click(dialog.querySelector('button[data-cancel], button')!);
    await settle();
    expect(window.location.pathname).toBe('/board');
    const goHomeBtn = await screen.findByRole('button', { name: '홈으로' });
    expect(goHomeBtn).toBeInTheDocument();

    // Clicking Go to home asks again; confirming discards once and replaces once with /home
    fireEvent.click(goHomeBtn);
    const confirmDialog = await screen.findByRole('alertdialog');
    const buttons = [...confirmDialog.querySelectorAll('button')];
    fireEvent.click(buttons.at(-1)!);
    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
      expect(title()).toBe('메뉴 start');
    });
    expect(main.unsavedWork.read('main', 'made')).toBe(false);
  });

  it('C3: drops a held redirect without showing the stayed page when the person navigates away while the dialog is open', async () => {
    resetTabLayoutSessionsForTests();
    function CostlyWork() {
      const work = useTabWork<string>();
      const [held, setHeld] = useState(work?.left ?? '');
      useLayoutEffect(() => { work?.keep(held, held !== ''); });
      return <button type="button" onClick={() => { setHeld('important'); }}>make-work</button>;
    }
    inPage.draw = name => (name === 'a' ? <CostlyWork /> : null);
    await start('/mars/a?v=1');
    fireEvent.click(screen.getByRole('button', { name: 'make-work' }));
    await settle();

    await act(async () => { host.navigate('/board'); });
    await screen.findByRole('alertdialog');
    // Leaving back to /mars/a while the dialog is open retires the /board arrival
    await go(() => { window.history.back(); });
    await waitFor(() => {
      expect(window.location.pathname).toBe('/mars/a');
      expect(title()).toBe('메뉴 a');
    });
    expect(screen.queryByRole('button', { name: '홈으로' })).toBeNull();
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
