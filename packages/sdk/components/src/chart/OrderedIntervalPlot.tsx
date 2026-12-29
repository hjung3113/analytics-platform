import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMessages, type Lang } from '@ap/kernel';
import { CHART_MESSAGES } from './messages';
import { isThemeColorToken, readColorToken, type ThemeColorToken } from '@ap/ui/theme';
import {
  intervalShape,
  orderTicks,
  orderX,
  ORDER_GUTTER,
  ORDER_ROW_HEIGHT,
  placeAxisTexts,
  visibleOrderedItems,
  visiblePartialGaps,
} from './orderedIntervalGeometry';
import { ChartUnavailable, reportChartUnavailable } from './ChartUnavailable';
import type { OrderedIntervalTrackProps, OrderedTrackItem } from './orderedIntervalTypes';
import { RANGE_BRUSH_DRAG_THRESHOLD, type AxisRange } from './useRangeBrush';
import { CHART_MARKS, DENSITY_STRIP_TOKEN, fillTimelineRect, paintDensityStrip, paintRangeBand, strokeTimelineRect, timelineCorners, timelineRowInset } from './chartMarks';
import { densityBins } from './laneTimelineGeometry';
import {
  computeDenseRow,
  DENSE_TRACK_TOKEN,
  formatDenseBinTooltip,
  hitPaintedDenseRow,
  layoutDenseRow,
  paintDenseBins,
  sameDenseRowPieces,
  type DenseRowPieces,
  type PaintedDenseRow,
} from './denseIntervalBins';
import { fitName, fitRowNames } from './chartTextFit';
import { elementTextFont, useChartFontGeneration } from './chartTextMeasure';
import { itemAt } from '../itemAt';
import { useSameValue } from './chartDrawing';
import { clearGutterName, showGutterName } from './gutterName';
import { useShownInputs } from './usePanelShown';

export type OrderedDenseModel = {
  byLane: ReadonlyMap<string, DenseRowPieces>;
  stateTokens: readonly ThemeColorToken[];
  stateLabels: readonly string[];
};

type PlotProps = Pick<
  OrderedIntervalTrackProps,
  | 'ariaLabel'
  | 'states'
  | 'lanes'
  | 'formatTime'
  | 'markers'
  | 'axis'
  | 'axisLabel'
  | 'height'
  | 'partialGaps'
> & {
  formatTick: (order: number) => string;
  items: readonly OrderedTrackItem[];
  pointOrders: readonly number[];
  domain: [number, number];
  knownRange: [number, number];
  denseModel: OrderedDenseModel;
  lang: Lang;
  view: [number, number];
  selected: string | null;
  focused: string | null;
  showFocus: boolean;
  onPointerInteract?: () => void;
  onDensityStripChange?: (drawn: boolean) => void;
  onDenseChange?: (dense: boolean) => void;
  onDenseInvalidate?: () => void;
  timeLabels: boolean;
  brushMode: boolean;
  brush: AxisRange | null;
  focusedLane: number;
  laneReveal: number;
  /** Counts the presses of Escape: each one drops the held gesture. */
  gestureClears: number;
  onHover: (item: OrderedTrackItem | null, x: number, y: number, binText?: string) => void;
  onSelect: (item: OrderedTrackItem) => void;
  onView: (view: [number, number]) => void;
  onBrush: (from: number, to: number) => void;
  onZoom: (factor: number, anchor?: number) => void;
};
// The axis from the top: tick text (13), two caption rows, then the point density strip on the plot. Baselines are 15–16px apart and the lower
// caption row ends 4px above the strip, so no caption touches the ticks or the strip (#4656).
const CAPTION_BASELINES = { upper: 28, lower: 44 };
const DENSITY_STRIP_HEIGHT = CHART_MARKS.densityStripHeight;
const AXIS_HEIGHT = CAPTION_BASELINES.lower + 4 + DENSITY_STRIP_HEIGHT;
const { timelineGapLabelPadding: gapLabelPadding, timelineGapLabelRowHeight: gapLabelRowHeight } = CHART_MARKS;
function orderedIntervalEdges(items: readonly OrderedTrackItem[]) {
  const lanes = new Map<string, { starts: Set<number>; ends: Set<number> }>();
  for (const item of items) {
    if (item.kind === 'point' || item.orderStart === item.orderEnd) continue;
    const edges = lanes.get(item.laneKey) ?? { starts: new Set<number>(), ends: new Set<number>() };
    edges.starts.add(item.orderStart);
    if (item.orderEnd !== undefined) edges.ends.add(item.orderEnd);
    lanes.set(item.laneKey, edges);
  }
  return lanes;
}
function plotFont(element: HTMLCanvasElement) {
  const { fontWeight, fontSize, fontFamily } = getComputedStyle(element);
  return `${fontWeight} ${fontSize} ${fontFamily}`;
}
/** The place of a name in the gutter: 8px from each side of it. */
const NAME_ROOM = { width: ORDER_GUTTER - 16, height: ORDER_ROW_HEIGHT };

type PlotTheme = { font: string; colors: ReadonlyMap<ThemeColorToken, string> };

function plotThemeMatches(element: HTMLCanvasElement, theme: PlotTheme) {
  if (plotFont(element) !== theme.font) return false;
  for (const [token, value] of theme.colors) {
    if (readColorToken(token, element) !== value) return false;
  }
  return true;
}

function samePlotRows<T>(
  previous: readonly T[] | undefined,
  next: readonly T[] | undefined,
  same: (a: T, b: T) => boolean,
) {
  return previous === next || (
    previous !== undefined && next !== undefined && previous.length === next.length &&
    previous.every((a, i) => {
      const b = itemAt(next, i);
      return a === b || same(a, b);
    })
  );
}

function sameMark(a: OrderedTrackItem, b: OrderedTrackItem) {
  return a.id === b.id && a.laneKey === b.laneKey && a.orderStart === b.orderStart &&
    a.orderEnd === b.orderEnd && a.kind === b.kind && a.state === b.state &&
    a.carryover === b.carryover;
}

function sameDenseModel(a: OrderedDenseModel, b: OrderedDenseModel): boolean {
  if (a === b) return true;
  if (
    a.stateTokens.length !== b.stateTokens.length ||
    a.stateLabels.length !== b.stateLabels.length ||
    a.byLane.size !== b.byLane.size
  ) return false;
  for (let i = 0; i < a.stateTokens.length; i++) {
    if (a.stateTokens[i] !== b.stateTokens[i] || a.stateLabels[i] !== b.stateLabels[i]) return false;
  }
  for (const [key, pa] of a.byLane) {
    const pb = b.byLane.get(key);
    if (!pb || !sameDenseRowPieces(pa, pb)) return false;
  }
  return true;
}

/** Draws only the current horizontal and vertical window; no per-item DOM nodes. */
export function OrderedIntervalPlot(props: PlotProps) {
  const m = useMessages(CHART_MESSAGES);
  const canvas = useRef<HTMLCanvasElement>(null);
  const axis = useRef<HTMLCanvasElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; order: number; view: [number, number]; plotWidth: number; pointer: number } | null>(null);
  useLayoutEffect(() => { drag.current = null; }, [props.gestureClears]);
  useEffect(() => {
    // The release of a drag may go to another window, and then nothing else would end it.
    const drop = () => {
      const held = drag.current; drag.current = null;
      if (held && canvas.current?.hasPointerCapture?.(held.pointer)) canvas.current.releasePointerCapture(held.pointer);
    };
    window.addEventListener('blur', drop);
    return () => { window.removeEventListener('blur', drop); };
  }, []);
  const windowCache = useRef<{
    items: readonly OrderedTrackItem[];
    lanes: PlotProps['lanes'];
    v0: number;
    v1: number;
    first: number;
    last: number;
    rows: Map<string, number>;
    intervalItems: OrderedTrackItem[];
    pointItems: OrderedTrackItem[];
    pointCounts: Map<string, number>;
    intervalEdges?: ReturnType<typeof orderedIntervalEdges>;
  } | null>(null);
  /** The names of the gutter, kept over zoom, pan and hover: only a new name or font measures them again. */
  const gutter = useRef<{ inputs: object | undefined; font: string; axis: string; rows: string[] } | null>(null);
  const binCache = useRef<{
    pointOrders: readonly number[];
    v0: number;
    v1: number;
    binCount: number;
    bins: number[];
  } | null>(null);
  const lastStripDrawn = useRef<boolean | null>(null);
  const stripObserver = useRef(props.onDensityStripChange);
  useEffect(() => { stripObserver.current = props.onDensityStripChange; }, [props.onDensityStripChange]);
  const lastDenseDrawn = useRef<boolean | null>(null);
  const denseObserver = useRef(props.onDenseChange);
  useEffect(() => { denseObserver.current = props.onDenseChange; }, [props.onDenseChange]);
  const denseInvalidateObserver = useRef(props.onDenseInvalidate);
  useEffect(() => { denseInvalidateObserver.current = props.onDenseInvalidate; }, [props.onDenseInvalidate]);
  const [width, setWidth] = useState(600);
  const [top, setTop] = useState(0);
  const [themeRevision, setThemeRevision] = useState(0);
  const fontGeneration = useChartFontGeneration({ enabled: true });
  // No canvas 2d context or no ResizeObserver (jsdom): the plot cannot draw, the track around it still renders (#1862).
  const [unavailable, setUnavailable] = useState(typeof ResizeObserver === 'undefined');
  // Context acquisition is caught until both contexts were acquired once; a later throw is a real error and propagates.
  const started = useRef(false);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') reportChartUnavailable(new Error('ResizeObserver is missing'));
  }, []);
  const [dpr, setDpr] = useState(() =>
    typeof window === 'undefined' ? 1 : Math.max(1, window.devicePixelRatio || 1),
  );
  const height = Math.max(24, Number.isFinite(props.height) ? (props.height ?? 288) : 288);
  const plotWidth = Math.max(1, width - ORDER_GUTTER);
  const {
    view, onZoom, items, pointOrders, lanes, markers, partialGaps, states, axisLabel, formatTick, selected, focused, showFocus, brush, domain, knownRange, denseModel, lang,
  } = props;
  const showTimeLabels = props.timeLabels && props.axis !== 'time';
  const formatTime = showTimeLabels ? props.formatTime : undefined;
  const gapLabel = m('intervalUnreceived');
  const labels = useSameValue(lanes.map(lane => lane.label));
  const nameInputs = useShownInputs({ labels, axisLabel, fontGeneration });
  const knownFrom = knownRange[0];
  const knownTo = knownRange[1];
  const layout = useMemo(
    () => ({
      view, width, height, top, plotWidth, dpr, fontGeneration, nameInputs,
      axisLabel, formatTick, showTimeLabels, formatTime, gapLabel, selected, focused, showFocus, brush, domain, knownFrom, knownTo, lang,
    }),
    [
      view, width, height, top, plotWidth, dpr, fontGeneration, nameInputs,
      axisLabel, formatTick, showTimeLabels, formatTime, gapLabel, selected, focused, showFocus, brush, domain, knownFrom, knownTo, lang,
    ],
  );
  type PaintedState = {
    layout: typeof layout; items: PlotProps['items']; pointOrders: readonly number[];
    lanes: PlotProps['lanes']; markers: PlotProps['markers']; partialGaps: PlotProps['partialGaps'];
    states: PlotProps['states']; denseModel: OrderedDenseModel;
    denseRows: Map<string, PaintedDenseRow>; gutterRows: readonly string[]; theme: PlotTheme;
  };
  const painted = useRef<PaintedState | null>(null);
  useEffect(() => {
    if (!window.matchMedia) return;
    let query: MediaQueryList;
    const subscribe = () => {
      query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      query.addEventListener('change', changed);
    };
    const changed = () => {
      query.removeEventListener('change', changed);
      setDpr(Math.max(1, window.devicePixelRatio || 1));
      subscribe();
    };
    subscribe();
    return () => query.removeEventListener('change', changed);
  }, []);
  useEffect(() => {
    const element = scroll.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setWidth(Math.max(240, element.clientWidth || 600)));
    observer.observe(element);
    const themeObserver = new MutationObserver(() => {
      const plot = canvas.current;
      const previous = painted.current;
      if (plot && previous && !plotThemeMatches(plot, previous.theme)) {
        setThemeRevision((n) => n + 1);
      }
    });
    for (let node = canvas.current?.parentElement; node; node = node.parentElement)
      themeObserver.observe(node, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'style'],
      });
    return () => {
      observer.disconnect();
      themeObserver.disconnect();
    };
  }, []);
  useEffect(() => {
    if (scroll.current) {
      scroll.current.style.height = `${height}px`;
    }
    if (spacer.current) spacer.current.style.height = `${props.lanes.length * ORDER_ROW_HEIGHT}px`;
  }, [height, props.lanes.length]);
  // Lane reveal belongs to ↑/↓ keyboard navigation only (16 §6): a mount, a view change or the `visible[0]` fallback never moves the scroll (#2026).
  const revealed = useRef(props.laneReveal);
  useEffect(() => {
    const element = scroll.current;
    if (!element || revealed.current === props.laneReveal) return;
    revealed.current = props.laneReveal;
    if (props.focusedLane < 0 || props.focusedLane >= props.lanes.length) return;
    const y = props.focusedLane * ORDER_ROW_HEIGHT;
    if (y < element.scrollTop) element.scrollTop = y;
    else if (y + ORDER_ROW_HEIGHT > element.scrollTop + height)
      element.scrollTop = y + ORDER_ROW_HEIGHT - height;
    setTop(element.scrollTop);
    // `focusedLane` is read at reveal time on purpose: only a new `laneReveal` token (set by the key handler) starts a reveal.
  }, [props.laneReveal, props.focusedLane, props.lanes.length, height]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (!(event.shiftKey || event.ctrlKey || event.metaKey) || !event.deltaY) return;
      event.preventDefault();
      const frame = painted.current;
      if (!frame) return;
      const { view: fv, plotWidth: fw } = frame.layout;
      const ratio = Math.max(0, Math.min(1, (event.clientX - element.getBoundingClientRect().left - ORDER_GUTTER) / fw));
      onZoom(event.deltaY > 0 ? 1.25 : 0.8, fv[0] + ratio * (fv[1] - fv[0]));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [onZoom]);
  useEffect(() => {
    const element = canvas.current;
    const header = axis.current;
    if (!element || !header) return;
    const previous = painted.current;
    // Compare response rows only at the same layout. Labels and other item metadata stay current in the handlers.
    if (
      previous?.layout === layout &&
      previous.states === states &&
      sameDenseModel(previous.denseModel, denseModel) &&
      samePlotRows(previous.pointOrders, pointOrders, (a, b) => a === b) &&
      samePlotRows(previous.lanes, lanes, (a, b) => a.laneKey === b.laneKey && a.label === b.label) &&
      samePlotRows(previous.markers, markers, (a, b) => a.order === b.order && a.kind === b.kind && a.label === b.label) &&
      samePlotRows(previous.partialGaps, partialGaps, (a, b) => a.orderStart === b.orderStart && a.orderEnd === b.orderEnd) &&
      samePlotRows(previous.items, items, sameMark) &&
      plotThemeMatches(element, previous.theme)
    ) {
      // The canvas already shows this data: a refresh of names alone still hands the new items to a click.
      previous.items = items;
      previous.lanes = lanes;
      previous.denseModel = denseModel;
      return;
    }

    const {
      view, width, height, top, plotWidth, dpr,
      axisLabel, formatTick, showTimeLabels, formatTime, gapLabel, selected, focused, showFocus, brush, nameInputs, domain, knownFrom, knownTo,
    } = layout;
    const setup = (target: HTMLCanvasElement, h: number) => {
      target.width = Math.round(width * dpr);
      target.height = Math.round(h * dpr);
      target.style.height = `${h}px`;
      let ctx: CanvasRenderingContext2D | null = null;
      try {
        ctx = target.getContext('2d');
      } catch (cause) {
        if (started.current) throw cause;
        reportChartUnavailable(cause);
      }
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, h);
      }
      return ctx;
    };
    const ctx = setup(element, height);
    // Time labels take the baseline of the upper caption row and move both rows down by one.
    const captionOffset = showTimeLabels ? 16 : 0;
    const axisHeight = AXIS_HEIGHT + captionOffset;
    const x = (order: number) => orderX(order, view, plotWidth);
    const gaps = visiblePartialGaps(partialGaps, view).map(gap => {
      const start = x(gap.orderStart);
      return { start, width: x(gap.orderEnd) - start };
    });
    const font = plotFont(element);
    if (ctx) ctx.font = font;
    const labelWidth = gaps.length ? (ctx?.measureText(gapLabel).width ?? Infinity) + gapLabelPadding * 2 : Infinity;
    const hasGapLabels = gaps.some(gap => gap.width >= labelWidth);
    const head = setup(header, axisHeight + (hasGapLabels ? gapLabelRowHeight : 0));
    if (!ctx || !head) {
      if (!started.current) reportChartUnavailable(new Error('Canvas 2d context is missing'));
      if (painted.current) {
        painted.current = null;
        denseInvalidateObserver.current?.();
      }
      setUnavailable(true);
      return;
    }
    started.current = true;
    const colors = new Map<ThemeColorToken, string>();
    const color = (name: ThemeColorToken | `--${ThemeColorToken}`) => {
      const token = (name.startsWith('--') ? name.slice(2) : name) as ThemeColorToken;
      if (!colors.has(token)) colors.set(token, readColorToken(token, element));
      return colors.get(token) ?? '';
    };
    head.font = font;
    head.fillStyle = color('--text-secondary');
    let names = gutter.current;
    if (names?.inputs !== nameInputs || names?.font !== font) {
      const textFont = elementTextFont(element);
      names = gutter.current = {
        inputs: nameInputs, font,
        axis: nameInputs?.axisLabel ? fitName(nameInputs.axisLabel, NAME_ROOM.width, [], textFont) : '',
        rows: nameInputs ? fitRowNames(nameInputs.labels, NAME_ROOM, textFont) : [],
      };
    }
    if (names.axis) head.fillText(names.axis, 8, 13);
    const ticks = orderTicks(view, plotWidth).map((tick) => {
      const text = formatTick(tick);
      const extra = formatTime?.(tick) ?? '';
      const w = Math.max(head.measureText(text).width, head.measureText(extra).width);
      return { text, extra, left: x(tick) - w / 2, width: w };
    });
    for (const { item: { text, extra }, left } of placeAxisTexts(ticks, width)) {
      head.fillText(text, left, 13, plotWidth);
      if (extra) head.fillText(extra, left, 28, plotWidth);
    }
    const first = Math.max(0, Math.floor(top / ORDER_ROW_HEIGHT));
    const last = Math.min(lanes.length, Math.ceil((top + height) / ORDER_ROW_HEIGHT));
    let win = windowCache.current;
    if (
      !win ||
      win.items !== items ||
      win.lanes !== lanes ||
      win.v0 !== view[0] ||
      win.v1 !== view[1] ||
      win.first !== first ||
      win.last !== last
    ) {
      const visibleLanes = lanes.slice(first, last);
      const visible = visibleOrderedItems(
        items,
        view,
        visibleLanes.map((lane) => lane.laneKey),
      );
      const rows = new Map(visibleLanes.map((lane, i) => [lane.laneKey, i + first]));
      const intervalItems: OrderedTrackItem[] = [];
      const pointItems: OrderedTrackItem[] = [];
      const pointCounts = new Map<string, number>();
      for (const item of visible) {
        if (item.kind === 'point') {
          pointItems.push(item);
          pointCounts.set(item.laneKey, (pointCounts.get(item.laneKey) ?? 0) + 1);
        } else {
          intervalItems.push(item);
        }
      }
      win = {
        items,
        lanes,
        v0: view[0],
        v1: view[1],
        first,
        last,
        rows,
        intervalItems,
        pointItems,
        pointCounts,
      };
      windowCache.current = win;
    }
    const { rows, intervalItems, pointItems, pointCounts } = win;
    const binCount = Math.max(1, Math.floor(plotWidth / 8));
    let binEntry = binCache.current;
    if (
      !binEntry ||
      binEntry.pointOrders !== pointOrders ||
      binEntry.v0 !== view[0] ||
      binEntry.v1 !== view[1] ||
      binEntry.binCount !== binCount
    ) {
      const bins = densityBins(pointOrders, view, binCount);
      binEntry = {
        pointOrders,
        v0: view[0],
        v1: view[1],
        binCount,
        bins,
      };
      binCache.current = binEntry;
    }
    const stripDrawn = paintDensityStrip(head, binEntry.bins, {
      left: ORDER_GUTTER,
      bottom: axisHeight,
      width: plotWidth,
      height: DENSITY_STRIP_HEIGHT,
      fill: color(DENSITY_STRIP_TOKEN),
    });
    if (stripDrawn !== lastStripDrawn.current) {
      lastStripDrawn.current = stripDrawn;
      stripObserver.current?.(stripDrawn);
    }
    ctx.fillStyle = color('--text-secondary');
    for (let row = first; row < last; row++)
      ctx.fillText(names.rows[row] ?? '', 8, row * ORDER_ROW_HEIGHT - top + 16);
    ctx.save();
    ctx.beginPath();
    ctx.rect(ORDER_GUTTER, 0, plotWidth, height);
    ctx.clip();
    for (const gap of gaps) {
      ctx.fillStyle = color('surface-sunken');
      ctx.fillRect(gap.start, 0, gap.width, height);
      if (!hasGapLabels) continue;
      // Extend the same shade into a caption row below all axis annotations and the density strip.
      head.fillStyle = ctx.fillStyle;
      head.fillRect(gap.start, axisHeight, gap.width, gapLabelRowHeight);
      if (gap.width >= labelWidth) {
        head.fillStyle = color('--text-secondary');
        head.fillText(gapLabel, gap.start + gapLabelPadding, axisHeight + gapLabelRowHeight - gapLabelPadding);
      }
    }
    const minRoundedWidth = CHART_MARKS.timelineRadius * 2;
    const rowInset = timelineRowInset(ORDER_ROW_HEIGHT);
    const bandHeight = ORDER_ROW_HEIGHT - rowInset * 2;
    const canRound = typeof ctx.roundRect === 'function' && bandHeight >= minRoundedWidth;
    const minSpan = Math.min(1, domain[1] - domain[0]);
    const denseClip: readonly [number, number] = [knownFrom, knownTo];
    const paintedDenseRows = new Map<string, PaintedDenseRow>();
    const stateColors = denseModel.stateTokens.map((t) => color(t));
    let neutralTrackColor: string | null = null;
    for (let rowIndex = first; rowIndex < last; rowIndex++) {
      const lane = lanes[rowIndex];
      if (!lane) continue;
      const pieces = denseModel.byLane.get(lane.laneKey);
      if (!pieces) continue;
      const denseRow = computeDenseRow(pieces, denseModel.stateTokens.length, view, plotWidth, domain[0], denseClip, minSpan, domain[1], partialGaps);
      if (!denseRow) continue;
      const paintedRow = layoutDenseRow(denseRow, { y: rowIndex * ORDER_ROW_HEIGHT - top + rowInset, height: bandHeight, left: ORDER_GUTTER, right: ORDER_GUTTER + plotWidth, top: 0, bottom: height, x });
      paintedDenseRows.set(lane.laneKey, paintedRow);
      neutralTrackColor ??= color(DENSE_TRACK_TOKEN);
      paintDenseBins(ctx, paintedRow, stateColors, neutralTrackColor);
    }
    const denseDrawn = [...paintedDenseRows.values()].some((row) => row.bins.length > 0);
    if (denseDrawn !== lastDenseDrawn.current) {
      lastDenseDrawn.current = denseDrawn;
      denseObserver.current?.(denseDrawn);
    }
    let focusOutline: { x: number; y: number; width: number; height: number; gap: boolean } | null = null;
    for (const item of intervalItems) {
      const isDense = paintedDenseRows.has(item.laneKey);
      const isSelected = item.id === selected;
      const isFocused = item.id === focused;
      if (isDense && !isSelected && !isFocused) continue;
      const y = (rows.get(item.laneKey) ?? 0) * ORDER_ROW_HEIGHT - top;
      const shape = intervalShape(item, view, plotWidth);
      const bandY = y + rowInset;
      let corners: number[] | undefined;
      if (!isDense) {
        const token = states[item.state]?.colorToken;
        ctx.fillStyle = color(token && isThemeColorToken(token) ? token : 'chart-no-data');
        if (canRound && shape.width >= minRoundedWidth) {
          win.intervalEdges ??= orderedIntervalEdges(intervalItems);
          const edges = win.intervalEdges.get(item.laneKey);
          corners = timelineCorners(shape.width, bandHeight, {
            start: item.orderStart >= view[0] && !item.carryover && !edges?.ends.has(item.orderStart),
            end: item.orderEnd !== undefined && item.orderEnd <= view[1] && !edges?.starts.has(item.orderEnd),
          });
        }
        if (corners) fillTimelineRect(ctx, shape.x, bandY, shape.width, bandHeight, corners);
        else ctx.fillRect(shape.x, bandY, shape.width, bandHeight);
        if (shape.outline) {
          ctx.strokeStyle = color('--border-strong');
          ctx.lineWidth = 1;
          if (corners) strokeTimelineRect(ctx, shape.x, bandY, shape.width, bandHeight, 0.5, corners);
          else ctx.strokeRect(shape.x + 0.5, bandY + 0.5, Math.max(0, shape.width - 1), Math.max(0, bandHeight - 1));
        }
        ctx.strokeStyle = color('--text-primary');
        ctx.lineWidth = 1.5;
        if (item.carryover) {
          ctx.beginPath();
          ctx.moveTo(shape.x + 5, y + 2);
          ctx.lineTo(shape.x + 1, y + 12);
          ctx.lineTo(shape.x + 5, y + 22);
          ctx.stroke();
        }
        if (shape.open) {
          ctx.setLineDash([2, 2]);
          ctx.beginPath();
          ctx.moveTo(shape.x + shape.width - 1, bandY);
          ctx.lineTo(shape.x + shape.width - 1, bandY + bandHeight);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      if (isSelected) {
        if (shape.width >= 10) {
          ctx.strokeStyle = color('surface-card');
          ctx.lineWidth = 2;
          strokeTimelineRect(ctx, shape.x, bandY, shape.width, bandHeight, 3, corners);
        }
        ctx.strokeStyle = color('chart-selection-outline');
        ctx.lineWidth = 2;
        const selectionWidth = Math.max(8, shape.width);
        strokeTimelineRect(ctx, shape.x - (selectionWidth - shape.width) / 2, bandY, selectionWidth, bandHeight, 1, corners);
      }
      if (isFocused && showFocus) {
        const fw = Math.max(8, shape.width);
        const fx = shape.x - (fw - shape.width) / 2;
        const x0 = Math.max(ORDER_GUTTER + 1, fx - 2);
        const x1 = Math.min(ORDER_GUTTER + plotWidth - 1, fx + fw + 2);
        const y0 = Math.max(1, bandY - 2);
        const y1 = Math.min(height - 1, bandY + bandHeight + 2);
        focusOutline = { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0), gap: shape.width >= 10 };
      }
    }
    for (const item of pointItems) {
      const y = (rows.get(item.laneKey) ?? 0) * ORDER_ROW_HEIGHT - top;
      const token = states[item.state]?.colorToken;
      ctx.fillStyle = color(token && isThemeColorToken(token) ? token : 'chart-no-data');
      const isSelected = item.id === selected;
      const isFocused = item.id === focused;
      if ((pointCounts.get(item.laneKey) ?? 0) * 24 > plotWidth && !isSelected && !isFocused)
        continue;
      const at = x(item.orderStart);
      const middle = y + ORDER_ROW_HEIGHT / 2;
      const radius = isSelected ? 5 : 3;
      ctx.beginPath();
      ctx.moveTo(at, middle - radius);
      ctx.lineTo(at + radius, middle);
      ctx.lineTo(at, middle + radius);
      ctx.lineTo(at - radius, middle);
      ctx.closePath();
      ctx.fill();
      if (isSelected) {
        ctx.strokeStyle = color('surface-card');
        ctx.lineWidth = 6;
        ctx.stroke();
      }
      ctx.strokeStyle = color(isSelected ? 'chart-selection-outline' : 'surface-card');
      ctx.lineWidth = isSelected ? 2 : 1;
      ctx.stroke();
      if (isFocused && showFocus) {
        const boxR = isSelected ? 8 : 6;
        const x0 = Math.max(ORDER_GUTTER + 1, at - boxR);
        const x1 = Math.min(ORDER_GUTTER + plotWidth - 1, at + boxR);
        const y0 = Math.max(1, middle - boxR);
        const y1 = Math.min(height - 1, middle + boxR);
        focusOutline = { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0), gap: true };
      }
    }
    if (focusOutline) {
      const r = CHART_MARKS.timelineRadius + 1;
      const focusCorners = typeof ctx.roundRect === 'function' && Math.min(focusOutline.width, focusOutline.height) >= r * 2
        ? [r, r, r, r]
        : undefined;
      if (focusOutline.gap) {
        ctx.strokeStyle = color('surface-card');
        ctx.lineWidth = 4;
        strokeTimelineRect(ctx, focusOutline.x, focusOutline.y, focusOutline.width, focusOutline.height, 0, focusCorners);
      }
      ctx.strokeStyle = color('focus-ring');
      ctx.lineWidth = 2;
      strokeTimelineRect(ctx, focusOutline.x, focusOutline.y, focusOutline.width, focusOutline.height, 0, focusCorners);
    }
    for (const marker of markers ?? [])
      if (marker.order >= view[0] && marker.order <= view[1]) {
        ctx.strokeStyle = color('--text-secondary');
        ctx.lineWidth = 1;
        ctx.setLineDash(marker.kind === 'boundary' ? [4, 3] : [1, 3]);
        ctx.beginPath();
        ctx.moveTo(x(marker.order), 0);
        ctx.lineTo(x(marker.order), height);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    // Marker captions stay in the axis, after all lines; no label plates over interval fills. The table and the summary name every marker,
    // also one whose caption has no room (#4658).
    const visibleMarkers = markers?.length
      ? markers.filter((marker) => marker.order >= view[0] && marker.order <= view[1])
      : [];
    if (visibleMarkers.length > 1) visibleMarkers.sort((a, b) => a.order - b.order);
    const captions = visibleMarkers
      .map((marker) => {
        const nearBoundary =
          marker.kind === 'inversion' &&
          markers?.some(
            (other) => other.kind === 'boundary' && Math.abs(x(other.order) - x(marker.order)) < 96,
          );
        const text = marker.kind === 'inversion' ? `↶ ${marker.label}` : marker.label;
        const row: keyof typeof CAPTION_BASELINES = nearBoundary ? 'upper' : 'lower';
        return { text, row, left: x(marker.order) + 3, width: head.measureText(text).width };
      })
      // A name with nothing to draw takes no room from its neighbour.
      .filter((caption) => caption.text.trim() !== '');
    head.fillStyle = color('--text-primary');
    for (const row of ['upper', 'lower'] as const)
      for (const { item, left } of placeAxisTexts(captions.filter((caption) => caption.row === row), width))
        head.fillText(item.text, left, CAPTION_BASELINES[row] + captionOffset, plotWidth);
    if (brush) {
      paintRangeBand(ctx, color('chart-selection-outline'), x(brush[0]), x(brush[1]), height);
    }
    ctx.restore();
    painted.current = { layout, lanes, items, pointOrders, states, markers, partialGaps, denseModel, denseRows: paintedDenseRows, gutterRows: names.rows, theme: { font, colors } };
    const pl = previous?.layout;
    if (
      previous && pl &&
      (pl.view[0] !== layout.view[0] || pl.view[1] !== layout.view[1] || pl.top !== layout.top || pl.plotWidth !== layout.plotWidth ||
        pl.height !== layout.height || pl.knownFrom !== layout.knownFrom || pl.knownTo !== layout.knownTo ||
        pl.domain[0] !== layout.domain[0] || pl.domain[1] !== layout.domain[1] || pl.lang !== layout.lang ||
        !sameDenseModel(previous.denseModel, denseModel) ||
        !samePlotRows(previous.lanes, lanes, (a, b) => a.laneKey === b.laneKey && a.label === b.label) ||
        !samePlotRows(previous.partialGaps, partialGaps, (a, b) => a.orderStart === b.orderStart && a.orderEnd === b.orderEnd))
    ) denseInvalidateObserver.current?.();
  }, [layout, lanes, items, pointOrders, states, markers, partialGaps, denseModel, themeRevision]);
  useEffect(() => {
    if (!unavailable) return;
    painted.current = null;
    if (lastStripDrawn.current !== false) { lastStripDrawn.current = false; stripObserver.current?.(false); }
    if (lastDenseDrawn.current !== false) { lastDenseDrawn.current = false; denseObserver.current?.(false); }
  }, [unavailable]);
  function activePainted(): PaintedState | null {
    const frame = painted.current;
    if (!frame) return null;
    const sameView = frame.layout.view[0] === view[0] && frame.layout.view[1] === view[1];
    if (
      !sameDenseModel(frame.denseModel, denseModel) ||
      !samePlotRows(frame.pointOrders, pointOrders, (a, b) => a === b) ||
      !samePlotRows(frame.lanes, lanes, (a, b) => a.laneKey === b.laneKey) ||
      (sameView && !samePlotRows(frame.items, items, sameMark))
    ) return null;
    return frame;
  }
  const orderAt = (clientX: number, left: number, v: readonly [number, number], pw: number) =>
    Math.max(v[0], Math.min(v[1], v[0] + ((clientX - left - ORDER_GUTTER) / pw) * (v[1] - v[0])));
  function position(event: React.PointerEvent<HTMLCanvasElement>, includeBinText: boolean) {
    const frame = activePainted();
    if (!frame) return null;
    const box = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - box.left, py = event.clientY - box.top;
    const { view: hitView, plotWidth: hitPlotWidth, top: hitTop, selected: hitSelected, focused: hitFocused } = frame.layout;
    const laneIndex = Math.floor((py + hitTop) / ORDER_ROW_HEIGHT);
    const lane = frame.lanes[laneIndex];
    const rowTop = laneIndex * ORDER_ROW_HEIGHT - hitTop;
    const rowInset = timelineRowInset(ORDER_ROW_HEIGHT);
    const inBand = py >= rowTop + rowInset && py <= rowTop + ORDER_ROW_HEIGHT - rowInset;
    const order = orderAt(event.clientX, box.left, hitView, hitPlotWidth);
    const laneItems = lane ? visibleOrderedItems(frame.items, hitView, [lane.laneKey]) : [];
    const dense = laneItems.filter(item => item.kind === 'point').length * 24 > hitPlotWidth;
    const hits =
      px < ORDER_GUTTER || !lane
        ? []
        : laneItems.filter((item) =>
            item.kind === 'point'
              ? (!dense || item.id === hitSelected || item.id === hitFocused) && Math.abs(orderX(item.orderStart, hitView, hitPlotWidth) - px) <= 5
              : inBand && item.orderStart <= order && (item.orderEnd ?? hitView[1]) >= order,
          );
    const pointHit = hits.filter((item) => item.kind === 'point').at(-1);
    const paintedDenseRow = lane && px >= ORDER_GUTTER ? frame.denseRows.get(lane.laneKey) : undefined;
    const hitBin = !pointHit && paintedDenseRow && lane ? hitPaintedDenseRow(paintedDenseRow, px, py) : null;
    const bin = hitBin && paintedDenseRow
      ? {
          range: hitBin.range,
          ...(includeBinText && lane ? {
            text: formatDenseBinTooltip(paintedDenseRow.row, hitBin, {
              laneName: lane.label, formatAxis: frame.layout.formatTick,
              stateLabel: (s) => frame.denseModel.stateLabels[s] ?? '', lang: frame.layout.lang,
            }),
          } : {}),
        }
      : null;
    const gutterRow = Math.floor((py + (scroll.current?.scrollTop ?? hitTop)) / ORDER_ROW_HEIGHT);
    return { hit: pointHit ?? (paintedDenseRow ? undefined : hits.at(-1)), bin, laneLabel: frame.lanes[gutterRow]?.label, fittedLabel: frame.gutterRows[gutterRow], inGutter: px < ORDER_GUTTER };
  }
  if (unavailable) return <ChartUnavailable height={height} />;
  return (
    <>
      <canvas ref={axis} aria-hidden className="block w-full t-caption" onPointerDown={props.onPointerInteract} />
      <div
        ref={scroll}
        data-ordered-scroll
        className="relative scrollbar-panel overflow-y-auto"
        onPointerDown={props.onPointerInteract}
        onScroll={(event) => {
          setTop(event.currentTarget.scrollTop);
          clearGutterName(canvas.current);
          props.onHover(null, 0, 0);
        }}
      >
        <div className="sticky top-0 h-0">
          <canvas
            ref={canvas}
            role="img"
            aria-label={props.ariaLabel}
            className="block w-full touch-pan-y t-caption"
            onPointerMove={(event) => {
              if (drag.current) return;
              const pos = position(event, true);
              if (!pos) {
                clearGutterName(event.currentTarget);
                props.onHover(null, 0, 0);
                return;
              }
              showGutterName(event.currentTarget, pos.inGutter ? pos.laneLabel : undefined, pos.fittedLabel);
              props.onHover(pos.hit ?? null, event.clientX, event.clientY, pos.bin?.text);
            }}
            onPointerLeave={(event) => {
              clearGutterName(event.currentTarget);
              props.onHover(null, 0, 0);
            }}
            onPointerDown={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              const frame = activePainted();
              // Another finger does not take over a drag the canvas still holds.
              if (drag.current && drag.current.pointer !== event.pointerId && event.currentTarget.hasPointerCapture?.(drag.current.pointer) !== false) return;
              if (event.button !== 0 || event.clientX - box.left < ORDER_GUTTER || !frame) return;
              const { view: startView, plotWidth: startPlotWidth } = frame.layout;
              drag.current = {
                x: event.clientX,
                order: orderAt(event.clientX, box.left, startView, startPlotWidth),
                view: [startView[0], startView[1]],
                plotWidth: startPlotWidth,
                pointer: event.pointerId,
              };
              event.currentTarget.setPointerCapture?.(event.pointerId);
              event.currentTarget.closest<HTMLElement>('section')?.focus({ preventScroll: true });
            }}
            onPointerUp={(event) => {
              const start = drag.current;
              if (!start || event.pointerId !== start.pointer) return;
              drag.current = null;
              if (Math.abs(event.clientX - start.x) > RANGE_BRUSH_DRAG_THRESHOLD) {
                const order = orderAt(event.clientX, event.currentTarget.getBoundingClientRect().left, start.view, start.plotWidth);
                if (props.brushMode) props.onBrush(start.order, order);
                else props.onView([start.view[0] + start.order - order, start.view[1] + start.order - order]);
              } else if (!props.brushMode) {
                const pos = position(event, false);
                if (pos?.hit) props.onSelect(pos.hit);
                else if (pos?.bin) props.onView(pos.bin.range);
              }
              if (event.currentTarget.hasPointerCapture?.(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={(event) => {
              if (drag.current?.pointer === event.pointerId) drag.current = null;
            }}
            onLostPointerCapture={(event) => {
              if (drag.current?.pointer === event.pointerId) drag.current = null;
            }}
          />
        </div>
        <div ref={spacer} className="pointer-events-none" />
      </div>
    </>
  );
}
