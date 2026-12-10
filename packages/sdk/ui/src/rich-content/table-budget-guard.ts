import { Fragment, type Node as ProseNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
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

export function engineCells({ pad = 0, grow = 0, repeat = 0 }: { pad?: number; grow?: number; repeat?: number }): number {
  return pad + grow + repeat;
}

export function fitsEngineBudget(work: Parameters<typeof engineCells>[0]): boolean {
  return engineCells(work) <= MAX_ENGINE_CELLS;
}

/** Follow shared nodes as in prosemirror-tables' changedDescendants before walking a changed subtree. */
function everyChangedTable(
  before: Fragment,
  after: Fragment,
  check: (table: ProseNode) => boolean,
): boolean {
  if (before === after) return true;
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
    if (child.type.spec.tableRole === 'table' && !check(child)) return false;
    if (child.isLeaf) continue;
    const previous = before.maybeChild(oldIndex);
    const oldContent = oldIndex < oldEnd && previous?.sameMarkup(child) ? previous.content : Fragment.empty;
    if (!everyChangedTable(oldContent, child.content, check)) return false;
    if (oldContent !== Fragment.empty) oldIndex++;
  }
  return true;
}

export function tableBudgetGuard(onRefused: () => void) {
  return new Plugin({
    key: new PluginKey('tableBudgetGuard'),
    filterTransaction(tr, state) {
      if (!tr.docChanged) return true;
      let area = 0;
      let pad = 0;
      const fits = everyChangedTable(state.doc.content, tr.doc.content, table => {
        const shape = measureCells(table.children.map(row => row.children));
        area += gridArea(shape);
        pad += shape.missing;
        return fitsGridBudget(area) && fitsEngineBudget({ pad });
      });
      if (!fits) onRefused();
      return fits;
    },
  });
}
