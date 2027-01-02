import type { ThemeColorToken } from '@ap/ui/theme';
import { chartColorContrast } from '../chartColorContrast';
import { strokeTimelineRect } from '../chartMarks';
import { segmentLabelInk } from '../chartValueLabels';
import type { TimelinePaint } from '../timelineTypes';
import type { StripFills } from './timelineStrip';

type Entry = Pick<TimelinePaint['palette'][number], 'colorToken' | 'colorVariable' | 'colorHex' | 'soft'>;
export type TimelineColor = (token: ThemeColorToken, variable?: Entry['colorVariable']) => string;
export const TIMELINE_SURFACE: ThemeColorToken = 'surface-card';
const SOFT_SURFACE_PERCENT = 40;

/** Busy-time ink starts above the strongest contribution the soft shade of the same resolved colour can make. */
export function timelineOverviewAlphaFloors(palette: TimelinePaint['palette'], solidPixels: readonly number[]) {
  const shades = (soft: boolean) => new Set(solidPixels.filter((_, i) => Boolean(palette[i]?.soft) === soft));
  const soft = shades(true), solid = shades(false);
  const separationPercent = 10;
  const floor = Math.round(255 * (100 - SOFT_SURFACE_PERCENT + separationPercent) / 100);
  return Uint8Array.from(solidPixels, pixel => soft.has(pixel) && solid.has(pixel) ? floor : 0);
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
  return rgb ? `rgb(${rgb.join(',')})` : color(entry.colorToken, entry.colorVariable);
}

/** Under this contrast an edge cannot be told from what it lies on. The ink has 4.5:1 on the fill, so 3:1 or more on a surface this close to it. */
const TOLD_APART = 1.5;
/**
 * An edge that cannot be told from what it lies on is drawn in the text ink of the fill. `against` is the other side of that edge: the
 * ground painted under the fill, or the outline drawn on it. Undefined when the two can be told apart.
 */
export function timelineEdgeInk(entry: Entry, color: TimelineColor, against: string): string | undefined {
  const fill = timelinePaletteRgb(entry, color);
  return chartColorContrast(against, fill) < TOLD_APART ? segmentLabelInk(fill, entry.colorToken, color) : undefined;
}

/** The nearest opaque background from this element upward, as the page shows it, so also in a scope or in forced colours. */
export function backgroundUnder(element: Element): string | undefined {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const { backgroundColor } = getComputedStyle(at);
    if (RGB.test(backgroundColor)) return backgroundColor;
  }
}

/** A 1 px inner edge around each painted run of a fill that has an edge ink. */
export function drawTimelineEdges(ctx: CanvasRenderingContext2D, { width, lines, pixels, frame: { dpr } }: StripFills, origin: number, edges: readonly (string | undefined)[]) {
  ctx.save();
  ctx.setLineDash([]);
  for (const [i, { top, height }] of lines.entries()) for (let from = 0, line = i * width; from < width;) {
    const fill = pixels[line + from] ?? 0, ink = edges[fill - 1];
    let to = from + 1;
    while (to < width && pixels[line + to] === fill) to++;
    if (ink) {
      const wide = (to - from) / dpr, high = height / dpr, edge = Math.min(1, wide, high);
      ctx.strokeStyle = ink; ctx.lineWidth = edge;
      strokeTimelineRect(ctx, (origin + from) / dpr, top / dpr, wide, high, edge / 2);
    }
    from = to;
  }
  ctx.restore();
}

/** Resolve a palette shade before the overview applies its independent busy-time alpha. */
export function timelinePalettePixel(entry: Entry, color: TimelineColor) {
  const rgb = blendedChannels(entry, color);
  if (!rgb) throw new Error(`Invalid timeline colour: ${entry.colorToken}`);
  return pixelOf(rgb);
}
/** The same pixel form of a resolved `rgb(...)` ink. */
export function timelinePixel(rgb: string) {
  const [, r, g, b] = RGB.exec(rgb) ?? [];
  return pixelOf([Number(r), Number(g), Number(b)]);
}
function pixelOf([r, g, b]: readonly [number, number, number]) {
  return LITTLE_ENDIAN ? (255 << 24) | (b << 16) | (g << 8) | r : (r << 24) | (g << 16) | (b << 8) | 255;
}
