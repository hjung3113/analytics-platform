import { useCallback, useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, BoxplotChart, CustomChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GraphicComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { cn, prefersReducedMotion } from '@ap/ui';
import { useThemeRevision } from '@ap/ui/theme';
import { isOptionObject, sameDrawing } from './chartDrawing';
import { baseTextStyle, type EChartProps } from './EChart';
import { ChartUnavailable, reportChartUnavailable } from './ChartUnavailable';
import { CHART_HEIGHTS, CHART_THEME_AXIS_KEYS, chartAxisTextStyle, chartEChartsTheme, chartMarkFontSize } from './chartMarks';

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
type AnimationOption = { animation?: boolean; series?: unknown };

/** Copies the node with `animation` forced off here and on every series entry; never mutates the input. */
function animationOff<T extends AnimationOption>(option: T): T {
  const next = { ...option, animation: false } as T;
  if (option.series !== undefined) {
    next.series = Array.isArray(option.series)
      ? option.series.map(entry => animationOff(entry as AnimationOption))
      : animationOff(option.series as AnimationOption);
  }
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
/** Merged, never replaced: each owns a drag in progress. The inside dataZoom's roam controller lives on the grid's coordinate
 * system (#705), and the brush component holds the brush being drawn (#808); replacing any of them drops the drag. */
const KEPT = ['dataZoom', 'grid', 'brush'];
/** Entries and their keys: a merge cannot remove a key, so only the same keys may merge (orientation adds `containLabel` to the grid
 * and swaps `xAxisIndex`/`yAxisIndex` on the brush). */
const keyShape = (component: unknown): string => JSON.stringify((Array.isArray(component) ? component : component ? [component] : []).map(entry => Object.keys(entry as object).sort()));
type ZoomShape = { id?: unknown; type?: unknown; xAxisIndex?: unknown; yAxisIndex?: unknown };
const zoomShape = (zoom: unknown): string | null => {
  if (!Array.isArray(zoom) || zoom.length === 0) return null;
  return JSON.stringify(zoom.map((z: ZoomShape) => [z.id, z.type, z.xAxisIndex, z.yAxisIndex]));
};

/** A dataZoom merge keeps the live bound at an omitted end. Rebuild to take the declaration's default there. */
function zoomOmitsEnd(option: EChartsCoreOption): boolean {
  return optionEntries(option.dataZoom).some(zoom => isOptionObject(zoom)
    && ((zoom.start == null && zoom.startValue == null) || (zoom.end == null && zoom.endValue == null)));
}

/**
 * How the next option replaces the last one. A notMerge rebuilds every component, including the inside dataZoom whose roam
 * controller owns a drag in progress: a re-render while the user drags the zoomed plot (press, or the zoom echo through
 * `datazoom`) dropped the pan (#705), and one while brushing (a width-dependent note layout on resize) dropped the brush (#808).
 * When the root keys, the dataZoom shape and the keys of the merged components are unchanged, every other component is replaced
 * (`replaceMerge`; EChartImpl empties the series first, since a matching id would merge) and only dataZoom, grid and brush
 * merge, so the drag survives; root settings (`textStyle`, `animation`…)
 * merge, and the same key set means none is left behind. A key that is neither a known component nor a plain root setting
 * (an object or array outside the list) rebuilds, so a component type added later cannot linger. Any other change rebuilds as before.
 */
export function setOptionMode(
  previous: EChartsCoreOption | null, next: EChartsCoreOption, { wasZoomed = false } = {},
): { notMerge: true } | { replaceMerge: string[] } {
  if (!previous) return { notMerge: true };
  const keys = Object.keys(next);
  const shape = zoomShape(next.dataZoom);
  if (shape === null || shape !== zoomShape(previous.dataZoom)) return { notMerge: true };
  if (KEPT.some(key => keyShape(next[key]) !== keyShape(previous[key]))) return { notMerge: true };
  if (wasZoomed && zoomOmitsEnd(next)) return { notMerge: true };
  if (keys.length !== Object.keys(previous).length || keys.some(key => !(key in previous))) return { notMerge: true };
  if (keys.some(key => !KEPT.includes(key) && !COMPONENT_TYPES.has(key) && !ROOT_OBJECTS.has(key) && typeof next[key] === 'object' && next[key] !== null)) return { notMerge: true };
  return { replaceMerge: keys.filter(key => COMPONENT_TYPES.has(key)) };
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

/** A matching id reuses the tooltip view under replaceMerge. The HTML tooltip selects its parent only on init. */
function clearTooltip(instance: ECharts): void {
  instance.setOption({ tooltip: [] }, { replaceMerge: ['tooltip'], silent: true, lazyUpdate: true });
}

type OptionEnvironment = {
  axisText: AxisText;
  baseText: { fontFamily: string; fontSize: number; color: string };
  markSize: number;
  tooltipHost: () => HTMLElement | null;
  reducedMotion: boolean;
};

export function resolveOption(option: EChartsCoreOption, env: OptionEnvironment): EChartsCoreOption {
  const merged = applyChartTypography({ textStyle: env.baseText, animationDuration: 120, useUTC: true, ...option }, env);
  // The sibling host keeps an HTML tooltip outside the named image. A destination the caller declared (a selector, an element or a
  // callback) stands, in the one tooltip object or in each entry of a tooltip array; only an entry without one moves to the host.
  if (merged.tooltip !== undefined) {
    const toHost = (entry: unknown) => (isOptionObject(entry) && entry.appendTo === undefined ? { ...entry, appendTo: env.tooltipHost } : entry);
    merged.tooltip = Array.isArray(merged.tooltip) ? merged.tooltip.map(toHost) : toHost(merged.tooltip);
  }
  // Canvas never sees the CSS reduced-motion rules (06 §26), so the OS preference is enforced here, re-read on
  // every setOption and applied after the consumer merge: a series-level `animation` beats the global flag
  // (echarts 6.1 Series.js), so both are forced off in every shape echarts accepts — the top level, baseOption
  // (OptionManager makes it the effective option) and each media[].option override (Global.js merges it last).
  // Copies only: the consumer's option object is never mutated. With motion allowed nothing is overridden.
  let next = merged;
  if (env.reducedMotion) {
    const forced = animationOff(merged);
    if (forced.baseOption !== undefined) forced.baseOption = animationOff(forced.baseOption);
    if (forced.media !== undefined) forced.media = forced.media.map(entry => (entry.option ? { ...entry, option: animationOff(entry.option) } : entry));
    next = forced;
  }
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

function applyOption(
  instance: ECharts, previous: AppliedOption | null, next: EChartsCoreOption,
  { zoomed, defaultHost }: { zoomed: { current: boolean }; defaultHost: () => HTMLElement | null },
): boolean {
  const wasZoomed = zoomed.current;
  const sameZoom = previous !== null && wasZoomed
    && sameDrawing(zoomDeclaration(previous.resolved), zoomDeclaration(next), { compareFunctions: true });
  const live = sameZoom ? readLiveZooms(instance) : [];
  const mode = setOptionMode(previous?.resolved ?? null, next, { wasZoomed });
  // A matching series id still merges under replaceMerge. Empty the series before applying the new drawing.
  if ('replaceMerge' in mode) {
    if (previous && tooltipDestinationChanged(previous.resolved, next, defaultHost)) clearTooltip(instance);
    instance.setOption({ series: [] }, { replaceMerge: ['series'], silent: true, lazyUpdate: true });
  }
  // Consume the snapshot before setOption so a zoom from an updated listener is kept for the next apply.
  zoomed.current = false;
  if (previous) {
    const dom = live.length > 0 ? instance.getDom() : null;
    const pending = { zooms: live, restored: false };
    if (dom) pendingZoom.set(dom, pending);
    try {
      instance.setOption(next, mode);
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
export default function EChartImpl({ option, height = CHART_HEIGHTS.regular, onEvents, onReady, onResize, ariaLabel, className }: EChartProps) {
  const el = useRef<HTMLDivElement>(null);
  const tooltipHost = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  const applied = useRef<AppliedOption | null>(null);
  const zoomed = useRef(false);
  const getTooltipHost = useCallback(() => tooltipHost.current, []);
  const themeRevision = useThemeRevision();
  /** Set by the mount effect: releases everything a chart that failed its first draw still holds (observer, engine, zrender handler). */
  const releaseFailed = useRef<(() => void) | null>(null);
  const events = useRef(onEvents);
  useEffect(() => { events.current = onEvents; }, [onEvents]);
  const resized = useRef(onResize);
  resized.current = onResize;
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
    const markZoomed = () => { zoomed.current = true; };
    instance.on('datazoom', markZoomed);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { instance.resize(); resized.current?.(instance.getWidth()); }) : null;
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
    onReady?.(instance);
    return () => {
      releaseFailed.current = null;
      if (!failed) {
        observer?.disconnect();
        if (!instance.isDisposed?.()) instance.dispose();
      }
      chart.current = null; applied.current = null; zoomed.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the effect owns mount/unmount only; onReady is read once at mount
  }, []);

  useEffect(() => {
    const instance = chart.current;
    if (!instance || !el.current) return;
    const axisText = chartAxisTextStyle(el.current);
    const envKey = JSON.stringify([themeRevision, axisText]);
    refreshThemeAxisText(instance, axisText);
    const next = resolveOption(option, {
      axisText,
      baseText: { ...baseTextStyle },
      markSize: chartMarkFontSize(el.current),
      tooltipHost: getTooltipHost,
      reducedMotion: prefersReducedMotion(),
    });
    const previous = applied.current;
    if (!applyOption(instance, previous, next, { zoomed, defaultHost: getTooltipHost })) {
      // Release now: zrender stops its animation loop first, so the half-built layer is never painted on the next frame.
      chart.current = null;
      releaseFailed.current?.();
      setUnavailable(true);
      return;
    }
    applied.current = { resolved: next, envKey };
  }, [option, themeRevision, getTooltipHost]);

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

  if (unavailable) return <ChartUnavailable height={height} className={className} />;
  // The stage keeps the sibling host outside the named image and the size of the plot, so ECharts' confined coordinates and
  // CHART_TOOLTIP_FIT's `max-width: 100%` both use the plot size (#3496, #3498). It is positioned on its own: a caller class such as
  // `static` overrides the outer `relative` and would otherwise let the host span a larger positioned ancestor.
  // eslint-disable-next-line shadcn/no-inline-styles -- chart height comes from the height prop at runtime
  return <div className={cn('relative', className, 'w-full')} style={{ height }}>
    <div className="relative h-full w-full">
      <div ref={el} role="img" aria-label={ariaLabel} className="h-full w-full" />
      <div ref={tooltipHost} className="pointer-events-none absolute inset-0" />
    </div>
  </div>;
}
