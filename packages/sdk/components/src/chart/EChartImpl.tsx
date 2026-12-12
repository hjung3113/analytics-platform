import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, BoxplotChart, CustomChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GraphicComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { cn, prefersReducedMotion, subscribeMotion } from '@ap/ui';
import { useThemeRevision } from '@ap/ui/theme';
import { isOptionObject, sameDrawing } from './chartDrawing';
import { baseTextStyle, type BrushCursor, type EChartInternalProps } from './EChart';
import { ChartUnavailable, reportChartUnavailable } from './ChartUnavailable';
import { CHART_HEIGHTS, CHART_THEME_AXIS_KEYS, chartAxisTextStyle, chartEChartsTheme, chartMarkFontSize } from './chartMarks';
import { useChartFontGeneration } from './chartTextMeasure';

echarts.use([LineChart, BarChart, BoxplotChart, CustomChart, PieChart, ScatterChart, GraphicComponent, GridComponent, TooltipComponent, DataZoomComponent, BrushComponent, ToolboxComponent, MarkAreaComponent, MarkLineComponent, LabelLayout, CanvasRenderer]);

// The handoff is scoped to one setOption. Run after the model merge and before dataZoom calculates its windows.
const pendingZoom = new WeakMap<HTMLElement, { zooms: ZoomState[]; restored: boolean }>();
echarts.registerProcessor(echarts.PRIORITY.PROCESSOR.FILTER - 1, {
  overallReset(model, api) {
    const dom = api.getDom();
    const pending = pendingZoom.get(dom);
    if (!pending) return;
    pendingZoom.delete(dom);

    const models = zoomModels(model as unknown as ChartModel);
    const topology = readZoomTopology(models);
    if (!sameDrawing(topology, pending.zooms.map(zoom => zoom.topology))) return;

    models.forEach((zoom, index) => {
      const { raw, mode } = pending.zooms[index]!;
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

/** One option node: a global `animation` flag plus a series array or a single series object. */
type AnimationOption = { animation?: boolean | 'auto' | null; series?: unknown; [key: string]: unknown };

const POINTER_AXES = ['xAxis', 'yAxis', 'radiusAxis', 'angleAxis', 'singleAxis', 'parallelAxis'] as const;

function withPointerMotion(next: AnimationOption, policy: 'reduce' | 'restore', base?: AnimationOption) {
  const map = (key: string) => {
    if (next[key] === undefined) return;
    const standalonePointer = key === 'axisPointer';
    const defaults = optionEntries(base?.[key]);
    const update = (entry: unknown, index: number) => {
      if (!isOptionObject(entry)) return entry;
      const pointer = standalonePointer ? entry : entry.axisPointer;
      const baseEntry = defaults[index];
      const basePointer = standalonePointer || !isOptionObject(baseEntry) ? baseEntry : baseEntry.axisPointer;
      const original = isOptionObject(pointer) ? pointer : {};
      const defaultAnimation = key === 'tooltip' ? 'auto' : null;
      const inherited = isOptionObject(basePointer) && basePointer.animation !== undefined ? basePointer.animation : defaultAnimation;
      const restored = original.animation === undefined ? inherited : original.animation;
      const updated = { ...original, animation: policy === 'reduce' ? false : restored };
      return standalonePointer ? updated : { ...entry, axisPointer: updated };
    };
    next[key] = Array.isArray(next[key]) ? next[key].map(update) : update(next[key], 0);
  };
  // Tooltip's default axis pointer animation is "auto", which bypasses the global motion flag.
  for (const key of ['axisPointer', 'tooltip', ...POINTER_AXES]) map(key);
}

/** Apply the motion override to an option layer without editing the consumer's objects. */
function withMotion<T extends AnimationOption>(option: T, policy: 'reduce' | 'restore', base?: AnimationOption): T {
  const inherited = base?.animation === undefined ? 'auto' : base.animation;
  const restored = option.animation === undefined ? inherited : option.animation;
  const animation = policy === 'reduce' ? false : restored;
  const next = { ...option, animation };
  if (option.series !== undefined) {
    const defaults = optionEntries(base?.series).filter(isOptionObject);
    const series = (entry: unknown, index: number) => {
      if (!isOptionObject(entry)) return entry;
      const fallback = entry.id === undefined ? defaults[index] : defaults.find(item => item.id === entry.id);
      // null on a series restores inheritance from the global setting in ECharts.
      const restored = entry.animation === undefined ? fallback?.animation ?? null : entry.animation;
      return { ...entry, animation: policy === 'reduce' ? false : restored };
    };
    next.series = Array.isArray(option.series) ? option.series.map(series) : series(option.series, 0);
  }
  withPointerMotion(next, policy, base);
  return next;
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
  // Responsive and timeline overrides merge over this base, so their explicit styles still win. The base is copied
  // before its axes are written: a class-backed or frozen consumer base passes the walk by reference.
  const base: Record<string, unknown> = next.baseOption === undefined ? next : (next.baseOption = { ...(next.baseOption as object) });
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
  eachTargetAxis: (visit: (dimension: string, index: number) => void) => void;
  setRawRange: (range: ZoomRange) => void;
};
type ChartModel = {
  eachComponent?: (key: 'dataZoom', visit: (model: LiveDataZoom) => void) => void;
  getTheme?: () => { option: Record<string, unknown> };
};
type ModelAccess = { getModel?: () => ChartModel | null };

/** Writes the current axis text into the live instance theme (`init` keeps a copy, shared by every model the engine builds later),
 * so an axis a later resize or notMerge draw creates takes the current tokens. An engine without a model (before its first draw) or
 * a test double whose model has no theme has nothing to refresh. */
function refreshThemeAxisText(instance: ECharts, axisText: AxisText): void {
  const theme = (instance as unknown as ModelAccess).getModel?.()?.getTheme?.().option;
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
  reducedMotion: boolean;
  restoreMotion?: boolean;
};

export function resolveOption(option: EChartsCoreOption, env: OptionEnvironment): EChartsCoreOption {
  const merged = applyChartTypography({ textStyle: env.baseText, animationDuration: 0, animationDurationUpdate: 0, useUTC: true, ...option }, env);
  // The sibling host keeps an HTML tooltip outside the named image. A destination the caller declared (a selector, an element or a
  // callback) stands, in the one tooltip object or in each entry of a tooltip array; only an entry without one moves to the host.
  if (merged.tooltip !== undefined) {
    const toHost = (entry: unknown) => (isOptionObject(entry) && entry.appendTo === undefined ? { ...entry, appendTo: env.tooltipHost } : entry);
    merged.tooltip = Array.isArray(merged.tooltip) ? merged.tooltip.map(toHost) : toHost(merged.tooltip);
  }
  // ECharts can read animation at the series and media layers before consulting the global option.
  if (!env.reducedMotion && !env.restoreMotion) return merged;
  const policy = env.reducedMotion ? 'reduce' : 'restore';
  const next = withMotion(merged, policy);
  if (merged.baseOption !== undefined) next.baseOption = withMotion(merged.baseOption, policy);
  if (merged.media !== undefined) next.media = merged.media.map(entry => (
    entry.option ? { ...entry, option: withMotion(entry.option, policy, merged.baseOption ?? merged) } : entry
  ));
  return next;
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

function readZoomTopology(models: LiveDataZoom[]): ZoomTopology[] {
  return models.map(zoom => {
    const axes: ZoomTopology['axes'] = [];
    zoom.eachTargetAxis((dimension, index) => axes.push([dimension, index]));
    return { id: zoom.id, axes };
  });
}

function readLiveZooms(instance: ECharts): ZoomState[] {
  const models = zoomModels((instance as unknown as ModelAccess).getModel?.());
  const topology = readZoomTopology(models);
  return models.map((zoom, index) => {
    const { start, end, startValue, endValue } = zoom.settledOption;
    return { topology: topology[index]!, raw: { start, end, startValue, endValue }, mode: zoom.getRangePropMode() };
  });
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

export function applyOption(
  instance: ECharts, previous: AppliedOption | null, next: EChartsCoreOption,
  { zoomed, defaultHost, markContinuity, retained, motionOnly }: {
    zoomed: { current: boolean }; defaultHost: () => HTMLElement | null; markContinuity?: boolean;
    retained?: { current: boolean };
    motionOnly?: boolean;
  },
): boolean {
  const wasZoomed = zoomed.current;
  const sameZoom = previous !== null && wasZoomed
    && sameDrawing(zoomDeclaration(previous.resolved), zoomDeclaration(next), { compareFunctions: true });
  const live = sameZoom ? readLiveZooms(instance) : [];
  const { fresh, ...mode } = setOptionMode(previous?.resolved ?? null, next, { wasZoomed });
  const movedTooltip = previous && tooltipDestinationChanged(previous.resolved, next, defaultHost);
  const keepMarks = !!(markContinuity && previous && 'replaceMerge' in mode && !fresh && !movedTooltip
    && zoomShape(next.dataZoom) === EMPTY_ZOOM_SHAPE && keepsSeries(previous.resolved.series, next.series));
  if (retained) retained.current = keepMarks || !!motionOnly;
  // Matching ids still merge under replaceMerge. Empty series and any components that need a fresh model first.
  if (!motionOnly && 'replaceMerge' in mode && !keepMarks) {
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
      // Let the same zrender frame apply the option and paint the first animation step.
      const settings = motionOnly ? { silent: true } : mode;
      instance.setOption(next, !motionOnly && keepMarks ? { ...settings, lazyUpdate: true } : settings);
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
export default function EChartImpl({ option, height = CHART_HEIGHTS.regular, onEvents, onInit, onReady, onResize, brushCursor, ariaLabel, className, markContinuity }: EChartInternalProps) {
  const el = useRef<HTMLDivElement>(null);
  const tooltipHost = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  const ready = useRef(false);
  const applied = useRef<AppliedOption | null>(null);
  const applyMotion = useRef<(() => void) | null>(null);
  const zoomed = useRef(false);
  const getTooltipHost = useCallback(() => tooltipHost.current, []);
  const appliedBrushCursor = useRef<BrushCursor>(undefined);
  const themeRevision = useThemeRevision();
  // The root text family names the font generation (`chartFontFamily`, read at each option application). Subscribing counts a web
  // font that arrived before this chart's first draw, so that draw measures text in the arrived font (#3658). A drawn chart takes
  // a later arrival at its next option application: redrawing it on the arrival alone moved a running Brush (#3672).
  useChartFontGeneration({ enabled: true });
  /** Set by the mount effect: releases everything a chart that failed its first draw still holds (observer, engine, zrender handler). */
  const releaseFailed = useRef<(() => void) | null>(null);
  const events = useRef(onEvents);
  useEffect(() => { events.current = onEvents; }, [onEvents]);
  const callbacks = useRef({ onInit, onResize });
  // Layout effect: an attached ResizeObserver can fire before this commit's passive effects run.
  useLayoutEffect(() => { callbacks.current = { onInit, onResize }; }, [onInit, onResize]);
  // The engine cannot start where there is no canvas 2d context (jsdom): detected by the attempt, not by sniffing the environment (#1862).
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!el.current) return;
    let instance: ECharts;
    try {
      instance = echarts.init(el.current, chartEChartsTheme(el.current), { renderer: 'canvas' });
    } catch (cause) {
      reportChartUnavailable(cause);
      setUnavailable(true);
      return;
    }
    chart.current = instance;
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(entries => {
      const size = entries?.[0]?.contentRect;
      if (!size || size.width !== instance.getWidth() || size.height !== instance.getHeight()) instance.resize();
      callbacks.current.onResize?.(instance.getWidth());
    }) : null;
    observer?.observe(el.current);
    let failed = false;
    releaseFailed.current = () => {
      failed = true;
      observer?.disconnect();
      const zr = instance.getZr?.();
      // Disposing an engine whose canvas context was never acquired throws inside zrender, after it has stopped its loop but before
      // it removes the DOM listeners of its handler: remove those here so nothing stays registered on the detached node.
      try { instance.dispose(); } catch { try { zr?.handler?.dispose(); } catch { /* the engine is already unusable */ } }
    };
    const unsubscribe = subscribeMotion(() => {
      if (instance.isDisposed?.()) return;
      if (prefersReducedMotion()) {
        const zr = instance.getZr?.();
        for (const element of zr?.storage?.getDisplayList?.() ?? []) element.stopAnimation(undefined, true);
        zr?.refresh?.();
      }
      applyMotion.current?.();
    });
    callbacks.current.onInit?.(instance);
    return () => {
      unsubscribe();
      releaseFailed.current = null;
      applyMotion.current = null;
      if (!failed) {
        observer?.disconnect();
        if (!instance.isDisposed?.()) instance.dispose();
      }
      chart.current = null; applied.current = null; zoomed.current = false; ready.current = false;
    };
  }, []);

  useEffect(() => {
    const instance = chart.current;
    const element = el.current;
    if (!instance || !element) return;
    let lastReducedMotion: boolean;
    const draw = ({ motionOnly }: { motionOnly: boolean }) => {
      if (chart.current !== instance) return;
      const reducedMotion = prefersReducedMotion();
      if (motionOnly && reducedMotion === lastReducedMotion) return;

      const axisText = chartAxisTextStyle(element);
      const envKey = JSON.stringify([themeRevision, axisText]);
      const previous = applied.current;
      if (!motionOnly && (!markContinuity || previous?.envKey !== envKey)) refreshThemeAxisText(instance, axisText);
      // Stable ids still let the engine reuse bars. Calm draws their final geometry on the next paint.
      const drawing: EChartsCoreOption = markContinuity ? {
        ...option, animationDuration: 0, animationDurationUpdate: 0,
      } : option;
      const next = resolveOption(drawing, {
        axisText,
        baseText: { ...baseTextStyle },
        markSize: chartMarkFontSize(element),
        tooltipHost: getTooltipHost,
        reducedMotion,
        restoreMotion: motionOnly,
      });
      const retained = { current: false };
      if (!applyOption(instance, previous, next, { zoomed, defaultHost: getTooltipHost, markContinuity, retained, motionOnly })) {
        // Release now: zrender stops its animation loop first, so the half-built layer is never painted on the next frame.
        chart.current = null;
        releaseFailed.current?.();
        setUnavailable(true);
        return;
      }
      // Listen only once the first draw succeeded: a chart that failed it keeps nothing registered (#1862).
      if (!previous) instance.on('datazoom', () => { zoomed.current = true; });
      applied.current = { resolved: next, envKey };
      lastReducedMotion = reducedMotion;
      if (!retained.current) appliedBrushCursor.current = undefined;
    };
    draw({ motionOnly: false });
    // A preference change merges the same drawing into the live models before the next input.
    applyMotion.current = () => draw({ motionOnly: true });
    return () => { applyMotion.current = null; };
  }, [option, themeRevision, getTooltipHost, markContinuity]);

  // Handlers are read through `events` at call time; only a changed set of event names rebinds.
  const eventNames = onEvents ? Object.keys(onEvents).join(',') : '';
  useEffect(() => {
    const instance = chart.current;
    if (!instance || !eventNames) return;
    const handlers = eventNames.split(',').map(name => ({
      name, handle: (params: unknown) => events.current?.[name]?.(params, instance),
    }));
    for (const { name, handle } of handlers) instance.on(name, handle);
    return () => { for (const { name, handle } of handlers) instance.off(name, handle); };
  }, [eventNames]);

  useEffect(() => {
    const instance = chart.current;
    if (!instance || sameDrawing(appliedBrushCursor.current, brushCursor)) return;
    appliedBrushCursor.current = brushCursor;
    if (!brushCursor) return;
    const { silent, ...brushOption } = brushCursor;
    const action = { type: 'takeGlobalCursor', key: 'brush', brushOption };
    if (silent) instance.dispatchAction(action, { silent: true });
    else instance.dispatchAction(action);
    // The cursor action redraws the chart. Update the display list before the next pointer hit test.
    instance.getZr?.().flush();
  });

  useEffect(() => {
    const instance = chart.current;
    if (!instance || !applied.current || ready.current) return;
    ready.current = true;
    onReady?.(instance);
  }, [onReady]);

  if (unavailable) return <ChartUnavailable height={height} className={className} />;
  // The stage keeps the sibling host outside the named image and the size of the plot, so ECharts' confined coordinates and
  // CHART_TOOLTIP_FIT's `max-width: 100%` both use the plot size (#3496, #3498). It is positioned on its own: a caller class such as
  // `static` overrides the outer `relative` and would otherwise let the host span a larger positioned ancestor.
  // eslint-disable-next-line shadcn/no-inline-styles -- chart height comes from the height prop at runtime
  return <div className={cn('relative', className, 'w-full')} style={{ height }}>
    <div className="relative h-full w-full [&[data-direct-range-moving]>[data-chart-tooltip]]:invisible">
      <div ref={el} role="img" aria-label={ariaLabel} className="h-full w-full" />
      <div ref={tooltipHost} data-chart-tooltip="" className="pointer-events-none absolute inset-0" />
    </div>
  </div>;
}
