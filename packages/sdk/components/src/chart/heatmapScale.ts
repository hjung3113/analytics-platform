import type { ThemeColorToken } from '@ap/ui/theme';
import { itemAt, lastAt } from '../itemAt';

export type HeatmapRampScale = {
  steps: readonly { color: ThemeColorToken; from: number; to: number }[];
  ticks: readonly { value: number; fraction: number }[];
  colorFor: (value: number) => ThemeColorToken | undefined;
};

type RampColors = readonly [ThemeColorToken, ThemeColorToken, ThemeColorToken, ThemeColorToken, ThemeColorToken];
type Cut = { value: number; fraction: number };
const MAX_CUTS = 4;
/** One digit, or 2.5, in tenths. 3, 4, 6 and 8 divide the ranges that 1, 2 and 5 leave lopsided: 0-2 is cut at 0.4, 0.8, 1.2 and 1.6. */
const STEP_TENTHS = [80n, 60n, 50n, 40n, 30n, 25n, 20n, 10n];
/** These also read well when the cuts count from a number that is no multiple of the step. */
const ROUND_TENTHS: readonly bigint[] = [50n, 25n, 20n, 10n];
/** Decades of steps to try below the span; the four cuts nearest today's places always use one of them. */
const STEP_DECADES = 3;
const FRACTION_DIGITS = 15;

function decimalParts(value: number) {
  const [decimal = '', scientificExponent = '0'] = value.toString().split('e');
  const [integer = '', fraction = ''] = decimal.split('.');
  return { coefficient: BigInt(integer + fraction), exponent: Number(scientificExponent) - fraction.length };
}

/** The most decimals any of the values is written with. */
export function dataDecimals(values: readonly number[]): number {
  let decimals = 0;
  for (const value of values) {
    if (!Number.isInteger(value) && Number.isFinite(value)) decimals = Math.max(decimals, -decimalParts(value).exponent);
  }
  return decimals;
}

/** Steps of `STEP_TENTHS` x 10^k from the widest that fits in `span`. None is finer than `unit`; whole-number data keeps whole steps. The cuts count from `origin`. */
function* readableSteps(span: bigint, unit: bigint, whole: boolean, origin = 0n) {
  const top = span.toString().length - 1;
  for (let power = top; power >= Math.max(0, top - STEP_DECADES); power--) {
    for (const tenths of STEP_TENTHS) {
      const step = tenths * 10n ** BigInt(power);
      if (step >= unit && step < span * 10n && (!whole || step % unit === 0n) && (ROUND_TENTHS.includes(tenths) || origin % step === 0n)) yield step;
    }
  }
}

/** Of the runs of up to four multiples of one step inside the range, the fullest one nearest to evenly spread cuts. */
function sequentialCuts(low: bigint, high: bigint, unit: bigint, whole: boolean): bigint[] {
  let best: { cuts: bigint[]; cost: bigint; step: bigint } | undefined;
  for (const step of readableSteps(high - low, unit, whole)) {
    const multiples: bigint[] = [];
    // BigInt division rounds towards zero, so start one step early and keep what lies inside.
    for (let value = (low / step - 1n) * step; value < high; value += step) if (value > low) multiples.push(value);
    const count = Math.min(MAX_CUTS, multiples.length);
    if (count === 0 || count < (best?.cuts.length ?? 0)) continue;
    const parts = BigInt(2 * count);
    for (let start = 0; start + count <= multiples.length; start++) {
      const cuts = multiples.slice(start, start + count);
      const cost = cuts.reduce((sum, cut, index) => {
        const eighth = BigInt(2 * index + 1);
        return sum + (parts * cut - low * (parts - eighth) - high * eighth) ** 2n;
      }, 0n);
      // Two sets of one step can be equally near: the upper one keeps the last colour for the highest values.
      if (!best || count > best.cuts.length || cost < best.cost || (cost === best.cost && step === best.step)) best = { cuts, cost, step };
    }
  }
  return best?.cuts ?? [];
}

/** Cuts one and three readable units either side of the pivot, or one unit when three do not fit. */
function divergingCuts(low: bigint, high: bigint, unit: bigint, whole: boolean): bigint[] {
  const half = (high - low) / 2n;
  const pivot = low + half;
  for (const reach of [3n, 1n]) {
    let best: { offset: bigint; miss: bigint } | undefined;
    for (const offset of readableSteps(half, unit, whole, pivot)) {
      if (offset * reach >= half) continue;
      const distance = offset * (reach + 1n) - half;
      const miss = distance < 0n ? -distance : distance;
      if (!best || miss < best.miss) best = { offset, miss };
    }
    if (best) {
      const offsets = reach === 3n ? [-3n, -1n, 1n, 3n] : [-1n, 1n];
      const { offset } = best;
      return offsets.map(count => pivot + count * offset);
    }
  }
  return [];
}

function readableCuts(min: number, max: number, decimals: number, diverging: boolean): { cuts: Cut[]; labelled: boolean } {
  const lower = decimalParts(Math.min(min, max));
  const upper = decimalParts(Math.max(min, max));
  // One digit below the finest value leaves room for a 2.5 step and for the middle of the range.
  const exponent = Math.min(lower.exponent, upper.exponent, -decimals) - 1;
  const low = lower.coefficient * 10n ** BigInt(lower.exponent - exponent);
  const high = upper.coefficient * 10n ** BigInt(upper.exponent - exponent);
  const unit = 10n ** BigInt(-decimals - exponent);
  let values = (diverging ? divergingCuts : sequentialCuts)(low, high, unit, decimals === 0);
  const labelled = values.length > 0;
  // No readable number lies between the ends: still tell the ends (and the pivot) apart, without printing a value the data cannot have.
  if (!labelled) values = diverging ? [low + (high - low) / 4n, high - (high - low) / 4n] : [low + (high - low) / 2n];
  const cuts = values.map(value => ({
    value: Number(`${value}e${exponent}`),
    fraction: Number(`${(value - low) * 10n ** BigInt(FRACTION_DIGITS) / (high - low)}e-${FRACTION_DIGITS}`),
  }));
  return { labelled, cuts: min < max ? cuts : cuts.map(({ value, fraction }) => ({ value, fraction: 1 - fraction })).reverse() };
}

/** `decimals` is the chart's precision: no step is finer. `diverging` keeps the cuts even about the middle of the domain, its pivot. */
export function heatmapRampScale([min, max]: readonly [number, number], colors: RampColors, decimals: number, diverging = false): HeatmapRampScale {
  if (min === max || !Number.isFinite(min) || !Number.isFinite(max)) {
    const [, , color] = colors;
    const ends = min === max ? [{ value: min, fraction: 0 }] : [{ value: min, fraction: 0 }, { value: max, fraction: 1 }];
    return { steps: [{ color, from: 0, to: 1 }], ticks: ends, colorFor: () => color };
  }

  const { cuts, labelled } = readableCuts(min, max, decimals, diverging);
  const edges = [0, ...cuts.map(cut => cut.fraction), 1];
  // Fewer cuts still run from the first colour to the last.
  const shades = Array.from({ length: cuts.length + 1 }, (_, index) => itemAt(colors, Math.round(index * (colors.length - 1) / cuts.length)));
  const ascending = min < max;
  const span = max - min;
  const bounded = Number.isFinite(span);

  return {
    ticks: [{ value: min, fraction: 0 }, ...(labelled ? cuts : []), { value: max, fraction: 1 }],
    steps: shades.map((color, index) => ({ color, from: itemAt(edges, index), to: itemAt(edges, index + 1) })),
    colorFor(value) {
      // Preserve the undefined fill for indeterminate ratios on overflowing domains.
      if (!bounded && Number.isNaN((value - min) / span)) return undefined;
      // A cut belongs to the next step. Values outside the domain use the end fills.
      const index = cuts.findIndex(cut => ascending ? value < cut.value : value > cut.value);
      return index === -1 ? lastAt(shades) : itemAt(shades, index);
    },
  };
}
