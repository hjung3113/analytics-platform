import type { Node as ProseNode, Slice } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import { UI_ALLOWLISTS } from './allowlist-local';
import type { RichEditorSurface, TipTapDoc } from './RichEditor';
import { normalizeClient } from './sanitizeClient';
import { isTableContent, rowsOfTable, spansOfCell, tableOnlyGroups, tableRowsForRecovery } from './table-rows';
import { padRows, tableDocFromRows, tableShapeFloor, tsvLines, tsvRows } from './tsv';

export interface LargePaste { rowCount: number; sourceRowsOnly?: boolean; getText: () => string | null }

type PastePlan =
  | { kind: 'default' }
  | { kind: 'insert'; tr: Transaction }
  | { kind: 'refuse'; paste: LargePaste };

const defaultPaste = { kind: 'default' } as const;
const unitSpan = { colspan: 1, rowspan: 1 };
// With allowlisted spans at most 20×20 and 5,000 nodes, legal cells cover at most
// 1,000,000 slots. Cap the raw grid before ProseMirror can allocate it.
const MAX_TABLE_GRID_AREA = 1_000_000;
// Bound generated HTML recovery text to the attachment service's 25 MiB upload limit.
const MAX_HTML_RECOVERY_BYTES = 25 * 1024 * 1024;

function exceedsGridArea(shapes: readonly ReturnType<typeof tableShapeFloor>[]): boolean {
  return shapes.reduce((area, shape) => area + shape.area, 0) > MAX_TABLE_GRID_AREA;
}

function containsTable(slice: Slice): boolean {
  let found = false;
  slice.content.descendants(node => {
    if (isTableContent(node)) found = true;
    return !found && !node.isTextblock;
  });
  return found;
}

function shapeOfRows(rows: readonly ProseNode[]) {
  return tableShapeFloor(rows.map(row => {
    const spans: ReturnType<typeof spansOfCell>[] = [];
    row.forEach(cell => spans.push(spansOfCell(cell)));
    return spans;
  }));
}

function sliceShapes(groups: readonly ProseNode[][]): ReturnType<typeof tableShapeFloor>[] {
  const shapes = groups.map(shapeOfRows);
  for (const group of groups) {
    for (const row of group) {
      row.descendants(node => {
        if (node.type.name === 'table') {
          const shape = shapeOfRows(rowsOfTable(node));
          // The enclosing cell already budgets one child node.
          shapes.push({ ...shape, minNodes: shape.minNodes - 1 });
        }
        return !node.isTextblock;
      });
    }
  }
  return shapes;
}

function* recoveryRows(groups: readonly ProseNode[][], options: { sourceRowsOnly: boolean }): IterableIterator<string[]> {
  for (const group of groups) yield* tableRowsForRecovery(group, options);
}

function htmlRecoveryText(groups: readonly ProseNode[][], options: { sourceRowsOnly: boolean }): string | null {
  const encoder = new TextEncoder();
  const lines: string[] = [];
  let remaining = MAX_HTML_RECOVERY_BYTES;
  for (const line of tsvLines(recoveryRows(groups, options))) {
    if (lines.length > 0) remaining -= 1; // Row separator.
    if (line.length > remaining) return null;
    remaining -= encoder.encode(line).byteLength;
    if (remaining < 0) return null;
    lines.push(line);
  }
  return lines.join('\n');
}

function isBlankPasteParagraph(node: ProseNode): boolean {
  return node.type.name === 'paragraph' && node.children.every(child => child.isText && child.textContent.trim() === '');
}

export function planPaste(state: EditorState, slice: Slice, plainText: string, surface: RichEditorSurface): PastePlan {
  const { $from } = state.selection;
  // Code and table-cell selections belong to ProseMirror's normal paste handlers.
  if ($from.parent.type.spec.code) return defaultPaste;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name === 'table') return defaultPaste;
  }

  const groups = tableOnlyGroups(slice.content, isBlankPasteParagraph);
  if (!groups && containsTable(slice)) return defaultPaste;
  const tableGroups = groups?.length ? groups : undefined;
  if (tableGroups && !tableGroups.some(group => group.some(row => row.childCount > 0))) return defaultPaste;

  let build: () => Transaction;
  let shapes: ReturnType<typeof tableShapeFloor>[];
  let overArea: boolean;
  let paste: LargePaste;
  const inheritMarks = false;
  if (tableGroups) {
    shapes = sliceShapes(tableGroups);
    overArea = exceedsGridArea(shapes);
    paste = {
      rowCount: tableGroups.reduce((count, group) => count + group.length, 0),
      sourceRowsOnly: overArea,
      getText: () => htmlRecoveryText(tableGroups, { sourceRowsOnly: overArea }),
    };
    build = () => {
      // Match prosemirror-view doPaste's sliceSingleNode insertion, including open slices.
      const node = slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount === 1 ? slice.content.firstChild : null;
      return node ? state.tr.replaceSelectionWith(node, inheritMarks) : state.tr.replaceSelection(slice);
    };
  } else {
    const rows = tsvRows(plainText);
    if (!rows) return defaultPaste;
    shapes = [tableShapeFloor(rows.map(row => row.map(() => unitSpan)))];
    overArea = exceedsGridArea(shapes);
    paste = { rowCount: rows.length, getText: () => plainText };
    build = () => state.tr.replaceSelectionWith(state.schema.nodeFromJSON(tableDocFromRows(padRows(rows))), inheritMarks);
  }

  const refuse = { kind: 'refuse', paste } as const;
  const minNodes = shapes.reduce((count, shape) => count + shape.minNodes, 0);
  if (minNodes > UI_ALLOWLISTS[surface].maxNodes || overArea) return refuse;

  try {
    const tr = build().scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste');
    // Plugin appendTransaction runs here too, including table repairs and Tiptap paste rules.
    if (normalizeClient(state.apply(tr).doc.toJSON() as TipTapDoc, surface).overLimit) return refuse;
    return { kind: 'insert', tr };
  } catch {
    // A slice the spreadsheet path cannot fit is left to the remaining paste handlers.
    return defaultPaste;
  }
}
