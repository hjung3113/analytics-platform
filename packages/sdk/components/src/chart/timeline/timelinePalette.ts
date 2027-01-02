import type { ThemeColorToken } from '@ap/ui/theme';
import { chartColorContrast } from '../chartColorContrast';
import type { TimelinePaint } from '../timelineTypes';

type Entry = Pick<TimelinePaint['palette'][number], 'colorToken' | 'colorVariable' | 'colorHex' | 'soft'>;
export type TimelineColor = (token: ThemeColorToken, variable?: Entry['colorVariable']) => string;
export const TIMELINE_SURFACE: ThemeColorToken = 'surface-card';
const OVERVIEW_SURFACE: ThemeColorToken = 'surface-sunken';
const SOFT_SURFACE_PERCENT = 40;

const inkKey = ({ colorToken, colorVariable }: Entry) => colorVariable ? `${colorVariable}:${colorToken}` : colorToken;

/** Busy-time ink starts above the strongest contribution the soft shade of the same colour can make. A picked colour is the same as any entry of equal paint; tokens and variables are the same only by name. */
export function timelineOverviewAlphaFloors(palette: TimelinePaint['palette'], solidPixels: readonly number[]) {
  const separationPercent = 10;
  const floor = Math.round(255 * (100 - SOFT_SURFACE_PERCENT + separationPercent) / 100);
  return Uint8Array.from(palette, (entry, i) => palette.some((other, j) => Boolean(other.soft) !== Boolean(entry.soft)
    && (picked(entry) || picked(other) ? solidPixels[i] === solidPixels[j] : inkKey(entry) === inkKey(other))) ? floor : 0);
}

export function timelinePaletteCss({ colorHex, colorToken, soft }: Entry) {
  const color = colorHex && HEX.test(colorHex) ? colorHex : `rgb(var(--${colorToken}))`;
  return soft ? `color-mix(in srgb, ${color}, rgb(var(--${TIMELINE_SURFACE})) ${SOFT_SURFACE_PERCENT}%)` : color;
}

const RGB = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/;
const HEX = /^#[\da-f]{6}$/i;
/** A colour someone picked. Tokens and variables belong to a theme, which answers for how they show. */
const picked = ({ colorHex }: Entry) => colorHex !== undefined && HEX.test(colorHex);
const LITTLE_ENDIAN = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

function blendedChannels(entry: Entry, color: TimelineColor): [number, number, number] | null {
  const { colorHex } = entry;
  const hex = colorHex && HEX.test(colorHex) ? Number.parseInt(colorHex.slice(1), 16) : undefined;
  const base = hex === undefined ? RGB.exec(color(entry.colorToken, entry.colorVariable)) : [0, hex >> 16, (hex >> 8) & 255, hex & 255];
  const surface = entry.soft ? RGB.exec(color(TIMELINE_SURFACE)) : undefined;
  if (!base || surface === null) return null;
  const channel = (index: number) => {
    const value = Math.min(255, Number(base[index]));
    return surface ? Math.round(value + (Math.min(255, Number(surface[index])) - value) * SOFT_SURFACE_PERCENT / 100) : value;
  };
  return [channel(1), channel(2), channel(3)];
}

/** Under this contrast two colours cannot be told apart. */
const TOLD_APART = 1.5;
const toldApart = (a: string, b: string) => chartColorContrast(a, b) >= TOLD_APART;
const css = (rgb: readonly number[]) => `rgb(${rgb.join(',')})`;

/** The colour a fill is painted in: its own, or for a picked colour, mixed with the text ink in the least percentage that tells it from the card and the overview track. */
function paintedChannels(entry: Entry, color: TimelineColor): [number, number, number] | null {
  const own = blendedChannels(entry, color), surfaces = [color(TIMELINE_SURFACE), color(OVERVIEW_SURFACE)];
  const shows = (rgb: readonly number[]) => surfaces.every(surface => toldApart(css(rgb), surface));
  // eslint-disable-next-line shadcn/no-raw-colors -- Canvas resolves theme tokens by name.
  const ink = own && picked(entry) && !shows(own) ? RGB.exec(color('text-primary')) : null;
  if (!own || !ink) return own;
  let mixed = own;
  for (let percent = 1; percent <= 100 && !shows(mixed); percent++) {
    const channel = (index: 0 | 1 | 2) => Math.round(own[index] + (Number(ink[index + 1]) - own[index]) * percent / 100);
    mixed = [channel(0), channel(1), channel(2)];
  }
  return mixed;
}

/** Resolve a palette shade as the `rgb(...)` string it is painted in, matching `timelinePalettePixel`. */
export function timelinePaletteRgb(entry: Entry, color: TimelineColor): string {
  const rgb = paintedChannels(entry, color);
  return rgb ? css(rgb) : color(entry.colorToken, entry.colorVariable);
}

/** The painted colour where `timelinePaletteCss` cannot say it: a consumer variable, or a fill mixed to show on its surfaces. */
export function timelineSampleRgb(entry: Entry, color: TimelineColor): string | undefined {
  const own = blendedChannels(entry, color), painted = timelinePaletteRgb(entry, color);
  return entry.colorVariable || (own && css(own) !== painted) ? painted : undefined;
}

/** Whether a line in this colour would be lost on a painted fill that someone picked. */
export const timelineLineLost = (palette: TimelinePaint['palette'], color: TimelineColor, line: string) =>
  palette.some(entry => picked(entry) && !toldApart(timelinePaletteRgb(entry, color), line));

/** Resolve a palette shade before the overview applies its independent busy-time alpha. */
export function timelinePalettePixel(entry: Entry, color: TimelineColor) {
  const rgb = paintedChannels(entry, color);
  if (!rgb) throw new Error(`Invalid timeline colour: ${entry.colorToken}`);
  return pixelOf(rgb);
}
/** The surface the plot lies on, which is never mixed. */
export function timelineGroundPixel(color: TimelineColor) {
  const [, r, g, b] = (RGB.exec(color(TIMELINE_SURFACE)) ?? []).map(Number);
  if (r === undefined || g === undefined || b === undefined) throw new Error(`Invalid timeline colour: ${TIMELINE_SURFACE}`);
  return pixelOf([r, g, b]);
}
function pixelOf([r, g, b]: readonly [number, number, number]) {
  return LITTLE_ENDIAN ? (255 << 24) | (b << 16) | (g << 8) | r : (r << 24) | (g << 16) | (b << 8) | 255;
}
