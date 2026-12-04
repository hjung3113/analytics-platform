import { useContext, useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, BoxplotChart, CustomChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GraphicComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
// @ts-expect-error -- echarts ships these modules' declarations under types/src (imported below), not beside the files.
import { mappingToExists as untypedMappingToExists, setComponentTypeToKeyInfo as untypedSetComponentTypeToKeyInfo } from 'echarts/lib/util/model.js';
// @ts-expect-error -- as above.
import UntypedComponentModel from 'echarts/lib/model/Component.js';
import type { ComponentModelConstructor } from 'echarts/types/src/model/Component.js';
import type { mappingToExists as MappingToExists, setComponentTypeToKeyInfo as SetComponentTypeToKeyInfo } from 'echarts/types/src/util/model.js';
import { cn, prefersReducedMotion } from '@ap/ui';
import { useThemeRevision } from '@ap/ui/theme';
import { DeclaredQueryPanelContext } from '../workspace/panelContext';
import { isOptionObject, sameDrawing } from './chartDrawing';
import { baseTextStyle, type EChartProps } from './EChart';
import { ChartUnavailable, reportChartUnavailable } from './ChartUnavailable';
import { CHART_ECHARTS_GEOMETRY, CHART_HEIGHTS, chartAxisTextStyle, chartMarkFontSize } from './chartMarks';

echarts.use([LineChart, BarChart, BoxplotChart, CustomChart, PieChart, ScatterChart, GraphicComponent, GridComponent, TooltipComponent, DataZoomComponent, BrushComponent, ToolboxComponent, MarkAreaComponent, MarkLineComponent, LabelLayout, CanvasRenderer]);

const MOVE_TOOLTIP = 'moveTooltipDestination';
echarts.registerAction({ type: MOVE_TOOLTIP, update: 'none' }, (payload, ecModel, api) => {
  // Like ECharts' changeMagicType, merge directly into the live model to bypass preprocessors and media replay.
  ecModel.mergeOption({ tooltip: payload.tooltip });
  ecModel.eachComponent('tooltip', model => {
    // TooltipView.init chooses the HTML parent. Recreate its content in place so no chart update or paint is scheduled.
    const view = api.getViewOfComponentModel(model);
    view.dispose(ecModel, api);
    view.init(ecModel, api);
    view.render(model, ecModel, api, payload);
  });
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

const mappingToExists: typeof MappingToExists = untypedMappingToExists;
const setComponentTypeToKeyInfo: typeof SetComponentTypeToKeyInfo = untypedSetComponentTypeToKeyInfo;
const componentModels = UntypedComponentModel as ComponentModelConstructor;
type ComponentEntries = Parameters<typeof MappingToExists>[1];
type AxisModelStandIn = { id: string; name: string; subType?: string };

/** The entries of a media branch that ECharts builds as new axis models on the first draw, by the engine's own steps: the base
 * axes as that draw creates them (`replaceAll`, which keeps an empty slot for each non-object entry), the branch matched by
 * id → name → index, and each match resolved to a model class. A branch entry gets a fresh model, so no base typography, when it
 * fills an empty slot, lands past the base, or changes the axis type. Each branch is matched against the base alone: which
 * branches apply, and in which order earlier ones renamed or added axes, depends on the viewport at each resize, while the
 * styled branches are prepared once and kept for every resize. */
function axesBranchAdds(key: AxisKey, baseAxes: unknown[], branchAxes: unknown[]): ReadonlySet<unknown> {
  try {
    const base = mappingToExists([], Array.from(baseAxes) as ComponentEntries, 'replaceAll');
    setComponentTypeToKeyInfo(base, key, componentModels);
    const existing = base.map(({ newOption, keyInfo }) => (newOption ? { id: keyInfo.id, name: keyInfo.name, subType: keyInfo.subType } : null));
    const mapped = mappingToExists(existing as AxisModelStandIn[], Array.from(branchAxes) as ComponentEntries, 'normalMerge');
    setComponentTypeToKeyInfo(mapped, key, componentModels);
    const fresh = mapped.filter(({ existing: model, newOption, keyInfo }) => newOption
      && (!model || componentModels.getClass(key, model.subType) !== componentModels.getClass(key, keyInfo.subType)));
    return new Set(fresh.map(item => item.newOption));
  } catch {
    // The matcher rejects duplicate ids as the engine would when it applies this branch; the engine reports that, not the typography.
    return new Set();
  }
}

/** Mirrors variant A's option walk, leaving point payloads and explicit axis typography in the consumer's hands. */
function applyChartTypography(option: EChartsCoreOption, element: Element): EChartsCoreOption {
  const markSize = chartMarkFontSize(element);
  const axisText = chartAxisTextStyle(element);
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
  // An axis a media branch adds has no base entry to inherit from, so it takes the defaults itself. Branch patches
  // to existing axes stay sparse, so they keep inheriting the base's explicit styles.
  if (Array.isArray(next.media)) {
    next.media = next.media.map(entry => {
      if (!isOptionObject(entry) || !isOptionObject(entry.option)) return entry;
      const branch: Record<string, unknown> = { ...entry.option };
      for (const key of AXIS_KEYS) {
        if (branch[key] === undefined) continue;
        const added = axesBranchAdds(key, optionEntries(base[key]), optionEntries(branch[key]));
        const styleAdded = (axis: unknown) => (added.has(axis) ? styleAxis(axis) : axis);
        branch[key] = Array.isArray(branch[key]) ? (branch[key] as unknown[]).map(styleAdded) : styleAdded(branch[key]);
      }
      return { ...entry, option: branch };
    });
  }
  return next;
}

/** The axis text defaults with the consumer's explicit values over them. */
function axisTypography(axis: Record<string, unknown>, axisText: Record<string, unknown>) {
  return {
    axisLabel: { ...axisText, ...(isOptionObject(axis.axisLabel) ? axis.axisLabel : {}) },
    nameTextStyle: { ...axisText, ...(isOptionObject(axis.nameTextStyle) ? axis.nameTextStyle : {}) },
  };
}

/** A theme-only redraw sends the base axes' typography (with any formatter), keyed by `id` or position, never by `name`, which a
 * branch may have renamed. A declared `media` rides along so ECharts itself applies base → active branches by id → name → index
 * (explicit branch styles win, a branch-added axis gets the new defaults) and its media backup holds the new theme for later
 * resizes; `redrawTheme` restores the live zoom that this replay resets. */
function themeTypographyPatch(resolved: EChartsCoreOption): EChartsCoreOption {
  const base = (isOptionObject(resolved.baseOption) ? resolved.baseOption : resolved) as Record<string, unknown>;
  const patch: EChartsCoreOption = {};
  for (const key of AXIS_KEYS) {
    if (base[key] === undefined) continue;
    patch[key] = optionEntries(base[key]).map(axis => (isOptionObject(axis) ? { ...(axis.id !== undefined && { id: axis.id }), axisLabel: axis.axisLabel, nameTextStyle: axis.nameTextStyle } : {}));
  }
  if (resolved.media !== undefined) patch.media = resolved.media;
  return patch;
}

type ZoomRange = { start?: unknown; end?: unknown; startValue?: unknown; endValue?: unknown };
type ZoomRangeMode = 'percent' | 'value';
type LiveDataZoom = { option: ZoomRange; settledOption: ZoomRange; _rangePropMode: [ZoomRangeMode, ZoomRangeMode] };
type ModelAccess = { getModel?: () => { eachComponent: (key: 'dataZoom', visit: (model: LiveDataZoom) => void) => void } };

const zoomRange = ({ start, end, startValue, endValue }: ZoomRange): ZoomRange => ({ start, end, startValue, endValue });

function redrawTheme(instance: ECharts, next: EChartsCoreOption): void {
  const zooms: { model: LiveDataZoom; option: ZoomRange; settled: ZoomRange; mode: LiveDataZoom['_rangePropMode'] }[] = [];
  (instance as unknown as ModelAccess).getModel?.().eachComponent('dataZoom', model => {
    zooms.push({ model, option: zoomRange(model.option), settled: zoomRange(model.settledOption), mode: [...model._rangePropMode] });
  });
  // ECharts merges active media and re-derives the zoom mode synchronously. Restore the public bounds
  // for immediate reads and the settled bounds and mode for the dataZoom processor on the next frame.
  instance.setOption(themeTypographyPatch(next), { silent: true, lazyUpdate: true });
  for (const { model, option, settled, mode } of zooms) {
    Object.assign(model.option, option);
    Object.assign(model.settledOption, settled);
    model._rangePropMode = mode;
  }
}

/** Component main types registered above: `replaceMerge` accepts only registered components (a root key such as `textStyle`, or an
 * unregistered `legend`, throws), so any other object key falls back to notMerge. */
const COMPONENT_TYPES = new Set(['series', 'xAxis', 'yAxis', 'tooltip', 'axisPointer', 'toolbox', 'markArea', 'markLine']);
/** Root settings whose value is an object or array but that are not components (merged, never replaced). */
const ROOT_OBJECTS = new Set(['textStyle', 'color']);
/** Merged, never replaced: each owns a drag in progress. The inside dataZoom's roam controller lives on the grid's coordinate
 * system (#705), and the brush component holds the brush being drawn (#808); replacing any of them drops the drag. */
const KEPT = new Set(['dataZoom', 'grid', 'brush']);
/** Entries and their keys: a merge cannot remove a key, so only the same keys may merge (orientation adds `containLabel` to the grid
 * and swaps `xAxisIndex`/`yAxisIndex` on the brush). */
const keyShape = (component: unknown): string => JSON.stringify((Array.isArray(component) ? component : component ? [component] : []).map(entry => Object.keys(entry as object).sort()));
type ZoomShape = { type?: unknown; xAxisIndex?: unknown; yAxisIndex?: unknown };
const zoomShape = (zoom: unknown): string | null => {
  if (!Array.isArray(zoom) || zoom.length === 0) return null;
  return JSON.stringify(zoom.map((z: ZoomShape) => [z.type, z.xAxisIndex, z.yAxisIndex]));
};

/**
 * How the next option replaces the last one. A notMerge rebuilds every component, including the inside dataZoom whose roam
 * controller owns a drag in progress: a re-render while the user drags the zoomed plot (press, or the zoom echo through
 * `datazoom`) dropped the pan (#705), and one while brushing (a width-dependent note layout on resize) dropped the brush (#808).
 * When the root keys, the dataZoom shape and the grid and brush shapes are unchanged, every other component is replaced
 * (`replaceMerge`; EChartImpl empties the series first, since a matching id would merge) and only dataZoom, grid and brush
 * merge, so the drag survives; root settings (`textStyle`, `animation`…)
 * merge, and the same key set means none is left behind. A key that is neither a known component nor a plain root setting
 * (an object or array outside the list) rebuilds, so a component type added later cannot linger. Any other change rebuilds as before.
 */
export function setOptionMode(previous: EChartsCoreOption | null, next: EChartsCoreOption): { notMerge: true } | { replaceMerge: string[] } {
  if (!previous) return { notMerge: true };
  const keys = Object.keys(next);
  const shape = zoomShape(next.dataZoom);
  if (shape === null || shape !== zoomShape(previous.dataZoom) || keyShape(next.grid) !== keyShape(previous.grid) || keyShape(next.brush) !== keyShape(previous.brush) || keys.length !== Object.keys(previous).length || keys.some(key => !(key in previous))) return { notMerge: true };
  if (keys.some(key => !KEPT.has(key) && !COMPONENT_TYPES.has(key) && !ROOT_OBJECTS.has(key) && typeof next[key] === 'object' && next[key] !== null)) return { notMerge: true };
  return { replaceMerge: keys.filter(key => COMPONENT_TYPES.has(key)) };
}

const TOOLTIP_DESTINATION_KEYS = ['appendTo', 'appendToBody'] as const;
const BODY_DESTINATION = Symbol('appendToBody');

/** The effective caller destination per tooltip entry: `appendToBody: true` wins over `appendTo`; `appendToBody: false` alone is no override. */
function tooltipDestinations(option: EChartsCoreOption): unknown[] {
  return optionEntries(option.tooltip).map(entry => {
    if (!isOptionObject(entry)) return undefined;
    if (entry.appendToBody === true) return BODY_DESTINATION;
    return entry.appendTo;
  });
}

/** Whether the caller's tooltip destination override changed. Without an override on either side (`[]` against `[undefined]` for
 * a tooltip entry that gains an id or sets `appendToBody: false`) nothing moves, so no clear is needed. */
function tooltipDestinationChanged(a: EChartsCoreOption, b: EChartsCoreOption): boolean {
  const left = tooltipDestinations(a);
  const right = tooltipDestinations(b);
  const same = left.length === right.length && left.every((value, i) => Object.is(value, right[i]));
  return !same && [...left, ...right].some(value => value !== undefined);
}

/** The axis pointer processor copies each tooltip axisPointer. Other root tooltip callbacks are read from the live model. */
function withOnlyTooltipAxisPointers(option: EChartsCoreOption): EChartsCoreOption {
  if (option.tooltip === undefined) return option;
  return {
    ...option,
    tooltip: optionEntries(option.tooltip).map(entry => isOptionObject(entry) ? entry.axisPointer : undefined),
  };
}

function withoutTooltipDestinations(option: EChartsCoreOption): EChartsCoreOption {
  if (option.tooltip === undefined) return option;
  const stripDestination = (entry: unknown) => {
    if (!isOptionObject(entry)) return entry;
    const drawing = { ...entry };
    for (const key of TOOLTIP_DESTINATION_KEYS) delete drawing[key];
    return drawing;
  };
  const tooltip = option.tooltip;
  return { ...option, tooltip: Array.isArray(tooltip) ? tooltip.map(stripDestination) : stripDestination(tooltip) };
}

function rootTooltipIsWhole(option: EChartsCoreOption): boolean {
  return option.baseOption === undefined
    && !(Array.isArray(option.media) && option.media.some(entry => entry?.option?.tooltip !== undefined));
}

function moveTooltip(instance: ECharts, tooltip: unknown): void {
  // The model merge keeps absent keys, so an omitted appendToBody must switch a previous true back off.
  const withExplicitBody = (entry: unknown) => (
    isOptionObject(entry) ? { ...entry, appendToBody: entry.appendToBody === true } : entry
  );
  // Clear the view's remembered hover so render does not schedule a showTip in the new parent.
  instance.dispatchAction({ type: 'hideTip', escapeConnect: true }, { silent: true });
  instance.dispatchAction({
    type: MOVE_TOOLTIP,
    escapeConnect: true,
    tooltip: Array.isArray(tooltip) ? tooltip.map(withExplicitBody) : withExplicitBody(tooltip),
  }, { silent: true });
}

/** A matching id reuses the tooltip view under replaceMerge. The HTML tooltip selects its parent only on init. */
function clearTooltip(instance: ECharts): void {
  instance.setOption({ tooltip: [] }, { replaceMerge: ['tooltip'], silent: true, lazyUpdate: true });
}

type AppliedOption = {
  source: EChartsCoreOption;
  resolved: EChartsCoreOption;
  /** The option whose callbacks the engine holds. Absent after a patch mixes callbacks from two options. */
  callbacks?: EChartsCoreOption;
  lang: string;
};

/** ECharts-dependent implementation, loaded lazily from EChart (#48) so charts stay out of the main bundle. */
export default function EChartImpl({ option, height = CHART_HEIGHTS.regular, onEvents, onReady, onResize, ariaLabel, className }: EChartProps) {
  const el = useRef<HTMLDivElement>(null);
  const tooltipHost = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  const applied = useRef<AppliedOption | null>(null);
  const themeRevision = useThemeRevision();
  /** Set by the mount effect: releases everything a chart that failed its first draw still holds (observer, engine, zrender handler). */
  const releaseFailed = useRef<(() => void) | null>(null);
  const events = useRef(onEvents);
  events.current = onEvents;
  const declared = useContext(DeclaredQueryPanelContext);
  const inDeclaredPanel = declared !== null;
  // Formatter closures carry the language, which `sameDrawing` cannot see: a language change always redraws.
  const lang = declared?.lang ?? '';
  const resized = useRef(onResize);
  resized.current = onResize;
  // The engine cannot start where there is no canvas 2d context (jsdom): detected by the attempt, not by sniffing the environment (#1862).
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!el.current) return;
    let instance: ECharts;
    try {
      instance = echarts.init(el.current, CHART_ECHARTS_GEOMETRY, { renderer: 'canvas' });
    } catch (cause) {
      reportChartUnavailable(cause);
      setUnavailable(true);
      return;
    }
    chart.current = instance;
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
      chart.current = null; applied.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the effect owns mount/unmount only; onReady is read once at mount
  }, []);

  useEffect(() => {
    const instance = chart.current;
    if (!instance || !el.current) return;
    const merged = applyChartTypography({ textStyle: baseTextStyle, animationDuration: 120, useUTC: true, ...option }, el.current);
    // The sibling host keeps an HTML tooltip outside the named image. A destination the caller declared (a selector, an element or a
    // callback) stands, in the one tooltip object or in each entry of a tooltip array; only an entry without one moves to the host.
    if (merged.tooltip !== undefined) {
      const toHost = (entry: unknown) => (isOptionObject(entry) && entry.appendTo === undefined ? { ...entry, appendTo: () => tooltipHost.current } : entry);
      merged.tooltip = Array.isArray(merged.tooltip) ? merged.tooltip.map(toHost) : toHost(merged.tooltip);
    }
    // Canvas never sees the CSS reduced-motion rules (06 §26), so the OS preference is enforced here, re-read on
    // every setOption and applied after the consumer merge: a series-level `animation` beats the global flag
    // (echarts 6.1 Series.js), so both are forced off in every shape echarts accepts — the top level, baseOption
    // (OptionManager makes it the effective option) and each media[].option override (Global.js merges it last).
    // Copies only: the consumer's option object is never mutated. With motion allowed nothing is overridden.
    let next = merged;
    if (prefersReducedMotion()) {
      const forced = animationOff(merged);
      if (forced.baseOption !== undefined) forced.baseOption = animationOff(forced.baseOption);
      if (forced.media !== undefined) forced.media = forced.media.map(entry => (entry.option ? { ...entry, option: animationOff(entry.option) } : entry));
      next = forced;
    }
    const previous = applied.current;
    if (previous !== null && previous.source === option) {
      // A theme redraw sends axis typography, including any axis formatter skipped on an equal drawing.
      redrawTheme(instance, next);
      applied.current = { source: option, resolved: next, callbacks: previous.callbacks === option ? option : undefined, lang };
      return;
    }
    const destinationChanged = previous !== null && tooltipDestinationChanged(previous.source, option);
    if (
      inDeclaredPanel && previous !== null && previous.lang === lang
      && sameDrawing(withoutTooltipDestinations(previous.resolved), withoutTooltipDestinations(next))
    ) {
      if (!destinationChanged) {
        applied.current = { ...previous, source: option, resolved: next };
        return;
      }
      if (
        previous.callbacks !== undefined && rootTooltipIsWhole(next)
        && sameDrawing(withOnlyTooltipAxisPointers(previous.callbacks), withOnlyTooltipAxisPointers(option), { compareFunctions: true })
      ) {
        moveTooltip(instance, next.tooltip);
        applied.current = { source: option, resolved: next, callbacks: option, lang };
        return;
      }
    }
    const mode = setOptionMode(previous?.resolved ?? null, next);
    // replaceMerge still merges a component whose id matches (every series has one), so a key the next option leaves out would
    // survive (a value label turned off kept drawing). Empty the series first; axes, brush and toolbox carry no id and are rebuilt.
    if ('replaceMerge' in mode) {
      if (destinationChanged) clearTooltip(instance);
      instance.setOption({ series: [] }, { replaceMerge: ['series'], silent: true, lazyUpdate: true });
    }
    if (applied.current === null) {
      // The first draw is where zrender acquires the canvas 2d context (init alone does not touch it): a null context throws here.
      // Only this first draw is caught; a later render error propagates as before.
      try {
        instance.setOption(next, mode);
      } catch (cause) {
        reportChartUnavailable(cause);
        // Release now: zrender stops its animation loop first, so the half-built layer is never painted on the next frame.
        chart.current = null;
        releaseFailed.current?.();
        setUnavailable(true);
        return;
      }
    } else instance.setOption(next, mode);
    applied.current = { source: option, resolved: next, callbacks: option, lang };
  }, [option, themeRevision, inDeclaredPanel, lang]);

  // Handlers are read through `events` at call time; only a changed set of event names rebinds.
  const eventNames = onEvents ? Object.keys(onEvents).join(',') : '';
  useEffect(() => {
    const instance = chart.current;
    if (!instance || !eventNames) return;
    const names = eventNames.split(',');
    for (const name of names) instance.on(name, (p: unknown) => events.current?.[name]?.(p, instance));
    return () => { for (const name of names) instance.off(name); };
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
