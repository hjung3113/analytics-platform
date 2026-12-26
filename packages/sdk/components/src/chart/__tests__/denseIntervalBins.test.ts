import { describe, expect, it } from 'vitest';
import {
  computeDenseRow,
  denseBinWinner,
  formatDenseBinTooltip,
  formatUndeclaredStateNames,
  hitPaintedDenseRow,
  layoutDenseRow,
  paintDenseBins,
  prepareDenseRowPieces,
  type DenseRow,
} from '../denseIntervalBins';
import { recordingContext, type Op } from './laneTimelineLod.helpers';

type Seg = { start: number; end: number; state: number; depth?: number };

function prep(segs: Seg[]) {
  return prepareDenseRowPieces(
    segs.length,
    (i) => segs[i]!.start,
    (i) => segs[i]!.end,
    (i) => segs[i]!.state,
    (a, b) => (segs[a]!.depth ?? 0) - (segs[b]!.depth ?? 0) || a - b,
  );
}

/** The bin a pointer hits at an axis value of a row laid out 8 px per bin, as both charts read it. */
const binAt = (row: DenseRow, value: number) => {
  const x = (at: number) => (at - row.origin) * 8 / row.size;
  return hitPaintedDenseRow(layoutDenseRow(row, { y: 0, height: 20, left: -Infinity, right: Infinity, x }), x(value), 10);
};

describe('denseIntervalBins', () => {
  // Outcome #1: Median width >= 4 px -> null (drawn one by one).
  it('returns null when the median width of visible intervals is >= 4 px', () => {
    // plotWidth = 400, view = [0, 400] -> 1 unit = 1 px. Intervals of width 4 px -> median = 4 px.
    const segs: Seg[] = Array.from({ length: 20 }, (_, i) => ({ start: i * 10, end: i * 10 + 4, state: 0 }));
    expect(computeDenseRow(prep(segs), 1, [0, 400], 400, 0, [0, 400], 1)).toBeNull();
  });

  // Outcome #2 + fault check (median vs mean): 9 narrow (1 px) + 1 very wide (200 px) -> mean = 20.9 px >= 4 px, median = 1 px < 4 px.
  it('uses median width (not mean) so a single wide interval does not suppress binning', () => {
    const segs: Seg[] = [
      ...Array.from({ length: 9 }, (_, i) => ({ start: i * 2, end: i * 2 + 1, state: 0 })),
      { start: 100, end: 300, state: 1 },
    ];
    const row = computeDenseRow(prep(segs), 2, [0, 400], 400, 0, [0, 400], 1);
    expect(row).not.toBeNull();
    expect(row!.size).toBe(8);
  });

  // Outcome #3 + fault check (bins anchored to axis origin, not view[0]): panning at the same zoom keeps bins fixed.
  it('anchors bins to the axis origin so panning at the same zoom keeps bin colour and height unchanged', () => {
    // 1 unit = 1 px (plotWidth = 400, span = 400). Bin size = 8. Origin = 0.
    // Bin 5 is [40, 48): 5 units of state 0, 3 units of state 1.
    // Populate enough narrow intervals across [0, 500] so median < 4 px in both views.
    const segs: Seg[] = [];
    for (let x = 0; x < 500; x += 2) {
      if (x >= 40 && x < 48) continue;
      segs.push({ start: x, end: x + 1, state: 0 });
    }
    segs.push({ start: 40, end: 45, state: 0 }, { start: 45, end: 48, state: 1 });
    const pieces = prep(segs);

    const rowA = computeDenseRow(pieces, 2, [0, 400], 400, 0, [0, 500], 1)!;
    // Pan right by 3 units (not a multiple of bin size 8) at the exact same zoom.
    const rowB = computeDenseRow(pieces, 2, [3, 403], 400, 0, [0, 500], 1)!;

    const hitA = binAt(rowA, 42)!;
    const hitB = binAt(rowB, 42)!;
    expect(hitA.range).toEqual([40, 48]);
    expect(hitB.range).toEqual([40, 48]);
    expect(denseBinWinner(rowA, hitA.binIndex)).toEqual(denseBinWinner(rowB, hitB.binIndex));
    expect(hitA.count).toBe(hitB.count);
  });

  // Outcome #4: Two states with the same share -> earlier declared (smaller state index) wins.
  it('breaks equal-share ties in favour of the earlier declared state index', () => {
    const segs: Seg[] = [
      // Bin [0, 8): state 1 for [0, 4), state 0 for [4, 8) -> equal 50% share each.
      { start: 0, end: 4, state: 1 },
      { start: 4, end: 8, state: 0 },
      // Extra narrow intervals so median < 4 px.
      ...Array.from({ length: 10 }, (_, i) => ({ start: 20 + i * 2, end: 20 + i * 2 + 1, state: 1 })),
    ];
    const row = computeDenseRow(prep(segs), 2, [0, 400], 400, 0, [0, 400], 1)!;
    const hit = binAt(row, 2)!;
    const winner = denseBinWinner(row, hit.binIndex);
    expect(winner.bestState).toBe(0);
    expect(winner.bestShare).toBeCloseTo(0.5);
  });

  // Outcome #5: Part of a bin has no interval -> neutral track height equals covered share, hover includes uncovered %.
  it('reports covered and uncovered shares when part of a bin has no interval', () => {
    // Bin [0, 8): state 0 covers [0, 2) = 25%, state 1 covers [2, 4) = 25%, [4, 8) = 50% uncovered.
    const segs: Seg[] = [
      { start: 0, end: 2, state: 0 },
      { start: 2, end: 4, state: 1 },
      ...Array.from({ length: 10 }, (_, i) => ({ start: 20 + i * 2, end: 20 + i * 2 + 1, state: 0 })),
    ];
    const row = computeDenseRow(prep(segs), 2, [0, 400], 400, 0, [0, 400], 1)!;
    const hit = binAt(row, 1)!;
    expect(hit.coveredShare).toBeCloseTo(0.5);
    expect(hit.uncoveredShare).toBeCloseTo(0.5);
    const tipKo = formatDenseBinTooltip(row, hit, {
      laneName: 'Lane A',
      formatAxis: (v) => String(v),
      stateLabel: (s) => (s === 0 ? '공정' : '대기'),
      lang: 'ko',
    });
    expect(tipKo).toContain('구간 없음 50%');
    const tipEn = formatDenseBinTooltip(row, hit, {
      laneName: 'Lane A',
      formatAxis: (v) => String(v),
      stateLabel: (s) => (s === 0 ? 'Process' : 'Wait'),
      lang: 'en',
    });
    expect(tipEn).toContain('No interval 50%');
  });

  // Outcome #6 + fault check (front rule): overlapping intervals resolve by front priority so shares never exceed 100%.
  it('resolves overlapping intervals by front priority so total shares never exceed 100%', () => {
    // Bin [0, 8):
    // - state 0 at depth 0 covers [0, 8) (8 units)
    // - state 1 at depth 1 covers [0, 6) (6 units, in front of depth 0)
    // Exact visible ownership: state 1 owns [0, 6) = 75%, state 0 owns [6, 8) = 25%. Sum = 100%.
    const segs: Seg[] = [
      { start: 0, end: 8, state: 0, depth: 0 },
      { start: 0, end: 6, state: 1, depth: 1 },
      ...Array.from({ length: 20 }, (_, i) => ({ start: 20 + i * 2, end: 20 + i * 2 + 1, state: 0, depth: 0 })),
    ];
    const row = computeDenseRow(prep(segs), 2, [0, 400], 400, 0, [0, 400], 1)!;
    const hit = binAt(row, 3)!;
    const s0 = row.shares[hit.binIndex * 2]!;
    const s1 = row.shares[hit.binIndex * 2 + 1]!;
    expect(s1).toBeCloseTo(0.75);
    expect(s0).toBeCloseTo(0.25);
    expect(s0 + s1).toBeLessThanOrEqual(1 + 1e-9);
    expect(denseBinWinner(row, hit.binIndex).bestState).toBe(1);
    expect(hit.count).toBe(2);
  });

  // Outcome #7 + fault check (zero-length intervals & zero-length-only bin):
  it('excludes zero-length intervals from median, draws 2 px neutral track for zero-length-only bins, and leaves zero-only rows unbinned', () => {
    // Row with ONLY zero-length intervals -> null (drawn as today).
    const onlyZero: Seg[] = Array.from({ length: 20 }, (_, i) => ({ start: i * 2, end: i * 2, state: 0 }));
    expect(computeDenseRow(prep(onlyZero), 1, [0, 400], 400, 0, [0, 400], 1)).toBeNull();

    // Row with positive narrow intervals plus a bin [80, 88) holding ONLY two zero-length intervals.
    const mixed: Seg[] = [
      ...Array.from({ length: 10 }, (_, i) => ({ start: i * 2, end: i * 2 + 1, state: 0 })),
      { start: 82, end: 82, state: 0 },
      { start: 84, end: 84, state: 0 },
    ];
    const row = computeDenseRow(prep(mixed), 1, [0, 400], 400, 0, [0, 400], 1)!;
    const zeroHit = binAt(row, 83)!;
    expect(zeroHit.count).toBe(2);
    expect(zeroHit.coveredShare).toBe(0);

    const log: Op[] = [];
    paintDenseBins(recordingContext(log), layoutDenseRow(row, { y: 2, height: 20, left: 0, right: 400, x: (v) => v }), ['#111'], '#ccc');
    const zeroBinRects = log.filter((op) => op[0] === 'fillRect' && op[1] === 80);
    expect(zeroBinRects).toHaveLength(1);
    // y = bottom - 2 = 20, height = 2 px neutral track.
    expect(zeroBinRects[0]).toEqual(['fillRect', 80, 20, 8, 2]);
  });

  // Outcome #8 + fault check (smallest possible view):
  it('returns null when the view is already at the smallest possible span', () => {
    const segs: Seg[] = Array.from({ length: 20 }, (_, i) => ({ start: i * 0.001, end: i * 0.001 + 0.0005, state: 0 }));
    // domain span = 100, minSpan = 1, current view = [0, 1] -> already smallest possible!
    expect(computeDenseRow(prep(segs), 1, [0, 1], 400, 0, [0, 100], 1)).toBeNull();
  });

  // Outcome #14: sub-1% share wording and ko/en formatting.
  it('formats sub-1% shares as "1% 미만" (ko) and "<1%" (en) with count and zoom hint', () => {
    // Bin [0, 8): state 0 covers [0, 7.95) (~99.4%), state 1 covers [7.95, 8) (~0.625% < 1%).
    const segs: Seg[] = [
      { start: 0, end: 7.95, state: 0 },
      { start: 7.95, end: 8, state: 1 },
      ...Array.from({ length: 10 }, (_, i) => ({ start: 20 + i * 2, end: 20 + i * 2 + 1, state: 0 })),
    ];
    const row = computeDenseRow(prep(segs), 2, [0, 400], 400, 0, [0, 400], 1)!;
    const hit = binAt(row, 4)!;

    const ko = formatDenseBinTooltip(row, hit, {
      laneName: 'L1',
      formatAxis: (v) => `${v}`,
      stateLabel: (s) => (s === 0 ? '활성' : '대기'),
      lang: 'ko',
    });
    expect(ko).toBe('L1 · 0–8\n구간 2개\n활성 99% · 대기 1% 미만\n확대하면 하나씩 보임');

    const en = formatDenseBinTooltip(row, hit, {
      laneName: 'L1',
      formatAxis: (v) => `${v}`,
      stateLabel: (s) => (s === 0 ? 'Active' : 'Wait'),
      lang: 'en',
    });
    expect(en).toBe('L1 · 0–8\n2 intervals\nActive 99% · Wait <1%\nZoom in to see individually');
  });

  // Outcome #15: range-loaded track where clip cuts a bin -> uses known length inside clip.
  it('normalizes a bin cut by the known clip range using its known length', () => {
    // Bin [0, 8) cut by clip = [4, 400]: known part is [4, 8) (length 4).
    // State 0 covers [4, 6) -> 50% of known length (not 25% of 8).
    const segs: Seg[] = [
      { start: 4, end: 6, state: 0 },
      ...Array.from({ length: 10 }, (_, i) => ({ start: 20 + i * 2, end: 20 + i * 2 + 1, state: 0 })),
    ];
    const row = computeDenseRow(prep(segs), 1, [4, 404], 400, 0, [4, 404], 1)!;
    const hit = binAt(row, 5)!;
    expect(hit.range).toEqual([4, 8]);
    expect(hit.coveredShare).toBeCloseTo(0.5);
    expect(hit.uncoveredShare).toBeCloseTo(0.5);
  });

  // Outcome #20 / Declaration: undeclared colour state name formatting (0, 1, 2, 3+ names).
  it('formats undeclared colour-state names for 0, 1, 2, and 3+ texts in ko and en', () => {
    expect(formatUndeclaredStateNames([], 'ko')).toBe('상태');
    expect(formatUndeclaredStateNames([], 'en')).toBe('State');
    expect(formatUndeclaredStateNames(['A'], 'ko')).toBe('A');
    expect(formatUndeclaredStateNames(['A', 'B'], 'ko')).toBe('A, B');
    expect(formatUndeclaredStateNames(['A', 'B', 'C'], 'ko')).toBe('A, B 외 1');
    expect(formatUndeclaredStateNames(['A', 'B', 'C', 'D'], 'en')).toBe('A, B +2');
  });

  // F3: Bin with intervals whose covered height snaps to less than 2 px paints at least a 2 px neutral track.
  it('paints at least a 2 px neutral track when covered height snaps to less than 2 px (F3)', () => {
    // Bin [80, 88) has a 0.1-unit interval -> coveredShare = 0.0125 -> 0.0125 * 20 = 0.25 px (< 2 px).
    const segs: Seg[] = [
      ...Array.from({ length: 10 }, (_, i) => ({ start: i * 2, end: i * 2 + 1, state: 0 })),
      { start: 80, end: 80.1, state: 0 },
    ];
    const row = computeDenseRow(prep(segs), 1, [0, 400], 400, 0, [0, 400], 1)!;
    const log: Op[] = [];
    paintDenseBins(recordingContext(log), layoutDenseRow(row, { y: 2, height: 20, left: 0, right: 400, x: (v) => v }), ['#111'], '#ccc');
    const binRects = log.filter((op) => op[0] === 'fillRect' && op[1] === 80);
    expect(binRects.length).toBeGreaterThanOrEqual(1);
    const trackRect = binRects[0]!;
    expect(trackRect[4]).toBeGreaterThanOrEqual(2);
    expect(trackRect[2]).toBe(20);
  });

  // F1 & F2: Painted row hit testing (row band + 1 px seam, row gap misses, 0 px snapped column not painted & not a target).
  it('hits anywhere in the painted row band including the 1 px right seam, misses the row gap, and omits 0 px snapped columns (F1, F2)', () => {
    // 1 unit = 1 px (plotWidth = 240, view = [0, 240], bin size = 8).
    // Two adjacent populated bins: [0, 8) and [8, 16), plus extra narrow intervals for median < 4 px.
    const segs: Seg[] = [
      { start: 0, end: 2, state: 0 },
      { start: 8, end: 10, state: 1 },
      ...Array.from({ length: 10 }, (_, i) => ({ start: 40 + i * 2, end: 40 + i * 2 + 1, state: 0 })),
    ];
    const row = computeDenseRow(prep(segs), 2, [0, 240], 240, 0, [0, 240], 1)!;
    const painted = layoutDenseRow(row, { y: 2, height: 20, left: 0, right: 240, x: (v) => v });

    // Bin 0 is painted at [0, 7] (1 px seam before bin 1 at [8, 16]), hitRight = 8.
    expect(painted.bins[0]!.x).toBe(0);
    expect(painted.bins[0]!.width).toBe(7);
    expect(painted.bins[0]!.hitRight).toBe(8);
    // Seam at x = 7.5 belongs to bin 0; anywhere vertically in band [2, 22] (even y = 2 above the 25% bar) hits bin 0.
    expect(hitPaintedDenseRow(painted, 7.5, 2)?.range).toEqual([0, 8]);
    // Gap above/below band misses.
    expect(hitPaintedDenseRow(painted, 4, 1.5)).toBeNull();
    expect(hitPaintedDenseRow(painted, 4, 22.5)).toBeNull();
    // x = 8 belongs to bin 1.
    expect(hitPaintedDenseRow(painted, 8, 10)?.range).toEqual([8, 16]);

    // F2: Edge sliver bin [0, 8) with view = [7.6, 247.6] -> edge(0) = 0, edge(1) = round(0.4) = 0 -> 0 px wide.
    const rowSliver = computeDenseRow(prep(segs), 2, [7.6, 247.6], 240, 0, [0, 300], 1, 300)!;
    const paintedSliver = layoutDenseRow(rowSliver, {
      y: 2,
      height: 20,
      left: 0,
      right: 240,
      x: (v) => v - 7.6,
    });
    const log: Op[] = [];
    paintDenseBins(recordingContext(log), paintedSliver, ['#111', '#222'], '#ccc');
    // Bin 0 ([0, 8)) was 0 px wide after snapping -> not painted and not a hit target.
    expect(paintedSliver.bins.some((b) => b.range[0] === 0 && b.range[1] === 8)).toBe(false);
    expect(hitPaintedDenseRow(paintedSliver, 0, 10)?.range).toEqual([8, 16]);
    expect(log.filter((op) => op[0] === 'fillRect' && op[3] === 0)).toHaveLength(0);
  });

  // C5: Zero-length interval on a bin edge stays in its fixed axis bin across same-scale pan;
  // zero-length at domainEnd (which is a bin edge) belongs to the bin before it;
  // positive interval clipped to a point does not count; bin wholly outside clip holds nothing.
  it('keeps a zero-length interval on a bin edge in its fixed axis bin across same-scale pan and ignores positive intervals clipped to a point (C5)', () => {
    // Domain [0, 300], plotWidth = 240, span = 240 -> 1 unit = 1 px, bin size = 8.
    // Zero-length interval at 240 (a bin edge inside domain [0, 300]) belongs to [240, 248), NEVER [232, 240).
    const segs: Seg[] = [
      { start: 20, end: 22, state: 0 },
      { start: 30, end: 32, state: 0 },
      { start: 240, end: 240, state: 0 },
    ];
    const pieces = prep(segs);
    const rowBeforePan = computeDenseRow(pieces, 1, [0, 240], 240, 0, [0, 300], 1, 300)!;
    expect(binAt(rowBeforePan, 236)).toBeNull();
    const rowAfterPan = computeDenseRow(pieces, 1, [10, 250], 240, 0, [0, 300], 1, 300)!;
    expect(binAt(rowAfterPan, 236)).toBeNull();
    const hitAfterPan = binAt(rowAfterPan, 242)!;
    expect(hitAfterPan).not.toBeNull();
    expect(hitAfterPan.range).toEqual([240, 248]);
    expect(hitAfterPan.count).toBe(1);

    // Zero-length interval at domainEnd = 240 (a bin edge): belongs to [232, 240) regardless of view.
    const rowAtDomainEnd = computeDenseRow(pieces, 1, [0, 240], 240, 0, [0, 240], 1, 240)!;
    const hitDomainEnd = binAt(rowAtDomainEnd, 236)!;
    expect(hitDomainEnd).not.toBeNull();
    expect(hitDomainEnd.range).toEqual([232, 240]);
    expect(hitDomainEnd.count).toBe(1);

    // Positive interval [2, 4] clipped by known range [4, 244] has zero-length overlap -> must not count in [4, 8).
    const clippedSegs: Seg[] = [
      { start: 2, end: 4, state: 0 },
      { start: 12, end: 14, state: 0 },
      { start: 16, end: 18, state: 0 },
    ];
    const rowClipped = computeDenseRow(prep(clippedSegs), 1, [4, 244], 240, 0, [4, 244], 1, 300)!;
    expect(binAt(rowClipped, 5)).toBeNull();

    // Bin wholly outside clip [16, 240] holds nothing and is not drawn.
    const rowOutside = computeDenseRow(prep(clippedSegs), 1, [0, 240], 240, 0, [16, 240], 1, 300)!;
    expect(binAt(rowOutside, 13)).toBeNull();
    expect(binAt(rowOutside, 17)?.count).toBe(1);
  });

  // C1 (G5): Partly visible bottom row omits a bin whose entire track lies outside the viewport, while keeping visible bins hittable in the band.
  it('omits bins whose track lies wholly outside the vertical viewport while keeping visible bins hittable (C1)', () => {
    // 240 px plot, 240-unit view -> 1 unit = 1 px, bin size = 8.
    // Row band starts at y = 25.2, height = 21.6 (bottom = 46.8), viewport is [0, 34].
    // Bin [0, 8) has 25% coverage ([0, 2]) -> trackTop = 41.5 >= 34 (wholly below viewport).
    // Bin [8, 16) has 100% coverage ([8, 16]) -> trackTop = 25 < 34 (intersects viewport).
    const segs: Seg[] = [
      { start: 0, end: 2, state: 0 },
      { start: 8, end: 16, state: 0 },
      { start: 20, end: 22, state: 0 },
      { start: 30, end: 32, state: 0 },
    ];
    const row = computeDenseRow(prep(segs), 1, [0, 240], 240, 0, [0, 240], 1)!;
    const painted = layoutDenseRow(row, { y: 25.2, height: 21.6, left: 0, right: 240, top: 0, bottom: 34, x: (v) => v });
    expect(painted.bins.some((b) => b.range[0] === 0 && b.range[1] === 8)).toBe(false);
    expect(hitPaintedDenseRow(painted, 2, 30)).toBeNull();
    expect(hitPaintedDenseRow(painted, 10, 30)?.range).toEqual([8, 16]);
  });

  // C2 (G6): Declared partialGaps are neither covered nor uncovered; overlapping gaps count once; intervals inside gaps stay <= 100%.
  it('excludes declared partialGaps from uncovered shares, deduplicates overlaps, and caps shares when intervals lie inside a gap (C2)', () => {
    // Bin [0, 8): gaps [0, 4] and [2, 4] overlap -> [0, 4] (len 4); intervals [4, 6] + [6, 8] -> 100% known & covered, range stays [0, 8].
    // Bin [16, 24): wholly inside gap [16, 24] with no interval -> empty.
    // Bin [24, 32): wholly inside gap [24, 32] with interval [26, 28] -> 100% covered (not >100%), 0% uncovered.
    const segs: Seg[] = [
      { start: 4, end: 6, state: 0 },
      { start: 6, end: 8, state: 0 },
      { start: 26, end: 28, state: 1 },
      ...Array.from({ length: 10 }, (_, i) => ({ start: 40 + i * 2, end: 40 + i * 2 + 1, state: 0 })),
    ];
    const gaps = [
      { orderStart: 0, orderEnd: 4 },
      { orderStart: 2, orderEnd: 4 },
      { orderStart: 16, orderEnd: 32 },
    ];
    const row = computeDenseRow(prep(segs), 2, [0, 240], 240, 0, [0, 240], 1, 240, gaps)!;
    const bin0 = binAt(row, 2)!;
    expect(bin0.range).toEqual([0, 8]);
    expect(bin0.coveredShare).toBeCloseTo(1);
    expect(bin0.uncoveredShare).toBeCloseTo(0);

    expect(binAt(row, 18)).toBeNull();

    const binGapInterval = binAt(row, 27)!;
    expect(binGapInterval.range).toEqual([24, 32]);
    expect(binGapInterval.coveredShare).toBeCloseTo(1);
    expect(binGapInterval.uncoveredShare).toBeCloseTo(0);
    expect(row.shares[binGapInterval.binIndex * 2 + 1]).toBeLessThanOrEqual(1 + 1e-9);
  });
});
