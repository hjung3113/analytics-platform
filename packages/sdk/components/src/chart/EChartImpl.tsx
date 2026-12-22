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
import { baseTextStyle, token, type BrushCursor, type EChartInternalProps } from './EChart';
import { ChartUnavailable, reportChartUnavailable } from './ChartUnavailable';
import { CHART_HEIGHTS, CHART_MARKS, CHART_THEME_AXIS_KEYS, chartAxisTextStyle, chartEChartsTheme, chartMarkFontSize } from './chartMarks';
import { heatmapCellRadius, heatmapSymbol, heatmapSymbolSize } from './analysisChartGeometry';
import { createHeatmapColumnAxis } from './heatmapColumnAxis';
import { HeatmapColumnAxisContext, HeatmapGridContext, heatmapColumnAxisHostByDom, heatmapGridByDom, heatmapHoverByDom, heatmapSizeByGrid } from './heatmapGridContext';
import { useChartFontGeneration } from './chartTextMeasure';
import { gatePaint, redrawText, refreshReducedPaint, repaintText } from './chartMotion';
import { onFirstHover, splitHover } from './hoverLayer';
import { observe, observing } from '../observation';

// Add a shape to chartDrawMotion.test.tsx when registering a new series or component.
echarts.use([LineChart, BarChart, BoxplotChart, CustomChart, PieChart, ScatterChart, GraphicComponent, GridComponent, TooltipComponent, DataZoomComponent, BrushComponent, ToolboxComponent, MarkAreaComponent, MarkLineComponent, LabelLayout, CanvasRenderer]);
/** Loads the Sankey series. Here, because the bundler keeps ECharts code this chunk already holds in place only for chunks loaded from it; from elsewhere it splits the engine for every chart. */
export const loadSankeySeries = () => import('./sankeySeries');

// The handoff is scoped to one setOption. Run after the model merge and before dataZoom calculates its windows.
const pendingZoom = new WeakMap<HTMLElement, { zooms: ZoomState[]; restored: boolean }>();
echarts.registerProcessor(echarts.PRIORITY.PROCESSOR.FILTER - 1, {
  overallReset(model, api) {
    const dom = api.getDom();
    const pending = pendingZoom.get(dom);
    if (!pending) return;
    pendingZoom.delete(dom);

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
    pending.restored = true;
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
type ChartModel = {
  eachComponent?: (key: 'dataZoom', visit: (model: LiveDataZoom) => void) => void;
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
 * created by a responsive branch on the first draw use current tokens. */
function refreshThemeAxisText(instance: ECharts, axisText: AxisText): void {
  const access = instance as unknown as ModelAccess;
  const theme = access.getModel?.()?.getTheme?.().option ?? access._theme;
  if (!theme) return;
  for (const key of CHART_THEME_AXIS_KEYS) {
    const axis = theme[key];
    if (!isOptionObject(axis)) continue;
    for (const part of AXIS_PARTS) axis[part] = { ...(isOptionObject(axis[part]) ? axis[part] : {}), ...axisText };
  }
}

/** Component main types registered above: `replaceMerge` accepts only registered components (a root key such as `textStyle`, or an
 * unregistered `legend`, throws), so any other object key falls back to notMerge. */
const COMPONENT_TYPES = new Set(['series', 'xAxis', 'yAxis', 'tooltip', 'axisPointer', 'toolbox', 'markArea', 'markLine']);
/** Root settings whose value is an object or array but that are not components (merged, never replaced). */
const ROOT_OBJECTS = new Set(['textStyle', 'color']);
/** The grid's roam controller owns the current pan (#705), and the Brush component owns the current Brush drag (#808). */
const DRAG_COMPONENTS = ['grid', 'brush'];
const KEPT = ['dataZoom', ...DRAG_COMPONENTS];
/** Explicit `dataZoom: []` (e.g. rowPitch bars, #3669) is a valid mergeable shape, distinct from an omitted `dataZoom` key. */
const EMPTY_ZOOM_SHAPE = '[]';

/** Matches ECharts' `convertOptionIdName` / `makeComparableKey`: strings stand, numbers stringify, everything else is unset. */
function normalizeIdName(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return null;
}

function componentEntries(component: unknown): unknown[] {
  if (component == null) return [];
  return Array.isArray(component) ? component : [component];
}

/** Deep key paths through plain option objects only (arrays and class instances such as LinearGradient stay opaque). */
function keyPaths(entry: unknown): string[] {
  const paths: string[] = [];
  const walk = (value: unknown, prefix: string) => {
    if (!isOptionObject(value)) return;
    for (const key of Object.keys(value).sort()) {
      const path = prefix ? `${prefix}.${JSON.stringify(key)}` : JSON.stringify(key);
      paths.push(path);
      walk(value[key], path);
    }
  };
  walk(entry, '');
  return paths;
}

/** Entries and their deep key paths: a merge cannot remove a key at any plain-object depth (orientation adds `containLabel`
 * to the grid and swaps `xAxisIndex`/`yAxisIndex` on the brush; #3644). */
function deepKeyShape(component: unknown): string | null {
  if (component == null) return null;
  return JSON.stringify(componentEntries(component).map(entry => (isOptionObject(entry) ? keyPaths(entry) : null)));
}

/** Normal-merge components (grid, brush) match by id, then name, then index: per-slot `[id, name]` order must stay equal. */
const slotIdentity = (component: unknown): string =>
  JSON.stringify(componentEntries(component).map(entry => (isOptionObject(entry)
    ? [normalizeIdName(entry.id), normalizeIdName(entry.name)]
    : [null, null])));

const zoomShape = (zoom: unknown): string | null => {
  if (!Array.isArray(zoom)) return null;
  if (zoom.length === 0) return EMPTY_ZOOM_SHAPE;
  return JSON.stringify(zoom.map(entry => (isOptionObject(entry)
    ? [normalizeIdName(entry.id), normalizeIdName(entry.name), entry.type, entry.xAxisIndex, entry.yAxisIndex]
    : null)));
};

/**
 * A component array a merge cannot match to a fresh chart: an entry that is not a plain option object (a hole or `null` keeps its
 * slot, so a later entry lands in another slot than a fresh chart gives it, and the engine reads a class instance's own keys, which
 * the walks above skip), or two entries whose engine ids are equal once normalised (the engine then remembers only the last slot of
 * that model id). Such a declaration rebuilds. A plain loop, because `some` skips holes.
 */
function mergeBlocked(component: unknown): boolean {
  if (component == null) return false;
  const entries = componentEntries(component);
  const ids = new Set<string>();
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!isOptionObject(entry)) return true;
    const id = normalizeIdName(entry.id);
    if (id === null) continue;
    if (ids.has(id)) return true;
    ids.add(id);
  }
  return false;
}

/** Whether a replace-merge component must be emptied first so retained same-id entries cannot keep stale keys or slot order (#3644). */
function needsFreshComponent(previous: unknown, next: unknown): boolean {
  const prevEntries = componentEntries(previous);
  if (prevEntries.length === 0) return false;
  const prevById = new Map<string, { index: number; entry: Record<string, unknown> }>();
  prevEntries.forEach((entry, index) => {
    if (!isOptionObject(entry)) return;
    const id = normalizeIdName(entry.id);
    if (id !== null && !prevById.has(id)) prevById.set(id, { index, entry });
  });
  if (prevById.size === 0) return false;
  const nextEntries = componentEntries(next);
  for (let index = 0; index < nextEntries.length; index++) {
    const entry = nextEntries[index];
    if (!isOptionObject(entry)) continue;
    const id = normalizeIdName(entry.id);
    if (id === null) continue;
    const prev = prevById.get(id);
    if (!prev) continue;
    if (prev.index !== index) return true;
    const nextPaths = new Set(keyPaths(entry));
    if (keyPaths(prev.entry).some(path => !nextPaths.has(path))) return true;
  }
  return false;
}

/** A dataZoom merge keeps the live bound at an omitted end. Reset the zoom models to take the declaration's default there. */
function zoomOmitsEnd(option: EChartsCoreOption): boolean {
  return optionEntries(option.dataZoom).some(zoom => isOptionObject(zoom)
    && ((zoom.start == null && zoom.startValue == null) || (zoom.end == null && zoom.endValue == null)));
}

/**
 * Keep the grid and Brush models during compatible redraws so active drags survive. Replace the other components, with
 * dataZoom merging by default; any replace-merge component whose retained id changes slot or drops a key path (and
 * dataZoom when its deep keys change or live bounds would survive at omitted ends) is listed in `fresh` to be emptied first.
 * Changes to root keys, root nullish resets, zoom shape, or grid/Brush deep keys or slot identities require a full rebuild,
 * and so does a component array a merge cannot match to a fresh chart (`mergeBlocked`).
 * Unrecognized object or array keys also require one so components outside the replaceMerge list cannot linger.
 */
export function setOptionMode(
  previous: EChartsCoreOption | null, next: EChartsCoreOption, { wasZoomed = false } = {},
): { notMerge: true; fresh?: never } | { replaceMerge: string[]; fresh?: string[] } {
  if (!previous) return { notMerge: true };
  // The option manager keeps its media list until a rebuild, so a merge would keep re-applying a dropped branch (#3658).
  if (previous.media != null && next.media == null) return { notMerge: true };
  if ([...KEPT, ...COMPONENT_TYPES].some(key => key !== 'series' && (mergeBlocked(previous[key]) || mergeBlocked(next[key])))) return { notMerge: true };
  const keys = Object.keys(next);
  const shape = zoomShape(next.dataZoom);
  if (shape === null || shape !== zoomShape(previous.dataZoom)) return { notMerge: true };
  if (DRAG_COMPONENTS.some(key => deepKeyShape(next[key]) !== deepKeyShape(previous[key]) || slotIdentity(next[key]) !== slotIdentity(previous[key]))) {
    return { notMerge: true };
  }
  if (keys.length !== Object.keys(previous).length || keys.some(key => !(key in previous))) return { notMerge: true };
  if (keys.some(key => !KEPT.includes(key) && !COMPONENT_TYPES.has(key) && (
    (previous[key] != null && next[key] == null)
    || (!ROOT_OBJECTS.has(key) && typeof next[key] === 'object' && next[key] !== null)
  ))) return { notMerge: true };
  const replaceMerge = keys.filter(key => COMPONENT_TYPES.has(key));
  const fresh = replaceMerge.filter(key => key !== 'series' && needsFreshComponent(previous[key], next[key]));
  if (deepKeyShape(next.dataZoom) !== deepKeyShape(previous.dataZoom) || (wasZoomed && zoomOmitsEnd(next))) {
    fresh.push('dataZoom');
  }
  return fresh.length > 0 ? { replaceMerge, fresh } : { replaceMerge };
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

function keepsSeries(previous: unknown, next: unknown) {
  const old = componentEntries(previous);
  const current = componentEntries(next);
  return old.length === current.length && !mergeBlocked(current) && current.every((entry, index) => {
    const before = old[index];
    return isOptionObject(entry) && isOptionObject(before) && normalizeIdName(entry.id) !== null
      && normalizeIdName(entry.id) === normalizeIdName(before.id) && entry.type === before.type;
  }) && !needsFreshComponent(previous, next);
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
    && zoomShape(next.dataZoom) === EMPTY_ZOOM_SHAPE && keepsSeries(previous.resolved.series, next.series));
  return { fresh, mode, movedTooltip, keepMarks };
}

export function applyOption(
  instance: ECharts, previous: AppliedOption | null, next: EChartsCoreOption,
  { zoomed, defaultHost, markContinuity, retained, resize, capture, eager }: {
    zoomed: { current: boolean }; defaultHost: () => HTMLElement | null; markContinuity?: boolean;
    retained?: { current: boolean }; resize?: () => void; capture?: boolean; eager?: boolean;
  },
): boolean {
  const wasZoomed = zoomed.current;
  const sameZoom = previous !== null && wasZoomed
    && sameDrawing(zoomDeclaration(previous.resolved), zoomDeclaration(next), { compareFunctions: true });
  const live = sameZoom ? readLiveZooms(instance) : [];
  const { fresh, mode, movedTooltip, keepMarks } = planOptionApplication(previous, next, { wasZoomed, defaultHost, markContinuity });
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
    const dom = live.length > 0 ? instance.getDom() : null;
    const pending = { zooms: live, restored: false };
    if (dom) pendingZoom.set(dom, pending);
    try {
      // Let the same zrender frame apply the option and paint the reused marks.
      const lazyUpdate = !!resize || (keepMarks && !capture && !eager);
      instance.setOption(next, lazyUpdate ? { ...mode, lazyUpdate } : mode);
      // ECharts consumes its pending option in resize. Keep the zoom handoff registered until that update runs.
      resize?.();
    } finally {
      if (dom) pendingZoom.delete(dom);
    }
    zoomed.current = pending.restored || zoomed.current;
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
  const applied = useRef<(AppliedOption & { input: EChartsCoreOption; themeRevision: ReturnType<typeof useThemeRevision> }) | null>(null);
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
  // font that arrived before this chart's first draw, so that draw measures text in the arrived font (#3658). A drawn chart measures
  // with a later arrival at its next option application: applying the option on the arrival alone moved a running Brush (#3672).
  // Until then it paints the text where it stands in the arrived font (#4442).
  const fontGeneration = useChartFontGeneration({ enabled: true });
  useEffect(() => { if (ready.current) lateText.current = true; }, [fontGeneration]);
  /** Set by the mount effect: releases everything a chart that failed its first draw still holds (observer, engine, zrender handler). */
  const releaseFailed = useRef<(() => void) | null>(null);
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
    const takeLateText = (paintText: (chart: ECharts) => void) => {
      if (!lateText.current || !visible) return;
      lateText.current = false;
      columnAxis.current?.repaintText();
      paintText(instance);
    };
    let changed = false;
    const retained = { current: false };
    if (previous?.input !== option || previous.themeRevision !== themeRevision) {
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
      if (changed) {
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
          if (!markContinuity || previous?.envKey !== envKey) refreshThemeAxisText(instance, axisText);
          // setOption can synchronously emit its first rendered event. Publish the new axis
          // after the main painter succeeds and before ZRender sends that event.
          reportLayout(next);
          // Ahead of the option, so one paint covers both.
          takeLateText(redrawText);
          if (!applyOption(instance, previous, next, { zoomed, defaultHost: getTooltipHost, markContinuity, retained, resize, capture, eager: flush })) {
            pendingLayout.current = null;
            chart.current = null;
            releaseFailed.current?.();
            setUnavailable(true);
            return;
          }
          if (!previous) instance.on('datazoom', () => { zoomed.current = true; });
          applied.current = { resolved: next, envKey, input: option, themeRevision };
        }
      } else {
        cancelOptionFrame();
        pendingOption.current = false;
        applied.current = { resolved: previous ? previous.resolved : next, envKey, input: option, themeRevision };
      }
    } else {
      cancelOptionFrame();
      pendingOption.current = false;
    }
    if (!changed) {
      if (previous) reportLayout(previous.resolved);
      if (resize || capture) takeLateText(redrawText);
      if (resize) resize();
      else if (capture && hasPendingOption(instance)) instance.resize({ width: instance.getWidth(), height: instance.getHeight() });
    }

    // Bind events after the first draw succeeds and before the initial Brush cursor so synchronous cursor events are delivered (#3798).
    if (!ready.current) {
      onFirstHover(instance, () => splitHover(instance));
      syncEvents(instance);
    }

    const armed = appliedBrushCursor.current;
    const rearm = changed && !retained.current && brushCursor?.brushType !== false;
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
    if (capture || resizing) instance.getZr?.().flush();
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
    if (!visible) cancelOptionFrame();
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
      instance = echarts.init(node, chartEChartsTheme(node), { renderer: 'canvas' });
    } catch (cause) {
      reportChartUnavailable(cause);
      setUnavailable(true);
      return;
    }
    let catchingUp = false;
    // Decided once per engine: a page opts in before it loads.
    const reportRanges = observing() ? rangeReporter(instance, () => latest.current.ariaLabel) : null;
    const paint = gatePaint(instance, () => latest.current.visible || catchingUp, reportRanges ? () => { completeLayout(); reportRanges(); } : completeLayout);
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
      const zr = instance.getZr?.();
      // Disposing an engine whose canvas context was never acquired throws inside zrender, after it has stopped its loop but before
      // it removes the DOM listeners of its handler: remove those here so nothing stays registered on the detached node.
      try { instance.dispose(); } catch { try { zr?.handler?.dispose(); } catch { /* the engine is already unusable */ } }
    };
    const unsubscribe = subscribeMotion(() => {
      if (latest.current.visible) refreshReducedPaint(instance);
      else motionRefresh.current = true;
    });
    const getDataURL = instance.getDataURL;
    if (getDataURL) instance.getDataURL = function (opts) {
      if (catchingUp || (latest.current.visible && !pendingSize.current && !pendingOption.current && !hasPendingOption(instance))) {
        return getDataURL.call(this, opts);
      }
      catchingUp = true;
      try {
        latest.current.draw({ capture: true });
        return getDataURL.call(this, opts);
      } finally {
        catchingUp = false;
      }
    };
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
        if (!instance.isDisposed?.()) instance.dispose();
      }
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
