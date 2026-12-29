import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LayoutNode, Sheet } from '../../board/boardModel';

/** Back to a saved arrangement in the same tab across list/dock loading states (#4978 C1). */
const TAB_ID = 't-back';
const FIRST_ID = 'p0';
const SIDE_ID = 's1';
const SIDE_PLAIN = 's-plain';
const SCREEN_A = { menuId: 'a', params: {}, query: '?v=1' };
const SCREEN_B = { menuId: 'b', params: {}, query: '?v=1' };
const SCREEN_C = { menuId: 'c', params: {}, query: '?v=1' };

const group = (...panes: string[]): LayoutNode => ({ type: 'group', panes, active: panes[0] });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir, sizes, children });

const ownerOf = (userId: string) => `${window.location.origin}/ ${userId}`;
const keyOf = (userId: string) => `platform:tabs:${ownerOf(userId)}`;

const installResizeObserver = (width = 1208) => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.callback([{ target, contentRect: { width, height: 700, top: 0, left: 0, right: width, bottom: 700, x: 0, y: 0 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  });
};

const readSplitShare = () => {
  const area = document.querySelector<HTMLElement>('[data-board-window-area]');
  if (!area) return null;
  const basis = area.style.getPropertyValue('--split-basis');
  const match = basis.match(/\*\s*([0-9.]+)\)$/);
  return match ? Math.round(Number(match[1]) * 1000) / 10 : NaN;
};

const storeSheet = (userId: string, sheet: Sheet) => {
  sessionStorage.setItem(keyOf(userId), JSON.stringify({
    v: 1,
    board: { v: 2, activeSheetId: sheet.id, sheets: [sheet] },
    closed: [],
  }));
};

const stampBackFromOneTo = (userId: string, sideId: string, sideScreen = SCREEN_B) => {
  const owner = JSON.stringify([`${window.location.origin}/`, userId]);
  window.history.replaceState({ apIdx: 0, apTab: { v: 1, owner, tab: TAB_ID, side: [{ id: sideId, ...sideScreen }] } }, '', '/mars/a?v=1');
  window.history.pushState({ apIdx: 1, apTab: { v: 1, owner, tab: TAB_ID, side: [] } }, '', '/mars/a?v=1');
};

const cardStates = (sideId = SIDE_ID) => ({
  mainHidden: document.getElementById('platform-main')?.hidden ?? null,
  sideHidden: document.getElementById(`platform-side-${sideId}`)?.hidden ?? null,
  loading: document.querySelectorAll('[data-pane-loading]').length,
  splitter: screen.queryByRole('separator', { name: '두 화면 너비 조절' }),
});

const oneScreenSheet = (arrangements: LayoutNode[]): Sheet => ({
  id: TAB_ID,
  name: '',
  panes: [{ id: FIRST_ID, screen: SCREEN_A, previous: null }],
  selectedPaneId: FIRST_ID,
  tree: group(FIRST_ID),
  arrangements,
});

describe('Back in the same tab with WindowTabs held (a, c)', () => {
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
    installResizeObserver(1208);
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

  it('a1. keeps the first screen visible on Back to a remembered stacked pair while WindowTabs is held, then draws the dock when code arrives', async () => {
    await setUpHeldList();
    storeSheet(shell.session.user.id, oneScreenSheet([branch('column', [40, 60], group(FIRST_ID), group(SIDE_ID))]));
    stampBackFromOneTo(shell.session.user.id, SIDE_ID);

    shell.mount();
    await screen.findAllByRole('heading', { level: 1 });
    expect(cardStates().mainHidden).toBe(false);
    expect(cardStates().loading).toBe(0);

    await shell.go(() => { window.history.back(); });

    // The first screen stays visible while the stacked arrangement is unavailable.
    expect(cardStates()).toEqual({ mainHidden: false, sideHidden: true, loading: 0, splitter: null });
    expect(document.querySelector('[data-pane-dock]')).toBeNull();

    await gate.open();
    await waitFor(() => {
      expect(cardStates()).toEqual({ mainHidden: false, sideHidden: false, loading: 0, splitter: null });
      expect(document.querySelectorAll('[data-pane-dock] [role="tab"]')).toHaveLength(2);
    });
  });

  it('a2. keeps the first screen visible on Back to a remembered stacked pair while WindowTabs is held, then shows both screens if code fails', async () => {
    await setUpHeldList();
    storeSheet(shell.session.user.id, oneScreenSheet([branch('column', [40, 60], group(FIRST_ID), group(SIDE_ID))]));
    stampBackFromOneTo(shell.session.user.id, SIDE_ID);

    shell.mount();
    await screen.findAllByRole('heading', { level: 1 });

    await shell.go(() => { window.history.back(); });
    expect(cardStates()).toEqual({ mainHidden: false, sideHidden: true, loading: 0, splitter: null });
    expect(document.querySelector('[data-pane-dock]')).toBeNull();

    await gate.fail();
    await waitFor(() => { expect(cardStates().loading).toBe(0); });
    expect(cardStates()).toEqual({ mainHidden: false, sideHidden: false, loading: 0, splitter: null });
  });

  it('c. draws a remembered plain pair at 30 at once on Back while WindowTabs is held', async () => {
    await setUpHeldList();
    storeSheet(shell.session.user.id, oneScreenSheet([branch('row', [30, 70], group(FIRST_ID), group(SIDE_ID))]));
    stampBackFromOneTo(shell.session.user.id, SIDE_ID);

    shell.mount();
    await screen.findAllByRole('heading', { level: 1 });

    await shell.go(() => { window.history.back(); });

    expect(readSplitShare()).toBe(30);
    expect(cardStates()).toEqual({ mainHidden: false, sideHidden: false, loading: 0, splitter: null });
  });
});

describe('Back in the same tab with WindowTabs loaded and TabDock held (b)', () => {
  let openDock: () => Promise<void>;
  let shell: typeof import('./test-support');
  let tidy: () => void;

  afterEach(() => {
    tidy?.();
    vi.restoreAllMocks();
    vi.doUnmock('../../frame/TabDock');
  });

  it('b. keeps the first screen visible and never draws a plain pair on Back to a stacked pair while TabDock is held, then draws the dock', async () => {
    vi.resetModules();
    let resolveDock = () => {};
    const heldDock = new Promise<void>(resolve => { resolveDock = resolve; });
    vi.doMock('../../frame/TabDock', async () => {
      await heldDock;
      return vi.importActual('../../frame/TabDock');
    });
    shell = await import('./test-support');
    tidy = shell.setUpTabsApp();
    installResizeObserver(1208);
    openDock = async () => {
      await act(async () => { resolveDock(); await vi.importActual('../../frame/TabDock'); });
      await shell.settle();
    };

    storeSheet(shell.session.user.id, oneScreenSheet([branch('column', [40, 60], group(FIRST_ID), group(SIDE_ID))]));
    stampBackFromOneTo(shell.session.user.id, SIDE_ID);

    shell.mount();
    await screen.findAllByRole('heading', { level: 1 });

    // Trigger WindowTabs to load and report for this one-screen entry, then close the layouts popover.
    await shell.click(screen.getByRole('button', { name: /^탭 배치/ }));
    await waitFor(() => { expect(screen.queryByRole('dialog')).not.toBeNull(); });
    fireEvent.keyDown(document, { key: 'Escape' });
    await shell.settle();

    let sawPlainPair = false;
    let dockHeld = true;
    const isSplitter = (el: Element) => el.matches('[role="separator"][aria-label="두 화면 너비 조절"]') || el.querySelector('[role="separator"][aria-label="두 화면 너비 조절"]') !== null;
    const checkPlainPair = (records: MutationRecord[] = []) => {
      for (const r of records) {
        if (r.type === 'childList') {
          for (const node of r.addedNodes) {
            if (!(node instanceof Element)) continue;
            if (isSplitter(node)) sawPlainPair = true;
            if (dockHeld) {
              const sideEl = node.id === `platform-side-${SIDE_ID}` ? node : node.querySelector(`#platform-side-${SIDE_ID}`);
              if (sideEl && !sideEl.hasAttribute('hidden')) sawPlainPair = true;
            }
          }
        } else if (dockHeld && r.type === 'attributes' && r.attributeName === 'hidden' && r.target instanceof Element && r.target.id === `platform-side-${SIDE_ID}`) {
          if (r.oldValue === null || !r.target.hasAttribute('hidden')) sawPlainPair = true;
        }
      }
      const side = document.getElementById(`platform-side-${SIDE_ID}`);
      const dock = document.querySelector('[data-pane-dock]');
      const splitter = screen.queryByRole('separator', { name: '두 화면 너비 조절' });
      if (splitter || (side && !side.hidden && !dock)) sawPlainPair = true;
    };
    const observer = new MutationObserver(checkPlainPair);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true });

    await shell.go(() => { window.history.back(); });
    checkPlainPair();

    expect(sawPlainPair).toBe(false);
    expect(document.querySelectorAll('[data-pane-loading]')).toHaveLength(0);
    expect(document.getElementById('platform-main')?.hidden).toBe(false);
    expect(document.getElementById(`platform-side-${SIDE_ID}`)?.hidden).toBe(true);
    expect(document.querySelector('[data-pane-dock]')).toBeNull();

    dockHeld = false;
    await openDock();
    await waitFor(() => {
      expect(document.querySelectorAll('[data-pane-loading]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-pane-dock] [role="tab"]')).toHaveLength(2);
      expect(document.getElementById(`platform-side-${SIDE_ID}`)?.hidden).toBe(false);
    });
    observer.disconnect();
    expect(sawPlainPair).toBe(false);
  });
});

describe('Back and third screen with all code loaded (d)', () => {
  let shell: typeof import('./test-support');
  let tidy: () => void;

  afterEach(() => {
    tidy?.();
    vi.restoreAllMocks();
  });

  it('d. never hides #platform-main and keeps typed text and focus across Back to a dock pair, Back to a plain pair, and adding a third screen', async () => {
    vi.resetModules();
    shell = await import('./test-support');
    tidy = shell.setUpTabsApp();
    installResizeObserver(1208);

    // Preload both WindowTabs and TabDock so all code is already there.
    const { tabDockModule } = await import('../../frame/usePanes');
    await tabDockModule.load();

    storeSheet(shell.session.user.id, oneScreenSheet([
      group(FIRST_ID, SIDE_ID),
      branch('row', [30, 70], group(FIRST_ID), group(SIDE_PLAIN)),
    ]));

    // 1. Back from one screen to a dock pair (grouped with main in front so focus stays in main).
    stampBackFromOneTo(shell.session.user.id, SIDE_ID);
    shell.mount();
    await screen.findAllByRole('heading', { level: 1 });
    await shell.click(screen.getByRole('button', { name: /^탭 배치/ }));
    await waitFor(() => { expect(screen.queryByRole('dialog')).not.toBeNull(); });
    fireEvent.keyDown(document, { key: 'Escape' });
    await shell.settle();

    const mainEl = document.getElementById('platform-main')!;
    const hiddenEvents: boolean[] = [];
    const mainObserver = new MutationObserver(records => {
      for (const r of records) {
        if (r.type === 'attributes' && r.attributeName === 'hidden') {
          if (r.oldValue !== null) hiddenEvents.push(true);
          hiddenEvents.push(Boolean(mainEl.hidden));
        }
      }
    });
    mainObserver.observe(mainEl, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });

    const input = screen.getByLabelText('a note') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'keep-me' } });
    input.focus();
    expect(document.activeElement).toBe(input);

    await shell.go(() => { window.history.back(); });
    await waitFor(() => { expect(document.querySelectorAll('[data-pane-dock] [role="tab"]')).toHaveLength(2); });

    expect(hiddenEvents).not.toContain(true);
    expect(input.value).toBe('keep-me');
    expect(document.activeElement).toBe(input);

    // 2. Back from one screen to a plain pair.
    const owner = JSON.stringify([`${window.location.origin}/`, shell.session.user.id]);
    await act(async () => { shell.main.closeSide(SIDE_ID); });
    await shell.settle();
    window.history.replaceState({ apIdx: 0, apTab: { v: 1, owner, tab: TAB_ID, side: [{ id: SIDE_PLAIN, ...SCREEN_B }] } }, '', '/mars/a?v=1');
    window.history.pushState({ apIdx: 1, apTab: { v: 1, owner, tab: TAB_ID, side: [] } }, '', '/mars/a?v=1');

    input.focus();
    expect(document.activeElement).toBe(input);
    await shell.go(() => { window.history.back(); });
    await waitFor(() => { expect(screen.queryByRole('separator', { name: '두 화면 너비 조절' })).not.toBeNull(); });

    expect(readSplitShare()).toBe(30);
    expect(hiddenEvents).not.toContain(true);
    expect(input.value).toBe('keep-me');
    // Back preserves focus in the surviving screen.
    expect(document.activeElement).toBe(input);

    // Back restores a third screen while the first still holds focus.
    window.history.replaceState({
      apIdx: 0,
      apTab: { v: 1, owner, tab: TAB_ID, side: [{ id: SIDE_PLAIN, ...SCREEN_B }, { id: 's-third', ...SCREEN_C }] },
    }, '', '/mars/a?v=1');
    window.history.pushState({ apIdx: 1, apTab: { v: 1, owner, tab: TAB_ID, side: [{ id: SIDE_PLAIN, ...SCREEN_B }] } }, '', '/mars/a?v=1');
    input.focus();
    expect(document.activeElement).toBe(input);
    await shell.go(() => { window.history.back(); });
    await waitFor(() => { expect(document.querySelectorAll('[data-pane-dock] [role="tab"]')).toHaveLength(3); });

    mainObserver.disconnect();
    expect(hiddenEvents).not.toContain(true);
    expect(input.value).toBe('keep-me');
    expect(document.getElementById("platform-side-s-third")?.hidden).toBe(false);
    expect(document.activeElement).toBe(input);
  });
});
