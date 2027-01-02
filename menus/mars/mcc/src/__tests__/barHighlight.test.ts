import fc from 'fast-check';
import { expect, it } from 'vitest';
import type { TimelineChunk, TimelinePaint } from '@ap/components';
import { matchHighlightChunks, paintHighlights } from '../barHighlight';

it('declares the MCC highlight palette variable', () => {
  const match = matchHighlightChunks([], () => false);
  const { paint } = paintHighlights({ palette: [], colorOf: new Map() }, [{ id: 'h1', label: 'Highlight', color: 1, off: false, match }], false);
  expect(paint.palette[0]).toMatchObject({ colorVariable: '--mcc-highlight-1', emphasis: true });
});

it('counts carried bars once and keeps their identity through out-of-order reads', () => {
  fc.assert(fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 30 }), { minLength: 2 }), ids => {
    const build = (key: string, from: number, carried: number, bars: number[]): TimelineChunk => ({
      key, from, to: from + 10, carried, start: Float64Array.from(bars), end: Float64Array.from(bars, bar => bar + 10),
      barId: index => String(bars[index]),
    });
    const first = build('first', 0, 0, ids.slice(0, 2)), second = build('second', 10, 1, ids.slice(0, 1));
    const colorOf = new Map([[first.key, Uint8Array.of(2, 1)], [second.key, Uint8Array.of(2)]]);
    const paint: TimelinePaint = { palette: [], colorOf };
    const match = matchHighlightChunks([second, first], (chunk, index) => chunk.barId(index) === String(ids[0]));
    const highlighted = paintHighlights(paint, [{ id: 'h1', label: 'Highlight', color: 1, off: false, match }], false);
    expect(match.bars.map(({ id }) => id)).toEqual([String(ids[0])]);
    expect(highlighted.paint.colorOf.get(first.key)).toEqual(Uint8Array.of(0, 1));
    expect(highlighted.paint.colorOf.get(second.key)).toEqual(Uint8Array.of(0));
    expect(highlighted.paint.palette[0]?.emphasis).toBe(true);
    expect(colorOf.get(first.key)).toEqual(Uint8Array.of(2, 1));
  }));
});

it('passes an own colour to the matching bar palette index', () => {
  const chunk: TimelineChunk = {
    key: 'own', from: 0, to: 10, carried: 0,
    start: Float64Array.of(1), end: Float64Array.of(9), barId: () => 'bar',
  };
  const match = matchHighlightChunks([chunk], () => true);
  const base = { palette: [], colorOf: new Map([[chunk.key, Uint8Array.of(0)]]) };
  const { paint } = paintHighlights(base, [{ id: 'own', label: 'Own', color: '#bd3469', off: false, match }], true);
  const index = paint.colorOf.get(chunk.key)?.[0] ?? 0;
  expect(paint.palette[index]).toMatchObject({ colorHex: '#bd3469', emphasis: true });
});
