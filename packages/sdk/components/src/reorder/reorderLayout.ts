export type ReorderRowGeometry = {
  readonly id: string;
  readonly top: number;
  readonly height: number;
};

/** Keeps a lifted row's offset within the list. */
export function clampReorderOffset(
  rows: readonly ReorderRowGeometry[],
  draggedId: string,
  pointerOffset: number,
): number {
  const dragged = rows.find(row => row.id === draggedId);
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (!dragged || !first || !last) return 0;
  const minOffset = first.top - dragged.top;
  const maxOffset = Math.max(minOffset, last.top + last.height - dragged.height - dragged.top);
  const safePointer = Number.isFinite(pointerOffset) ? pointerOffset : 0;
  return Math.min(maxOffset, Math.max(minOffset, safePointer));
}

function rowGaps(rows: readonly ReorderRowGeometry[]): number[] {
  const gaps: number[] = [];
  for (let i = 0; i + 1 < rows.length; i++) {
    const current = rows[i];
    const next = rows[i + 1];
    if (current && next) gaps.push(next.top - (current.top + current.height));
  }
  return gaps;
}

/**
 * Pure slot picker: given live row geometry, the dragged id, and the vertical pointer offset,
 * returns the target slot index whose resting top is closest to the dragged row's clamped visual
 * top (ties favor the starting slot so zero movement always keeps startIndex).
 */
export function pickReorderSlot(
  rows: readonly ReorderRowGeometry[],
  draggedId: string,
  pointerOffset: number,
): number {
  const startIndex = rows.findIndex(row => row.id === draggedId);
  const dragged = startIndex >= 0 ? rows[startIndex] : undefined;
  const first = rows[0];
  if (!dragged || !first) return -1;

  const draggedTop = dragged.top + clampReorderOffset(rows, draggedId, pointerOffset);
  const gaps = rowGaps(rows);
  const others = rows.filter((_, i) => i !== startIndex);

  let targetIndex = startIndex;
  let bestDistance = Math.abs(draggedTop - dragged.top);
  let slotCursor = first.top;
  for (let slot = 0; slot < rows.length; slot++) {
    const distance = Math.abs(draggedTop - slotCursor);
    if (distance < bestDistance) {
      bestDistance = distance;
      targetIndex = slot;
    }
    const other = others[slot];
    if (other) slotCursor += other.height + (gaps[slot] ?? 0);
  }
  return targetIndex;
}

/**
 * Pure vertical offset layout for a given slot: the held row takes `heldOffset` as it is,
 * and all other rows shift to open a landing gap at `slot` preserving inter-slot gaps.
 */
export function computeReorderOffsets(
  rows: readonly ReorderRowGeometry[],
  draggedId: string,
  slot: number,
  heldOffset: number,
): ReadonlyMap<string, number> {
  const offsets = new Map<string, number>();
  for (const row of rows) offsets.set(row.id, 0);

  const startIndex = rows.findIndex(row => row.id === draggedId);
  const dragged = startIndex >= 0 ? rows[startIndex] : undefined;
  const first = rows[0];
  if (!dragged || !first) return offsets;

  const targetIndex = Math.max(0, Math.min(rows.length - 1, slot));
  const gaps = rowGaps(rows);
  const committed = rows.filter((_, i) => i !== startIndex);
  committed.splice(targetIndex, 0, dragged);

  let cursor = first.top;
  for (let k = 0; k < committed.length; k++) {
    const item = committed[k];
    if (!item) continue;
    offsets.set(item.id, item.id === draggedId ? heldOffset : cursor - item.top);
    cursor += item.height + (gaps[k] ?? 0);
  }
  return offsets;
}
