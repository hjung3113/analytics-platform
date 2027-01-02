import type { TimelinePaint } from '@ap/components';
import type { Text } from '@ap/contracts';
import type { HexColor } from '@ap/ui';
import { oklab, rgbOf, type Rgb } from '@ap/ui/theme';

type TimelineColor = Pick<TimelinePaint['palette'][number], 'colorToken' | 'colorVariable' | 'colorHex'>;
type PaletteColor = { readonly name: Text; readonly hex: HexColor; readonly token?: TimelineColor['colorToken'] };

// The index defines the stable ID and breaks allocation ties. Placement is independent.
const HIGHLIGHT_PALETTE = [
  { name: { ko: '하늘색', en: 'Sky blue' }, hex: '#00b4ff' },
  { name: { ko: '진한 보라', en: 'Deep purple' }, hex: '#500060' },
  { name: { ko: '금색', en: 'Gold' }, hex: '#f5b400' },
  { name: { ko: '진한 빨강', en: 'Deep red' }, hex: '#a00010' },
  { name: { ko: '민트', en: 'Mint' }, hex: '#1ed296' },
  { name: { ko: '빨강', en: 'Red' }, hex: '#db343b' },
  { name: { ko: '산호색', en: 'Coral' }, hex: '#ff795f' },
  { name: { ko: '주황', en: 'Orange' }, hex: '#ff952e' },
  { name: { ko: '진한 주황', en: 'Deep orange' }, hex: '#c8690a', token: 'chart-series-3' },
  { name: { ko: '갈색', en: 'Brown' }, hex: '#7e580d' },
  { name: { ko: '연두', en: 'Lime' }, hex: '#a9cc24' },
  { name: { ko: '올리브', en: 'Olive' }, hex: '#57822b', token: 'chart-series-5' },
  { name: { ko: '초록', en: 'Green' }, hex: '#2cac4b' },
  { name: { ko: '진한 초록', en: 'Deep green' }, hex: '#175032' },
  { name: { ko: '옥색', en: 'Jade' }, hex: '#66c3b6' },
  { name: { ko: '청록', en: 'Teal' }, hex: '#0b7f75', token: 'chart-series-2' },
  { name: { ko: '진한 하늘색', en: 'Deep cyan' }, hex: '#087a99' },
  { name: { ko: '옅은 파랑', en: 'Pale blue' }, hex: '#9cc9fa' },
  { name: { ko: '파랑', en: 'Blue' }, hex: '#2e6bd9', token: 'chart-series-1' },
  { name: { ko: '남색', en: 'Navy' }, hex: '#1d336c' },
  { name: { ko: '보라', en: 'Violet' }, hex: '#7647cf' },
  { name: { ko: '연보라', en: 'Lavender' }, hex: '#be94ed' },
  { name: { ko: '자주', en: 'Magenta' }, hex: '#a23e8c', token: 'chart-series-4' },
  { name: { ko: '분홍', en: 'Pink' }, hex: '#ea649f' },
] as const satisfies readonly PaletteColor[];

// Public to the MCC list only. The existing five numeric IDs keep their meaning.
export type HighlightColor = number | HexColor;
const ORIGINAL_COUNT = 5;
export const highlightPalette = HIGHLIGHT_PALETTE.map((entry: PaletteColor, index) => ({ ...entry, id: index + 1 }));
export const highlightColorGrid = [
  7, 8, 3, 5, 15, 18, 22, 24,
  6, 9, 11, 13, 17, 1, 19, 23,
  4, 10, 12, 14, 16, 20, 21, 2,
].map(id => highlightPalette[id - 1]).filter(entry => entry !== undefined);

const byHex = new Map(highlightPalette.map(entry => [entry.hex, entry.id]));
const presetLabs = highlightPalette.map(({ id, hex }) => ({ id, lab: oklab(rgbOf(hex)) }));
export function highlightColorForHex(hex: HexColor): HighlightColor {
  return byHex.get(hex) ?? hex;
}
function preset(id: number): PaletteColor | undefined {
  return (HIGHLIGHT_PALETTE as readonly PaletteColor[])[id - 1];
}
export function resolveHighlightColor(value: HighlightColor): TimelineColor {
  if (typeof value === 'string') return { colorToken: 'chart-remainder', colorHex: value };
  const color = preset(value);
  if (value <= ORIGINAL_COUNT && color) return { colorToken: 'chart-remainder', colorVariable: `--mcc-highlight-${value}` };
  if (color?.token) return { colorToken: color.token };
  return { colorToken: 'chart-remainder', colorHex: color?.hex };
}
export function highlightColorCss(value: HighlightColor): string {
  const { colorToken, colorVariable, colorHex } = resolveHighlightColor(value);
  return colorHex ?? `rgb(var(${colorVariable ?? `--${colorToken}`}))`;
}
export function highlightColorHex(value: HighlightColor): HexColor {
  return typeof value === 'string' ? value : preset(value)?.hex ?? HIGHLIGHT_PALETTE[0].hex;
}
export function pickHighlightColor(counts: ReadonlyMap<HighlightColor, number>, legend: readonly Rgb[]): HighlightColor {
  const unused = highlightPalette.find(({ id }) => id <= ORIGINAL_COUNT && !counts.has(id));
  if (unused) return unused.id;

  const used = [...legend, ...Array.from(counts.keys(), color => oklab(rgbOf(highlightColorHex(color))))];
  let best = 1;
  let bestDistance = -1;
  for (const { id, lab: [lightness, a, b] } of presetLabs) {
    if (counts.has(id)) continue;
    let distance = Infinity;
    for (const [l2, a2, b2] of used) {
      distance = Math.min(distance, (lightness - l2) ** 2 + (a - a2) ** 2 + (b - b2) ** 2);
    }
    if (distance > bestDistance) {
      best = id;
      bestDistance = distance;
    }
  }
  if (bestDistance >= 0) return best;

  for (const { id } of highlightPalette) {
    if ((counts.get(id) ?? 0) < (counts.get(best) ?? 0)) best = id;
  }
  return best;
}
