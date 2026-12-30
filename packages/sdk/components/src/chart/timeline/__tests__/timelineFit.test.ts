import { expect, it } from 'vitest';
import { fitBar, fitRange } from '../timelineFit';
import { layoutTimeline } from '../timelineLayout';
import type { TimelineChunk } from '../../timelineTypes';

const chunk: TimelineChunk = {
  key: 'c', from: 0, to: 10000, carried: 0,
  start: Float64Array.of(1000, 2000), end: Float64Array.of(1100, 2100),
  barId: i => String(i),
};
const layout = layoutTimeline({ revision: 'test', domain: [0, 10000], chunks: [chunk] }, {
  rows: ['a', 'b', 'c', 'd'].map(id => ({ id, label: id })),
  placements: new Map([['c', { bar: Uint32Array.of(0, 1), row: Uint32Array.of(1, 3) }]]),
});

it('fits the rows from first to last match, keeping the intervening row', () => {
  expect(fitRange([1000, 2100], layout, 120, 24)).toEqual({ time: [945, 2155], rowHeight: 40, topRowId: 'b' });
});

it('keeps row height and scroll when rows already exceed the fit or there are no matches', () => {
  expect(fitRange([1000, 2100], layout, 60, 24)).toEqual({ time: [945, 2155] });
  expect(fitRange([3000, 4000], layout, 120, 24)).toEqual({ time: [2950, 4050] });
});

it('fits a bar to at least a second and respects a larger zoom floor', () => {
  const place = { chunk, bar: 0, row: 1 };
  expect(fitBar(place, undefined)).toEqual([550, 1550]);
  expect(fitBar(place, 2000)).toEqual([50, 2050]);
});
