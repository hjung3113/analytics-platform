import { formatNumber } from '@ap/contracts';
import type { Lang } from '@ap/kernel';

/** How every number of one chart is written. `chartPrecision` finds it from the data; `storedPrecision` takes the digits a menu stored. */
export type ChartPrecision = {
  /** Exactly this many fraction digits. */
  digits: number;
  /** From this magnitude a value is written in 3-digit exponent form. */
  exponentFrom: number;
};
type Values = readonly (number | null | undefined)[];

const LARGE = 1e15;
const TINY = 1e-6;
const MAX_DIGITS = 6;
const MAX_SHARE_DIGITS = 1;
/** Digits past the twelfth are float noise: 0.1 + 0.2 has one decimal. */
const NOISE_DIGITS = 11;
const EXPONENT_DIGITS = 2;
/** A step may need this many more digits than its first two to be written exactly (12.5, 0.0625); more than that is a division remainder. */
const EXACT_STEP_ROOM = 2;
/** Parts and total that differ by more than float noise before rounding are not a rounding matter. */
const SUM_NOISE = 1e-9;

/** Counts and other whole numbers. */
export const WHOLE: ChartPrecision = { digits: 0, exponentFrom: LARGE };

function decimalsOf(value: number) {
  if (Number.isInteger(value)) return 0;
  const [coefficient = '', exponent = '0'] = value.toExponential(NOISE_DIGITS).split('e');
  const fraction = coefficient.split('.')[1]?.replace(/0+$/, '') ?? '';
  return Math.max(0, fraction.length - Number(exponent));
}

const exponentOf = (value: number) => Number(value.toExponential().split('e')[1]);
/** Decimals that show the first two significant digits of a number. */
const twoDigits = (value: number) => Math.max(0, 1 - exponentOf(value));

function largest(values: Values) {
  let magnitude = 0;
  for (const value of values) if (value != null && Number.isFinite(value)) magnitude = Math.max(magnitude, Math.abs(value));
  return magnitude;
}

/** The decimals the data has, counted up to `limit`. */
function dataDigits(values: Values, limit: number) {
  let digits = 0;
  for (const value of values) {
    if (digits >= limit) return limit;
    if (value != null && Number.isFinite(value)) digits = Math.max(digits, decimalsOf(value));
  }
  return Math.min(digits, limit);
}

function digitsFor(magnitude: number) {
  if (magnitude >= 1000) return 0;
  if (magnitude >= 10) return 1;
  if (magnitude >= 1) return 2;
  return Math.min(MAX_DIGITS, twoDigits(magnitude));
}

/**
 * The one precision of a chart: the largest loaded value sets the digits, and the data's own decimals cap them. Pass every loaded value the
 * chart prints, hidden series and totals included, so zooming or hiding a series does not change the digits.
 */
export function chartPrecision(values: Values): ChartPrecision {
  const magnitude = largest(values);
  if (magnitude === 0) return WHOLE;
  if (magnitude < TINY) return { digits: 0, exponentFrom: 0 };
  return { digits: dataDigits(values, digitsFor(magnitude)), exponentFrom: LARGE };
}

type Points = readonly { points: readonly (readonly [string, number | null])[] }[];
const pointValues = (series: Points) => series.flatMap(item => item.points.map(([, value]) => value));

/** The values of each x across the series, in series order. */
export function valuesByX(series: Points): Map<string, number[]> {
  const byX = new Map<string, number[]>();
  for (const { points } of series) {
    for (const [x, value] of points) {
      if (value === null) continue;
      const values = byX.get(x);
      if (values) values.push(value); else byX.set(x, [value]);
    }
  }
  return byX;
}

/** `chartPrecision` of a series chart: its points, the per-x sums of `stack` when it prints totals, and its other printed values. */
export function seriesPrecision(series: Points, { stack = [], others = [] }: { stack?: Points; others?: Values } = {}): ChartPrecision {
  const sums = [...valuesByX(stack).values()].map(values => values.reduce((a, b) => a + b, 0));
  return chartPrecision([...pointValues(series), ...sums, ...others]);
}

/** `sharePrecision` of percent-stack series. */
export const seriesSharePrecision = (series: Points) => sharePrecision(pointValues(series));

/** Shares in percent points: the same rule, at most one decimal. */
export function sharePrecision(shares: Values): ChartPrecision {
  return { digits: dataDigits(shares, MAX_SHARE_DIGITS), exponentFrom: Infinity };
}

/** The digits a menu stored for the chart. They hold for every magnitude. */
export const storedPrecision = (decimals: number): ChartPrecision => ({ digits: decimals, exponentFrom: Infinity });

/** Ascending steps (axis ticks, bin edges, colour cuts): the digits of their own step, so two neighbours never read alike. */
export function stepPrecision(steps: readonly number[]): ChartPrecision {
  const base = chartPrecision(steps);
  let step = Infinity;
  for (const [index, value] of steps.entries()) {
    const gap = Math.abs(value - (steps[index - 1] ?? NaN));
    if (gap > 0 && gap < step) step = gap;
  }
  if (!Number.isFinite(step) || base.exponentFrom === 0) return base;
  const exact = decimalsOf(step);
  const rounded = twoDigits(step);
  const digits = exact <= rounded + EXACT_STEP_ROOM ? exact : rounded;
  return { ...base, digits: Math.min(MAX_DIGITS, Math.max(base.digits, digits)) };
}

const usesExponent = (value: number, { exponentFrom }: ChartPrecision) => value !== 0 && Math.abs(value) >= exponentFrom;

/** A value at the chart's precision. A value that is not zero is never written as zero: `<0.1`, or `>-0.1` below zero. */
export function valueText(value: number, precision: ChartPrecision, lang: Lang): string {
  if (Number.isFinite(value) && usesExponent(value, precision)) return value.toExponential(EXPONENT_DIGITS);
  const options = { decimals: precision.digits };
  // `|| 0` drops the sign of -0.
  const text = formatNumber(value || 0, lang, options);
  if (!Number.isFinite(value) || value === 0 || /[1-9]/.test(text)) return text;
  const smallest = formatNumber(Number(`1e-${precision.digits}`), lang, options);
  return value > 0 ? `<${smallest}` : `>-${smallest}`;
}

/** The text of every value on a chart: the menu's own format where it has one. */
export const valueWriter = (format: ((value: number) => string) | undefined, precision: ChartPrecision, lang: Lang) =>
  (value: number) => format?.(value) ?? valueText(value, precision, lang);

export const shareText = (share: number, precision: ChartPrecision, lang: Lang) => `${valueText(share, precision, lang)}%`;

const printed = (value: number, precision: ChartPrecision) => usesExponent(value, precision)
  ? Number(value.toExponential(EXPONENT_DIGITS))
  : Number(formatNumber(value, 'en', { decimals: precision.digits }).replaceAll(',', ''));

/** Whether rounding alone makes the written parts miss the written total. Parts that miss it before rounding (a server total) do not count. */
export function roundingShows(parts: readonly number[], total: number, precision: ChartPrecision): boolean {
  if (parts.length < 2) return false;
  if ([...parts, total].every(value => !usesExponent(value, precision) && decimalsOf(value) <= precision.digits)) return false;
  const sum = parts.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - total) > SUM_NOISE * Math.max(Math.abs(total), largest(parts))) return false;
  const shown = parts.reduce((a, value) => a + printed(value, precision), 0);
  const lastDigit = usesExponent(total, precision) ? 10 ** (exponentOf(total) - EXPONENT_DIGITS) : 10 ** -precision.digits;
  return Math.abs(shown - printed(total, precision)) > lastDigit / 2;
}

/** `roundingShows` for shares of 100%. */
export const sharesRound = (shares: readonly number[], precision: ChartPrecision) => roundingShows(shares, 100, precision);
