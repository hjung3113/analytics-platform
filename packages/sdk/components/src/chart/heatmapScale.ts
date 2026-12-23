import type { ThemeColorToken } from '@ap/ui/theme';
import { itemAt, lastAt } from '../itemAt';
import { decimalsBetween } from './chartNumbers';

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
/** Decides between equally even cuts, roundest first. */
const ROUNDNESS: readonly (readonly bigint[])[] = [[10n, 20n, 50n], [25n, 40n], [30n, 60n, 80n]];
/** Decades of steps to try below the span; the most even cuts always use one of them. */
const STEP_DECADES = 3;
const FRACTION_DIGITS = 15;

function decimalParts(value: number) {
  const [decimal = '', scientificExponent = '0'] = value.toString().split('e');
  const [integer = '', fraction = ''] = decimal.split('.');
  return { coefficient: BigInt(integer + fraction), exponent: Number(scientificExponent) - fraction.length };
}

type Step = { step: bigint; rank: number };

/** Steps of `STEP_TENTHS` x 10^k from the widest that fits in `span`. Each is a whole number of `unit`s, so a cut needs no more digits. The cuts count from `origin`. */
function* readableSteps(span: bigint, unit: bigint, origin = 0n): Generator<Step> {
  const top = span.toString().length - 1;
  for (let power = top; power >= Math.max(0, top - STEP_DECADES); power--) {
    for (const tenths of STEP_TENTHS) {
      const step = tenths * 10n ** BigInt(power);
      if (step < span * 10n && step % unit === 0n && (ROUND_TENTHS.includes(tenths) || origin % step === 0n)) {
        yield { step, rank: ROUNDNESS.findIndex(group => group.includes(tenths)) };
      }
    }
  }
}

function floorTo(value: bigint, step: bigint) {
  const rest = value % step;
  return value - (rest < 0n ? rest + step : rest);
}

/** Of the runs of up to four multiples of one step inside the range, the fullest one nearest to equal bands. None is within half a `unit` of an end, where both would read alike. */
function sequentialCuts(low: bigint, high: bigint, unit: bigint): bigint[] {
  let best: { cuts: bigint[]; cost: bigint; rank: number } | undefined;
  for (const { step, rank } of readableSteps(high - low, unit)) {
    const first = floorTo(low + unit / 2n, step) + step;
    const last = floorTo(high - unit / 2n - 1n, step);
    if (first > last) continue;
    const count = Math.min(MAX_CUTS, Number((last - first) / step) + 1);
    if (count < (best?.cuts.length ?? 0)) continue;
    const reach = BigInt(count - 1) * step;
    // The cost is least where the run is centred on the range, so only the starts on either side of that place can win.
    // Of two equally near runs of one step the upper one stays: it keeps the last colour for the highest values.
    const centred = floorTo((low + high - reach) / 2n, step);
    for (const near of [centred + step, centred, centred - step]) {
      if (near < first || near + reach > last) continue;
      const cuts = Array.from({ length: count }, (_, index) => near + BigInt(index) * step);
      const bands = BigInt(count + 1);
      const cost = cuts.reduce((sum, cut, index) => {
        const band = BigInt(index + 1);
        return sum + (bands * cut - low * (bands - band) - high * band) ** 2n;
      }, 0n);
      if (!best || count > best.cuts.length || cost < best.cost || (cost === best.cost && rank < best.rank)) best = { cuts, cost, rank };
    }
  }
  return best?.cuts ?? [];
}

/** Cuts one and three readable units either side of the pivot, or one unit when three do not fit. Five equal bands win where a step gives them. */
function divergingCuts(pivot: bigint, half: bigint, unit: bigint): bigint[] {
  for (const reach of [3n, 1n]) {
    let best: { offset: bigint; miss: bigint; rank: number } | undefined;
    for (const { step: offset, rank } of readableSteps(half, unit, pivot)) {
      if (offset * reach + unit / 2n >= half) continue;
      const distance = offset * (reach + 1n) - half;
      const equalBands = offset * (reach + 2n) === half;
      const miss = equalBands ? -1n : distance < 0n ? -distance : distance;
      if (!best || miss < best.miss || (miss === best.miss && rank < best.rank)) best = { offset, miss, rank };
    }
    if (best) {
      const offsets = reach === 3n ? [-3n, -1n, 1n, 3n] : [-1n, 1n];
      const { offset } = best;
      return offsets.map(count => pivot + count * offset);
    }
  }
  return [];
}

type ReadableCuts = { ends: readonly [number, number]; cuts: Cut[]; labelled: boolean };

/** All arithmetic is exact, on whole multiples of 10^exponent. With a `pivot` the range reaches as far on either side of it as the domain does on the longer one. */
function readableCuts(min: number, max: number, decimals: number, pivot: number | undefined): ReadableCuts {
  const parts = [min, max, pivot ?? min].map(decimalParts);
  /** The most decimals of the ends, the pivot and the data. */
  const finest = Math.max(...parts.map(part => -part.exponent), decimals);
  // One digit below them leaves room for half a unit and for the middle of the range.
  const exponent = -finest - 1;
  const exact = (value: number) => {
    const part = decimalParts(value);
    return part.coefficient * 10n ** BigInt(part.exponent - exponent);
  };
  const toNumber = (value: bigint) => Number(`${value}e${exponent}`);
  const [start, end] = [exact(min), exact(max)];
  let [low, high] = start < end ? [start, end] : [end, start];
  let ends: ReadableCuts['ends'] = [min, max];
  let cutsAt = (unit: bigint) => sequentialCuts(low, high, unit);
  if (pivot !== undefined) {
    const middle = exact(pivot);
    const half = middle - low > high - middle ? middle - low : high - middle;
    [low, high] = [middle - half, middle + half];
    ends = [toNumber(low), toNumber(high)];
    cutsAt = unit => divergingCuts(middle, half, unit);
  }
  const falling = ends[0] > ends[1];

  /** The cuts as the numbers that cells are compared with. One that rounds onto an end, the pivot or its neighbour separates nothing. */
  const drawn = (exactCuts: readonly bigint[]): Cut[] => {
    const numbers = exactCuts.map(toNumber);
    const separates = numbers.map((value, index) => value > toNumber(low) && value < toNumber(high) && value !== pivot && value !== numbers[index - 1]);
    // The colours stay even about a pivot, so a cut goes together with its mirror image.
    const kept = numbers.filter((_, index) => separates[index] && (pivot === undefined || separates[numbers.length - 1 - index]));
    const cuts = kept.map(value => {
      const fraction = Number(`${(exact(value) - low) * 10n ** BigInt(FRACTION_DIGITS) / (high - low)}e-${FRACTION_DIGITS}`);
      return { value, fraction: falling ? 1 - fraction : fraction };
    });
    return falling ? cuts.reverse() : cuts;
  };

  const unitOf = (digits: number) => 10n ** BigInt(finest + 1 - digits);
  // The chart's own digits come first. Only a range too narrow for a cut there takes finer ones, up to the data's own, and one narrower
  // than those takes all the digits of its ends.
  const most = high - low < unitOf(decimals) ? finest : decimals;
  for (let digits = decimalsBetween(ends, decimals); digits <= most; digits++) {
    const cuts = drawn(cutsAt(unitOf(digits)));
    if (cuts.length) return { ends, cuts, labelled: true };
  }
  // No readable number lies between the ends: still tell the ends (and the pivot) apart, without printing a value the data cannot have.
  const quarter = (high - low) / 4n;
  const between = drawn(pivot === undefined ? [low + (high - low) / 2n] : [low + quarter, high - quarter]);
  // Without any number between them, the far end itself starts the last colour. A diverging range keeps no cut: one colour, as at its pivot.
  if (!between.length && pivot === undefined) between.push({ value: ends[1], fraction: 0.5 });
  return { ends, cuts: between, labelled: false };
}

function singleColor([min, max]: readonly [number, number], [, , color]: RampColors): HeatmapRampScale {
  const ends = min === max ? [{ value: min, fraction: 0 }] : [{ value: min, fraction: 0 }, { value: max, fraction: 1 }];
  return { steps: [{ color, from: 0, to: 1 }], ticks: ends, colorFor: () => color };
}

/** `decimals` are the data's own: the cuts take as many of them as the chart writes at the size of the range. With a `pivot` the range and its cuts are even about it. */
export function heatmapRampScale(domain: readonly [number, number], colors: RampColors, decimals: number, pivot?: number): HeatmapRampScale {
  if (![...domain, pivot ?? 0].every(Number.isFinite) || (pivot === undefined ? domain[0] === domain[1] : domain.every(end => end === pivot))) return singleColor(domain, colors);

  const { ends, cuts, labelled } = readableCuts(domain[0], domain[1], decimals, pivot);
  if (!cuts.length || !ends.every(Number.isFinite)) return singleColor(ends, colors);
  const [min, max] = ends;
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
