import { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { addPane, freshBoard, newSheet, renameSheet, type Board } from '../boardModel';
import { commitBoardSession, readBoardSession, reloadBoardSession, resetBoardSessionsForTests, useBoardSession } from '../boardSession';

const V2 = (id: string) => `platform:board:v2:${id}`;
const CORRUPT_V2 = 'platform:board:corrupt-backup:v2:u1';
const appendSheet = (board: Board, prefix = '시트'): Board => {
  const sheet = newSheet(`${prefix} ${board.sheets.length + 1}`, new Set(board.sheets.map(s => s.id)));
  return { ...board, activeSheetId: sheet.id, sheets: [...board.sheets, sheet] };
};
const selectedIdx = (sheet: Board['sheets'][number]) => Math.max(0, sheet.panes.findIndex(p => p.id === sheet.selectedPaneId));
const selectAt = (board: Board, sheetId: string, index: number): Board => ({
  ...board,
  sheets: board.sheets.map(s => (s.id === sheetId ? { ...s, selectedPaneId: s.panes[index]!.id } : s)),
});

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('the board session store (docs/16 §7)', () => {
  it('retains a failed save, announces it, and retries (#2028 SHE-11)', () => {
    resetBoardSessionsForTests();
    const { result, unmount } = renderHook(() => useBoardSession('u1', 'Sheet'));
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
    act(() => { result.current.update(board => appendSheet(board, 'Sheet')); });
    expect(result.current.storageNotice).toBe('failed');
    expect(readBoardSession('u1', 'Sheet').readOnly).toBe(false);
    write.mockRestore();
    act(() => { result.current.update(board => board); });
    expect(result.current.storageNotice).toBeNull();
    expect(JSON.parse(localStorage.getItem(V2('u1'))!).sheets).toHaveLength(2);
    unmount();
  });

  it('two subscribers of one user see the same board, and one update shows in the other at once', () => {
    const a = renderHook(() => useBoardSession('u1', '시트'));
    const b = renderHook(() => useBoardSession('u1', '시트'));
    expect(a.result.current.board).toBe(b.result.current.board);
    act(() => { a.result.current.update(board => appendSheet(board)); });
    expect(b.result.current.board.sheets).toHaveLength(2);
    expect(b.result.current.board).toBe(a.result.current.board);
    a.unmount(); b.unmount();
  });

  it('shows the previous user no board after the user changes, in the same render', () => {
    const seed = freshBoard('시트');
    localStorage.setItem(V2('u1'), JSON.stringify(renameSheet(seed, seed.sheets[0].id, 'mine')));
    const rendered: { user: string; names: string[] }[] = [];
    const { result, rerender } = renderHook(({ id }) => { const r = useBoardSession(id, '시트'); rendered.push({ user: id, names: r.board.sheets.map(s => s.name) }); return r; }, { initialProps: { id: 'u1' } });
    rerender({ id: 'u2' });
    expect(rendered.filter(r => r.user === 'u2').every(r => !r.names.includes('mine'))).toBe(true);
    expect(result.current.board.sheets.map(s => s.name)).toEqual(['시트 1']);
    act(() => { result.current.update(board => appendSheet(board)); });
    expect(localStorage.getItem(V2('u1'))).toContain('mine');
    expect(JSON.parse(localStorage.getItem(V2('u2'))!).sheets).toHaveLength(2);
  });

  it('save: false keeps the change in memory; the next saving update writes the whole board', () => {
    const { result } = renderHook(() => useBoardSession('u1', '시트'));
    act(() => { result.current.update(board => appendSheet(board), { save: false }); });
    expect(result.current.board.sheets).toHaveLength(2);
    expect(localStorage.getItem(V2('u1'))).toBeNull();
    act(() => { result.current.update(board => board); });
    expect(JSON.parse(localStorage.getItem(V2('u1'))!).sheets).toHaveLength(2);
  });

  it('a newer stored value latches the session read-only and is never written', () => {
    const newer = JSON.stringify({ v: 4 });
    localStorage.setItem(V2('u1'), newer);
    const { result } = renderHook(() => useBoardSession('u1', '시트'));
    expect(result.current.storageNotice).toBe('newer');
    expect(readBoardSession('u1', '시트').readOnly).toBe(true);
    act(() => { result.current.update(board => appendSheet(board)); });
    expect(result.current.board.sheets).toHaveLength(2);
    expect(localStorage.getItem(V2('u1'))).toBe(newer);
  });

  it('an unreadable value is copied aside and the original stays', () => {
    localStorage.setItem(V2('u1'), '{nope');
    const { result } = renderHook(() => useBoardSession('u1', '시트'));
    expect(result.current.storageNotice).toBe('corrupt');
    expect(localStorage.getItem(CORRUPT_V2)).toBe('{nope');
    expect(localStorage.getItem(V2('u1'))).toBe('{nope');
  });

  it('reloadBoardSession takes in another tab\'s write, but keeps unsaved moves', () => {
    const { result } = renderHook(() => useBoardSession('u1', '시트'));
    const other = appendSheet(freshBoard('시트'));
    localStorage.setItem(V2('u1'), JSON.stringify(other));
    act(() => { reloadBoardSession('u1', '시트'); });
    expect(result.current.board.sheets).toHaveLength(2);
    act(() => { result.current.update(board => appendSheet(board), { save: false }); });
    localStorage.setItem(V2('u1'), JSON.stringify(freshBoard('시트')));
    act(() => { reloadBoardSession('u1', '시트'); });
    expect(result.current.board.sheets).toHaveLength(3);
  });

  it('commitBoardSession with nobody subscribed reads, writes and leaves no session behind', () => {
    expect(commitBoardSession('u1', '시트', board => appendSheet(board))).toBe('saved');
    expect(JSON.parse(localStorage.getItem(V2('u1'))!).sheets).toHaveLength(2);
    localStorage.setItem(V2('u1'), JSON.stringify(freshBoard('시트')));
    expect(readBoardSession('u1', '시트').board.sheets).toHaveLength(1);
  });

  const twoPanes = () => { const seed = freshBoard('시트'); return addPane(seed, seed.sheets[0].id, false); };

  it('a new session starts on the stored selection (refresh / new tab), not the first pane', () => {
    const first = twoPanes();
    localStorage.setItem(V2('u1'), JSON.stringify(selectAt(first, first.sheets[0].id, 1)));
    expect(selectedIdx(readBoardSession('u1', '시트').board.sheets[0])).toBe(1);
    const { result } = renderHook(() => useBoardSession('u1', '시트'));
    expect(selectedIdx(result.current.board.sheets[0])).toBe(1);
  });

  it('reloadBoardSession keeps the selected pane and the active sheet of a live board (no first-entry reset)', () => {
    const first = twoPanes();
    localStorage.setItem(V2('u1'), JSON.stringify(first));
    const { result } = renderHook(() => useBoardSession('u1', '시트'));
    const sheetId = first.sheets[0].id;
    act(() => { result.current.update(board => selectAt(board, sheetId, 1)); });
    expect(selectedIdx(result.current.board.sheets[0])).toBe(1);
    act(() => { reloadBoardSession('u1', '시트'); });
    expect(selectedIdx(result.current.board.sheets[0])).toBe(1);
    // Another tab saved the sheet with pane 1 selected: the board on screen keeps its own pane 2.
    localStorage.setItem(V2('u1'), JSON.stringify(appendSheet(first)));
    act(() => { reloadBoardSession('u1', '시트'); });
    expect(result.current.board.sheets).toHaveLength(2);
    expect(selectedIdx(result.current.board.sheets[0])).toBe(1);
    expect(result.current.board.activeSheetId).toBe(sheetId);
  });

  it('a read-only session keeps its board, notice and refusal to write across reloadBoardSession', () => {
    const newer = JSON.stringify({ v: 4 });
    localStorage.setItem(V2('u1'), newer);
    const { result } = renderHook(() => useBoardSession('u1', '시트'));
    act(() => { result.current.update(board => appendSheet(board)); });
    act(() => { reloadBoardSession('u1', '시트'); });
    expect(result.current.board.sheets).toHaveLength(2);
    expect(result.current.storageNotice).toBe('newer');
    const compatible = JSON.stringify(freshBoard('시트'));
    localStorage.setItem(V2('u1'), compatible);
    act(() => { reloadBoardSession('u1', '시트'); });
    expect(result.current.board.sheets).toHaveLength(2);
    expect(result.current.storageNotice).toBe('newer');
    expect(readBoardSession('u1', '시트')).toMatchObject({ readOnly: true, notice: 'newer' });
    act(() => { result.current.update(board => appendSheet(board)); });
    expect(localStorage.getItem(V2('u1'))).toBe(compatible);
  });

  describe('another tab\'s save reaches a live session (#2019)', () => {
    const otherTabSaves = (userId: string, board: ReturnType<typeof freshBoard>, event = true) => {
      localStorage.setItem(V2(userId), JSON.stringify(board));
      if (event) act(() => { window.dispatchEvent(new StorageEvent('storage', { key: V2(userId) })); });
    };

    it('a storage event reloads the live session, so its next save keeps the other tab\'s sheet', () => {
      const { result } = renderHook(() => useBoardSession('u1', '시트'));
      const theirs = appendSheet(result.current.board);
      otherTabSaves('u1', theirs);
      expect(result.current.board.sheets).toHaveLength(2);
      act(() => { result.current.update(board => appendSheet(board)); });
      const stored = JSON.parse(localStorage.getItem(V2('u1'))!) as { sheets: { id: string }[] };
      expect(stored.sheets.map(s => s.id)).toContain(theirs.sheets[1].id);
      expect(stored.sheets).toHaveLength(3);
      expect(result.current.board.sheets).toHaveLength(3);
    });

    it('without the event, a save from a stale copy takes the stored board in first and applies the change on top', () => {
      const { result } = renderHook(() => useBoardSession('u1', '시트'));
      const theirs = appendSheet(result.current.board);
      otherTabSaves('u1', theirs, false);
      const theirSheet = theirs.sheets[1].id;
      act(() => { result.current.update(board => appendSheet(board)); });
      const stored = JSON.parse(localStorage.getItem(V2('u1'))!) as { sheets: { id: string }[] };
      expect(stored.sheets).toHaveLength(3);
      expect(stored.sheets.map(s => s.id)).toContain(theirSheet);
      expect(result.current.board.sheets.map(s => s.id)).toContain(theirSheet);
    });

    it('unsaved moves survive a storage-event reload', () => {
      const { result } = renderHook(() => useBoardSession('u1', '시트'));
      act(() => { result.current.update(board => appendSheet(board), { save: false }); });
      otherTabSaves('u1', freshBoard('시트'));
      expect(result.current.board.sheets).toHaveLength(2);
      expect(readBoardSession('u1', '시트').unsaved).toBe(true);
    });

    it('a reload never writes, and an event for another key or user is ignored', () => {
      const setItem = vi.spyOn(localStorage, 'setItem');
      const { result } = renderHook(() => useBoardSession('u1', '시트'));
      otherTabSaves('u1', appendSheet(freshBoard('시트')));
      expect(setItem).toHaveBeenCalledTimes(1);
      const before = result.current.board;
      localStorage.setItem(V2('u2'), JSON.stringify(freshBoard('시트')));
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: V2('u2') })); window.dispatchEvent(new StorageEvent('storage', { key: 'other' })); });
      expect(result.current.board).toBe(before);
    });

    describe('storage reads that throw (C4)', () => {
      const breakReads = () => { vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked'); }); };
      it.each([['a matching event', V2('u1')], ['a clear event (key null)', null]])('keeps the live board when a reload cannot read storage: %s', (_name, key) => {
        const { result } = renderHook(() => useBoardSession('u1', '시트'));
        act(() => { result.current.update(board => renameSheet(board, board.sheets[0].id, 'mine')); });
        const before = result.current.board;
        breakReads();
        act(() => { window.dispatchEvent(new StorageEvent('storage', { key })); });
        expect(result.current.board).toBe(before);
        expect(result.current.board.sheets[0].name).toBe('mine');
      });
      it('a new session with unreadable storage still starts from a fresh board', () => {
        breakReads();
        const { result } = renderHook(() => useBoardSession('u1', '시트'));
        expect(result.current.board.sheets).toHaveLength(1);
      });
    });

    it('adds one listener per live user and removes it after the last subscriber leaves (StrictMode included)', () => {
      const add = vi.spyOn(window, 'addEventListener');
      const remove = vi.spyOn(window, 'removeEventListener');
      const storageCalls = (spy: typeof add | typeof remove) => spy.mock.calls.filter(([type]) => type === 'storage').length;
      const a = renderHook(() => useBoardSession('u1', '시트'), { wrapper: StrictMode });
      const b = renderHook(() => useBoardSession('u1', '시트'), { wrapper: StrictMode });
      expect(storageCalls(add) - storageCalls(remove)).toBe(1);
      a.unmount();
      expect(storageCalls(add) - storageCalls(remove)).toBe(1);
      b.unmount();
      expect(storageCalls(add) - storageCalls(remove)).toBe(0);
    });
  });

  describe('the tick after the last subscriber leaves', () => {
    const tick = () => act(async () => { await Promise.resolve(); });

    it('a re-subscribe in the same tick keeps the unsaved moves and the read-only latch', async () => {
      const first = renderHook(() => useBoardSession('u1', '시트'), { wrapper: StrictMode });
      act(() => { first.result.current.update(board => appendSheet(board), { save: false }); });
      first.unmount();
      const second = renderHook(() => useBoardSession('u1', '시트'), { wrapper: StrictMode });
      await tick();
      expect(second.result.current.board.sheets).toHaveLength(2);
      expect(readBoardSession('u1', '시트').unsaved).toBe(true);
      expect(localStorage.getItem(V2('u1'))).toBeNull();
      second.unmount();
      await tick();

      const newer = JSON.stringify({ v: 4 });
      localStorage.setItem(V2('u2'), newer);
      const latched = renderHook(() => useBoardSession('u2', '시트'));
      latched.unmount();
      localStorage.setItem(V2('u2'), JSON.stringify(freshBoard('시트')));
      const again = renderHook(() => useBoardSession('u2', '시트'));
      expect(again.result.current.storageNotice).toBe('newer');
      expect(readBoardSession('u2', '시트').readOnly).toBe(true);
      again.unmount();
    });

    it('once nobody has subscribed for a tick the session is dropped and the next subscriber reads the stored value', async () => {
      const first = renderHook(() => useBoardSession('u1', '시트'));
      act(() => { first.result.current.update(board => appendSheet(board), { save: false }); });
      first.unmount();
      await tick();
      expect(readBoardSession('u1', '시트').unsaved).toBe(false);
      const next = renderHook(() => useBoardSession('u1', '시트'));
      expect(next.result.current.board.sheets).toHaveLength(1);
      next.unmount();
    });

    it('resetBoardSessionsForTests cancels a drop that is still waiting', async () => {
      const queued: (() => void)[] = [];
      const real = globalThis.queueMicrotask;
      vi.stubGlobal('queueMicrotask', (task: () => void) => { queued.push(task); });
      try {
        const old = renderHook(() => useBoardSession('u1', '시트'));
        old.unmount();
        expect(queued).toHaveLength(1);
        resetBoardSessionsForTests();
        const fresh = renderHook(() => useBoardSession('u1', '시트'));
        act(() => { fresh.result.current.update(board => appendSheet(board), { save: false }); });
        fresh.unmount();
        queued[0]();
        expect(readBoardSession('u1', '시트').unsaved).toBe(true);
        queued[1]?.();
      } finally { vi.stubGlobal('queueMicrotask', real); }
    });
  });
});
