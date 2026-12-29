import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LayoutNode, Sheet } from '../../board/boardModel';

/** Reloading a tab with two screens while the code of the tab list is still on its way (#4978). */
type Gate = { open: () => Promise<void>; fail: () => Promise<void> };
let gate: Gate;
let shell: typeof import('./test-support');
let tidy: () => void;

const TAB_ID = 't-reload';
const FIRST_ID = 'p0';
const SIDE_ID = 's1';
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

const parseSplitShare = (styleText: string | null) => {
  if (!styleText) return null;
  const match = styleText.match(/--split-basis:\s*[^;]*\*\s*([0-9.]+)\)/);
  return match ? Math.round(Number(match[1]) * 1000) / 10 : null;
};

const readSplitShare = () => {
  const area = document.querySelector<HTMLElement>('[data-board-window-area]');
  if (!area) return null;
  const basis = area.style.getPropertyValue('--split-basis');
  const match = basis.match(/\*\s*([0-9.]+)\)$/);
  return match ? Math.round(Number(match[1]) * 1000) / 10 : NaN;
};

const stampReload = (userId: string, tab = TAB_ID, sideId = SIDE_ID) => {
  window.history.replaceState({
    apTab: {
      v: 1,
      owner: JSON.stringify([`${window.location.origin}/`, userId]),
      tab,
      side: [{ id: sideId, ...SCREEN_B }],
    },
  }, '', '/mars/a?v=1');
};

const storeSheet = (userId: string, sheet: Sheet) => {
  sessionStorage.setItem(keyOf(userId), JSON.stringify({
    v: 1,
    board: { v: 2, activeSheetId: sheet.id, sheets: [sheet] },
    closed: [],
  }));
};

const pairSheet = (share: number): Sheet => ({
  id: TAB_ID,
  name: '',
  panes: [
    { id: FIRST_ID, screen: SCREEN_A, previous: null },
    { id: SIDE_ID, screen: SCREEN_B, previous: null },
  ],
  selectedPaneId: FIRST_ID,
  tree: branch('row', [share, 100 - share], group(FIRST_ID), group(SIDE_ID)),
});

const cardStates = () => ({
  mainHidden: document.getElementById('platform-main')?.hidden ?? null,
  sideHidden: document.getElementById(`platform-side-${SIDE_ID}`)?.hidden ?? null,
  loading: document.querySelectorAll('[data-pane-loading]').length,
  splitter: screen.queryByRole('separator', { name: '두 화면 너비 조절' }),
});

beforeEach(async () => {
  vi.resetModules();
  let resolveGate = () => {};
  let rejectGate: (reason?: unknown) => void = () => {};
  const held = new Promise<void>((resolve, reject) => { resolveGate = resolve; rejectGate = reject; });
  // Avoid unhandled rejection if a test ends before rejecting or resolving.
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
});

afterEach(() => {
  tidy();
  vi.restoreAllMocks();
  vi.doUnmock('../WindowTabs');
});

it('1. draws a stored plain pair at 30 before and after the tab list code arrives, with no other value in between', async () => {
  storeSheet(shell.session.user.id, pairSheet(30));
  stampReload(shell.session.user.id);

  const seen: number[] = [];
  const record = () => {
    const share = readSplitShare();
    if (share !== null && !Number.isNaN(share)) seen.push(share);
  };
  const observer = new MutationObserver(records => {
    for (const r of records) {
      if (r.type === 'attributes' && r.target instanceof HTMLElement && r.target.hasAttribute('data-board-window-area')) {
        const oldShare = parseSplitShare(r.oldValue);
        if (oldShare !== null && !Number.isNaN(oldShare)) seen.push(oldShare);
      }
    }
    record();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['style'] });

  shell.mount();
  await screen.findAllByRole('heading', { level: 1 });
  record();

  expect(readSplitShare()).toBe(30);
  expect(cardStates()).toEqual({ mainHidden: false, sideHidden: false, loading: 0, splitter: null });

  await gate.open();
  await waitFor(() => { expect(screen.queryByRole('separator', { name: '두 화면 너비 조절' })).not.toBeNull(); });
  record();
  observer.disconnect();

  expect(readSplitShare()).toBe(30);
  expect(seen.length).toBeGreaterThan(0);
  expect(new Set(seen)).toEqual(new Set([30]));
});

it('2. draws at 50 before and after when no width is stored', async () => {
  stampReload(shell.session.user.id);
  shell.mount();
  await screen.findAllByRole('heading', { level: 1 });

  expect(readSplitShare()).toBe(50);
  expect(cardStates()).toEqual({ mainHidden: false, sideHidden: false, loading: 0, splitter: null });

  await gate.open();
  await waitFor(() => { expect(screen.queryByRole('separator', { name: '두 화면 너비 조절' })).not.toBeNull(); });
  expect(readSplitShare()).toBe(50);
});

it('3. keeps both screens visible at 30 with no splitter when the tab list code fails to load', async () => {
  storeSheet(shell.session.user.id, pairSheet(30));
  stampReload(shell.session.user.id);
  shell.mount();
  await screen.findAllByRole('heading', { level: 1 });

  expect(readSplitShare()).toBe(30);
  await gate.fail();

  expect(readSplitShare()).toBe(30);
  expect(cardStates()).toEqual({ mainHidden: false, sideHidden: false, loading: 0, splitter: null });
});

it('4. reads the stored share from sheet.arrangements when the shown set is remembered rather than in sheet.tree', async () => {
  const sheet: Sheet = {
    id: TAB_ID,
    name: '',
    panes: [
      { id: FIRST_ID, screen: SCREEN_A, previous: null },
      { id: SIDE_ID, screen: SCREEN_B, previous: null },
      { id: 's2', screen: SCREEN_C, previous: null },
    ],
    selectedPaneId: FIRST_ID,
    tree: branch('row', [33, 33, 34], group(FIRST_ID), group(SIDE_ID), group('s2')),
    arrangements: [branch('row', [34, 66], group(FIRST_ID), group(SIDE_ID))],
  };
  storeSheet(shell.session.user.id, sheet);
  stampReload(shell.session.user.id);
  shell.mount();
  await screen.findAllByRole('heading', { level: 1 });

  expect(readSplitShare()).toBe(34);
  expect(cardStates()).toEqual({ mainHidden: false, sideHidden: false, loading: 0, splitter: null });

  await gate.open();
  await waitFor(() => { expect(screen.queryByRole('separator', { name: '두 화면 너비 조절' })).not.toBeNull(); });
  expect(readSplitShare()).toBe(34);
});

it('5. covers the area for a stored stacked pair before the dock arrives, and shows both screens if the tab list code fails', async () => {
  const stacked: Sheet = {
    id: TAB_ID,
    name: '',
    panes: [
      { id: FIRST_ID, screen: SCREEN_A, previous: null },
      { id: SIDE_ID, screen: SCREEN_B, previous: null },
    ],
    selectedPaneId: FIRST_ID,
    tree: branch('column', [40, 60], group(FIRST_ID), group(SIDE_ID)),
  };
  storeSheet(shell.session.user.id, stacked);
  stampReload(shell.session.user.id);
  shell.mount();
  await shell.settle();

  expect(cardStates()).toEqual({ mainHidden: true, sideHidden: true, loading: 1, splitter: null });
  expect(document.querySelector('[data-pane-dock]')).toBeNull();

  await gate.fail();
  await waitFor(() => { expect(cardStates().loading).toBe(0); });
  expect(cardStates()).toEqual({ mainHidden: false, sideHidden: false, loading: 0, splitter: null });
  expect(readSplitShare()).toBe(50);
});

it('6. does not use another person’s stored list', async () => {
  storeSheet(shell.otherPerson.user.id, pairSheet(30));
  stampReload(shell.session.user.id);
  shell.mount();
  await screen.findAllByRole('heading', { level: 1 });

  expect(readSplitShare()).toBe(50);
  await gate.open();
  await waitFor(() => { expect(screen.queryByRole('separator', { name: '두 화면 너비 조절' })).not.toBeNull(); });
  expect(readSplitShare()).toBe(50);
});

it.each([
  ['unreadable text', () => { sessionStorage.setItem(keyOf(shell.session.user.id), '{not-json'); }],
  ['storage that throws', () => { vi.spyOn(sessionStorage, 'getItem').mockImplementation(() => { throw new Error('blocked'); }); }],
  ['share <= 0', () => { storeSheet(shell.session.user.id, pairSheet(0)); }],
  ['share >= 100', () => { storeSheet(shell.session.user.id, pairSheet(100)); }],
  ['share > 100', () => { storeSheet(shell.session.user.id, pairSheet(120)); }],
])('7. falls back to 50 with no error on record for %s', async (_label, setup) => {
  setup();
  stampReload(shell.session.user.id);
  shell.mount();
  expect(cardStates()).toMatchObject({ mainHidden: true, sideHidden: true, loading: 1 });
  await gate.open();
  await screen.findAllByRole('heading', { level: 1 });

  expect(readSplitShare()).toBe(50);
  expect(shell.reported).not.toHaveBeenCalled();
});

it('re-reads storage when person or tab/side changes before the list arrives, and does not read on unrelated re-renders', async () => {
  const sheet1: Sheet = {
    id: TAB_ID,
    name: '',
    panes: [
      { id: FIRST_ID, screen: SCREEN_A, previous: null },
      { id: SIDE_ID, screen: SCREEN_B, previous: null },
    ],
    selectedPaneId: FIRST_ID,
    tree: branch('row', [30, 70], group(FIRST_ID), group(SIDE_ID)),
  };
  const sheet2: Sheet = {
    id: 't-other',
    name: '',
    panes: [
      { id: 'q0', screen: SCREEN_A, previous: null },
      { id: 's2', screen: SCREEN_C, previous: null },
    ],
    selectedPaneId: 'q0',
    tree: branch('row', [65, 35], group('q0'), group('s2')),
  };
  sessionStorage.setItem(keyOf(shell.session.user.id), JSON.stringify({
    v: 1,
    board: { v: 2, activeSheetId: TAB_ID, sheets: [sheet1, sheet2] },
    closed: [],
  }));
  storeSheet(shell.otherPerson.user.id, { ...sheet2, tree: branch('row', [40, 60], group('q0'), group('s2')) });
  stampReload(shell.session.user.id, TAB_ID, SIDE_ID);

  const getItem = vi.spyOn(sessionStorage, 'getItem');
  const view = shell.mount();
  await screen.findAllByRole('heading', { level: 1 });
  expect(readSplitShare()).toBe(30);

  const readsAfterMount = getItem.mock.calls.filter(([k]) => k.startsWith('platform:tabs:')).length;
  expect(readsAfterMount).toBeGreaterThan(0);

  // Unrelated re-render with the same person, tab, and side does not read storage again.
  view.rerender(shell.app(shell.session));
  await shell.settle();
  expect(getItem.mock.calls.filter(([k]) => k.startsWith('platform:tabs:')).length).toBe(readsAfterMount);

  // Switching to another tab/side before the list arrives reads again and uses its stored share.
  await act(async () => { shell.main.open('t-other', '/mars/a?v=1', { side: [{ id: 's2', screen: SCREEN_C }] }); });
  await shell.settle();
  expect(readSplitShare()).toBe(65);

  // Switching to another person before the list arrives reads that person's stored list.
  view.rerender(shell.app(shell.otherPerson));
  await shell.settle();
  await act(async () => { shell.main.open('t-other', '/mars/a?v=1', { side: [{ id: 's2', screen: SCREEN_C }] }); });
  await shell.settle();
  expect(readSplitShare()).toBe(40);
});
