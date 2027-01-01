import { describe, expect, it } from 'vitest';
import type { PaneScreen } from '@ap/kernel/host';
import { MAX_SHEETS, addPane, asStored, freshTabLayoutDoc, moveSheet, newSheet, parseTabLayoutDoc, removeSheet, renameSheet, restoreSheet, type TabLayoutDoc } from '../model';
import { migrateV1 } from '../migrate';
import { legacyBoard, legacySheet, toLegacy } from '../__fixtures__/legacyBoard';

const screen = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '' });
const appendSheet = (doc: TabLayoutDoc, name = `시트 ${doc.sheets.length + 1}`): TabLayoutDoc => {
  const sheet = newSheet(name, new Set(doc.sheets.map(s => s.id)));
  return { ...doc, activeSheetId: sheet.id, sheets: [...doc.sheets, sheet] };
};
const two = (): TabLayoutDoc => appendSheet(freshTabLayoutDoc('시트'));
const selectedIdx = (sheet: TabLayoutDoc['sheets'][number]) => Math.max(0, sheet.panes.findIndex(p => p.id === sheet.selectedPaneId));

describe('parseTabLayoutDoc', () => {
  const stored = (doc: TabLayoutDoc = two()) => JSON.parse(JSON.stringify(doc)) as { sheets: { panes: Record<string, unknown>[]; tree: Record<string, unknown>; [key: string]: unknown }[]; [key: string]: unknown };

  it('round-trips a layout document through JSON, including previous', () => {
    const start = two();
    const grown = addPane(start, start.sheets[0].id, true, { screen: { menuId: 'a', params: { id: 'x y' }, query: '?tab=2' } });
    const withPrevious: TabLayoutDoc = {
      ...grown,
      sheets: grown.sheets.map((s, i) => (i === 0 ? { ...s, panes: s.panes.map((p, j) => (j === 0 ? { ...p, screen: screen('b'), previous: screen('a') } : p)) } : s)),
    };
    expect(parseTabLayoutDoc(JSON.parse(JSON.stringify(withPrevious)))).toEqual(withPrevious);
    // V1 with malformed or wrong-length `previous` migrates without it; V2 rejects malformed `previous`.
    const v1 = toLegacy(withPrevious);
    expect(migrateV1({ ...v1, activeSheetId: v1.sheets[0].id, sheets: [{ ...v1.sheets[0], previous: [{ menuId: 1 }, null] }] })?.sheets[0].panes.map(p => p.previous)).toEqual([null, null]);
    expect(migrateV1({ ...v1, activeSheetId: v1.sheets[0].id, sheets: [{ ...v1.sheets[0], previous: [null] }] })?.sheets[0].panes.map(p => p.previous)).toEqual([null, null]);
  });

  it.each([
    ['non-object', () => 'x'],
    ['version 1', () => ({ ...stored(), v: 1 })],
    ['a newer version', () => ({ ...stored(), v: 4 })],
    ['no sheets', () => ({ ...stored(), sheets: [] })],
    ['unknown active sheet', () => ({ ...stored(), activeSheetId: 'nope' })],
    ['no panes', () => { const b = stored(); b.sheets[0].panes = []; return b; }],
    ['more than 4 panes', () => { const b = stored(); b.sheets[0].panes = Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, screen: null, previous: null })); return b; }],
    ['duplicate pane ids', () => { const b = stored(); b.sheets[0].panes = [b.sheets[0].panes[0], b.sheets[0].panes[0]]; return b; }],
    ['unknown selected pane', () => ({ ...stored(), sheets: [{ ...stored().sheets[0], selectedPaneId: 'nope' }] })],
    ['bad pane screen', () => { const b = stored(); b.sheets[0].panes[0].screen = { menuId: 1, params: {}, query: '' }; return b; }],
    ['query without ?', () => { const b = stored(); b.sheets[0].panes[0].screen = { menuId: 'a', params: {}, query: 'x=1' }; return b; }],
    ['bad previous', () => { const b = stored(); b.sheets[0].panes[0].previous = { menuId: 1 }; return b; }],
  ])('rejects %s', (_name, make) => {
    expect(parseTabLayoutDoc(make())).toBeNull();
  });

  const twoPanes = () => { const start = two(); return stored(addPane(start, start.sheets[0].id)); };
  const ids = (b: ReturnType<typeof twoPanes>) => b.sheets[0].panes.map(p => p.id as string);
  it.each([
    ['a pane in two groups', (b: ReturnType<typeof twoPanes>) => { b.sheets[0].tree = { type: 'branch', dir: 'row', sizes: [50, 50], children: [{ type: 'group', panes: ids(b), active: ids(b)[0] }, { type: 'group', panes: [ids(b)[0]], active: ids(b)[0] }] }; }],
    ['a group with no panes', (b: ReturnType<typeof twoPanes>) => { b.sheets[0].tree = { type: 'group', panes: [], active: ids(b)[0] }; }],
    ['an active tab outside its group', (b: ReturnType<typeof twoPanes>) => { b.sheets[0].tree = { type: 'group', panes: ids(b), active: 'nope' }; }],
    ['an unknown pane in a group', (b: ReturnType<typeof twoPanes>) => { b.sheets[0].tree = { type: 'group', panes: [...ids(b), 'nope'], active: ids(b)[0] }; }],
    ['sizes that do not sum to 100', (b: ReturnType<typeof twoPanes>) => { (b.sheets[0].tree as { sizes: number[] }).sizes = [50, 40]; }],
    ['a non-positive size', (b: ReturnType<typeof twoPanes>) => { (b.sheets[0].tree as { sizes: number[] }).sizes = [100, 0]; }],
    ['a size count that differs from the children', (b: ReturnType<typeof twoPanes>) => { (b.sheets[0].tree as { sizes: number[] }).sizes = [100]; }],
    ['a branch of one child', (b: ReturnType<typeof twoPanes>) => { b.sheets[0].tree = { type: 'branch', dir: 'row', sizes: [100], children: [{ type: 'group', panes: ids(b), active: ids(b)[0] }] }; }],
    ['an unknown direction', (b: ReturnType<typeof twoPanes>) => { (b.sheets[0].tree as { dir: string }).dir = 'diagonal'; }],
    ['a pane the tree leaves out', (b: ReturnType<typeof twoPanes>) => { b.sheets[0].tree = { type: 'group', panes: [ids(b)[0]], active: ids(b)[0] }; }],
  ])('rejects a tree with %s', (_name, damage) => {
    const board = twoPanes();
    expect(parseTabLayoutDoc(board)).not.toBeNull();
    damage(board);
    expect(parseTabLayoutDoc(board)).toBeNull();
  });

  it('accepts any valid tree shape, three panes included, and a selection that is not the active tab', () => {
    const board = twoPanes();
    const [first, second] = ids(board);
    board.sheets[0].tree = { type: 'group', panes: [first, second], active: first };
    board.sheets[0].selectedPaneId = second;
    expect(parseTabLayoutDoc(board)).not.toBeNull();
    board.sheets[0].panes.push({ id: 'third', screen: null, previous: null });
    board.sheets[0].tree = { type: 'branch', dir: 'row', sizes: [40, 60], children: [{ type: 'group', panes: [first, 'third'], active: first }, { type: 'group', panes: [second], active: second }] };
    expect(parseTabLayoutDoc(board)).not.toBeNull();
  });

  it('drops an unreadable gridMemory entry without rejecting the board', () => {
    const board = twoPanes();
    board.sheets[0].gridMemory = { '2x2': { columns: [20, 20], rows: [[50, 50], [50, 50]], collapsed: [] }, '1x2': { columns: [70, 30], rows: [[100], [100]], collapsed: [] }, bogus: 1 };
    expect(parseTabLayoutDoc(board)?.sheets[0].gridMemory).toEqual({ '1x2': { columns: [70, 30], rows: [[100], [100]], collapsed: [] } });
  });

  it('rejects duplicate sheet ids and more than 20 sheets', () => {
    const board = freshTabLayoutDoc('시트');
    expect(parseTabLayoutDoc({ ...board, sheets: [board.sheets[0], board.sheets[0]] })).toBeNull();
    let full = board;
    for (let i = 1; i < MAX_SHEETS; i++) full = appendSheet(full);
    expect(parseTabLayoutDoc(full)).not.toBeNull();
    expect(parseTabLayoutDoc({ ...full, sheets: [...full.sheets, { ...full.sheets[0], id: 'extra' }] })).toBeNull();
  });
});

describe('sheets', () => {
  it('rename ignores blank names; move clamps; reorder keeps ids', () => {
    const board = two();
    const [a, b] = board.sheets;
    expect(renameSheet(board, a.id, '  ')).toBe(board);
    expect(renameSheet(board, a.id, ' 비교 ').sheets[0].name).toBe('비교');
    expect(moveSheet(board, a.id, 5).sheets.map(s => s.id)).toEqual([b.id, a.id]);
    expect(moveSheet(board, a.id, 0)).toBe(board);
  });

  it('removing the last sheet leaves one empty sheet; undo brings the old one back and drops the untouched blank', () => {
    const base = freshTabLayoutDoc('시트');
    const board: TabLayoutDoc = { ...base, sheets: [{ ...base.sheets[0], panes: [{ ...base.sheets[0].panes[0], screen: screen('a') }] }] };
    const only = board.sheets[0];
    const result = removeSheet(board, only.id, '시트')!;
    expect(result.doc.sheets).toHaveLength(1);
    expect(result.doc.sheets[0].id).not.toBe(only.id);
    expect(result.doc.sheets[0].panes.map(p => p.screen)).toEqual([null]);
    const restored = restoreSheet(result.doc, result.removed)!;
    expect(restored.sheets.map(s => s.id)).toEqual([only.id]);
    expect(restored.activeSheetId).toBe(only.id);
  });

  it('undo of a delete keeps edits made meanwhile to other sheets', () => {
    const board = two();
    const [a, b] = board.sheets;
    const result = removeSheet(board, a.id, '시트')!;
    const edited = renameSheet(result.doc, b.id, '다른 이름');
    const restored = restoreSheet(edited, result.removed)!;
    expect(restored.sheets.map(s => s.name)).toEqual(['시트 1', '다른 이름']);
  });

  it('undo of deleting the last sheet restores nothing once the replacement sheet was renamed or edited', () => {
    const board = freshTabLayoutDoc('시트');
    const result = removeSheet(board, board.sheets[0].id, '시트')!;
    const blank = result.doc.sheets[0];
    expect(restoreSheet(renameSheet(result.doc, blank.id, '새 비교'), result.removed)).toBeNull();
    expect(restoreSheet(addPane(result.doc, blank.id), result.removed)).toBeNull();
  });

  it('undo of a delete never writes a 21st sheet (20 → delete → add → undo)', () => {
    let board = freshTabLayoutDoc('시트');
    for (let i = 1; i < MAX_SHEETS; i++) board = appendSheet(board);
    const result = removeSheet(board, board.sheets[3].id, '시트')!;
    const refilled = appendSheet(result.doc);
    expect(refilled.sheets).toHaveLength(MAX_SHEETS);
    expect(restoreSheet(refilled, result.removed)).toBeNull();
    const restored = restoreSheet(result.doc, result.removed)!;
    expect(restored.sheets).toHaveLength(MAX_SHEETS);
    expect(parseTabLayoutDoc(JSON.parse(JSON.stringify(restored)))).not.toBeNull();
  });
});

describe('asStored', () => {
  it('keeps the stored selection of every sheet and the same object when nothing disagrees', () => {
    const start = two();
    const [a] = start.sheets;
    let grown = start;
    for (let i = 1; i < 4; i++) grown = addPane(grown, a.id);
    expect(selectedIdx(grown.sheets[0])).toBe(3);
    expect(asStored(grown)).toBe(grown);
    expect(asStored(grown).sheets.map(selectedIdx)).toEqual([3, 0]);
  });
  it('puts a selection that is no pane of its sheet on the first pane, and one off its group\'s active tab on that tab', () => {
    const seed = freshTabLayoutDoc('시트');
    const start = addPane(seed, seed.sheets[0].id);
    const sheet = start.sheets[0];
    const stale = { ...start, sheets: [{ ...sheet, selectedPaneId: 'gone' }] };
    expect(asStored(stale).sheets[0].selectedPaneId).toBe(sheet.panes[0].id);
    const offTab = { ...start, sheets: [{ ...sheet, selectedPaneId: sheet.panes[1].id, tree: { type: 'group' as const, panes: sheet.panes.map(p => p.id), active: sheet.panes[0].id } }] };
    expect(asStored(offTab).sheets[0].selectedPaneId).toBe(sheet.panes[0].id);
  });
  it('puts a broken selection on the first pane even when another tab of its group is in front', () => {
    const seed = freshTabLayoutDoc('시트');
    const start = addPane(seed, seed.sheets[0].id);
    const sheet = start.sheets[0];
    const behind = { ...start, sheets: [{ ...sheet, selectedPaneId: 'gone', tree: { type: 'group' as const, panes: sheet.panes.map(p => p.id), active: sheet.panes[1].id } }] };
    const opened = asStored(behind).sheets[0];
    expect(opened.selectedPaneId).toBe(sheet.panes[0].id);
    expect(opened.tree).toMatchObject({ active: sheet.panes[0].id });
  });
});

describe('per-layout arrangement (migration)', () => {
  const custom = { columns: [60, 40], rows: [[30, 70], [65, 35]], collapsed: [0] };
  it.each([
    { columns: [0, 100] }, { columns: [NaN, 50] }, { columns: [Infinity, 1] }, { columns: ['50', 50] },
    { columns: [20, 20] }, { columns: [100] }, { rows: [[50, 50]] }, { rows: [[100], [50, 50]] },
    { collapsed: [0, 2] }, { collapsed: [1, 3] }, { collapsed: [0, 0] }, { collapsed: [-1] },
    { collapsed: [4] }, { collapsed: [0.5] }, { rows: [[-10, 110], [50, 50]] },
  ])('drops only an invalid layout entry: %j', invalid => {
    const raw = legacyBoard([legacySheet('a', { arrangement: {
      '2x2': { ...custom, ...invalid }, '1x2': { columns: [70, 30], rows: [[100], [100]], collapsed: [] }, bogus: custom,
    } as never })]);
    expect(migrateV1(raw)?.sheets[0].gridMemory).toEqual({ '1x2': { columns: [70, 30], rows: [[100], [100]], collapsed: [] } });
  });
  it('rejects impossible logical-column collapse in 1×2', () => {
    const plain = legacyBoard([legacySheet('a')]);
    const raw = legacyBoard([legacySheet('a', { arrangement: { '1x2': { columns: [50, 50], rows: [[100], [100]], collapsed: [0] } } })]);
    expect(toLegacy(migrateV1(raw)!)).toEqual(plain);
    expect(toLegacy(migrateV1({ ...plain, sheets: [{ ...plain.sheets[0], arrangement: 'bad' }] })!)).toEqual(plain);
  });
});
