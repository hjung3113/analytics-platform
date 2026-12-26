import { graphic } from 'echarts/core';
import type { CustomSeriesOption } from 'echarts/charts';
import type { ChartOptionInput } from './buildChartOption';
import type { LaneLayout } from './chartLanes';
import { chartPointKey, statusBacking, statusBorderColor, statusRing, type ChartStatus } from './chartStatus';
import { toMs } from './analysisChartShared';
import { BAR_STATUS_OUTLINE, barMaxWidthFor, barRadius, chartMarkFontSize, CHART_MARKS, selectionRing, trimStackedPieceRect } from './chartMarks';
import { helperSeriesId } from './helperSeriesId';
import { itemAt } from '../itemAt';
import type { LabelRect } from './chartValueLabels';
import { barSelectionBleed, barSelectionClip, barSelectionOutline, fittedStackLabel, stackLabelRoom, stackValueChips, type BarOverlayElement, type BarRenderItem, type SelectedBarDecoration } from './barSelectionPaint';

// The native bars' layout (CHART_MARKS), so each ring sits on its bar.
const { barGap, barCategoryGap } = CHART_MARKS;
const BAR_GAP = parseFloat(barGap) / 100;
const CATEGORY_GAP = parseFloat(barCategoryGap) / 100;
const HIGHLIGHT_WIDTH = 2;
// ECharts axisBand's fallback band for a single value on a time axis.
const SINGLE_TIME_BAND_RATIO = 0.8;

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
export function barStatusBackingSeries(input: ChartOptionInput, statuses: ReadonlyMap<string, ChartStatus>, lanes: LaneLayout | null, highlightedValues: ReadonlySet<string>, nativeBarBorders: ReadonlyMap<string, number>, takenSeriesIds: Set<string>, roundsEnd: (series: ChartOptionInput['displayed'][number], x: string, value: number, index: number) => boolean = () => false, selectedBars: ReadonlyMap<string, ReadonlyMap<number, SelectedBarDecoration>> = new Map()): CustomSeriesOption[] {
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
  type BarPiece = { category: number; start: number; end: number; touchesEarlier: boolean; selected?: SelectedBarDecoration;
    stroke?: string; backing?: string; highlighted: boolean; nativeBorder: number; corners?: number[]; /** The side of the row, and where its stack ends. */ row?: { key: string; end: number } };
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
      let touchesEarlier = false;
      if (lanes) start = itemAt(lanes.lanes, n).start;
      else if (input.stacked) for (const previous of previousBars) {
        const aligned = previous.points[index];
        const v = stackByIndex || aligned?.[0] === x ? aligned?.[1] : previous.points.find(([category]) => category === x)?.[1];
        if (typeof v === 'number' && Number.isFinite(v) && (v >= 0) === (value >= 0)) {
          start += v;
          if (v !== 0 && (!byTime || aligned?.[0] === x)) touchesEarlier = true;
        }
      }
      const category = input.xType === 'time' ? toMs(x) : categoryIndexes.get(x);
      if (category === undefined) return [];
      const piece: BarPiece = { category, start, end: start + value, touchesEarlier, corners: roundsEnd(series, x, value, index) ? barRadius(input.horizontal, value) : undefined,
        backing, stroke, selected, highlighted, nativeBorder: nativeBarBorders.get(key) ?? 0 };
      if (selected?.label) piece.row = { key: sideKey(x, index, value, series.axis), end: stackLimit(bars, lanes, byTime, x, index, Math.sign(value)) };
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
      const barMaxWidth = barMaxWidthFor(input.horizontal);
      const layouts = api.barLayout?.({ count, barMaxWidth, barMinWidth: 1, barGap, barCategoryGap });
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
        const width = Math.max(1, Math.min(barMaxWidth, band * (1 - CATEGORY_GAP) / (count + (count - 1) * BAR_GAP)));
        const totalWidth = width * (count + (count - 1) * BAR_GAP);
        const slotIndex = alignedByIndex || (input.stacked && hasHighlights) ? 0 : slot;
        layout = { width, offset: -totalWidth / 2 + slotIndex * width * (1 + BAR_GAP) };
      }
      const piece = itemAt(pieces, pieceIndex);
      const { width, offset } = layout;
      const [fromX = NaN, fromY = NaN] = api.coord(input.horizontal ? [start, category] : [category, start]);
      const [toX = NaN, toY = NaN] = api.coord(input.horizontal ? [end, category] : [category, end]);
      const rawFull = input.horizontal
        ? { x: Math.min(fromX, toX), y: fromY + offset, width: Math.abs(toX - fromX), height: width }
        : { x: fromX + offset, y: Math.min(fromY, toY), width, height: Math.abs(toY - fromY) };
      const minLen = CHART_MARKS.barMinLength;
      const enforceMin = !input.stacked || lanes !== null;
      const sizedFull = enforceMin
        ? input.horizontal
          ? rawFull.width < minLen ? { ...rawFull, x: end < start ? fromX - minLen : fromX, width: minLen } : rawFull
          : rawFull.height < minLen ? { ...rawFull, y: end < start ? fromY : fromY - minLen, height: minLen } : rawFull
        : rawFull;
      const full = trimStackedPieceRect(sizedFull, { horizontal: input.horizontal, positive: end >= start, touchesEarlier: piece.touchesEarlier });
      const rect = (inset: number) => ({ x: full.x + inset, y: full.y + inset,
        width: Math.max(0, full.width - 2 * inset), height: Math.max(0, full.height - 2 * inset),
        r: piece.corners?.map(radius => Math.max(0, radius - inset)) });
      const shortSide = Math.min(full.width, full.height);
      const statusInset = Math.min(piece.nativeBorder, shortSide / 4);
      const ring = statusRing(shortSide - 2 * statusInset);
      const { border } = ring;
      const backing = piece.backing ? ring.backing : 0;
      const edgeRoom = Math.min(piece.nativeBorder + (piece.stroke ? border + backing : 0), shortSide / 4);
      const highlight = piece.highlighted ? Math.min(HIGHLIGHT_WIDTH, (shortSide - 2 * edgeRoom) / 4) : 0;
      // The engine keeps the name of the element that stood in the same position before, so each stroke has a position of its own, drawn or not.
      const stroke = (paint: string | undefined, lineWidth: number, inset: number, cue: { name?: string; lineDash?: number[] }): BarOverlayElement => ({
        type: 'rect', name: cue.name, ignore: !paint || !(lineWidth > 0), shape: rect(inset + lineWidth / 2), style: { fill: 'none', stroke: paint, lineWidth, lineDash: cue.lineDash }, ...(cue.name ? { blur: { style: { opacity: 1 } } } : {}),
      });
      const children = [stroke(piece.backing, backing, statusInset + border, { name: BAR_STATUS_OUTLINE }), stroke(piece.stroke, border, statusInset, { name: BAR_STATUS_OUTLINE })];
      // Keep the highlight inside the existing cue and leave room for the fill.
      if (piece.highlighted || piece.selected) children.push(stroke(piece.highlighted ? input.palette.selection : undefined, highlight, edgeRoom, { lineDash: [4, 2] }));
      const plot = params.coordSys?.type === 'cartesian2d' ? params.coordSys as LabelRect & typeof params.coordSys : undefined;
      const visible = piece.selected && plot && graphic.clipRectByRect(full, plot);
      const bleed = piece.selected ? barSelectionBleed(piece.selected.innerStroke) : 0;
      if (piece.selected && visible?.width && visible.height) {
        children.push(...barSelectionOutline(full, piece.corners, input.palette, piece.selected.innerStroke));
        const fontFor = api.font;
        if (piece.selected.label && piece.row && plot && fontFor) {
          const { selected: { label, replacesHighlight }, row } = piece;
          const font = fontFor({ fontSize });
          const edge = edgeRoom + highlight;
          const reserve = replacesHighlight ? Math.min(HIGHLIGHT_WIDTH, (shortSide - 2 * edge) / 4) : Math.min(selectionRing(true), shortSide / 4);
          const fitted = fittedStackLabel({ row: row.key, label, piece: full, plot, border: edge + reserve, hasStatus: Boolean(piece.stroke), font });
          if (fitted) children.push(fitted);
          const { horizontal } = input;
          const direction = Math.sign(end - start);
          const size = input.xType === 'time' ? interval : 1;
          let band: number | undefined;
          if (times.length === 1) band = plot.width * SINGLE_TIME_BAND_RATIO;
          else {
            const pitch = api.size?.(horizontal ? [0, size] : [size, 0]);
            if (Array.isArray(pitch)) band = Math.abs(itemAt(pitch, horizontal ? 1 : 0));
          }
          if (band !== undefined && Number.isFinite(band)) {
            const stackEnd = horizontal ? itemAt(api.coord([row.end, category]), 0) : -itemAt(api.coord([category, row.end]), 1);
            children.push(...stackValueChips(row.key, label, font, input.palette, stackLabelRoom(full, plot, { horizontal, direction, band, end: stackEnd + direction * bleed })));
          }
        }
      }
      if (!piece.stroke && children.every(({ ignore }) => ignore)) return;
      // Selected bars can extend a stroke beyond a fully visible edge. Preserve plot clipping for status and range cuts.
      const clipPath = decoration && plot ? barSelectionClip(full, plot, bleed) : undefined;
      // The engine hands an element the place of the one that stood in its position before, and that can be a chip.
      return { type: 'group', children: decoration ? children.map(child => ({ x: 0, y: 0, ...child })) : children, ...(clipPath ? { clipPath } : {}) };
    };
    return [{
      id: helperSeriesId(slot === 0 ? '__statusBarBacking' : `__statusBarBacking-${slot}`, takenSeriesIds), type: 'custom', silent: true, animation: false, clip: !decoration, z: 3,
      tooltip: { show: false }, ...(decoration ? { stackValues: true } : {}), ...(input.rightAxis && series.axis === 'right' ? { yAxisIndex: 1 } : {}),
      encode: input.horizontal ? { x: [1, 2], y: 0 } : { x: 0, y: [1, 2] },
      // Expose selected text and paint to drawing equality, which deliberately skips function closures.
      data: pieces.map((p, index) => [p.category, p.start, p.end, index,
        ...(p.selected ? [p.selected.label?.text ?? null, p.selected.label?.ink ?? null, p.selected.label?.series ?? null,
          p.selected.label?.fill ?? null, p.selected.innerStroke ?? null, input.palette.selection, input.palette.labelSurface, input.palette.totalText,
          p.row?.end ?? null, fontSize] : [])]), renderItem,
    }];
  });
}
