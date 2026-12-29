import type { ThemeColorToken } from '@ap/ui/theme';
import { NAME_PITCH } from './timelineFit';
import type { TimelineFrame, TimelineHover } from './timelineHost';

export type RowValues = {
  name: string;
  of: ReadonlyMap<string, { text: string; share?: number; mark?: 'none' | 'unknown' }>;
};

const COLUMN_WIDTH = 144;
const MIN_PLOT_WIDTH = 160;
const TEXT_INSET = 24;
const SIDE_PADDING = 8;
// eslint-disable-next-line shadcn/no-raw-colors -- canvas reads scoped theme tokens through the host's color resolver
const COLORS = { text: 'text-secondary', edge: 'border-subtle', share: 'accent-primary-soft' } satisfies Record<string, ThemeColorToken>;

export const rowValuesWidth = (available: number, values: RowValues | undefined) =>
  values && available >= COLUMN_WIDTH + MIN_PLOT_WIDTH ? COLUMN_WIDTH : 0;

export const rowValueText = (values: RowValues | undefined, id: string) => {
  const value = values?.of.get(id);
  return values && value ? [values.name, value.text].filter(Boolean).join(' · ') : '';
};

type Row = { id: string };
type Label = { row: number; top: number };
type Ink = { color: (name: ThemeColorToken) => string; font: () => string };
const columnStart = ({ gutter, plotWidth }: TimelineFrame) => gutter + plotWidth;

/** The column takes the names' text positions and the rows' own bands for values and marks. */
export function createRowValueColumn() {
  let drawn: { frame: TimelineFrame; rows: readonly Row[]; high: number; values: RowValues } | undefined;
  const shortText = new Map<string, string>();
  let font = '';
  function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, ink: Ink) {
    const next = ink.font();
    if (font !== next) { font = next; shortText.clear(); }
    ctx.font = font; ctx.textBaseline = 'middle';
    const key = `${width}|${text}`;
    let short = shortText.get(key);
    if (short === undefined) {
      if (ctx.measureText(text).width <= width) short = text;
      else {
        const letters = Array.from(text);
        let left = 0, right = letters.length;
        while (right - left > 1) {
          const middle = (left + right) >>> 1;
          if (ctx.measureText(letters.slice(0, middle).join('') + '…').width <= width) left = middle;
          else right = middle;
        }
        short = letters.slice(0, left).join('') + '…';
      }
      if (shortText.size >= 512) shortText.clear();
      shortText.set(key, short);
    }
    ctx.fillStyle = ink.color(COLORS.text);
    ctx.fillText(short, x, y, width);
  }
  return {
    header(ctx: CanvasRenderingContext2D, frame: TimelineFrame, values: RowValues, ink: Ink) {
      label(ctx, values.name, columnStart(frame) + TEXT_INSET, 14, COLUMN_WIDTH - TEXT_INSET - SIDE_PADDING, ink);
    },
    draw(ctx: CanvasRenderingContext2D, frame: TimelineFrame, values: RowValues, rows: readonly Row[], high: number, labels: readonly Label[], ink: Ink) {
      drawn = { frame, values, rows, high };
      const x = columnStart(frame), { scroll, height, ratio } = frame;
      const snap = (at: number) => Math.round(at * ratio) / ratio;
      const textColor = ink.color(COLORS.text), barColor = ink.color(COLORS.share);
      ctx.save();
      ctx.fillStyle = ink.color(COLORS.edge);
      ctx.fillRect(x, 0, 1 / ratio, height);
      const last = Math.min(rows.length, Math.ceil((scroll + height) / high));
      for (let i = Math.max(0, Math.floor(scroll / high)); i < last; i++) {
        const id = rows[i]?.id, value = id === undefined ? undefined : values.of.get(id);
        if (!value) continue;
        const top = snap(i * high - scroll), bottom = snap((i + 1) * high - scroll);
        if (value.share !== undefined && Number.isFinite(value.share) && value.share > 0) {
          ctx.fillStyle = barColor;
          ctx.fillRect(x, top, snap(COLUMN_WIDTH * Math.min(1, value.share)), bottom - top);
        }
        if (!value.mark) continue;
        const center = (top + bottom) / 2, left = x + SIDE_PADDING;
        if (value.mark === 'none') {
          ctx.fillStyle = textColor;
          ctx.fillRect(left, Math.min(bottom - 1 / ratio, snap(center)), 8, 1 / ratio);
        } else {
          const half = Math.min(2, (bottom - top) / 2);
          ctx.strokeStyle = textColor;
          ctx.lineWidth = 1 / ratio;
          ctx.beginPath();
          for (let offset = 0; offset < 9; offset += 3) {
            ctx.moveTo(left + offset, center + half);
            ctx.lineTo(left + offset + 2, center - half);
          }
          ctx.stroke();
        }
      }
      const halfText = Math.max(NAME_PITCH, high) / 2;
      for (const { row, top } of labels) {
        const id = rows[row]?.id, value = id === undefined ? undefined : values.of.get(id);
        if (value?.text) label(ctx, value.text, x + TEXT_INSET, top - scroll + halfText, COLUMN_WIDTH - TEXT_INSET - SIDE_PADDING, ink);
      }
      ctx.restore();
    },
    restyle() { shortText.clear(); },
    clear() { drawn = undefined; },
    hover(x: number, y: number): TimelineHover {
      if (!drawn || x < columnStart(drawn.frame) || x >= drawn.frame.width || y < 0 || y >= drawn.frame.height) return { text: null, ofFrame: false };
      const { frame: { scroll, ratio }, rows, high, values } = drawn;
      const pixel = Math.floor(y * ratio);
      let row = Math.floor(((pixel + 0.5) / ratio + scroll) / high);
      if (Math.round((row * high - scroll) * ratio) > pixel) row--;
      const id = rows[row]?.id, text = id === undefined ? '' : rowValueText(values, id);
      return { text: text || null, ofFrame: text ? 'recheck' : false };
    },
  };
}
