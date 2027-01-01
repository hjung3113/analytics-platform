import { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { addPane, freshTabLayoutDoc, newSheet, renameSheet, type TabLayoutDoc } from '../model';
import { commitTabLayoutSession, readTabLayoutSession, reloadTabLayoutSession, resetTabLayoutSessionsForTests, useTabLayoutSession } from '../session';

const V2 = (id: string) => `platform:board:v2:${id}`;
const CORRUPT_V2 = 'platform:board:corrupt-backup:v2:u1';
const appendSheet = (doc: TabLayoutDoc, prefix = '시트'): TabLayoutDoc => {
  const sheet = newSheet(`${prefix} ${doc.sheets.length + 1}`, new Set(doc.sheets.map(s => s.id)));
  return { ...doc, activeSheetId: sheet.id, sheets: [...doc.sheets, sheet] };
};
const selectedIdx = (sheet: TabLayoutDoc['sheets'][number]) => Math.max(0, sheet.panes.findIndex(p => p.id === sheet.selectedPaneId));
const selectAt = (doc: TabLayoutDoc, sheetId: string, index: number): TabLayoutDoc => ({
  ...doc,
  sheets: doc.sheets.map(s => (s.id === sheetId ? { ...s, selectedPaneId: s.panes[index]!.id } : s)),
});

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('the tab layout session store (docs/16 §7)', () => {
  it('retains a failed save, announces it, and retries (#2028 SHE-11)', () => {
    resetTabLayoutSessionsForTests();
    const { result, unmount } = renderHook(() => useTabLayoutSession('u1', 'Sheet'));
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
    act(() => { result.current.update(board => appendSheet(board, 'Sheet')); });
    expect(result.current.storageNotice).toBe('failed');
    expect(readTabLayoutSession('u1', 'Sheet').readOnly).toBe(false);
    write.mockRestore();
    act(() => { result.current.update(board => board); });
    expect(result.current.storageNotice).toBeNull();
    expect(JSON.parse(localStorage.getItem(V2('u1'))!).sheets).toHaveLength(2);
    unmount();
  });

  it('two subscribers of one user see the same board, and one update shows in the other at once', () => {
    const a = renderHook(() => useTabLayoutSession('u1', '시트'));
    const b = renderHook(() => useTabLayoutSession('u1', '시트'));
    expect(a.result.current.doc).toBe(b.result.current.doc);
    act(() => { a.result.current.update(board => appendSheet(board)); });
    expect(b.result.current.doc.sheets).toHaveLength(2);
    expect(b.result.current.doc).toBe(a.result.current.doc);
    a.unmount(); b.unmount();
  });

  it('shows the previous user no board after the user changes, in the same render', () => {
    const seed = freshTabLayoutDoc('시트');
    localStorage.setItem(V2('u1'), JSON.stringify(renameSheet(seed, seed.sheets[0].id, 'mine')));
    const rendered: { user: string; names: string[] }[] = [];
    const { result, rerender } = renderHook(({ id }) => { const r = useTabLayoutSession(id, '시트'); rendered.push({ user: id, names: r.doc.sheets.map(s => s.name) }); return r; }, { initialProps: { id: 'u1' } });
    rerender({ id: 'u2' });
    expect(rendered.filter(r => r.user === 'u2').every(r => !r.names.includes('mine'))).toBe(true);
    expect(result.current.doc.sheets.map(s => s.name)).toEqual(['시트 1']);
    act(() => { result.current.update(board => appendSheet(board)); });
    expect(localStorage.getItem(V2('u1'))).toContain('mine');
    expect(JSON.parse(localStorage.getItem(V2('u2'))!).sheets).toHaveLength(2);
  });

  it('save: false keeps the change in memory; the next saving update writes the whole board', () => {
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    act(() => { result.current.update(board => appendSheet(board), { save: false }); });
    expect(result.current.doc.sheets).toHaveLength(2);
    expect(localStorage.getItem(V2('u1'))).toBeNull();
    act(() => { result.current.update(board => board); });
    expect(JSON.parse(localStorage.getItem(V2('u1'))!).sheets).toHaveLength(2);
  });

  it('a newer stored value latches the session read-only and is never written', () => {
    const newer = JSON.stringify({ v: 4 });
    localStorage.setItem(V2('u1'), newer);
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    expect(result.current.storageNotice).toBe('newer');
    expect(readTabLayoutSession('u1', '시트').readOnly).toBe(true);
    act(() => { result.current.update(board => appendSheet(board)); });
    expect(result.current.doc.sheets).toHaveLength(2);
    expect(localStorage.getItem(V2('u1'))).toBe(newer);
  });

  it('an unreadable value is copied aside and the original stays', () => {
    localStorage.setItem(V2('u1'), '{nope');
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    expect(result.current.storageNotice).toBe('corrupt');
    expect(localStorage.getItem(CORRUPT_V2)).toBe('{nope');
    expect(localStorage.getItem(V2('u1'))).toBe('{nope');
  });

  it('reloadTabLayoutSession takes in another tab\'s write, but keeps unsaved moves', () => {
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    const other = appendSheet(freshTabLayoutDoc('시트'));
    localStorage.setItem(V2('u1'), JSON.stringify(other));
    act(() => { reloadTabLayoutSession('u1', '시트'); });
    expect(result.current.doc.sheets).toHaveLength(2);
    act(() => { result.current.update(board => appendSheet(board), { save: false }); });
    localStorage.setItem(V2('u1'), JSON.stringify(freshTabLayoutDoc('시트')));
    act(() => { reloadTabLayoutSession('u1', '시트'); });
    expect(result.current.doc.sheets).toHaveLength(3);
  });

  it('commitTabLayoutSession with nobody subscribed reads, writes and leaves no session behind', () => {
    expect(commitTabLayoutSession('u1', '시트', board => appendSheet(board))).toBe('saved');
    expect(JSON.parse(localStorage.getItem(V2('u1'))!).sheets).toHaveLength(2);
    localStorage.setItem(V2('u1'), JSON.stringify(freshTabLayoutDoc('시트')));
    expect(readTabLayoutSession('u1', '시트').doc.sheets).toHaveLength(1);
  });

  const twoPanes = () => { const seed = freshTabLayoutDoc('시트'); return addPane(seed, seed.sheets[0].id, false); };

  it('a new session starts on the stored selection (refresh / new tab), not the first pane', () => {
    const first = twoPanes();
    localStorage.setItem(V2('u1'), JSON.stringify(selectAt(first, first.sheets[0].id, 1)));
    expect(selectedIdx(readTabLayoutSession('u1', '시트').doc.sheets[0])).toBe(1);
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    expect(selectedIdx(result.current.doc.sheets[0])).toBe(1);
  });

  it('reloadTabLayoutSession keeps the selected pane and the active sheet of a live board (no first-entry reset)', () => {
    const first = twoPanes();
    localStorage.setItem(V2('u1'), JSON.stringify(first));
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    const sheetId = first.sheets[0].id;
    act(() => { result.current.update(board => selectAt(board, sheetId, 1)); });
    expect(selectedIdx(result.current.doc.sheets[0])).toBe(1);
    act(() => { reloadTabLayoutSession('u1', '시트'); });
    expect(selectedIdx(result.current.doc.sheets[0])).toBe(1);
    // Another tab saved the sheet with pane 1 selected: the board on screen keeps its own pane 2.
    localStorage.setItem(V2('u1'), JSON.stringify(appendSheet(first)));
    act(() => { reloadTabLayoutSession('u1', '시트'); });
    expect(result.current.doc.sheets).toHaveLength(2);
    expect(selectedIdx(result.current.doc.sheets[0])).toBe(1);
    expect(result.current.doc.activeSheetId).toBe(sheetId);
  });

  it('a read-only session keeps its board, notice and refusal to write across reloadTabLayoutSession', () => {
    const newer = JSON.stringify({ v: 4 });
    localStorage.setItem(V2('u1'), newer);
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    act(() => { result.current.update(board => appendSheet(board)); });
    act(() => { reloadTabLayoutSession('u1', '시트'); });
    expect(result.current.doc.sheets).toHaveLength(2);
    expect(result.current.storageNotice).toBe('newer');
    const compatible = JSON.stringify(freshTabLayoutDoc('시트'));
    localStorage.setItem(V2('u1'), compatible);
    act(() => { reloadTabLayoutSession('u1', '시트'); });
    expect(result.current.doc.sheets).toHaveLength(2);
    expect(result.current.storageNotice).toBe('newer');
    expect(readTabLayoutSession('u1', '시트')).toMatchObject({ readOnly: true, notice: 'newer' });
    act(() => { result.current.update(board => appendSheet(board)); });
    expect(localStorage.getItem(V2('u1'))).toBe(compatible);
  });

  describe('another tab\'s save reaches a live session (#2019)', () => {
    const otherTabSaves = (userId: string, board: ReturnType<typeof freshTabLayoutDoc>, event = true) => {
      localStorage.setItem(V2(userId), JSON.stringify(board));
      if (event) act(() => { window.dispatchEvent(new StorageEvent('storage', { key: V2(userId) })); });
    };

    it('a storage event reloads the live session, so its next save keeps the other tab\'s sheet', () => {
      const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
      const theirs = appendSheet(result.current.doc);
      otherTabSaves('u1', theirs);
      expect(result.current.doc.sheets).toHaveLength(2);
      act(() => { result.current.update(board => appendSheet(board)); });
      const stored = JSON.parse(localStorage.getItem(V2('u1'))!) as { sheets: { id: string }[] };
      expect(stored.sheets.map(s => s.id)).toContain(theirs.sheets[1].id);
      expect(stored.sheets).toHaveLength(3);
      expect(result.current.doc.sheets).toHaveLength(3);
    });

    it('without the event, a save from a stale copy takes the stored board in first and applies the change on top', () => {
      const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
      const theirs = appendSheet(result.current.doc);
      otherTabSaves('u1', theirs, false);
      const theirSheet = theirs.sheets[1].id;
      act(() => { result.current.update(board => appendSheet(board)); });
      const stored = JSON.parse(localStorage.getItem(V2('u1'))!) as { sheets: { id: string }[] };
      expect(stored.sheets).toHaveLength(3);
      expect(stored.sheets.map(s => s.id)).toContain(theirSheet);
      expect(result.current.doc.sheets.map(s => s.id)).toContain(theirSheet);
    });

    it('unsaved moves survive a storage-event reload', () => {
      const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
      act(() => { result.current.update(board => appendSheet(board), { save: false }); });
      otherTabSaves('u1', freshTabLayoutDoc('시트'));
      expect(result.current.doc.sheets).toHaveLength(2);
      expect(readTabLayoutSession('u1', '시트').unsaved).toBe(true);
    });

    it('a reload never writes, and an event for another key or user is ignored', () => {
      const setItem = vi.spyOn(localStorage, 'setItem');
      const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
      otherTabSaves('u1', appendSheet(freshTabLayoutDoc('시트')));
      expect(setItem).toHaveBeenCalledTimes(1);
      const before = result.current.doc;
      localStorage.setItem(V2('u2'), JSON.stringify(freshTabLayoutDoc('시트')));
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: V2('u2') })); window.dispatchEvent(new StorageEvent('storage', { key: 'other' })); });
      expect(result.current.doc).toBe(before);
    });

    describe('storage reads that throw (C4)', () => {
      const breakReads = () => { vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked'); }); };
      it.each([['a matching event', V2('u1')], ['a clear event (key null)', null]])('keeps the live board when a reload cannot read storage: %s', (_name, key) => {
        const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
        act(() => { result.current.update(board => renameSheet(board, board.sheets[0].id, 'mine')); });
        const before = result.current.doc;
        breakReads();
        act(() => { window.dispatchEvent(new StorageEvent('storage', { key })); });
        expect(result.current.doc).toBe(before);
        expect(result.current.doc.sheets[0].name).toBe('mine');
      });
      it('a new session with unreadable storage still starts from a fresh board', () => {
        breakReads();
        const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
        expect(result.current.doc.sheets).toHaveLength(1);
      });
    });

    it('adds one listener per live user and removes it after the last subscriber leaves (StrictMode included)', () => {
      const add = vi.spyOn(window, 'addEventListener');
      const remove = vi.spyOn(window, 'removeEventListener');
      const storageCalls = (spy: typeof add | typeof remove) => spy.mock.calls.filter(([type]) => type === 'storage').length;
      const a = renderHook(() => useTabLayoutSession('u1', '시트'), { wrapper: StrictMode });
      const b = renderHook(() => useTabLayoutSession('u1', '시트'), { wrapper: StrictMode });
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
      const first = renderHook(() => useTabLayoutSession('u1', '시트'), { wrapper: StrictMode });
      act(() => { first.result.current.update(board => appendSheet(board), { save: false }); });
      first.unmount();
      const second = renderHook(() => useTabLayoutSession('u1', '시트'), { wrapper: StrictMode });
      await tick();
      expect(second.result.current.doc.sheets).toHaveLength(2);
      expect(readTabLayoutSession('u1', '시트').unsaved).toBe(true);
      expect(localStorage.getItem(V2('u1'))).toBeNull();
      second.unmount();
      await tick();

      const newer = JSON.stringify({ v: 4 });
      localStorage.setItem(V2('u2'), newer);
      const latched = renderHook(() => useTabLayoutSession('u2', '시트'));
      latched.unmount();
      localStorage.setItem(V2('u2'), JSON.stringify(freshTabLayoutDoc('시트')));
      const again = renderHook(() => useTabLayoutSession('u2', '시트'));
      expect(again.result.current.storageNotice).toBe('newer');
      expect(readTabLayoutSession('u2', '시트').readOnly).toBe(true);
      again.unmount();
    });

    it('once nobody has subscribed for a tick the session is dropped and the next subscriber reads the stored value', async () => {
      const first = renderHook(() => useTabLayoutSession('u1', '시트'));
      act(() => { first.result.current.update(board => appendSheet(board), { save: false }); });
      first.unmount();
      await tick();
      expect(readTabLayoutSession('u1', '시트').unsaved).toBe(false);
      const next = renderHook(() => useTabLayoutSession('u1', '시트'));
      expect(next.result.current.doc.sheets).toHaveLength(1);
      next.unmount();
    });

    it('resetTabLayoutSessionsForTests cancels a drop that is still waiting', async () => {
      const queued: (() => void)[] = [];
      const real = globalThis.queueMicrotask;
      vi.stubGlobal('queueMicrotask', (task: () => void) => { queued.push(task); });
      try {
        const old = renderHook(() => useTabLayoutSession('u1', '시트'));
        old.unmount();
        expect(queued).toHaveLength(1);
        resetTabLayoutSessionsForTests();
        const fresh = renderHook(() => useTabLayoutSession('u1', '시트'));
        act(() => { fresh.result.current.update(board => appendSheet(board), { save: false }); });
        fresh.unmount();
        queued[0]();
        expect(readTabLayoutSession('u1', '시트').unsaved).toBe(true);
        queued[1]?.();
      } finally { vi.stubGlobal('queueMicrotask', real); }
    });
  });
});
