import type { ThemeColorToken } from '@ap/ui/theme';
import type { TimelinePaint } from '../timelineTypes';

type Entry = Pick<TimelinePaint['palette'][number], 'colorToken' | 'colorVariable' | 'colorHex' | 'soft'>;
export type TimelineColor = (token: ThemeColorToken, variable?: Entry['colorVariable']) => string;
export const timelinePaletteInkKey = ({ colorHex, colorToken, colorVariable }: Entry) =>
  (colorHex && HEX.test(colorHex) ? colorHex : undefined) ?? (colorVariable ? `${colorVariable}:${colorToken}` : colorToken);
export const TIMELINE_SURFACE: ThemeColorToken = 'surface-card';
const SOFT_SURFACE_PERCENT = 40;

/** Busy-time ink starts above the strongest contribution the soft shade can make. */
export function timelineOverviewAlphaFloors(palette: TimelinePaint['palette']) {
  const soft = new Set(palette.filter(entry => entry.soft).map(timelinePaletteInkKey));
  const solid = new Set(palette.filter(entry => !entry.soft).map(timelinePaletteInkKey));
  const separationPercent = 10;
  const floor = Math.round(255 * (100 - SOFT_SURFACE_PERCENT + separationPercent) / 100);
  return Uint8Array.from(palette, entry => soft.has(timelinePaletteInkKey(entry)) && solid.has(timelinePaletteInkKey(entry)) ? floor : 0);
}

export function timelinePaletteCss({ colorHex, colorToken, soft }: Entry, resolved?: string) {
  const color = (colorHex && HEX.test(colorHex) ? colorHex : undefined) ?? resolved ?? `rgb(var(--${colorToken}))`;
  return soft ? `color-mix(in srgb, ${color}, rgb(var(--${TIMELINE_SURFACE})) ${SOFT_SURFACE_PERCENT}%)` : color;
}

const RGB = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/;
const HEX = /^#[\da-f]{6}$/i;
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

/** Resolve a palette shade as an `rgb(...)` string, matching `timelinePalettePixel`. */
export function timelinePaletteRgb(entry: Entry, color: TimelineColor): string {
  const rgb = blendedChannels(entry, color);
  return rgb ? `rgb(${rgb[0]},${rgb[1]},${rgb[2]})` : color(entry.colorToken, entry.colorVariable);
}

/** Resolve a palette shade before the overview applies its independent busy-time alpha. */
export function timelinePalettePixel(entry: Entry, color: TimelineColor) {
  const rgb = blendedChannels(entry, color);
  if (!rgb) throw new Error(`Invalid timeline colour: ${entry.colorToken}`);
  const [r, g, b] = rgb;
  return LITTLE_ENDIAN ? (255 << 24) | (b << 16) | (g << 8) | r : (r << 24) | (g << 16) | (b << 8) | 255;
}
