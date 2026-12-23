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
/** A reading's decimals are counted in its first twelve digits: 0.1 + 0.2 has one. No rule prints a reading that far, so nothing written is lost. */
const NOISE_DIGITS = 11;
const EXPONENT_DIGITS = 2;
/** Significant digits past the first that tell every two different doubles apart. */
const EXACT_DIGITS = 16;
const WHOLE_SHARE = 100;
/** What a number that is not finite reads as: the same as a missing reading in the tables. */
const MISSING = '—';

/** Counts and other whole numbers. */
export const WHOLE: ChartPrecision = { digits: 0, exponentFrom: LARGE };

/** An exact decimal: `units` divided by ten to the power `decimals`. */
type Decimal = { units: bigint; decimals: number };

/** The number a text writes, exactly: `-12.50` or `1.23e+15`, without grouping. */
function decimalOf(text: string): Decimal {
  const [coefficient = '', exponent = '0'] = text.split('e');
  const [whole = '', fraction = ''] = coefficient.split('.');
  const units = BigInt(whole + fraction);
  const decimals = fraction.length - Number(exponent);
  return decimals < 0 ? { units: units * 10n ** BigInt(-decimals), decimals: 0 } : { units, decimals };
}

const unitsAt = ({ units, decimals }: Decimal, scale: number) => units * 10n ** BigInt(scale - decimals);

function addDecimals(values: readonly Decimal[]): Decimal {
  const scale = values.reduce((most, { decimals }) => Math.max(most, decimals), 0);
  return { units: values.reduce((sum, value) => sum + unitsAt(value, scale), 0n), decimals: scale };
}

const isLess = (a: Decimal, b: Decimal) => {
  const scale = Math.max(a.decimals, b.decimals);
  return unitsAt(a, scale) < unitsAt(b, scale);
};

const toNumber = ({ units, decimals }: Decimal) => Number(`${units}e-${decimals}`);

/** Powers of ten a double holds exactly. Dividing a safe integer by one gives the double its decimal text means. */
const POWERS = Array.from({ length: 16 }, (_, digits) => Number(`1e${digits}`));
/** A decimal of at most fifteen digits is the text of its double, so units below this need no text to be sure of. */
const SURE_UNITS = 1e15;

/** The sum of the numbers as they are written in decimals, in whole units of ten to the power `-decimals`. Undefined where that leaves the safe integers. */
function safeSum(values: readonly number[]): { units: number; decimals: number } | undefined {
  let decimals = 0;
  let power = 1;
  let sum = 0;
  for (const value of values) {
    let units = Math.round(value * power);
    while (units / power !== value) {
      const next = POWERS[++decimals];
      sum *= 10;
      if (next === undefined || !Number.isSafeInteger(sum)) return undefined;
      power = next;
      units = Math.round(value * power);
    }
    sum += units;
    if (Math.abs(units) >= SURE_UNITS || !Number.isSafeInteger(sum)) return undefined;
  }
  return { units: sum, decimals };
}

/** The sum of the numbers as they are written in decimals, so large ones that cancel leave no error. */
function exactSum(values: readonly number[]): Decimal {
  const sum = safeSum(values);
  return sum ? { units: BigInt(sum.units), decimals: sum.decimals } : addDecimals(values.map(value => decimalOf(String(value))));
}

/** The average of some readings. One that ends within the decimals a reference may have is exact: 0.1 and 0.2 make 0.15. */
export function exactMean(values: readonly number[]): number {
  const sum = exactSum(values);
  const scale = Math.max(sum.decimals, MAX_DIGITS);
  const units = unitsAt(sum, scale);
  const count = BigInt(values.length);
  return units % count === 0n ? toNumber({ units: units / count, decimals: scale }) : toNumber(sum) / values.length;
}

/** A declared share in percent points, with the decimals the menu wrote: 0.8004 is 80.04. */
export function percentOf(share: number): number {
  const [coefficient = '', exponent = '0'] = share.toExponential().split('e');
  return Number(`${coefficient}e${Number(exponent) + 2}`);
}

/** The digits after the first of the shortest text that means this number, and its exponent. */
function shortest(value: number) {
  const [coefficient = '', exponent = '0'] = value.toExponential().split('e');
  return { fraction: coefficient.split('.')[1]?.length ?? 0, exponent: Number(exponent) };
}

/** The decimals a number was written with. */
function writtenDecimals(value: number) {
  const { fraction, exponent } = shortest(value);
  return Math.max(0, fraction - exponent);
}

/** The decimals a reading has without float noise. */
function decimalsOf(value: number) {
  return Number.isInteger(value) ? 0 : writtenDecimals(Number(value.toPrecision(NOISE_DIGITS + 1)));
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

/** Shares in percent points: the same rule, at most one decimal. A share short of the whole has decimals, however small the gap. */
export function sharePrecision(shares: Values): ChartPrecision {
  const nearWhole = shares.some(share => share != null && share < WHOLE_SHARE && Math.round(share) === WHOLE_SHARE);
  return { digits: nearWhole ? MAX_SHARE_DIGITS : dataDigits(shares, MAX_SHARE_DIGITS), exponentFrom: Infinity };
}

/** Shares whose loaded values are not known as shares: the most digits a share takes. */
export const FULL_SHARE_PRECISION: ChartPrecision = { digits: MAX_SHARE_DIGITS, exponentFrom: Infinity };

/** The digits a menu stored for the chart. They hold for every magnitude. */
export const storedPrecision = (decimals: number): ChartPrecision => ({ digits: decimals, exponentFrom: Infinity });

/** The first number of digits, from `from` up, that passes. */
function fewestDigits(from: number, passes: (digits: number) => boolean) {
  for (let digits = from; digits <= Math.max(from, EXACT_DIGITS); digits++) if (passes(digits)) return digits;
  return undefined;
}

/**
 * Ascending boundaries (bin edges, colour cuts): the ordinary digits. Only where two different neighbours would read alike do they
 * all take as many more digits as tell them apart, in fixed and in exponent form separately. Those in `exact` are also written in full:
 * a colour cut beside a pivot of 10.04 has its two decimals.
 */
export function boundaryPrecision(boundaries: readonly number[], exact: readonly number[] = []): ChartPrecision {
  const chart = chartPrecision(boundaries);
  const ordinary = { ...chart, digits: Math.max(chart.digits, ...exact.filter(value => !usesExponent(value, chart)).map(writtenDecimals)) };
  const neighbours = boundaries.slice(1).map((value, index) => [boundaries[index] ?? value, value] as const).filter(([a, b]) => a !== b);
  const apart = (pairs: typeof neighbours, precision: ChartPrecision) =>
    pairs.every(([a, b]) => valueText(a, precision, 'en') !== valueText(b, precision, 'en'));
  const fixed = neighbours.filter(pair => !pair.some(value => usesExponent(value, ordinary)));
  const digits = fewestDigits(ordinary.digits, count => apart(fixed, { ...ordinary, digits: count }));
  // Neighbours too small beside the largest one for fixed digits send every boundary to exponent form.
  const form = digits === undefined ? { digits: 0, exponentFrom: 0 } : { ...ordinary, digits };
  // Last, over every pair: at `EXACT_DIGITS` any two different numbers differ.
  const leastExponent = Math.max(EXPONENT_DIGITS, ...exact.filter(value => usesExponent(value, form)).map(value => shortest(value).fraction));
  const exponentDigits = fewestDigits(leastExponent, count => apart(neighbours, { ...form, exponentDigits: count })) ?? EXACT_DIGITS;
  return { ...form, exponentDigits };
}

/** The most decimals the data has, without float noise. */
export const ownDecimals = (values: readonly number[]) => dataDigits(values, Infinity);

/** The decimals the chart writes at the size of these `ends`, for data that has `own` of them. In exponent form they are those of the largest end. */
export function decimalsBetween(ends: readonly [number, number], own: number): number {
  const magnitude = largest(ends);
  return Math.min(own, magnitude < TINY ? EXPONENT_DIGITS - exponentOf(magnitude) : digitsFor(magnitude));
}

/** One declared number (a target, a limit, a pivot): the decimals the menu wrote, up to six, at any size. A longer one is a computed number and follows the ordinary rule. */
function referencePrecision(value: number): ChartPrecision {
  const decimals = writtenDecimals(value);
  return decimals <= MAX_DIGITS ? storedPrecision(decimals) : chartPrecision([value]);
}

/** A declared number in its own digits, for a chart whose menu sets no format. */
export const referenceText = (value: number, lang: Lang) => valueText(value, referencePrecision(value), lang);

/**
 * An average of readings written at `chart`: every digit it needs to differ from them. One with no short decimal form is rounded to one
 * digit more than the readings.
 */
export function averagePrecision(average: number, chart: ChartPrecision): ChartPrecision {
  const enough = (needed: number, readings: number) => needed <= MAX_DIGITS ? Math.max(readings, needed) : readings + 1;
  return { ...chart, digits: enough(writtenDecimals(average), chart.digits),
    exponentDigits: enough(shortest(average).fraction, chart.exponentDigits ?? EXPONENT_DIGITS) };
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
 * The known part of a partial total. The total says "at least", so a positive part the chart would write as `<1` gets just enough decimals
 * for one significant digit instead, or the exponent form past six decimals. Every other part keeps the chart's precision.
 */
export function partialTotalPrecision(value: number, chart: ChartPrecision): ChartPrecision {
  if (!(value > 0) || writtenUnits(value, chart, false)?.[0] !== 0) return chart;
  const digits = writtenDecimals(Number(value.toPrecision(1)));
  return digits <= MAX_DIGITS ? storedPrecision(digits) : { digits: 0, exponentFrom: 0 };
}

/** A partial total: its marker before the known part, as the plot, its room and the table write it. */
export const partialTotalText = (knownPart: string) => `≥ ${knownPart}`;

/**
 * The text of every value on a chart. A menu's own format is asked by the surface that shows the text, when it shows it; only the chart's own text is kept.
 * The chart's own text is written once in the writer's life, so keep the writer while the data and the language are the same.
 */
export function textWriter(format: ((value: number) => string) | undefined, own: (value: number) => string) {
  if (format) return (value: number) => Number.isFinite(value) ? format(value || 0) : MISSING;
  const texts = new Map<number, string>();
  return (value: number) => {
    let text = texts.get(value);
    if (text === undefined) texts.set(value, text = own(value));
    return text;
  };
}

/** `textWriter` at one precision. */
export const valueWriter = (format: ((value: number) => string) | undefined, precision: ChartPrecision, lang: Lang) =>
  textWriter(format, value => valueText(value, precision, lang));

/**
 * A share without its unit. Only the whole is written as the whole; any other share that rounds to it reads `>99.9`. Say which one is the
 * `whole` where shares are running sums, whose last digit can miss 100.
 */
export function shareNumber(share: number, precision: ChartPrecision, lang: Lang, whole = share >= WHOLE_SHARE) {
  const all = valueText(WHOLE_SHARE, precision, lang);
  if (whole) return all;
  const text = valueText(share, precision, lang);
  return text === all ? `>${valueText(WHOLE_SHARE - smallestOf(precision), precision, lang)}` : text;
}

export const shareText = (share: number, precision: ChartPrecision, lang: Lang, whole?: boolean) => `${shareNumber(share, precision, lang, whole)}%`;

/**
 * `writtenRange` in whole units of the last written digit, without writing the text. Undefined where the text has an exponent or too many
 * digits to be sure of.
 */
function writtenUnits(value: number, precision: ChartPrecision, share: boolean): readonly [number, number] | undefined {
  const power = POWERS[precision.digits];
  const shown = Math.abs(share ? Math.min(value, WHOLE_SHARE) : value);
  if (power === undefined || usesExponent(shown, precision)) return undefined;
  let units = Math.round(shown * power);
  // Ten times fewer than `SURE_UNITS`, because the halves below have one digit more. The negation also turns NaN away.
  if (!(units < SURE_UNITS / 10)) return undefined;
  // The product may have crossed a half; the quotient is the very double that the half is written as. Halves round away from zero.
  if (shown >= (2 * units + 1) / (2 * power)) units++;
  else if (shown < (2 * units - 1) / (2 * power)) units--;
  if (units === 0 && shown !== 0) return value > 0 ? [0, 1] : [-1, 0];
  if (share && value > 0 && value < WHOLE_SHARE && units === WHOLE_SHARE * power) return [units - 1, units];
  return value < 0 ? [-units, -units] : [units, units];
}

/** Whether the written parts miss the written total, in safe integers. Undefined where they do not suffice. */
function safelyMisses(parts: readonly number[], total: number, precision: ChartPrecision, share: boolean): boolean | undefined {
  const whole = writtenUnits(total, precision, share);
  if (!whole) return undefined;
  let low = 0;
  let high = 0;
  for (const part of parts) {
    const range = writtenUnits(part, precision, share);
    if (!range) return undefined;
    low += range[0];
    high += range[1];
    if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high)) return undefined;
  }
  return whole[1] < low || high < whole[0];
}

/** Whether the written parts miss the written total, read from the texts at any size. */
function textsMiss(parts: readonly number[], total: number, precision: ChartPrecision, share: boolean, totalPrecision: ChartPrecision): boolean {
  const rangeOf = (value: number, at: ChartPrecision) => writtenRange(share ? shareNumber(value, at, 'en') : valueText(value, at, 'en'), at);
  const ranges = parts.map(part => rangeOf(part, precision));
  const [totalLow, totalHigh] = rangeOf(total, totalPrecision);
  return isLess(totalHigh, addDecimals(ranges.map(([low]) => low))) || isLess(addDecimals(ranges.map(([, high]) => high)), totalLow);
}

/** The numbers a written text can stand for: itself, or for `<0.1` and `>99.9` everything between their two ends. */
function writtenRange(text: string, precision: ChartPrecision): readonly [Decimal, Decimal] {
  const written = decimalOf(text.replace(/[<>]/, '').replaceAll(',', ''));
  if (!/[<>]/.test(text)) return [written, written];
  const step = decimalOf(`1e-${precision.digits}`);
  // `<0.1` and `>99.9` start one step below and end at the number after them; `>-0.1` ends at zero.
  return text.startsWith('<') ? [addDecimals([written, { ...step, units: -step.units }]), written] : [written, addDecimals([written, step])];
}

/** Whether the parts are the total before rounding. Only the error of adding as many floats of the result's own size is forgiven. */
export function addsUp(parts: readonly number[], total: number): boolean {
  const sum = toNumber(exactSum(parts));
  return Math.abs(sum - total) <= parts.length * Number.EPSILON * Math.max(Math.abs(sum), Math.abs(total));
}

/**
 * Whether rounding makes the written parts miss the written total. Two plain questions: do the written numbers, added as decimals, miss
 * it, and is rounding the cause? For a total the chart made from these parts it is; a total from the server must first be their sum.
 * A written inequality counts as a miss only when no number it stands for, its ends included, brings the parts to the total.
 * `totalPrecision` is for a total written in other digits than its parts.
 */
export function roundingShows(parts: readonly number[], total: number, precision: ChartPrecision,
  { madeBy, share = false, totalPrecision = precision }: { madeBy: 'chart' | 'server'; share?: boolean; totalPrecision?: ChartPrecision }): boolean {
  if (parts.length < 2 || !Number.isFinite(total)) return false;
  const misses = (totalPrecision === precision ? safelyMisses(parts, total, precision, share) : undefined)
    ?? textsMiss(parts, total, precision, share, totalPrecision);
  return misses && (madeBy === 'chart' || addsUp(parts, total));
}

/** `roundingShows` for all the shares of one whole. Where every share is 0 there is no whole to miss. */
export const sharesRound = (shares: readonly number[], precision: ChartPrecision) =>
  shares.some(share => share !== 0) && roundingShows(shares, WHOLE_SHARE, precision, { madeBy: 'chart', share: true });
