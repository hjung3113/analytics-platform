import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Popover, PopoverContent, PopoverTrigger } from '@ap/ui';
import type { LayoutNode, Sheet } from '../../tabs/layout/model';
import * as shell from '../../tabs/__tests__/test-support';

/** C3 (#4978): narrow grouped dock adding a 4th screen in a warm window never hides #platform-main or closes an open overlay in it. */
const TAB_A = 't-narrow';
const TAB_B = 't-other';
const FIRST_ID = 'p0';
const S1 = 's1';
const S2 = 's2';
const SCREEN_A = { menuId: 'a', params: {}, query: '?v=1' };
const SCREEN_B = { menuId: 'b', params: {}, query: '?v=1' };
const SCREEN_C = { menuId: 'c', params: {}, query: '?v=1' };

const group = (active: string, ...others: string[]): LayoutNode => ({ type: 'group', panes: [active, ...others], active });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir, sizes, children });

function Overlay() {
  return <Popover>
    <PopoverTrigger asChild><button type="button">a overlay trigger</button></PopoverTrigger>
    <PopoverContent><div data-testid="a-overlay">open overlay content</div></PopoverContent>
  </Popover>;
}

let tidy: (() => void) | undefined;
afterEach(() => {
  tidy?.();
  tidy = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps #platform-main visible in every commit and preserves an open overlay when adding a 4th screen to a narrow grouped dock', async () => {
  tidy = shell.setUpTabsApp();
  shell.inPage.draw = name => name === 'a' && <Overlay />;
  // Narrow width (< STACK_BELOW) so TabDock collapses all panes into one group and shows the working pane.
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.callback([{ target, contentRect: { width: 500, height: 700, top: 0, left: 0, right: 500, bottom: 700, x: 0, y: 0 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  });

  const { tabDockModule } = await import('../usePanes');
  await tabDockModule.load();

  // Stored 3-screen tab: main (p0) and s1 are grouped with s1 active in the saved tree; s2 is in its own group.
  const sheetA: Sheet = {
    id: TAB_A,
    name: '',
    panes: [
      { id: FIRST_ID, screen: SCREEN_A, previous: null },
      { id: S1, screen: SCREEN_B, previous: null },
      { id: S2, screen: SCREEN_C, previous: null },
    ],
    selectedPaneId: S1,
    tree: branch('row', [50, 50], group(S1, FIRST_ID), group(S2)),
  };
  const sheetB: Sheet = {
    id: TAB_B,
    name: '',
    panes: [{ id: 'p-other', screen: SCREEN_B, previous: null }],
    selectedPaneId: 'p-other',
    tree: group('p-other'),
  };
  const owner = `${window.location.origin}/ ${shell.session.user.id}`;
  sessionStorage.setItem(`platform:tabs:${owner}`, JSON.stringify({
    v: 1,
    board: { v: 2, activeSheetId: TAB_A, sheets: [sheetA, sheetB] },
    closed: [],
  }));
  const stampOwner = JSON.stringify([`${window.location.origin}/`, shell.session.user.id]);
  window.history.replaceState({
    apIdx: 0,
    apTab: { v: 1, owner: stampOwner, tab: TAB_A, side: [{ id: S1, ...SCREEN_B }, { id: S2, ...SCREEN_C }] },
  }, '', '/mars/a?v=1');

  shell.mount();
  await waitFor(() => { expect(document.querySelectorAll('[data-pane-dock] [role="tab"]')).toHaveLength(3); });

  // Leave TAB_A to TAB_B and return via the tab strip so AppShell resets working to MAIN_PANE.
  await act(async () => { shell.main.open(TAB_B, '/mars/b?v=1'); });
  await waitFor(() => { expect(shell.main.tab).toBe(TAB_B); expect(shell.cards().length).toBeGreaterThanOrEqual(2); });
  await shell.click(shell.cards()[0]!);
  await waitFor(() => {
    expect(shell.main.tab).toBe(TAB_A);
    expect(document.getElementById('platform-main')?.hidden).toBe(false);
  });

  // Open an uncontrolled overlay inside the first screen.
  await shell.click(screen.getByRole('button', { name: 'a overlay trigger' }));
  expect(screen.getByTestId('a-overlay')).toBeTruthy();

  const mainEl = document.getElementById('platform-main')!;
  const hiddenStates: boolean[] = [];
  const observer = new MutationObserver(records => {
    for (const r of records) {
      if (r.type === 'attributes' && r.attributeName === 'hidden') {
        if (r.oldValue !== null) hiddenStates.push(true);
        hiddenStates.push(Boolean(mainEl.hidden));
      }
    }
  });
  observer.observe(mainEl, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });

  // Restore a four-screen arrangement while the first screen is still the working pane.
  const from = window.history.state;
  const to = { ...from, apIdx: from.apIdx + 1, apTab: { ...from.apTab, side: [...from.apTab.side, { id: 's3', ...SCREEN_B, menuId: 'b-detail' }] } };
  await act(async () => {
    window.history.pushState(to, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate', { state: to }));
  });
  await waitFor(() => { expect(document.querySelectorAll('[data-pane-dock] [role="tab"]')).toHaveLength(4); });
  await shell.settle();
  observer.disconnect();

  expect(hiddenStates).not.toContain(true);
  expect(mainEl.hidden).toBe(false);
  expect(screen.queryByTestId('a-overlay')).not.toBeNull();
});
