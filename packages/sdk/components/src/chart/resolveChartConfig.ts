import { CHART_CONFIG_COLORS, canClientSum, wallClockEpochMs, type ChartConfig, type ChartValueFormat, type Reaggregation } from '@ap/contracts';
import { itemAt } from '../itemAt';
import type { AnalysisChartFrameProps, AnalysisChartVerticalOptions, ChartSeries } from './AnalysisChartFrame';
import { storedPrecision, valueText } from './chartNumbers';

/** What the menu knows about one field of its rows: display name, unit and, for measures, how values may be recombined. */
export type ChartFieldMeta = { label: string; unit?: string; reaggregation?: Reaggregation; metricVersion?: string };
/** One row of the query answer the config maps. Missing or null values are unknown, never 0. */
export type ChartConfigRow = Readonly<Record<string, string | number | null | undefined>>;

/**
 * The Chart Frame props a config decides. Identity, title, trust and callbacks stay with the menu. A horizontal config
 * sets no orientation options; a vertical one sets only `vertical.rightAxis`, when a measure is on the right axis.
 */
export type ResolvedChartFrame = Pick<AnalysisChartFrameProps, 'series' | 'unit' | 'xType' | 'stackMode' | 'areaFill' | 'reaggregation' | 'valueFormat' | 'decimals' | 'metricVersion'> & (
  | { orientation: 'horizontal'; vertical?: never }
  | { orientation: 'vertical'; vertical?: Pick<AnalysisChartVerticalOptions, 'rightAxis'> }
);

/**
 * Why a valid config cannot be drawn from these rows and fields. The menu shows its own words; nothing is repaired.
 * - `unknown-field`: the field has no meta (renamed or removed from the dataset).
 * - `missing-unit`: a plotted measure declares no unit. A dimensionless measure declares one anyway (`배`, `건`, `ratio`), also under a percent format.
 * - `mixed-units`: measures on one axis have different units; `field` is the first that differs from that axis' first measure.
 * - `not-additive`: `stack` asks to add measures whose reaggregation is not `sum`.
 * - `right-axis-only`: every measure is on the right axis; the left axis would be an empty scale.
 * - `format-conflict`: a percent format on a percent stack. The stack shows shares of summed amounts, and the picker shows each amount
 *   in its own unit, so a ratio format would print an amount of 3 as `300 %`; `field` is the first measure.
 * - `bad-value`: a measure that is not a finite number (or negative in a percent stack); an x that is not a wall-clock time
 *   (`YYYY-MM-DDTHH:mm:ss`) on a time axis or blank text on a category axis; a blank or non-text, non-number split value.
 * - `duplicate-point`: two rows draw the same point (same x without a split, same x and split value with one), or a number and a text
 *   value draw the same label (`1` and `'1'`); `field` is the x or split field that collides.
 */
export type ChartConfigProblem = { code: 'unknown-field' | 'missing-unit' | 'mixed-units' | 'not-additive' | 'right-axis-only' | 'format-conflict' | 'bad-value' | 'duplicate-point'; field: string };

export type ResolveChartConfigResult = { status: 'ok'; frame: ResolvedChartFrame } | { status: 'problem'; problem: ChartConfigProblem };

/**
 * The Frame appends the series unit to a formatted value; a percent format's values are already scaled to percent points.
 * A format without decimals («자동») returns nothing, so the chart's own digits apply.
 */
function numberFormat(format: ChartValueFormat | undefined, lang: 'ko' | 'en') {
  const decimals = format?.decimals;
  if (decimals === undefined) return undefined;
  const precision = storedPrecision(decimals);
  return { decimals, valueFormat: (v: number) => valueText(v, precision, lang) };
}

type Key = { label: string; raw: 'string' | 'number' };
class Collision { constructor(readonly field: string) {} }

/**
 * Pure: a stored ChartConfig v1 (already valid, `invalidChartConfig`), the query rows and the field meta → Chart Frame props (ADR-0176).
 * Colours are each measure's series token, or the series tokens in order; a split measure's series take the tokens in order from its own token.
 * Series follow measure order, or first-seen split values; rows must already be aggregated to one row per point.
 */
export function resolveChartConfig(config: ChartConfig, rows: readonly ChartConfigRow[], fieldMeta: Readonly<Record<string, ChartFieldMeta>>, lang: 'ko' | 'en' = 'ko'): ResolveChartConfigResult {
  const problem = (code: ChartConfigProblem['code'], field: string): ResolveChartConfigResult => ({ status: 'problem', problem: { code, field } });
  const meta = (field: string) => (Object.hasOwn(fieldMeta, field) ? fieldMeta[field] : undefined);
  const read = (row: ChartConfigRow, field: string) => (Object.hasOwn(row, field) ? row[field] : undefined);
  if (!meta(config.x.field)) return problem('unknown-field', config.x.field);
  const measures = [];
  for (const measure of config.measures) {
    const field = meta(measure.field);
    if (!field) return problem('unknown-field', measure.field);
    const points: [string, number | null][] = [];
    measures.push({ measure, field, unit: field.unit?.trim() ?? '', points });
  }
  if (config.split && !meta(config.split.field)) return problem('unknown-field', config.split.field);

  const percent = config.valueFormat?.kind === 'percent';
  const unitOf = (unit: string) => (percent ? '%' : unit);
  const missing = measures.find(m => m.unit === '');
  if (missing) return problem('missing-unit', missing.measure.field);
  const left = measures.filter(m => m.measure.axis !== 'right');
  const right = measures.filter(m => m.measure.axis === 'right');
  const first = itemAt(measures, 0); // The stored config validator requires at least one measure.
  const [leftMeasure] = left;
  const [rightMeasure] = right;
  if (!leftMeasure) return problem('right-axis-only', first.measure.field);
  for (const side of [left, right]) {
    const [baseline] = side;
    if (!baseline) continue;
    const differs = side.find(m => m.unit !== baseline.unit);
    if (differs) return problem('mixed-units', differs.measure.field);
  }
  const reaggregations = new Set(measures.map(m => m.field.reaggregation));
  const reaggregation = reaggregations.size === 1 ? [...reaggregations][0] : undefined;
  const stackMode = config.stack ?? 'none';
  if (stackMode === 'percent' && percent) return problem('format-conflict', first.measure.field);
  if (stackMode !== 'none') {
    const notAdditive = measures.find(({ field: { reaggregation: r } }) => r === undefined || !canClientSum({ reaggregation: r }));
    if (notAdditive) return problem('not-additive', notAdditive.measure.field);
  }

  // A label is the text the Frame keys a point or series by; a number and a text value that print alike would merge silently.
  const seen = new Map<string, Map<string, Key['raw']>>();
  const key = (row: ChartConfigRow, field: string, time: boolean): Key | null | Collision => {
    const value = read(row, field);
    const k: Key | null = typeof value === 'number' && Number.isFinite(value) && !time ? { label: String(value), raw: 'number' }
      : typeof value === 'string' && value.trim() !== '' && (!time || wallClockEpochMs(value) !== null) ? { label: value, raw: 'string' } : null;
    if (!k) return null;
    const labels = seen.get(field) ?? new Map<string, Key['raw']>();
    seen.set(field, labels);
    const before = labels.get(k.label);
    if (before !== undefined && before !== k.raw) return new Collision(field);
    labels.set(k.label, k.raw);
    return k;
  };
  const time = config.x.type === 'time';
  const value = (row: ChartConfigRow, field: string): number | null | undefined => {
    const v = read(row, field);
    if (v === null || v === undefined) return null;
    if (typeof v !== 'number' || !Number.isFinite(v) || (stackMode === 'percent' && v < 0)) return undefined;
    // A percent format draws ratios as percent points, so the axis ticks, tooltip, picker and CSV all read `50 %` for 0.5.
    return percent ? v * 100 : v;
  };

  const series: ChartSeries[] = [];
  const token = (i: number) => itemAt(CHART_CONFIG_COLORS, i % CHART_CONFIG_COLORS.length);
  const axisOf = (m: ChartConfig['measures'][number]) => (m.axis ? { axis: m.axis } : {});
  const xs = new Set<string>();
  if (config.split) {
    // Every split series covers every x in first-seen order: an x a value has no row for is unknown (null), so stacks line up.
    const { measure, unit } = first;
    const bySplit = new Map<string, Map<string, number | null>>();
    for (const row of rows) {
      const x = key(row, config.x.field, time);
      if (x instanceof Collision) return problem('duplicate-point', x.field);
      if (!x) return problem('bad-value', config.x.field);
      const split = key(row, config.split.field, false);
      if (split instanceof Collision) return problem('duplicate-point', split.field);
      if (!split) return problem('bad-value', config.split.field);
      const v = value(row, measure.field);
      if (v === undefined) return problem('bad-value', measure.field);
      xs.add(x.label);
      const values = bySplit.get(split.label) ?? new Map<string, number | null>();
      if (values.has(x.label)) return problem('duplicate-point', config.split.field);
      bySplit.set(split.label, values.set(x.label, v));
    }
    const start = measure.color ? CHART_CONFIG_COLORS.indexOf(measure.color) : 0;
    for (const [label, values] of bySplit) {
      const points: [string, number | null][] = [];
      const noRecord = new Set<string>();
      for (const x of xs) {
        if (!values.has(x)) noRecord.add(x);
        points.push([x, values.get(x) ?? null]);
      }
      series.push({
        id: label, name: label, color: token(start + series.length), points,
        ...(noRecord.size ? { noRecord } : {}),
        unit: unitOf(unit), kind: config.kind, ...axisOf(measure),
      });
    }
  } else {
    for (const row of rows) {
      const x = key(row, config.x.field, time);
      if (x instanceof Collision) return problem('duplicate-point', x.field);
      if (!x) return problem('bad-value', config.x.field);
      if (xs.has(x.label)) return problem('duplicate-point', config.x.field);
      xs.add(x.label);
      for (const { measure, points } of measures) {
        const v = value(row, measure.field);
        if (v === undefined) return problem('bad-value', measure.field);
        points.push([x.label, v]);
      }
    }
    for (const [i, { measure, field, unit, points }] of measures.entries()) {
      series.push({ id: measure.field, name: field.label, color: measure.color ?? token(i), points, unit: unitOf(unit), kind: config.kind, ...axisOf(measure) });
    }
  }

  const stored = numberFormat(config.valueFormat, lang);
  const versions = new Set(measures.map(m => m.field.metricVersion));
  const metricVersion = versions.size === 1 ? [...versions][0] : undefined;
  return {
    status: 'ok',
    frame: {
      series,
      unit: unitOf(leftMeasure.unit),
      xType: config.x.type,
      ...(config.orientation === 'horizontal'
        ? { orientation: 'horizontal' }
        : {
          orientation: 'vertical',
          ...(rightMeasure ? { vertical: { rightAxis: { unit: unitOf(rightMeasure.unit), ...(stored ? { valueFormat: stored.valueFormat } : {}) } } } : {}),
        }),
      stackMode,
      ...(config.areaFill === undefined ? {} : { areaFill: config.areaFill }),
      ...(reaggregation ? { reaggregation } : {}),
      ...stored,
      ...(metricVersion ? { metricVersion } : {}),
    },
  };
}
