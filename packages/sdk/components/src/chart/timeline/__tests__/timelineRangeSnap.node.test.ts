import { describe, expect, it } from 'vitest';
import { altKeyTransition, isPlainAlt, placeSnapTags, resolveSnapDraft, type PlacedSnapTag } from '../timelineRangeSnap';

function overlaps(a: PlacedSnapTag, b: PlacedSnapTag) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

describe('timelineRangeSnap helpers', () => {
  it('distinguishes plain Alt from AltGraph on modifier and key events', () => {
    expect(isPlainAlt({ altKey: true })).toBe(true);
    expect(isPlainAlt({ altKey: false })).toBe(false);
    expect(isPlainAlt({ altKey: true, getModifierState: k => k === 'AltGraph' })).toBe(false);

    const altDown = { type: 'keydown', key: 'Alt', altKey: true, getModifierState: () => false } as unknown as KeyboardEvent;
    const altUp = { type: 'keyup', key: 'Alt', altKey: false, getModifierState: () => false } as unknown as KeyboardEvent;
    const altUpOtherHeld = { type: 'keyup', key: 'Alt', altKey: true, getModifierState: () => false } as unknown as KeyboardEvent;
    const altGrDown = { type: 'keydown', key: 'AltGraph', altKey: false, getModifierState: (k: string) => k === 'AltGraph' } as unknown as KeyboardEvent;
    const altGrWithAlt = { type: 'keydown', key: 'Alt', altKey: true, getModifierState: (k: string) => k === 'AltGraph' } as unknown as KeyboardEvent;

    expect(altKeyTransition(altDown)).toBe(true);
    expect(altKeyTransition(altUp)).toBe(false);
    expect(altKeyTransition(altUpOtherHeld)).toBe(true);
    expect(altKeyTransition(altGrDown)).toBeUndefined();
    expect(altKeyTransition(altGrWithAlt)).toBeUndefined();
  });

  it('drops moving mark first and anchor mark second when both ends would be equal', () => {
    const anchor = { rawTime: 35_000, time: 40_000, mark: 'anchor' };
    // Moving snaps to same 40_000, raw is 45_000 -> moving lets go, anchor keeps mark.
    expect(resolveSnapDraft(anchor, { rawTime: 45_000, hit: { time: 40_000, mark: 'moving' } })).toEqual({
      range: [40_000, 45_000],
      marks: ['anchor', null],
    });
    // Moving raw is also 40_000 -> both let go, neither has a mark.
    expect(resolveSnapDraft(anchor, { rawTime: 40_000, hit: { time: 40_000, mark: 'moving' } })).toEqual({
      range: [35_000, 40_000],
      marks: [null, null],
    });
    // C2: every proposed endpoint coincides -> no draft (null).
    const exactAnchor = { rawTime: 150_000, time: 150_000, mark: 'anchor' };
    expect(resolveSnapDraft(exactAnchor, { rawTime: 150_000, hit: { time: 150_000, mark: 'moving' } })).toBeNull();
  });

  it('places two tags without overlap: side-by-side at borders, above/below in middle row, one line each at first/last row', () => {
    // Wide plot, right border: fits side by side.
    const rightBorder = placeSnapTags(
      [
        { box: { x: 597, y: 40, width: 2, height: 20 }, edge: 'start', edgeX: 597, text: '시작', w: 24, h: 16 },
        { box: { x: 597, y: 40, width: 2, height: 20 }, edge: 'end', edgeX: 599, text: '끝', w: 16, h: 16 },
      ],
      176, 600, 172, 2,
    );
    expect(overlaps(rightBorder[0]!, rightBorder[1]!)).toBe(false);
    expect(rightBorder[0]!.x).toBeGreaterThanOrEqual(177);
    expect(rightBorder[1]!.x + rightBorder[1]!.w).toBeLessThanOrEqual(599);

    // Narrow plot (innerW = 30 < 24 + 2 + 16), middle row -> one above, one below.
    const middleNarrow = placeSnapTags(
      [
        { box: { x: 180, y: 60, width: 10, height: 20 }, edge: 'start', edgeX: 180, text: '시작', w: 24, h: 16 },
        { box: { x: 180, y: 60, width: 10, height: 20 }, edge: 'end', edgeX: 190, text: '끝', w: 16, h: 16 },
      ],
      176, 208, 172, 2,
    );
    expect(overlaps(middleNarrow[0]!, middleNarrow[1]!)).toBe(false);
    expect(middleNarrow[0]!.y + middleNarrow[0]!.h).toBeLessThanOrEqual(60);
    expect(middleNarrow[1]!.y).toBeGreaterThanOrEqual(80);

    // Narrow plot, first row (y = 4) -> one line each below the bar.
    const firstRow = placeSnapTags(
      [
        { box: { x: 180, y: 4, width: 10, height: 20 }, edge: 'start', edgeX: 180, text: '시작', w: 24, h: 16 },
        { box: { x: 180, y: 4, width: 10, height: 20 }, edge: 'end', edgeX: 190, text: '끝', w: 16, h: 16 },
      ],
      176, 208, 172, 2,
    );
    expect(overlaps(firstRow[0]!, firstRow[1]!)).toBe(false);
    expect(firstRow[0]!.y).toBeGreaterThanOrEqual(1);
    expect(firstRow[1]!.y).toBeGreaterThanOrEqual(firstRow[0]!.y + firstRow[0]!.h);
    expect(firstRow[1]!.y + firstRow[1]!.h).toBeLessThanOrEqual(171);

    // Narrow plot, last row (y = 148, bottom = 168) -> one line each above the bar.
    const lastRow = placeSnapTags(
      [
        { box: { x: 180, y: 148, width: 10, height: 20 }, edge: 'start', edgeX: 180, text: '시작', w: 24, h: 16 },
        { box: { x: 180, y: 148, width: 10, height: 20 }, edge: 'end', edgeX: 190, text: '끝', w: 16, h: 16 },
      ],
      176, 208, 172, 2,
    );
    expect(overlaps(lastRow[0]!, lastRow[1]!)).toBe(false);
    expect(lastRow[0]!.y).toBeGreaterThanOrEqual(1);
    expect(lastRow[1]!.y).toBeGreaterThanOrEqual(lastRow[0]!.y + lastRow[0]!.h);
    expect(lastRow[1]!.y + lastRow[1]!.h).toBeLessThanOrEqual(148);
  });
});
