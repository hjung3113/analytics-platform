import type { ThemeColorToken } from '@ap/ui/theme';
import { itemAt } from '../../itemAt';
import { NAME_PAIR_HEIGHT, NAME_PITCH } from './timelineFit';
import type { TimelineFrame, TimelineHover } from './timelineHost';
import { rowBox, type StripFrame } from './timelineStrip';

type Cell = {
  text: string;
  shortText?: string;
  share?: number;
  mark?: 'none' | 'unknown';
  annotation?: { text: string; warning?: boolean };
};

export type RowValues = {
  name: string;
  of: ReadonlyMap<string, Cell>;
};

const COLUMN_WIDTH = 144;
const MIN_PLOT_WIDTH = 160;
const TEXT_INSET = 24;
const SIDE_PADDING = 8;
export const DENSE_NAME_LEADER_WIDTH = 2 * SIDE_PADDING;
const DENSE_BAR_WIDTH = COLUMN_WIDTH - 2 * SIDE_PADDING;
/** A raw theme token name, not a class. */
const token = (name: ThemeColorToken) => name;
// eslint-disable-next-line shadcn/no-raw-colors -- canvas reads scoped theme tokens through the host's color resolver
const COLORS = { text: 'text-secondary', edge: 'border-subtle', share: 'accent-primary-soft', comparison: 'chart-heat-seq-2', selected: 'text-primary', warning: token('text-warning-label') } satisfies Record<string, ThemeColorToken>;

export const rowValuesWidth = (available: number, values: RowValues | undefined) =>
  values && available >= COLUMN_WIDTH + MIN_PLOT_WIDTH ? COLUMN_WIDTH : 0;

export const rowValueText = (values: RowValues | undefined, id: string) => {
  const value = values?.of.get(id);
  return values && value ? [values.name, value.text, value.annotation?.text].filter(Boolean).join(' · ') : '';
};

type Row = { id: string; heading?: unknown };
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
  let drawn: { frame: TimelineFrame; rows: readonly Row[]; strip: StripFrame; values: RowValues } | undefined;
  const shortText = new Map<string, string>();
  let font = '';
  function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, ink: Ink, warning = false) {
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
    ctx.fillStyle = ink.color(warning ? COLORS.warning : COLORS.text);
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
  return {
    header(ctx: CanvasRenderingContext2D, frame: TimelineFrame, values: RowValues, ink: Ink, dense: boolean) {
      const inset = dense ? SIDE_PADDING : TEXT_INSET;
      label(ctx, values.name, columnStart(frame) + inset, 14, COLUMN_WIDTH - inset - SIDE_PADDING, ink);
    },
    draw(ctx: CanvasRenderingContext2D, frame: TimelineFrame, values: RowValues, rows: readonly Row[], strip: StripFrame,
      labels: readonly Label[], ink: Ink, { dense, paired }: { dense: boolean; paired: boolean }) {
      drawn = { frame, values, rows, strip };
      const high = strip.rowHeight;
      const x = columnStart(frame), { scroll, height, ratio } = frame;
      const barWidth = dense ? DENSE_BAR_WIDTH : COLUMN_WIDTH;
      const inset = dense ? SIDE_PADDING : TEXT_INSET;
      const snap = (at: number) => Math.round(at * ratio) / ratio;
      const textColor = ink.color(COLORS.text), barColor = ink.color(dense ? COLORS.comparison : COLORS.share);
      ctx.save();
      ctx.fillStyle = ink.color(COLORS.edge);
      ctx.fillRect(x, 0, 1 / ratio, height);
      const last = Math.min(rows.length, Math.ceil((scroll + height) / high));
      for (let i = Math.max(0, Math.floor(scroll / high)); i < last; i++) {
        const id = rows[i]?.id, value = id === undefined ? undefined : values.of.get(id);
        if (!value) continue;
        const band = rowBox(strip, i);
        // Share backgrounds in the ordinary column still fill the cell.
        const top = dense || value.share === undefined ? band.top / ratio : snap(i * high - scroll);
        const bottom = dense || value.share === undefined ? (band.top + band.height) / ratio : snap((i + 1) * high - scroll);
        if (value.share !== undefined && Number.isFinite(value.share) && value.share > 0) {
          ctx.fillStyle = barColor;
          ctx.fillRect(x + (dense ? inset : 0), top, snap(barWidth * Math.min(1, value.share)), bottom - top);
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
        const entry = rows[row], value = entry && values.of.get(entry.id);
        if (!value?.text) continue;
        const left = x + inset, width = COLUMN_WIDTH - inset - SIDE_PADDING;
        const center = top - scroll + Math.max(NAME_PITCH, high) / 2;
        ctx.font = ink.font();
        const text = entry?.heading && ctx.measureText(value.text).width <= width ? value.text : value.shortText ?? value.text;
        const annotation = value.annotation;
        if (paired && !entry?.heading) {
          const offset = high >= NAME_PAIR_HEIGHT ? NAME_PITCH / 2 : 0;
          label(ctx, text, left, center + offset, width, ink);
          if (offset && annotation) label(ctx, annotation.text, left, center - offset, width, ink, annotation.warning);
        } else if (!annotation) {
          label(ctx, text, left, center, width, ink);
        } else if (high >= NAME_PAIR_HEIGHT) {
          label(ctx, text, left, center + NAME_PITCH / 2, width, ink);
          label(ctx, annotation.text, left, center - NAME_PITCH / 2, width, ink, annotation.warning);
        } else {
          const annotationWidth = ctx.measureText(annotation.text).width;
          label(ctx, text, left, center, width - annotationWidth - SIDE_PADDING, ink);
          label(ctx, annotation.text, left + width - annotationWidth, center, annotationWidth, ink, annotation.warning);
        }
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
        const { ratio } = frame;
        const band = rowBox(drawn.strip, selected);
        ctx.fillStyle = ink.color(COLORS.selected);
        ctx.fillRect(x + SIDE_PADDING, band.top / ratio, Math.round(DENSE_BAR_WIDTH * Math.min(1, share) * ratio) / ratio, band.height / ratio);
      }
      for (const { row, center, anchor } of labels) {
        const id = drawn?.rows[row]?.id, value = id === undefined || x >= frame.width ? undefined : drawn?.values.of.get(id);
        const width = gutterLabelWidth - DENSE_NAME_LEADER_WIDTH - SIDE_PADDING;
        label(ctx, [nameAt(row), value?.shortText ?? value?.text].filter(Boolean).join(' · '), SIDE_PADDING, center, width, ink);
        leader(ctx, gutterLabelWidth, gutterLabelWidth - DENSE_NAME_LEADER_WIDTH, anchor, center, ink);
      }
      ctx.restore();
    },
    restyle() { shortText.clear(); },
    clear() { drawn = undefined; active = []; },
    clearActive() { active = []; },
    activeNameAt(y: number) { return denseRowAt(active, y); },
    hover(x: number, y: number): TimelineHover {
      if (!drawn || x < columnStart(drawn.frame) || x >= drawn.frame.width || y < 0 || y >= drawn.frame.height) return { text: null, ofFrame: false };
      const { frame, rows, strip, values } = drawn;
      const row = rowAtPixel(y, frame, strip.rowHeight);
      const id = rows[row]?.id, text = id === undefined ? '' : rowValueText(values, id);
      return { text: text || null, ofFrame: text ? 'recheck' : false };
    },
  };
}
