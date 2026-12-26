import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ChartConfig } from '@ap/contracts';
import type { ChartSeries } from '../AnalysisChartFrame';
import { useFramePointEntries } from '../useFramePoints';
import { projectStackShares, projectTimeStack } from '../analysisChartGeometry';
import { projectCategoryBars } from '../categoryTopN';
import { absentStates, absentValueText, classifySlot, indexSeriesSlot, lineSlots, type ProjectedSeries, type SlotState } from '../chartApplicability';
import { withoutCategories } from '../chartEmptyCategories';
import { withoutInvalidReadings } from '../chartNumbers';
import { resolveChartConfig, type ChartFieldMeta } from '../resolveChartConfig';

const BASE = { id: 's1', name: 'S1', color: 'chart-series-1' as const, kind: 'line' as const };
const OTHER = { id: 's2', name: 'S2', color: 'chart-series-2' as const, kind: 'line' as const };
const T0 = '2026-11-01T00:00:00';
const T1 = '2026-11-01T01:00:00';
const T2 = '2026-11-01T02:00:00';

type SourceKind = 'raw' | 'aligned' | 'projected' | 'split' | 'percent' | 'topN-rest' | 'compare' | 'time-stack';
type InputState = 'finite' | 'null' | 'not-finite' | 'no-record' | 'not-applicable';

const META: Record<string, ChartFieldMeta> = {
  time: { label: '시각' },
  grp: { label: '그룹' },
  val: { label: '값', unit: '건', reaggregation: 'sum' },
};

/** Builds `(raw, plotted, targetX)` for one `(source, state)` cell of the slot-classification matrix. */
function makeScenario(source: SourceKind, state: InputState): {
  raw: ProjectedSeries;
  plotted: ProjectedSeries;
  x: string;
  synthetic?: boolean;
} {
  if (source === 'raw') {
    const points: [string, number | null][] = state === 'no-record'
      ? [['A', 1], ['C', 3]]
      : [['A', 1], ['B', state === 'finite' ? 2 : state === 'not-finite' ? Number.NaN : null], ['C', 3]];
    const series: ProjectedSeries = {
      ...BASE,
      points,
      ...(state === 'not-applicable' ? { notApplicable: new Set(['B']) } : {}),
    };
    return { raw: series, plotted: series, x: 'B' };
  }

  if (source === 'aligned') {
    const input: ChartSeries[] = [
      { ...OTHER, points: [['A', 1], ['B', 1], ['C', 1]] },
      {
        ...BASE,
        points: state === 'no-record'
          ? [['A', 1], ['C', 3]]
          : [['A', 1], ['B', state === 'finite' ? 2 : state === 'not-finite' ? Number.NaN : null], ['C', 3]],
        ...(state === 'not-applicable' ? { notApplicable: new Set(['B']) } : {}),
      },
    ];
    const { displayed } = projectCategoryBars(['A', 'B', 'C'], withoutInvalidReadings(input), undefined, 'ko');
    return { raw: displayed[1]!, plotted: displayed[1]!, x: 'B' };
  }

  if (source === 'projected') {
    const input: ChartSeries[] = [
      { ...OTHER, points: [['A', 1], ['B', 1], ['Drop', null], ['C', 1]] },
      {
        ...BASE,
        points: state === 'no-record'
          ? [['A', 1], ['Drop', null], ['C', 3]]
          : [['A', 1], ['B', state === 'finite' ? 2 : state === 'not-finite' ? Number.NaN : null], ['Drop', null], ['C', 3]],
        ...(state === 'not-applicable' ? { notApplicable: new Set(['B']) } : {}),
      },
    ];
    const { displayed } = projectCategoryBars(['A', 'B', 'Drop', 'C'], withoutInvalidReadings(input), undefined, 'ko');
    const kept = withoutCategories(displayed, new Set(['Drop']));
    return { raw: kept[1]!, plotted: kept[1]!, x: 'B' };
  }

  if (source === 'split') {
    const config: ChartConfig = {
      version: 1, kind: 'line', x: { field: 'time', type: 'time' },
      measures: [{ field: 'val' }], split: { field: 'grp' },
    };
    const rows = [
      { time: T0, grp: 'A', val: 1 }, { time: T1, grp: 'A', val: 2 }, { time: T2, grp: 'A', val: 3 },
      { time: T0, grp: 'B', val: 4 },
      ...(state === 'no-record' ? [] : [{ time: T1, grp: 'B', val: state === 'finite' ? 5 : null }]),
      { time: T2, grp: 'B', val: 6 },
    ];
    const resolved = resolveChartConfig(config, rows, META);
    if (resolved.status !== 'ok') throw new Error(resolved.problem.code);
    const b = resolved.frame.series.find(s => s.id === 'B')!;
    const adjusted: ProjectedSeries = state === 'not-applicable'
      ? { ...b, notApplicable: new Set([T1]) }
      : state === 'not-finite'
        ? { ...b, points: b.points.map(([x, v]) => [x, x === T1 ? Number.NaN : v]) }
        : b;
    return { raw: adjusted, plotted: adjusted, x: T1 };
  }

  if (source === 'percent') {
    const input: ChartSeries[] = [
      { ...OTHER, points: [['A', 1], ['B', state === 'finite' ? 1 : 0], ['C', 1]] },
      {
        ...BASE,
        points: state === 'no-record'
          ? [['A', 1], ['C', 3]]
          : [['A', 1], ['B', state === 'finite' ? 2 : state === 'not-finite' ? Number.NaN : null], ['C', 3]],
        ...(state === 'not-applicable' ? { notApplicable: new Set(['B']) } : {}),
      },
    ];
    const { displayed } = projectCategoryBars(['A', 'B', 'C'], withoutInvalidReadings(input), undefined, 'ko');
    const shares = projectStackShares(displayed);
    if (shares.kind !== 'shares') throw new Error('expected shares');
    return { raw: displayed[1]!, plotted: shares.displayed[1]!, x: 'B' };
  }

  if (source === 'topN-rest') {
    const input: ChartSeries[] = [
      { ...OTHER, kind: 'bar', points: [['Keep', 2], ['X', 3], ['Y', 4]] },
      {
        ...BASE,
        kind: 'bar',
        points: state === 'finite'
          ? [['Keep', 1], ['X', 2], ['Y', null]]
          : state === 'null'
            ? [['Keep', 1], ['X', null], ['Y', null]]
            : state === 'not-finite'
              ? [['Keep', 1], ['X', Number.NaN]]
              : state === 'no-record'
                ? [['Keep', 1], ['X', null]] // X is inapplicable, Y is omitted -> applicable remainder has no record
                : [['Keep', 1], ['X', null], ['Y', null]],
        ...(state === 'no-record' ? { notApplicable: new Set(['X']) } : {}),
        ...(state === 'not-applicable' ? { notApplicable: new Set(['X', 'Y']) } : {}),
      },
    ];
    const { displayed, other } = projectCategoryBars(
      ['Keep', 'X', 'Y'],
      withoutInvalidReadings(input),
      { count: 1, sortBy: 'original' },
      'ko',
    );
    return { raw: displayed[1]!, plotted: displayed[1]!, x: other!.key, synthetic: true };
  }

  if (source === 'compare') {
    const compareSeries: ProjectedSeries = {
      ...BASE,
      id: 'prev',
      points: state === 'no-record'
        ? [[T0, 1], [T2, 3]]
        : [[T0, 1], [T1, state === 'finite' ? 2 : state === 'not-finite' ? Number.NaN : null], [T2, 3]],
      ...(state === 'not-applicable' ? { notApplicable: new Set([T1]) } : {}),
    };
    return { raw: compareSeries, plotted: compareSeries, x: T1 };
  }

  // time-stack (including split time series aligned by resolveChartConfig and passed through projectTimeStack)
  const rawSeries: ProjectedSeries[] = [
    { ...OTHER, points: [[T0, 1], [T1, 2], [T2, 3]] },
    {
      ...BASE,
      points: [[T0, 1], [T1, state === 'finite' ? 2 : state === 'not-finite' ? Number.NaN : null], [T2, 3]],
      ...(state === 'no-record' ? { noRecord: new Set([T1]) } : {}),
      ...(state === 'not-applicable' ? { notApplicable: new Set([T1]) } : {}),
    },
  ];
  const { displayed } = projectTimeStack(withoutInvalidReadings(rawSeries));
  return { raw: displayed[1]!, plotted: displayed[1]!, x: T1 };
}

const SOURCES: readonly SourceKind[] = ['raw', 'aligned', 'projected', 'split', 'percent', 'topN-rest', 'compare', 'time-stack'];
const STATES: readonly InputState[] = ['finite', 'null', 'not-finite', 'no-record', 'not-applicable'];

const EXPECTED_BY_STATE: Record<InputState, {
  slot: SlotState;
  word: string | null;
  picker: boolean;
  lineKey: ('null' | 'none')[];
}> = {
  finite: { slot: 'finite', word: null, picker: true, lineKey: [] },
  null: { slot: 'null', word: '미측정', picker: true, lineKey: ['null'] },
  'not-finite': { slot: 'null', word: '미측정', picker: true, lineKey: ['null'] },
  'no-record': { slot: 'none', word: '데이터 없음', picker: false, lineKey: ['none'] },
  'not-applicable': { slot: 'not-applicable', word: '해당 없음', picker: false, lineKey: [] },
};

describe('classifySlot matrix (source x state -> table/tooltip, picker, line key)', () => {
  const cases = SOURCES.flatMap(source => STATES.map(state => [source, state] as const));

  it.each(cases)('%s x %s', (source, state) => {
    const { raw, plotted, x, synthetic } = makeScenario(source, state);
    const expected = EXPECTED_BY_STATE[state];
    const rawIndex = indexSeriesSlot(raw);
    const plotIndex = plotted === raw ? rawIndex : indexSeriesSlot(plotted);

    const slot = classifySlot(rawIndex, x, plotIndex);
    expect(slot).toBe(expected.slot);

    if (expected.word !== null) {
      expect(absentValueText(rawIndex, x, 'ko', plotIndex)).toBe(expected.word);
    }

    if (!synthetic) {
      const { result } = renderHook(() => useFramePointEntries({
        realSeries: [raw],
        visible: [raw],
        xType: source === 'time-stack' || source === 'compare' ? 'time' : 'category',
        zoomOnly: false,
        isPointSelectable: undefined,
        itemPercentSeries: source === 'percent' ? [plotted] : undefined,
      }));
      const offeredInPicker = result.current.some(entry => entry.point.x === x && entry.point.seriesId === raw.id);
      expect(offeredInPicker).toBe(expected.picker);
    }

    // Line key checks drawn lines only (topN-rest uses bars, raw/compare omit missing x from own points).
    const expectsLineKey = (raw.kind ?? 'line') === 'line' && raw.points.some(([px]) => px === x);
    expect(absentStates(lineSlots([plotted], [raw]))).toEqual(expectsLineKey ? expected.lineKey : []);
  });

  it('classifies percent zero-denominator finite raw value as no-share (dash, no line key)', () => {
    const raw: ProjectedSeries = { ...BASE, points: [['A', 1], ['B', 0], ['C', 1]] };
    const plotted: ProjectedSeries = { ...BASE, unit: '%', points: [['A', 100], ['B', null], ['C', 100]] };
    const rawIndex = indexSeriesSlot(raw);
    const plotIndex = indexSeriesSlot(plotted);
    expect(classifySlot(rawIndex, 'B', plotIndex)).toBe('no-share');
    expect(absentValueText(rawIndex, 'B', 'ko', plotIndex)).toBe('—');
    expect(absentStates(lineSlots([plotted], [raw]))).toEqual([]);
  });

  it('keeps first-occurrence semantics when indexing duplicate x values (C7)', () => {
    const dup: ProjectedSeries = { ...BASE, points: [['A', null], ['A', 5], ['B', 1]] };
    const index = indexSeriesSlot(dup);
    expect(classifySlot(index, 'A')).toBe('null');
    expect(absentValueText(index, 'A', 'ko')).toBe('미측정');
  });
});
