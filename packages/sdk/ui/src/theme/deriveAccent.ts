import { fromOklab, hexOf, linearOf, oklab, rgbOf, type Rgb } from './themeColors.js';

const CHROMA_STEP = 0.002;
const shows = (lab: Rgb) => linearOf(lab).every(channel => channel >= -0.0005 && channel <= 1.0005);

/** The colour at this lightness and hue. Chroma shrinks until a screen can show it, so hue and lightness hold. */
function shade(lightness: number, chroma: number, hue: number): string {
  let kept = chroma;
  const lab = (): Rgb => [lightness, kept * Math.cos(hue), kept * Math.sin(hue)];
  while (kept > 0 && !shows(lab())) kept = Math.max(0, kept - CHROMA_STEP);
  return hexOf(fromOklab(lab()));
}

/**
 * An own accent from the one colour a person picks (`#rrggbb`): hover a step darker, the soft fill and the selected row a breath of the same hue.
 * The person sees one colour field; `checkTheme` still judges the result (#4648).
 */
export function deriveAccent(base: string): { base: string; hover: string; soft: string; row: string } {
  const [lightness, a, b] = oklab(rgbOf(base));
  const chroma = Math.hypot(a, b);
  const hue = Math.atan2(b, a);
  return {
    base: base.toLowerCase(),
    hover: shade(Math.max(0, lightness - 0.055), chroma * 0.92, hue),
    soft: shade(0.96, Math.min(0.018, chroma * 0.18), hue),
    row: shade(0.943, Math.min(0.026, chroma * 0.25), hue),
  };
}
