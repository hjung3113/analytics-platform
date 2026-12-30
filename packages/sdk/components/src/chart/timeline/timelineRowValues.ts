import type { ThemeColorToken } from '@ap/ui/theme';
import { itemAt } from '../../itemAt';
import { NAME_PITCH } from './timelineFit';
import type { TimelineFrame, TimelineHover } from './timelineHost';
import { rowBox } from './timelineStrip';

export type RowValues = {
  name: string;
  of: ReadonlyMap<string, { text: string; shortText?: string; share?: number; mark?: 'none' | 'unknown' }>;
};

const COLUMN_WIDTH = 144;
const MIN_PLOT_WIDTH = 160;
const TEXT_INSET = 24;
const SIDE_PADDING = 8;
export const DENSE_NAME_LEADER_WIDTH = 2 * SIDE_PADDING;
const DENSE_BAR_WIDTH = 32;
const DENSE_TEXT_INSET = DENSE_BAR_WIDTH + SIDE_PADDING;
// eslint-disable-next-line shadcn/no-raw-colors -- canvas reads scoped theme tokens through the host's color resolver
const COLORS = { text: 'text-secondary', edge: 'border-subtle', share: 'accent-primary-soft', comparison: 'chart-heat-seq-2', selected: 'text-primary' } satisfies Record<string, ThemeColorToken>;

export const rowValuesWidth = (available: number, values: RowValues | undefined) =>
  values && available >= COLUMN_WIDTH + MIN_PLOT_WIDTH ? COLUMN_WIDTH : 0;

export const rowValueText = (values: RowValues | undefined, id: string) => {
  const value = values?.of.get(id);
  return values && value ? [values.name, value.text].filter(Boolean).join(' · ') : '';
};

type Row = { id: string };
type Label = { row: number; top: number };
export type DenseRowLabel = { row: number; center: number; anchor: number };
type Ink = { color: (name: ThemeColorToken) => string; font: () => string };
const columnStart = ({ gutter, plotWidth }: TimelineFrame) => gutter + plotWidth;

/** Fit the active rows into text-height slots outside the headings, retaining row order for the leaders. */
export function denseRowLabels(
  frame: TimelineFrame, high: number, active: readonly number[], headings: readonly { top: number; bottom: number }[],
): DenseRowLabel[] {
  const { height, scroll } = frame;
  const anchors = [...new Set(active)].flatMap(row => {
    const top = row * high - scroll;
    return top < height && top + high > 0 ? [{ row, anchor: (Math.max(0, top) + Math.min(height, top + high)) / 2 }] : [];
  });
  if (!anchors.length) return [];
  const slots: number[] = [];
  for (let top = 0; top + NAME_PITCH <= height; top += NAME_PITCH) {
    const next = headings.find(heading => top + NAME_PITCH > heading.top - scroll && top < heading.bottom - scroll);
    if (next) { top = next.bottom - scroll - NAME_PITCH; continue; }
    slots.push(top + NAME_PITCH / 2);
  }
  const visible = anchors.slice(0, slots.length).sort((a, b) => a.row - b.row);
  let start = 0;
  return visible.map(({ row, anchor }, index) => {
    const end = slots.length - (visible.length - index);
    while (start < end && Math.abs(itemAt(slots, start + 1) - anchor) < Math.abs(itemAt(slots, start) - anchor)) start++;
    return { row, anchor, center: itemAt(slots, start++) };
  });
}

export function denseRowAt(labels: readonly DenseRowLabel[], y: number) {
  return labels.find(({ center }) => y >= center - NAME_PITCH / 2 && y < center + NAME_PITCH / 2)?.row;
}

export function rowAtPixel(y: number, { scroll, ratio }: TimelineFrame, high: number) {
  // Use the rounded painted edge, including device pixels whose center falls on that edge.
  const pixel = Math.floor(y * ratio);
  const row = Math.floor(((pixel + 0.5) / ratio + scroll) / high);
  return Math.round((row * high - scroll) * ratio) > pixel ? row - 1 : row;
}

export function createRowValueColumn() {
  let drawn: { frame: TimelineFrame; rows: readonly Row[]; high: number; values: RowValues; gap?: number; activeOnly: boolean } | undefined;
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
  let active: readonly DenseRowLabel[] = [];
  function leader(ctx: CanvasRenderingContext2D, x: number, end: number, anchor: number, center: number, ink: Ink) {
    ctx.strokeStyle = ink.color(COLORS.text);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, anchor);
    ctx.lineTo(end, center);
    ctx.stroke();
  }
  function rowAt(x: number, y: number, frame: TimelineFrame, high: number) {
    const at = x >= columnStart(frame) + DENSE_TEXT_INSET && drawn?.activeOnly ? denseRowAt(active, y) : undefined;
    if (at !== undefined && drawn) {
      const row = drawn.rows[at];
      if (row && drawn.values.of.has(row.id)) return at;
    }
    return rowAtPixel(y, frame, high);
  }
  return {
    header(ctx: CanvasRenderingContext2D, frame: TimelineFrame, values: RowValues, ink: Ink) {
      label(ctx, values.name, columnStart(frame) + TEXT_INSET, 14, COLUMN_WIDTH - TEXT_INSET - SIDE_PADDING, ink);
    },
    draw(ctx: CanvasRenderingContext2D, frame: TimelineFrame, values: RowValues, rows: readonly Row[], high: number, labels: readonly Label[], ink: Ink, gap?: number, activeOnly = false) {
      drawn = { frame, values, rows, high, gap, activeOnly };
      const x = columnStart(frame), { scroll, height, ratio } = frame;
      const barWidth = activeOnly ? DENSE_BAR_WIDTH : COLUMN_WIDTH;
      const snap = (at: number) => Math.round(at * ratio) / ratio;
      const textColor = ink.color(COLORS.text), barColor = ink.color(activeOnly ? COLORS.comparison : COLORS.share);
      ctx.save();
      ctx.fillStyle = ink.color(COLORS.edge);
      ctx.fillRect(x, 0, 1 / ratio, height);
      const last = Math.min(rows.length, Math.ceil((scroll + height) / high));
      for (let i = Math.max(0, Math.floor(scroll / high)); i < last; i++) {
        const id = rows[i]?.id, value = id === undefined ? undefined : values.of.get(id);
        if (!value) continue;
        const band = gap === undefined ? undefined : rowBox({ rowHeight: high, scroll, dpr: ratio, rowGap: gap }, i);
        const top = band ? band.top / ratio : snap(i * high - scroll);
        const bottom = band ? (band.top + band.height) / ratio : snap((i + 1) * high - scroll);
        if (value.share !== undefined && Number.isFinite(value.share) && value.share > 0) {
          ctx.fillStyle = barColor;
          ctx.fillRect(x, top, snap(barWidth * Math.min(1, value.share)), bottom - top);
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
      for (const { row, top } of labels) {
        const id = rows[row]?.id, value = id === undefined ? undefined : values.of.get(id);
        if (value?.text) label(ctx, value.shortText ?? value.text, x + TEXT_INSET, top - scroll + Math.max(NAME_PITCH, high) / 2, COLUMN_WIDTH - TEXT_INSET - SIDE_PADDING, ink);
      }
      ctx.restore();
    },
    drawActive(ctx: CanvasRenderingContext2D, frame: TimelineFrame, labels: readonly DenseRowLabel[], ink: Ink, nameAt: (row: number) => string, selected?: number) {
      active = labels;
      const x = columnStart(frame), gutterLabelWidth = frame.gutter;
      ctx.save();
      const selection = selected === undefined ? undefined : drawn?.rows[selected];
      const share = selection && drawn?.values.of.get(selection.id)?.share;
      if (drawn && x < frame.width && selected !== undefined && share && Number.isFinite(share) && share > 0) {
        const { ratio, scroll } = frame;
        const band = rowBox({ rowHeight: drawn.high, scroll, dpr: ratio, rowGap: drawn.gap }, selected);
        ctx.fillStyle = ink.color(COLORS.selected);
        ctx.fillRect(x, band.top / ratio, Math.round(DENSE_BAR_WIDTH * Math.min(1, share) * ratio) / ratio, band.height / ratio);
      }
      for (const { row, center, anchor } of labels) {
        label(ctx, nameAt(row), SIDE_PADDING, center, gutterLabelWidth - DENSE_NAME_LEADER_WIDTH - SIDE_PADDING, ink);
        leader(ctx, gutterLabelWidth, gutterLabelWidth - DENSE_NAME_LEADER_WIDTH, anchor, center, ink);
        const id = drawn?.rows[row]?.id, value = id === undefined || x >= frame.width ? undefined : drawn?.values.of.get(id);
        if (!value?.text) continue;
        leader(ctx, x + DENSE_BAR_WIDTH, x + DENSE_TEXT_INSET - 2, anchor, center, ink);
        label(ctx, value.shortText ?? value.text, x + DENSE_TEXT_INSET, center, COLUMN_WIDTH - DENSE_TEXT_INSET - SIDE_PADDING / 2, ink);
      }
      ctx.restore();
    },
    restyle() { shortText.clear(); },
    clear() { drawn = undefined; active = []; },
    clearActive() { active = []; },
    activeNameAt(y: number) { return denseRowAt(active, y); },
    rowAt,
    hover(x: number, y: number): TimelineHover {
      if (!drawn || x < columnStart(drawn.frame) || x >= drawn.frame.width || y < 0 || y >= drawn.frame.height) return { text: null, ofFrame: false };
      const { frame, rows, high, values } = drawn;
      const row = rowAt(x, y, frame, high);
      const id = rows[row]?.id, text = id === undefined ? '' : rowValueText(values, id);
      return { text: text || null, ofFrame: text ? 'recheck' : false };
    },
  };
}
