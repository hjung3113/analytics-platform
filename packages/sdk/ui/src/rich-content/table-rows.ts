import type { Fragment, Node as ProseNode } from '@tiptap/pm/model';
import { attachmentLabel, imageLabel, mentionLabel, type TableCopyLabels } from './node-labels';
import { boundingRect, cellTextOfBlocks, placeCells, rowsFromSpannedCells, textGridRows, type SpannedCell } from './tsv';

function inlineText(node: ProseNode, labels: TableCopyLabels): string {
  switch (node.type.name) {
    case 'hardBreak': return '\n';
    case 'mention': return mentionLabel(node.attrs.actor_id, labels.resolveMentionLabel);
    default: return '';
  }
}

/** Each text block or labelled block atom contributes a line in document order. */
function cellText(cell: ProseNode, labels: TableCopyLabels): string {
  const blocks: string[] = [];
  cell.descendants(node => {
    if (node.isTextblock) {
      blocks.push(node.textBetween(0, node.content.size, '', leaf => inlineText(leaf, labels)));
      return false;
    }
    switch (node.type.name) {
      case 'attachmentRef': blocks.push(attachmentLabel(node.attrs.name, node.attrs.id)); return false;
      case 'image': blocks.push(imageLabel(String(node.attrs.id ?? ''), labels.resolveAttachmentName)); return false;
      default: return true;
    }
  });
  return cellTextOfBlocks(blocks);
}

function rowCells(row: ProseNode, labels: TableCopyLabels): SpannedCell[] {
  const cells: SpannedCell[] = [];
  row.forEach(cell => cells.push({ text: cellText(cell, labels), ...spansOfCell(cell) }));
  return cells;
}

export function rowsOfTable(table: ProseNode): ProseNode[] {
  const rows: ProseNode[] = [];
  table.forEach(row => { if (row.type.name === 'tableRow') rows.push(row); });
  return rows;
}

export function spansOfCell(cell: ProseNode) {
  return { colspan: Number(cell.attrs.colspan ?? 1), rowspan: Number(cell.attrs.rowspan ?? 1) };
}

/** The TSV rows of one table node, merged cells kept aligned. */
export function tableNodeRows(table: ProseNode, labels: TableCopyLabels = {}): string[][] {
  return rowsFromSpannedCells(rowsOfTable(table).map(row => rowCells(row, labels)));
}

/** Above the grid cap, retain source cells and their order without computing their positions. */
export function* tableRowsForRecovery(rows: readonly ProseNode[], { sourceRowsOnly }: { sourceRowsOnly: boolean }): IterableIterator<string[]> {
  if (sourceRowsOnly) {
    for (const row of rows) {
      const texts = row.children.map(cell => cellText(cell, {}));
      yield texts.length ? texts : [''];
    }
    return;
  }
  const placed = placeCells(rows.map(row => row.children.map(cell => ({ cell, ...spansOfCell(cell) }))));
  yield* textGridRows(placed, boundingRect(placed), ({ cell }) => cellText(cell, {}));
}

export const isTableContent = (node: ProseNode): boolean => node.type.name === 'table' || node.type.name === 'tableRow';

/** Consecutive bare rows form a table. Keep whole tables separate for the paste shape check. */
export function tableOnlyGroups(content: Fragment, isEmptyParagraph: (node: ProseNode) => boolean): ProseNode[][] | null {
  const groups: ProseNode[][] = [];
  let bareRows: ProseNode[] | undefined;
  for (let index = 0; index < content.childCount; index++) {
    const node = content.child(index);
    if (node.type.name === 'tableRow') {
      if (!bareRows) { bareRows = []; groups.push(bareRows); }
      bareRows.push(node);
    } else if (node.type.name === 'table') {
      const rows = rowsOfTable(node);
      if (rows.length !== node.childCount) return null;
      groups.push(rows);
      bareRows = undefined;
    } else if (!isEmptyParagraph(node)) {
      return null;
    }
  }
  return groups;
}

/** Copy needs at least two cells, and keeps the existing single grid for the selection. */
export function sliceRows(content: Fragment, labels: TableCopyLabels = {}): SpannedCell[][] | null {
  const groups = tableOnlyGroups(content, node => node.type.name === 'paragraph' && node.content.size === 0);
  const rows = groups?.flat();
  return rows && rows.reduce((count, row) => count + row.childCount, 0) >= 2 ? rows.map(row => rowCells(row, labels)) : null;
}
