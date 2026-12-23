import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, BoxplotChart, CustomChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GraphicComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { cn, subscribeMotion } from '@ap/ui';
import { useThemeRevision } from '@ap/ui/theme';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { dockPanelRevealDeferred, observeDockPanelGeometry } from '../dock/panelGeometry';
import { itemAt } from '../itemAt';
import { isOptionObject, sameDrawing } from './chartDrawing';
import { baseTextStyle, token } from './chartTheme';
import type { BrushCursor, EChartInternalProps } from './EChart';
import { ChartUnavailable, reportChartUnavailable } from './ChartUnavailable';
import { CHART_HEIGHTS, CHART_MARKS, CHART_THEME_AXIS_KEYS, chartAxisTextStyle, chartEChartsTheme, chartMarkFontSize } from './chartMarks';
import { heatmapCellRadius, heatmapSymbol, heatmapSymbolSize } from './analysisChartGeometry';
import { createHeatmapColumnAxis } from './heatmapColumnAxis';
import { HeatmapColumnAxisContext, HeatmapGridContext, chartGridRect, heatmapColumnAxisHostByDom, heatmapGridByDom, heatmapHoverByDom, heatmapPlotWidthByGrid, heatmapSizeByGrid } from './heatmapGridContext';
import { useChartFontGeneration } from './chartTextMeasure';
import { hasFittedText } from './chartTextLayout';
import { keepsMarks, setOptionMode } from './optionMerge';
import { createEngine, inEnginePass } from './engineClose';
import { readPersonState, textWidthsChanged, watchGesture, watchMedia, watchTooltip, writePersonState, type PersonState } from './environmentRedraw';
import { gatePaint, redrawText, refreshReducedPaint, repaintText } from './chartMotion';
import { onFirstHover, splitHover } from './hoverLayer';
import { observe, observing } from '../observation';

// Add a shape to chartDrawMotion.test.tsx when registering a new series or component.
echarts.use([LineChart, BarChart, BoxplotChart, CustomChart, PieChart, ScatterChart, GraphicComponent, GridComponent, TooltipComponent, DataZoomComponent, BrushComponent, ToolboxComponent, MarkAreaComponent, MarkLineComponent, LabelLayout, CanvasRenderer]);
/** Loads the Sankey series. Here, because the bundler keeps ECharts code this chunk already holds in place only for chunks loaded from it; from elsewhere it splits the engine for every chart. */
export const loadSankeySeries = () => import('./sankeySeries');

// The handoff is scoped to one setOption. Run after the model merge and before dataZoom calculates its windows.
const pendingState = new WeakMap<HTMLElement, { zooms: ZoomState[]; zoomed: { current: boolean }; person?: PersonState }>();
/** The Brush cursor that an option applied again arms in its own pass. The engine's cursor action would reach consumers and connected charts. */
const pendingCursor = new WeakMap<HTMLElement, object>();
const armInPass = (dom: HTMLElement, { silent: _silent, ...cursor }: BrushCursor) => { pendingCursor.set(dom, cursor); };
echarts.registerProcessor(echarts.PRIORITY.PROCESSOR.FILTER - 1, {
  overallReset(model, api) {
    const dom = api.getDom();
    const cursor = pendingCursor.get(dom);
    if (cursor) {
      pendingCursor.delete(dom);
      (model as unknown as ChartModel).eachComponent?.('brush', brush => brush.setBrushOption(cursor));
    }
    const pending = pendingState.get(dom);
    if (!pending) return;
    pendingState.delete(dom);
    if (pending.person) writePersonState(model, pending.person);
    if (pending.zooms.length === 0) return;

    const models = zoomModels(model as unknown as ChartModel);
    const topology = models.map(readZoomTopology);
    if (!sameDrawing(topology, pending.zooms.map(zoom => zoom.topology))) return;

    models.forEach((zoom, index) => {
      const { raw, mode } = itemAt(pending.zooms, index);
      const writeRange = (range: ZoomRange) => zoom.setRawRange(range);
      writeRange(raw);
      const [startMode, endMode] = zoom.getRangePropMode();
      const sameStart = startMode === mode[0];
      const sameEnd = endMode === mode[1];
      if (sameStart && sameEnd) return;
      // An omitted end takes the declared rangeMode, just as it did in the one-ended action.
      writeRange({
        ...(sameStart && { start: raw.start, startValue: raw.startValue }),
        ...(sameEnd && { end: raw.end, endValue: raw.endValue }),
      });
    });
    pending.zoomed.current = true;
  },
});

// Size AnalysisChart heatmap cells from the laid-out grid inside the same setOption/resize pass.
// Guarded with `in` so Vitest partial module mocks without `registerVisual` do not throw on property access.
const canShareHeatmapPath = 'registerUpdateLifecycle' in echarts && typeof echarts.registerUpdateLifecycle === 'function';
if ('registerVisual' in echarts && typeof echarts.registerVisual === 'function' && echarts.PRIORITY?.VISUAL?.CHART_ITEM !== undefined) {
  echarts.registerVisual(echarts.PRIORITY.VISUAL.CHART_ITEM + 1, (ecModel, api) => {
    const dom = api.getDom();
    const heatmap = dom ? heatmapGridByDom.get(dom) : undefined;
    if (!heatmap) return;
    const grid = ecModel.getComponent('grid') as {
      coordinateSystem?: { getRect: () => { width: number; height: number } };
    } | undefined;
    const rect = grid?.coordinateSystem?.getRect();
    // A grid with no room still counts as sized here: `heatmapSymbolSize` gives 0, and the outlines keep reading the live cell.
    if (!rect) return;
    const measuredSize = heatmapSymbolSize(rect.width, rect.height, heatmap.spec.xCount, heatmap.spec.yCount);
    const previousSize = heatmapSizeByGrid.get(heatmap.spec);
    const size = previousSize?.[0] === measuredSize[0] && previousSize[1] === measuredSize[1] ? previousSize : measuredSize;
    const series = ecModel.getSeriesByIndex(0);
    if (!series || series.subType !== 'scatter') return;
    const data = series.getData();
    data.setVisual('symbolSize', size);
    data.setVisual('symbol', canShareHeatmapPath ? 'rect' : heatmapSymbol(size));
    heatmapSizeByGrid.set(heatmap.spec, size);
    data.each(index => {
      const item = data.getRawDataItem(index) as {
        label?: { show: boolean; formatter: () => string };
        emphasis?: { label?: { show: boolean } };
      };
      if (!item.label) return;
      const show = item.label.formatter() !== '';
      item.label.show = show;
      // ECharts 6.1 copies the original show flag into each item's emphasis label before the visual stage.
      // Leaving it true builds text and state styles for empty labels even with native emphasis disabled.
      if (item.emphasis?.label) item.emphasis.label.show = show;
    });
    heatmapHoverByDom.get(dom)?.();
    (series.option as { symbolSize?: [number, number] }).symbolSize = size;
    heatmap.measured = true;
  });
}

if (canShareHeatmapPath) {
  const paths = new WeakMap<[number, number], ReturnType<typeof echarts.graphic.makePath>['buildPath']>();
  echarts.registerUpdateLifecycle('series:afterupdate', (ecModel, api) => {
    const dom = api.getDom();
    const grid = dom && heatmapGridByDom.get(dom);
    const size = grid && heatmapSizeByGrid.get(grid.spec);
    const series = size && ecModel.getSeriesByIndex(0);
    if (!size || !series || series.subType !== 'scatter' || size[0] <= 0 || size[1] <= 0) return;

    // Scatter keeps its symbol, hit testing and Brush behavior. Share the rounded path across its marks
    // instead of asking ECharts to parse the same SVG per cell and replace each mark on resize.
    let buildPath = paths.get(size);
    if (!buildPath) {
      const path = echarts.graphic.makePath(heatmapSymbol(size).slice('path://'.length), {}, new echarts.graphic.BoundingRect(-1, -1, 2, 2));
      paths.set(size, buildPath = path.buildPath);
    }
    series.getData().eachItemGraphicEl(symbol => {
      const path = symbol instanceof echarts.graphic.Group ? symbol.childAt(0) : undefined;
      if (!path || !('buildPath' in path) || !('dirtyShape' in path) || typeof path.dirtyShape !== 'function' || path.buildPath === buildPath) return;
      path.buildPath = buildPath;
      path.dirtyShape();
    });
  });
}

type AxisKey = 'xAxis' | 'yAxis';
const AXIS_KEYS: readonly AxisKey[] = ['xAxis', 'yAxis'];
const optionEntries = (option: unknown): unknown[] => (option === undefined ? [] : Array.isArray(option) ? option : [option]);

/** Mirrors variant A's option walk, leaving point payloads and explicit axis typography in the consumer's hands. */
function applyChartTypography(option: EChartsCoreOption, { markSize, axisText }: OptionEnvironment): EChartsCoreOption {
  function floorLabels(value: unknown, insideMark: boolean): unknown {
    if (Array.isArray(value)) return value.map(entry => floorLabels(entry, insideMark));
    if (!isOptionObject(value)) return value;
    const next = { ...value };
    for (const [key, entry] of Object.entries(value)) {
      if ((key === 'data' && !insideMark) || key === 'axisLabel' || key === 'nameTextStyle') continue;
      const mark = insideMark || key === 'markLine' || key === 'markArea' || key === 'markPoint';
      next[key] = floorLabels(entry, mark);
    }
    const size = value.fontSize;
    if (typeof size === 'number' && size > 0 && size < markSize) next.fontSize = markSize;
    return next;
  }
  const next = floorLabels(option, false) as EChartsCoreOption;
  const styleAxis = (axis: unknown) => (isOptionObject(axis) ? { ...axis, ...axisTypography(axis, axisText) } : axis);
  // Responsive and timeline overrides merge over the copied base, so their explicit styles still win.
  const base: Record<string, unknown> = next.baseOption || next;
  for (const key of AXIS_KEYS) {
    const axis = base[key];
    if (axis !== undefined) base[key] = Array.isArray(axis) ? axis.map(styleAxis) : styleAxis(axis);
  }
  // Media branches stay as declared: the instance theme (`chartEChartsTheme`) gives every axis the engine builds the defaults,
  // so a branch's explicit styles win and an axis it adds or rebuilds still gets the SDK text (#3590).
  return next;
}

type AxisText = ReturnType<typeof chartAxisTextStyle>;
const AXIS_PARTS = ['axisLabel', 'nameTextStyle'] as const;

/** The axis text defaults with the consumer's explicit values over them. */
function axisTypography(axis: Record<string, unknown>, axisText: Record<string, unknown>) {
  return {
    axisLabel: { ...axisText, ...(isOptionObject(axis.axisLabel) ? axis.axisLabel : {}) },
    nameTextStyle: { ...axisText, ...(isOptionObject(axis.nameTextStyle) ? axis.nameTextStyle : {}) },
  };
}

type ZoomRange = { start?: unknown; end?: unknown; startValue?: unknown; endValue?: unknown };
type ZoomRangeMode = 'percent' | 'value';
type ZoomTopology = { id: string; axes: [dimension: string, index: number][] };
type ZoomState = {
  topology: ZoomTopology;
  raw: ZoomRange;
  mode: readonly [ZoomRangeMode, ZoomRangeMode];
};
type LiveDataZoom = {
  id: string;
  // ECharts exposes calculated bounds through its getters. settledOption keeps the raw, possibly unset inputs.
  settledOption: ZoomRange;
  getRangePropMode: () => ZoomState['mode'];
  getPercentRange: () => [number, number] | undefined;
  getValueRange: (dimension: string, index: number) => [unknown, unknown] | undefined;
  eachTargetAxis: (visit: (dimension: string, index: number) => void) => void;
  setRawRange: (range: ZoomRange) => void;
};
type ComponentModels = { dataZoom: LiveDataZoom; brush: { setBrushOption: (cursor: object) => void } };
type ChartModel = {
  eachComponent?: <K extends keyof ComponentModels>(key: K, visit: (model: ComponentModels[K]) => void) => void;
  getTheme?: () => { option: Record<string, unknown> };
};
type ModelAccess = {
  getModel?: () => ChartModel | null;
  _theme?: Record<string, unknown>;
  __pendingUpdate?: object | null;
};

function hasPendingOption(instance: ECharts): boolean {
  // In ECharts 6.1, zrender.flush() alone paints the current scene and leaves a lazy option for the next animation frame.
  return !!(instance as unknown as ModelAccess).__pendingUpdate;
}

/** ECharts 6.1 keeps the initial theme on the instance, then shares it with the model. Update that theme so even axes
 * created by a responsive branch on the first draw use current tokens. Returns the way back for an option that fails to apply. */
function refreshThemeAxisText(instance: ECharts, axisText: AxisText): () => void {
  const undo: (() => void)[] = [];
  const access = instance as unknown as ModelAccess;
  const theme = access.getModel?.()?.getTheme?.().option ?? access._theme;
  for (const key of theme ? CHART_THEME_AXIS_KEYS : []) {
    const axis = theme?.[key];
    if (!isOptionObject(axis)) continue;
    for (const part of AXIS_PARTS) {
      const before = axis[part];
      undo.push(() => { axis[part] = before; });
      axis[part] = { ...(isOptionObject(before) ? before : {}), ...axisText };
    }
  }
  return () => { for (const back of undo) back(); };
}

const BODY_DESTINATION = Symbol('appendToBody');

/** The effective caller destination per tooltip entry: `appendToBody: true` wins over `appendTo`; `appendToBody: false` alone is no override. */
function tooltipDestinations(option: EChartsCoreOption, defaultHost: () => HTMLElement | null): unknown[] {
  return optionEntries(option.tooltip).map(entry => {
    if (!isOptionObject(entry)) return undefined;
    if (entry.appendToBody === true) return BODY_DESTINATION;
    return entry.appendTo === defaultHost ? undefined : entry.appendTo;
  });
}

/** Whether the caller's tooltip destination override changed. Without an override on either side (`[]` against `[undefined]` for
 * a tooltip entry that gains an id or sets `appendToBody: false`) nothing moves, so no clear is needed. */
function tooltipDestinationChanged(a: EChartsCoreOption, b: EChartsCoreOption, defaultHost: () => HTMLElement | null): boolean {
  const left = tooltipDestinations(a, defaultHost);
  const right = tooltipDestinations(b, defaultHost);
  const same = left.length === right.length && left.every((value, i) => Object.is(value, right[i]));
  return !same && [...left, ...right].some(value => value !== undefined);
}

type OptionEnvironment = {
  axisText: AxisText;
  baseText: { fontFamily: string; fontSize: number; color: string };
  markSize: number;
  tooltipHost: () => HTMLElement | null;
};

export function resolveOption(option: EChartsCoreOption, env: OptionEnvironment): EChartsCoreOption {
  // ECharts takes unit options from baseOption when it exists, and from the root for flat and shorthand declarations.
  const baseOption = option.baseOption;
  const base = baseOption || option;
  const resolvedDefaults = { textStyle: base.textStyle ?? env.baseText, useUTC: base.useUTC ?? true };
  const merged = applyChartTypography(baseOption
    ? { ...option, baseOption: { ...baseOption, ...resolvedDefaults } }
    : { ...option, ...resolvedDefaults }, env);
  // The sibling host keeps an HTML tooltip outside the named image. A destination the caller declared (a selector, an element or a
  // callback) stands, in the one tooltip object or in each entry of a tooltip array; only an entry without one moves to the host.
  if (merged.tooltip !== undefined) {
    const toHost = (entry: unknown) => (isOptionObject(entry) && entry.appendTo === undefined ? { ...entry, appendTo: env.tooltipHost } : entry);
    merged.tooltip = Array.isArray(merged.tooltip) ? merged.tooltip.map(toHost) : toHost(merged.tooltip);
  }
  return merged;
}

type AppliedOption = { resolved: EChartsCoreOption; envKey: string };

function zoomDeclaration(option: EChartsCoreOption) {
  return {
    base: (option.baseOption ?? option).dataZoom,
    media: option.media?.map(entry => [entry.query, entry.option?.dataZoom]),
  };
}

function zoomModels(model: ChartModel | null | undefined): LiveDataZoom[] {
  const zooms: LiveDataZoom[] = [];
  model?.eachComponent?.('dataZoom', zoom => zooms.push(zoom));
  return zooms;
}

function readZoomTopology(zoom: LiveDataZoom): ZoomTopology {
  const axes: ZoomTopology['axes'] = [];
  zoom.eachTargetAxis((dimension, index) => axes.push([dimension, index]));
  return { id: zoom.id, axes };
}

function readLiveZooms(instance: ECharts): ZoomState[] {
  const models = zoomModels((instance as unknown as ModelAccess).getModel?.());
  return models.map(zoom => {
    const topology = readZoomTopology(zoom);
    const { start, end, startValue, endValue } = zoom.settledOption;
    return { topology, raw: { start, end, startValue, endValue }, mode: zoom.getRangePropMode() };
  });
}

/**
 * After each paint, states every axis range that differs from the one last painted, for a page that opted in (`observation.ts`). The range
 * comes from the engine's calculated window, in the unit that window is set in, so new data under the same window is not a new range.
 * An axis starts as a full one: opening without a zoom states nothing. A draw was applied; the browser may not have presented it yet.
 */
function rangeReporter(instance: ECharts, name: () => string | undefined) {
  const painted = new Map<string, string>();
  return () => {
    const seen = new Set<string>();
    for (const zoom of zoomModels((instance as unknown as ModelAccess).getModel?.())) {
      zoom.eachTargetAxis((dimension, index) => {
        const axis = `${dimension}${index}`;
        const percent = zoom.getPercentRange();
        // Zooms of one axis share its window; the first one hosts it.
        if (seen.has(axis) || !percent) return;
        seen.add(axis);
        const unit = zoom.getRangePropMode().includes('value') ? 'value' : 'percent';
        const [start, end] = (unit === 'value' ? zoom.getValueRange(dimension, index) : undefined) ?? percent;
        const range = percent[0] === 0 && percent[1] === 100 ? 'full' : JSON.stringify([unit, start, end]);
        if (range === (painted.get(axis) ?? 'full')) return;
        painted.set(axis, range);
        observe('chart-range', { chart: name() ?? instance.id, axis, unit, start, end });
      });
    }
  };
}

function planOptionApplication(
  previous: AppliedOption | null,
  next: EChartsCoreOption,
  { wasZoomed, defaultHost, markContinuity }: {
    wasZoomed: boolean;
    defaultHost: () => HTMLElement | null;
    markContinuity?: boolean;
  },
) {
  const { fresh, ...mode } = setOptionMode(previous?.resolved ?? null, next, { wasZoomed });
  const movedTooltip = previous && tooltipDestinationChanged(previous.resolved, next, defaultHost);
  const keepMarks = !!(markContinuity && previous && 'replaceMerge' in mode && !fresh && !movedTooltip
    && keepsMarks(previous.resolved, next));
  return { fresh, mode, movedTooltip, keepMarks };
}

export function applyOption(
  instance: ECharts, previous: AppliedOption | null, next: EChartsCoreOption,
  { zoomed, defaultHost, markContinuity, retained, resize, capture, eager, carry }: {
    zoomed: { current: boolean }; defaultHost: () => HTMLElement | null; markContinuity?: boolean;
    retained?: { current: boolean }; resize?: () => void; capture?: boolean; eager?: boolean;
    /** Set for a new theme or font: the selection, the brushed areas, the Brush cursor and the consumer's own `media` branches come through too. */
    carry?: { gesture: boolean; media?: EChartsCoreOption['media']; cursor?: BrushCursor };
  },
): boolean {
  const wasZoomed = zoomed.current;
  const sameZoom = previous !== null && wasZoomed
    && sameDrawing(zoomDeclaration(previous.resolved), zoomDeclaration(next), { compareFunctions: true });
  const live = sameZoom ? readLiveZooms(instance) : [];
  const person = carry && previous
    ? readPersonState((instance as unknown as ModelAccess).getModel?.(), { previous: previous.resolved, next, gesture: carry.gesture }) : undefined;
  const option = carry?.media ? { ...next, media: carry.media } : next;
  const { fresh, mode, movedTooltip, keepMarks } = planOptionApplication(previous, option, { wasZoomed, defaultHost, markContinuity });
  if (retained) retained.current = keepMarks;
  // Matching ids still merge under replaceMerge. Empty series and any components that need a fresh model first.
  if ('replaceMerge' in mode && !keepMarks) {
    const empty: Record<string, []> = { series: [] };
    for (const key of fresh ?? []) empty[key] = [];
    // A matching id reuses the tooltip view under replaceMerge; the HTML tooltip selects its parent only on init.
    if (movedTooltip) empty.tooltip = [];
    instance.setOption(empty, { replaceMerge: Object.keys(empty), silent: true, lazyUpdate: true });
  }
  // Consume the snapshot before setOption so a zoom from an updated listener is kept for the next apply.
  zoomed.current = false;
  if (previous) {
    const dom = live.length > 0 || person || carry?.cursor ? instance.getDom() : null;
    if (dom) pendingState.set(dom, { zooms: live, zoomed, person });
    if (dom && carry?.cursor) armInPass(dom, carry.cursor);
    try {
      // Let the same zrender frame apply the option and paint the reused marks.
      const lazyUpdate = !!resize || (keepMarks && !capture && !eager);
      instance.setOption(option, lazyUpdate ? { ...mode, lazyUpdate } : mode);
      // ECharts consumes its pending option in resize. Keep the handoff registered until that update runs.
      resize?.();
    } finally {
      if (dom) {
        pendingState.delete(dom);
        pendingCursor.delete(dom);
      }
    }
  } else {
    // zrender acquires its canvas context during the first draw. Later render errors propagate.
    try {
      instance.setOption(next, mode);
    } catch (cause) {
      reportChartUnavailable(cause);
      return false;
    }
  }
  return true;
}

/**
 * Puts the last applied option and Brush cursor back after the engine's `restore`, which knows only the last option applied in full
 * (#3670). One full application in this engine: no action, so no other chart and no consumer handler hears of it. The engine's own
 * waiting events (such as the emptied Brush selection) follow it, and the engine may forward them to connected charts.
 */
function replayApplied(instance: ECharts, { resolved, brushCursor }: AppliedOption & { brushCursor: BrushCursor | undefined }) {
  const dom = instance.getDom();
  if (brushCursor) armInPass(dom, brushCursor);
  try {
    instance.setOption(resolved, { notMerge: true });
  } finally {
    pendingCursor.delete(dom);
  }
}

/** ECharts-dependent implementation, loaded lazily from EChart (#48) so charts stay out of the main bundle. */
export default function EChartImpl({ option, height = CHART_HEIGHTS.regular, onEvents, onInit, onReady, onResize, onMeasureWidth, brushCursor, ariaLabel, className, markContinuity }: EChartInternalProps) {
  const axisViewport = useContext(HeatmapColumnAxisContext);
  const frame = useRef<HTMLDivElement>(null);
  const axisHost = useRef<HTMLDivElement>(null);
  const columnAxis = useRef<ReturnType<typeof createHeatmapColumnAxis> | null>(null);
  const pendingLayout = useRef<(() => void) | null>(null);
  const completeLayout = useCallback(() => {
    const laidOut = pendingLayout.current;
    pendingLayout.current = null;
    laidOut?.();
  }, []);
  const el = useRef<HTMLDivElement>(null);
  const tooltipHost = useRef<HTMLDivElement>(null);
  const chart = useRef<{ instance: ECharts; paint: ReturnType<typeof gatePaint> } | null>(null);
  const ready = useRef(false);
  /** What the engine shows: the option and Brush cursor of the last draw. The engine's `restore` returns to it. */
  const applied = useRef<(AppliedOption & { input: EChartsCoreOption; themeRevision: ReturnType<typeof useThemeRevision>; brushCursor: BrushCursor | undefined }) | null>(null);
  const zoomed = useRef(false);
  const getTooltipHost = useCallback(() => tooltipHost.current, []);
  const appliedBrushCursor = useRef<BrushCursor>(undefined);
  const themeRevision = useThemeRevision();
  const visible = useContext(WorkspacePanelVisibleContext);
  const heatmapGrid = useContext(HeatmapGridContext);
  useLayoutEffect(() => {
    if (axisViewport === null || !visible) columnAxis.current?.clear();
  }, [axisViewport, visible]);
  const pendingSize = useRef<{ width: number; height: number } | null>(null);
  const fittingDock = useRef(false);
  const pendingResizeNotify = useRef(false);
  const pendingOption = useRef(false);
  const optionFrameRef = useRef<number | null>(null);
  const cancelOptionFrame = useCallback(() => {
    if (optionFrameRef.current !== null) {
      cancelAnimationFrame(optionFrameRef.current);
      optionFrameRef.current = null;
    }
  }, []);
  const motionRefresh = useRef(false);
  /** A font arrived after the text was drawn. The next draw that may paint takes it, together with any option, size or dock fit it waits for. */
  const lateText = useRef(false);
  // The root text family names the font generation (`chartFontFamily`, read at each option application). Subscribing counts a web
  // font that arrived before this chart's first draw, so that draw measures text in the arrived font (#3658). A drawn chart paints
  // its text in a later arrival at once, where it stands (#4442), and applies its option again only if a drawn text got another width.
  // That redraw keeps what the person did and waits for a running gesture (`environmentRedraw.ts`, #3672). A chart with fitted time
  // labels brings a new option for the arrival, applied like any other (#4577). Names and values the engine fits are fitted again in a
  // pass of the same size, which ends no Brush, tooltip or zoom (#4604).
  const fontGeneration = useChartFontGeneration({ enabled: true });
  useEffect(() => { if (ready.current) lateText.current = true; }, [fontGeneration]);
  /** Set by the mount effect: releases everything a chart that failed its first draw still holds (observer, engine, zrender handler). */
  const releaseFailed = useRef<(() => void) | null>(null);
  /** A new theme or font that waits for a pointer gesture to end, with the option it came with. */
  const held = useRef<{ input: EChartsCoreOption; themeRevision: number } | null>(null);
  const gesture = useRef<ReturnType<typeof watchGesture> | null>(null);
  const closeTooltip = useRef<ReturnType<typeof watchTooltip> | null>(null);
  const addedMedia = useRef<ReturnType<typeof watchMedia> | null>(null);
  const events = useRef(onEvents);
  useLayoutEffect(() => { events.current = onEvents; }, [onEvents]);
  const installedEvents = useRef<{ names: string; release: () => void } | null>(null);
  const syncEvents = useCallback((instance: ECharts) => {
    const names = Object.keys(events.current ?? {}).join(',');
    if (installedEvents.current?.names === names) return;
    installedEvents.current?.release();
    // Read handlers at dispatch time. Only a change in event names needs to rebind.
    const handlers = names ? names.split(',').map(name => ({
      name, handle: (params: unknown) => events.current?.[name]?.(params, instance),
    })) : [];
    for (const { name, handle } of handlers) instance.on(name, handle);
    installedEvents.current = {
      names, release: () => { for (const { name, handle } of handlers) instance.off(name, handle); },
    };
  }, []);
  // The engine cannot start where there is no canvas 2d context (jsdom): detected by the attempt, not by sniffing the environment (#1862).
  const [unavailable, setUnavailable] = useState(false);
  const hasAxisHost = axisViewport !== null;
  useLayoutEffect(() => {
    const plot = el.current;
    const host = axisHost.current;
    if (!hasAxisHost || !visible || unavailable || !plot || !host) return;
    heatmapColumnAxisHostByDom.set(plot, host);
    return () => { heatmapColumnAxisHostByDom.delete(plot); };
  }, [hasAxisHost, visible, unavailable]);

  const draw = useCallback(({ capture = false, flush = false } = {}) => {
    const backend = chart.current;
    const element = el.current;
    if (!backend || !element || ((fittingDock.current || !visible) && !capture)) return;
    const { instance, paint } = backend;

    if (heatmapGrid) {
      const current = heatmapGridByDom.get(element);
      if (current?.spec !== heatmapGrid) {
        heatmapGridByDom.set(element, { spec: heatmapGrid, measured: false });
        heatmapPlotWidthByGrid.set(heatmapGrid, () => chartGridRect(instance)?.width);
      }
    } else {
      heatmapGridByDom.delete(element);
    }

    const size = pendingSize.current;
    pendingSize.current = null;
    const resizing = size !== null && (size.width !== instance.getWidth() || size.height !== instance.getHeight());
    // Media queries read the renderer dimensions during setOption. Size its surface without painting the old scene.
    if (resizing) paint.size(size);
    const resize = resizing ? () => instance.resize(size) : undefined;
    const previous = applied.current;
    const reportLayout = (resolved: EChartsCoreOption) => {
      const host = axisHost.current;
      if (host && visible && axisViewport !== null) pendingLayout.current = () => columnAxis.current?.layout(instance, host, resolved);
    };
    // The pinned axis comes first: the main engine's render events follow its paint.
    const takeLateText = (paintText: (chart: ECharts) => void, { newOption = false } = {}) => {
      if (!lateText.current || !visible) return;
      lateText.current = false;
      // A new option names the arrived font, so the pinned axis paints it in its own layout. A repaint before that would show the old labels.
      if (!newOption) columnAxis.current?.takeLateFont();
      paintText(instance);
    };
    let changed = false;
    let refit = false;
    const retained = { current: false };
    // A cursor that stays is armed inside the pass of a new theme or font. One that changes is told below, as ever.
    const keptCursor = brushCursor?.brushType && sameDrawing(appliedBrushCursor.current, brushCursor) ? brushCursor : undefined;
    let rearmed = false;
    const newTheme = previous !== null && themeRevision !== (held.current ?? previous).themeRevision;
    // Text the SDK fits is fitted again below without an option, and an option rebuilt for the font is applied like any other (#4577, #4604).
    const remeasure = previous !== null && visible && lateText.current && previous.input === option && !hasFittedText(instance) && textWidthsChanged(instance);
    if (previous?.input !== option || previous.themeRevision !== themeRevision || remeasure || held.current) {
      const axisText = chartAxisTextStyle(element);
      const markSize = chartMarkFontSize(element);
      const envKey = JSON.stringify([themeRevision, axisText, markSize]);
      const next = resolveOption(option, {
        axisText,
        baseText: { ...baseTextStyle },
        markSize,
        tooltipHost: getTooltipHost,
      });
      changed = previous?.envKey !== envKey || !sameDrawing(previous.resolved, next, { compareFunctions: true });
      // A chart component rebuilds its option in the same commit as a new theme, so an option that comes with one belongs to it.
      // While one waits, only new data or settings end the wait: what a further theme or font makes of the same option does not.
      const environment = previous !== null && (newTheme || remeasure || (held.current !== null && sameDrawing(held.current.input, option, { compareFunctions: true })));
      if (changed && environment && gesture.current?.running()) {
        // The engine keeps the start of a drag in pixels, and a full rebuild drops the drag. `onEnd` below draws it.
        held.current = { input: option, themeRevision };
        changed = false;
      } else if (changed) {
        const plan = planOptionApplication(previous, next, {
          wasZoomed: zoomed.current,
          defaultHost: getTooltipHost,
          markContinuity,
        });
        if (plan.keepMarks && !resize && !capture && !flush) {
          // Hold compatible continuity updates until a visible animation frame so hiding the tab skips engine work entirely.
          pendingOption.current = true;
          if (optionFrameRef.current === null) {
            optionFrameRef.current = requestAnimationFrame(() => {
              optionFrameRef.current = null;
              if (latest.current.visible && pendingOption.current) {
                latest.current.draw({ flush: true });
              }
            });
          }
          changed = false;
        } else {
          cancelOptionFrame();
          pendingOption.current = false;
          held.current = null;
          const undoAxisText = !markContinuity || previous?.envKey !== envKey ? refreshThemeAxisText(instance, axisText) : undefined;
          // setOption can synchronously emit its first rendered event. Publish the new axis
          // after the main painter succeeds and before ZRender sends that event.
          reportLayout(next);
          // Ahead of the option, so one paint covers both.
          takeLateText(redrawText, { newOption: true });
          // Ahead of the engine call, whose own events can already ask for a `restore`.
          applied.current = { resolved: next, envKey, input: option, themeRevision, brushCursor };
          const reopenTooltip = environment ? closeTooltip.current?.() : undefined;
          let drawn = false;
          try {
            drawn = applyOption(instance, previous, next, { zoomed, defaultHost: getTooltipHost, markContinuity, retained, resize, capture, eager: flush, carry: environment ? { gesture: !!gesture.current?.running(), media: addedMedia.current?.(previous.resolved, next), cursor: keptCursor } : undefined });
          } finally {
            if (!drawn) {
              applied.current = previous;
              undoAxisText?.();
            }
          }
          if (!drawn) {
            pendingLayout.current = null;
            chart.current = null;
            releaseFailed.current?.();
            setUnavailable(true);
            return;
          }
          reopenTooltip?.();
          rearmed = !!(environment && keptCursor);
          if (!previous) {
            instance.on('datazoom', () => { zoomed.current = true; });
            gesture.current = watchGesture(instance, () => { if (held.current && !dockPanelRevealDeferred(element)) latest.current.draw({ flush: true }); });
            closeTooltip.current = watchTooltip(instance);
            // Ahead of the `onEvents` and `onReady` handlers (`syncEvents` below) and of connected charts, so all find the repaired chart. A
            // hidden or held chart is repaired too; only its paint waits (`gatePaint`).
            instance.on('restore', () => {
              if (!applied.current) return;
              zoomed.current = false;
              replayApplied(instance, applied.current);
              // It took the drag with it, so its release may not come.
              gesture.current?.end();
            });
          }
        }
      } else {
        held.current = null;
        cancelOptionFrame();
        pendingOption.current = false;
        applied.current = { resolved: previous ? previous.resolved : next, envKey, input: option, themeRevision, brushCursor };
      }
    } else {
      cancelOptionFrame();
      pendingOption.current = false;
    }
    if (!changed) {
      if (previous) reportLayout(previous.resolved);
      refit = !resize && !pendingOption.current && visible && lateText.current && hasFittedText(instance);
      if (resize || capture || refit) takeLateText(redrawText);
      if (resize) resize();
      else if (refit || capture && hasPendingOption(instance)) instance.resize({ width: instance.getWidth(), height: instance.getHeight() });
    }

    // Bind events after the first draw succeeds and before the initial Brush cursor so synchronous cursor events are delivered (#3798).
    if (!ready.current) {
      onFirstHover(instance, () => splitHover(instance));
      syncEvents(instance);
    }

    if (applied.current) applied.current.brushCursor = brushCursor;
    const armed = appliedBrushCursor.current;
    const rearm = changed && !retained.current && !rearmed && brushCursor?.brushType !== false;
    if (brushCursor && (!sameDrawing(armed, brushCursor) || rearm) && (armed?.brushType || brushCursor.brushType)) {
      const { silent, ...brushOption } = brushCursor;
      const action = { type: 'takeGlobalCursor', key: 'brush', brushOption };
      if (silent) instance.dispatchAction(action, { silent: true });
      else instance.dispatchAction(action);
      // Update the display list before the next pointer hit test.
      instance.getZr?.().flush();
      appliedBrushCursor.current = brushCursor;
    }
    if (motionRefresh.current) {
      motionRefresh.current = false;
      if (!changed && !resize) refreshReducedPaint(instance);
    }
    paint.resume();
    if (capture || resizing || refit) instance.getZr?.().flush();
    // The engine paints a lazy option and the text together in its own frame.
    if (!pendingOption.current) takeLateText(hasPendingOption(instance) ? redrawText : repaintText);
    // A viewport-only resize can change overflow without an engine repaint.
    completeLayout();
    const wasReady = ready.current;
    if (!wasReady) {
      ready.current = true;
      // Initial mount reports its size through onReady, not onResize.
      pendingResizeNotify.current = false;
      onReady?.(instance);
    } else if (!capture && pendingResizeNotify.current && !pendingSize.current) {
      pendingResizeNotify.current = false;
      latest.current.onResize?.(instance.getWidth());
    }
  }, [option, themeRevision, getTooltipHost, markContinuity, brushCursor, visible, heatmapGrid, onReady, syncEvents, cancelOptionFrame, axisViewport, completeLayout]);

  const latest = useRef({ onInit, onResize, onMeasureWidth, visible, draw, ariaLabel });
  // ResizeObserver and image capture can run before this commit's passive effects.
  useLayoutEffect(() => {
    latest.current = { onInit, onResize, onMeasureWidth, visible, draw, ariaLabel };
    if (!visible) {
      cancelOptionFrame();
      // The panel took the pointer's target away. Being shown again draws what waited.
      gesture.current?.drop();
    }
  }, [onInit, onResize, onMeasureWidth, visible, draw, ariaLabel, cancelOptionFrame]);

  // The engine starts one commit after mount. Layout-phase measurements of that first commit (the plot width reported here, the fill
  // height a frame reads when its host attaches) change the option and the size in a synchronous re-render, so the first draw takes
  // them instead of drawing a guess and drawing again (#4426). This is still before the browser paints.
  const [settled, setSettled] = useState(false);
  useLayoutEffect(() => {
    // `clientWidth` is the box the engine sizes its canvas from: whole px, without an ancestor's transform.
    const width = el.current?.clientWidth ?? 0;
    if (width > 0) onMeasureWidth?.(width);
    setSettled(true);
  }, [onMeasureWidth]);

  useEffect(() => {
    if (!settled) return;
    const node = el.current;
    const stage = frame.current;
    if (!node || !stage) return;
    let instance: ECharts;
    try {
      instance = createEngine(node, chartEChartsTheme(node), { renderer: 'canvas' });
    } catch (cause) {
      reportChartUnavailable(cause);
      setUnavailable(true);
      return;
    }
    addedMedia.current = watchMedia(instance);
    let catchingUp = false;
    // Decided once per engine: a page opts in before it loads.
    const reportRanges = observing() ? rangeReporter(instance, () => latest.current.ariaLabel) : null;
    const paint = gatePaint(instance, () => (latest.current.visible && !fittingDock.current) || catchingUp, reportRanges ? () => { completeLayout(); reportRanges(); } : completeLayout);
    columnAxis.current = createHeatmapColumnAxis(node, stage);
    chart.current = { instance, paint };
    // One silent display element for the pointer, independent of the series, Brush and option redraws.
    let hover: InstanceType<typeof echarts.graphic.Rect> | undefined;
    // The outlined cell lives and dies with the outline, so a cell counts as outlined only while it is.
    let outlined: [string, string] | undefined;
    heatmapHoverByDom.set(node, point => {
      if (!point) {
        if (hover) instance.getZr().remove(hover);
        hover = undefined;
        outlined = undefined;
        return;
      }
      if (outlined?.[0] === point[0] && outlined[1] === point[1]) return;
      const grid = heatmapGridByDom.get(node);
      const size = grid && heatmapSizeByGrid.get(grid.spec);
      if (!size || size[0] <= 0 || size[1] <= 0 || !latest.current.visible) return;
      const [width, height] = size;
      const [x, y] = instance.convertToPixel('grid', point);
      if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return;
      const lineWidth = Math.min(CHART_MARKS.heatmapHoverWidth, width / 2, height / 2);
      const shape = {
        x: x - (width + lineWidth) / 2,
        y: y - (height + lineWidth) / 2,
        width: width + lineWidth,
        height: height + lineWidth,
        r: heatmapCellRadius(width, height) + lineWidth / 2,
      };
      splitHover(instance);
      if (hover) hover.setShape(shape);
      else {
        hover = new echarts.graphic.Rect({
          shape, silent: true, z: 4, z2: 1,
          style: { fill: 'none', stroke: token('chart-selection-outline'), opacity: CHART_MARKS.heatmapHoverOpacity, lineWidth },
        });
        instance.getZr().add(hover);
      }
      outlined = point;
    });
    let resizeFrame: number | null = null;
    let dockSize: { width: number; height: number } | null = null;
    const measure = (rect: { width: number; height: number }) => {
      // A detached overlay can report zero. Keep the last useful box for image capture and remeasure on attachment.
      if (rect.width <= 0 || rect.height <= 0) return;
      const size = { width: Math.round(rect.width), height: Math.round(rect.height) };
      const resized = size.width !== instance.getWidth() || size.height !== instance.getHeight();
      pendingSize.current = resized ? size : null;
      pendingResizeNotify.current ||= resized;
      latest.current.onMeasureWidth?.(size.width);
      return size;
    };
    const unobserveDock = observeDockPanelGeometry(node, {
      hold() { fittingDock.current = true; },
      measure() {
        if (latest.current.visible) dockSize = measure(node.getBoundingClientRect()) ?? null;
      },
      finish() {
        fittingDock.current = false;
        if (resizeFrame !== null) { cancelAnimationFrame(resizeFrame); resizeFrame = null; }
        latest.current.draw({ flush: true });
      },
    });
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(entries => {
      const rect = entries?.[0]?.contentRect;
      const current = latest.current;
      if (!rect) return;
      // The observer following an explicit dock fit must not re-notify the same box.
      if (dockSize && Math.round(rect.width) === dockSize.width && Math.round(rect.height) === dockSize.height) return;
      dockSize = null;
      if (!measure(rect)) return;
      if (!pendingResizeNotify.current) {
        if (current.visible) current.onResize?.(instance.getWidth());
        return;
      }
      if (current.visible && resizeFrame === null) {
        // Give internal consumers a commit to produce the option for this width. With a stable option, the frame applies size alone.
        resizeFrame = requestAnimationFrame(() => {
          resizeFrame = null;
          if (pendingResizeNotify.current) latest.current.draw();
        });
      }
    }) : null;
    observer?.observe(node);
    let failed = false;
    releaseFailed.current = () => {
      failed = true;
      unobserveDock?.();
      columnAxis.current?.clear();
      observer?.disconnect();
      try { instance.dispose(); } catch { /* the engine is already unusable, and its failed draw is reported */ }
    };
    const unsubscribe = subscribeMotion(() => {
      if (latest.current.visible) refreshReducedPaint(instance);
      else motionRefresh.current = true;
    });
    /** Draws what is still waiting before a picture is taken of the chart. */
    const caughtUp = <T,>(take: () => T): T => {
      if (catchingUp || (latest.current.visible && !fittingDock.current && !pendingSize.current && !pendingOption.current && !hasPendingOption(instance)
        && (!held.current || gesture.current?.running()))) return take();
      catchingUp = true;
      try {
        // Inside its own pass the engine refuses an option, so a draw would only lose the queued one. The copy takes the scene as it is.
        if (!inEnginePass(instance)) latest.current.draw({ capture: true });
        return take();
      } finally {
        catchingUp = false;
      }
    };
    const { getDataURL, renderToCanvas } = instance;
    if (getDataURL) instance.getDataURL = function (opts) { return caughtUp(() => getDataURL.call(this, opts)); };
    if (renderToCanvas) instance.renderToCanvas = function (opts) { return caughtUp(() => renderToCanvas.call(this, opts)); };
    latest.current.onInit?.(instance);
    return () => {
      unsubscribe();
      unobserveDock?.();
      pendingLayout.current = null;
      columnAxis.current?.clear();
      columnAxis.current = null;
      installedEvents.current?.release();
      installedEvents.current = null;
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
      cancelOptionFrame();
      heatmapGridByDom.delete(node);
      heatmapHoverByDom.delete(node);
      releaseFailed.current = null;
      if (!failed) {
        observer?.disconnect();
        instance.dispose();
      }
      gesture.current?.drop();
      gesture.current = null; closeTooltip.current = null; addedMedia.current = null; held.current = null;
      chart.current = null; applied.current = null; zoomed.current = false; ready.current = false;
      fittingDock.current = false;
      pendingSize.current = null; pendingResizeNotify.current = false; pendingOption.current = false;
      appliedBrushCursor.current = undefined; motionRefresh.current = false; lateText.current = false;
    };
  }, [settled, cancelOptionFrame, completeLayout]);

  const eventNames = onEvents ? Object.keys(onEvents).join(',') : '';
  useEffect(() => {
    const instance = chart.current?.instance;
    if (instance && ready.current) syncEvents(instance);
  }, [eventNames, syncEvents]);

  const wasVisible = useRef(visible);
  useEffect(() => {
    const shown = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (shown && dockPanelRevealDeferred(el.current)) return;
    draw({ flush: shown });
  }, [draw, visible, settled]);

  // After the draw above, which already took the font if it ran. A size, an option or a dock reveal that waits has its own draw.
  useEffect(() => {
    if (!lateText.current || pendingSize.current || pendingOption.current || dockPanelRevealDeferred(el.current)) return;
    latest.current.draw();
  }, [fontGeneration]);

  if (unavailable) return <ChartUnavailable height={height} className={className} />;
  // The stage keeps the sibling host outside the named image and the size of the plot, so ECharts' confined coordinates and
  // CHART_TOOLTIP_FIT's `max-width: 100%` both use the plot size (#3496, #3498). It is positioned on its own: a caller class such as
  // `static` overrides the outer `relative` and would otherwise let the host span a larger positioned ancestor.
  // eslint-disable-next-line shadcn/no-inline-styles -- chart height comes from the height prop at runtime
  return <><div ref={frame} className={cn('relative', className, 'w-full')} style={{ height }}>
    <div className="relative h-full w-full [&[data-direct-range-moving]>[data-chart-tooltip]]:invisible">
      {/* The engine listens on the parent of its canvases, so the pointer keeps one target when a hover adds a canvas (#4426). */}
      <div ref={el} role="img" aria-label={ariaLabel} className="h-full w-full [&>div:first-child>canvas~canvas]:pointer-events-none" />
      <div ref={tooltipHost} data-chart-tooltip="" className="pointer-events-none absolute inset-0" />
    </div>
  </div>
    {axisViewport !== null && <div ref={axisHost} data-heatmap-column-axis="" aria-hidden="true" hidden
      className="sticky bottom-0 w-full bg-surface-card" />}
  </>;
}
