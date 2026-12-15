import { graphic } from 'echarts/core';
import type { CustomSeriesOption } from 'echarts/charts';
import type { ChartOptionInput } from './buildChartOption';
import type { LaneLayout } from './chartLanes';
import { chartPointKey, statusBacking, statusBorderColor, statusRing, type ChartStatus } from './chartStatus';
import { toMs } from './analysisChartShared';
import { barRadius, chartMarkFontSize, CHART_MARKS, selectionRing } from './chartMarks';
import { helperSeriesId } from './helperSeriesId';
import { itemAt } from '../itemAt';
import type { LabelRect } from './chartValueLabels';
import { barSelectionBleed, barSelectionClip, barSelectionOutline, fallbackStackLabel, fittedStackLabel, type BarOverlayElement, type BarRenderItem, type SelectedBarDecoration } from './barSelectionPaint';

// The native bars' layout (CHART_ECHARTS_THEME), so each ring sits on its bar.
const { barMaxWidth: BAR_MAX_WIDTH, barGap, barCategoryGap } = CHART_MARKS;
const BAR_GAP = parseFloat(barGap) / 100;
const CATEGORY_GAP = parseFloat(barCategoryGap) / 100;
const HIGHLIGHT_WIDTH = 2;
// ECharts axisBand's fallback band for a single value on a time axis.
const SINGLE_TIME_BAND_RATIO = 0.8;

// ECharts positions the native top label this far above the symbol perimeter.
const TOP_LABEL_DISTANCE = 5;

export type SelectedLineValue = { category: string; value: number; text: string };

type BarLabelSpace = {
  total?: { at: number; text: string; partial: boolean; gap: number; marker: number };
  rowLabel?: { at: number; width: number };
  marker?: { at: number; width: number };
};

function stackLimit(bars: ChartOptionInput['displayed'], lanes: LaneLayout | null, byIndex: boolean, x: string, index: number, sign: number) {
  let end = 0;
  for (const [slot, series] of bars.entries()) {
    const indexed = series.points[index];
    const value = byIndex || indexed?.[0] === x ? indexed?.[1] : series.points.find(([key]) => key === x)?.[1];
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.sign(value) !== sign) continue;
    end = lanes ? Math.max(end, itemAt(lanes.lanes, slot).start + value) : end + value;
  }
  return end;
}

/**
 * The status ring of every status bar piece (#2351): a border inside the piece, plus a backing just inside it where the
 * border cannot contrast with the fill. Both are sized from the real piece by `statusRing`, so a thin piece keeps its fill;
 * the native bar draws no status border. Bar chip highlights use this geometry as a separate stroke.
 */
export function barStatusBackingSeries(input: ChartOptionInput, statuses: ReadonlyMap<string, ChartStatus>, lanes: LaneLayout | null, highlightedValues: ReadonlySet<string>, nativeBarBorders: ReadonlyMap<string, number>, takenSeriesIds: Set<string>, roundsEnd: (series: ChartOptionInput['displayed'][number], x: string, value: number, index: number) => boolean = () => false, selectedBars: ReadonlyMap<string, ReadonlyMap<number, SelectedBarDecoration>> = new Map(), labelSpace?: (category: string) => BarLabelSpace, lineValues: readonly SelectedLineValue[] = []): CustomSeriesOption[] {
  if (!statuses.size && !highlightedValues.size && !selectedBars.size) return [];
  const bars = input.displayed.filter(s => input.horizontal || s.kind === 'bar');
  const count = input.stacked ? 1 : bars.length;
  const alignedByIndex = input.explicitStack && input.xType === 'time';
  const times = input.xType === 'time' ? [...new Set(bars.flatMap(s => s.points.map(([x]) => toMs(x))))].sort((a, b) => a - b) : [];
  const interval = times.reduce((min, x, index) => index === 0 ? min : Math.min(min, x - itemAt(times, index - 1)), Infinity);
  const fontSize = selectedBars.size ? chartMarkFontSize() : undefined;
  const hasHighlights = highlightedValues.size > 0 || selectedBars.size > 0;
  const needsStatusOrHighlight = statuses.size > 0 || highlightedValues.size > 0;
  const categoryIndexes = new Map(input.categories.map((x, index) => [x, index]));
  const byTime = input.xType === 'time';
  type FallbackCandidate = { category: number; start: number; end: number; selected?: SelectedBarDecoration;
    stroke?: string; backing?: string; highlighted: boolean; nativeBorder: number };
  type FallbackRow = { end: number; space?: BarLabelSpace; candidates: FallbackCandidate[] };
  type BarPiece = FallbackCandidate & { corners?: number[]; fallback?: FallbackRow };
  const labelRows = new Map<string, FallbackRow>();
  const sideKey = (x: string, index: number, value: number, axis: string | undefined) =>
    JSON.stringify([byTime ? index : x, Math.sign(value), input.rightAxis ? axis ?? 'left' : 'left']);
  return bars.map((series, slot) => {
    const n = input.displayed.indexOf(series);
    const previousBars = bars.slice(0, slot);
    const decoration = selectedBars.get(series.id);
    const indexes = needsStatusOrHighlight ? series.points.keys() : decoration?.keys();
    if (!indexes) return;
    const pieces = [...indexes].flatMap<BarPiece>(index => {
      const [x, value] = itemAt(series.points, index);
      const key = chartPointKey({ seriesId: series.id, x });
      const status = statuses.get(key);
      const selected = decoration?.get(index);
      const highlighted = highlightedValues.has(x) && !(input.exactPointOutline && selected?.replacesHighlight);
      if ((!status && !highlighted && !selected) || value === null || !Number.isFinite(value)) return [];
      const fill = itemAt(input.palette.series, n).fill;
      const backing = status && statusBacking(status, fill);
      const stroke = status && statusBorderColor(status, fill);
      // ECharts stacks time bars by data index. Keep the legacy geometry for status-only pieces.
      const stackByIndex = alignedByIndex || ((highlighted || selected) && input.xType === 'time');
      let start = 0;
      if (lanes) start = itemAt(lanes.lanes, n).start;
      else if (input.stacked) for (const previous of previousBars) {
        const aligned = previous.points[index];
        const v = stackByIndex || aligned?.[0] === x ? aligned?.[1] : previous.points.find(([category]) => category === x)?.[1];
        if (typeof v === 'number' && Number.isFinite(v) && (v >= 0) === (value >= 0)) start += v;
      }
      const category = input.xType === 'time' ? toMs(x) : categoryIndexes.get(x);
      if (category === undefined) return [];
      const piece: BarPiece = { category, start, end: start + value, corners: roundsEnd(series, x, value, index) ? barRadius(input.horizontal, value) : undefined,
        backing, stroke, selected, highlighted, nativeBorder: nativeBarBorders.get(key) ?? 0 };
      if (!selected?.label) return [piece];
      const rowKey = sideKey(x, index, value, series.axis);
      const fallback = labelRows.get(rowKey) ?? { end: stackLimit(bars, lanes, byTime, x, index, Math.sign(value)), space: labelSpace?.(x), candidates: [] };
      piece.fallback = fallback;
      fallback.candidates.push(piece);
      labelRows.set(rowKey, fallback);
      return [piece];
    });
    if (!pieces.length) return;
    return { series, slot, decoration, pieces };
  }).flatMap(group => {
    if (!group) return [];
    const { series, slot, decoration, pieces } = group;
    const renderItem: BarRenderItem = (params, api) => {
      const pieceIndex = Number(api.value(3));
      const category = Number(api.value(0));
      const start = Number(api.value(1)); const end = Number(api.value(2));
      const layouts = api.barLayout?.({ count, barMaxWidth: BAR_MAX_WIDTH, barMinWidth: 1, barGap, barCategoryGap });
      let layout: { width: number; offset: number } | undefined = layouts?.[input.stacked ? 0 : slot];
      if (!layout) {
        // Time axes do not expose barLayout. Use the same minimum interval and category gap.
        const singleTimeHighlight = hasHighlights && times.length === 1;
        let band: number;
        if (singleTimeHighlight) {
          const plot = params.coordSys;
          if (!plot || !('width' in plot) || typeof plot.width !== 'number') return;
          band = plot.width * SINGLE_TIME_BAND_RATIO;
        } else {
          const size = api.size?.([interval, 0]);
          if (!Array.isArray(size)) return;
          band = Math.abs(size[0] ?? NaN);
        }
        const width = Math.max(1, Math.min(BAR_MAX_WIDTH, band * (1 - CATEGORY_GAP) / (count + (count - 1) * BAR_GAP)));
        const totalWidth = width * (count + (count - 1) * BAR_GAP);
        const slotIndex = alignedByIndex || (input.stacked && hasHighlights) ? 0 : slot;
        layout = { width, offset: -totalWidth / 2 + slotIndex * width * (1 + BAR_GAP) };
      }
      const piece = itemAt(pieces, pieceIndex);
      const { width, offset } = layout;
      const pieceBounds = ({ category, start, end }: FallbackCandidate) => {
        const [fromX = NaN, fromY = NaN] = api.coord(input.horizontal ? [start, category] : [category, start]);
        const [toX = NaN, toY = NaN] = api.coord(input.horizontal ? [end, category] : [category, end]);
        return input.horizontal
          ? { x: Math.min(fromX, toX), y: fromY + offset, width: Math.abs(toX - fromX), height: width }
          : { x: fromX + offset, y: Math.min(fromY, toY), width, height: Math.abs(toY - fromY) };
      };
      const full = pieceBounds(piece);
      const rect = (inset: number) => ({ x: full.x + inset, y: full.y + inset,
        width: Math.max(0, full.width - 2 * inset), height: Math.max(0, full.height - 2 * inset),
        r: piece.corners?.map(radius => Math.max(0, radius - inset)) });
      const cueGeometry = (candidate: FallbackCandidate, shape: LabelRect) => {
        const shortSide = Math.min(shape.width, shape.height);
        const statusInset = Math.min(candidate.nativeBorder, shortSide / 4);
        const ring = statusRing(shortSide - 2 * statusInset);
        const backing = candidate.backing ? ring.backing : 0;
        const occupied = candidate.nativeBorder + (candidate.stroke ? ring.border + backing : 0);
        const edgeRoom = Math.min(occupied, shortSide / 4);
        const highlight = candidate.highlighted ? Math.min(HIGHLIGHT_WIDTH, (shortSide - 2 * edgeRoom) / 4) : 0;
        return { shortSide, statusInset, border: ring.border, backing, edgeRoom, highlight };
      };
      const { shortSide, statusInset, border, backing, edgeRoom, highlight } = cueGeometry(piece, full);
      const children: BarOverlayElement[] = [
        ...(piece.backing && backing ? [{ type: 'rect' as const, shape: rect(statusInset + border + backing / 2), style: { fill: 'none', stroke: piece.backing, lineWidth: backing }, blur: { style: { opacity: 1 } } }] : []),
        ...(piece.stroke ? [{ type: 'rect' as const, ignore: !border, shape: rect(statusInset + border / 2), style: { fill: 'none', stroke: piece.stroke, lineWidth: border }, blur: { style: { opacity: 1 } } }] : []),
      ];
      if (piece.highlighted && shortSide > 0) {
        // Keep the highlight inside the existing cue and leave room for the fill.
        const lineWidth = highlight;
        children.push({
          type: 'rect', shape: rect(edgeRoom + lineWidth / 2),
          style: { fill: 'none', stroke: input.palette.selection, lineWidth, lineDash: [4, 2] },
        });
      }
      const plot = params.coordSys?.type === 'cartesian2d' ? params.coordSys as LabelRect & typeof params.coordSys : undefined;
      const visible = piece.selected && plot && graphic.clipRectByRect(full, plot);
      const bleed = piece.selected ? barSelectionBleed(piece.selected.innerStroke) : 0;
      if (piece.selected && visible?.width && visible.height) {
        children.push(...barSelectionOutline(full, piece.corners, input.palette, piece.selected.innerStroke));
        const fontFor = api.font;
        if (piece.selected.label && plot && fontFor) {
          const font = fontFor({ fontSize });
          const fit = (candidate: FallbackCandidate, shape: LabelRect, cue: ReturnType<typeof cueGeometry>) => {
            const selected = candidate.selected;
            if (!selected?.label) return;
            const edge = cue.edgeRoom + cue.highlight;
            const reserve = selected.replacesHighlight
              ? Math.min(HIGHLIGHT_WIDTH, (cue.shortSide - 2 * edge) / 4)
              : Math.min(selectionRing(true), cue.shortSide / 4);
            return fittedStackLabel({ label: selected.label, piece: shape, plot, border: edge + reserve,
              hasStatus: Boolean(candidate.stroke), font });
          };
          const fitted = fit(piece, full, { shortSide, statusInset, border, backing, edgeRoom, highlight });
          if (fitted) children.push(fitted);
          else if (piece.fallback) {
            const row = piece.fallback;
            const requests = row.candidates.filter(candidate => {
              if (candidate === piece) return true;
              const shape = pieceBounds(candidate);
              const visible = graphic.clipRectByRect(shape, plot);
              return visible?.width && visible.height && !fit(candidate, shape, cueGeometry(candidate, shape));
            });
            const horizontal = input.horizontal;
            const axis = horizontal ? 0 : 1;
            const direction = (horizontal ? 1 : -1) * Math.sign(end - start);
            const positionAt = (value: number) => itemAt(api.coord(horizontal ? [value, category] : [category, value]), axis);
            const freeFrom = positionAt(row.end) + direction * bleed;
            const size = input.xType === 'time' ? interval : 1;
            let band: number | undefined;
            if (times.length === 1) band = plot.width * SINGLE_TIME_BAND_RATIO;
            else {
              const pitch = api.size?.(horizontal ? [0, size] : [size, 0]);
              if (Array.isArray(pitch)) band = Math.abs(itemAt(pitch, horizontal ? 1 : 0));
            }

            const obstacles: { start: number; end: number }[] = [];
            const space = row.space;
            if (horizontal && space?.total) {
              const { at, text, partial, gap, marker } = space.total;
              const font = fontFor({ fontSize, fontWeight: partial ? 'normal' : 'bold', fontStyle: partial ? 'italic' : 'normal' });
              const width = new graphic.Text({ style: { text, font } }).getBoundingRect().width;
              const anchor = positionAt(at);
              obstacles.push({ start: anchor - marker / 2, end: anchor + gap + width });
            }
            if (horizontal && space?.rowLabel) {
              const anchor = positionAt(space.rowLabel.at);
              obstacles.push({ start: anchor, end: anchor + space.rowLabel.width });
            }
            if (space?.marker) {
              const anchor = positionAt(space.marker.at);
              obstacles.push({ start: anchor - space.marker.width / 2, end: anchor + space.marker.width / 2 });
            }
            const occupied = lineValues.length ? lineValues.flatMap(line => {
              const lineCategory = byTime ? toMs(line.category) : categoryIndexes.get(line.category);
              if (lineCategory === undefined) return [];
              const [x = NaN, y = NaN] = api.coord([lineCategory, line.value]);
              if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
              const font = fontFor({});
              const text = new graphic.Text({ style: { text: line.text, font } }).getBoundingRect();
              // Reserve the symbol border and its hover growth as well as the value.
              const radius = CHART_MARKS.selectedPointSize / 2 + selectionRing(true);
              const mark = { x: x - radius, y: y - radius, width: 2 * radius, height: 2 * radius };
              if (!graphic.clipRectByRect(mark, plot)) return [];
              return [mark, { x: x - text.width / 2, y: y - radius - TOP_LABEL_DISTANCE - text.height,
                width: text.width, height: text.height + radius }];
            }) : [];
            if (band !== undefined && Number.isFinite(band)) children.push(...fallbackStackLabel(piece.selected.label, full, plot, font, input.palette,
              { horizontal, direction, end: freeFrom, band, position: requests.indexOf(piece), count: requests.length, obstacles, occupied }));
          }
        }
      }
      if (!children.length) return;
      // Selected bars can extend a stroke beyond a fully visible edge. Preserve plot clipping for status and range cuts.
      const clipPath = decoration && plot ? barSelectionClip(full, plot, bleed) : undefined;
      return { type: 'group', children, ...(clipPath ? { clipPath } : {}) };
    };
    return [{
      id: helperSeriesId(slot === 0 ? '__statusBarBacking' : `__statusBarBacking-${slot}`, takenSeriesIds), type: 'custom', silent: true, animation: false, clip: !decoration, z: 3,
      tooltip: { show: false }, ...(input.rightAxis && series.axis === 'right' ? { yAxisIndex: 1 } : {}),
      encode: input.horizontal ? { x: [1, 2], y: 0 } : { x: 0, y: [1, 2] },
      // Expose selected text and paint to drawing equality, which deliberately skips function closures.
      data: pieces.map((p, index) => [p.category, p.start, p.end, index,
        ...(p.selected ? [p.selected.label?.text ?? null, p.selected.label?.ink ?? null, p.selected.label?.series ?? null,
          p.selected.label?.fill ?? null, p.selected.innerStroke ?? null, input.palette.selection, input.palette.labelSurface, input.palette.totalText,
          p.fallback?.end ?? null, p.fallback?.candidates.length ?? null, JSON.stringify(p.fallback?.space) ?? null, fontSize] : [])]), renderItem,
    }];
  });
}
