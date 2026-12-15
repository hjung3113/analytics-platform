import type { ThemeColorToken } from '@ap/ui/theme';
import { itemAt, lastAt } from '../itemAt';

export type HeatmapRampScale = {
  steps: readonly { color: ThemeColorToken; from: number; to: number }[];
  ticks: readonly { value: number; fraction: number }[];
  colorFor: (value: number) => ThemeColorToken | undefined;
};

type RampColors = readonly [ThemeColorToken, ThemeColorToken, ThemeColorToken, ThemeColorToken, ThemeColorToken];
const CUTPOINT_EIGHTHS = [1, 3, 5, 7];
const EIGHTHS = 8;
const DIGITS_IN_EIGHTH = 3;
const EIGHTH_AS_THOUSANDTHS = 125n;

function decimalParts(value: number) {
  const [decimal = '', scientificExponent = '0'] = value.toString().split('e');
  const [integer = '', fraction = ''] = decimal.split('.');
  return { coefficient: BigInt(integer + fraction), exponent: Number(scientificExponent) - fraction.length };
}

function rampTicks(min: number, max: number) {
  // The midpoints between five evenly spaced stops are odd eighths. Interpolate
  // the endpoints' decimal representations and round to a JS number only once.
  const finite = Number.isFinite(min) && Number.isFinite(max);
  if (!finite) {
    const cuts = CUTPOINT_EIGHTHS.map(eighths => {
      const fraction = eighths / EIGHTHS;
      return { value: min * (1 - fraction) + max * fraction, fraction };
    });
    return [{ value: min, fraction: 0 }, ...cuts, { value: max, fraction: 1 }];
  }
  const lower = decimalParts(min);
  const upper = decimalParts(max);
  const exponent = Math.min(lower.exponent, upper.exponent);
  const low = lower.coefficient * 10n ** BigInt(lower.exponent - exponent);
  const high = upper.coefficient * 10n ** BigInt(upper.exponent - exponent);
  return [
    { value: min, fraction: 0 },
    ...CUTPOINT_EIGHTHS.map(eighths => {
      const weighted = low * BigInt(EIGHTHS - eighths) + high * BigInt(eighths);
      const value = Number(`${weighted * EIGHTH_AS_THOUSANDTHS}e${exponent - DIGITS_IN_EIGHTH}`);
      return { value, fraction: eighths / EIGHTHS };
    }),
    { value: max, fraction: 1 },
  ];
}

export function heatmapRampScale([min, max]: readonly [number, number], colors: RampColors): HeatmapRampScale {
  if (min === max) {
    const [, , color] = colors;
    return { steps: [{ color, from: 0, to: 1 }], ticks: [{ value: min, fraction: 0 }], colorFor: () => color };
  }

  const ticks = rampTicks(min, max);
  const span = max - min;
  const bounded = Number.isFinite(span);
  const ascending = min < max;

  return {
    ticks,
    steps: colors.map((color, index) => ({ color, from: itemAt(ticks, index).fraction, to: itemAt(ticks, index + 1).fraction })),
    colorFor(value) {
      // Preserve the undefined fill for indeterminate ratios on overflowing domains.
      if (!bounded && Number.isNaN((value - min) / span)) return undefined;
      // A cut belongs to the next step. Values outside the domain use the end fills.
      for (let index = 1; index < colors.length; index++) {
        const cut = itemAt(ticks, index).value;
        if (ascending ? value < cut : value > cut) return itemAt(colors, index - 1);
      }
      return lastAt(colors);
    },
  };
}
