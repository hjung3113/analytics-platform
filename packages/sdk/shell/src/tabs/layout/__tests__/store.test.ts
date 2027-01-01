import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { addPane, freshTabLayoutDoc, newSheet, parseTabLayoutDoc, renameSheet, setTree, type LayoutNode, type TabLayoutDoc } from '../model';
import { groupHolding } from '../dockTree';
import { useTabLayoutSession } from '../session';
import { loadTabLayoutDoc, saveTabLayoutDocOutcome } from '../store';
import { legacyBoard, legacySheet, toLegacy, V1_KEY, V2_KEY } from '../__fixtures__/legacyBoard';

const V1_BACKUP = 'platform:board:v1-backup:u1';
const CORRUPT_V1 = 'platform:board:corrupt-backup:v1:u1';
const CORRUPT_V2 = 'platform:board:corrupt-backup:v2:u1';
const shot = (menuId: string) => ({ menuId, params: {}, query: '' });
const appendSheet = (doc: TabLayoutDoc, prefix = '시트'): TabLayoutDoc => {
  const sheet = newSheet(`${prefix} ${doc.sheets.length + 1}`, new Set(doc.sheets.map(s => s.id)));
  return { ...doc, activeSheetId: sheet.id, sheets: [...doc.sheets, sheet] };
};
const selectedIdx = (sheet: TabLayoutDoc['sheets'][number]) => Math.max(0, sheet.panes.findIndex(p => p.id === sheet.selectedPaneId));
const withPaneScreen = (doc: TabLayoutDoc, sheetId: string, index: number, screen: ReturnType<typeof shot>): TabLayoutDoc => ({
  ...doc,
  sheets: doc.sheets.map(s => (s.id === sheetId ? { ...s, panes: s.panes.map((p, i) => (i === index ? { ...p, screen } : p)) } : s)),
});

const v1 = () => legacyBoard([legacySheet('mine', { name: '내 시트', layout: '1x2', panes: [shot('a'), null], selected: 1, arrangement: { '1x2': { columns: [65, 35], rows: [[100], [100]], collapsed: [] } } })]);
const v2 = (): TabLayoutDoc => { const doc = appendSheet(freshTabLayoutDoc('시트')); return renameSheet(doc, doc.sheets[0].id, 'x'); };
const keys = (storage: Storage) => Array.from({ length: storage.length }, (_, i) => storage.key(i)!).sort();

describe('loadTabLayoutDoc', () => {
  // Two groups: A holds panes 1 and 3 (tabs), B holds pane 2.
  const twoGroups = () => {
    let board = freshTabLayoutDoc('시트');
    const id = board.sheets[0].id;
    board = addPane(board, id, false);
    board = addPane(board, id, false);
    const [p0, p1, p2] = board.sheets[0].panes.map(p => p.id);
    const tree: LayoutNode = { type: 'branch', dir: 'row', sizes: [50, 50], children: [{ type: 'group', panes: [p0, p2], active: p0 }, { type: 'group', panes: [p1], active: p1 }] };
    return { id, board: setTree(board, id, tree) };
  };

  it('restores the stored selection and each group\'s active tab after a save (activating a tab in a background group is saved)', () => {
    const storage = memoryStorage();
    const { board } = twoGroups();
    const s = board.sheets[0];
    const [p0, p1, p2] = s.panes.map(p => p.id);
    const secondGroup: TabLayoutDoc = {
      ...board,
      sheets: [{ ...s, selectedPaneId: p1, tree: { type: 'branch', dir: 'row', sizes: [50, 50], children: [{ type: 'group', panes: [p0, p2], active: p2 }, { type: 'group', panes: [p1], active: p1 }] } }],
    };
    expect(saveTabLayoutDocOutcome(storage, 'u1', secondGroup)).toBe('saved');
    const sheet = loadTabLayoutDoc(storage, 'u1', '시트').doc.sheets[0];
    expect(selectedIdx(sheet)).toBe(1);
    expect(groupHolding(sheet.tree, sheet.panes[0].id)!.active).toBe(sheet.panes[2].id);
    expect(sheet).toEqual(secondGroup.sheets[0]);
  });

  it('starts on pane 1 when nothing is stored, and on pane 1 when the stored selection is no pane of its sheet', () => {
    const storage = memoryStorage();
    expect(selectedIdx(loadTabLayoutDoc(storage, 'u1', '시트').doc.sheets[0])).toBe(0);
    const { board } = twoGroups();
    const sheet = board.sheets[0];
    storage.setItem(V2_KEY, JSON.stringify({ ...board, sheets: [{ ...sheet, selectedPaneId: sheet.panes[1].id }] }));
    expect(selectedIdx(loadTabLayoutDoc(storage, 'u1', '시트').doc.sheets[0])).toBe(1);
    storage.setItem(V2_KEY, JSON.stringify({ ...board, sheets: [{ ...sheet, selectedPaneId: 'gone' }] }));
    expect(selectedIdx(loadTabLayoutDoc(storage, 'u1', '시트').doc.sheets[0])).toBe(0);
  });

  it('reads a V1-only value as a migrated board, writes nothing, and keeps its selected pane', () => {
    const storage = memoryStorage();
    const raw = JSON.stringify(v1());
    storage.setItem(V1_KEY, raw);
    const loaded = loadTabLayoutDoc(storage, 'u1', '시트');
    expect(loaded).toMatchObject({ notice: null, readOnly: false });
    expect(loaded.doc.v).toBe(2);
    expect(toLegacy(loaded.doc)).toEqual({ ...v1(), sheets: [{ ...v1().sheets[0], selected: 1 }] });
    expect(keys(storage)).toEqual([V1_KEY]);
    expect(storage.getItem(V1_KEY)).toBe(raw);
  });

  it('prefers a valid V2 value and ignores the V1 one', () => {
    const storage = memoryStorage();
    storage.setItem(V1_KEY, JSON.stringify(v1()));
    storage.setItem(V2_KEY, JSON.stringify(v2()));
    const loaded = loadTabLayoutDoc(storage, 'u1', '시트');
    expect(loaded.doc.sheets.map(s => s.name)).toEqual(['x', '시트 2']);
    expect(loaded.notice).toBeNull();
    expect(keys(storage)).toEqual([V1_KEY, V2_KEY]);
  });

  it('opens a fresh read-only board with a notice for a value from a newer build, touching nothing', () => {
    const storage = memoryStorage();
    const raw = JSON.stringify({ v: 4, anything: true });
    storage.setItem(V2_KEY, raw);
    storage.setItem(V1_KEY, JSON.stringify(v1()));
    const loaded = loadTabLayoutDoc(storage, 'u1', '시트');
    expect(loaded).toMatchObject({ notice: 'newer', readOnly: true });
    expect(loaded.doc.sheets).toHaveLength(1);
    expect(loaded.doc.sheets[0].name).toBe('시트 1');
    expect(keys(storage)).toEqual([V1_KEY, V2_KEY]);
    expect(storage.getItem(V2_KEY)).toBe(raw);
  });

  it.each([
    ['unparseable JSON', '{nope'],
    ['a value that fails validation', JSON.stringify({ ...v2(), activeSheetId: 'nope' })],
  ])('copies a corrupt V2 value (%s) aside and falls through to V1', (_name, raw) => {
    const storage = memoryStorage();
    storage.setItem(V2_KEY, raw);
    storage.setItem(V1_KEY, JSON.stringify(v1()));
    const loaded = loadTabLayoutDoc(storage, 'u1', '시트');
    expect(loaded.notice).toBe('corrupt');
    expect(loaded.doc.sheets.map(s => s.name)).toEqual(['내 시트']);
    expect(storage.getItem(CORRUPT_V2)).toBe(raw);
    expect(storage.getItem(V2_KEY)).toBe(raw);
  });

  it('copies a corrupt V1 value aside once and starts fresh when no key yields a board', () => {
    const storage = memoryStorage();
    storage.setItem(V1_KEY, '{nope');
    const loaded = loadTabLayoutDoc(storage, 'u1', '시트');
    expect(loaded).toMatchObject({ notice: 'corrupt', readOnly: false });
    expect(loaded.doc.sheets.map(s => s.name)).toEqual(['시트 1']);
    expect(storage.getItem(CORRUPT_V1)).toBe('{nope');
    expect(storage.getItem(V1_KEY)).toBe('{nope');
    expect(storage.getItem(V2_KEY)).toBeNull();
    storage.setItem(V1_KEY, '{other');
    loadTabLayoutDoc(storage, 'u1', '시트');
    expect(storage.getItem(CORRUPT_V1)).toBe('{nope');
  });

  it('reports a corrupt V2 even when V1 is missing, and nothing when both are missing', () => {
    const storage = memoryStorage();
    expect(loadTabLayoutDoc(storage, 'u1', '시트').notice).toBeNull();
    expect(keys(storage)).toEqual([]);
    storage.setItem(V2_KEY, '[]');
    expect(loadTabLayoutDoc(storage, 'u1', '시트')).toMatchObject({ notice: 'corrupt', readOnly: false });
    expect(storage.getItem(CORRUPT_V2)).toBe('[]');
  });

  it('is per user', () => {
    const storage = memoryStorage();
    storage.setItem('platform:board:v2:u2', JSON.stringify(v2()));
    expect(loadTabLayoutDoc(storage, 'u1', '시트').doc.sheets.map(s => s.name)).toEqual(['시트 1']);
    expect(loadTabLayoutDoc(storage, 'u2', '시트').doc.sheets.map(s => s.name)).toEqual(['x', '시트 2']);
  });
});

describe('saveTabLayoutDocOutcome', () => {
  it('reports a refused storage write (#2028 SHE-11)', () => {
    const storage = memoryStorage();
    storage.setItem = () => { throw new Error('unavailable'); };
    expect(saveTabLayoutDocOutcome(storage, 'u1', freshTabLayoutDoc('Sheet'))).toBe('failed');
  });

  it('first write over a V1 board writes V2, leaves the V1 value byte-identical and backs it up once', () => {
    const storage = memoryStorage();
    const raw = JSON.stringify(v1());
    storage.setItem(V1_KEY, raw);
    const board = withPaneScreen(loadTabLayoutDoc(storage, 'u1', '시트').doc, 'mine', 1, shot('b'));
    expect(saveTabLayoutDocOutcome(storage, 'u1', board)).toBe('saved');
    expect(parseTabLayoutDoc(JSON.parse(storage.getItem(V2_KEY)!))).toEqual(board);
    expect(storage.getItem(V1_KEY)).toBe(raw);
    expect(storage.getItem(V1_BACKUP)).toBe(raw);
    // A later write does not touch the backup, even if the V1 key changed meanwhile (an old build in another tab).
    storage.setItem(V1_KEY, '{"changed":true}');
    saveTabLayoutDocOutcome(storage, 'u1', withPaneScreen(board, 'mine', 0, shot('c')));
    expect(storage.getItem(V1_BACKUP)).toBe(raw);
    expect(storage.getItem(V1_KEY)).toBe('{"changed":true}');
  });

  it('writes no backup when there is no V1 value, and never deletes any key', () => {
    const storage = memoryStorage();
    saveTabLayoutDocOutcome(storage, 'u1', freshTabLayoutDoc('시트'));
    expect(keys(storage)).toEqual([V2_KEY]);
  });

  it('replaces a corrupt V2 value after quarantining it at load, and backs up the V1 it was read from', () => {
    const storage = memoryStorage();
    const raw = JSON.stringify(v1());
    storage.setItem(V1_KEY, raw);
    storage.setItem(V2_KEY, '{nope');
    const board = loadTabLayoutDoc(storage, 'u1', '시트').doc;
    saveTabLayoutDocOutcome(storage, 'u1', renameSheet(board, 'mine', '새 이름'));
    expect(storage.getItem(CORRUPT_V2)).toBe('{nope');
    expect(storage.getItem(V1_BACKUP)).toBe(raw);
    expect(parseTabLayoutDoc(JSON.parse(storage.getItem(V2_KEY)!))?.sheets[0].name).toBe('새 이름');
  });

  it('refuses to write while the stored V2 value is from a newer build', () => {
    const storage = memoryStorage();
    const raw = JSON.stringify({ v: 4 });
    storage.setItem(V2_KEY, raw);
    expect(saveTabLayoutDocOutcome(storage, 'u1', freshTabLayoutDoc('시트'))).toBe('newer');
    expect(storage.getItem(V2_KEY)).toBe(raw);
    expect(keys(storage)).toEqual([V2_KEY]);
  });
});

describe('the tab layout session hook', () => {
  beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('migrates in memory on read and writes V2 only on the first edit', () => {
    const raw = JSON.stringify(v1());
    localStorage.setItem(V1_KEY, raw);
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    expect(result.current.storageNotice).toBeNull();
    expect(localStorage.getItem(V2_KEY)).toBeNull();
    act(() => { result.current.update(b => appendSheet(b)); });
    expect(result.current.doc.sheets).toHaveLength(2);
    expect(parseTabLayoutDoc(JSON.parse(localStorage.getItem(V2_KEY)!))?.sheets).toHaveLength(2);
    expect(localStorage.getItem(V1_KEY)).toBe(raw);
    expect(localStorage.getItem(V1_BACKUP)).toBe(raw);
  });

  it('an update with save: false changes the board without writing; the next saving update writes it (#823: splitter drag)', () => {
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    const written = vi.spyOn(localStorage, 'setItem');
    act(() => { result.current.update(b => appendSheet(b), { save: false }); });
    expect(result.current.doc.sheets).toHaveLength(2);
    expect(written).not.toHaveBeenCalled();
    act(() => { result.current.update(b => b); });
    expect(written.mock.calls.filter(([key]) => key === V2_KEY)).toHaveLength(1);
    expect(parseTabLayoutDoc(JSON.parse(localStorage.getItem(V2_KEY)!))?.sheets).toHaveLength(2);
  });

  it('keeps edits in memory, never writes V2 and reports the notice for a newer value', () => {
    const raw = JSON.stringify({ v: 4 });
    localStorage.setItem(V2_KEY, raw);
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    expect(result.current.storageNotice).toBe('newer');
    act(() => { result.current.update(b => appendSheet(b)); });
    expect(result.current.doc.sheets).toHaveLength(2);
    expect(localStorage.getItem(V2_KEY)).toBe(raw);
  });

  it('a newer value written by another tab after load makes the session read-only with the notice, even if the value is later replaced', () => {
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    act(() => { result.current.update(b => appendSheet(b)); });
    expect(result.current.storageNotice).toBeNull();
    const newer = JSON.stringify({ v: 4 });
    localStorage.setItem(V2_KEY, newer);
    act(() => { result.current.update(b => appendSheet(b)); });
    expect(result.current.doc.sheets).toHaveLength(3);
    expect(result.current.storageNotice).toBe('newer');
    expect(localStorage.getItem(V2_KEY)).toBe(newer);
    const other = JSON.stringify(v2());
    localStorage.setItem(V2_KEY, other);
    act(() => { result.current.update(b => appendSheet(b)); });
    expect(result.current.doc.sheets).toHaveLength(4);
    expect(result.current.storageNotice).toBe('newer');
    expect(localStorage.getItem(V2_KEY)).toBe(other);
  });

  it('reports a corrupt value and writes V2 on the next edit', () => {
    localStorage.setItem(V1_KEY, '{nope');
    const { result } = renderHook(() => useTabLayoutSession('u1', '시트'));
    expect(result.current.storageNotice).toBe('corrupt');
    expect(localStorage.getItem(CORRUPT_V1)).toBe('{nope');
    act(() => { result.current.update(b => appendSheet(b)); });
    expect(parseTabLayoutDoc(JSON.parse(localStorage.getItem(V2_KEY)!))?.sheets).toHaveLength(2);
    expect(localStorage.getItem(V1_KEY)).toBe('{nope');
  });
});
