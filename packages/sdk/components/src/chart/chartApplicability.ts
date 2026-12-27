import { formatText, type Lang } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import type { ChartSeries } from './AnalysisChartFrame';

/** Why a slot of a chart holds no reading: its value is null, or no record was given for it. */
export type AbsentState = 'null' | 'none';
/** The one classification of a chart slot `(series, x)`. */
export type SlotState = 'finite' | 'null' | 'none' | 'not-applicable' | 'no-share';

export const absentLabel = (state: AbsentState, lang: Lang) => formatText(COMPONENTS_MESSAGES[state === 'null' ? 'chartNotMeasured' : 'chartNoData'], lang);
/** The absent states among the slots that a chart draws, in the order of their keys. A slot without a record is `undefined`. */
export function absentStates(slots: Iterable<number | null | undefined>): AbsentState[] {
  let isNull = false;
  let isNone = false;
  for (const value of slots) {
    if (value === null) isNull = true;
    else if (value === undefined) isNone = true;
    if (isNull && isNone) break;
  }
  return [...(isNull ? ['null' as const] : []), ...(isNone ? ['none' as const] : [])];
}

/** A series the chart has laid out on its own categories. */
export type ProjectedSeries = ChartSeries;

/** First-occurrence lookup for a series, built once per series so table and tooltip cells never scan. */
export type SeriesSlotIndex = {
  readonly id: string;
  readonly values: ReadonlyMap<string, number | null>;
  readonly noRecord?: ReadonlySet<string>;
  readonly notApplicable?: ReadonlySet<string>;
};

export function indexSeriesSlot(series: ProjectedSeries): SeriesSlotIndex {
  const values = new Map<string, number | null>();
  for (const [x, value] of series.points) if (!values.has(x)) values.set(x, value);
  return { id: series.id, values, noRecord: series.noRecord, notApplicable: series.notApplicable };
}

export function indexSeriesSlots(series: readonly ProjectedSeries[]): ReadonlyMap<string, SeriesSlotIndex> {
  return new Map(series.map(s => [s.id, indexSeriesSlot(s)]));
}

export function isNotApplicable(series: ChartSeries, x: string, value: number | null | undefined): boolean {
  return value == null && series.notApplicable?.has(x) === true;
}

/**
 * Classifies one `(series, x)` slot across raw, aligned, projected, split, percent, Top N remainder,
 * compare and time-stack series. Pass `plotted` when the drawn values differ from `raw` (percent shares).
 */
export function classifySlot(
  raw: SeriesSlotIndex | undefined,
  x: string,
  plotted?: SeriesSlotIndex,
): SlotState {
  if (!raw) return 'none';
  const hasRaw = raw.values.has(x);
  const rawValue = raw.values.get(x);
  const rawFinite = rawValue != null && Number.isFinite(rawValue);
  if (!rawFinite && raw.notApplicable?.has(x) === true) return 'not-applicable';
  const plottedValue = plotted ? plotted.values.get(x) : rawValue;
  if (plottedValue != null && Number.isFinite(plottedValue)) return 'finite';
  if (rawFinite) return 'no-share';
  return !hasRaw || raw.noRecord?.has(x) === true ? 'none' : 'null';
}

/** The word for a non-finite slot state in tables and tooltips. */
export function slotAbsentText(state: Exclude<SlotState, 'finite'>, lang: Lang): string {
  switch (state) {
    case 'not-applicable': return formatText(COMPONENTS_MESSAGES.chartNotApplicable, lang);
    case 'no-share': return '—';
    case 'none': return absentLabel('none', lang);
    case 'null': return absentLabel('null', lang);
  }
}

/** What stands for the value that `raw` does not have at `x`. A measured value can lack only its share, when its row adds up to 0. */
export function absentValueText(
  raw: SeriesSlotIndex | ProjectedSeries | undefined,
  x: string,
  lang: Lang,
  plotted?: SeriesSlotIndex,
): string {
  const index = raw && 'values' in raw ? raw : raw ? indexSeriesSlot(raw) : undefined;
  const state = classifySlot(index, x, plotted);
  return state === 'finite' ? '—' : slotAbsentText(state, lang);
}

/** The slots at which a drawn line stops: `null`, or `undefined` without a record. Decides from `plotted` whether a line draws and from `raw` why a slot is empty. */
export function lineSlots(
  plotted: readonly ProjectedSeries[],
  raw: readonly ProjectedSeries[] = plotted,
): (null | undefined)[] {
  const rawById = indexSeriesSlots(raw);
  return plotted.flatMap(series => {
    if ((series.kind ?? 'line') !== 'line') return [];
    const plotIndex = indexSeriesSlot(series);
    const rawIndex = rawById.get(series.id) ?? plotIndex;
    let draws = false;
    const gaps: (null | undefined)[] = [];
    for (const [x] of series.points) {
      const state = classifySlot(rawIndex, x, plotIndex);
      if (state === 'finite') draws = true;
      else if (state === 'null') gaps.push(null);
      else if (state === 'none') gaps.push(undefined);
    }
    return draws ? gaps : [];
  });
}

export type BarSlotMark = {
  readonly kind: 'null' | 'zero';
  readonly x: string;
  readonly slot: number;
  readonly count: number;
  readonly axis: 'left' | 'right';
  readonly seriesIds: readonly string[];
};

export type BarSlotSummary = {
  readonly marks: readonly BarSlotMark[];
  readonly hasNullBox: boolean;
  readonly hasNone: boolean;
};

/**
 * Classifies bar slots for M1 (#4560):
 * - Unstacked bars: `null` draws a dashed box; `none` has no mark and triggers the absent key; `0` is drawn by the bar itself.
 * - Stacked bars (including percent): only when nothing of the stack is drawn — all finite 0 gets a neutral 2px line,
 *   no finite and at least one null gets one dashed box, only missing records draws nothing and triggers the absent key.
 * - `lanes` (`startAlign`): no null rows, 0 is drawn by the bar itself.
 */
export function collectBarSlotMarks(
  plotted: readonly ProjectedSeries[],
  raw: readonly ProjectedSeries[] = plotted,
  options: {
    stacked?: boolean;
    lanes?: boolean;
    percent?: boolean;
    horizontal?: boolean;
    xType?: 'category' | 'time';
    categories?: readonly string[];
  } = {},
): BarSlotSummary {
  const { stacked = false, lanes = false, percent = false, horizontal = false, xType = 'category', categories = [] } = options;
  const bars = plotted.filter(series => horizontal || series.kind === 'bar');
  if (!bars.length || lanes) return { marks: [], hasNullBox: false, hasNone: false };
  const rawById = indexSeriesSlots(raw);
  const plotById = indexSeriesSlots(bars);
  const xs = xType === 'time' || categories.length === 0
    ? [...new Set(bars.flatMap(series => series.points.map(([x]) => x)))]
    : categories;
  const marks: BarSlotMark[] = [];
  let hasNullBox = false;
  let hasNone = false;
  if (!stacked) {
    for (const [slot, bar] of bars.entries()) {
      const plotIndex = plotById.get(bar.id);
      if (!plotIndex) continue;
      const rawIndex = rawById.get(bar.id) ?? plotIndex;
      const axis = bar.axis === 'right' ? 'right' : 'left';
      for (const x of xs) {
        const state = classifySlot(rawIndex, x, plotIndex);
        if (state === 'null') {
          hasNullBox = true;
          marks.push({ kind: 'null', x, slot, count: bars.length, axis, seriesIds: [bar.id] });
        } else if (state === 'none') {
          hasNone = true;
        }
      }
    }
    return { marks, hasNullBox, hasNone };
  }
  for (const x of xs) {
    let hasNonZeroDrawn = false;
    let hasFiniteZero = false;
    let slotNull = false;
    let slotNone = false;
    const nullIds: string[] = [];
    const zeroIds: string[] = [];
    for (const bar of bars) {
      const plotIndex = plotById.get(bar.id);
      if (!plotIndex) continue;
      const rawIndex = rawById.get(bar.id) ?? plotIndex;
      const state = classifySlot(rawIndex, x, plotIndex);
      if (state === 'finite') {
        if (plotIndex.values.get(x) !== 0) hasNonZeroDrawn = true;
        else { hasFiniteZero = true; zeroIds.push(bar.id); }
      } else if (state === 'no-share') {
        if (percent && rawIndex.values.get(x) === 0) { hasFiniteZero = true; zeroIds.push(bar.id); }
      } else if (state === 'null') {
        slotNull = true;
        nullIds.push(bar.id);
      } else if (state === 'none') {
        slotNone = true;
      }
    }
    if (hasNonZeroDrawn) continue;
    if (hasFiniteZero) {
      marks.push({ kind: 'zero', x, slot: 0, count: 1, axis: 'left', seriesIds: zeroIds });
    } else if (slotNull) {
      hasNullBox = true;
      marks.push({ kind: 'null', x, slot: 0, count: 1, axis: 'left', seriesIds: nullIds });
    } else if (slotNone) {
      hasNone = true;
    }
  }
  return { marks, hasNullBox, hasNone };
}
