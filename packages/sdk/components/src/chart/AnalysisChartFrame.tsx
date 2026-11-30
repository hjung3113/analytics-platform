import { DockChartPaneEngaged, DockChartToolbarWidth, useDockChartHead } from '../dock/DockChartHead';
import { useChartGestureHint, ChartInteractionToolbar } from './ChartInteractionToolbar';
import { chartToolVariant, type ChartChromeOptions } from './chartChrome';
import type { ChartTrust } from '../state/trustFormat';
import { DeclaredQueryPanelContext, QueryPanelContentContext, useEmbeddedChrome, useInWorkspacePanel, WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { NextAnalysisActionButton, NextAnalysisItems, type DirectNextAnalysisAction } from './NextAnalysisItems';
import { NextAnalysisRowsDrawer, type NextAnalysisRows } from './NextAnalysisRowsDrawer';
import { toMs, unknownLabel, warnMissingChartUnit } from './analysisChartShared';
import { emptyCategoryKeys, emptyCategoryLabels, withoutCategories } from './chartEmptyCategories';
import { itemTooltipDetail } from './chartText';
import { isNotApplicable } from './chartApplicability';
import { BrushIcon, Eye, GitCompare, MessageSquarePlus, RotateCcw, ZoomIn, ZoomOut, ArrowLeft, ArrowRight } from 'lucide-react';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { ANALYSIS_SELECTION_MAX_VALUES, useDrill, useI18n, useMessages, usePlatformOptional, type MenuPlatform } from '@ap/kernel';
import { useChartInstanceSelectionOutput, useOptionalAnalysisSelectionOutput } from '@ap/kernel/host';
import { EQUIPMENT_SELECTION_DIMENSION, overlapsHalfOpen, wallClockEpochMs, canClientSum, formatDateTime, parseDateTime, formatNumber, formatWallClock, isAnswered, normalizeSet, ContractError, type AnalysisSelectionShape, type Reaggregation } from '@ap/contracts';
import { Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, InfoTip, Popover, PopoverContent, PopoverTrigger, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, prefersReducedMotion } from '@ap/ui';
import { useThemeRevision, type ThemeColorToken } from '@ap/ui/theme';
import { COMPONENTS_MESSAGES } from '../messages';
import { AnalysisSectionContext, resolveAnalysisChartSize, analysisChartHeight, FILL_CARD_CLASS, FILL_CHART_MIN_HEIGHT, FILL_PLOT_BASE_CLASS, FILL_PLOT_CLASS, type ChartSize } from '../archetypes/AnalysisSectionContext';
import { useElementSize } from '../state/useElementSize';
import { revealFocused, scrollContainerOf } from '../visibleArea';
import { EChart, strokeToken, token } from './EChart';
import { downloadChartCsv } from './analysisChartCsv';
import { ChartImageCopyButton, ChartImagePrintButton, type ChartExportActionsPolicy } from './ChartImageCopyButton';
import { echartImageBlob } from './chartImageCopy';
import { safeFileName } from '../table/download';
import { assignNoteLevels } from './annotationLayout';
import { buildChartOption, linePattern, resolveChartPalette } from './buildChartOption';
import { useHeldDrawing } from './chartDrawing';
import { useAnnotationDeleteFocus, useAnnotationEditor, useNoAnnotationEditor, type AnnotationEditor } from './useAnnotationEditor';
import { useChartRange, type ClipResult, type Selection } from './useChartRange';
import { sameMenuRect, usePointMenu, type PointMenuAnchor } from './usePointMenu';
import { ChartDrillBasisMenu, chartBasisAnchor, drillBasisChoices, useDrillBasisChoice } from './ChartDrillBasisMenu';
import { equalSeriesIds, seriesExtremes } from './chartLanes';
import { resolveRowTotals, type ValueLabels } from './chartValueLabels';
import { categoryOtherBlocked, categoryOtherWarning, projectCategoryBars, validCategoryTopN, type CategoryTopN } from './categoryTopN';
import { clampRowPitch, projectStackShares, projectTimeStack, revealScrollTop, rowFocusDiagnostic, rowPitchChartHeight, ROW_PITCH_MIN, SHARE_UNIT } from './analysisChartGeometry';
import { CHART_HEIGHTS, MIN_MAX_DASH, MIN_MAX_OUTLINE_WIDTH, MIN_MAX_TOKENS } from './chartMarks';

import { ChartBoundsLegend } from './ChartBoundsLegend';
import { boundText, projectChartBounds, type ChartBounds, type ChartBoundLabels } from './chartBounds';
import { frameReferenceLines, isFiniteReferenceMark, type ChartReferenceOptions } from './referenceMarks';
import { frameStatusCsvLabel } from './linePointStatus';
import { ChartStatusLegend } from './ChartStatusLegend';
import { pointStatuses, chartPointKey, distinctStatuses, statusText, type ChartStatus } from './chartStatus';
import { groupedRowText, rowGroup, rowLabel, type ChartRowGroups } from './chartRowGroups';
export type { ChartStatus } from './chartStatus';
export type { ChartRowGroups } from './chartRowGroups';

import { AnalysisChartPart, chartDescriptionContent, ChartHeading, ChartTrustFooter, ChartZoomButton, ChartLegendLabel, ChartLegendLayout, summaryPresentation } from './analysisChartFrameParts';
import { releaseFocusLater } from '../state/releaseFocusLater';

export type ChartSeries = {
  id: string;
  name: string;
  /** Public CSS custom property name from @ap/ui/theme, e.g. 'chart-blue'. */
  color: ThemeColorToken;
  /** [x, y]: x is a naive wall-clock datetime (time axis) or a category label. null = unknown, never 0. */
  points: [string, number | null][];
  /** X keys where a null or omitted observation is structurally absent. Keep null placeholders for category order and aligned time stacks. */
  notApplicable?: ReadonlySet<string>;
  /** Display unit for this series. Omission falls back to its axis unit and warns in development. */
  unit?: string;
  kind?: 'line' | 'bar';
  /** Native step geometry for line series. Omit for a straight line. */
  step?: 'start' | 'middle' | 'end';
  dashed?: boolean;
  /** Absent = left. `'right'` draws on the Frame's `vertical.rightAxis` (a vertical, unstacked chart with `rightAxis` given; otherwise drawn on the left, with a dev warning). */
  axis?: 'left' | 'right';
};

/** FILL_PLOT_CLASS with its overflow-hidden split, so the row-pitch window scrolls vertically only. */
const FILL_PLOT_SCROLL_BASE_CLASS = 'grow basis-0 overflow-x-hidden overflow-y-auto';
const FILL_PLOT_SCROLL_CLASS = `min-h-80 ${FILL_PLOT_SCROLL_BASE_CLASS}`;
/** Below this the axes and labels stop being readable, so `fillMin` never goes lower. */
const FILL_MIN_FLOOR = 160;
/** Capture-phase on the plot wrapper: without Shift the wheel never reaches zrender, so the browser scrolls the nearest container. No preventDefault. */
const stopPlainWheel = (event: WheelEvent) => { if (!event.shiftKey) event.stopPropagation(); };
/** The width assumed before the chart instance exists. */
const NOTE_FALLBACK_WIDTH = 640;
const TICK_ROOM_STEP = 64;
const TICK_ROOM_CAP = 1024;
const fmt = (v: string) => formatWallClock(v, 'minute');
const HOUR_MS = 3_600_000;
const compareRangeTimes = (a: string, b: string) => (wallClockEpochMs(a) ?? NaN) - (wallClockEpochMs(b) ?? NaN);

/** Current-period bar starts, plus the query end, plus a query start that precedes the first bar. No invented spacing. Without a query end there are no boundaries: snapping falls back to raw seconds (06 §16). */
function timeBoundaries(series: ChartSeries[], periodFrom: string | null, periodTo: string | null): string[] {
  if (periodTo === null) return [];
  const starts = [...new Set(series.flatMap(s => s.points.map(([x]) => x)))].sort();
  if (starts.length === 0) return [];
  const bounds = [...starts];
  if (periodFrom && periodFrom < starts[0]) bounds.unshift(periodFrom);
  if (periodTo && !bounds.includes(periodTo)) bounds.push(periodTo);
  return [...new Set(bounds)].sort();
}

/** Floor the start and ceil the end onto boundaries. Fewer than two boundaries keeps second precision. A side with no boundary stays put. */
function snapOutward(fromMs: number, toMsValue: number, bounds: readonly string[]): Selection | null {
  let from = formatDateTime(new Date(Math.floor(fromMs / 1000) * 1000));
  let to = formatDateTime(new Date(Math.ceil(toMsValue / 1000) * 1000));
  if (bounds.length >= 2) {
    const ms = bounds.map(bound => toMs(bound));
    let lo = -1;
    for (let i = 0; i < ms.length; i++) if (ms[i] <= fromMs) lo = i;
    if (lo >= 0) from = bounds[lo];
    for (let i = 0; i < ms.length; i++) if (ms[i] >= toMsValue) { to = bounds[i]; break; }
  }
  if (from >= to) return null;
  return { from, to };
}

/** Clip only while Compare is on and both query ends exist. Snap has already run. */
function clipToPeriod(range: Selection, periodFrom: string | null, periodTo: string | null, clip: boolean): ClipResult {
  if (!clip || periodFrom === null || periodTo === null) return { range, notice: null };
  if (range.to <= periodFrom || range.from >= periodTo) return { range: null, notice: 'outside' };
  const from = range.from < periodFrom ? periodFrom : range.from;
  const to = range.to > periodTo ? periodTo : range.to;
  if (from >= to) return { range: null, notice: 'outside' };
  const clipped = from !== range.from || to !== range.to;
  return { range: { from, to }, notice: clipped ? 'partial' : null };
}

/** A quick range ending at the query end. Hidden when the data span is shorter, or snapping would land wider than asked. */
function presetWindow(hours: number, bounds: readonly string[], periodTo: string): Selection | null {
  if (bounds.length < 2) return null;
  const span = toMs(bounds[bounds.length - 1]) - toMs(bounds[0]);
  if (span < hours * HOUR_MS) return null;
  const snapped = snapOutward(toMs(periodTo) - hours * HOUR_MS, toMs(periodTo), bounds);
  if (!snapped) return null;
  if (toMs(snapped.to) - toMs(snapped.from) > hours * HOUR_MS) return null;
  return snapped;
}

function withBound(options: readonly string[], value: string): string[] {
  return options.includes(value) ? [...options] : [...options, value].sort();
}

function svgDasharray(pattern: ReturnType<typeof linePattern>): string | undefined {
  return Array.isArray(pattern) ? pattern.join(' ') : undefined;
}

/** A consumer-owned point identity; activation never navigates by itself. */
export type ChartPoint = { x: string; seriesId: string; value: number | null };
export type ChartPointAction = { id: string; label: string; onSelect: (point: ChartPoint) => void; disabled?: boolean;
  /** The action may change page keys while staying on the chart: close returns focus to the opener (06 §16). */
  keepsFocus?: boolean };
type PointEvent = { seriesId?: string; value?: unknown; name?: string; dataIndex?: number; event?: { event?: { preventDefault?: () => void; metaKey?: boolean; shiftKey?: boolean; clientX?: number; clientY?: number } } };

/** A range action that can also appear in the analysis selection chip menu. */
export type ChartSelectionAction = {
  id: string;
  label: string;
  disabledReason?: string;
  onSelect: (selection: Selection) => void;
};

export type AnalysisChartVerticalOptions = {
  /** Per x (the exact point string), each entry holds until the next entry; an absent side clears that side. */
  bounds?: ChartBounds;
  /** Legend and reading-aid labels; defaults to localized Upper bound / Lower bound / Bound range. */
  boundLabels?: ChartBoundLabels;
  /** Fit the left value axis for line-only charts. Omit to keep the zero baseline. */
  yFit?: boolean;
  /** A second value axis on the right for series with `axis: 'right'`: its own scale from 0, this unit in the axis name, in the tooltip, the table and CSV headers (`name (unit)`), and `valueFormat` for tooltip, point selector and table values (default: the Frame's `valueFormat`). With stacking, every series is drawn on the left, with a dev warning. `markLines` stay on the left axis. */
  rightAxis?: { unit: string; valueFormat?: (v: number) => string };
};

export type AnalysisChartHorizontalOptions = {
  /** Category axes only. Read-only group spans, no hierarchy or group values. */
  rowGroups?: ChartRowGroups;
  /** Category bars on a shared numeric axis. One independent value per row key, in the Frame's unit. Missing, null and non-finite values draw no mark. */
  categoryValueMarks?: { label: string; byCategory: ReadonlyMap<string, number | null> };
  /** Category bars only. Labels a row when all displayed series lack a value, including with startAlign. The tooltip, table and CSV use the same text. */
  emptyCategoryLabel?: string;
  /** Horizontal category bars only. Hide rows with no displayed series value, count them below the chart, and retain them in table and CSV. */
  hideEmptyCategories?: boolean;
  /**
   * Category axes only. Controlled row highlight: while the prop is present (null = no row)
   * the frame never changes its own highlight; it draws a border on that row's bars and a bold category label, and names the row in the selection summary.
   */
  activeCategory?: string | null;
  /** A bar click ('pointer') or the point picker moving to a row ('keyboard'). Row selection and drill activation are separate (06 §16, ADR-0079). */
  onActiveCategoryChange?: (category: string | null, how: 'pointer' | 'keyboard') => void;
  /** With `rowPitch`: when `activeCategory` changes from outside, scroll that row into view inside the frame. Never moves focus; a change that came from this frame's own click does not scroll. */
  revealActive?: boolean;
  /** Px per row, minimum 24 (WCAG 2.2 2.5.8). The plot becomes `rows × pitch + axes` tall and scrolls inside the frame; category zoom is off, Brush stays. Menus cap the rows through the endpoint's `limits.maxRows` (06 §15). */
  rowPitch?: number;
  /**
   * With `rowPitch`, rows without `rowGroups`: the width of the row-name gutter. Absent = 140 px (unchanged), a number = that width in px (at least 32),
   * 'auto' = the longest row name's width, never wider than the default; a longer name is cut with … exactly as before. Opt-in for narrow panels.
   */
  rowLabelWidth?: 'auto' | number;
  /** Requires a stacked category chart; otherwise ignored with a dev warning. Visual only: each series gets a lane as wide as its largest value and every row's piece starts at its lane's left edge; values, totals, table and export are unchanged. The value axis shows lane names instead of numbers, and Brush is off (x is no longer one value scale). */
  startAlign?: boolean;
  /**
   * Category axes only. Shows a dashed minimum outline and a solid maximum outline per series, with a legend key.
   * Stacked and grouped bars use the same outlines. Stacked segment values follow the usual fit rule.
   * `null`, points `isPointSelectable` rejects, hidden series and series with fewer than 2 measured rows are left out.
   */
  minMax?: boolean;
  /** Requires a stacked category chart; otherwise ignored with a dev warning. `segment`: the short value inside each segment that fits; `total`: one total per row; `both`. Absent = no labels. */
  valueLabels?: ValueLabels;
};

type AnalysisChartOrientation =
  | { orientation?: 'vertical'; vertical?: AnalysisChartVerticalOptions; horizontal?: never }
  | {
    /** Category axes only: horizontal bars with consumer labels in top-to-bottom order. */
    orientation: 'horizontal';
    horizontal?: AnalysisChartHorizontalOptions;
    vertical?: never;
  };

export type AnalysisChartFrameProps<P = never, T = never> = ChartChromeOptions & ChartReferenceOptions & AnalysisChartOrientation & {
  /** Use standard plot sizing with a visible card title, optional legend caption below it, and only info and zoom tools. */
  zoomOnly?: boolean;
  /** Selection summary presentation in standard/minimal chrome. Quiet hides resting text visually; full ignores it. Default: standard. */
  summary?: 'standard' | 'quiet';
  /** Consumer-given bar-piece or line-point status. Undefined = none. Keep the callback stable, like isPointSelectable; the Frame never judges. */
  pointStatus?: (point: ChartPoint) => ChartStatus | undefined;
  /** Transient hover focus (#2342): `none` (default) keeps other series undimmed and only the hovered series takes ECharts' own emphasis; `series` dims the others. */
  emphasisFocus?: 'series' | 'none';
  /** Temporarily outlines marks whose x value matches, across visible series. Pass an empty array to clear. */
  highlightedValues?: readonly string[];
  chartId: string;
  title: ReactNode;
  description?: ReactNode;
  metricVersion?: string;
  series: ChartSeries[];
  /** Shown only while Compare is on (e.g. previous period, other group). */
  compareSeries?: ChartSeries[];
  xType?: 'time' | 'category';
  /** Category bars only. Rank the visible values and optionally sum the remaining rows. */
  categoryTopN?: CategoryTopN;
  /** Controlled visibility includes current and comparison series IDs. */
  visibleSeriesIds?: readonly string[];
  onVisibleSeriesChange?: (ids: string[]) => void;
  /** Drill callback for double-click, Enter and the point picker. `skipBasisOnDoubleClick` sends a pointer double-click directly to the callback. The legacy `on` field is retained for source compatibility. */
  pointActivation?: { on: 'click' | 'dblclick'; onActivate: (point: ChartPoint) => void; skipBasisOnDoubleClick?: boolean };
  /** A list, or a function of the selected point evaluated when the menu opens. `지점 동작` is disabled while the list for the selected point is empty. */
  pointActions?: readonly ChartPointAction[] | ((point: ChartPoint) => readonly ChartPointAction[]);
  /** Points for which this returns false are not offered by the point selector, never reached by the keyboard picker, and ignored on click, double-click and context menu. Keep the function stable (memoize it), like `series`. */
  isPointSelectable?: (point: ChartPoint) => boolean;
  /** Default true. False omits the Frame's own series legend and checkboxes, for a page that owns visibility through `visibleSeriesIds`. */
  legend?: boolean;
  /** `size="fill"` only. Full/minimal: plot floor (default 320). Standard: initial unmeasured height (default 320), then the plot fits the remaining space but never below this value (default 160 when omitted); when the space runs short the card grows and the panel body scrolls (#2869). Values below 160 are raised to 160 with a dev warning. */
  fillMin?: number;
  unit: string;
  valueFormat?: (v: number) => string;
  /** Category axes only. 'axis' (default) shows the row; 'item' shows the hovered point or segment. */
  tooltipMode?: 'axis' | 'item';
  height?: number; size?: ChartSize;
  /** Trust footer: the response `Trust` (formatted by the SDK, viewer time zone), `null` (no footer), or an already formatted `{ source, updated, coverage }` text triple (shown as given). */
  trust?: ChartTrust;
  /** Time axis only: allow promoting a brushed range to the global period (explicit Apply). */
  canApplyRange?: boolean;
  /** Page-owned range actions. Plain items can also appear in the selection chip menu. */
  selectionActions?: readonly ChartSelectionAction[] | ((selection: Selection) => ReactNode);
  /** Show selection actions in a fixed row at the bottom of the chart. Default: false. */
  nextAnalysis?: boolean;
  /** Opt in to a source-rows drawer for the current set or range. Requires the platform detail slot. */
  nextAnalysisRows?: NextAnalysisRows<P, T>;
  /** Optional drill target for a chart-local point selection. */
  nextAnalysisPointDrill?: { level: string; value: (point: ChartPoint) => string };
  /** Optional panel footer for the row. Null waits for the footer to mount. */
  nextAnalysisTarget?: HTMLElement | null;
  /** A declared URL-backed range or set output. Null suspends output on a retained result. */
  analysisSelectionOutput?: { panelId: string; key: string; instanceId?: string } | null;
  /** Drill callback when pointActivation is absent, invoked on double-click or Enter. */
  onPointClick?: (x: string, seriesId: string) => void;
  /** @deprecated The SDK renders guidance from the available inputs. */
  pointClickHint?: string;
  /** A line whose `unit` or `metricVersion` is given and differs from this Frame's is not drawn; the Frame says so in a note. Omitted fields leave the line as it is. Not drawn with `startAlign` (x is not one value scale). */
  markLines?: { y: number; label: string; unit?: string; metricVersion?: string }[];
  extraActions?: ReactNode;
  /** Shows the chart heading in the toolbar row even when compact chrome already has a panel title. */
  headingInToolbar?: boolean;
  /** Menu controls at the start of the chart row, outside More. */
  toolbarStart?: ReactNode;
  /** Adds a `이미지 복사` button (PNG to the clipboard, or a download when the clipboard is unavailable), shown only when the current menu manifest enables `features.export`. Without a `PlatformProvider` it shows only when `exportActions.exportAllowed` is true (#1953). */
  imageCopy?: boolean;
  /** Adds a `인쇄` button: the same image as `imageCopy`, printed under the chart's title. Same gate as `imageCopy`. */
  imagePrint?: boolean;
  /**
   * Outside a platform only (#1953 C): allows the export actions — `내보내기` (visible CSV) and, when asked for, `이미지 복사`/`인쇄` — (default off) and
   * says where their result text goes (default a status line beside the button). Inside a `PlatformProvider` it is ignored and the menu's `features.export`
   * decides; it never widens a menu's permission.
   */
  exportActions?: ChartExportActionsPolicy;
  /**
   * Outside a platform only (#1953 C): the period the series cover, wall-clock `YYYY-MM-DDTHH:mm:ss` like the points (not converted, ADR-0064). Its `to`
   * turns on the keyboard range picker and the 1h/4h presets on a time axis, as the global period's end does inside a platform. A value in another form (Z, an offset,
   * a date only) is not used, with a dev warning. Ignored inside a `PlatformProvider`.
   */
  period?: { from?: string | null; to?: string | null };
  /**
   * @deprecated Use `stackMode="stack"` with `reaggregation="sum"` only after confirming the source measure is additive (#2887).
   * Behavior is unchanged until removal: bars stack even when the measure is not additive (a dev warning only), and lines never stack.
   * `stackMode` refuses a non-additive or undeclared measure and also stacks lines.
   */
  stacked?: boolean;
  /** Overrides stacked. Requires additive reaggregation and matching time coordinates per mark kind. Percent uses the visible total at each x. */
  stackMode?: 'none' | 'stack' | 'percent';
  /** Fill every line when true, or no lines when false. Absent keeps the single solid line default. */
  areaFill?: boolean;
  /** Default true. Set false when the page already explains the `◇ ≥` partial total, to drop the Frame's one-line note. */
  partialTotalNote?: boolean;
  /** How this chart's measure may be recombined. The Frame adds segments itself only when `canClientSum({ reaggregation })`; absent counts as "may not add". */
  reaggregation?: Reaggregation;
  /** Per category, the server's total. Drawn only while every series is shown and the client may not add (a server total includes hidden series). `null` = none. */
  serverTotals?: ReadonlyMap<string, number | null>;
};

type ChartBasisDrill = {
  choices: (value: string) => NonNullable<ReturnType<typeof drillBasisChoices>>;
  current: (value: string) => string | undefined;
  value: (point: ChartPoint) => string;
  enter: (value: string, basis: string | undefined) => void;
};

/**
 * What the frame takes from its host (#1953 C): the period and Scope its local state is keyed by, the actions the host allows, and where results are said.
 * Inside a platform this is the global Context, the menu manifest and the toast; outside one it comes from props, with Compare, Annotate and Apply off.
 */
type FrameHost = {
  basisDrill?: ChartBasisDrill;
  /** Inside a `PlatformProvider` (the CSV note then names the applied Context). */
  inPlatform: boolean;
  global: { scopeId: string | null; from: string | null; to: string | null };
  /** A change resets the chart's local state (it described the previous result). */
  contextKey: string;
  analyticsAllowed: boolean;
  features: { compare: boolean; annotate: boolean; export: boolean };
  /** Promotes a brushed range to the period; null = analysis range application is unavailable. */
  applyPeriod: ((range: Selection) => void) | null;
  applyEquipment?: (values: readonly string[]) => void;
  outputShape?: AnalysisSelectionShape;
  outputDimension?: string;
  outputRejected?: boolean;
  notify: (text: string, tone?: 'warning') => void;
  url: string;
  /** The standalone result line (no `notify`): shown beside 내보내기. */
  status: string;
};

/**
 * §16 Chart Frame: Title/Actions → Description/Metric Version → Legend → Plot → Selection Summary → Source·Updated·Coverage.
 * State layers stay separate: Global Context (URL) · Page Filter (page) · Chart Local State (here) · Persistent Annotation (server, keyed by chartId + Scope).
 * Compare/Annotate/Export follow the current menu's manifest `features`; a chart outside a routed menu offers none of them.
 * Without a `PlatformProvider` (#1953 C) the chart behaviour (Zoom, Brush, local selection, point actions, tooltip, table) works on its own;
 * Compare is absent, range actions show their unavailable reasons, and export follows `exportActions`.
 */
export function AnalysisChartFrame<P, T>(p: AnalysisChartFrameProps<P, T>) {
  const platform = usePlatformOptional();
  return platform ? <PlatformFrame {...p} platform={platform} /> : <StandaloneFrame {...p} />;
}

function PlatformFrame<P, T>({ platform, ...p }: AnalysisChartFrameProps<P, T> & { platform: MenuPlatform }) {
  const { setGlobal, toast, global, route, url } = platform;
  const features = route?.menu.features;
  const analyticsAllowed = platform.can('analytics:view');
  const output = p.analysisSelectionOutput;
  const instanceOutput = useChartInstanceSelectionOutput(output?.key, output?.instanceId);
  const declaration = instanceOutput === undefined ? route?.menu.panels?.find(panel => panel.id === output?.panelId)
    ?.outputs.find(item => item.key === output?.key)?.selection : undefined;
  const selectionOutput = instanceOutput ?? declaration;
  const resolvedOutput = instanceOutput && output
    ? { ...output, panelId: output.instanceId ?? output.panelId, key: instanceOutput.key }
    : instanceOutput === null ? undefined : output;
  const drill = useDrill();
  const memory = useDrillBasisChoice(platform, drill.trail);
  const { tx, lang } = useI18n();
  const next = drill.levels[drill.depth];
  const pointTarget = p.nextAnalysisPointDrill;
  const outputLevel = !instanceOutput && declaration?.shape === 'set' ? declaration.drillLevel : undefined;
  const canChooseBasis = !p.zoomOnly && route && platform.canOpen(route.menu.id) && !drill.invalid && next &&
    (pointTarget?.level ?? outputLevel) === next.key;
  const basisDrill: ChartBasisDrill | undefined = canChooseBasis && route.menu.drill?.levels[drill.depth]?.bases?.length ? {
    choices: value => drillBasisChoices(platform, next.key, value, tx(next.label), lang)!,
    current: value => memory.current(next.key, value), value: pointTarget?.value ?? (point => point.x),
    enter: (value, basis) => {
      memory.remember(next.key, value, basis);
      drill.enter(next.key, value, { basis });
    },
  } : undefined;
  const canAnnotate = !p.zoomOnly && !!features?.annotate && analyticsAllowed;
  const editor = useAnnotationEditor({ chartId: p.chartId, scopeId: global.scopeId, canAnnotate, axisKind: p.xType ?? 'time', ...(p.xType !== 'category' ? { from: global.from, to: global.to } : {}) });
  const host: FrameHost = {
    inPlatform: true, basisDrill, global, contextKey: JSON.stringify([platform.user?.id, platform.revision, analyticsAllowed, global]), url, status: '', notify: (text, tone) => { toast(text, { tone }); },
    analyticsAllowed,
    features: { compare: !!features?.compare, annotate: !!features?.annotate, export: !!features?.export },
    applyPeriod: analyticsAllowed ? range => setGlobal({ from: range.from, to: range.to }) : null,
    ...(analyticsAllowed && { applyEquipment: (values: readonly string[]) => setGlobal({ selection: [...values] }) }),
    ...(selectionOutput && { outputShape: selectionOutput.shape, outputDimension: selectionOutput.dimension }),
    ...(instanceOutput === null && { outputRejected: true }),
  };
  return <FrameBody {...p} analysisSelectionOutput={resolvedOutput} host={host} editor={editor} />;
}

/** A period end the range code can order and measure: naive wall-clock only (ADR-0064); anything else is dropped with a dev warning. */
function wallClockOrNull(value: string | null | undefined, field: string): string | null {
  if (value == null) return null;
  try { parseDateTime(value, field); return value; } catch { rowFocusDiagnostic(`${field} "${value}" is not YYYY-MM-DDTHH:mm:ss wall-clock time; ignored.`); return null; }
}

function StandaloneFrame<P, T>(p: AnalysisChartFrameProps<P, T>) {
  const editor = useNoAnnotationEditor();
  const [status, setStatus] = useState('');
  const rawFrom = p.period?.from; const rawTo = p.period?.to;
  // Checked once per value, so a bad value warns once rather than on every render.
  const from = useMemo(() => wallClockOrNull(rawFrom, 'period.from'), [rawFrom]); const to = useMemo(() => wallClockOrNull(rawTo, 'period.to'), [rawTo]);
  const global = useMemo(() => ({ scopeId: null, from, to }), [from, to]);
  // A new period resets the local state (as a Context change does), and the old result line with it.
  useEffect(() => { setStatus(''); }, [from, to]);
  const host: FrameHost = {
    inPlatform: false, global, contextKey: JSON.stringify(global), url: '', status, notify: p.exportActions?.notify ?? (text => setStatus(text)),
    analyticsAllowed: false,
    features: { compare: false, annotate: false, export: p.exportActions?.exportAllowed === true },
    applyPeriod: null,
  };
  return <FrameBody {...p} host={host} editor={editor} />;
}

function FrameBody<P, T>({ host, editor, ...p }: AnalysisChartFrameProps<P, T> & { host: FrameHost; editor: AnnotationEditor }) {
  const { t, lang } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const compactEmbedded = useEmbeddedChrome();
  const queryPanel = useContext(QueryPanelContentContext);
  const declaredPanel = useContext(DeclaredQueryPanelContext);
  const priorResult = queryPanel === 'prior';
  const panel = useInWorkspacePanel();
  const zoomOnly = p.zoomOnly === true;
  const chrome = (zoomOnly ? 'standard' : p.chrome) ?? (panel ? 'standard' : 'full');
  const compactChrome = chrome !== 'full';
  const titleId = useId();
  const gestureDescriptionId = useId();
  const rangeLockReasonId = useId();
  const { targets: dockHead, stripWidth, layoutActions: dockLayoutActions, setMaximize: setDockMaximize } = useDockChartHead(titleId);
  const docked = Boolean(dockHead?.toolbar);
  const compactTools = docked || compactChrome;
  const dockPaneEngaged = useContext(DockChartPaneEngaged);
  const [rangeEditorOpen, setRangeEditorOpen] = useState(false);
  const [panelToolsOpen, setPanelToolsOpen] = useState(false);
  const [localPointKeys, setSelectedPointKeys] = useState<readonly string[]>([]);
  const toolbarButtonSize = compactTools ? 'icon-xs' : 'toolbar';
  const analysisSection = useContext(AnalysisSectionContext);
  const size = resolveAnalysisChartSize(p.size, analysisSection);
  const compact = size === 'compact';
  const fill = useElementSize(size === 'fill');
  const fillMin = p.fillMin === undefined ? FILL_CHART_MIN_HEIGHT : Math.max(FILL_MIN_FLOOR, p.fillMin);
  const loweredFill = fillMin !== FILL_CHART_MIN_HEIGHT;
  // `standard` fits the panel, but never below a readable plot: the declared `fillMin`, else the floor. The panel body scrolls the rest (#2869).
  const fillFloor = chrome === 'standard' && p.fillMin === undefined ? FILL_MIN_FLOOR : fillMin;
  const viewportHeight = p.height ?? (size === 'fill' ? Math.max(fillFloor, fill.height ?? fillMin) : analysisChartHeight(size, CHART_HEIGHTS.regularFrame));
  const { global, features, notify, url, applyPeriod } = host;
  const canCompare = !zoomOnly && features.compare && !!p.compareSeries?.length;
  const showAnnotate = !priorResult && !zoomOnly && (features.annotate || !host.inPlatform);
  const canAnnotate = !priorResult && !zoomOnly && features.annotate && host.analyticsAllowed;
  const annotateReasonId = useId();
  const rangeAnnotateReasonId = useId();
  const canExport = !zoomOnly && features.export;
  const currentPeriodId = useId();
  const previousPeriodId = useId();
  const xType = p.xType ?? 'time';
  const horizontal = xType === 'category' && p.orientation === 'horizontal';
  const { horizontal: horizontalOptions, vertical: verticalOptions } = p;
  const rowGroups = horizontal ? horizontalOptions?.rowGroups : undefined;
  const rawRowGroups = horizontalOptions?.rowGroups !== undefined;
  const { stackMode, areaFill, reaggregation: rawReaggregation } = p;
  const mayClientSum = rawReaggregation !== undefined && canClientSum({ reaggregation: rawReaggregation });
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [compare, setCompare] = useState(false);
  const allSeries = useMemo(() => [...p.series, ...(compare && canCompare ? p.compareSeries ?? [] : [])], [p.series, p.compareSeries, compare, canCompare]);
  const visibleIds = useMemo(() => p.visibleSeriesIds === undefined ? null : new Set(p.visibleSeriesIds), [p.visibleSeriesIds]);
  const visible = useMemo(() => allSeries.filter(s => visibleIds ? visibleIds.has(s.id) : !hidden.has(s.id)), [allSeries, hidden, visibleIds]);
  if (stackMode !== undefined && stackMode !== 'none' && stackMode !== 'stack' && stackMode !== 'percent') throw new Error(`Unsupported chart stackMode: ${stackMode}`);
  const requestsStack = stackMode === 'stack' || stackMode === 'percent';
  const timeStack = useMemo(() => xType === 'time' && requestsStack && mayClientSum ? projectTimeStack(visible) : undefined, [xType, requestsStack, mayClientSum, visible]);
  const explicitStack = requestsStack && mayClientSum && !timeStack?.mismatched;
  const stacked = stackMode === undefined ? p.stacked : explicitStack;
  // A stack cannot add values on two scales, and a horizontal chart puts the category on its y axis: both draw everything on the left.
  const rightActive = !!verticalOptions?.rightAxis && !stacked;
  const rightUnit = verticalOptions?.rightAxis?.unit;
  const isRight = (s: ChartSeries) => rightActive && s.axis === 'right';
  const chart = useRef<ECharts | null>(null);
  // Focus anchors for the confirm row (#297 UX): it unmounts on both outcomes, so its handlers hand focus back —
  // cancel to the "Apply analysis range…" button, apply (selection cleared by the Context change) to the brush toggle.
  const brushToggle = useRef<HTMLButtonElement | null>(null);
  const zoomInButton = useRef<HTMLButtonElement | null>(null);
  const rangeStart = useRef<HTMLButtonElement | null>(null);
  const stickyNextAnalysisRow = useRef<HTMLDivElement | null>(null);
  // One queued reveal: its target and the Context it waits to settle on (set at the first mismatching commit).
  const pendingFocusReveal = useRef<{ element: HTMLElement; waitsFor?: string } | null>(null);
  const [, setFocusRevealVersion] = useState(0);
  // Set when the keyboard turns brush mode on in a fill card: the range form appears then and takes focus (ADR-0067 decision 21).
  const focusRangeForm = useRef(false);
  const applyRangeButton = useRef<HTMLButtonElement | null>(null);
  const returnFromConfirmation = useRef<(() => boolean) | undefined>(undefined);
  const confirmPeriodButton = useRef<HTMLButtonElement | null>(null);
  const annotateButton = useRef<HTMLButtonElement | null>(null);
  const menu = usePointMenu(url);
  const pointChart = menu.chartRef;
  const { selectedKey: selectedPointKey, setSelectedKey: setSelectedPointKey, openMenu, movePointAnchor, reset: resetPoint, close: closePointMenu } = menu;
  const openPointMenu = useCallback((point: ChartPoint, opener: HTMLElement | null, anchor?: PointMenuAnchor) => {
    if (compactChrome && !anchor) setPanelToolsOpen(true);
    openMenu(chartPointKey(point), opener, anchor);
  }, [compactChrome, openMenu]);
  const measureMenuPlot = useCallback(() => (chart.current?.getDom?.() ?? pointChart.current)?.getBoundingClientRect(), [pointChart]);
  // Plain wheel over the plot scrolls the page: zrender's local listener never sees it. Shift+wheel passes through to ECharts zoom (§16).
  const wheelNode = useRef<HTMLDivElement | null>(null);
  const wheelPassThrough = useCallback((node: HTMLDivElement | null) => {
    if (wheelNode.current === node) return;
    wheelNode.current?.removeEventListener('wheel', stopPlainWheel, { capture: true });
    wheelNode.current = node;
    node?.addEventListener('wheel', stopPlainWheel, { capture: true, passive: true });
  }, []);
  const rowPitch = horizontal && horizontalOptions?.rowPitch !== undefined ? clampRowPitch(horizontalOptions.rowPitch) : undefined;
  // The category the last pointer click reported: the row is already visible, so that echo must not scroll.
  const [pointerRequest, setPointerRequest] = useState<string | null>(null);
  const revealedCategory = useRef<string | null | undefined>(undefined);
  const { startAlign: rawStartAlign, minMax: rawMinMax, valueLabels: rawValueLabels } = horizontalOptions ?? {};
  const rawRightAxis = verticalOptions?.rightAxis !== undefined; const rawHasRight = [...p.series, ...(p.compareSeries ?? [])].some(s => s.axis === 'right');
  const { categoryTopN: rawTopN } = p;
  const ranksValues = rawTopN?.sortBy !== 'original';
  const unsupportedTopN = !!rawTopN && (xType !== 'category' || (horizontal && !!stacked && !!rawStartAlign)
    || (!horizontal && allSeries.some(s => s.kind !== 'bar'))
    || (ranksValues && (rightActive || allSeries.some(s => s.unit?.trim() && s.unit.trim() !== p.unit))));
  const invalidTopN = !!rawTopN && !validCategoryTopN(rawTopN);
  const blockedValueRanking = !!rawTopN && !unsupportedTopN && !invalidTopN && ranksValues && visible.length > 1 && !mayClientSum;
  const blockedOther = !unsupportedTopN && !blockedValueRanking && categoryOtherBlocked(rawTopN, rawReaggregation);
  const categoryTopN = useMemo(() => {
    if (!rawTopN || invalidTopN || unsupportedTopN || blockedValueRanking) return undefined;
    return blockedOther ? { ...rawTopN, other: false } : rawTopN;
  }, [rawTopN, invalidTopN, unsupportedTopN, blockedValueRanking, blockedOther]);
  const { rowPitch: rawRowPitch, activeCategory: rawActive, onActiveCategoryChange, revealActive } = horizontalOptions ?? {};
  const rawHideEmpty = horizontalOptions?.hideEmptyCategories === true;
  const rawEmptyLabel = horizontalOptions?.emptyCategoryLabel;
  const hideEmptyCategories = horizontal && rawHideEmpty;
  const itemTooltipRequested = p.tooltipMode === 'item';
  const itemTooltipMode = itemTooltipRequested && xType === 'category';
  // A misuse warns once while it lasts (an unrelated active-row or callback change re-runs this effect), and again if it goes away and comes back.
  const warned = useRef(new Set<string>());
  useEffect(() => {
    const once = (key: string, misuse: boolean, message: string) => {
      if (!misuse) { warned.current.delete(key); return; }
      if (!warned.current.has(key)) { warned.current.add(key); rowFocusDiagnostic(message); }
    };
    if (xType !== 'category' && (rawRowPitch !== undefined || rawActive !== undefined || onActiveCategoryChange || revealActive)) rowFocusDiagnostic('activeCategory, onActiveCategoryChange, revealActive and rowPitch require a category x axis; ignored.');
    if (rawStartAlign && !(xType === 'category' && stacked)) rowFocusDiagnostic('startAlign requires a stacked category chart; ignored.');
    if (rawMinMax && xType !== 'category') rowFocusDiagnostic('minMax requires a category x axis; ignored.');
    once('categoryTopNUnsupported', unsupportedTopN, 'categoryTopN requires category bars on a common scale for value ranking and no startAlign; ignored.');
    once('categoryTopNInvalid', invalidTopN, 'categoryTopN.count must be a positive safe integer; ignored.');
    once('categoryTopNValueRanking', blockedValueRanking, 'categoryTopN value ranking across visible series requires reaggregation="sum"; ignored.');
    once('categoryTopNOther', blockedOther, categoryOtherWarning);
    once('rowGroups', rawRowGroups && xType !== 'category', 'rowGroups requires a category x axis; ignored.');
    once('hideEmptyUnsupported', rawHideEmpty && !horizontal, 'hideEmptyCategories requires horizontal category bars; ignored.');
    once('hideEmptyLabelConflict', hideEmptyCategories && rawEmptyLabel !== undefined, 'hideEmptyCategories takes precedence over emptyCategoryLabel.');
    once('tooltipMode', itemTooltipRequested && !itemTooltipMode, 'tooltipMode="item" requires a category x axis; using the axis tooltip.');
    once('valueLabels', !!rawValueLabels && !(xType === 'category' && stacked), 'valueLabels applies only to stacked category charts; ignored.');
    once('nonAdditive', stackMode === undefined && !!stacked && rawReaggregation !== undefined && !mayClientSum, `stacked draws a sum of the segments, but reaggregation "${rawReaggregation}" is not additive; draw grouped bars instead.`);
    once('stackModeNonAdditive', requestsStack && !mayClientSum, `stackMode="${stackMode}" requires additive reaggregation="sum"; drawing unstacked series.`);
    once('stackTimeMismatch', !!timeStack?.mismatched, `stackMode="${stackMode}" requires matching timestamps within each mark kind; drawing unstacked series.`);
    once('duplicateTime', !!timeStack?.duplicate, 'duplicate timestamp in a series; using the first observation.');
    once('noReaggregation', stackMode === undefined && !!rawValueLabels && rawValueLabels !== 'segment' && rawReaggregation === undefined, 'valueLabels="total" or "both" without reaggregation: the Frame treats the measure as not additive and draws only serverTotals.');
    once('rightAxisUnsupported', (rawHasRight && horizontal) || ((rawRightAxis || rawHasRight) && !!stacked), 'axis: "right" and rightAxis apply only to a vertical, unstacked chart; every series is drawn on the left.');
    once('rightAxisMissing', rawHasRight && !rawRightAxis && !horizontal && !stacked, 'a series has axis: "right" but rightAxis is not given; it is drawn on the left.');
    if (horizontal && rawRowPitch !== undefined && !(rawRowPitch >= ROW_PITCH_MIN)) rowFocusDiagnostic(`rowPitch ${rawRowPitch} is below the ${ROW_PITCH_MIN}px target size; using ${ROW_PITCH_MIN}.`);
  }, [horizontal, xType, rawRowPitch, rawActive, onActiveCategoryChange, revealActive, rawStartAlign, stacked, stackMode, requestsStack, timeStack, mayClientSum, rawMinMax, rawValueLabels, rawReaggregation, rawRightAxis, rawHasRight, rawRowGroups, unsupportedTopN, invalidTopN, blockedValueRanking, blockedOther, itemTooltipRequested, itemTooltipMode, rawHideEmpty, hideEmptyCategories, rawEmptyLabel]);
  // Bumped from onReady: imperative instance effects below must replay once the lazy EChartImpl
  // creates the instance (a Brush click during chunk load would otherwise never reach it, #48 P1).
  const rawFillMin = p.fillMin; const legendProp = p.legend; const controlledVisibility = p.visibleSeriesIds !== undefined;
  useEffect(() => {
    if (rawFillMin !== undefined && !(rawFillMin >= FILL_MIN_FLOOR)) rowFocusDiagnostic(`fillMin ${rawFillMin} is below ${FILL_MIN_FLOOR}px, where axes and labels stop being readable; using ${FILL_MIN_FLOOR}.`);
    if (legendProp === false && !controlledVisibility) rowFocusDiagnostic('legend={false} without visibleSeriesIds leaves the user no way to toggle series; pass visibleSeriesIds or keep the legend.');
  }, [rawFillMin, legendProp, controlledVisibility]);
  const [instanceReady, setInstanceReady] = useState(0);
  const themeRevision = useThemeRevision();
  // The chart instance's width in px: label budgets are cut from it, so a container resize must reach the option (#399 F3).
  const [chartWidth, setChartWidth] = useState(NOTE_FALLBACK_WIDTH);
  const { state: range, actions: rangeActions } = useChartRange();
  const { analysisSelectionOutput: output, nextAnalysis, nextAnalysisTarget } = p;
  const [outputChart, setOutputChart] = useState(output ? p.chartId : null);
  if (output && outputChart !== p.chartId) setOutputChart(p.chartId);
  if (host.outputRejected && outputChart === p.chartId) setOutputChart(null);
  const outputSuspended = nextAnalysis && !output && !host.outputRejected && (output === null || outputChart === p.chartId);
  const { zoom, rangeDraft } = range;
  const clipNotice = outputSuspended ? null : range.clipNotice;
  const preview = outputSuspended ? null : range.preview;
  const isZoomed = zoom[0] > 0 || zoom[1] < 100;
  /** One more zoom-out reaches the full range, which removes the zoom-out and pan buttons; focus then moves to 확대. */
  const zoomsBackToFull = zoom[1] - zoom[0] >= 50;
  const [showTable, setShowTable] = useState(false);
  const scopeId = global.scopeId;
  const { annotations, note, closeEditor } = editor;

  const reservedSeriesIds = useMemo(() => [...p.series, ...(p.compareSeries ?? [])].map(s => s.id), [p.series, p.compareSeries]);
  const previousIds = useMemo(() => new Set(compare && canCompare ? p.compareSeries?.map(s => s.id) ?? [] : []), [compare, canCompare, p.compareSeries]);
  const showPeriodGroups = compare && canCompare;
  const periodLegendColumnCount = Math.max(p.series.length, p.compareSeries?.length ?? 0);
  const usePeriodLegendGrid = periodLegendColumnCount <= 4;
  const pointActions = priorResult ? undefined : p.pointActions;
  const hasPointActions = typeof pointActions === 'function' || !!pointActions?.length;
  const { pointActivation, onPointClick } = p;
  const basisDrill = priorResult ? undefined : host.basisDrill;
  const canDrill = !priorResult && (!!basisDrill || !!pointActivation || !!onPointClick);
  const isPointSelectable = p.isPointSelectable;
  const sourceCategories = useMemo(() => xType === 'category' ? [...new Set(p.series[0]?.points.map(([x]) => x) ?? [])] : [], [xType, p.series]);
  const categoryProjection = useMemo(() => xType === 'category' ? projectCategoryBars(sourceCategories, visible, categoryTopN, lang) : undefined,
    [xType, sourceCategories, visible, categoryTopN, lang]);
  const { categories: tableCategories, realCategories: tableRealCategories, other: categoryOther } = categoryProjection ?? { categories: sourceCategories, realCategories: sourceCategories };
  const tableRawSeries = categoryProjection?.displayed ?? timeStack?.displayed ?? visible;
  const hiddenCategories = useMemo(() => {
    if (!hideEmptyCategories) return undefined;
    const empty = emptyCategoryKeys(tableCategories, tableRawSeries);
    return empty.length ? new Set(empty) : undefined;
  }, [hideEmptyCategories, tableCategories, tableRawSeries]);
  const plotProjection = useMemo(() => {
    if (!hiddenCategories) return { categories: tableCategories, realCategories: tableRealCategories, displayed: tableRawSeries };
    return {
      categories: tableCategories.filter(x => !hiddenCategories.has(x)),
      realCategories: tableRealCategories.filter(x => !hiddenCategories.has(x)),
      displayed: withoutCategories(tableRawSeries, hiddenCategories),
    };
  }, [hiddenCategories, tableCategories, tableRealCategories, tableRawSeries]);
  const { categories, realCategories, displayed } = plotProjection;
  const plotOther = categoryOther && !hiddenCategories?.has(categoryOther.key) ? categoryOther : undefined;
  const activeCategory = horizontal && (rawActive == null || !hiddenCategories?.has(rawActive)) ? rawActive : undefined;
  // With a row pitch the chart is as tall as its rows and `viewportHeight` is only the window the plot box scrolls in.
  const height = rowPitch !== undefined ? rowPitchChartHeight(categories.length, rowPitch) : viewportHeight;
  // Synthetic rows have no consumer point judgment or measured extreme.
  const realSeries = useMemo(() => plotOther ? displayed.map(s => ({ ...s, points: s.points.slice(0, -1) })) : displayed,
    [plotOther, displayed]);
  const wantsShares = stackMode === 'percent' && explicitStack;
  const shares = useMemo(() => wantsShares ? projectStackShares(tableRawSeries) : undefined, [wantsShares, tableRawSeries]);
  const percent = shares?.kind === 'shares';
  const negativeShares = shares?.kind === 'negative';
  const tableSeries = shares?.kind === 'shares' ? shares.displayed : tableRawSeries;
  const plotSeries = useMemo(() => {
    if (!percent) return displayed;
    return hiddenCategories ? withoutCategories(tableSeries, hiddenCategories) : tableSeries;
  }, [displayed, hiddenCategories, percent, tableSeries]);
  const itemPercentSeries = itemTooltipMode && percent ? plotSeries : undefined;
  const pointEntries = useMemo(() => {
    if (zoomOnly) return [];
    return realSeries.flatMap((series, i) => {
      // A missing category is projected as null for the plot and table, but it has no point to select.
      const sourceCategories = xType === 'category' ? new Set(visible[i].points.map(([x]) => x)) : null;
      return series.points.flatMap(([x, value], index) => {
        if (isNotApplicable(series, x, value)) return [];
        const point = { x, seriesId: series.id, value };
        if ((sourceCategories && !sourceCategories.has(x)) || isPointSelectable?.(point) === false) return [];
        const plotValue = itemPercentSeries ? itemPercentSeries[i].points[index][1] : value;
        return [{ key: chartPointKey(point), point, series, plotValue }];
      });
    });
  }, [realSeries, visible, xType, zoomOnly, isPointSelectable, itemPercentSeries]);
  const basisOwner = JSON.stringify([host.contextKey, url, p.chartId]);
  const [basisActivation, setBasisActivation] = useState<{
    owner: string; value: string; point: ChartPoint; reveal: boolean; anchor: ReturnType<typeof chartBasisAnchor>;
  } | null>(null);
  if (basisActivation && (basisActivation.owner !== basisOwner || !basisDrill)) setBasisActivation(null);
  const basisBarIndex = useCallback((point: ChartPoint) => {
    const series = plotSeries.find(series => series.id === point.seriesId);
    if (!series || (!horizontal && series.kind !== 'bar')) return -1;
    return series.points.findIndex(([x, y]) => x === point.x && Number.isFinite(y));
  }, [plotSeries, horizontal]);
  const measureBasis = useCallback((seriesId: string, index: number, options?: { reveal?: boolean; viewport?: boolean }) => {
    const reveal = options?.reveal === true;
    return chartBasisAnchor(chart.current, pointChart.current, seriesId, index, { reveal, revealRow: reveal && rowPitch !== undefined, viewport: options?.viewport });
  }, [pointChart, rowPitch]);
  const menuPointIndex = useCallback((point: ChartPoint) => {
    const series = plotSeries.find(series => series.id === point.seriesId);
    return series?.points.findIndex(([x, value]) => x === point.x && Number.isFinite(value)) ?? -1;
  }, [plotSeries]);
  const basisTarget = basisDrill?.value;
  const basisPoint = basisActivation?.point;
  const basisValue = basisActivation?.value;
  const revealPendingBasis = basisActivation?.reveal ?? false;
  const resolveBasisMark = useCallback(() => {
    if (!basisPoint || !basisTarget) return;
    const key = chartPointKey(basisPoint);
    const point = pointEntries.find(entry => entry.key === key)?.point;
    if (!point || basisTarget(point) !== basisValue) return;
    const index = basisBarIndex(point);
    if (index >= 0) return { seriesId: point.seriesId, index };
  }, [basisPoint, basisTarget, basisValue, pointEntries, basisBarIndex]);
  useEffect(() => {
    if (!basisPoint) return;
    let frame: number;
    const refresh = () => {
      const mark = resolveBasisMark();
      const anchor = mark && measureBasis(mark.seriesId, mark.index, { reveal: revealPendingBasis });
      setBasisActivation(previous => {
        if (!previous || previous.point !== basisPoint) return previous;
        if (!anchor) return null;
        const old = previous.anchor;
        if (old && old.left === anchor.left && old.top === anchor.top && old.width === anchor.width && old.height === anchor.height) return previous;
        return { ...previous, anchor, reveal: false };
      });
      if (anchor && !revealPendingBasis) frame = requestAnimationFrame(refresh);
    };
    frame = requestAnimationFrame(refresh);
    return () => cancelAnimationFrame(frame);
  }, [basisPoint, measureBasis, resolveBasisMark, revealPendingBasis]);
  const activatePoint = useCallback((point: ChartPoint, options?: { reveal?: boolean; source?: 'double-click' }) => {
    const skipBasis = options?.source === 'double-click' && pointActivation?.skipBasisOnDoubleClick === true;
    if (basisDrill && !skipBasis) {
      const index = basisBarIndex(point);
      const value = index >= 0 && basisDrill.value(point);
      if (value) {
        const anchor = measureBasis(point.seriesId, index, options);
        if (!anchor && isZoomed) rangeActions.setZoom([0, 100]);
        setBasisActivation({ owner: basisOwner, value, point, anchor, reveal: !anchor && options?.reveal === true });
        return;
      }
    }
    if (pointActivation) pointActivation.onActivate(point);
    else onPointClick?.(point.x, point.seriesId);
  }, [basisDrill, basisOwner, basisBarIndex, measureBasis, isZoomed, rangeActions, pointActivation, onPointClick]);
  useEffect(() => {
    if (negativeShares) rowFocusDiagnostic('stackMode="percent" cannot normalize negative values; drawing a raw stack.');
  }, [negativeShares]);
  const emptyCategoryLabel = horizontal && !hideEmptyCategories ? rawEmptyLabel : undefined;
  const emptyLabels = useMemo(() => emptyCategoryLabels({ horizontal, xType, categories, displayed, emptyCategoryLabel }),
    [horizontal, xType, categories, displayed, emptyCategoryLabel]);
  const plotPointControls = !zoomOnly && (canDrill || hasPointActions || !!p.pointStatus || host.outputShape === 'set' || (verticalOptions?.bounds !== undefined && !percent));
  const boundsProp = percent ? undefined : verticalOptions?.bounds; const boundLabels = verticalOptions?.boundLabels;
  const bounds = useMemo(() => projectChartBounds({ bounds: boundsProp, boundLabels, lang, displayed, previousIds, xType, horizontal, categories }), [boundsProp, boundLabels, lang, displayed, previousIds, xType, horizontal, categories]);
  const pointBoundsText = (point: ChartPoint) => bounds && !previousIds.has(point.seriesId) ? ` · ${boundText(bounds, point.x, format)}` : '';
  const statuses = useMemo(() => pointStatuses(realSeries, p.pointStatus), [realSeries, p.pointStatus]);
  const statusLegend = useMemo(() => distinctStatuses([...statuses.values()]), [statuses]);
  const statusEnabled = !!p.pointStatus && displayed.length > 0;
  const resolvedStatus = (point: ChartPoint) => statuses.get(chartPointKey(point));
  const labelOf = (x: string) => groupedRowText(rowGroups, x);
  const categoryTableLabel = (x: string) => x === categoryOther?.key ? categoryOther.groupLabel : rowLabel(rowGroups, x);
  const timeBounds = useMemo(() => (xType === 'time' ? timeBoundaries(p.series, global.from, global.to) : []), [xType, p.series, global.from, global.to]);
  const setOutput = host.outputShape === 'set';
  const rangeOutput = host.outputShape === 'range';
  const available = useMemo(() => {
    if (!rangeOutput) return undefined;
    if (xType === 'category' && realCategories.length) return {
      from: realCategories[0], to: realCategories[realCategories.length - 1],
      candidates: realCategories.map(value => ({ value, label: groupedRowText(rowGroups, value) })),
    };
    if (xType !== 'time') return undefined;
    const bounds = timeBounds.length ? timeBounds : p.series.flatMap(s => s.points.map(([x]) => x)).sort();
    return bounds.length ? { from: bounds[0], to: bounds[bounds.length - 1], compare: compareRangeTimes } : undefined;
  }, [rangeOutput, xType, realCategories, rowGroups, timeBounds, p.series]);
  const selectionOutput = useOptionalAnalysisSelectionOutput(output ?? undefined, { available, subscribeHighlight: false, instanceId: output?.instanceId });
  const urlSet = selectionOutput.selection?.shape === 'set' ? selectionOutput.selection : null;
  const urlRange = selectionOutput.selection?.shape === 'range' ? selectionOutput.selection : null;
  const urlFrom = urlRange?.from; const urlTo = urlRange?.to;
  const urlStartIndex = urlFrom === undefined ? -1 : realCategories.indexOf(urlFrom);
  const urlEndIndex = urlTo === undefined ? -1 : realCategories.indexOf(urlTo);
  const validUrlRange = urlRange && (xType === 'category'
    ? urlStartIndex >= 0 && urlEndIndex >= urlStartIndex
    : compareRangeTimes(urlRange.from, urlRange.to) < 0);
  const drawnUrlRange = validUrlRange ? urlRange : null;
  let selection = rangeOutput ? drawnUrlRange : range.selection;
  if (outputSuspended) selection = null;
  const selectOutput = output && !priorResult ? selectionOutput.select : undefined;
  const selectSet = setOutput ? selectOutput : undefined;
  const writeRange = useCallback((next: Selection | null) => {
    if (rangeOutput) selectOutput?.(next && { shape: 'range', from: next.from, to: next.to });
  }, [rangeOutput, selectOutput]);
  useEffect(() => {
    if (!rangeOutput && !outputSuspended) return;
    rangeActions.setPreview(null);
    rangeActions.setDraft(null);
    closeEditor();
  }, [rangeOutput, outputSuspended, output?.panelId, output?.key, urlFrom, urlTo, rangeActions, closeEditor]);
  const statusParts = (x: string) => displayed.flatMap(s => { const status = statuses.get(chartPointKey({ seriesId: s.id, x })); return status ? [{ id: s.id, name: s.name, status, csvLabel: frameStatusCsvLabel(s, horizontal, status) }] : []; });
  // One visible series has nothing to align to: StartAlign then does nothing (normal value axis, Brush stays); hiding series is a normal user action, so no diagnostic.
  const startAlign = !percent && !negativeShares && horizontal && !!stacked && !!horizontalOptions?.startAlign && displayed.length >= 2;
  const markDeclaration = !percent && horizontal && xType === 'category' && !startAlign && displayed.length > 0
    ? horizontalOptions?.categoryValueMarks : undefined;
  const categoryValueMarks = useMemo(() => {
    if (!markDeclaration) return undefined;
    const byCategory = new Map<string, number>();
    for (const category of tableCategories) {
      const value = markDeclaration.byCategory.get(category);
      if (value != null && Number.isFinite(value)) byCategory.set(category, value);
    }
    return { label: markDeclaration.label, byCategory };
  }, [markDeclaration, tableCategories]);
  const plotCategoryValueMarks = useMemo(() => {
    if (!hiddenCategories || !categoryValueMarks) return categoryValueMarks;
    const byCategory = new Map([...categoryValueMarks.byCategory].filter(([x]) => !hiddenCategories.has(x)));
    return byCategory.size ? { ...categoryValueMarks, byCategory } : undefined;
  }, [categoryValueMarks, hiddenCategories]);
  // StartAlign turns Brush off: x is no longer one value scale, so a dragged range would not mean seconds.
  const brushMode = !priorResult && range.brushMode && !startAlign && !outputSuspended;
  // revealActive: an outside change of the active row scrolls it into the plot window (grid top + index × pitch). Focus never moves.
  // A row pitch that appears while a row is active (the rows stop fitting the panel) reveals that row again: the new scroll box starts at the top.
  const hadRowPitch = useRef(rowPitch !== undefined);
  useEffect(() => {
    if (rowPitch !== undefined && !hadRowPitch.current) revealedCategory.current = undefined;
    hadRowPitch.current = rowPitch !== undefined;
  }, [rowPitch]);
  useEffect(() => {
    if (rowPitch === undefined || !revealActive || activeCategory == null) { revealedCategory.current = activeCategory; return; }
    if (revealedCategory.current === activeCategory) return;
    revealedCategory.current = activeCategory;
    const own = pointerRequest === activeCategory;
    const node = pointChart.current;
    const index = realCategories.indexOf(activeCategory);
    if (own || !node || index < 0) return;
    const target = revealScrollTop(index, rowPitch, node.scrollTop, node.clientHeight);
    if (target !== null) node.scrollTop = target;
  }, [rowPitch, revealActive, activeCategory, realCategories, pointChart, pointerRequest]);
  // Declared after the reveal effect: the request lives for the render of its own click only, so an ignored one cannot swallow a later outside reveal of the same row.
  useEffect(() => { if (pointerRequest !== null) setPointerRequest(null); }, [pointerRequest]);
  // Computed from the displayed (visible) series, so a hidden series has none; the point selector's own rule decides which rows count.
  const showExtremes = !percent && horizontal && !!horizontalOptions?.minMax;
  const extremes = useMemo(() => showExtremes ? seriesExtremes(realSeries, isPointSelectable) : undefined, [showExtremes, realSeries, isPointSelectable]);
  const equalIds = useMemo(() => showExtremes ? equalSeriesIds(realSeries, isPointSelectable) : undefined, [showExtremes, realSeries, isPointSelectable]);
  const pointKeys = useMemo(() => new Set(pointEntries.map(entry => entry.key)), [pointEntries]);
  const points = useMemo(() => pointEntries.map(entry => entry.point), [pointEntries]);
  const canSelectPoint = !priorResult && points.length > 0;
  const pointControls = !priorResult && (canSelectPoint || plotPointControls);
  const pointToolsInMore = compactChrome || !plotPointControls;
  const pointIdentity = JSON.stringify([p.chartId, xType]);
  const [previousPointIdentity, setPreviousPointIdentity] = useState(pointIdentity);
  if (previousPointIdentity !== pointIdentity) {
    setPreviousPointIdentity(pointIdentity);
    resetPoint();
    setSelectedPointKeys([]);
  } else {
    const retained = localPointKeys.filter(key => pointKeys.has(key));
    if (retained.length !== localPointKeys.length) setSelectedPointKeys(retained);
    if (selectedPointKey !== null && !pointKeys.has(selectedPointKey)) setSelectedPointKey(null);
  }
  const selectedPointKeys = useMemo(() => {
    if (!setOutput) return localPointKeys;
    const values = new Set(urlSet?.values);
    return pointEntries.filter(({ point }) => values.has(point.x)).map(({ key }) => key);
  }, [setOutput, urlSet, pointEntries, localPointKeys]);
  const chosenPoints = useMemo(() => {
    if (setOutput || !selectedPointKeys.length) return [];
    const chosen = new Set(selectedPointKeys);
    return pointEntries.filter(entry => chosen.has(entry.key));
  }, [pointEntries, selectedPointKeys, setOutput]);
  const selectedPoint = points.find(point => chartPointKey(point) === selectedPointKey) ?? points[0];
  const choosePoint = useCallback((point: ChartPoint, { add }: { add: boolean }) => {
    const key = chartPointKey(point);
    setSelectedPointKey(key);
    if (selectSet) {
      const previous = urlSet?.values ?? [];
      let values = [point.x];
      if (add) {
        if (previous.includes(point.x)) values = previous.filter(value => value !== point.x);
        else if (previous.length >= ANALYSIS_SELECTION_MAX_VALUES) return;
        else values = [...previous, point.x];
      }
      selectSet(values.length ? { shape: 'set', values } : null);
      return;
    }
    setSelectedPointKeys(previous => {
      if (add) return previous.includes(key) ? previous : [...previous, key];
      return previous.length === 1 && previous[0] === key ? previous : [key];
    });
  }, [setSelectedPointKey, selectSet, urlSet]);
  const actionsFor = useCallback((point: ChartPoint): readonly ChartPointAction[] => (typeof pointActions === 'function' ? pointActions(point) : pointActions ?? []), [pointActions]);
  const selectedActions = useMemo(() => (selectedPoint ? actionsFor(selectedPoint) : []), [selectedPoint, actionsFor]);
  const noActions = hasPointActions && selectedActions.length === 0;
  const menuAnchor = menu.target?.anchor;
  const menuKey = menu.target?.key;
  const menuPoint = useMemo(() => {
    if (menuKey !== undefined) return pointEntries.find(entry => entry.key === menuKey)?.point;
  }, [pointEntries, menuKey]);
  const menuActions = useMemo(() => {
    if (!menuPoint) return [];
    return menuPoint === selectedPoint ? selectedActions : actionsFor(menuPoint);
  }, [menuPoint, selectedPoint, selectedActions, actionsFor]);
  const pointMenuOpen = !brushMode && menuActions.length > 0;
  useEffect(() => {
    if (menuKey === undefined) return;
    if (!pointMenuOpen || !menuPoint) { closePointMenu(); return; }
    if (!menuAnchor) return;
    const index = menuAnchor.kind === 'point' ? menuPointIndex(menuPoint) : -1;
    let frame: number;
    const refresh = () => {
      if (menuAnchor.kind === 'pointer') {
        const plot = measureMenuPlot();
        if (!plot || !sameMenuRect(menuAnchor.plot, plot)) { closePointMenu(); return; }
      } else {
        const mark = measureBasis(menuPoint.seriesId, index, { viewport: true });
        if (!mark) { closePointMenu(); return; }
        if (!sameMenuRect(menuAnchor, mark)) {
          movePointAnchor(menuKey, { kind: 'point', ...mark });
          return;
        }
      }
      frame = requestAnimationFrame(refresh);
    };
    frame = requestAnimationFrame(refresh);
    return () => cancelAnimationFrame(frame);
  }, [menuKey, menuPoint, pointMenuOpen, menuAnchor, measureMenuPlot, menuPointIndex, measureBasis, movePointAnchor, closePointMenu]);
  const formatNumberValue = (v: number) => formatNumber(v, lang, { maximumFractionDigits: 1 });
  const format = p.valueFormat ?? formatNumberValue;
  const formatMark = (value: number | undefined) => value === undefined ? '—' : format(value);
  // The tooltip reads the formatter when it opens, so a consumer's new `valueFormat` takes effect without rebuilding the option.
  const plotFormat = percent ? formatNumberValue : format;
  const formatRef = useRef(plotFormat);
  useLayoutEffect(() => { formatRef.current = plotFormat; });
  const rightFormat = verticalOptions?.rightAxis?.valueFormat ?? format;
  const rightFormatRef = useRef(rightFormat);
  useLayoutEffect(() => { rightFormatRef.current = rightFormat; });
  const fmtOf = (s: ChartSeries) => (isRight(s) ? rightFormat : format);
  const unitOf = (s: ChartSeries) => s.unit?.trim() || (isRight(s) ? rightUnit! : p.unit);
  const itemSeries = useMemo(() => itemTooltipMode ? new Map(plotSeries.map(series => [series.id, series])) : undefined, [itemTooltipMode, plotSeries]);
  const itemText = (seriesId: string, x: string, value: number) => {
    const series = itemSeries?.get(seriesId);
    if (!series) return undefined;
    const axis = percent ? { valueFormat: plotFormat, unit: SHARE_UNIT } : { valueFormat: fmtOf(series), unit: unitOf(series) };
    return {
      category: x === plotOther?.key ? plotOther.groupLabel : labelOf(x),
      detail: itemTooltipDetail(series.name, value, axis),
    };
  };
  // Installed chart options can outlive metadata changes. Keep their plotted point identity and read current text.
  const itemTextRef = useRef(itemText);
  useLayoutEffect(() => { itemTextRef.current = itemText; });
  const liveItemText = useCallback((seriesId: string, x: string, value: number) => itemTextRef.current(seriesId, x, value), []);
  const axisApplicability = useMemo(() => {
    const membership = new Map<string, ReadonlySet<string>>();
    if (itemTooltipMode) return membership;
    for (const series of plotSeries) {
      if (series.notApplicable?.size) membership.set(series.id, series.notApplicable);
    }
    return membership;
  }, [itemTooltipMode, plotSeries]);
  const axisApplicabilityRef = useRef(axisApplicability);
  useLayoutEffect(() => { axisApplicabilityRef.current = axisApplicability; }, [axisApplicability]);
  const liveAxisApplicability = useCallback(() => axisApplicabilityRef.current, []);
  const itemPointText = ({ point, plotValue }: typeof pointEntries[number]) => {
    if (plotValue === null) return undefined;
    const text = itemText(point.seriesId, point.x, plotValue);
    return text && `${text.category} · ${text.detail}`;
  };
  const selectedSeries = selectedPoint && allSeries.find(series => series.id === selectedPoint.seriesId);
  const selectedExtremes = selectedSeries && extremes?.get(selectedSeries.id);
  const warnedUnits = useRef(new Set<string>());
  const { series, compareSeries } = p;
  useEffect(() => {
    for (const item of [...series, ...(compareSeries ?? [])]) {
      if (item.unit?.trim() || warnedUnits.current.has(item.id)) continue;
      warnedUnits.current.add(item.id);
      warnMissingChartUnit(item.id);
    }
  }, [series, compareSeries]);
  const columnName = (s: ChartSeries) => {
    if (percent) return `${s.name} (${SHARE_UNIT})`;
    if (explicitStack) return m('chartRawSeriesHeader', { name: s.name });
    return rightActive ? `${s.name} (${unitOf(s)})` : s.name;
  };
  // One row per distinct x across the visible series (#297): Compare series carry different dates, so the
  // old array-index join put one series' values under another's dates. Rows run in x order (time: ascending
  // ISO strings sort chronologically; category: the axis order), each x once — duplicate categories collapse
  // to their first occurrence instead of doubling the row (F2). null = the series has no point at that x.
  const notApplicableText = m('chartNotApplicable');
  const chartRows = useCallback(() => {
    const xs = new Set(tableSeries.flatMap(s => s.points.map(([x]) => x)));
    const order = xType === 'time'
      ? [...xs].sort()
      : [...new Set(tableCategories.filter(x => xs.has(x))), ...[...xs].filter(x => !tableCategories.includes(x))];
    return order.map(x => [x, tableSeries.map(s => {
      const value = s.points.find(([px]) => px === x)?.[1] ?? null;
      return isNotApplicable(s, x, value) ? notApplicableText : value;
    })] as const);
  }, [tableSeries, xType, tableCategories, notApplicableText]);
  const tableFormat = (s: ChartSeries) => percent ? formatNumberValue : fmtOf(s);
  const rows = useMemo(() => showTable ? chartRows() : undefined, [showTable, chartRows]);

  const onVisibleSeriesChange = p.onVisibleSeriesChange;
  const { cancelDelete } = editor;
  const resetLocal = useCallback(() => {
    setHidden(new Set()); onVisibleSeriesChange?.(allSeries.map(s => s.id)); resetPoint(); setCompare(false); rangeActions.buttonReset(); setRangeEditorOpen(false); writeRange(null); selectSet?.(null); closeEditor(); setSelectedPointKeys([]);
  }, [closeEditor, onVisibleSeriesChange, allSeries, resetPoint, rangeActions, writeRange, selectSet]);
  // Global Context changes invalidate local selection (it described the previous result).
  const contextKey = host.contextKey;
  const appliedActive = useRef<{ identity: string; category: string } | null>(null);
  useEffect(() => { rangeActions.contextReset(); setRangeEditorOpen(false); closeEditor(); cancelDelete(); resetPoint(); appliedActive.current = null; setSelectedPointKeys([]);
  }, [contextKey, closeEditor, cancelDelete, resetPoint, rangeActions]);
  useAnnotationDeleteFocus(editor, { annotateButton, brushToggle });
  // An outside change of the active row moves the selected point (selector and `지점 동작` target) to that row: the selected series if its point there is selectable, else the row's first selectable point. A change this frame reported already selected that row, so it does not move again. It runs after the Context reset below, so a row set at mount (a URL) or kept across a reset is not cleared by it. `null` leaves the selection; focus never moves.
  useEffect(() => {
    if (activeCategory == null) { appliedActive.current = null; return; }
    if (appliedActive.current?.identity === pointIdentity && appliedActive.current.category === activeCategory) return;
    const inRow = points.filter(point => point.x === activeCategory);
    if (inRow.length === 0) return;
    appliedActive.current = { identity: pointIdentity, category: activeCategory };
    const target = inRow.find(point => point.seriesId === selectedPoint?.seriesId) ?? inRow[0]!;
    setSelectedPointKey(chartPointKey(target));
  }, [activeCategory, contextKey, pointIdentity, points, selectedPoint, setSelectedPointKey]);

  const showKeyboard = !zoomOnly && !outputSuspended && xType === 'time' && global.to !== null && timeBounds.length >= 2;
  // A category axis has no query end to wait for: the start/end selects are the non-pointer path to a range (06 §16, #2024). StartAlign turns Brush off, and the selects with it.
  const showCategoryKeyboard = !zoomOnly && !outputSuspended && xType === 'category' && realCategories.length > 0 && !startAlign;
  const rangeKeyboard = showKeyboard || showCategoryKeyboard;
  // The data under a kept selection changed (#2064): a new granularity or a new category list re-fits the selection the same way a fresh pick is fitted,
  // so the header and the counts never describe different ranges. Time: snap outward onto the new bars, then clip; nothing left clears it. Category: an end that is no longer drawn clears it.
  const currentSelection = rangeOutput ? null : range.selection;
  const currentPreview = preview;
  const compareClipOn = compare && canCompare;
  const periodFrom = global.from; const periodTo = global.to;
  // A Context change invalidates the old ranges (the reset effect above ran in this commit): this effect must not fit them back, so the first run after a new key only records it.
  const fittedContext = useRef(contextKey);
  useEffect(() => {
    if (fittedContext.current !== contextKey) { fittedContext.current = contextKey; return; }
    if (!currentSelection && !currentPreview) return;
    const fit = (r: Selection | null): ClipResult => {
      if (!r) return { range: null, notice: null };
      if (xType === 'category') {
        // Both ends must still be drawn; the pair is returned in the current axis order (a reorder can reverse it).
        const i = realCategories.indexOf(r.from); const j = realCategories.indexOf(r.to);
        if (i < 0 || j < 0) return { range: null, notice: null };
        return { range: i <= j ? r : { from: r.to, to: r.from }, notice: null };
      }
      const snapped = snapOutward(toMs(r.from), toMs(r.to), timeBounds);
      return snapped ? clipToPeriod(snapped, periodFrom, periodTo, compareClipOn) : { range: null, notice: 'outside' };
    };
    // The global-period preview exists only on a time axis: leaving it closes the confirmation (#2854 C6).
    const next = fit(currentSelection); const nextPreview = xType === 'time' ? fit(currentPreview) : { range: null, notice: null };
    const same = (a: Selection | null, b: Selection | null) => a === b || (!!a && !!b && a.from === b.from && a.to === b.to);
    if (same(next.range, currentSelection) && same(nextPreview.range, currentPreview)) return;
    rangeActions.refit(next.range, nextPreview.range, next.notice ?? nextPreview.notice, xType === 'category' && !!rawTopN);
    if (currentSelection && !next.range) closeEditor();
  }, [contextKey, xType, realCategories, timeBounds, periodFrom, periodTo, compareClipOn, currentSelection, currentPreview, rangeActions, closeEditor, rawTopN]);
  // Label geometry, cached by what it depends on: the spans and rows change with the notes only, the data extent with the series,
  // so zoom, resize, editor typing and busy state redo none of it. Nothing runs while there are no notes.
  const resolvedNotes = useMemo(() => annotations.flatMap(annotation => {
    const from = xType === 'time' ? wallClockEpochMs(annotation.from) : categories.indexOf(annotation.from);
    const to = xType === 'time' ? wallClockEpochMs(annotation.to) : categories.indexOf(annotation.to);
    if (from === null || to === null) return [];
    if (xType === 'category') {
      if (from < 0 || to < 0) return [];
      return [{ annotation, span: { from: Math.min(from, to), to: Math.max(from, to) } }];
    }
    if (!overlapsHalfOpen(from, to, global.from === null ? null : wallClockEpochMs(global.from), global.to === null ? null : wallClockEpochMs(global.to))) return [];
    return [{ annotation, span: { from, to } }];
  }), [annotations, xType, categories, global.from, global.to]);
  const drawnAnnotations = useMemo(() => resolvedNotes.map(row => row.annotation), [resolvedNotes]);
  const noteSpans = useMemo(() => resolvedNotes.map(row => row.span), [resolvedNotes]);
  const omittedAnnotations = annotations.length - drawnAnnotations.length;
  const noteLevels = useMemo(() => (noteSpans.length ? assignNoteLevels(noteSpans) : []), [noteSpans]);
  const timeExtent = useMemo(() => {
    if (xType !== 'time' || annotations.length === 0) return 0;
    let min = Infinity; let max = -Infinity;
    for (const s of allSeries) for (const [x] of s.points) { const ms = toMs(x); if (ms < min) min = ms; if (ms > max) max = ms; }
    return max > min ? max - min : 0;
  }, [xType, allSeries, annotations.length]);
  // Stable and live: the tooltip reads the formatter through the ref when it opens.
  const valueFormat = useCallback((v: number) => formatRef.current(v), []);
  const rightValueFormat = useCallback((v: number) => rightFormatRef.current(v), []);
  const rightAxisOption = useMemo(() => (rightActive && rightUnit !== undefined ? { unit: rightUnit, valueFormat: rightValueFormat } : undefined), [rightActive, rightUnit, rightValueFormat]);
  // Value labels exist for horizontal stacked bars only. Totals: the client adds the shown segments only for an additive measure; a server total needs every series shown.
  let valueLabels = horizontal && stacked ? horizontalOptions?.valueLabels : undefined;
  if (percent && valueLabels === 'total') valueLabels = undefined;
  if (percent && valueLabels === 'both') valueLabels = 'segment';
  const wantsTotal = valueLabels === 'total' || valueLabels === 'both';
  // The all-off notice's button unmounts once a series shows again: focus moves to the plot only if the button still held it.
  const showAllButton = useRef<HTMLButtonElement | null>(null);
  const showAllHadFocus = useRef(false);
  const showAllSeries = () => {
    showAllHadFocus.current = document.activeElement === showAllButton.current;
    if (p.visibleSeriesIds === undefined) setHidden(new Set());
    onVisibleSeriesChange?.(allSeries.map(s => s.id));
  };
  useLayoutEffect(() => {
    if (!showAllHadFocus.current) return;
    if (showAllButton.current?.isConnected) {
      if (document.activeElement !== showAllButton.current) showAllHadFocus.current = false;
      return;
    }
    showAllHadFocus.current = false;
    if (document.activeElement === document.body) pointChart.current?.focus({ preventScroll: true });
  });
  const anyHidden = allSeries.some(s => !visible.includes(s));
  const { serverTotals } = p;
  const totals = useMemo(() => (wantsTotal ? resolveRowTotals({ displayed: tableRawSeries, categories: tableCategories, mayClientSum, allShown: !anyHidden, serverTotals }) : undefined), [wantsTotal, tableRawSeries, tableCategories, mayClientSum, anyHidden, serverTotals]);
  const plotTotals = useMemo(() => hiddenCategories && totals
    ? new Map([...totals].filter(([x]) => !hiddenCategories.has(x)))
    : totals, [hiddenCategories, totals]);
  // The total text and its grid room come from this render's formatter (the lazy one lags a layout effect); keyed by the text so an unchanged text keeps the option.
  const totalTextKey = plotTotals ? JSON.stringify([...plotTotals].map(([x, t]) => [x, format(t.value)])) : '';
  const totalText = useMemo(() => (totalTextKey ? new Map<string, string>(JSON.parse(totalTextKey) as [string, string][]) : undefined), [totalTextKey]);
  const anyPartial = !!totals && [...totals.values()].some(t => t.partial);
  const totalName = mayClientSum && anyHidden ? m('chartShownTotal') : m('chartTotal');
  // Said once per chart, not per row: what the number is, or why there is none.
  const totalNote = !wantsTotal ? null
    : totals && totals.size > 0 ? (mayClientSum && anyHidden ? m('chartShownTotalVisibleNote') : null)
    : visible.length === 0 ? null
    : m('chartNoTotalNonAdditive');
  const partialNote = anyPartial && p.partialTotalNote !== false ? m('chartPartialTotalNote') : null;
  const missingText = (missing: readonly string[]) => m('chartMissingTotal', { items: missing.join(', ') });
  const unit = percent ? SHARE_UNIT : p.unit;
  const rawReferences = useMemo(() => {
    if (percent) return undefined;
    return (p.referenceMarks ?? frameReferenceLines(p.markLines ?? [], horizontal ? 'x' : 'y')).filter(isFiniteReferenceMark);
  }, [percent, p.referenceMarks, p.markLines, horizontal]);
  const yFit = !percent && verticalOptions?.yFit;
  // A reference line in another unit or metric version would sit on the wrong scale: it is not drawn and the Frame names it. No lines are drawn with startAlign, so no note either.
  const mismatchedLines = useMemo(() => (startAlign ? [] : (rawReferences ?? []).filter(mark => mark.type === 'line' && ((mark.unit !== undefined && mark.unit !== p.unit) || (mark.metricVersion !== undefined && mark.metricVersion !== p.metricVersion)))), [startAlign, rawReferences, p.unit, p.metricVersion]);
  const referenceMarks = useMemo(() => (mismatchedLines.length ? rawReferences?.filter(mark => !mismatchedLines.includes(mark)) : rawReferences), [rawReferences, mismatchedLines]);
  // Note labels and start-aligned lanes need the measured width. Time-axis ticks take it in 64px steps (#822, #2579).
  const needsMeasuredWidth = noteSpans.length > 0 || (horizontal && !!stacked && startAlign);
  let optionWidth = NOTE_FALLBACK_WIDTH;
  if (needsMeasuredWidth) optionWidth = chartWidth;
  else if (xType === 'time') optionWidth = Math.max(TICK_ROOM_STEP, Math.floor(chartWidth / TICK_ROOM_STEP) * TICK_ROOM_STEP);
  // A horizontal value axis budgets its ticks from the measured width, in 64px steps capped where five ticks always fit, so a resize inside one step keeps the option.
  const tickRoom = horizontal && !startAlign ? Math.min(TICK_ROOM_CAP, Math.floor(chartWidth / TICK_ROOM_STEP) * TICK_ROOM_STEP) : undefined;
  // A fitted line axis that stops short of 0 carries a break mark (#2725). ECharts picks the nice range, so it is read from the drawn axis.
  const [axisBreak, setAxisBreak] = useState<'bottom' | 'top' | undefined>(undefined);
  const builtOption = useMemo<EChartsCoreOption>(() => {
    // A new chart instance replays the option: the lazy chunk and theme CSS may have settled since the tokens were last resolved.
    // A root `data-theme` change re-resolves them too (#2723).
    void instanceReady; void themeRevision;
    return buildChartOption({
      bounds: boundsProp, boundLabels, rowGroups, statuses, emphasisFocus: p.emphasisFocus, highlightedValues: p.highlightedValues, displayed: plotSeries, reservedSeriesIds, percent, negativeShares, emptyLabels, previousIds, xType, horizontal, categories, categoryOther: plotOther, zoom, brushMode, selection, annotations: drawnAnnotations, noteSpans, noteLevels, timeExtent, chartWidth: optionWidth, tickRoom, referenceMarks, categoryValueMarks: plotCategoryValueMarks, emptyCategoryLabel, unit, lang, stacked, explicitStack, areaFill, valueFormat, itemTooltipText: itemTooltipMode ? liveItemText : undefined, axisApplicability: liveAxisApplicability, rowPitch, rowLabelWidth: horizontalOptions?.rowLabelWidth, activeCategory, startAlign, extremes, valueLabels, totals: plotTotals, totalText, rightAxis: rightAxisOption, yFit, axisBreak, ...(zoomOnly ? {} : { selectedPointKeys }),
      palette: resolveChartPalette(plotSeries),
    });
  }, [boundsProp, boundLabels, rowGroups, statuses, p.emphasisFocus, p.highlightedValues, plotSeries, reservedSeriesIds, percent, negativeShares, emptyLabels, previousIds, xType, horizontal, categories, plotOther, zoom, brushMode, selection, drawnAnnotations, noteSpans, noteLevels, timeExtent, optionWidth, tickRoom, referenceMarks, plotCategoryValueMarks, emptyCategoryLabel, unit, lang, stacked, explicitStack, areaFill, valueFormat, itemTooltipMode, liveItemText, liveAxisApplicability, rowPitch, horizontalOptions?.rowLabelWidth, activeCategory, startAlign, extremes, valueLabels, plotTotals, totalText, rightAxisOption, yFit, axisBreak, selectedPointKeys, zoomOnly, instanceReady, themeRevision]);
  const option = useHeldDrawing(builtOption, declaredPanel !== null, lang);
  useEffect(() => {
    const instance = chart.current;
    if (!yFit || !instance || instance.isDisposed?.()) { setAxisBreak(undefined); return; }
    // ECharts exposes the laid-out axis scale through its runtime model (not in its public TS surface).
    const model = (instance as unknown as { getModel?: () => { getComponent: (name: string, index?: number) => { axis?: { scale?: { getExtent: () => number[] } } } | undefined } }).getModel?.();
    const [min = 0, max = 0] = model?.getComponent('yAxis', 0)?.axis?.scale?.getExtent() ?? [];
    setAxisBreak(min > 0 ? 'bottom' : max < 0 ? 'top' : undefined);
  }, [option, yFit]);

  // Re-arm the brush cursor after each option replacement, and once the instance becomes ready.
  useEffect(() => {
    chart.current?.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: brushMode ? { brushType: horizontal ? 'lineY' : 'lineX', brushMode: 'single' } : { brushType: false } });
  }, [option, brushMode, horizontal, instanceReady]);

  const eventPoint = useCallback((params: PointEvent): ChartPoint | null => {
    if (!params.seriesId) return null;
    const series = displayed.find(s => s.id === params.seriesId);
    if (!series) return null;
    const datum = params.dataIndex !== undefined
      ? series.points[params.dataIndex]
      : undefined;
    const x = datum?.[0] ?? (xType === 'time' && Array.isArray(params.value) ? formatDateTime(new Date(params.value[0] as number)) : params.name ?? '');
    const value = datum ? datum[1] : series.points.find(([label]) => label === x)?.[1];
    if (value === undefined) return null;
    const point = { x, seriesId: series.id, value };
    if (!pointKeys.has(chartPointKey(point)) || isPointSelectable?.(point) === false) return null;
    return point;
  }, [displayed, xType, pointKeys, isPointSelectable]);

  const onEvents = useMemo(() => ({
    brushEnd: (params: { areas?: { coordRange?: [number, number] }[] }, instance: ECharts) => {
      const brushed = params.areas?.[0]?.coordRange;
      instance.dispatchAction({ type: 'brush', areas: [] });
      if (!brushed || outputSuspended || priorResult) return;
      if (xType === 'time') {
        // Same snap as the keyboard path, then clip. A zero-width drag only drops an open confirm.
        const snapped = snapOutward(brushed[0], brushed[1], timeBounds);
        if (!snapped) { rangeActions.snapSelect(null); return; }
        const result = clipToPeriod(snapped, global.from, global.to, compare && canCompare);
        rangeActions.snapSelect(result);
        writeRange(result.range);
        if (!result.range) closeEditor();
      } else {
        const a = realCategories[Math.max(0, Math.round(brushed[0]))]; const b = realCategories[Math.min(realCategories.length - 1, Math.round(brushed[1]))];
        const next = a && b ? { from: a, to: b } : null;
        rangeActions.categorySelect(next);
        if (next) writeRange(next);
      }
    },
    datazoom: (_: unknown, instance: ECharts) => {
      const dz = (instance.getOption() as { dataZoom?: { start: number; end: number }[] }).dataZoom?.[0];
      if (dz) rangeActions.setZoom([dz.start, dz.end]);
    },
    click: (params: PointEvent) => {
      if (brushMode || priorResult) return;
      const point = eventPoint(params);
      if (!point) return;
      if (zoomOnly) return;
      const modifiers = { add: !!(params.event?.event?.metaKey || params.event?.event?.shiftKey) };
      if (!setOutput) choosePoint(point, modifiers);
      if (horizontal && onActiveCategoryChange) {
        setPointerRequest(point.x);
        onActiveCategoryChange(point.x, 'pointer');
      }
      if (setOutput) choosePoint(point, modifiers);
    },
    dblclick: (params: PointEvent) => {
      if (zoomOnly || brushMode || !canDrill) return;
      const point = eventPoint(params);
      if (point) {
        setSelectedPointKey(chartPointKey(point));
        activatePoint(point, { source: 'double-click' });
      }
    },
    contextmenu: (params: PointEvent) => {
      if (brushMode || !hasPointActions) return;
      const point = eventPoint(params);
      if (point) {
        const event = params.event?.event;
        event?.preventDefault?.();
        setSelectedPointKey(chartPointKey(point));
        if (actionsFor(point).length > 0) {
          const { clientX, clientY } = event ?? {};
          const plot = measureMenuPlot();
          const anchor = plot && typeof clientX === 'number' && typeof clientY === 'number'
            ? { kind: 'pointer' as const, left: clientX, top: clientY, plot }
            : undefined;
          openPointMenu(point, pointChart.current, anchor);
        }
      }
    },
  }), [xType, horizontal, onActiveCategoryChange, realCategories, brushMode, zoomOnly, canDrill, activatePoint, hasPointActions, actionsFor, eventPoint, openPointMenu, measureMenuPlot, pointChart, timeBounds, global.from, global.to, compare, canCompare, closeEditor, rangeActions, writeRange, setSelectedPointKey, choosePoint, setOutput, outputSuspended, priorResult]);

  const selectionCounts = selection ? displayed.map(s => {
    const inRange = s.points.filter(([x, y]) => y !== null && (xType === 'time' ? x >= selection.from && x < selection.to : categories.indexOf(x) >= categories.indexOf(selection.from) && categories.indexOf(x) <= categories.indexOf(selection.to)));
    const values = inRange.map(([, y]) => y as number);
    return { s, n: values.length, avg: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null, max: values.length ? Math.max(...values) : null };
  }) : [];

  const allEqualText = m('chartAllValuesEqual');
  /** ` · 최소` / ` · 최대` after a point that is its series' minimum or maximum, for the keyboard picker (colour is never the only cue). */
  function extremeText(point: ChartPoint) {
    const e = extremes?.get(point.seriesId);
    if (equalIds?.has(point.seriesId) && selectedPoint && chartPointKey(point) === chartPointKey(selectedPoint)) return ` · ${allEqualText}`;
    return e?.min.x === point.x ? ` · ${m('chartMin')}` : e?.max.x === point.x ? ` · ${m('chartMax')}` : '';
  }

  function renderLegendSeries(s: ChartSeries, previous: boolean) {
    const kind = horizontal ? 'bar' : s.kind ?? 'line';
    const legendUnit = percent ? SHARE_UNIT : unitOf(s);
    const legendText = legendUnit ? `${s.name} (${legendUnit})` : s.name;
    const standard = chrome === 'standard';
    // eslint-disable-next-line shadcn/no-raw-colors -- CSS variable name for token(), not a class
    const stroke = token(kind === 'bar' && s.color === 'chart-remainder' ? 'border-control' : strokeToken(s.color));
    return <label key={s.id} className={cn(standard && 'min-w-0 max-w-full shrink-0', 'inline-flex cursor-pointer items-center gap-1.5 text-text-secondary', compact ? 'text-tiny' : 'text-xs')}>
      <input type="checkbox" className={cn('size-3.5 accent-accent-primary', standard && 'shrink-0')} checked={visibleIds ? visibleIds.has(s.id) : !hidden.has(s.id)} onChange={() => {
        const next = new Set(p.visibleSeriesIds ?? allSeries.filter(item => !hidden.has(item.id)).map(item => item.id));
        if (next.has(s.id)) next.delete(s.id); else next.add(s.id);
        if (p.visibleSeriesIds === undefined) setHidden(current => { const updated = new Set(current); if (updated.has(s.id)) updated.delete(s.id); else updated.add(s.id); return updated; });
        p.onVisibleSeriesChange?.([...next]);
      }} />
      {kind === 'bar'
        // eslint-disable-next-line shadcn/no-inline-styles -- swatch color is the series token resolved at runtime
        ? <span aria-hidden className={cn('inline-block size-3 border-2', standard && 'shrink-0')} style={{ backgroundColor: token(s.color), borderColor: stroke }} />
        : <svg aria-hidden width="32" height="14" className={standard ? 'shrink-0' : undefined}><line x1="0" y1="7" x2="32" y2="7" stroke={stroke} strokeWidth="2" strokeDasharray={svgDasharray(linePattern(s, previous))} /></svg>}
      {standard ? <ChartLegendLabel name={s.name}>{legendText}</ChartLegendLabel> : legendText}
    </label>;
  }

  function renderPeriodLegendGroup(id: string, title: string, series: ChartSeries[], previous: boolean) {
    if (chrome === 'standard') return <div role="group" aria-labelledby={id} className="contents">
      <strong id={id} className="text-xs font-medium text-text-secondary">{title}</strong>
      {series.map(s => renderLegendSeries(s, previous))}
    </div>;
    if (!usePeriodLegendGrid) return <div role="group" aria-labelledby={id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <strong id={id} className={cn('min-w-20 font-medium text-text-secondary', compact ? 'text-tiny' : 'text-xs')}>{title}</strong>
      {series.map(s => renderLegendSeries(s, previous))}
    </div>;

    return <div role="group" aria-labelledby={id} className="col-span-full grid grid-cols-subgrid items-center gap-x-4">
      <strong id={id} className={cn('col-start-1 min-w-20 font-medium text-text-secondary', compact ? 'text-tiny' : 'text-xs')}>{title}</strong>
      {/* eslint-disable-next-line shadcn/no-inline-styles -- legend column is the per-series index computed at runtime */}
      {series.map((s, index) => <div key={s.id} data-legend-series-id={s.id} style={{ gridColumn: index + 2 }}>{renderLegendSeries(s, previous)}</div>)}
    </div>;
  }

  function exportCsv() {
    const header = [...(rowGroups ? [rowGroups.header] : []), 'x', ...visible.map(columnName), ...(bounds ? [bounds.labels.lower, bounds.labels.upper] : []), ...(statusEnabled ? [m('chartHeaderStatus'), m('chartHeaderReason')] : []), ...(categoryValueMarks ? [categoryValueMarks.label] : [])];
    // The table projection verbatim: numbers stay numbers so the formula guard never prefixes them (#297).
    const body = (rows ?? chartRows()).map(([x, values]) => [...(rowGroups ? [rowGroup(rowGroups, x)] : []), categoryTableLabel(x), ...values.map(v => v ?? emptyLabels?.get(x) ?? ''), ...(bounds ? [bounds.at(x).lower ?? '', bounds.at(x).upper ?? ''] : []), ...(statusEnabled ? [statusParts(x).map(({ name, csvLabel }) => `${name}: ${csvLabel}`).join('\n'), statusParts(x).filter(({ status }) => status.reason).map(({ name, status }) => `${name}: ${status.reason}`).join('\n')] : []), ...(categoryValueMarks ? [categoryValueMarks.byCategory.get(x) ?? ''] : [])]);
    downloadChartCsv({ ...p, unit, context: global }, header, body);
    notify(m(host.inPlatform ? 'chartExportedVisibleCsv' : 'chartExportedVisibleCsvStandalone', { chartId: p.chartId }));
  }

  const oneHour = global.to ? presetWindow(1, timeBounds, global.to) : null;
  const fourHour = global.to ? presetWindow(4, timeBounds, global.to) : null;
  const fallbackRange: Selection | null = xType === 'category' ? (realCategories.length > 0 ? { from: realCategories[0], to: realCategories[realCategories.length - 1] } : null) : timeBounds.length >= 2 ? { from: timeBounds[0], to: timeBounds[timeBounds.length - 1] } : null;
  const isRetainedRange = (next: Selection) => {
    const start = realCategories.indexOf(next.from);
    return start >= 0 && realCategories.indexOf(next.to) >= start;
  };
  // Use the Top N declaration: a series toggle can disable ranking and restore source order (#2742 C7).
  const projectedCategoryAxis = xType === 'category' && (!!rawTopN || hideEmptyCategories);
  const invalidDraft = projectedCategoryAxis && !!rangeDraft && !isRetainedRange(rangeDraft);
  useEffect(() => {
    if (invalidDraft) rangeActions.setDraft(null);
  }, [invalidDraft, rangeActions]);
  const draftSelection = projectedCategoryAxis && selection && !isRetainedRange(selection) ? null : selection;
  const draft = (invalidDraft ? null : rangeDraft) ?? draftSelection ?? fallbackRange;
  const canEditRange = rangeKeyboard && draft !== null;
  useEffect(() => {
    if (!canEditRange) setRangeEditorOpen(false);
  }, [canEditRange]);
  // The controlled value stays as given (the reveal and selection effects read it); only the summary names a row the plot draws.
  const drawnActive = activeCategory != null && realCategories.includes(activeCategory) ? activeCategory : null;
  const annotationAlert = canAnnotate && scopeId !== null && !!editor.query.response && !isAnswered(editor.query.response.outcome);
  const { quiet: quietSummary, show: showSummary, rest: quietRest, focusable: summaryFocusable } = summaryPresentation({
    chrome, summary: p.summary, selection: !!selection,
    preview: !!preview, applyPeriod: !!applyPeriod, note: note !== null, clipNotice: !!clipNotice, annotationAlert,
    annotations: annotations.length, ownAnnotation: annotations.some(a => a.mine), activeRow: drawnActive !== null,
    selectedPoint: !!selectedPoint, pointDetail: !!(rowGroups || statusEnabled || bounds),
    pointExtremes: !!selectedPoint && (!!extremes?.has(selectedPoint.seriesId) || !!equalIds?.has(selectedPoint.seriesId)),
  });
  const revealWithStickyRow = useCallback((element: HTMLElement | null) => {
    if (!element || element.ownerDocument.activeElement !== element) return;
    const row = stickyNextAnalysisRow.current;
    // Reserve room for the sticky row only when it can cover the focused control.
    const rowScroller = row && !row.contains(element)
      ? scrollContainerOf(row) ?? document.scrollingElement ?? document.documentElement
      : null;
    revealFocused(element, {
      bottomInset: container => row && container === rowScroller ? row.getBoundingClientRect().height : 0,
    });
  }, []);
  const focusAndQueueReveal = (element: HTMLElement | null) => {
    if (!element) return;
    element.focus({ preventScroll: true });
    pendingFocusReveal.current = { element };
    // Schedule a commit even when applying the existing Context is a no-op.
    setFocusRevealVersion(version => version + 1);
  };
  useLayoutEffect(() => {
    const pending = pendingFocusReveal.current;
    if (!pending) return;
    // Drop a request whose target left or lost focus: it must never scroll later for an old action.
    if (!pending.element.isConnected || pending.element.ownerDocument.activeElement !== pending.element) { pendingFocusReveal.current = null; return; }
    // A new Context clears the old chart state in an effect, with its own commit. Wait for that one reset only; a further Context change drops it.
    if (fittedContext.current !== contextKey) {
      if (pending.waitsFor !== undefined && pending.waitsFor !== contextKey) pendingFocusReveal.current = null;
      else pending.waitsFor = contextKey;
      return;
    }
    pendingFocusReveal.current = null;
    revealWithStickyRow(pending.element);
  });
  function onRangeEditorFocus(event: Event) {
    event.preventDefault();
    if (!focusRangeForm.current) return;
    focusRangeForm.current = false;
    const start = rangeStart.current;
    start?.focus({ preventScroll: true });
    revealWithStickyRow(start);
  }
  function commitRange(next: Selection) {
    const snapped = snapOutward(toMs(next.from), toMs(next.to), timeBounds);
    if (!snapped) { rangeActions.snapSelect(null); return; }
    const result = clipToPeriod(snapped, global.from, global.to, compare && canCompare && xType === 'time');
    rangeActions.snapSelect(result);
    writeRange(result.range);
    if (!result.range) closeEditor();
  }
  function toggleCompare() {
    const next = !compare;
    if (next && canCompare && xType === 'time' && (selection || preview)) {
      const source = selection ?? preview!;
      const snapped = snapOutward(toMs(source.from), toMs(source.to), timeBounds);
      const result: ClipResult = snapped ? clipToPeriod(snapped, global.from, global.to, true) : { range: null, notice: 'outside' };
      rangeActions.compareClip(result);
      if (selection) writeRange(result.range);
      if (selection && !result.range) closeEditor();
    }
    setCompare(next);
  }
  function chooseStart(next: string) {
    const base = draft;
    if (!base) return;
    if (xType === 'category') { rangeActions.setDraft({ from: next, to: realCategories.indexOf(base.to) >= realCategories.indexOf(next) ? base.to : next }); return; }
    const to = base.to > next ? base.to : timeBounds.find(bound => bound > next) ?? base.to;
    rangeActions.setDraft({ from: next, to });
  }
  function chooseEnd(next: string) {
    const base = draft;
    if (!base) return;
    rangeActions.setDraft({ from: base.from, to: next });
  }

  const categoryValueMarkLegend = plotCategoryValueMarks?.byCategory.size ? <span data-chart-category-mark-legend className={cn('inline-flex items-center gap-1 text-xs text-text-secondary', chrome === 'standard' && 'min-w-0 max-w-full')}>
    <svg aria-hidden width="16" height="16" className={chrome === 'standard' ? 'shrink-0' : undefined}><path d="M8 3 13 8 8 13 3 8Z" fill="currentColor" /></svg>
    {chrome === 'standard' ? <ChartLegendLabel name={plotCategoryValueMarks.label} /> : plotCategoryValueMarks.label}
  </span> : null;
  const minMaxLegend = extremes?.size ? <span className="inline-flex items-center gap-1 text-xs text-text-secondary">
    <svg aria-hidden width="44" height="16" className="shrink-0">
      <path d="M0 8 H20" stroke={token(MIN_MAX_TOKENS.max)} strokeWidth={MIN_MAX_OUTLINE_WIDTH} />
      <path d="M24 8 H44" stroke={token(MIN_MAX_TOKENS.min)} strokeWidth={MIN_MAX_OUTLINE_WIDTH} strokeDasharray={MIN_MAX_DASH.join(' ')} />
    </svg>
    <span>{m('chartMinMaxLegend')}</span>
  </span> : null;
  const frameLegend = (p.legend !== false || categoryValueMarkLegend || minMaxLegend) && <div role="group" aria-label={m('chartLegend')} className={cn('px-4 pt-2', showPeriodGroups ? 'flex flex-col gap-2' : 'flex flex-wrap items-center gap-x-4 gap-y-1')}>
      {p.legend !== false && <>
        {/* eslint-disable-next-line shadcn/no-inline-styles -- legend column count depends on the visible period groups at runtime */}
        {showPeriodGroups ? usePeriodLegendGrid ? <div data-period-legend-grid className="grid items-center gap-x-4 gap-y-2" style={{ gridTemplateColumns: `repeat(${periodLegendColumnCount + 1}, max-content)` }}>
          {renderPeriodLegendGroup(currentPeriodId, t('currentPeriod'), p.series, false)}
          {renderPeriodLegendGroup(previousPeriodId, t('previousPeriod'), p.compareSeries ?? [], true)}
        </div> : <>
          {renderPeriodLegendGroup(currentPeriodId, t('currentPeriod'), p.series, false)}
          {renderPeriodLegendGroup(previousPeriodId, t('previousPeriod'), p.compareSeries ?? [], true)}
        </> : allSeries.map(s => renderLegendSeries(s, false))}
        <ChartBoundsLegend bounds={bounds} />
        <ChartStatusLegend statuses={statusLegend} />
      </>}
      {categoryValueMarkLegend}
      {minMaxLegend}
    </div>;
  const standardLegend = <>{p.legend !== false && <>
      {showPeriodGroups ? <>
        {renderPeriodLegendGroup(currentPeriodId, t('currentPeriod'), p.series, false)}
        {renderPeriodLegendGroup(previousPeriodId, t('previousPeriod'), p.compareSeries ?? [], true)}
      </> : allSeries.map(series => renderLegendSeries(series, false))}
      <ChartBoundsLegend bounds={bounds} singleLine /><ChartStatusLegend statuses={statusLegend} singleLine />
    </>}{categoryValueMarkLegend}{minMaxLegend}
  </>;

  // min-w-0: the plot canvas owns a fixed px width; without it that width becomes the card's min-content and a
  // grid cell can never shrink the card (the ResizeObserver then never sees a smaller width on column switch).
  let fillPlotClass = loweredFill ? FILL_PLOT_BASE_CLASS : FILL_PLOT_CLASS;
  if (rowPitch !== undefined) fillPlotClass = loweredFill ? FILL_PLOT_SCROLL_BASE_CLASS : FILL_PLOT_SCROLL_CLASS;
  // contain-size: the drawn canvas never feeds the card's min-content, so the floor below is the only lower bound (#2869).
  if (chrome === 'standard') fillPlotClass = 'min-h-0 grow basis-0 overflow-hidden contain-size';
  let stackNote = timeStack?.mismatched ? m('chartStackTimeMismatch') : null;
  if (negativeShares) stackNote = m('chartStackNegativeShares');
  const hasChartNotes = !!(totalNote || partialNote || stackNote || mismatchedLines.length > 0);
  const chartNotes = <div data-chart-notes={hasChartNotes ? '' : undefined} className={hasChartNotes ? 'space-y-0.5 px-4 pt-1 text-tiny text-text-secondary' : 'sr-only'}>
    {totalNote && <p>{totalNote}</p>}
    {partialNote && <p>{partialNote}</p>}
    <p aria-live="polite" aria-atomic="true" className={stackNote ? undefined : 'sr-only'}>{stackNote}</p>
    {mismatchedLines.map(line => <p key={line.label}>{m('chartRefLineHiddenUnit', { label: line.label })}</p>)}
  </div>;
  const plotLegendCaption = zoomOnly ? undefined : p.legendCaption;
  const pointActionsDisabled = brushMode || !selectedPoint || noActions;
  const pointMenuContent = <DropdownMenuContent ref={menu.contentRef} align={menuAnchor ? 'start' : 'end'} side={menuAnchor?.kind === 'point' ? 'right' : 'bottom'}
    sideOffset={menuAnchor?.kind === 'pointer' ? 0 : undefined} collisionPadding={menuAnchor ? 8 : undefined} onCloseAutoFocus={menu.onCloseAutoFocus}>
    {menuActions.map(action => <DropdownMenuItem key={action.id} disabled={action.disabled} className="focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring" onSelect={() => {
      if (!pointMenuOpen || !menuPoint) return;
      if (action.keepsFocus) menu.stayOnChart();
      action.onSelect(menuPoint);
    }}>{action.label}</DropdownMenuItem>)}
  </DropdownMenuContent>;
  const anchoredPointMenu = menuAnchor && <DropdownMenu open={pointMenuOpen} onOpenChange={open => { if (!open) closePointMenu(); }}>
    {createPortal(<DropdownMenuTrigger asChild>
      <span className="pointer-events-none fixed left-(--point-menu-left) top-(--point-menu-top) h-(--point-menu-height) w-(--point-menu-width)"
        style={{
          '--point-menu-left': `${menuAnchor.left}px`, '--point-menu-top': `${menuAnchor.top}px`,
          '--point-menu-width': `${menuAnchor.kind === 'point' ? menuAnchor.width : 0}px`,
          '--point-menu-height': `${menuAnchor.kind === 'point' ? menuAnchor.height : 0}px`,
        } as CSSProperties}>
        <span className="sr-only">{m('chartPointActions')}</span>
      </span>
    </DropdownMenuTrigger>, document.body)}
    {pointMenuContent}
  </DropdownMenu>;
  const pointTools = pointControls && <div className="flex flex-wrap items-center gap-1">
          <select aria-label={m('chartSelectPoint')} value={selectedPoint ? chartPointKey(selectedPoint) : ''} disabled={brushMode || !points.length}
            className="max-w-56 rounded-md border border-border-control bg-surface-card px-2 py-1 text-xs" onChange={event => {
              const key = event.target.value;
              setSelectedPointKey(key);
              const picked = points.find(point => chartPointKey(point) === key);
              if (horizontal && picked) onActiveCategoryChange?.(picked.x, 'keyboard');
            }}>
            {!points.length && <option value="">{m('chartNoPoints')}</option>}
            {pointEntries.map(entry => {
              const { key, point, series } = entry;
              return <option key={key} value={key}>{itemPointText(entry) ?? <>
                {labelOf(point.x)} · {series.name} · {point.value === null ? unknownLabel(lang) : fmtOf(series)(point.value)}{point.value !== null ? ` ${unitOf(series)}` : ''}{extremeText(point)}{pointBoundsText(point)}{statusEnabled && resolvedStatus(point) ? ` · ${statusText(resolvedStatus(point))}` : ''}
              </>}</option>;
            })}
          </select>
          <Button type="button" variant="ghost" size="toolbar" disabled={brushMode || !selectedPoint} onClick={() => { if (selectedPoint) choosePoint(selectedPoint, { add: false }); }}>{m('chartSelectOnlyPoint')}</Button>
          <Button type="button" variant="ghost" size="toolbar" disabled={brushMode || !selectedPoint} onClick={() => { if (selectedPoint) choosePoint(selectedPoint, { add: true }); }}>{m(setOutput && selectedPoint && urlSet?.values.includes(selectedPoint.x) ? 'chartRemovePoint' : 'chartAddPoint')}</Button>
          {canDrill && <Button type="button" variant="ghost" size="toolbar" disabled={brushMode || !selectedPoint} onClick={() => { if (selectedPoint && !brushMode) activatePoint(selectedPoint, { reveal: true }); }}>{m('chartActivatePoint')}</Button>}
          {hasPointActions && <DropdownMenu open={!menuAnchor && pointMenuOpen} onOpenChange={open => {
            if (open && selectedPoint && !pointActionsDisabled) openPointMenu(selectedPoint, menu.triggerRef.current);
            else if (!open) closePointMenu();
          }}>
            <DropdownMenuTrigger asChild disabled={pointActionsDisabled}>
              <Button type="button" ref={menu.triggerRef} variant="ghost" size="toolbar">{m('chartPointActions')}</Button>
            </DropdownMenuTrigger>
            {!menuAnchor && pointMenuContent}
          </DropdownMenu>}
          {brushMode && <span className="text-tiny text-text-secondary">{m('chartBrushDisablesPointActions')}</span>}
        </div>;
  let annotateReason: string | undefined;
  if (!host.inPlatform) annotateReason = m('chartAnnotateUnavailable');
  else if (!host.analyticsAllowed) annotateReason = m('chartAnnotateDenied');
  else if (scopeId === null) annotateReason = m('chartAnnotatePickScope');

  const showApplyRange = xType === 'time' || (!p.nextAnalysis && !rangeOutput);
  let applyReason: string | undefined;
  if (xType !== 'time') applyReason = m('chartApplyRangeTimeOnly');
  else if (!host.inPlatform || p.canApplyRange === false) applyReason = m('chartApplyRangeUnavailable');
  else if (!applyPeriod) applyReason = m('chartApplyRangeDenied');

  useLayoutEffect(() => {
    if (!preview) returnFromConfirmation.current = undefined;
    if (p.nextAnalysis && preview) {
      confirmPeriodButton.current?.focus({ preventScroll: true });
      revealWithStickyRow(confirmPeriodButton.current);
    }
  }, [p.nextAnalysis, preview, revealWithStickyRow]);
  const restoreConfirmationFocus = (fallback: HTMLElement | null) => {
    const restore = returnFromConfirmation.current;
    returnFromConfirmation.current = undefined;
    if (!restore?.()) focusAndQueueReveal(fallback);
  };
  const cancelPeriod = () => {
    rangeActions.setPreview(null);
    restoreConfirmationFocus(applyRangeButton.current);
  };
  const confirmPeriod = !priorResult && preview && applyPeriod && xType === 'time' && <div role="group" aria-label={m('chartConfirmRange')}
    onKeyDown={p.nextAnalysis ? event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.stopPropagation();
      cancelPeriod();
    } : undefined} className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-accent-primary bg-surface-card p-2">
    <span className="tabular">{m('chartConfirmGlobalPeriodChange')} <b>{formatWallClock(preview.from)} → {formatWallClock(preview.to)}</b></span>
    {/* The row unmounts on either button; hand keyboard focus back instead of dropping it to body (#297 UX). */}
    <Button ref={confirmPeriodButton} size="toolbar" onClick={() => {
      if (xType !== 'time' || !(compareRangeTimes(preview.from, preview.to) < 0)) return;
      applyPeriod(preview);
      notify(m('chartAppliedGlobalPeriodToast'));
      // Applying the period clears the analysis selection with it, so the chip that opened this row is about to unmount.
      returnFromConfirmation.current = undefined;
      focusAndQueueReveal(brushToggle.current);
    }}>{t('apply')}</Button>
    <Button size="toolbar" variant="secondary" onClick={cancelPeriod}>{t('cancel')}</Button>
  </div>;
  const annotateRange = selection && showAnnotate && <>
    <Button type="button" size="toolbar" disabled={!!annotateReason} aria-describedby={annotateReason ? rangeAnnotateReasonId : undefined} onClick={editor.openEditor}>{m('chartAnnotateRange')}</Button>
    {annotateReason && <span id={rangeAnnotateReasonId} className="text-text-secondary">{annotateReason}</span>}
  </>;
  const applyRangeAction: DirectNextAnalysisAction | null = !priorResult && selection && showApplyRange ? {
    id: 'apply-range',
    label: m(p.nextAnalysis ? 'chartApplySelection' : 'chartApplyRange'),
    reason: applyReason,
    claimsFocus: true,
    onSelect: returnFocus => {
      returnFromConfirmation.current = returnFocus;
      rangeActions.setPreview(selection);
    },
  } : null;
  const applyRange = applyRangeAction && <NextAnalysisActionButton action={applyRangeAction} buttonRef={applyRangeButton} />;
  const selectionActions = priorResult ? undefined : p.selectionActions;
  const plainSelectionActions = selection && selectionActions && typeof selectionActions !== 'function'
    ? selectionActions.map(item => ({ id: `selection:${item.id}`, label: item.label, reason: item.disabledReason, onSelect: () => item.onSelect(selection) }))
    : [];
  const extraSelectionActions = selection && typeof selectionActions === 'function'
    ? selectionActions(selection)
    : plainSelectionActions.map(item => <NextAnalysisActionButton key={item.id} action={item} />);
  const clearSelection = <Button size="toolbar" variant="ghost" disabled={priorResult} onClick={() => {
    if (p.nextAnalysis && !selection) {
      focusAndQueueReveal(pointChart.current);
    } else focusAndQueueReveal(brushToggle.current);
    rangeActions.clear();
    setRangeEditorOpen(false);
    writeRange(null);
    if (p.nextAnalysis) {
      selectSet?.(null);
      setSelectedPointKeys([]);
    }
  }}>{t('clear')}</Button>;

  const quickRanges = showKeyboard && <div role="group" aria-label={m('chartQuickRange')} className="flex items-center gap-1">
    {oneHour && <Button type="button" variant="ghost" size="toolbar" disabled={priorResult} onClick={() => commitRange(oneHour)}>{m('chartRange1h')}</Button>}
    {fourHour && <Button type="button" variant="ghost" size="toolbar" disabled={priorResult} onClick={() => commitRange(fourHour)}>{m('chartRange4h')}</Button>}
    <Button type="button" variant="ghost" size="toolbar" disabled={priorResult} onClick={() => commitRange({ from: timeBounds[0], to: timeBounds[timeBounds.length - 1] })}>{t('all')}</Button>
  </div>;
  const localStateNote = m(nextAnalysis ? 'chartNextAnalysisNote' : 'chartLocalStateNote');
  const equipmentSet = urlSet && (!selection || xType !== 'time') && host.outputDimension === EQUIPMENT_SELECTION_DIMENSION ? urlSet.values : null;
  let equipmentReason = host.applyEquipment ? undefined : m('chartApplyRangeDenied');
  if (nextAnalysis && equipmentSet) {
    try { normalizeSet([...equipmentSet], 'selectedEquipmentIds'); }
    catch (error) {
      if (!(error instanceof ContractError) || error.code !== 'invalid_id') throw error;
      equipmentReason = m('chartInvalidEquipmentSelection');
    }
  }
  const nextSelectionCount = urlSet?.values.length ?? (p.nextAnalysisPointDrill ? chosenPoints.length : 0);
  const equipmentAction: DirectNextAnalysisAction | null = equipmentSet ? {
    id: 'apply-equipment',
    label: m('chartApplySelection'),
    reason: equipmentReason,
    onSelect: fromChip => {
      if (!fromChip) focusAndQueueReveal(pointChart.current);
      host.applyEquipment?.(equipmentSet);
    },
  } : null;
  const rowsDeclaration = p.nextAnalysisRows;
  const rowsSelection = urlSet ?? (selection && { shape: 'range' as const, from: selection.from, to: selection.to });
  const rowsOrigin = usePlatformOptional();
  const rowsVisible = useContext(WorkspacePanelVisibleContext);
  const rowsKey = rowsOrigin && rowsVisible && nextAnalysis && !outputSuspended && rowsDeclaration?.endpoint.requiresScope && rowsSelection
    ? JSON.stringify([p.chartId, rowsOrigin.pathname, host.contextKey, output, rowsDeclaration.endpoint.id]) : null;
  const [rowsOpen, setRowsOpen] = useState<{
    key: string; session: MenuPlatform['session']; adapter: MenuPlatform['adapter']; returnFocus?: () => boolean;
  } | null>(null);
  const rowsButton = useRef<HTMLButtonElement>(null);
  const rowsOwnerChanged = rowsOpen !== null && (rowsOpen.key !== rowsKey || rowsOpen.session !== rowsOrigin?.session || rowsOpen.adapter !== rowsOrigin?.adapter);
  if (rowsOwnerChanged) setRowsOpen(null);
  const rowsAction: DirectNextAnalysisAction | null = rowsKey && rowsOrigin ? {
    id: 'source-rows', label: m('chartSourceRows'), claimsFocus: true,
    onSelect: returnFocus => setRowsOpen({ key: rowsKey, session: rowsOrigin.session, adapter: rowsOrigin.adapter, returnFocus }),
  } : null;
  const formatRowsRange = xType === 'time' ? fmt : labelOf;
  const renderNextAnalysisRow = (items: ReactNode) => {
    const sticky = panel && nextAnalysisTarget === undefined;
    const row = <div ref={sticky ? stickyNextAnalysisRow : undefined} className={cn('mt-auto shrink-0 border-t border-border-subtle bg-surface-card px-2 py-1', sticky && 'sticky bottom-0')}>
      <div role="group" aria-label={m('chartNextAnalysis')} className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold">{m('chartNextAnalysis')}</span>
        {items}
        {rowsAction && <NextAnalysisActionButton action={rowsAction} buttonRef={rowsButton} quiet />}
        {annotateRange}{extraSelectionActions}{applyRange}
        {equipmentAction && <NextAnalysisActionButton action={equipmentAction} announceReason />}
        {nextSelectionCount > 0 && <span aria-live="polite" className="tabular text-text-secondary">{m('chartSetCount', { count: nextSelectionCount })}</span>}
        {urlSet?.values.length === ANALYSIS_SELECTION_MAX_VALUES && <span role="status" className="text-text-secondary">{m('chartSetLimit', { limit: ANALYSIS_SELECTION_MAX_VALUES })}</span>}
        {clearSelection}
      </div>
      {confirmPeriod}
    </div>;
    if (nextAnalysisTarget === undefined) return row;
    return nextAnalysisTarget ? createPortal(row, nextAnalysisTarget) : confirmPeriod;
  };
  const rangeForm = draft && <div role="group" aria-label={m('chartRangeByStartEnd')} className="mb-2 flex flex-wrap items-center gap-2">
    <span className="text-text-secondary">{m('chartStart')}</span>
    <Select value={draft.from} onValueChange={chooseStart}>
      <SelectTrigger ref={rangeStart} aria-label={m('chartRangeStart')} className="h-8 w-44 border-border-control">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {(xType === 'category' ? realCategories : withBound(timeBounds.slice(0, -1), draft.from)).map(value => <SelectItem key={value} value={value}>{xType === 'category' ? labelOf(value) : fmt(value)}</SelectItem>)}
      </SelectContent>
    </Select>
    <span className="text-text-secondary">{m('chartEnd')}</span>
    <Select value={draft.to} onValueChange={chooseEnd}>
      <SelectTrigger aria-label={m('chartRangeEnd')} className="h-8 w-44 border-border-control">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {(xType === 'category' ? realCategories.slice(realCategories.indexOf(draft.from)) : withBound(timeBounds.filter(bound => bound > draft.from), draft.to)).map(value => <SelectItem key={value} value={value}>{xType === 'category' ? labelOf(value) : fmt(value)}</SelectItem>)}
      </SelectContent>
    </Select>
    <Button size="toolbar" onClick={() => {
      if (rangeOutput) focusAndQueueReveal(brushToggle.current);
      setRangeEditorOpen(false);
      if (xType === 'time') commitRange(draft);
      else if (!projectedCategoryAxis || isRetainedRange(draft)) { rangeActions.categorySelect(draft); writeRange(draft); }
    }}>{m('chartSelect')}</Button>
  </div>;
  const brushButton = <Button type="button" ref={brushToggle} variant={chartToolVariant(compactTools, brushMode)} size={toolbarButtonSize} aria-pressed={brushMode} aria-label={m('chartBrush')} disabled={startAlign || priorResult} title={m(startAlign ? 'chartBrushStartAlignDisabled' : 'chartBrush')}
    aria-haspopup={canEditRange ? 'dialog' : undefined} aria-expanded={canEditRange ? rangeEditorOpen : undefined}
    onClick={event => {
      event.preventDefault(); // This trigger coordinates the editor with the Brush toggle.
      const keyboard = event.detail === 0;
      // Keyboard and pointer toggle alike (#3141): a press while on turns Brush off and closes the editor; the selection stays.
      if (canEditRange) {
        const open = !brushMode;
        focusRangeForm.current = keyboard && open;
        setRangeEditorOpen(open);
      }
      rangeActions.toggleBrush();
    }}><BrushIcon className="size-3.5" aria-hidden />{!compactTools && <span className="t-chart-tool">{m('chartBrush')}</span>}</Button>;
  const gestureHint = useChartGestureHint({
    point: !zoomOnly && canSelectPoint,
    drill: !zoomOnly && canDrill && canSelectPoint,
    range: !zoomOnly && !priorResult && !startAlign && !outputSuspended && displayed.some(item => item.points.length > 1),
    brushing: brushMode,
  });
  const inlineHeading = zoomOnly ? <div className="min-w-0">
    <h3 id={titleId} className="t-card-title">{p.title}</h3>
    {p.legendCaption != null && <div className="t-caption">{p.legendCaption}</div>}
  </div> : <ChartHeading titleId={titleId} title={p.title} description={p.description} gestureHint={gestureHint} descriptionId={gestureDescriptionId} metricVersion={p.metricVersion}
    compact={compact || compactChrome} hideTitle={(compactChrome || queryPanel !== null) && !p.headingInToolbar} />;
  const lockDockRange = docked && declaredPanel !== null && priorResult;
  const rangeLockReason = lockDockRange ? m('chartPreviousRangeLocked') : undefined;
  const rangeLockNote = rangeLockReason ? <span id={rangeLockReasonId} className="sr-only">{rangeLockReason}</span> : null;
  const toolbar = <ChartInteractionToolbar compact={compactTools} reserveCorner={!docked && analysisSection !== null}
    dockToolsRevealed={dockPaneEngaged}
    dockLayoutActions={docked ? dockLayoutActions : undefined}
    dockMaximize={docked ? <div ref={setDockMaximize} className="flex empty:hidden" /> : undefined}
    toolsReveal={!docked && chrome === 'standard' && !p.toolbarStart && !p.headingInToolbar ? p.toolsReveal : undefined}
    heading={docked ? null : inlineHeading}
    // The slot stays mounted (a keep-previous refresh must not redraw the frame) and turns inert on a prior result: its actions act on the result.
    // The strip owns `inert`, so the slot's controls stay its direct flex items (#3312).
    start={p.toolbarStart} startInert={priorResult}
    zoom={zoomOnly ? <>
      <InfoTip label={m('laneHowToInteract')}>{(docked ? undefined : p.description) ?? (rowPitch === undefined ? m('chartZoomTitle') : localStateNote)}</InfoTip>
      {rowPitch === undefined && <>
        <ChartZoomButton label={m('laneZoomIn')} icon={ZoomIn} onClick={rangeActions.zoomIn} disabled={lockDockRange} reason={rangeLockReason} reasonId={rangeLockReasonId} />
        <ChartZoomButton label={m('laneZoomOut')} icon={ZoomOut} onClick={rangeActions.zoomOut} disabled={lockDockRange} reason={rangeLockReason} reasonId={rangeLockReasonId} />
      </>}
    </> : rowPitch === undefined && <>
      <Button type="button" ref={zoomInButton} variant={chartToolVariant(compactTools)} size={toolbarButtonSize} aria-label={m('chartZoom')} title={rangeLockReason ?? m('chartZoomTitle')} aria-describedby={rangeLockReason ? rangeLockReasonId : undefined} disabled={lockDockRange} onClick={rangeActions.zoomIn}><ZoomIn className="size-3.5" aria-hidden />{!compactTools && <span className="t-chart-tool">{m('chartZoom')}</span>}</Button>
      {isZoomed && <>
        <Button type="button" variant={chartToolVariant(compactTools)} size={toolbarButtonSize} aria-label={m('chartZoomOut')} title={rangeLockReason ?? m('chartZoomOut')} aria-describedby={rangeLockReason ? rangeLockReasonId : undefined} disabled={lockDockRange} onClick={() => { if (zoomsBackToFull) zoomInButton.current?.focus(); rangeActions.zoomOut(); }}><ZoomOut className="size-3.5" aria-hidden />{!compactTools && <span className="t-chart-tool">{m('chartZoomOut')}</span>}</Button>
        <Button type="button" variant={chartToolVariant(compactTools)} size={toolbarButtonSize} aria-label={m('chartPanLeft')} title={rangeLockReason ?? m('chartPanLeft')} aria-describedby={rangeLockReason ? rangeLockReasonId : undefined} disabled={lockDockRange || zoom[0] <= 0} onClick={() => rangeActions.pan(-1)}><ArrowLeft className="size-3.5" aria-hidden />{!compactTools && <span className="t-chart-tool">{m('chartPanLeft')}</span>}</Button>
        <Button type="button" variant={chartToolVariant(compactTools)} size={toolbarButtonSize} aria-label={m('chartPanRight')} title={rangeLockReason ?? m('chartPanRight')} aria-describedby={rangeLockReason ? rangeLockReasonId : undefined} disabled={lockDockRange || zoom[1] >= 100} onClick={() => rangeActions.pan(1)}><ArrowRight className="size-3.5" aria-hidden />{!compactTools && <span className="t-chart-tool">{m('chartPanRight')}</span>}</Button>
      </>}
    </>}
    brush={!zoomOnly && !outputSuspended && <Popover open={canEditRange && rangeEditorOpen} onOpenChange={setRangeEditorOpen}>
      <PopoverTrigger asChild>{brushButton}</PopoverTrigger>
      {canEditRange && <PopoverContent align="start" aria-label={m('chartRangeByStartEnd')} className="w-max max-w-full"
        onOpenAutoFocus={onRangeEditorFocus} onCloseAutoFocus={event => {
          // The range action can move focus to a chip or another control before the overlay unmounts.
          if (document.activeElement && document.activeElement !== document.body) event.preventDefault();
        }}>
        {rangeForm}
        {quickRanges}
        {brushMode && <p className="mt-2 text-xs text-text-secondary">{m('chartBrushHint')}</p>}
      </PopoverContent>}
    </Popover>}
    reset={zoomOnly ? <>
      <ChartZoomButton label={m('laneZoomReset')} icon={RotateCcw} onClick={resetLocal} disabled={lockDockRange} reason={rangeLockReason} reasonId={rangeLockReasonId} />
      {rangeLockNote}
    </> : <>
      <Button type="button" variant={chartToolVariant(compactTools)} size={toolbarButtonSize} aria-label={m('chartReset')} title={rangeLockReason ?? m('chartReset')} aria-describedby={rangeLockReason ? rangeLockReasonId : undefined} disabled={priorResult || lockDockRange} onClick={resetLocal}><RotateCcw className="size-3.5" aria-hidden />{!compactTools && <span className="t-chart-tool">{m('chartReset')}</span>}</Button>
      {rangeLockNote}
    </>}
    compare={canCompare && <Button type="button" variant={chartToolVariant(compactTools, compare)} size={toolbarButtonSize} aria-label={m('chartCompare')} title={m('chartCompare')} aria-pressed={compare} disabled={priorResult} onClick={toggleCompare}><GitCompare className="size-3.5" aria-hidden />{!compactTools && <span className="t-chart-tool">{m('chartCompare')}</span>}</Button>}
    annotate={showAnnotate && <Button type="button" ref={annotateButton} variant={chartToolVariant(compactTools)} size={toolbarButtonSize} aria-label={m('chartAnnotate')} aria-describedby={annotateReason ? annotateReasonId : undefined} disabled={!selection || !!annotateReason}
      title={annotateReason ?? (selection ? m('chartAnnotate') : m('chartAnnotateBrushFirst'))} onClick={editor.openEditor}><MessageSquarePlus className="size-3.5" aria-hidden />{!compactTools && <span className="t-chart-tool">{m('chartAnnotate')}</span>}</Button>}
    table={zoomOnly && !docked ? undefined : { shown: showTable, toggle: () => setShowTable(open => !open) }}
    exportCsv={canExport ? exportCsv : undefined}
    exportDisabled={priorResult}
    exportTools={canExport && <>
      {p.imageCopy && <ChartImageCopyButton standalone={p.exportActions} onOutcome={host.notify} fileName={`${safeFileName(p.chartId)}.png`} capture={() => echartImageBlob(chart.current)} />}
      {p.imagePrint && <ChartImagePrintButton standalone={p.exportActions} onOutcome={host.notify} title={() => document.getElementById(titleId)?.textContent ?? ''} capture={() => echartImageBlob(chart.current)} />}
    </>}
    secondary={(!zoomOnly || docked) && <>
      {pointToolsInMore && !priorResult && pointTools}{!priorResult && p.extraActions}
      {chrome === 'minimal' && frameLegend}
      <p className="border-t border-border-subtle pt-2 text-text-secondary">{localStateNote}</p>
    </>} secondaryOpen={panelToolsOpen} onSecondaryOpenChange={setPanelToolsOpen} />;
  const basisChoices = basisActivation && basisDrill?.choices(basisActivation.value);
  const rememberedBasis = basisActivation && basisDrill?.current(basisActivation.value);
  return <section role="region" aria-labelledby={titleId} data-analysis-chart={analysisSection ? '' : undefined} className={cn(compactChrome && 'group/chart', 'relative flex min-w-0 flex-col rounded-lg border border-border-subtle bg-surface-card elevation-panel', size === 'fill' && (chrome === 'standard' ? 'h-full min-h-min' : FILL_CARD_CLASS), (docked || (compactEmbedded && !zoomOnly)) && 'rounded-none border-0 shadow-none')}>
    <AnalysisChartPart enabled={analysisSection !== null}>
      {dockHead?.toolbar ? <>
        <h2 id={titleId} className="sr-only">{p.title}</h2>
        {zoomOnly && p.legendCaption != null && <p className="t-caption px-2">{p.legendCaption}</p>}
        {(p.description || gestureHint) && dockHead.description && createPortal(
          <InfoTip label={m('chartDescription')} descriptionId={gestureDescriptionId}>{chartDescriptionContent(p.description, gestureHint)}</InfoTip>, dockHead.description,
        )}
        {createPortal(<DockChartToolbarWidth.Provider value={stripWidth ?? null}>{toolbar}</DockChartToolbarWidth.Provider>, dockHead.toolbar)}
      </> : toolbar}
      {showAnnotate && annotateReason && <p id={annotateReasonId} className="px-2 py-0.5 text-xs text-text-secondary">{annotateReason}</p>}
      {!pointToolsInMore && pointTools && <div className="px-4 pt-1">{pointTools}</div>}
      {anchoredPointMenu}
      {chrome === 'full' && frameLegend}
      {chartNotes}
    </AnalysisChartPart>
    <AnalysisChartPart enabled={analysisSection !== null} body bounded={chrome === 'standard' && size === 'fill'}>
    {allSeries.length > 0 && visible.length === 0 && <>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <p role="status" className="text-text-secondary">{m('chartAllSeriesOff')}</p>
        <Button ref={showAllButton} type="button" variant="secondary" size="toolbar" onClick={showAllSeries}><Eye className="size-3.5" aria-hidden />{m('chartShowAll')}</Button>
      </div>
    </>}
    <ChartLegendLayout enabled={chrome === 'standard' && (p.legend !== false || plotLegendCaption != null || categoryValueMarkLegend !== null || minMaxLegend !== null)} keys={p.legend !== false} fill={size === 'fill'} floor={size === 'fill'} placement={p.legendPlacement} legend={standardLegend} caption={plotLegendCaption}>
    <div ref={node => { pointChart.current = node; fill.ref(node); wheelPassThrough(node); }} className={cn('px-2', docked && 'pt-2', basisDrill && 'relative', size === 'fill' && fillPlotClass, rowPitch !== undefined && 'overflow-y-auto scrollbar-panel')}
      // eslint-disable-next-line shadcn/no-inline-styles -- the scroll window is the given height at runtime
      style={rowPitch !== undefined && size !== 'fill' ? { maxHeight: viewportHeight } : size === 'fill' && chrome === 'standard' ? { minHeight: fillFloor } : size === 'fill' && loweredFill ? { minHeight: fillMin } : undefined} role={plotPointControls ? 'group' : undefined} aria-label={plotPointControls ? m('chartPointsGroup') : undefined} tabIndex={plotPointControls && !priorResult ? 0 : -1}
      aria-describedby={gestureHint ? gestureDescriptionId : undefined}
      onContextMenu={event => { if (hasPointActions) event.preventDefault(); }}
      onKeyDown={event => {
        if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && hasPointActions) {
          event.preventDefault();
          if (!brushMode && selectedPoint && !noActions) {
            const anchor = measureBasis(selectedPoint.seriesId, menuPointIndex(selectedPoint), { viewport: true });
            openPointMenu(selectedPoint, pointChart.current, anchor && { kind: 'point', ...anchor });
          }
        }
        if (event.key === 'Enter' && canDrill && selectedPoint && !brushMode) {
          event.preventDefault();
          activatePoint(selectedPoint, { reveal: true });
        }
      }}><EChart option={option} height={height} onEvents={onEvents} onReady={c => { chart.current = c; setChartWidth(c.getWidth()); setInstanceReady(v => v + 1); }} onResize={setChartWidth}
      ariaLabel={`${typeof p.title === 'string' ? p.title : p.chartId}: ${visible.map(s => s.name).join(', ')}`} />
      {basisDrill && basisChoices && <ChartDrillBasisMenu anchor={basisActivation?.anchor} choices={basisChoices}
        current={basisChoices.some(choice => choice.id === rememberedBasis) ? rememberedBasis ?? undefined : undefined}
        onClose={() => setBasisActivation(null)} onCancel={() => pointChart.current?.focus({ preventScroll: true })}
        onPick={basis => {
          const mark = resolveBasisMark();
          if (basisActivation && mark && measureBasis(mark.seriesId, mark.index)) basisDrill.enter(basisActivation.value, basis);
          else setBasisActivation(null);
        }} />}
    </div>

    </ChartLegendLayout>
    {hideEmptyCategories && <p role="status" className={hiddenCategories ? 'px-2 py-0.5 text-xs text-text-secondary' : 'sr-only'}>
      {hiddenCategories && m(hiddenCategories.size === 1 ? 'chartEmptyRowHidden' : 'chartEmptyRowsHidden', { count: formatNumber(hiddenCategories.size, lang) })}
    </p>}
    {!selection && chosenPoints.length > 0 && <p aria-live="polite" className="px-2 py-0.5 text-xs text-text-secondary break-keep">
      {chosenPoints.map(entry => {
        const { point, series } = entry;
        const itemText = itemPointText(entry);
        if (itemText) return itemText;
        const value = point.value === null ? unknownLabel(lang) : `${fmtOf(series)(point.value)} ${unitOf(series)}`.trim();
        return `${labelOf(point.x)} · ${series.name} · ${value}`;
      }).join(' / ')}
    </p>}

    {rows && <div className="mx-4 mb-2 max-h-56 overflow-auto rounded-md border border-border-subtle">
      <table aria-labelledby={titleId} className="t-body w-full tabular">
        <thead className="sticky top-0 bg-surface-sunken"><tr>{rowGroups && <th className="t-table-header px-3 py-1.5 text-left text-text-secondary">{rowGroups.header}</th>}<th className="t-table-header px-3 py-1.5 text-left text-text-secondary">{xType === 'time' ? m('chartAxisTime') : m('chartAxisCategory')}</th>{visible.map(s => <th key={s.id} className="t-table-header px-3 py-1.5 text-right text-text-secondary">{columnName(s)}</th>)}{totals && totals.size > 0 && <th className="t-table-header px-3 py-1.5 text-right text-text-secondary">{totalName}</th>}{bounds && [bounds.labels.lower, bounds.labels.upper].map((label, index) => <th key={`bound-${index}`} className="t-table-header px-3 py-1.5 text-right text-text-secondary">{label}</th>)}{statusEnabled && <th className="t-table-header px-3 py-1.5 text-left text-text-secondary">{m('chartHeaderStatus')}</th>}
          {categoryValueMarks && <th scope="col" className="t-table-header px-3 py-1.5 text-right text-text-secondary">{categoryValueMarks.label}</th>}
        </tr></thead>
        <tbody>{rows.map(([x, values]) => <tr key={x} className="border-t border-border-subtle">
          <>{rowGroups && <td className="px-3 py-1">{rowGroup(rowGroups, x)}</td>}<td className="px-3 py-1">{xType === 'time' ? fmt(x) : categoryTableLabel(x)}</td></>
          {values.map((v, i) => <td key={visible[i].id} className="px-3 py-1 text-right">{typeof v === 'number' ? tableFormat(visible[i])(v) : v ?? emptyLabels?.get(x) ?? '—'}</td>)}
          {totals && totals.size > 0 && <td className="px-3 py-1 text-right">{(() => { const t = totals.get(x); return t ? (t.partial ? `≥ ${format(t.value)} (${missingText(t.missing)})` : format(t.value)) : '—'; })()}</td>}
          {bounds && [bounds.at(x).lower, bounds.at(x).upper].map((value, index) => <td key={`bound-${index}`} className="px-3 py-1 text-right">{value === undefined ? '' : format(value)}</td>)}
          {statusEnabled && <td className="px-3 py-1">{statusParts(x).map(({ id, name, status }) => <div key={id}>{name}: {statusText(status)}</div>)}</td>}
          {categoryValueMarks && <td className="px-3 py-1 text-right">{formatMark(categoryValueMarks.byCategory.get(x))}</td>}
        </tr>)}</tbody>
      </table>
    </div>}

    {canExport && !host.inPlatform && <span role="status" className={host.status ? 'px-2 text-xs text-text-muted' : 'sr-only'}>{host.status}</span>}
    {showSummary && <section tabIndex={summaryFocusable ? 0 : undefined} aria-label={m('chartSelectionSummaryRegion')} aria-live="polite" className={cn(
      !quietSummary && (compactChrome ? 'shrink-0 overflow-y-auto px-2 text-xs' : 'mx-4 mb-3 shrink-0 rounded-md bg-surface-sunken px-3 text-xs'),
      quietSummary && (quietRest ? 'sr-only' : 'mx-2 mb-1 shrink-0 overflow-y-auto px-2 text-xs'),
      compactChrome && note === null && !preview && 'max-h-16',
      'break-keep',
    )}>
      {drawnActive !== null && <p className={quietSummary ? 'sr-only' : 'mb-1 font-semibold'}>{m('chartActiveRow')}: {labelOf(drawnActive)}</p>}
      {(rowGroups || statusEnabled) && selectedPoint && <p className={quietSummary ? 'sr-only' : 'mb-1'}>{labelOf(selectedPoint.x)} · {allSeries.find(s => s.id === selectedPoint.seriesId)?.name}{resolvedStatus(selectedPoint) ? `: ${statusText(resolvedStatus(selectedPoint))}` : ''}</p>}
      {bounds && selectedPoint && !previousIds.has(selectedPoint.seriesId) && boundText(bounds, selectedPoint.x, format) && <p className={quietSummary ? 'sr-only' : 'mb-1'}>{m('chartCurrentBounds', { bounds: boundText(bounds, selectedPoint.x, format) })}</p>}
      {selectedSeries && equalIds?.has(selectedSeries.id) && <p className="mb-1 tabular">{selectedSeries.name}: {allEqualText}</p>}
      {selectedSeries && selectedExtremes && <p className="mb-1 tabular">
        {selectedSeries.name}: {m('chartMin')} {selectedExtremes.min.x} {fmtOf(selectedSeries)(selectedExtremes.min.value)} · {m('chartMax')} {selectedExtremes.max.x} {fmtOf(selectedSeries)(selectedExtremes.max.value)} {unitOf(selectedSeries)}
      </p>}
      {selection && <div data-reveal-x className="flex items-start gap-2 py-0.5">
        {/* Range and per-series stats wrap inside this column (stats move to a second line) so the actions keep their place and the row never scrolls sideways. */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 py-1">
          <span className="whitespace-nowrap font-semibold tabular">{t('selectedRange')}: {xType === 'time' ? `${fmt(selection.from)} – ${fmt(selection.to)}` : `${labelOf(selection.from)} – ${labelOf(selection.to)}`}</span>
          {selectionCounts.map(c => <span key={c.s.id} className="whitespace-nowrap tabular text-text-secondary">{c.s.name}: n={c.n}{c.avg !== null && ` · avg ${fmtOf(c.s)(c.avg)} · max ${fmtOf(c.s)(c.max!)}`} {unitOf(c.s)}</span>)}
          {selectionCounts.length > 0 && selectionCounts.every(c => c.n === 0) && <span className="text-text-secondary">{m('chartNoValuesInRange')}</span>}
        </div>
        {!p.nextAnalysis && <div className="ms-auto flex shrink-0 items-center gap-1 whitespace-nowrap">
          {!rangeEditorOpen && quickRanges}{annotateRange}{applyRange}{extraSelectionActions}{clearSelection}
        </div>}
      </div>}
      {clipNotice && <p className="mt-1 text-text-secondary">{m(clipNotice === 'partial' ? 'chartCutPreviousPeriod' : 'chartOnlyPreviousPeriod')}</p>}
      {!p.nextAnalysis && confirmPeriod}
      {canAnnotate && note !== null && selection && <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); void editor.saveNote(selection); }}>
        <input autoFocus aria-label={m('chartAnnotationLabel')} value={note} onChange={e => editor.setNote(e.target.value)} placeholder={m('chartAnnotationPlaceholder')} className="h-7 min-w-64 flex-1 rounded-md border border-border-control bg-surface-card px-2" />
        <Button size="toolbar" type="submit" disabled={editor.saving}>{m('chartSave')}</Button>
        <Button size="toolbar" type="button" variant="ghost" onClick={closeEditor}>{t('cancel')}</Button>
      </form>}
      {annotationAlert && <p role="alert" className="mt-2 flex items-center gap-2 border-t border-border-subtle pt-1.5 text-tiny text-text-secondary">
        {m('chartAnnotationsLoadError')}
        <Button size="toolbar" variant="ghost" onClick={editor.refetch}>{t('retry')}</Button>
      </p>}
      {omittedAnnotations > 0 && <p className="mt-2 text-tiny text-text-secondary">{m('chartAnnotationsOmitted', { count: omittedAnnotations })}</p>}
      {annotations.length > 0 && <ul className="mt-2 space-y-0.5 border-t border-border-subtle pt-1.5 text-tiny text-text-secondary">
        {annotations.map(a => <li key={a.id} className="tabular flex flex-wrap items-center gap-x-1"><span className="mr-1 inline-block size-2 rounded-xs bg-chart-series-3/60 align-middle" aria-hidden />{xType === 'time' && wallClockEpochMs(a.from) !== null && wallClockEpochMs(a.to) !== null ? `${a.from.replace('T', ' ').slice(0, 16)}–${a.to.replace('T', ' ').slice(0, 16)}` : `${a.from}–${a.to}`}: {a.text}
          {!priorResult && a.mine && (editor.pendingDelete === a.id
            ? <div role="group" aria-label={m('chartAnnotationDeleteConfirmGroup', { text: a.text })} className="ml-2 inline-flex items-center gap-1" onFocus={() => { editor.focusOnConfirm.current = true; }} onBlur={e => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              // Removing the focused button also fires focusout (relatedTarget null, activeElement body) while the row is still attached; judge after the commit: a row that is gone keeps ownership.
              const group = e.currentTarget;
              releaseFocusLater(group, () => { editor.focusOnConfirm.current = false; });
            }}>
              <span>{m('chartAnnotationDeletePrompt')}</span>
              <Button size="toolbar" variant="destructive" autoFocus aria-disabled={editor.deleting} onClick={() => void editor.deleteNote(a.id)}>{m('chartAnnotationDeleteConfirm')}</Button>
              <Button size="toolbar" variant="ghost" aria-disabled={editor.deleting} onClick={() => editor.cancelConfirm(a.id)}>{t('cancel')}</Button>
            </div>
            : <Button ref={el => { if (el) editor.deleteButtons.current.set(a.id, el); else editor.deleteButtons.current.delete(a.id); }} size="toolbar" variant="ghost" className="ml-2" aria-label={m('chartAnnotationDeleteLabel', { text: a.text })} onClick={() => editor.startDelete(a.id)}>{m('chartDelete')}</Button>)}
        </li>)}
      </ul>}
    </section>}

    <ChartTrustFooter trust={p.trust} metricVersion={docked ? p.metricVersion : undefined} singleLine={docked} />
    </AnalysisChartPart>
    {!priorResult && nextAnalysis && !outputSuspended && (selection || urlSet || selectedPointKeys.length > 0) &&
      <NextAnalysisItems chartId={p.chartId} output={output} selection={selectionOutput.selection}
        pointDrill={!setOutput && !selection && chosenPoints.length > 0 && p.nextAnalysisPointDrill ? {
          level: p.nextAnalysisPointDrill.level,
          value: chosenPoints.length === 1 ? p.nextAnalysisPointDrill.value(chosenPoints[0]!.point) : null,
        } : undefined}
        localActions={[rowsAction, ...plainSelectionActions, applyRangeAction, equipmentAction].filter(action => action !== null)}
        renderRow={renderNextAnalysisRow} />}
    {!priorResult && rowsOpen && !rowsOwnerChanged && rowsDeclaration && rowsSelection &&
      <NextAnalysisRowsDrawer chartId={p.chartId} declaration={rowsDeclaration} selection={rowsSelection} formatRange={formatRowsRange}
        returnFocus={rowsOpen.returnFocus} returnFocusRef={rowsButton} onClose={() => setRowsOpen(null)} />}
  </section>;
}
