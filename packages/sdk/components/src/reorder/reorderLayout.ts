export type ReorderRowGeometry = {
  readonly id: string;
  readonly top: number;
  readonly height: number;
};

export type ReorderDragLayout = {
  readonly targetIndex: number;
  readonly offsets: ReadonlyMap<string, number>;
};

/**
 * Pure vertical drag layout: given row geometry captured at drag start, the dragged id,
 * and the vertical pointer offset, returns the target slot index and the vertical offset
 * for every row (clamped within the list for the dragged row; shifted aside to open a
 * landing gap matching the committed order for all other rows).
 */
export function computeReorderDragLayout(
  rows: readonly ReorderRowGeometry[],
  draggedId: string,
  pointerOffset: number,
): ReorderDragLayout {
  const offsets = new Map<string, number>();
  for (const row of rows) offsets.set(row.id, 0);

  const startIndex = rows.findIndex(row => row.id === draggedId);
  if (startIndex < 0 || rows.length === 0) {
    return { targetIndex: -1, offsets };
  }

  const dragged = rows[startIndex];
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (!dragged || !first || !last) {
    return { targetIndex: -1, offsets };
  }
  const listTop = first.top;
  const listBottom = last.top + last.height;
  const minOffset = listTop - dragged.top;
  const maxOffset = Math.max(minOffset, listBottom - dragged.height - dragged.top);
  const safePointer = Number.isFinite(pointerOffset) ? pointerOffset : 0;
  const draggedOffset = Math.min(maxOffset, Math.max(minOffset, safePointer));
  const draggedTop = dragged.top + draggedOffset;

  // Original inter-slot gaps between consecutive rows.
  const gaps: number[] = [];
  for (let i = 0; i + 1 < rows.length; i++) {
    const current = rows[i];
    const next = rows[i + 1];
    if (current && next) gaps.push(next.top - (current.top + current.height));
  }

  // Non-dragged rows in their starting order.
  const others: ReorderRowGeometry[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (i !== startIndex && row) others.push(row);
  }

  // Choose the slot whose resting top is closest to the dragged row's visual top
  // (ties favor the starting slot so zero movement always keeps startIndex).
  let targetIndex = startIndex;
  let bestDistance = Math.abs(draggedTop - dragged.top);
  let slotCursor = listTop;
  for (let slot = 0; slot < rows.length; slot++) {
    const distance = Math.abs(draggedTop - slotCursor);
    if (distance < bestDistance) {
      bestDistance = distance;
      targetIndex = slot;
    }
    const other = others[slot];
    if (other) slotCursor += other.height + (gaps[slot] ?? 0);
  }

  // Pack the committed order from listTop preserving the original inter-slot gaps.
  const committed = others.slice();
  committed.splice(targetIndex, 0, dragged);
  let cursor = listTop;
  for (let k = 0; k < committed.length; k++) {
    const item = committed[k];
    if (!item) continue;
    if (item.id === draggedId) {
      offsets.set(item.id, draggedOffset);
    } else {
      offsets.set(item.id, cursor - item.top);
    }
    cursor += item.height + (gaps[k] ?? 0);
  }

  return { targetIndex, offsets };
}
