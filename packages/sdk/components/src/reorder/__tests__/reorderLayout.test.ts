import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeReorderDragLayout, type ReorderRowGeometry } from '../reorderLayout';

const rowsArb = fc
  .tuple(
    fc.integer({ min: -500, max: 500 }),
    fc.array(
      fc.record({
        height: fc.integer({ min: 1, max: 200 }),
        gapAfter: fc.integer({ min: 0, max: 32 }),
      }),
      { minLength: 1, maxLength: 15 },
    ),
  )
  .map(([startTop, specs]): ReorderRowGeometry[] => {
    const result: ReorderRowGeometry[] = [];
    let cursor = startTop;
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!;
      result.push({ id: `row-${i}`, top: cursor, height: spec.height });
      cursor += spec.height + spec.gapAfter;
    }
    return result;
  });

const scenarioArb = rowsArb.chain(rows =>
  fc.record({
    rows: fc.constant(rows),
    draggedIndex: fc.integer({ min: 0, max: rows.length - 1 }),
    pointerOffset: fc.integer({ min: -2000, max: 2000 }),
  }),
);

describe('computeReorderDragLayout', () => {
  it('zero movement gives zero offsets and keeps the starting index', () => {
    fc.assert(
      fc.property(
        rowsArb.chain(rows => fc.tuple(fc.constant(rows), fc.integer({ min: 0, max: rows.length - 1 }))),
        ([rows, draggedIndex]) => {
          const draggedId = rows[draggedIndex]!.id;
          const layout = computeReorderDragLayout(rows, draggedId, 0);
          expect(layout.targetIndex).toBe(draggedIndex);
          for (const row of rows) {
            expect(layout.offsets.get(row.id)).toBe(0);
          }
        },
      ),
    );
  });

  it('displaced rows never overlap each other or the landing slot, and match the committed order', () => {
    fc.assert(
      fc.property(scenarioArb, ({ rows, draggedIndex, pointerOffset }) => {
        const dragged = rows[draggedIndex]!;
        const layout = computeReorderDragLayout(rows, dragged.id, pointerOffset);

        expect(layout.targetIndex).toBeGreaterThanOrEqual(0);
        expect(layout.targetIndex).toBeLessThan(rows.length);

        // Dragged row stays vertically within the list bounds.
        const listTop = rows[0]!.top;
        const last = rows[rows.length - 1]!;
        const listBottom = last.top + last.height;
        const draggedOffset = layout.offsets.get(dragged.id) ?? 0;
        const draggedVisualTop = dragged.top + draggedOffset;
        expect(draggedVisualTop).toBeGreaterThanOrEqual(listTop);
        expect(draggedVisualTop + dragged.height).toBeLessThanOrEqual(listBottom);

        // Build the committed order by moving dragged from draggedIndex to targetIndex.
        const committed = rows.slice();
        const [moved] = committed.splice(draggedIndex, 1);
        committed.splice(layout.targetIndex, 0, moved!);

        // Pack committed order from listTop preserving original inter-slot gaps.
        const gaps = rows.slice(0, -1).map((r, i) => rows[i + 1]!.top - (r.top + r.height));
        const expectedTops = new Map<string, number>();
        let cursor = listTop;
        for (let k = 0; k < committed.length; k++) {
          const item = committed[k]!;
          expectedTops.set(item.id, cursor);
          cursor += item.height + (gaps[k] ?? 0);
        }

        // Every non-dragged row's shifted top matches its exact committed top.
        for (const row of rows) {
          if (row.id === dragged.id) continue;
          const offset = layout.offsets.get(row.id) ?? 0;
          expect(row.top + offset).toBe(expectedTops.get(row.id));
        }

        // All rows (non-dragged at their shifted positions, dragged at its landing slot) are non-overlapping in committed order.
        const boxes = committed.map(item => {
          const top = item.id === dragged.id
            ? expectedTops.get(item.id)!
            : item.top + (layout.offsets.get(item.id) ?? 0);
          return { id: item.id, top, bottom: top + item.height };
        });
        for (let k = 0; k + 1 < boxes.length; k++) {
          expect(boxes[k]!.bottom).toBeLessThanOrEqual(boxes[k + 1]!.top);
        }
      }),
    );
  });

  it('reaches both ends even when a tall row is dragged past a short row', () => {
    const rows: ReorderRowGeometry[] = [
      { id: 'tall', top: 0, height: 100 },
      { id: 'short', top: 100, height: 20 },
    ];
    // At offset 0 -> stays at 0
    expect(computeReorderDragLayout(rows, 'tall', 0).targetIndex).toBe(0);
    // Past midpoint of short row (10px) -> moves to 1, short row shifts up by -100
    const moved = computeReorderDragLayout(rows, 'tall', 11);
    expect(moved.targetIndex).toBe(1);
    expect(moved.offsets.get('short')).toBe(-100);
    expect(moved.offsets.get('tall')).toBe(11);
    // Clamped to bottom of list (120 - 100 = 20)
    const clamped = computeReorderDragLayout(rows, 'tall', 500);
    expect(clamped.targetIndex).toBe(1);
    expect(clamped.offsets.get('tall')).toBe(20);
  });

  it('handles unknown draggedId and empty lists safely', () => {
    expect(computeReorderDragLayout([], 'a', 10)).toEqual({
      targetIndex: -1,
      offsets: new Map(),
    });
    const rows: ReorderRowGeometry[] = [{ id: 'a', top: 0, height: 32 }];
    const unknown = computeReorderDragLayout(rows, 'missing', 10);
    expect(unknown.targetIndex).toBe(-1);
    expect(unknown.offsets.get('a')).toBe(0);
  });
});
