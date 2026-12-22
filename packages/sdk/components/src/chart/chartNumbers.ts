import { formatNumber } from '@ap/contracts';
import type { Lang } from '@ap/kernel';

/** How every number of one chart is written. `chartPrecision` finds it from the data; `storedPrecision` takes the digits a menu stored. */
export type ChartPrecision = {
  /** Exactly this many fraction digits. */
  digits: number;
  /** From this magnitude a value is written in exponent form. */
  exponentFrom: number;
  /** Fraction digits of the exponent form; 2 when omitted. */
  exponentDigits?: number;
};
type Values = readonly (number | null | undefined)[];

const LARGE = 1e15;
const TINY = 1e-6;
const MAX_DIGITS = 6;
const MAX_SHARE_DIGITS = 1;
/** Digits past the twelfth are float noise: 0.1 + 0.2 has one decimal. */
const NOISE_DIGITS = 11;
const EXPONENT_DIGITS = 2;
/** Significant digits past the first that tell every two different doubles apart. */
const EXACT_DIGITS = 16;
const WHOLE_SHARE = 100;
/** A share this close to the whole is the whole after float division. */
const SHARE_NOISE = 1e-12;
/** Rounding steps a part and the total each took before they were summed. */
const PART_ROUNDINGS = 4;
/** What a number that is not finite reads as: the same as a missing reading in the tables. */
const MISSING = '—';

/** Counts and other whole numbers. */
export const WHOLE: ChartPrecision = { digits: 0, exponentFrom: LARGE };

/** The digits after the first significant one, without float noise, and the exponent. */
function significant(value: number) {
  const [coefficient = '', exponent = '0'] = value.toExponential(NOISE_DIGITS).split('e');
  return { fraction: coefficient.split('.')[1]?.replace(/0+$/, '').length ?? 0, exponent: Number(exponent) };
}

function decimalsOf(value: number) {
  if (Number.isInteger(value)) return 0;
  const { fraction, exponent } = significant(value);
  return Math.max(0, fraction - exponent);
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

/** The series with every non-finite reading as a missing one, so no surface can show it as measured. Series without one are kept as they are. */
export function withoutInvalidReadings<S extends Points[number]>(series: readonly S[]): S[] {
  const valid = (value: number | null) => value === null || Number.isFinite(value);
  return series.map(item => item.points.every(([, value]) => valid(value)) ? item
    : { ...item, points: item.points.map(([x, value]) => [x, valid(value) ? value : null] as const) });
}

/** The values of each x across the series, in series order. */
export function valuesByX(series: Points): Map<string, number[]> {
  const byX = new Map<string, number[]>();
  for (const { points } of series) {
    for (const [x, value] of points) {
      if (value === null || !Number.isFinite(value)) continue;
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

/** `sharePrecision` of percent-stack series. Pass the shares of the loaded chart with nothing hidden, so hiding a series keeps the digits. */
export const seriesSharePrecision = (series: Points) => sharePrecision(pointValues(series));

/** Shares in percent points: the same rule, at most one decimal. */
export function sharePrecision(shares: Values): ChartPrecision {
  return { digits: dataDigits(shares, MAX_SHARE_DIGITS), exponentFrom: Infinity };
}

/** Shares whose loaded values are not known as shares: the most digits a share takes. */
export const FULL_SHARE_PRECISION: ChartPrecision = { digits: MAX_SHARE_DIGITS, exponentFrom: Infinity };

/** The digits a menu stored for the chart. They hold for every magnitude. */
export const storedPrecision = (decimals: number): ChartPrecision => ({ digits: decimals, exponentFrom: Infinity });

/**
 * Ascending boundaries (bin edges, colour cuts): the ordinary digits. Only where two different neighbours would read alike do they
 * all take as many more digits as tell them apart.
 */
export function boundaryPrecision(boundaries: readonly number[]): ChartPrecision {
  let precision = chartPrecision(boundaries);
  let digits = precision.digits;
  let exponentDigits = EXPONENT_DIGITS;
  // Checked from the start after each step: two numbers that differ at one digit can meet again at the next.
  for (;;) {
    const written = boundaries.map(value => valueText(value, precision, 'en'));
    const same = boundaries.find((value, index) => index > 0 && value !== boundaries[index - 1] && written[index] === written[index - 1]);
    if (same === undefined || exponentDigits >= EXACT_DIGITS) return precision;
    if (usesExponent(same, precision)) exponentDigits++;
    else digits++;
    // Boundaries too small beside the largest one for fixed digits all go to exponent form.
    precision = digits > EXACT_DIGITS ? { digits: 0, exponentFrom: 0, exponentDigits } : { ...precision, digits, exponentDigits };
  }
}

/** One declared number (a target, a limit, a pivot): all its decimals, up to six. A longer one is a computed number and follows the ordinary rule. */
function referencePrecision(value: number): ChartPrecision {
  const decimals = decimalsOf(value);
  const { fraction } = significant(value);
  return { ...chartPrecision([value]), ...(decimals <= MAX_DIGITS ? { digits: decimals } : {}),
    exponentDigits: fraction <= MAX_DIGITS ? Math.max(EXPONENT_DIGITS, fraction) : EXPONENT_DIGITS };
}

/** A declared number in its own digits, for a chart whose menu sets no format. */
export const referenceText = (value: number, lang: Lang) => valueText(value, referencePrecision(value), lang);

/** An average of readings written at `chart`: the digits the average itself needs, and never fewer than the readings beside it. */
export function averagePrecision(average: number, chart: ChartPrecision): ChartPrecision {
  const own = chartPrecision([average]);
  // An average that is float noise beside its readings stays in their form.
  return own.exponentFrom === chart.exponentFrom ? { ...chart, digits: Math.max(chart.digits, own.digits) } : chart;
}

const usesExponent = (value: number, { exponentFrom }: ChartPrecision) => value !== 0 && Math.abs(value) >= exponentFrom;

const smallestOf = ({ digits }: ChartPrecision) => Number(`1e-${digits}`);

/** A value at the chart's precision. A value that is not zero is never written as zero: `<0.1`, or `>-0.1` below zero. A non-finite one is missing. */
export function valueText(value: number, precision: ChartPrecision, lang: Lang): string {
  if (!Number.isFinite(value)) return MISSING;
  if (usesExponent(value, precision)) return value.toExponential(precision.exponentDigits ?? EXPONENT_DIGITS);
  const options = { decimals: precision.digits };
  // `|| 0` drops the sign of -0.
  const text = formatNumber(value || 0, lang, options);
  if (value === 0 || /[1-9]/.test(text)) return text;
  const smallest = formatNumber(smallestOf(precision), lang, options);
  return value > 0 ? `<${smallest}` : `>-${smallest}`;
}

/**
 * The text of every value on a chart: the menu's own format where it has one. Each value is formatted once in the writer's life, so
 * keep the writer while the format and the precision are the same.
 */
export function valueWriter(format: ((value: number) => string) | undefined, precision: ChartPrecision, lang: Lang) {
  const texts = new Map<number, string>();
  return (value: number) => {
    if (!Number.isFinite(value)) return MISSING;
    let text = texts.get(value);
    if (text === undefined) {
      text = format?.(value || 0) ?? valueText(value, precision, lang);
      texts.set(value, text);
    }
    return text;
  };
}

/** Whether a share below the whole would be written as the whole. */
const shortOfWhole = (share: number, precision: ChartPrecision) =>
  share < WHOLE_SHARE - SHARE_NOISE && share > WHOLE_SHARE - 1 && printed(share, precision) === WHOLE_SHARE;

/** A share without its unit. One that is not the whole is never written as the whole: `>99.9`. */
export const shareNumber = (share: number, precision: ChartPrecision, lang: Lang) => shortOfWhole(share, precision)
  ? `>${valueText(WHOLE_SHARE - smallestOf(precision), precision, lang)}` : valueText(share, precision, lang);

export const shareText = (share: number, precision: ChartPrecision, lang: Lang) => `${shareNumber(share, precision, lang)}%`;

const printed = (value: number, precision: ChartPrecision) => usesExponent(value, precision)
  ? Number(value.toExponential(precision.exponentDigits ?? EXPONENT_DIGITS))
  : Number(formatNumber(value, 'en', { decimals: precision.digits }).replaceAll(',', ''));

/** The numbers a written value can stand for: itself, or for `<0.1` and `>99.9` everything between their two ends. */
function writtenRange(value: number, precision: ChartPrecision, share: boolean): readonly [number, number] {
  if (share && shortOfWhole(value, precision)) return [WHOLE_SHARE - smallestOf(precision), WHOLE_SHARE];
  const shown = printed(value, precision);
  if (shown !== 0 || value === 0) return [shown, shown];
  return value > 0 ? [0, smallestOf(precision)] : [-smallestOf(precision), 0];
}

/** The most a sum of these parts can be off by float arithmetic alone. */
const sumNoise = (parts: readonly number[]) => (parts.length + PART_ROUNDINGS) * Number.EPSILON * parts.reduce((a, part) => a + Math.abs(part), 0);

/**
 * Whether rounding alone makes the written parts miss the written total. Parts that miss it before rounding (a server total) do not count.
 * A written inequality counts as a miss only when no number it stands for, its ends included, brings the parts to the total.
 */
export function roundingShows(parts: readonly number[], total: number, precision: ChartPrecision, share = false): boolean {
  if (parts.length < 2) return false;
  if ([...parts, total].every(value => !usesExponent(value, precision) && decimalsOf(value) <= precision.digits)) return false;
  if (Math.abs(parts.reduce((a, b) => a + b, 0) - total) > sumNoise(parts)) return false;
  const ranges = parts.map(value => writtenRange(value, precision, share));
  const low = ranges.reduce((sum, [from]) => sum + from, 0);
  const high = ranges.reduce((sum, [, to]) => sum + to, 0);
  const [totalLow, totalHigh] = writtenRange(total, precision, share);
  const noise = sumNoise(ranges.map(([from, to]) => Math.max(Math.abs(from), Math.abs(to))));
  return low - totalHigh > noise || totalLow - high > noise;
}

/** `roundingShows` for shares of 100%. */
export const sharesRound = (shares: readonly number[], precision: ChartPrecision) => roundingShows(shares, WHOLE_SHARE, precision, true);
