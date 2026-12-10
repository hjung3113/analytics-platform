import { isHistoryTransaction } from '@tiptap/pm/history';
import { Fragment, type Node as ProseNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { TableMap } from '@tiptap/pm/tables';
import { spannedTableShape } from './tsv';

// Browser measurements reached about 7 µs per grid slot on wide merged ranges.
const MAX_TABLE_GRID_AREA = 100_000;
const MAX_ENGINE_CELLS = 100_000;

export function measureCells(rows: readonly (readonly ProseNode[])[]) {
  // Clipboard context can restore attrs after the HTML parser. Read the values the engine receives.
  return spannedTableShape(rows, cell => cell.attrs as { colspan: number; rowspan: number });
}

export function gridArea({ width, height, valid }: { width: number; height: number; valid: boolean }): number {
  return valid ? width * height : Infinity;
}

export function fitsGridBudget(area: number): boolean {
  return area <= MAX_TABLE_GRID_AREA;
}

export function engineCells(
  { pad = 0, grow = 0, repeat = 0, refs = 0 }: { pad?: number; grow?: number; repeat?: number; refs?: number },
): number {
  return pad + grow + repeat + refs;
}

export function fitsEngineBudget(work: Parameters<typeof engineCells>[0]): boolean {
  return engineCells(work) <= MAX_ENGINE_CELLS;
}

/** Follow shared nodes as in prosemirror-tables' changedDescendants and collect the tables in the changed subtrees. */
function changedTables(before: Fragment, after: Fragment, found: ProseNode[] = []): ProseNode[] {
  if (before === after) return found;
  let start = 0;
  let end = after.childCount;
  let oldEnd = before.childCount;
  while (start < end && start < oldEnd && after.child(start) === before.child(start)) start++;
  while (end > start && oldEnd > start && after.child(end - 1) === before.child(oldEnd - 1)) {
    end--;
    oldEnd--;
  }
  const oldChildren = new Map<ProseNode, number>();
  for (let index = start; index < oldEnd; index++) oldChildren.set(before.child(index), index);
  let oldIndex = start;
  for (let index = start; index < end; index++) {
    const child = after.child(index);
    const sharedIndex = oldChildren.get(child);
    if (sharedIndex !== undefined) {
      oldIndex = Math.max(oldIndex, sharedIndex + 1);
      continue;
    }
    if (child.type.spec.tableRole === 'table') found.push(child);
    if (child.isLeaf) continue;
    const previous = before.maybeChild(oldIndex);
    const oldContent = oldIndex < oldEnd && previous?.sameMarkup(child) ? previous.content : Fragment.empty;
    changedTables(oldContent, child.content, found);
    if (oldContent !== Fragment.empty) oldIndex++;
  }
  return found;
}

function gridAreaOf(tables: readonly ProseNode[]): number {
  return tables.reduce((area, table) => area + gridArea(measureCells(table.children.map(row => row.children))), 0);
}

/** The cells prosemirror-tables' fixTable adds to repair `table`, read from the map the engine builds anyway. */
function repairCells(table: ProseNode): number {
  const { problems } = TableMap.get(table);
  let cells = 0;
  for (const problem of problems ?? []) {
    if (problem.type === 'missing') {
      cells += problem.n;
    } else if (problem.type === 'collision') {
      // fixTable pads every row the colliding cell spans; rows past the table end take nothing.
      const rowspan = Math.min(table.nodeAt(problem.pos)?.attrs.rowspan ?? 1, table.childCount - problem.row);
      cells += problem.n * rowspan;
    }
  }
  return cells;
}

/**
 * Refuse only what the transaction makes worse. The engine's repair cells stay capped always, history included:
 * a stored table needs none. The grid area is capped only when it grows outside history, so a table that was
 * loaded or admitted before can still be edited, shrunk, undone and redone.
 */
function fitsBudget(before: Fragment, after: Fragment, { history, maxRows }: { history: boolean; maxRows: number }): boolean {
  const tables = changedTables(before, after);
  let area = 0;
  for (const table of tables) {
    if (table.childCount > maxRows) return false;
    const shape = measureCells(table.children.map(row => row.children));
    if (!shape.valid) return false;
    area += gridArea(shape);
  }
  if (!history && !fitsGridBudget(area) && area > gridAreaOf(changedTables(after, before))) return false;
  let cells = 0;
  for (const table of tables) {
    cells += repairCells(table);
    if (!fitsEngineBudget({ pad: cells })) return false;
  }
  return true;
}

/** `maxNodes` is the surface's document node limit: a table with more rows can never be saved. */
export function tableBudgetGuard(onRefused: () => void, maxNodes = Infinity) {
  return new Plugin({
    key: new PluginKey('tableBudgetGuard'),
    filterTransaction(tr, state) {
      if (!tr.docChanged) return true;
      const fits = fitsBudget(state.doc.content, tr.doc.content, { history: isHistoryTransaction(tr), maxRows: maxNodes });
      if (!fits) onRefused();
      return fits;
    },
  });
}
