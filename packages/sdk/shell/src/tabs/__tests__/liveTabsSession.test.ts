import { act, renderHook } from '@testing-library/react';
import { memoryStorage } from '@ap/kernel/testing';
import type { PaneScreen } from '@ap/kernel/host';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshBoard } from '../../board/boardModel';
import { resetBoardSessionsForTests, updateBoardSession } from '../../board/boardSession';
import { closeTab, showTab, startTabs } from '../liveTabs';
import { liveTabsKey, resetLiveTabsForTests, useLiveTabs } from '../liveTabsSession';

const screen = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '?v=1' });
const side: PaneScreen = { ...screen('trend'), carried: { menuId: 'htm', before: { from: 'x', to: null } } };
const OWNER = 'https://site.example/ u1';
const two = () => showTab(startTabs(null, { tab: 'a', screens: [screen('a')] }), { tab: 'b', screens: [screen('b'), side] });
const list = two();
/** What another document of the same window reads. */
const reload = () => { resetLiveTabsForTests(); return renderHook(() => useLiveTabs(OWNER)); };

beforeEach(() => { vi.stubGlobal('sessionStorage', memoryStorage()); vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { resetLiveTabsForTests(); resetBoardSessionsForTests(); vi.unstubAllGlobals(); });

describe('the live tabs of a window (#4523)', () => {
  it('is null until there are any, and writes nothing by being read', () => {
    const { result } = renderHook(() => useLiveTabs(OWNER));
    expect([result.current.tabs, sessionStorage.length, localStorage.length]).toEqual([null, 0, 0]);
  });

  it('comes back after a reload with its closed tabs and the period a side screen carries', () => {
    const { result } = renderHook(() => useLiveTabs(OWNER));
    const closed = closeTab(showTab(two(), { tab: 'c', screens: [screen('c')] }), 'a')!.tabs;
    act(() => { result.current.update(() => closed); });
    expect(reload().result.current.tabs).toEqual(closed);
  });

  it('keeps its own list in each window, and out of the saved board', () => {
    const board = updateBoardSession('u1', '시트', () => ({ ...freshBoard('시트') })).board;
    const saved = localStorage.getItem('platform:board:v2:u1');
    const { result } = renderHook(() => useLiveTabs(OWNER));
    act(() => { result.current.update(() => list); });
    expect([localStorage.getItem('platform:board:v2:u1'), localStorage.length]).toEqual([saved, 1]);
    vi.stubGlobal('sessionStorage', memoryStorage());
    expect(reload().result.current.tabs).toBeNull();
    expect(updateBoardSession('u1', '시트', b => b).board).toEqual(board);
  });

  it('holds one list for each owner', () => {
    const mine = renderHook(() => useLiveTabs(OWNER));
    act(() => { mine.result.current.update(() => list); });
    expect(renderHook(() => useLiveTabs('https://site.example/ u2')).result.current.tabs).toBeNull();
    expect(renderHook(() => useLiveTabs('https://site.example/next/ u1')).result.current.tabs).toBeNull();
  });

  it.each([
    ['cannot be parsed', '{'], ['is of another version', JSON.stringify({ v: 2, board: freshBoard('x'), closed: [] })], ['holds no board', JSON.stringify({ v: 1, closed: [] })],
  ])('starts without a list when the stored one %s, and can write again', (_name, raw) => {
    sessionStorage.setItem(liveTabsKey(OWNER), raw);
    const { result } = reload();
    expect(result.current.tabs).toBeNull();
    act(() => { result.current.update(() => list); });
    expect(reload().result.current.tabs).toEqual(list);
  });

  it('drops only the closed tab it cannot read', () => {
    const closed = closeTab(closeTab(showTab(two(), { tab: 'c', screens: [screen('c')] }), 'a')!.tabs, 'b')!.tabs;
    const broken = { v: 1, ...closed, closed: [closed.closed[0], { ...closed.closed[1], sheet: { id: 'a' } }] };
    sessionStorage.setItem(liveTabsKey(OWNER), JSON.stringify(broken));
    expect(reload().result.current.tabs).toEqual({ ...closed, closed: [closed.closed[0]] });
  });

  it('reads back more tabs than a person may open', () => {
    const many = Array.from({ length: 22 }, (_, i) => `t${i}`).reduce((doc, tab) => showTab(doc, { tab, screens: [screen(tab)] }), two());
    const { result } = renderHook(() => useLiveTabs(OWNER));
    act(() => { result.current.update(() => many); });
    expect(reload().result.current.tabs).toEqual(many);
  });

  it('lives as long as the document where sessionStorage cannot be written, and is kept when it is cleared', () => {
    const write = vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
    const first = renderHook(() => useLiveTabs(OWNER));
    act(() => { first.result.current.update(() => list); });
    first.unmount();
    const again = renderHook(() => useLiveTabs(OWNER));
    expect(again.result.current.tabs).toEqual(list);
    write.mockRestore();
    act(() => { again.result.current.update(doc => doc && { ...doc }); });
    sessionStorage.clear();
    act(() => { again.result.current.update(doc => doc && showTab(doc, { tab: 'a', screens: [screen('a')] })); });
    expect(again.result.current.tabs!.board.sheets.map(sheet => sheet.id)).toEqual(['a', 'b']);
  });
});
