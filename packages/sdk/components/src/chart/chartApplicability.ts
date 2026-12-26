import { formatText, type Lang } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import type { ChartSeries } from './AnalysisChartFrame';

/** Why a slot of a chart holds no reading: its value is null, or no record was given for it. */
export type AbsentState = 'null' | 'none';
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
export type ProjectedSeries = ChartSeries & {
  /** The categories written as `null` because the series has no record of them. */
  noRecord?: ReadonlySet<string>;
};

export function isNotApplicable(series: ChartSeries, x: string, value: number | null | undefined): boolean {
  return value == null && series.notApplicable?.has(x) === true;
}

/** What stands for the value that `raw` does not have at `x`. A measured value can lack only its share, when its row adds up to 0. */
export function absentValueText(raw: ProjectedSeries | undefined, x: string, lang: Lang): string {
  const point = raw?.points.find(([key]) => key === x);
  if (Number.isFinite(point?.[1])) return '—';
  return absentLabel(point === undefined || raw?.noRecord?.has(x) ? 'none' : 'null', lang);
}

/** The slots at which a drawn line stops: `null`, or `undefined` without a record. A series without a value draws no line. */
export function lineSlots(series: readonly ProjectedSeries[]): (null | undefined)[] {
  return series.filter(s => (s.kind ?? 'line') === 'line' && s.points.some(([, value]) => Number.isFinite(value)))
    .flatMap(s => s.points.flatMap(([x, value]) => {
      if (Number.isFinite(value) || isNotApplicable(s, x, value)) return [];
      return [s.noRecord?.has(x) ? undefined : null];
    }));
}
