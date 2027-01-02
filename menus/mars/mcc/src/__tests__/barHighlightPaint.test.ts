import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { TimelineChunk, TimelinePaint } from '@ap/components';
import { matchHighlightChunks, paintHighlights, type PaintHighlightLine } from '../barHighlight';
import { highlightColorHex } from '../highlightColors';
import type { HighlightColor } from '../highlightList';

describe('matchHighlightChunks and paintHighlights', () => {
  it('paints each bar with uppermost matching on-line, else grey/base, and matches plain count & covered with carried bars', () => {
    const barArb = fc.record({
      id: fc.integer({ min: 0, max: 40 }),
      start: fc.integer({ min: 0, max: 29 }),
      span: fc.integer({ min: 1, max: 25 }),
      baseColor: fc.integer({ min: 0, max: 2 }),
      tags: fc.uniqueArray(fc.integer({ min: 0, max: 5 }), { minLength: 0, maxLength: 6 }),
    });

    const lineArb = fc.record({
      id: fc.string({ minLength: 1, maxLength: 6 }),
      label: fc.string({ minLength: 1, maxLength: 8 }),
      color: fc.constantFrom<HighlightColor>(1, 2, 3, 4, 5),
      off: fc.boolean(),
      tag: fc.integer({ min: 0, max: 5 }),
    });

    fc.assert(fc.property(
      fc.uniqueArray(barArb, { selector: b => b.id, minLength: 0, maxLength: 25 }),
      fc.uniqueArray(lineArb, { selector: l => l.id, minLength: 0, maxLength: 6 }),
      fc.boolean(),
      fc.boolean(),
      (rawBars, rawLines, grey, reverseChunks) => {
        const bars = [...rawBars].sort((a, b) => a.start - b.start || a.id - b.id);
        const byId = new Map(bars.map(b => [String(b.id), b]));

        // Split into 3 windows [0, 10), [10, 20), [20, 30) with carried bars
        const windows: [number, number][] = [[0, 10], [10, 20], [20, 30]];
        const chunks: TimelineChunk[] = [];
        const baseColorOf = new Map<string, Uint8Array>();

        for (let w = 0; w < windows.length; w++) {
          const [from, to] = windows[w]!;
          const inWindow = bars.filter(b => b.start < to && b.start + b.span >= from);
          const carried = inWindow.filter(b => b.start < from).length;
          const key = `c${w}`;
          chunks.push({
            key,
            from,
            to,
            carried,
            start: Float64Array.from(inWindow, b => b.start),
            end: Float64Array.from(inWindow, b => b.start + b.span),
            barId: i => String(inWindow[i]!.id),
          });
          baseColorOf.set(key, Uint8Array.from(inWindow, b => b.baseColor));
        }

        const orderedChunks = reverseChunks ? [...chunks].reverse() : chunks;
        const baseSnapshots = new Map([...baseColorOf].map(([k, v]) => [k, v.slice()]));
        const base: TimelinePaint = {
          palette: [
            { label: 'M0', colorToken: 'chart-series-1', emphasis: false },
            { label: 'M1', colorToken: 'chart-series-2', emphasis: false },
            { label: 'M2', colorToken: 'chart-series-3', emphasis: false },
          ],
          colorOf: baseColorOf,
        };

        const matchCalls = new Map<string, number>();
        const paintLines: PaintHighlightLine[] = rawLines.map(line => {
          const match = matchHighlightChunks(orderedChunks, (chunk, i) => {
            matchCalls.set(line.id, (matchCalls.get(line.id) ?? 0) + 1);
            return byId.get(chunk.barId(i))!.tags.includes(line.tag);
          });
          return { id: line.id, label: line.label, color: line.color, off: line.off, match };
        });

        const callsAfterMatch = new Map(matchCalls);
        const result = paintHighlights(base, paintLines, grey, 'Other');

        // Reusing matches never invokes match callbacks again
        expect(matchCalls).toEqual(callsAfterMatch);
        // Input arrays were never mutated
        for (const [k, snap] of baseSnapshots) {
          expect(baseColorOf.get(k)).toEqual(snap);
        }

        // Check palette structure
        const active = rawLines.filter(l => !l.off);
        const basePrefixCount = grey ? 1 : base.palette.length;
        expect(result.paint.palette).toHaveLength(basePrefixCount + active.length);
        if (grey) {
          expect(result.paint.palette[0]).toEqual({
            label: 'Other',
            colorToken: 'chart-remainder',
            emphasis: false,
          });
        } else {
          expect(result.paint.palette.slice(0, base.palette.length)).toEqual(base.palette);
        }
        // Active lines appear from lowest to uppermost
        for (let k = 0; k < active.length; k++) {
          const line = active[k]!;
          const paletteIdx = basePrefixCount + (active.length - 1 - k);
          expect(result.paint.palette[paletteIdx]).toEqual({
            label: line.label,
            colorToken: 'chart-remainder',
            colorHex: highlightColorHex(line.color),
            emphasis: true,
          });
        }

        // Check every bar in every chunk
        for (const chunk of orderedChunks) {
          const painted = result.paint.colorOf.get(chunk.key)!;
          const original = baseSnapshots.get(chunk.key)!;
          for (let i = 0; i < chunk.start.length; i++) {
            const bar = byId.get(chunk.barId(i))!;
            const winnerIdx = active.findIndex(line => bar.tags.includes(line.tag));
            const expected = winnerIdx >= 0
              ? basePrefixCount + (active.length - 1 - winnerIdx)
              : grey ? 0 : original[i]!;
            expect(painted[i]).toBe(expected);
          }
        }

        // Slow plain calculation for count, covered, coveredBy (unique bars across chunks)
        const presentBars = [...new Set(orderedChunks.flatMap(c => Array.from({ length: c.start.length }, (_, i) => c.barId(i))))]
          .map(id => byId.get(id)!);
        expect(result.lines).toHaveLength(rawLines.length);
        for (let li = 0; li < rawLines.length; li++) {
          const line = rawLines[li]!;
          const matchingBars = presentBars.filter(b => b.tags.includes(line.tag));
          const summary = result.lines[li]!;
          expect(summary.id).toBe(line.id);
          expect(summary.count).toBe(matchingBars.length);

          if (line.off) {
            expect(summary.covered).toBe(0);
            expect(summary.coveredBy).toBeUndefined();
          } else {
            let expectedCovered = 0;
            const coverers = new Set<string>();
            for (const bar of matchingBars) {
              const upper = rawLines.slice(0, li).find(u => !u.off && bar.tags.includes(u.tag));
              if (upper) {
                expectedCovered++;
                coverers.add(upper.id);
              }
            }
            expect(summary.covered).toBe(expectedCovered);
            expect(summary.coveredBy).toBe(coverers.size === 1 ? [...coverers][0] : undefined);
          }
        }
      },
    ), { numRuns: 80 });
  });

  it('leaves the palette index of every non-matching bar unchanged when adding a line with grey off', () => {
    const chunk: TimelineChunk = {
      key: 'c0', from: 0, to: 100, carried: 0,
      start: Float64Array.of(0, 10, 20, 30, 40),
      end: Float64Array.of(5, 15, 25, 35, 45),
      barId: i => `b${i}`,
    };
    const original = Uint8Array.of(0, 2, 1, 2, 0);
    const base: TimelinePaint = {
      palette: [
        { label: 'M0', colorToken: 'chart-series-1', emphasis: false },
        { label: 'M1', colorToken: 'chart-series-2', emphasis: false },
        { label: 'M2', colorToken: 'chart-series-3', emphasis: false },
      ],
      colorOf: new Map([['c0', original]]),
    };
    const match1 = matchHighlightChunks([chunk], (_c, i) => i === 1 || i === 3);
    const match2 = matchHighlightChunks([chunk], (_c, i) => i === 3);

    const oneLine = paintHighlights(base, [
      { id: 'l1', label: 'L1', color: 1, off: false, match: match1 },
    ], false);
    const twoLines = paintHighlights(base, [
      { id: 'l2', label: 'L2', color: 2, off: false, match: match2 },
      { id: 'l1', label: 'L1', color: 1, off: false, match: match1 },
    ], false);

    // Non-matching bars (0, 2, 4) keep their exact base numbers in both paints
    for (const idx of [0, 2, 4]) {
      expect(oneLine.paint.colorOf.get('c0')![idx]).toBe(original[idx]);
      expect(twoLines.paint.colorOf.get('c0')![idx]).toBe(original[idx]);
    }
    // Base array untouched
    expect(original).toEqual(Uint8Array.of(0, 2, 1, 2, 0));
  });

  it('C10: keeps the same tie order for equal-start bars when a later chunk triggers sorting', () => {
    const chunk1: TimelineChunk = {
      key: 'c1', from: 0, to: 100, carried: 0,
      start: Float64Array.of(10, 10),
      end: Float64Array.of(20, 20),
      barId: i => (i === 0 ? 'B' : 'a'),
    };
    const chunk2: TimelineChunk = {
      key: 'c2', from: 100, to: 200, carried: 0,
      start: Float64Array.of(110, 110),
      end: Float64Array.of(120, 120),
      barId: i => (i === 0 ? 'z' : 'Z'),
    };
    const before = matchHighlightChunks([chunk1], () => true);
    const after = matchHighlightChunks([chunk1, chunk2], () => true);
    expect(after.bars.slice(0, 2).map(b => b.id)).toEqual(before.bars.map(b => b.id));
  });

  it('C10: counts a carried bar as covered even when the upper line only matches its later chunk copy', () => {
    const chunk1: TimelineChunk = {
      key: 'c1', from: 0, to: 100, carried: 0,
      start: Float64Array.of(90),
      end: Float64Array.of(110),
      barId: () => 'carried-1',
    };
    const chunk2: TimelineChunk = {
      key: 'c2', from: 100, to: 200, carried: 1,
      start: Float64Array.of(90),
      end: Float64Array.of(110),
      barId: () => 'carried-1',
    };
    const base: TimelinePaint = {
      palette: [{ label: 'Base', colorToken: 'chart-series-1', emphasis: false }],
      colorOf: new Map([
        ['c1', Uint8Array.of(0)],
        ['c2', Uint8Array.of(0)],
      ]),
    };
    const upperMatch = matchHighlightChunks([chunk1, chunk2], c => c.key === 'c2');
    const lowerMatch = matchHighlightChunks([chunk1, chunk2], () => true);
    const result = paintHighlights(base, [
      { id: 'upper', label: 'Upper', color: 2, off: false, match: upperMatch },
      { id: 'lower', label: 'Lower', color: 1, off: false, match: lowerMatch },
    ], false);
    const lowerSummary = result.lines.find(l => l.id === 'lower');
    expect(lowerSummary).toEqual({ id: 'lower', count: 1, covered: 1, coveredBy: 'upper' });
  });
});
