import type { ThemeColorToken } from '@ap/ui/theme';
import type { TimelinePaint } from '../timelineTypes';

type Entry = Pick<TimelinePaint['palette'][number], 'colorToken' | 'colorVariable' | 'soft'>;
export type TimelineColor = (token: ThemeColorToken, variable?: Entry['colorVariable']) => string;
const inkKey = ({ colorToken, colorVariable }: Entry) => colorVariable ? `${colorVariable}:${colorToken}` : colorToken;
export const TIMELINE_SURFACE: ThemeColorToken = 'surface-card';
const SOFT_SURFACE_PERCENT = 40;

/** Busy-time ink starts above the strongest contribution the soft shade can make. */
export function timelineOverviewAlphaFloors(palette: TimelinePaint['palette']) {
  const soft = new Set(palette.filter(entry => entry.soft).map(inkKey));
  const solid = new Set(palette.filter(entry => !entry.soft).map(inkKey));
  const separationPercent = 10;
  const floor = Math.round(255 * (100 - SOFT_SURFACE_PERCENT + separationPercent) / 100);
  return Uint8Array.from(palette, entry => soft.has(inkKey(entry)) && solid.has(inkKey(entry)) ? floor : 0);
}

export function timelinePaletteCss({ colorToken, colorVariable, soft }: Entry) {
  const channels = `var(--${colorToken})`;
  const color = `rgb(${colorVariable ? `var(${colorVariable}, ${channels})` : channels})`;
  return soft ? `color-mix(in srgb, ${color}, rgb(var(--${TIMELINE_SURFACE})) ${SOFT_SURFACE_PERCENT}%)` : color;
}

const RGB = /^rgb\((\d+),(\d+),(\d+)\)$/;
const LITTLE_ENDIAN = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

/** Resolve a palette shade before the overview applies its independent busy-time alpha. */
export function timelinePalettePixel({ colorToken, colorVariable, soft }: Entry, color: TimelineColor) {
  const base = RGB.exec(color(colorToken, colorVariable));
  const surface = soft ? RGB.exec(color(TIMELINE_SURFACE)) : undefined;
  if (!base || surface === null) throw new Error(`Invalid timeline colour: ${colorToken}`);
  const channel = (index: number) => {
    const value = Math.min(255, Number(base[index]));
    return surface ? Math.round(value + (Math.min(255, Number(surface[index])) - value) * SOFT_SURFACE_PERCENT / 100) : value;
  };
  const r = channel(1), g = channel(2), b = channel(3);
  return LITTLE_ENDIAN ? (255 << 24) | (b << 16) | (g << 8) | r : (r << 24) | (g << 16) | (b << 8) | 255;
}
