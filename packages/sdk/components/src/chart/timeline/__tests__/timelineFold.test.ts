import { describe, expect, it } from 'vitest';
import { foldEmptyTimes, foldPlacements, foldRows, groupRuns, type RowFold } from '../timelineFold';
import { barsIn, layoutTimeline } from '../timelineLayout';
import { bandsOf, barAt, barBox, drawStrip, rowBars, type StripFrame } from '../timelineStrip';
import { TIMELINE_NO_ROW, type TimelineChunk, type TimelineData, type TimelinePaint, type TimelinePlacement, type TimelineRows } from '../../timelineTypes';

const row = (id: string, group?: string) => ({ id, label: id.toUpperCase(), ...(group && { group }) });
const rows = [row('vtm1'), row('pm1', 'pm'), row('pm2', 'pm'), row('ll1', 'll'), row('ll2', 'll')], groups = [{ id: 'll', label: 'LL' }, { id: 'pm', label: 'PM' }, { id: 'none', label: 'None' }];
const fold = (...folded: string[]): RowFold => foldRows(rows, groupRuns(rows, groups) ?? [], new Set(folded));
const ids = ({ rows: all }: RowFold) => all.map(({ id }) => id);
const list = (...pairs: [bar: number, row: number][]): TimelinePlacement => ({ bar: Uint32Array.from(pairs, p => p[0]), row: Uint32Array.from(pairs, p => p[1]) });
const placed = (by: RowFold, placement: TimelinePlacement) => foldPlacements(by, new Map([['k', placement]])).get('k');

describe('the heading rows', () => {
  it('stand over their groups in the order of the rows, none for a row without a group or a group without rows', () => {
    expect(ids(fold())).toEqual(['vtm1', 'group:pm', 'pm1', 'pm2', 'group:ll', 'll1', 'll2']);
    expect(ids(fold('pm', 'gone'))).toEqual(['vtm1', 'group:pm', 'group:ll', 'll1', 'll2']);
    expect(ids(fold('pm', 'll'))).toEqual(['vtm1', 'group:pm', 'group:ll']);
  });
  it('are none when a group is unknown or parted', () => {
    expect(groupRuns([row('a', 'pm'), row('b', 'x')], groups)).toBeNull();
    expect(groupRuns([row('a', 'pm'), row('b', 'll'), row('c', 'pm')], groups)).toBeNull();
    expect(groupRuns([row('a', 'pm'), row('b'), row('c', 'pm')], groups)).toBeNull();
    expect(groupRuns([row('a')], groups)).toEqual([]);
  });
  it('are none when a heading id that will be made clashes with a row id, but allow unused group ids', () => {
    expect(groupRuns([row('group:pm'), row('pm1', 'pm')], groups)).toBeNull();
    expect(groupRuns([row('pm1', 'pm'), row('group:pm', 'll')], groups)).toBeNull();
    expect(groupRuns([row('group:none'), row('pm1', 'pm')], groups)).toEqual([{ id: 'pm', label: 'PM', from: 1, to: 2 }]);
  });
});

describe('the bars of a folded group', () => {
  it('are on its heading, one on two of its rows once and one on two groups in both', () => {
    expect(placed(fold('pm'), list([0, 1], [0, 2], [0, 3], [1, 2], [2, 0], [3, TIMELINE_NO_ROW]))).toEqual(list([0, 1], [0, 3], [1, 1], [2, 0], [3, TIMELINE_NO_ROW]));
    expect(placed(fold('pm', 'll'), { row: Uint32Array.of(4, 1, TIMELINE_NO_ROW) })).toEqual({ row: Uint32Array.of(2, 1, TIMELINE_NO_ROW) });
  });
  it('keep the placement of a chunk while another one arrives', () => {
    const by = fold('pm'), one = list([0, 1]), first = foldPlacements(by, new Map([['k', one]])), second = foldPlacements(by, new Map([['l', list([0, 2])], ['k', one]]));
    expect(second.get('k')).toBe(first.get('k'));
  });
  it.each([
    { rowHeight: 24, lineCount: 3, samples: [[28, 0, 0], [44, 1, null]], boxes: [[25, 10], [36, 11]] },
    { rowHeight: 7, lineCount: 1, samples: [[8, 1, 0], [12, 1, 0]], boxes: [[7, 7], [7, 7]] },
  ] as const)('use the same lines for the picture, hits and boxes at $rowHeight px', ({ rowHeight, lineCount, samples, boxes }) => {
    const chunk: TimelineChunk = { key: 'k', from: 0, to: 100, carried: 0, start: Float64Array.of(0, 10), end: Float64Array.of(40, 20), barId: i => `b${i}` };
    const data: TimelineData = { revision: 'r', domain: [0, 100], chunks: [chunk] }, paint: TimelinePaint = { palette: [], colorOf: new Map([['k', Uint8Array.of(1, 2)]]) };
    const frame: StripFrame = { view: [0, 100], columns: 100, height: 240, scroll: 0, rowHeight: 24, dpr: 1 };
    const of = (by: RowFold) => layoutTimeline(data, { rows: by.rows, placements: foldPlacements(by, new Map([['k', list([0, 1], [1, 1], [1, 2])]])) });
    const open = of(fold()), shut = of(fold('pm')), at = { ...frame, rowHeight };
    expect(rowBars(open, 1).count).toBe(0); expect(drawStrip(open, paint, frame).lines.filter(line => line.row === 2)).toHaveLength(3);
    expect(rowBars(shut, 1).count).toBe(2); expect(barsIn(shut, 0, 100)).toHaveLength(2);
    const strip = drawStrip(shut, paint, at), { lines, pixels, width } = strip, bands = bandsOf(lines);
    expect(lines.filter(line => line.row === 1)).toHaveLength(lineCount);
    for (const [y, overlap, outside] of samples) {
      const band = bands.find(band => y >= band.top && y < band.top + band.height);
      for (const [x, bar] of [[15, overlap], [5, outside]] as const) {
        const pixel = Math.max(0, ...band?.lines.map(line => pixels[line * width + x] ?? 0) ?? []);
        expect(pixel).toBe(bar === null ? 0 : bar + 2);
        expect(barAt(strip, x, y)?.bar ?? null).toBe(bar);
      }
    }
    expect([0, 1].map(bar => {
      const box = barBox(shut, at, { chunk, bar, row: 1 });
      return [box?.y, box?.height];
    })).toEqual(boxes);
  });
});

describe('the no-data time of a heading', () => {
  const gap = (from: number, to: number, ...rowIds: string[]) => ({ kind: 'gap' as const, from, to, ...(rowIds.length && { rowIds }) });
  const ofHeading = (by: RowFold, ...gaps: ReturnType<typeof gap>[]) => foldEmptyTimes(by, gaps).filter(({ rowIds }) => rowIds?.includes('group:pm')).map(({ from, to }) => [from, to]);
  it.each([['open', fold()], ['folded', fold('pm')]])('is where every row of an %s group has none, over separate gaps', (_, by) => {
    expect(ofHeading(by, gap(0, 50, 'pm1'), gap(30, 60, 'pm2'), gap(55, 90, 'pm1'))).toEqual([[30, 50], [55, 60]]);
    expect(ofHeading(by, gap(0, 20, 'pm1'), gap(20, 40, 'pm1'), gap(0, 40, 'pm2'))).toEqual([[0, 40]]);
    expect(ofHeading(by, gap(0, 50, 'pm1'))).toEqual([]);
    expect(ofHeading(by, gap(0, 50, 'pm1'), gap(60, 90, 'pm2'))).toEqual([]);
  });
  it('takes in the gaps of every row, which stay as given', () => {
    expect(ofHeading(fold(), gap(0, 50, 'pm1'), gap(0, 30, 'pm2'), gap(30, 60))).toEqual([[0, 60]]);
    expect(foldEmptyTimes(fold('pm'), [gap(0, 50), gap(0, 9, 'pm1', 'll1'), gap(0, 9, 'pm1')])).toEqual([gap(0, 50), gap(0, 9, 'll1')]);
  });
});
