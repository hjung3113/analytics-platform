/** Colour arithmetic of the themes: WCAG contrast, OKLab distance and the label colour. No DOM, so the first-paint script can hold it too. */
export type Rgb = readonly [number, number, number];

const channels = (convert: (index: number) => number): Rgb => [convert(0), convert(1), convert(2)];
export const rgbOf = (hex: string): Rgb => channels(i => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16));
/** The form of the colour tokens in tokens.css: `20 40 160`. */
export const tokenValue = (rgb: Rgb): string => rgb.join(' ');

const toLinear = (channel: number) => { const c = channel / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const toChannel = (c: number) => Math.round(255 * Math.min(1, Math.max(0, c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)));
export const hexOf = (rgb: Rgb): string => `#${rgb.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;

export function contrast(a: Rgb, b: Rgb): number {
  const luminance = ([r, g, blue]: Rgb) => 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(blue);
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Lightness, green–red and blue–yellow (Björn Ottosson, OKLab). */
export function oklab(rgb: Rgb): Rgb {
  const [r, g, b] = channels(i => toLinear(rgb[i] ?? 0));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
/** Linear channels, not limited: one outside 0-1 is a colour a screen cannot show. */
export function linearOf([L, a, b]: Rgb): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}
export function fromOklab(lab: Rgb): Rgb {
  const linear = linearOf(lab);
  return channels(i => toChannel(linear[i] ?? 0));
}
/** How different two colours look; the closest two of the chart series are 0.10 apart. */
export function colorDistance(a: Rgb, b: Rgb): number {
  const [x, y] = [oklab(a), oklab(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

export const TEXT_CONTRAST = 4.5;
/**
 * The strongest tint of an accent that carries accent text (`bg-accent-primary/16`; DESIGN.md allows 10-16%). On a light surface it is the
 * hardest one to read on: the accent is darker than the surface, so a weaker tint is lighter.
 */
export const LABEL_TINT = 0.16;
const LIGHTNESS_STEP = 0.001;

/** The page surfaces an accent tint may lie on, per base: canvas, card, sunken, row hover (and sunken in a card). A test compares them with tokens.css. */
export const SURFACES = {
  light: [[236, 239, 243], [255, 255, 255], [248, 250, 252], [246, 248, 250]],
} as const satisfies Record<'light', readonly Rgb[]>;

/** Everything the label colour lies on (DESIGN.md, allowed pairs): the soft fill, the selected row, and the tint on every page surface and that row. */
export const labelGrounds = (accent: Rgb, soft: Rgb, row: Rgb, base: keyof typeof SURFACES): Rgb[] =>
  [soft, row, ...[...SURFACES[base], row].map(surface => channels(i => Math.round((accent[i] ?? 0) * LABEL_TINT + (surface[i] ?? 0) * (1 - LABEL_TINT))))];

/**
 * The colour of accent text on `labelGrounds`: the accent, darkened in OKLCH lightness alone until it reads at 4.5:1 on all of them. An accent
 * that already reads stays as it is. `reads` is false when no such colour exists; `checkTheme` refuses that theme.
 */
export function labelColor(accent: Rgb, soft: Rgb, row: Rgb, base: keyof typeof SURFACES): { color: Rgb; reads: boolean } {
  const grounds = labelGrounds(accent, soft, row, base);
  const reads = (color: Rgb) => grounds.every(ground => contrast(color, ground) >= TEXT_CONTRAST);
  const [lightness, a, b] = oklab(accent);
  let color = accent;
  for (let L = lightness - LIGHTNESS_STEP; !reads(color) && L > 0; L -= LIGHTNESS_STEP) color = fromOklab([L, a, b]);
  return { color, reads: reads(color) };
}
