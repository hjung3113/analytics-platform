import { act, renderHook } from '@testing-library/react';
import { memoryStorage } from '@ap/kernel/testing';
import type { PaneScreen } from '@ap/kernel/host';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshTabLayoutDoc } from '../layout/model';
import { commitTabLayoutSession, readTabLayoutSession, resetTabLayoutSessionsForTests } from '../layout/session';
import { closeTab, MAX_CLOSED, showTab, startTabs } from '../liveTabs';
import { liveTabsKey, resetLiveTabsForTests, useLiveTabs } from '../liveTabsSession';
import { registry } from './test-support';

const screen = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '?v=1' });
const side: PaneScreen = { ...screen('trend'), carried: { menuId: 'htm', before: { from: 'x', to: null } } };
const OWNER = 'https://site.example/ u1';
const two = () => showTab(startTabs(null, { tab: 'a', screens: [screen('a')] }), { tab: 'b', screens: [screen('b'), side] });
const list = two();
/** What another document of the same window reads. */
const reload = () => { resetLiveTabsForTests(); return renderHook(() => useLiveTabs(OWNER, registry)); };

beforeEach(() => { vi.stubGlobal('sessionStorage', memoryStorage()); vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { resetLiveTabsForTests(); resetTabLayoutSessionsForTests(); vi.unstubAllGlobals(); });

describe('the live tabs of a window (#4523)', () => {
  it('is null until there are any, and writes nothing by being read', () => {
    const { result } = renderHook(() => useLiveTabs(OWNER, registry));
    expect([result.current.tabs, sessionStorage.length, localStorage.length]).toEqual([null, 0, 0]);
  });

  it('comes back after a reload with its closed tabs and the period a side screen carries', () => {
    const { result } = renderHook(() => useLiveTabs(OWNER, registry));
    const closed = closeTab(showTab(two(), { tab: 'c', screens: [screen('c')] }), 'a')!.tabs;
    act(() => { result.current.update(() => closed); });
    expect(reload().result.current.tabs).toEqual(closed);
  });

  it('keeps the promoted first id on both open and recently closed sheets after reload', () => {
    const { result } = renderHook(() => useLiveTabs(OWNER, registry));
    const tab = 'b';
    const promoted = showTab(two(), { tab, screens: [side], first: 'side' });
    act(() => { result.current.update(() => promoted); });
    const reloaded = reload().result;
    expect(reloaded.current.tabs?.board.sheets.find(sheet => sheet.id === tab)?.first).toBe('side');
    const closed = closeTab(promoted, tab)!.tabs;
    act(() => { reloaded.current.update(() => closed); });
    expect(reload().result.current.tabs?.closed[0]?.sheet.first).toBe('side');
  });

  it.each(['missing original', 'mismatched first'])('drops unreadable promotion fields (%s)', kind => {
    const tab = 'b';
    const listed = two();
    const promoted = showTab(listed, { tab, screens: [side], first: 'side' });
    const sheet = promoted.board.sheets.find(one => one.id === tab)!;
    const { first, originalPane, ...plain } = sheet;
    const malformed = kind === 'missing original' ? { ...plain, first } : { ...plain, first: 'other', originalPane };
    const board = { ...promoted.board, sheets: promoted.board.sheets.map(one => one.id === tab ? malformed : one) };
    sessionStorage.setItem(liveTabsKey(OWNER), JSON.stringify({ v: 1, board, closed: [] }));
    const restored = reload().result.current.tabs?.board.sheets.find(one => one.id === tab);
    expect(restored?.first).toBeUndefined();
    expect(restored?.originalPane).toBeUndefined();
    expect(restored?.panes).toEqual(plain.panes);
    expect(restored?.tree).toEqual(plain.tree);
  });

  it('keeps its own list in each window, and out of the saved board', () => {
    const initial = freshTabLayoutDoc('시트');
    commitTabLayoutSession('u1', '시트', () => ({ ...initial }));
    const board = readTabLayoutSession('u1', '시트').doc;
    const saved = localStorage.getItem('platform:board:v2:u1');
    const { result } = renderHook(() => useLiveTabs(OWNER, registry));
    act(() => { result.current.update(() => list); });
    expect([localStorage.getItem('platform:board:v2:u1'), localStorage.length]).toEqual([saved, 1]);
    vi.stubGlobal('sessionStorage', memoryStorage());
    expect(reload().result.current.tabs).toBeNull();
    expect(readTabLayoutSession('u1', '시트').doc).toEqual(board);
  });

  it('holds one list for each owner', () => {
    const mine = renderHook(() => useLiveTabs(OWNER, registry));
    act(() => { mine.result.current.update(() => list); });
    expect(renderHook(() => useLiveTabs('https://site.example/ u2', registry)).result.current.tabs).toBeNull();
    expect(renderHook(() => useLiveTabs('https://site.example/next/ u1', registry)).result.current.tabs).toBeNull();
  });

  it.each([
    ['cannot be parsed', '{'], ['is of another version', JSON.stringify({ v: 2, board: freshTabLayoutDoc('x'), closed: [] })], ['holds no board', JSON.stringify({ v: 1, closed: [] })],
  ])('starts without a list when the stored one %s, and can write again', (_name, raw) => {
    sessionStorage.setItem(liveTabsKey(OWNER), raw);
    const { result } = reload();
    expect(result.current.tabs).toBeNull();
    act(() => { result.current.update(() => list); });
    expect(reload().result.current.tabs).toEqual(list);
  });

  it('comes back with a tab that has shown no menu yet', () => {
    const blank = showTab(startTabs(null, { tab: 'start', screens: [] }), { tab: 'b', screens: [screen('b')] });
    const { result } = renderHook(() => useLiveTabs(OWNER, registry));
    act(() => { result.current.update(() => blank); });
    expect(reload().result.current.tabs).toEqual(blank);
  });

  it('drops only the closed tab it cannot read', () => {
    const closed = closeTab(closeTab(showTab(two(), { tab: 'c', screens: [screen('c')] }), 'a')!.tabs, 'b')!.tabs;
    const broken = { v: 1, ...closed, closed: [closed.closed[0], { ...closed.closed[1], sheet: { id: 'a' } }] };
    sessionStorage.setItem(liveTabsKey(OWNER), JSON.stringify(broken));
    expect(reload().result.current.tabs).toEqual({ ...closed, closed: [closed.closed[0]] });
  });

  describe('a stored list that no write of ours leaves', () => {
    const stored = (value: object) => { sessionStorage.setItem(liveTabsKey(OWNER), JSON.stringify({ v: 1, ...value })); return reload().result.current.tabs; };
    /** A tab with one more screen than a tab can have (nine panes). */
    const wide = (id: string, count = 9) => {
      const panes = Array.from({ length: count }, (_, i) => ({ id: `p${i + 1}`, screen: screen(`p${i + 1}`), previous: null }));
      return { id, name: '', panes, selectedPaneId: 'p1', tree: { type: 'group' as const, panes: panes.map(p => p.id), active: 'p1' } };
    };
    const row = (id: string) => ({ ...closeTab(showTab(two(), { tab: id, screens: [screen(id)] }), id)!.tabs.closed[0] });

    it.each([2, 3])('is none when a tab shows more than eight screens (board version %s)', v => {
      expect(stored({ board: { ...list.board, v, sheets: [...list.board.sheets, wide('w', 9)] }, closed: [] })).toBeNull();
    });

    it.each([
      ['three screens', 3, 2],
      ['eight screens', 8, 3],
    ] as const)('keeps a tab of %s across a reload, and turns the empty side panes of a legacy three-pane sheet into remembered arrangements', (_label, count, v) => {
      const sheet = wide('w', count);
      const saved = { board: { ...list.board, v, sheets: [...list.board.sheets, sheet] }, closed: [] };
      expect(stored(saved)?.board.sheets.find(({ id }) => id === 'w')).toEqual(sheet);
      if (count === 3) {
        const onlyFirst = { ...sheet, panes: sheet.panes.map((p, i) => (i === 0 ? p : { ...p, screen: null })) };
        expect(stored({ board: { ...list.board, v, sheets: [...list.board.sheets, onlyFirst] }, closed: [] })?.board.sheets.find(({ id }) => id === 'w')).toEqual({
          ...sheet,
          panes: [sheet.panes[0]],
          tree: { type: 'group', panes: ['p1'], active: 'p1' },
          // The whole old tree is kept once, and subsets are projected from it on demand.
          arrangements: [sheet.tree],
        });
      }
    });

    it('reads a layout link with a tree for three and eight screens, and without one for two', () => {
      const three = wide('w3', 3);
      const eight = wide('w8', 8);
      const link2 = { tab: 'b', sheet: 'x2', seen: { screens: [screen('b'), screen('trend')], share: 50 } };
      const link3 = { tab: 'w3', sheet: 'x3', seen: { screens: three.panes.map(p => p.screen!), share: 50, tree: { type: 'group', panes: [0, 1, 2] } } };
      const link8 = { tab: 'w8', sheet: 'x8', seen: { screens: eight.panes.map(p => p.screen!), share: 50, tree: { type: 'group', panes: [0, 1, 2, 3, 4, 5, 6, 7] } } };
      const back = stored({ board: { ...list.board, v: 3, sheets: [...list.board.sheets, three, eight] }, closed: [], links: [link2, link3, link8] });
      expect(back?.links).toEqual([link2, link3, link8]);
    });

    it.each([0, 1])('is none when a tab of two screens has lost one (pane %s), and drops such a closed tab', pane => {
      const [a, b] = list.board.sheets;
      const half = { ...b, panes: b.panes.map((one, i) => (i === pane ? { ...one, screen: null } : one)) };
      expect(stored({ board: { ...list.board, sheets: [a, half] }, closed: [] })).toBeNull();
      expect(stored({ board: list.board, closed: [{ sheet: { ...half, id: 'h' }, index: 0 }, row('t')] })?.closed.map(({ sheet }) => sheet.id)).toEqual(['t']);
    });

    it('keeps of the closed tabs the newest of each that is not open, up to the limit', () => {
      const names = Array.from({ length: MAX_CLOSED + 3 }, (_, i) => `t${i}`);
      const closed = [row('t0'), { sheet: wide('w', 9), index: 0 }, { ...row('a'), index: 0 }, { ...row('t0'), index: 7 }, ...names.slice(1).map(row)];
      expect(stored({ board: list.board, closed })).toEqual({ board: list.board, closed: expect.any(Array) });
      const kept = reload().result.current.tabs!.closed;
      expect(kept.map(({ sheet, index }) => [sheet.id, index])).toEqual(names.slice(0, MAX_CLOSED).map(name => [name, 2]));
    });
  });

  it('stays with the document while another person is signed in, also when sessionStorage cannot be read', async () => {
    const { result, rerender } = renderHook(({ owner }) => useLiveTabs(owner, registry), { initialProps: { owner: OWNER } });
    act(() => { result.current.update(() => list); });
    const read = vi.spyOn(sessionStorage, 'getItem').mockImplementation(() => { throw new Error('unavailable'); });
    await act(async () => { rerender({ owner: 'https://site.example/ u2' }); await Promise.resolve(); });
    expect(result.current.tabs).toBeNull();
    await act(async () => { rerender({ owner: OWNER }); await Promise.resolve(); });
    expect(result.current.tabs).toEqual(list);
    read.mockRestore();
  });

  it('reads back more tabs than a person may open', () => {
    const many = Array.from({ length: 22 }, (_, i) => `t${i}`).reduce((doc, tab) => showTab(doc, { tab, screens: [screen(tab)] }), two());
    const { result } = renderHook(() => useLiveTabs(OWNER, registry));
    act(() => { result.current.update(() => many); });
    expect(reload().result.current.tabs).toEqual(many);
  });

  it('leaves no older list behind when a write fails', () => {
    const first = renderHook(() => useLiveTabs(OWNER, registry));
    act(() => { first.result.current.update(() => list); });
    expect(sessionStorage.getItem(liveTabsKey(OWNER))).not.toBeNull();
    const write = vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => { throw new Error('full'); });
    act(() => { first.result.current.update(doc => doc && { ...doc, closed: [] }); });
    write.mockRestore();
    expect(sessionStorage.getItem(liveTabsKey(OWNER))).toBeNull();
  });

  it('lives as long as the document where sessionStorage cannot be written, and is kept when it is cleared', () => {
    const write = vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
    const first = renderHook(() => useLiveTabs(OWNER, registry));
    act(() => { first.result.current.update(() => list); });
    first.unmount();
    const again = renderHook(() => useLiveTabs(OWNER, registry));
    expect(again.result.current.tabs).toEqual(list);
    write.mockRestore();
    act(() => { again.result.current.update(doc => doc && { ...doc }); });
    sessionStorage.clear();
    act(() => { again.result.current.update(doc => doc && showTab(doc, { tab: 'a', screens: [screen('a')] })); });
    expect(again.result.current.tabs!.board.sheets.map(sheet => sheet.id)).toEqual(['a', 'b']);
  });
});

it('reads a tab list from a development build without restoring its record pointers', () => {
  const hosted = { ...side, home: { tab: 'origin-list', side: null } };
  const current = startTabs(null, { tab: 'host-list', screens: [screen('host-list'), hosted] });
  const sheet = current.board.sheets[0]!;
  const panes = sheet.panes.map((pane, i) => i === 1 ? { ...pane, previous: hosted } : pane);
  const { result } = renderHook(() => useLiveTabs(OWNER, registry));
  act(() => { result.current.update(() => ({ ...current, board: { ...current.board, sheets: [{ ...sheet, panes }] } })); });
  const restored = reload().result.current.tabs?.board.sheets[0]?.panes[1];
  expect(restored).toMatchObject({ screen: side, previous: side });
  expect(restored?.screen).not.toHaveProperty('home');
  expect(restored?.previous).not.toHaveProperty('home');
});

it('moves retired screens in open tabs, closed tabs, and links on read with stable identity and without writing on read or no-op update', () => {
  const retiredSide: PaneScreen = { menuId: 'old-c', params: {}, query: '?v=1' };
  const retiredClosed: PaneScreen = { menuId: 'old-b', params: {}, query: '?v=1' };
  const retiredPrev: PaneScreen = { menuId: 'old-item', params: { legacyId: 'EQ-9' }, query: '?v=1' };
  const open = showTab(startTabs(null, { tab: 't1', screens: [screen('a'), retiredSide] }), { tab: 't2', screens: [retiredClosed] });
  const closed = closeTab(open, 't2')!.tabs;
  const withPrev = {
    ...closed,
    board: { ...closed.board, sheets: closed.board.sheets.map(s => ({ ...s, panes: s.panes.map((p, i) => (i === 1 ? { ...p, previous: retiredPrev } : p)) })) },
    links: [{ tab: 't1', sheet: 's1', seen: { screens: [screen('a'), retiredSide], share: 50 } }],
  };
  const raw = JSON.stringify({ v: 1, ...withPrev });
  sessionStorage.setItem(liveTabsKey(OWNER), raw);

  const { result, rerender } = renderHook(() => useLiveTabs(OWNER, registry));
  const first = result.current.tabs!;
  expect(first.board.sheets[0]!.panes[1]!.screen).toEqual({ menuId: 'c', params: {}, query: '?v=1&part=preset' });
  expect(first.board.sheets[0]!.panes[1]!.previous).toEqual({ menuId: 'item', params: { itemId: 'EQ-9' }, query: '?v=1&part=preset' });
  expect(first.closed[0]!.sheet.panes[0]!.screen).toEqual({ menuId: 'b', params: {}, query: '?v=1' });
  expect(first.links![0]!.seen.screens[1]).toEqual({ menuId: 'c', params: {}, query: '?v=1&part=preset' });
  expect(sessionStorage.getItem(liveTabsKey(OWNER))).toBe(raw);

  rerender();
  expect(result.current.tabs).toBe(first);

  act(() => { result.current.update(held => held); });
  expect(sessionStorage.getItem(liveTabsKey(OWNER))).toBe(raw);
});
