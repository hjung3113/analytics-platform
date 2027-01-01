import { act, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PaneScreen } from '@ap/kernel/host';
import type { Board, LayoutNode, Sheet } from '../../board/boardModel';

const at = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '?v=1&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00' });
function sheet(id: string, name: string, ...screens: PaneScreen[]): Sheet {
  const panes = (screens.length > 0 ? screens : [null]).map((one, i) => ({ id: `p${i}`, screen: one, previous: null }));
  const groups = panes.map((pane): LayoutNode => ({ type: 'group', panes: [pane.id], active: pane.id }));
  return { id, name, panes, selectedPaneId: 'p0', tree: groups.length === 1 ? groups[0] : { type: 'branch', dir: 'row', sizes: groups.map(() => 100 / groups.length), children: groups } };
}

describe('deferred /board redirect ownership (C3)', () => {
  let gate: { open: () => Promise<void>; fail: () => Promise<void> };
  let shell: typeof import('./test-support');
  let tidy: () => void;

  const setUpHeldList = async () => {
    vi.resetModules();
    let resolveGate = () => {};
    let rejectGate: (reason?: unknown) => void = () => {};
    const held = new Promise<void>((resolve, reject) => { resolveGate = resolve; rejectGate = reject; });
    held.catch(() => {});
    vi.doMock('../WindowTabs', async () => {
      await held;
      return vi.importActual('../WindowTabs');
    });
    shell = await import('./test-support');
    tidy = shell.setUpTabsApp();
    gate = {
      open: async () => {
        await act(async () => { resolveGate(); await vi.importActual('../WindowTabs'); });
        await shell.settle();
      },
      fail: async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await act(async () => { rejectGate(new TypeError('Failed to fetch dynamically imported module: WindowTabs')); });
        await shell.settle();
      },
    };
  };

  afterEach(() => {
    tidy?.();
    vi.restoreAllMocks();
    vi.doUnmock('../WindowTabs');
  });

  const writeBoard = (sheets: Sheet[], activeSheetId = sheets[0].id) => {
    const key = `platform:board:v2:${shell.session.user.id}`;
    localStorage.setItem(key, JSON.stringify({ v: 2, activeSheetId, sheets } satisfies Board));
  };

  it('does nothing when the tabs chunk resolves after the person left /board', async () => {
    await setUpHeldList();
    writeBoard([sheet('s1', '저장됨', at('b'))], 's1');
    window.history.replaceState(null, '', '/board?sheet=s1');
    shell.mount();
    await shell.settle();
    // Person navigates away before WindowTabs arrives
    await act(async () => { shell.host.navigate('/mars/a?v=1'); });
    await waitFor(() => { expect(window.location.pathname).toBe('/mars/a'); });

    await gate.open();
    await shell.settle();
    expect(window.location.pathname).toBe('/mars/a');
    expect(shell.title()).toBe('메뉴 a');
  });

  it('does nothing when the tabs chunk rejects after the person left /board', async () => {
    await setUpHeldList();
    writeBoard([sheet('s1', '저장됨', at('b'))], 's1');
    window.history.replaceState(null, '', '/board?sheet=s1');
    shell.mount();
    await shell.settle();
    await act(async () => { shell.host.navigate('/mars/a?v=1'); });
    await waitFor(() => { expect(window.location.pathname).toBe('/mars/a'); });

    await gate.fail();
    await shell.settle();
    expect(window.location.pathname).toBe('/mars/a');
    expect(shell.title()).toBe('메뉴 a');
  });

  it('redirects cleanly on re-entry to the same /board?sheet= address after leaving', async () => {
    await setUpHeldList();
    writeBoard([sheet('s1', '저장됨', at('b'))], 's1');
    window.history.replaceState(null, '', '/board?sheet=s1');
    shell.mount();
    await shell.settle();
    // Leave to /mars/a, then return to the exact same /board?sheet=s1 before chunk resolves
    await act(async () => { shell.host.navigate('/mars/a?v=1'); });
    await waitFor(() => { expect(window.location.pathname).toBe('/mars/a'); });
    await act(async () => { shell.host.navigate('/board?sheet=s1'); });
    await shell.settle();

    await gate.open();
    await waitFor(() => {
      expect(window.location.pathname).toBe('/mars/b');
      expect(shell.title()).toBe('메뉴 b');
    });
  });
});
