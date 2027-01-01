import { DockChartPaneEngaged, DockChartToolbarWidth, useDockChartHead } from '../dock/DockChartHead';
import { useChartGestureHint, ChartInteractionToolbar } from './ChartInteractionToolbar';
import { chartToolVariant, type ChartChromeOptions } from './chartChrome';
import type { ChartTrust } from '../state/trustFormat';
import { DeclaredQueryPanelContext, QueryPanelContentContext, useEmbeddedChrome, useInWorkspacePanel, WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { NextAnalysisActionButton, NextAnalysisItems, OpenBesideMenu, type DirectNextAnalysisAction } from './NextAnalysisItems';
import { NextAnalysisRowsDrawer, type NextAnalysisRows } from './NextAnalysisRowsDrawer';
import { toMs, warnMissingChartUnit } from './analysisChartShared';
import { useCategoryVisibility } from './projectCategoryVisibility';
import { itemTooltipDetail } from './chartText';
import { ChartUnitLine } from './ChartUnitLine';
import { bareLabel, bareUnit, frameUnitPlaces, leastGroupGutter, seriesUnits, unitLineText, unitTexts, valueWithUnit, withUnit } from './chartUnit';
import { absentLabel, absentStates, absentValueText, collectBarSlotMarks, indexSeriesSlots, isNotApplicable, lineSlots } from './chartApplicability';
import { pointTimeText } from './chartTimeLabels';
import { itemAt, lastAt } from '../itemAt';
import { BrushIcon, ChartNoAxesColumn, Eye, GitCompare, MessageSquarePlus, RotateCcw, ZoomIn, ZoomOut, ArrowLeft, ArrowRight } from 'lucide-react';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { ANALYSIS_SELECTION_MAX_VALUES, type DrillNavigationOptions, useDrill, useI18n, useMessages, usePlatformOptional, type MenuPlatform } from '@ap/kernel';
import { useChartInstanceSelectionOutput } from '@ap/kernel/host';
import { DATE_SELECTION_DIMENSION, EQUIPMENT_SELECTION_DIMENSION, overlapsHalfOpen, wallClockEpochMs, canClientSum, formatDateTime, parseDateTime, formatNumber, formatWallClock, isAnswered, normalizeSet, ContractError, type AnalysisSelectionShape, type Assessment, type Reaggregation } from '@ap/contracts';
import { Button, cn, InfoTip, Popover, PopoverContent, PopoverTrigger, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, isFocusUnclaimed } from '@ap/ui';
import { useThemeRevision, type ThemeColorToken } from '@ap/ui/theme';
import { COMPONENTS_MESSAGES } from '../messages';
import { CHART_MESSAGES } from './messages';
import { StateMessage } from '../state/StateMessage';
import { AnalysisSectionContext, resolveAnalysisChartSize, analysisChartHeight, FILL_CARD_CLASS, FILL_CHART_MIN_HEIGHT, FILL_PLOT_BASE_CLASS, FILL_PLOT_CLASS, type ChartSize } from '../archetypes/AnalysisSectionContext';
import { useElementSize } from '../state/useElementSize';
import { EChartInternal } from './EChart';
import { ChartDirectRange, type ChartDirectRangeOptions } from './ChartDirectRange';
import { trackAxisTooltip, type AxisTooltip } from './chartAxisTooltip';
import { downloadChartCsv } from './analysisChartCsv';
import { ChartImageCopyButton, ChartImagePrintButton, type ChartExportActionsPolicy } from './ChartImageCopyButton';
import { echartImageBlob } from './chartImageCopy';
import { safeFileName } from '../table/download';
import { assignNoteLevels } from './annotationLayout';
import { buildChartOption, lowestValue, paintsStatusMarker, resolveBarStackMeta, resolveChartPalette, selectedPointLabelKey, zoomedCategories, zoomedTimes } from './buildChartOption';
import { useBrushDrag } from './brushDrag';
import { useHeldDrawing, useSameValue } from './chartDrawing';
import { createTimeAxisLayout, timeBucketStep } from './chartTimeTicks';
import { useAnnotationDeleteFocus, useAnnotationEditor, useNoAnnotationEditor, type AnnotationEditor } from './useAnnotationEditor';
import { useChartRange, type ClipResult, type Selection } from './useChartRange';
import { useContextState } from './useContextState';
import { usePointMenu, type PointMenuAnchor } from './usePointMenu';
import { chartFrameWarnings, FILL_MIN_FLOOR } from './chartFrameWarnings';
import { chartBasisAnchor, ChartDrillBasisMenu, drillBasisChoices, useDrillBasisChoice } from './ChartDrillBasisMenu';
import { equalSeriesIds, seriesExtremes } from './chartLanes';
import type { RowTotal, ValueLabels } from './chartValueLabels';
import { categoryOtherBlocked, projectCategoryBars, validCategoryTopN, type CategoryTopN } from './categoryTopN';
import { averagePrecision, exactMean, FULL_SHARE_PRECISION, partialTotalPrecision, referenceText, roundingShows, seriesPrecision, seriesSharePrecision, shareNumber, sharesRound, storedPrecision, textWriter, valuesByX, valueText, valueWriter, withoutInvalidReadings, type ChartPrecision } from './chartNumbers';
import { clampRowPitch, projectStackShares, projectTimeStack, revealScrollTop, rowFocusDiagnostic, rowPitchChartHeight, SHARE_UNIT } from './analysisChartGeometry';
import { CHART_HEIGHTS, chartAxisFontSize } from './chartMarks';
import { createTextWidths, useChartFontGeneration } from './chartTextMeasure';
import { usePanelShown } from './usePanelShown';

import { boundText, projectChartBounds, type ChartBounds, type ChartBoundLabels } from './chartBounds';
import { frameReferenceLines, isFiniteReferenceMark, referenceValues, type ChartReferenceOptions } from './referenceMarks';
import { frameStatusCsvLabel } from './linePointStatus';
import { pointStatuses, chartPointKey, distinctStatuses, type ChartStatus } from './chartStatus';
import { barHasArea } from './barSelectionPaint';
import { groupedRowText, rowGroup, rowLabel, type ChartRowGroups } from './chartRowGroups';
export type { ChartStatus } from './chartStatus';
export type { ChartRowGroups } from './chartRowGroups';

import { fillChosen, fillPart, usePanelFit } from './usePanelFit';
import { AnalysisChartPart, chartDescriptionContent, ChartHeading, ChartTrustFooter, ChartZoomButton, ChartLegendLayout, summaryPresentation } from './analysisChartFrameParts';
import { FrameLegend } from './FrameLegend';
import { FrameAnchoredPointMenu, FramePointTools } from './FramePointTools';
import { FrameSummary } from './FrameSummary';
import { FrameTable } from './FrameTable';
import { focusChartPlot, revealRow, useFrameFocusAnchors, useFrameFocusReveal, useFramePlotFocus } from './useFrameFocus';
import { useDetachFocusFallback } from '../state/useDetachFocusFallback';
import { useFramePointActivation, useFramePointEntries, useFramePointMenu, useFramePointSelection, type ChartBasisDrill } from './useFramePoints';
import { addsToSelection, isCtrlPrimaryClick, useCtrlPrimaryPress, type PointerGesture } from '../selectionGesture';
import { usePanelPreview } from '../workspace/panelPreview';
import { useFrameDirectRange } from './useFrameDirectRange';
import { compareRangeTimes, useFrameOutputSuspended, useFrameSelectionOutput } from './useFrameSelectionOutput';

export type ChartSeries = {
  id: string;
  name: string;
  /** Public CSS custom property name from @ap/ui/theme, e.g. 'chart-blue'. */
  color: ThemeColorToken;
  /** [x, y]: x is a naive wall-clock datetime (time axis) or a category label. null = unknown, never 0. */
  points: [string, number | null][];
  /** X keys where a null or omitted observation is structurally absent. Keep null placeholders for category order and aligned time stacks. */
  notApplicable?: ReadonlySet<string>;
  /** X keys written as `null` placeholders for geometry because the series has no record of them. */
  noRecord?: ReadonlySet<string>;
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
/** Capture-phase on the plot wrapper: without Shift the wheel never reaches zrender, so the browser scrolls the nearest container. No preventDefault. */
const stopPlainWheel = (event: WheelEvent) => { if (!event.shiftKey) event.stopPropagation(); };
/** The width assumed before the chart instance exists. */
const NOTE_FALLBACK_WIDTH = 640;
const TICK_ROOM_STEP = 64;
const TICK_ROOM_CAP = 1024;
const fmt = (v: string) => formatWallClock(v, 'minute');
const HOUR_MS = 3_600_000;

/** Current-period bar starts, plus the query end, plus a query start that precedes the first bar. No invented spacing. Without a query end there are no boundaries: snapping falls back to raw seconds (06 §16). */
function timeBoundaries(series: ChartSeries[], periodFrom: string | null, periodTo: string | null): string[] {
  if (periodTo === null) return [];
  const starts = [...new Set(series.flatMap(s => s.points.map(([x]) => x)))].sort();
  if (starts.length === 0) return [];
  const bounds = [...starts];
  if (periodFrom && periodFrom < itemAt(starts, 0)) bounds.unshift(periodFrom);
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
    for (let i = 0; i < ms.length; i++) if (itemAt(ms, i) <= fromMs) lo = i;
    if (lo >= 0) from = itemAt(bounds, lo);
    for (let i = 0; i < ms.length; i++) if (itemAt(ms, i) >= toMsValue) { to = itemAt(bounds, i); break; }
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
  const span = toMs(lastAt(bounds)) - toMs(itemAt(bounds, 0));
  if (span < hours * HOUR_MS) return null;
  const snapped = snapOutward(toMs(periodTo) - hours * HOUR_MS, toMs(periodTo), bounds);
  if (!snapped) return null;
  if (toMs(snapped.to) - toMs(snapped.from) > hours * HOUR_MS) return null;
  return snapped;
}

function withBound(options: readonly string[], value: string): string[] {
  return options.includes(value) ? [...options] : [...options, value].sort();
}

export type ChartPoint = { x: string; seriesId: string; value: number | null };
export type ChartPointAction = { id: string; label: string; onSelect: (point: ChartPoint) => void; disabled?: boolean;
  /** A nonempty reason disables the action and is shown below its label. */
  disabledReason?: string;
  /** The action may change page keys while staying on the chart: close returns focus to the opener (06 §16). */
  keepsFocus?: boolean };
type PointEvent = { seriesId?: string; value?: unknown; name?: string; dataIndex?: number; event?: { event?: PointerGesture & { preventDefault?: () => void; clientX?: number; clientY?: number } } };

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
  /** A second value axis on the right for series with `axis: 'right'`: its own scale from 0, this unit in the axis name, in the tooltip, the table and CSV headers (`name (unit)`), and `valueFormat` for tooltip, point selector and table values (default: the Frame's `valueFormat`, else this axis' own digits). With stacking, every series is drawn on the left, with a dev warning. `markLines` stay on the left axis. */
  rightAxis?: { unit: string; valueFormat?: (v: number) => string };
};

export type AnalysisChartHorizontalOptions = {
  /** Category axes only. Read-only group spans, no hierarchy or group values. */
  rowGroups?: ChartRowGroups;
  /** Category bars on a shared numeric axis. One independent value per row key, in the Frame's unit. Missing, null and non-finite values draw no mark. */
  categoryValueMarks?: { label: string; byCategory: ReadonlyMap<string, number | null> };
  /** Horizontal category bars. `text` supplies one bar-end label per category; undefined omits that row's label. `name` labels the tooltip, table and CSV. Omit for the default output. When stacked totals are enabled they take precedence. */
  rowLabels?: { name: string; text: (category: string) => string | undefined };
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
  /** With `revealActive`: reveal the same category again when the consumer's display step changes. */
  revealActiveRevision?: string | number;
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
  /** Requires a stacked category chart; otherwise ignored with a dev warning. `segment`: the value inside each segment that fits, as the tooltip and table write it; `total`: one total per row; `both`. Absent = no labels. */
  valueLabels?: ValueLabels;
  /** Append the resolved axis unit to bar-end total labels when `valueLabels` is `total` or `both`. Defaults to false. */
  totalUnit?: boolean;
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
  /**
   * Category line plots only. Adds a range gesture on the plot beside Brush. `onChange` gets `'drag'` while the range is only a preview and no source
   * once it is settled, cleared or put back. With a range `analysisSelectionOutput`, the chart writes each settled range there once, as Brush does,
   * and draws the range the output holds; `value` is then unused. Without one the consumer owns `value`, and every call comes without a source.
   */
  directRange?: ChartDirectRangeOptions;
  /** Retain marks with stable identities across compatible updates. Geometry draws at its final value. */
  markContinuity?: boolean;
  chartId: string;
  title: ReactNode;
  description?: ReactNode;
  metricVersion?: string;
  series: ChartSeries[];
  /** Shown only while Compare is on (e.g. previous period, other group). */
  compareSeries?: ChartSeries[];
  xType?: 'time' | 'category';
  /** Replaces the plot when every displayed series has only null or missing values. Zero counts as measured; table and CSV are retained. */
  allEmptyLabel?: string;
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
  /** `size="fill"` only. Full/minimal: plot floor (default 320). Standard: a declared value is the least height of the plot, every text around it stays, and the panel body scrolls what does not fit (#2869); omitted, the plot has no floor and the texts around it give way in a low panel (06 §16.3). Values below 160 are raised to 160 with a dev warning. */
  fillMin?: number;
  unit: string;
  /** The text of every value in the chart: segment and total labels, tooltip, table, point picker and summary. Omit it to let the loaded values decide one digit count per axis (06 §16). */
  valueFormat?: (v: number) => string;
  /** The fraction digits `valueFormat` prints, so the chart can say when rounded parts miss their total. Without `valueFormat`, the chart writes every value with these digits. */
  decimals?: number;
  /** Category axes only. 'axis' (default) shows the row; 'item' shows the hovered point or segment. */
  tooltipMode?: 'axis' | 'item';
  height?: number; size?: ChartSize;
  /** Trust footer: the response `Trust` (shown via `DataTrustIndicator`, details in popover), `null` (no footer), or an already formatted `{ source, updated, coverage }` text triple (moved into the trust detail popover). */
  trust?: ChartTrust;
  /** Response `assessments` paired with `trust` so confirmed problems show as a warning label in the chart footer. */
  assessments?: Assessment[];
  /** Time axis only: allow promoting a brushed range to the global period (explicit Apply). */
  canApplyRange?: boolean;
  /** Page-owned range actions. Plain items can also appear in the selection chip menu. */
  selectionActions?: readonly ChartSelectionAction[] | ((selection: Selection) => ReactNode);
  /** Optional display binding. Point keys identify a series and X together. A declared range output still owns its range. */
  markSelection?: {
    pointKeys?: readonly string[];
    /** False makes a plain plot click mark the point locally. Explicit and additive selection still publish a set. */
    publishOnPointClick?: boolean;
    range?: { from: string; to: string } | null;
    onChange: (patch: { pointKeys?: readonly string[]; range?: { from: string; to: string } | null }, options?: { replace: boolean }) => void;
  };
  /** Show selection actions in a fixed row at the bottom of the chart. Default: false. */
  nextAnalysis?: boolean;
  /** Opt in to a source-rows drawer for the current set or range. Requires the platform detail slot. */
  nextAnalysisRows?: NextAnalysisRows<P, T>;
  /** Optional drill target for a chart-local point selection. */
  nextAnalysisPointDrill?: {
    level: string;
    value: (point: ChartPoint) => string;
    /** The basis chooser can call this to preview the page before activation. Compute options without side effects. */
    options?: (value: string, point: ChartPoint) => DrillNavigationOptions | undefined;
    /** Run the drill after recording the point's place on the source step, if the consumer keeps one. */
    onEnter?: (point: ChartPoint, enter: () => void) => void;
  };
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

/** One empty list, so "no notes" keeps its identity between answers (#4426). */
const NO_NOTES: readonly never[] = [];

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
  const previewMode = usePanelPreview();
  const output = previewMode ? undefined : p.analysisSelectionOutput;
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
  const canChooseBasis = !previewMode && !p.zoomOnly && route && platform.canOpen(route.menu.id) && !drill.invalid && next &&
    (pointTarget?.level ?? outputLevel) === next.key;
  const basisDrill: ChartBasisDrill | undefined = canChooseBasis && route.menu.drill?.levels[drill.depth]?.bases?.length ? {
    choices: (value, point) => {
      const label = tx(next.label);
      return drillBasisChoices(platform, next.key, value, label, lang, () => pointTarget?.options?.(value, point)?.page) ?? [{ id: '', label }];
    },
    current: value => memory.current(next.key, value), value: pointTarget?.value ?? (point => point.x),
    enter: (value, basis, point) => {
      const enter = () => {
        memory.remember(next.key, value, basis);
        drill.enter(next.key, value, { ...pointTarget?.options?.(value, point), basis });
      };
      if (pointTarget?.onEnter) pointTarget.onEnter(point, enter);
      else enter();
    },
  } : undefined;
  const canAnnotate = !previewMode && !p.zoomOnly && !!features?.annotate && analyticsAllowed;
  const contextKey = JSON.stringify([platform.user?.id, platform.revision, analyticsAllowed, global]);
  const editor = useAnnotationEditor({ contextKey, chartId: p.chartId, scopeId: global.scopeId, canAnnotate, axisKind: p.xType ?? 'time', ...(p.xType !== 'category' ? { from: global.from, to: global.to } : {}) });
  const host: FrameHost = {
    inPlatform: true, basisDrill, global, contextKey, url, status: '', notify: (text, tone) => { toast(text, { tone }); },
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
  const rawFrom = p.period?.from; const rawTo = p.period?.to;
  // Checked once per value, so a bad value warns once rather than on every render.
  const from = useMemo(() => wallClockOrNull(rawFrom, 'period.from'), [rawFrom]); const to = useMemo(() => wallClockOrNull(rawTo, 'period.to'), [rawTo]);
  const global = useMemo(() => ({ scopeId: null, from, to }), [from, to]);
  const contextKey = JSON.stringify(global);
  const [announcement, setAnnouncement] = useState({ contextKey, text: '' });
  const samePeriod = announcement.contextKey === contextKey;
  const status = samePeriod ? announcement.text : '';
  if (!samePeriod) setAnnouncement({ contextKey, text: '' });
  // A pending export reports its outcome to the status line for the period shown when it completes.
  const notify = p.exportActions?.notify ?? ((text: string) => {
    setAnnouncement(current => current.text === text ? current : { ...current, text });
  });
  const host: FrameHost = {
    inPlatform: false, global, contextKey, url: '', status, notify,
    analyticsAllowed: false,
    features: { compare: false, annotate: false, export: p.exportActions?.exportAllowed === true },
    applyPeriod: null,
  };
  return <FrameBody {...p} host={host} editor={editor} />;
}

function FrameBody<P, T>({ host, editor, ...p }: AnalysisChartFrameProps<P, T> & { host: FrameHost; editor: AnnotationEditor }) {
  const { t, lang } = useI18n();
  const m = useMessages(CHART_MESSAGES);
  const shared = useMessages(COMPONENTS_MESSAGES);
  const compactEmbedded = useEmbeddedChrome();
  const queryPanel = useContext(QueryPanelContentContext);
  const declaredPanel = useContext(DeclaredQueryPanelContext);
  const priorResult = queryPanel === 'prior';
  const panel = useInWorkspacePanel();
  const zoomOnly = p.zoomOnly === true;
  const previewMode = usePanelPreview();
  const chrome = (zoomOnly ? 'standard' : p.chrome) ?? (panel || previewMode ? 'standard' : 'full');
  const compactChrome = chrome !== 'full';
  const titleId = useId();
  const gestureDescriptionId = useId();
  const rangeLockReasonId = useId();
  const { targets: dockHead, stripWidth, layoutActions: dockLayoutActions, setMaximize: setDockMaximize } = useDockChartHead(titleId, { mounted: !previewMode });
  const docked = !previewMode && Boolean(dockHead?.toolbar);
  const compactTools = docked || compactChrome;
  const dockPaneEngaged = useContext(DockChartPaneEngaged);
  const { contextKey } = host;
  const [rangeEditorOpen, setRangeEditorOpen] = useContextState(contextKey, false);
  const [panelToolsOpen, setPanelToolsOpen] = useState(false);
  const toolbarButtonSize = compactTools ? 'icon-xs' : 'toolbar';
  const analysisSection = useContext(AnalysisSectionContext);
  const size = resolveAnalysisChartSize(p.size, analysisSection);
  const compact = size === 'compact';
  const { ref: fillRef, height: fillHeight } = useElementSize(size === 'fill', true, true);
  const fillMin = p.fillMin === undefined ? FILL_CHART_MIN_HEIGHT : Math.max(FILL_MIN_FLOOR, p.fillMin);
  const loweredFill = fillMin !== FILL_CHART_MIN_HEIGHT;
  // `standard` fits the panel, but never below a declared `fillMin`: the panel body scrolls the rest (#2869). The floor holds until `usePanelFit` has divided the panel.
  const fillFloor = chrome === 'standard' && p.fillMin === undefined ? FILL_MIN_FLOOR : fillMin;
  const { global, features, notify, url, applyPeriod } = host;
  const givenSeries = useSameValue(p.series); const givenCompareSeries = useSameValue(p.compareSeries);
  // An invalid reading is a missing one from here on, for every surface (#4578).
  const heldSeries = useMemo(() => withoutInvalidReadings(givenSeries), [givenSeries]);
  const heldCompareSeries = useMemo(() => givenCompareSeries && withoutInvalidReadings(givenCompareSeries), [givenCompareSeries]);
  const canCompare = !zoomOnly && features.compare && !!heldCompareSeries?.length;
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
  const allSeries = useMemo(() => [...heldSeries, ...(compare && canCompare ? heldCompareSeries ?? [] : [])], [heldSeries, heldCompareSeries, compare, canCompare]);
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
  const { brushToggle, zoomInButton, rangeStart, focusRangeForm, applyRangeButton,
    annotateButton, tableToggle } = useFrameFocusAnchors();
  const frameRef = useRef<HTMLElement>(null);
  const notesButton = useRef<HTMLButtonElement>(null);
  const watchNoteForm = useDetachFocusFallback(() => {
    const annotate = annotateButton.current;
    if (annotate?.isConnected && !annotate.disabled) { annotate.focus({ preventScroll: true }); return; }
    const brush = brushToggle.current;
    if (brush?.isConnected && !brush.disabled) { brush.focus({ preventScroll: true }); return; }
    if (frameRef.current?.isConnected && focusChartPlot(frameRef.current)) return;
    const table = tableToggle.current;
    if (table?.isConnected && !table.disabled) table.focus({ preventScroll: true });
  });
  const returnFromConfirmation = useRef<(() => boolean) | undefined>(undefined);
  const confirmPeriodButton = useRef<HTMLButtonElement | null>(null);
  const pointOwner = JSON.stringify([contextKey, p.chartId, xType]);
  const menu = usePointMenu(url, pointOwner);
  const pointChart = menu.chartRef;
  const { openMenu, close: closePointMenu } = menu;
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
  // The Frame's own click stays recognizable when the parent echoes the row and changes Context together.
  const [pointerRequest, setPointerRequest] = useState<string | null>(null);
  const ctrlPress = useCtrlPrimaryPress();
  const { startAlign: rawStartAlign, minMax: rawMinMax, valueLabels: rawValueLabels, totalUnit } = horizontalOptions ?? {};
  const rawRightAxis = verticalOptions?.rightAxis !== undefined; const rawHasRight = [...heldSeries, ...(heldCompareSeries ?? [])].some(s => s.axis === 'right');
  const { categoryTopN: rawTopN } = p;
  const ranksValues = rawTopN?.sortBy !== 'original';
  const unsupportedTopN = !!rawTopN && (xType !== 'category' || (horizontal && !!stacked && !!rawStartAlign)
    || (!horizontal && allSeries.some(s => s.kind !== 'bar'))
    || (ranksValues && (rightActive || allSeries.some(s => bareUnit(s.unit) && bareUnit(s.unit) !== bareUnit(p.unit)))));
  const invalidTopN = !!rawTopN && !validCategoryTopN(rawTopN);
  const blockedValueRanking = !!rawTopN && !unsupportedTopN && !invalidTopN && ranksValues && visible.length > 1 && !mayClientSum;
  const blockedOther = !unsupportedTopN && !blockedValueRanking && categoryOtherBlocked(rawTopN, rawReaggregation);
  const categoryTopN = useMemo(() => {
    if (!rawTopN || invalidTopN || unsupportedTopN || blockedValueRanking) return undefined;
    return blockedOther ? { ...rawTopN, other: false } : rawTopN;
  }, [rawTopN, invalidTopN, unsupportedTopN, blockedValueRanking, blockedOther]);
  const { rowPitch: rawRowPitch, activeCategory: rawActive, onActiveCategoryChange, revealActive, revealActiveRevision } = horizontalOptions ?? {};
  const rawHideEmpty = horizontalOptions?.hideEmptyCategories === true;
  const rawEmptyLabel = horizontalOptions?.emptyCategoryLabel;
  const hideEmptyCategories = horizontal && rawHideEmpty;
  const itemTooltipRequested = p.tooltipMode === 'item';
  const itemTooltipMode = itemTooltipRequested && xType === 'category';
  // Imperative instance effects replay when the lazy EChartImpl is ready, even if Brush was clicked during chunk load (#48 P1).
  const [instanceReady, setInstanceReady] = useState(0);
  const [directChart, setDirectChart] = useState<ECharts | null>(null);
  const themeRevision = useThemeRevision();
  // The chart instance's width in px: label budgets are cut from it, so a container resize must reach the option (#399 F3).
  const [chartWidth, setChartWidth] = useState(NOTE_FALLBACK_WIDTH);
  // The engine reports its width as it mounts, before its first draw. Until an instance is ready that report also replays the option,
  // so the first draw takes the tokens and the width resolved for the engine's own box instead of drawing again (#4426).
  const [engineMounted, setEngineMounted] = useState(0);
  const reportWidth = useCallback((width: number) => {
    setChartWidth(width);
    if (!chart.current || chart.current.isDisposed?.()) setEngineMounted(revision => revision + 1);
  }, []);
  const { state: range, actions: rangeActions } = useChartRange(contextKey);
  const { analysisSelectionOutput: output, nextAnalysis, nextAnalysisTarget } = p;
  const outputSuspended = useFrameOutputSuspended({ output, chartId: p.chartId, nextAnalysis, outputRejected: host.outputRejected });
  const { zoom, rangeDraft } = range;
  const clipNotice = outputSuspended ? null : range.clipNotice;
  const preview = outputSuspended ? null : range.preview;
  const isZoomed = zoom[0] > 0 || zoom[1] < 100;
  /** One more zoom-out reaches the full range, which removes the zoom-out and pan buttons; focus then moves to 확대. */
  const zoomsBackToFull = zoom[1] - zoom[0] >= 50;
  const [showTable, setShowTable] = useState(false);
  const scopeId = global.scopeId;
  const { annotations, note, closeEditor } = editor;

  const reservedSeriesIds = useMemo(() => [...heldSeries, ...(heldCompareSeries ?? [])].map(s => s.id), [heldSeries, heldCompareSeries]);
  const previousIds = useMemo(() => new Set(compare && canCompare ? heldCompareSeries?.map(s => s.id) ?? [] : []), [compare, canCompare, heldCompareSeries]);
  const showPeriodGroups = compare && canCompare;
  const pointActions = priorResult ? undefined : p.pointActions;
  const hasPointActions = typeof pointActions === 'function' || !!pointActions?.length;
  const { pointActivation, onPointClick } = p;
  const basisDrill = priorResult ? undefined : host.basisDrill;
  const canDrill = !priorResult && (!!basisDrill || !!pointActivation || !!onPointClick);
  const isPointSelectable = p.isPointSelectable;
  const sourcePoints = heldSeries[0]?.points;
  const visibleSeries = timeStack?.displayed ?? visible;
  const anyHidden = allSeries.some(s => !visible.includes(s));
  const wantsShares = stackMode === 'percent' && explicitStack;
  const wantsStartAlign = !!rawStartAlign;
  const markDeclaration = horizontalOptions?.categoryValueMarks;
  const rowLabelDeclaration = horizontalOptions?.rowLabels;
  const { serverTotals } = p;
  const { table, plot } = useCategoryVisibility({
    xType, horizontal, lang, sourcePoints, visibleSeries, categoryTopN, hideEmptyCategories,
    emptyCategoryLabel: rawEmptyLabel, wantsShares, stacked, wantsStartAlign, categoryValueMarks: markDeclaration, rowLabels: rowLabelDeclaration,
    valueLabels: rawValueLabels, mayClientSum, allShown: !anyHidden, serverTotals,
  });
  const { categories: tableCategories, series: tableSeries, rawSeries: rawTableSeries, other: categoryOther, categoryValueMarks, rowLabels, totals, wantsTotal, emptyLabels } = table;
  const { allEmptyLabel } = p;
  // Check the projected rows before hiding them or converting zero-sum rows into missing shares.
  const plotEmptyLabel = useMemo(() => allEmptyLabel !== undefined && rawTableSeries.length > 0
    && rawTableSeries.every(series => series.points.every(([, value]) => value == null)) ? allEmptyLabel : undefined,
  [allEmptyLabel, rawTableSeries]);
  const plotEmpty = plotEmptyLabel !== undefined;
  const plotEmptyReasonId = useId();
  const imageDisabledReason = plotEmptyLabel === undefined ? undefined : { id: plotEmptyReasonId, text: plotEmptyLabel };
  const { categories, realCategories, rawSeries: displayed, realSeries, series: plotSeries, other: plotOther, hiddenCategories,
    percent, negativeShares, categoryValueMarks: plotCategoryValueMarks, rowLabels: plotRowLabels, totals: plotTotals, startAlign, valueLabels, emptyCategoryLabel } = plot;
  const activeCategory = plot.activeCategory(rawActive);
  const drawsLanes = horizontal && !!startAlign && !!stacked;
  // A `fillMin` that the menu declares wins: the chart keeps that height and the panel scrolls. Lanes have a height of their own.
  const fit = usePanelFit(frameRef, size === 'fill' && chrome === 'standard' && p.height === undefined && p.fillMin === undefined && !drawsLanes, true);
  const fitted = fit !== null;
  // The engine's box is whole px: a fractional attach read and the observer's exact box are the same height.
  const viewportHeight = p.height ?? fit?.plot ?? (size === 'fill' ? Math.max(fillFloor, Math.round(fillHeight ?? fillMin)) : analysisChartHeight(size, CHART_HEIGHTS.regularFrame));
  // With a row pitch the chart is as tall as its rows and `viewportHeight` is only the window the plot box scrolls in.
  const height = rowPitch !== undefined ? rowPitchChartHeight(categories.length, rowPitch) : viewportHeight;
  const itemPercentSeries = itemTooltipMode && percent ? plotSeries : undefined;
  const pointEntries = useFramePointEntries({ realSeries, visible, xType, zoomOnly, isPointSelectable, itemPercentSeries });
  // Both actions measure the same chart. Keep the geometry callbacks in order before basis tracking.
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
  const { basisActivation, setBasisActivation, resolveBasisMark, activatePoint } = useFramePointActivation({
    contextKey, url, chartId: p.chartId, basisDrill, basisBarIndex, measureBasis,
    pointEntries, isZoomed, rangeActions, pointActivation, onPointClick,
  });
  const warned = useRef(new Set<string>());
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') return;
    const warnings = chartFrameWarnings({
      xType, horizontal, stacked: !!stacked, stackMode, reaggregation: rawReaggregation, mayClientSum,
      rowFocus: rawRowPitch !== undefined || rawActive !== undefined || !!onActiveCategoryChange || !!revealActive,
      rowPitch: rawRowPitch, startAlign: rawStartAlign, minMax: rawMinMax, rowGroups: rawRowGroups,
      hideEmpty: rawHideEmpty, emptyCategoryLabel: rawEmptyLabel, itemTooltip: itemTooltipRequested, valueLabels: rawValueLabels,
      rowLabels: rowLabelDeclaration !== undefined, wantsTotal, totalUnit, unit: bareUnit(p.unit),
      unsupportedTopN, invalidTopN, blockedValueRanking, blockedOther, timeMismatch: timeStack?.mismatched,
      duplicateTime: timeStack?.duplicate, negativeShares, rawRightAxis, rawHasRight,
      fillMin: p.fillMin, legend: p.legend, controlledVisibility: p.visibleSeriesIds !== undefined,
    });
    for (const { id, message } of warnings) {
      if (!warned.current.has(id)) rowFocusDiagnostic(message);
    }
    warned.current = new Set(warnings.map(warning => warning.id));
  });
  const plotPointControls = !zoomOnly && (canDrill || hasPointActions || !!p.pointStatus || host.outputShape === 'set' || (verticalOptions?.bounds !== undefined && !percent));
  const boundsProp = percent ? undefined : verticalOptions?.bounds; const boundLabels = verticalOptions?.boundLabels;
  const bounds = useMemo(() => projectChartBounds({ bounds: boundsProp, boundLabels, lang, displayed, previousIds, xType, horizontal, categories }), [boundsProp, boundLabels, lang, displayed, previousIds, xType, horizontal, categories]);
  const pointBoundsText = (point: ChartPoint) => bounds && !previousIds.has(point.seriesId) ? ` · ${boundText(bounds, point.x, readBound)}` : '';
  const statuses = useMemo(() => pointStatuses(realSeries, p.pointStatus), [realSeries, p.pointStatus]);
  const statusLegend = useMemo(() => distinctStatuses([...statuses.values()]), [statuses]);
  const statusEnabled = !!p.pointStatus && displayed.length > 0;
  const resolvedStatus = (point: ChartPoint) => statuses.get(chartPointKey(point));
  const labelOf = (x: string) => xType === 'time' ? pointTimeText(x) : groupedRowText(rowGroups, x);
  const categoryTableLabel = (x: string) => x === categoryOther?.key ? categoryOther.groupLabel : rowLabel(rowGroups, x);
  const timeBounds = useMemo(() => (xType === 'time' ? timeBoundaries(heldSeries, global.from, global.to) : []), [xType, heldSeries, global.from, global.to]);
  const frameOutput = useFrameSelectionOutput({
    outputShape: host.outputShape, xType, realCategories, rowGroups, timeBounds, series: heldSeries, output, range,
    outputSuspended, priorResult, rangeActions, closeEditor, markSelection: p.markSelection, startAlign,
  });
  const { setOutput, rangeOutput, selectionOutput, urlSet, selection, selectSet, clearOutput, writeRange } = frameOutput;
  // Empty while the next-analysis row holds the actions.
  const dragActions = useRef<HTMLDivElement | null>(null);
  const confirmation = useRef<HTMLDivElement | null>(null);
  const committedSelection = useRef(selection);
  useLayoutEffect(() => { committedSelection.current = selection; }, [selection]);
  const statusParts = (x: string) => displayed.flatMap(s => { const status = statuses.get(chartPointKey({ seriesId: s.id, x })); return status ? [{ id: s.id, name: s.name, status, csvLabel: frameStatusCsvLabel(s, horizontal, status) }] : []; });
  // StartAlign turns Brush off: x is no longer one value scale, so a dragged range would not mean seconds.
  const brushMode = !priorResult && range.brushMode && !startAlign && !outputSuspended;
  const direct = p.directRange && !priorResult && !zoomOnly && !horizontal && xType === 'category'
    && displayed.length > 0 && displayed.every(series => series.kind === 'line') ? p.directRange : undefined;
  const directEnabled = direct !== undefined;
  const directLayer = direct !== undefined && !previewMode && categories.length >= 2;
  // One band: the direct layer draws the output's range with its handles wherever it can.
  const directDraws = directLayer && rangeOutput && !brushMode && !!selection && categories.includes(selection.from) && categories.includes(selection.to);
  const bandSelection = directDraws ? null : selection;
  const rowsVisible = useContext(WorkspacePanelVisibleContext);
  const revealed = useRef<{ category: string; revision: typeof revealActiveRevision } | undefined>(undefined);
  useEffect(() => {
    // Consume the request in the same commit that can use it. An ignored click must not suppress a later external reveal.
    if (pointerRequest !== null) setPointerRequest(null);
    if (rowPitch === undefined || !revealActive || activeCategory == null) { revealed.current = undefined; return; }
    if (revealed.current?.category === activeCategory && revealed.current.revision === revealActiveRevision) return;
    if (pointerRequest === activeCategory) {
      revealed.current = { category: activeCategory, revision: revealActiveRevision };
      return;
    }
    const node = pointChart.current;
    const index = realCategories.indexOf(activeCategory);
    if (!rowsVisible || !node || index < 0) return;
    revealed.current = { category: activeCategory, revision: revealActiveRevision };
    const target = revealScrollTop(index, rowPitch, node.scrollTop, node.clientHeight);
    if (target !== null) node.scrollTop = target;
  }, [rowPitch, revealActive, revealActiveRevision, activeCategory, realCategories, pointChart, pointerRequest, rowsVisible]);
  // Computed from the displayed (visible) series, so a hidden series has none; the point selector's own rule decides which rows count.
  const showExtremes = !percent && horizontal && !!horizontalOptions?.minMax;
  const extremes = useMemo(() => showExtremes ? seriesExtremes(realSeries, isPointSelectable) : undefined, [showExtremes, realSeries, isPointSelectable]);
  const equalIds = useMemo(() => showExtremes ? equalSeriesIds(realSeries, isPointSelectable) : undefined, [showExtremes, realSeries, isPointSelectable]);
  const {
    pointKeys, points, canSelectPoint, pointControls, pointToolsInMore, setSelectedPointKey, selectedPointKeys,
    chosenPoints, selectedPoint, pointChosen, choosePoint, actionsFor, selectedActions, noActions, resetPointSelection,
  } = useFramePointSelection({
    pointEntries, priorResult, plotPointControls, compactChrome, pointOwner, chartId: p.chartId, xType,
    activeCategory, setOutput, urlSet, selectSet, pointActions, hasPointActions, markSelection: p.markSelection,
  });
  const { menuAnchor, menuPoint, menuActions, pointMenuOpen, openPointMenuAtMark } = useFramePointMenu({
    menu, pointEntries, selectedPoint, selectedActions, actionsFor, brushMode, openPointMenu,
    measureMenuPlot, menuPointIndex, measureBasis,
  });
  // One precision per axis, from every loaded value: hiding a series or zooming never changes the digits (#4578).
  const { decimals } = p;
  // Top N adds an "Other" row whose sums are printed too.
  const loadedRows = useMemo(() => categoryTopN && xType === 'category'
    ? projectCategoryBars([...new Set(sourcePoints?.map(([x]) => x))], allSeries, categoryTopN, lang).displayed : allSeries,
  [categoryTopN, xType, sourcePoints, allSeries, lang]);
  const printsSums = wantsTotal && mayClientSum;
  const foundPrecision = useMemo(() => {
    if (decimals !== undefined) { const stored = storedPrecision(decimals); return { left: stored, right: stored }; }
    const on = (side: 'left' | 'right') => [...new Set([...allSeries, ...loadedRows])].filter(s => (rightActive && s.axis === 'right' ? 'right' : 'left') === side);
    return {
      left: seriesPrecision(on('left'), { stack: printsSums ? loadedRows : undefined, others: [
        ...markDeclaration?.byCategory.values() ?? [], ...wantsTotal ? serverTotals?.values() ?? [] : [],
      ] }),
      right: seriesPrecision(on('right')),
    };
  }, [decimals, allSeries, loadedRows, rightActive, printsSums, markDeclaration, wantsTotal, serverTotals]);
  // Equal digits keep the writers and what they wrote.
  const precision = useSameValue(foundPrecision);
  // Shares with nothing hidden decide the digits of every hidden state too.
  const sharesAt = useMemo(() => {
    if (!percent) return undefined;
    const loaded = projectStackShares(loadedRows);
    return loaded.kind === 'shares' ? seriesSharePrecision(loaded.displayed) : FULL_SHARE_PRECISION;
  }, [percent, loadedRows]);
  // The chart's own writers keep their texts, so a render with the same data writes nothing again.
  const own = useMemo(() => {
    const average = (axis: ChartPrecision) => textWriter(undefined, v => valueText(v, averagePrecision(v, axis), lang));
    const left = valueWriter(undefined, precision.left, lang);
    // Digits a menu stored hold for a partial total too.
    const partial = decimals === undefined ? textWriter(undefined, v => valueText(v, partialTotalPrecision(v, precision.left), lang)) : left;
    return {
      left, total: (t: Pick<RowTotal, 'value' | 'partial'>) => (t.partial ? partial : left)(t.value), right: valueWriter(undefined, precision.right, lang),
      bound: textWriter(undefined, v => referenceText(v, lang)),
      averageLeft: average(precision.left), averageRight: average(precision.right),
    };
  }, [precision, decimals, lang]);
  // A new menu function reaches every text through a new writer. The painted texts below compare what was written, so equal text repaints nothing.
  const format = p.valueFormat ? valueWriter(p.valueFormat, precision.left, lang) : own.left;
  const { valueFormat: menuFormat } = p;
  const formatTotal = useMemo(() => menuFormat ? (t: Pick<RowTotal, 'value'>) => format(t.value) : own.total, [menuFormat, format, own]);
  const formatBound = p.valueFormat || decimals !== undefined ? format : own.bound;
  const readBound = (value: number) => valueWithUnit(formatBound(value), p.unit);
  const formatMark = (value: number | undefined) => value === undefined ? '—' : format(value);
  // The share axis appends its unit where it prints one, so the number stands alone here.
  const writeShare = useMemo(() => sharesAt && textWriter(undefined, v => shareNumber(v, sharesAt, lang)), [sharesAt, lang]);
  const plotFormat = writeShare ?? format;
  const rightValueWriter = verticalOptions?.rightAxis?.valueFormat ?? p.valueFormat;
  const rightFormat = rightValueWriter ? valueWriter(rightValueWriter, precision.right, lang) : own.right;
  const fmtOf = useCallback((s: ChartSeries) => (rightActive && s.axis === 'right' ? rightFormat : format), [rightActive, rightFormat, format]);
  // An average is no reading: it keeps the digits it needs unless the menu decides them.
  const averageOf = (s: ChartSeries) => {
    if (decimals !== undefined || (isRight(s) ? rightValueWriter : p.valueFormat)) return fmtOf(s);
    return isRight(s) ? own.averageRight : own.averageLeft;
  };
  const chartUnit = bareUnit(p.unit);
  const units = useMemo(() => seriesUnits<ChartSeries>({ unit: chartUnit, rightUnit: rightActive ? rightUnit : undefined, shares: percent }), [chartUnit, rightActive, rightUnit, percent]);
  const unitOf = useCallback((s: ChartSeries) => units.of(s).unit, [units]);
  const ownUnitOf = useCallback((s: ChartSeries) => units.of(s).own, [units]);
  const tooltipSeries = useMemo(() => new Map(plotSeries.map(series => [series.id, series])), [plotSeries]);
  const tooltipSeriesUnit = (seriesId: string) => tooltipSeries.get(seriesId)?.unit?.trim();
  const tooltipRowName = (x: string) => {
    if (x === plotOther?.key) return plotOther.groupLabel;
    return xType === 'category' && rowGroups ? labelOf(x) : undefined;
  };
  const itemText = (seriesId: string, x: string, value: number) => {
    if (!itemTooltipMode) return undefined;
    const series = tooltipSeries.get(seriesId);
    if (!series) return undefined;
    const axis = percent ? { valueFormat: plotFormat, unit: SHARE_UNIT } : { valueFormat: fmtOf(series), unit: unitOf(series) };
    return {
      category: tooltipRowName(x) ?? labelOf(x),
      detail: itemTooltipDetail(series.name, value, axis),
    };
  };
  const axisApplicability = useMemo(() => {
    const membership = new Map<string, ReadonlySet<string>>();
    if (itemTooltipMode) return membership;
    for (const series of plotSeries) {
      if (series.notApplicable?.size) membership.set(series.id, series.notApplicable);
    }
    return membership;
  }, [itemTooltipMode, plotSeries]);
  const tooltipRowLabel = (x: string) => {
    if (!plotRowLabels) return undefined;
    const text = plotRowLabels.byCategory.get(x);
    return text === undefined ? undefined : `${plotRowLabels.name}: ${text}`;
  };
  const rawTableIndex = useMemo(() => indexSeriesSlots(rawTableSeries), [rawTableSeries]);
  const tableIndex = useMemo(() => tableSeries === rawTableSeries ? rawTableIndex : indexSeriesSlots(tableSeries), [tableSeries, rawTableSeries, rawTableIndex]);
  const displayedIndex = useMemo(() => indexSeriesSlots(displayed), [displayed]);
  const plotIndex = useMemo(() => plotSeries === displayed ? displayedIndex : indexSeriesSlots(plotSeries), [plotSeries, displayed, displayedIndex]);
  const absentText = (seriesId: string, x: string) => absentValueText(displayedIndex.get(seriesId), x, lang, plotIndex.get(seriesId));
  const tableAbsentText = useCallback((seriesId: string, x: string) => absentValueText(rawTableIndex.get(seriesId), x, lang, tableIndex.get(seriesId)), [rawTableIndex, tableIndex, lang]);
  const renderValues = { plotFormat, formatBound, rightFormat, itemText, axisApplicability, absentText, tooltipSeriesUnit, tooltipRowName, tooltipRowLabel };
  // Option callbacks read live values only from this ref instead of capturing render data.
  const live = useRef<{ renderValues: typeof renderValues; axisTooltip: AxisTooltip | undefined }>({ renderValues, axisTooltip: undefined });
  useLayoutEffect(() => { live.current.renderValues = renderValues; });
  const valueFormat = useCallback((v: number) => live.current.renderValues.plotFormat(v), []);
  const boundFormat = useCallback((v: number) => live.current.renderValues.formatBound(v), []);
  const rightValueFormat = useCallback((v: number) => live.current.renderValues.rightFormat(v), []);
  const liveItemText = useCallback((seriesId: string, x: string, value: number) => live.current.renderValues.itemText(seriesId, x, value), []);
  const liveAxisApplicability = useCallback(() => live.current.renderValues.axisApplicability, []);
  const liveAbsentText = useCallback((seriesId: string, x: string) => live.current.renderValues.absentText(seriesId, x), []);
  const liveTooltipSeriesUnit = useCallback((seriesId: string) => live.current.renderValues.tooltipSeriesUnit(seriesId), []);
  const liveTooltipRowName = useCallback((category: string) => live.current.renderValues.tooltipRowName(category), []);
  const liveTooltipRowLabel = useCallback((category: string) => live.current.renderValues.tooltipRowLabel(category), []);
  const liveAxisTooltip = useCallback(() => live.current.axisTooltip, []);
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
    if (percent) return withUnit(s.name, SHARE_UNIT);
    return withUnit(explicitStack ? m('chartRawSeriesHeader', { name: bareLabel(s.name, unitOf(s)) }) : s.name, unitOf(s));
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
      const value = tableIndex.get(s.id)?.values.get(x) ?? null;
      return isNotApplicable(s, x, value) ? notApplicableText : value;
    })] as const);
  }, [tableSeries, tableIndex, xType, tableCategories, notApplicableText]);
  const tableFormat = (s: ChartSeries) => percent ? plotFormat : fmtOf(s);
  const rows = useMemo(() => showTable ? chartRows() : undefined, [showTable, chartRows]);

  const onVisibleSeriesChange = p.onVisibleSeriesChange;
  const resetLocal = useCallback(() => {
    setHidden(new Set()); onVisibleSeriesChange?.(allSeries.map(s => s.id)); setSelectedPointKey(null); closePointMenu(); setCompare(false); rangeActions.buttonReset(); setRangeEditorOpen(false);
    const outputWritten = clearOutput();
    p.markSelection?.onChange({ pointKeys: [], range: null }, { replace: outputWritten });
    closeEditor(); resetPointSelection([]);
  }, [closeEditor, onVisibleSeriesChange, allSeries, setSelectedPointKey, closePointMenu, rangeActions, setRangeEditorOpen, clearOutput, p.markSelection, resetPointSelection]);
  useAnnotationDeleteFocus(editor, { annotateButton, brushToggle, notesButton });

  const showKeyboard = !zoomOnly && !outputSuspended && xType === 'time' && global.to !== null && timeBounds.length >= 2;
  // A category axis has no query end to wait for: the start/end selects are the non-pointer path to a range (06 §16, #2024). StartAlign turns Brush off, and the selects with it.
  const showCategoryKeyboard = !zoomOnly && !outputSuspended && xType === 'category' && realCategories.length > 0 && !startAlign;
  const rangeKeyboard = showKeyboard || showCategoryKeyboard;
  // The data under a kept selection changed (#2064): a new granularity or a new category list re-fits the selection the same way a fresh pick is fitted,
  // so the header and the counts never describe different ranges. Time: snap outward onto the new bars, then clip; nothing left clears it. Category: an end that is no longer drawn clears it.
  const currentSelection = rangeOutput || p.markSelection ? null : range.selection;
  const currentPreview = preview;
  const compareClipOn = compare && canCompare;
  const periodFrom = global.from; const periodTo = global.to;
  useEffect(() => {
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
  }, [xType, realCategories, timeBounds, periodFrom, periodTo, compareClipOn, currentSelection, currentPreview, rangeActions, closeEditor, rawTopN]);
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
  // No notes stay one object: a query answer that arrives with nothing to draw does not rebuild the option (#4426).
  const drawnAnnotations = useMemo(() => (resolvedNotes.length ? resolvedNotes.map(row => row.annotation) : NO_NOTES), [resolvedNotes]);
  const noteSpans = useMemo(() => (resolvedNotes.length ? resolvedNotes.map(row => row.span) : NO_NOTES), [resolvedNotes]);
  const omittedAnnotations = annotations.length - drawnAnnotations.length;
  const noteLevels = useMemo(() => (noteSpans.length ? assignNoteLevels(noteSpans) : NO_NOTES), [noteSpans]);
  const timeExtent = useMemo(() => {
    if (xType !== 'time' || annotations.length === 0) return 0;
    let min = Infinity; let max = -Infinity;
    for (const s of allSeries) for (const [x] of s.points) { const ms = toMs(x); if (ms < min) min = ms; if (ms > max) max = ms; }
    return max > min ? max - min : 0;
  }, [xType, allSeries, annotations.length]);
  const rightAxisOption = useMemo(() => (rightActive && rightUnit !== undefined ? { unit: rightUnit, valueFormat: rightValueFormat } : undefined), [rightActive, rightUnit, rightValueFormat]);
  const { plotTarget, showAllButton } = useFramePlotFocus();
  const attachPlot = useCallback((node: HTMLDivElement | null) => {
    pointChart.current = node;
    plotTarget.current = node;
    fillRef(node);
    wheelPassThrough(node);
  }, [pointChart, plotTarget, fillRef, wheelPassThrough]);
  const showAllSeries = () => {
    if (p.visibleSeriesIds === undefined) setHidden(new Set());
    onVisibleSeriesChange?.(allSeries.map(s => s.id));
  };
  // The categories the zoomed plot draws; painted text is written for these alone. A row pitch scrolls and has no zoom.
  const drawnWindow = useMemo(() => xType === 'category' && rowPitch === undefined && isZoomed ? zoomedCategories(categories, zoom) : undefined,
    [xType, rowPitch, isZoomed, categories, zoom]);
  // The total text comes from this render's formatter (the lazy one lags a layout effect); keyed by the text so an unchanged text keeps the option.
  const showsTotals = valueLabels === 'total' || valueLabels === 'both';
  const totalTextKey = useMemo(() => showsTotals && plotTotals
    ? JSON.stringify([...plotTotals].flatMap(([x, t]) => drawnWindow?.has(x) === false ? [] : [[x, formatTotal(t)]])) : '', [showsTotals, plotTotals, drawnWindow, formatTotal]);
  const totalText = useMemo(() => (totalTextKey ? new Map<string, string>(JSON.parse(totalTextKey) as [string, string][]) : undefined), [totalTextKey]);
  // The grid room for totals takes every row, so it stays the same while zooming. Its texts are held by the values they are made of
  // (totals, digits, menu function), so neither a zoom step nor a parent render with equal inputs writes one.
  const roomTotals = useSameValue(useMemo(() => showsTotals && plotTotals ? [...plotTotals].map(([x, t]) => [x, { value: t.value, partial: t.partial }] as const) : undefined, [showsTotals, plotTotals]));
  const totalRoomKey = useMemo(() => {
    if (!roomTotals) return '';
    const write = menuFormat && valueWriter(menuFormat, precision.left, lang);
    return JSON.stringify(roomTotals.map(([x, t]) => [x, write ? write(t.value) : own.total(t)]));
  }, [roomTotals, menuFormat, precision, lang, own]);
  const totalRoomText = useMemo(() => (totalRoomKey ? new Map<string, string>(JSON.parse(totalRoomKey) as [string, string][]) : undefined), [totalRoomKey]);
  // Segment labels are painted text as well, so they follow the same rule.
  const showsSegments = valueLabels === 'segment' || valueLabels === 'both';
  // One series alone paints no segment label: its bar is the total.
  const paintsSegments = showsSegments && horizontal && !!stacked && plotSeries.length > 1;
  const segmentTextKey = useMemo(() => paintsSegments
    ? JSON.stringify([...new Set(plotSeries.flatMap(s => s.points.flatMap(([x, value]) => value === null || drawnWindow?.has(x) === false ? [] : [value])))].map(value => [value, plotFormat(value)])) : '',
  [paintsSegments, plotSeries, drawnWindow, plotFormat]);
  const segmentText = useMemo(() => (segmentTextKey ? new Map<number, string>(JSON.parse(segmentTextKey) as [number, string][]) : undefined), [segmentTextKey]);
  // A reader can add up the parts only where parts and total are both written. A menu's own function hides its digits, so it gets no note.
  const digitsUnknown = !!p.valueFormat && decimals === undefined;
  // The open table lists every row; without it only the rows the zoomed plot draws carry written parts.
  const partsInWindow = showTable ? undefined : drawnWindow;
  // Held apart from the window, which changes on every step of a zoom.
  const partsByX = useMemo(() => showsSegments || showTable ? valuesByX(tableSeries) : undefined, [showsSegments, showTable, tableSeries]);
  const roundedParts = useMemo(() => {
    if (!partsByX) return false;
    const parts = [...partsByX].filter(([x]) => partsInWindow?.has(x) !== false);
    if (sharesAt) return parts.some(([, shares]) => sharesRound(shares, sharesAt));
    if (!totals || digitsUnknown) return false;
    return parts.some(([x, values]) => {
      const total = totals.get(x);
      return total !== undefined && roundingShows(values, total.value, precision.left, { madeBy: mayClientSum ? 'chart' : 'server',
        totalPrecision: total.partial && decimals === undefined ? partialTotalPrecision(total.value, precision.left) : undefined });
    });
  }, [partsByX, partsInWindow, sharesAt, totals, mayClientSum, digitsUnknown, decimals, precision]);
  const roundingNoteId = useId();
  const anyPartial = useMemo(() => !!totals && [...totals.values()].some(t => t.partial), [totals]);
  const totalName = mayClientSum && anyHidden ? m('chartShownTotal') : m('chartTotal');
  // Said once per chart, not per row: what the number is, or why there is none.
  const totalNote = !wantsTotal ? null
    : totals && totals.size > 0 ? (mayClientSum && anyHidden ? m('chartShownTotalVisibleNote') : null)
    : visible.length === 0 ? null
    : m('chartNoTotalNonAdditive');
  const partialNote = anyPartial && p.partialTotalNote !== false ? m('chartPartialTotalNote') : null;
  const missingText = (missing: readonly string[]) => m('chartMissingTotal', { items: missing.join(', ') });
  const unit = percent ? SHARE_UNIT : chartUnit;
  const rawReferences = useMemo(() => {
    if (percent) return undefined;
    return (p.referenceMarks ?? frameReferenceLines(p.markLines ?? [], horizontal ? 'x' : 'y')).filter(isFiniteReferenceMark);
  }, [percent, p.referenceMarks, p.markLines, horizontal]);
  const yFit = !percent && verticalOptions?.yFit;
  // A reference line in another unit or metric version would sit on the wrong scale: it is not drawn and the Frame names it. No lines are drawn with startAlign, so no note either.
  const mismatchedLines = useMemo(() => (startAlign ? [] : (rawReferences ?? []).filter(mark => mark.type === 'line' && ((mark.unit !== undefined && bareUnit(mark.unit) !== chartUnit) || (mark.metricVersion !== undefined && mark.metricVersion !== p.metricVersion)))), [startAlign, rawReferences, chartUnit, p.metricVersion]);
  const referenceMarks = useMemo(() => (mismatchedLines.length ? rawReferences?.filter(mark => !mismatchedLines.includes(mark)) : rawReferences), [rawReferences, mismatchedLines]);
  // Note labels, start-aligned lanes and the row-group label columns need the measured width. Time-axis ticks take it in 64px steps (#822, #2579).
  // Declared row labels on a fixed pitch fit both gutters to the real width even when no text is drawn (#3771).
  const needsMeasuredWidth = noteSpans.length > 0 || (horizontal && !!stacked && startAlign) || rowGroups !== undefined || !!plotRowLabels?.byCategory.size
    || (horizontal && rowPitch !== undefined && plotRowLabels !== undefined);
  let optionWidth = NOTE_FALLBACK_WIDTH;
  if (needsMeasuredWidth) optionWidth = chartWidth;
  else if (xType === 'time') optionWidth = Math.max(TICK_ROOM_STEP, Math.floor(chartWidth / TICK_ROOM_STEP) * TICK_ROOM_STEP);
  // A horizontal value axis budgets its ticks from the measured width, in 64px steps capped where five ticks always fit, so a resize inside one step keeps the option.
  const tickRoom = horizontal && !startAlign ? Math.min(TICK_ROOM_CAP, Math.floor(chartWidth / TICK_ROOM_STEP) * TICK_ROOM_STEP) : undefined;
  // A fitted line axis that stops short of 0 carries a break mark (#2725). ECharts picks the nice range, so it is read from the drawn axis.
  const [axisBreak, setAxisBreak] = useState<'bottom' | 'top' | undefined>(undefined);
  const picksTime = xType === 'time' && !zoomOnly && selectedPointKeys.length > 0;
  const pickedBoundaries = useMemo(() => picksTime ? timeBucketStep(plotSeries).boundaries : undefined, [picksTime, plotSeries]);
  const selectedLabelPoints = useMemo(() => {
    if (zoomOnly || !selectedPointKeys.length) return [];
    const inTimeWindow = isZoomed ? zoomedTimes(pickedBoundaries, zoom) : undefined;
    const selected = new Set(selectedPointKeys);
    return plotSeries.flatMap(series => series.points.flatMap(([x, value], index) => {
      const key = chartPointKey({ seriesId: series.id, x });
      if (value === null || x === plotOther?.key || !selected.has(key) || drawnWindow?.has(x) === false || inTimeWindow?.(x) === false) return [];
      const isBar = horizontal || series.kind === 'bar';
      const stackedBar = stacked && isBar;
      if (isBar && !barHasArea(value, Boolean(stacked && !(horizontal && startAlign)))) return [];
      if (!stackedBar && paintsStatusMarker(series, horizontal, statuses.get(key))) return [];
      return [{ key: selectedPointLabelKey(series.id, index), series, value }];
    }));
  }, [zoomOnly, selectedPointKeys, plotSeries, plotOther?.key, horizontal, stacked, startAlign, statuses, drawnWindow, pickedBoundaries, isZoomed, zoom]);
  // Read this render's formats so the option depends on the painted text.
  const selectedPointTextKey = useMemo(() => selectedLabelPoints.length ? JSON.stringify(selectedLabelPoints.map(({ key, series, value }) => {
    const labelFormat = percent ? plotFormat : fmtOf(series);
    return [key, valueWithUnit(labelFormat(value), ownUnitOf(series))];
  })) : '', [selectedLabelPoints, percent, plotFormat, fmtOf, ownUnitOf]);
  const selectedPointText = useMemo(() => (selectedPointTextKey
    ? new Map<string, string>(JSON.parse(selectedPointTextKey) as [string, string][]) : undefined), [selectedPointTextKey]);
  const measuresRowLabels = !!rowGroups || (horizontal && rowPitch !== undefined && horizontalOptions?.rowLabelWidth === 'auto');
  const fontGeneration = useChartFontGeneration({ enabled: measuresRowLabels || (xType === 'time' && !horizontal) || !!plotRowLabels?.byCategory.size || !!(totalUnit && unit && plotTotals?.size) });
  const [rowAxisFontSize, setRowAxisFontSize] = useState<number>();
  const exactPointOutline = p.markSelection !== undefined;
  const barStackMeta = useMemo(
    () => resolveBarStackMeta({ displayed: plotSeries, horizontal, xType, stacked, startAlign }),
    [plotSeries, horizontal, xType, stacked, startAlign],
  );
  const [timeAxisLayout] = useState(createTimeAxisLayout);
  const [textWidths] = useState(createTextWidths);
  const panelShown = usePanelShown();
  const { rowLabelWidth } = horizontalOptions ?? {};
  // Loaded data and declared marks, drawn or not: hiding a series or zooming never moves the unit.
  const valueMin = useMemo(() => horizontal && !percent ? lowestValue({
    series: allSeries, stacked: !!stacked,
    others: [...markDeclaration?.byCategory.values() ?? [], ...referenceValues(rawReferences, 'x', { bandExtent: 'required' })],
  }) : 0, [horizontal, percent, allSeries, stacked, markDeclaration, rawReferences]);
  const groupGutter = useMemo(() => rowGroups && leastGroupGutter(rowGroups, allSeries.flatMap(s => s.points.map(([x]) => x))), [rowGroups, allSeries]);
  const pictureShown = panelShown && !plotEmpty && allSeries.length > 0;
  const unitPlaces = useMemo(() => pictureShown ? frameUnitPlaces({
    unit, rightUnit: rightActive ? rightUnit : undefined, horizontal, lanes: drawsLanes, rowPitch, rowLabelWidth,
    groupGutter, rowLabels: !!rowLabelDeclaration, min: valueMin,
  }) : undefined, [pictureShown, unit, rightActive, rightUnit, horizontal, drawsLanes, rowPitch, rowLabelWidth, groupGutter, rowLabelDeclaration, valueMin]);
  // Where the legend is not in the picture, the line also names each drawn series whose unit its axis does not say. Its row is kept for
  // every declared one, so hiding a series never moves the plot.
  const legendShown = p.legend !== false && chrome !== 'minimal';
  const axisUnits = useMemo(() => unitPlaces ? unitTexts(unitPlaces.places, lang).line : [], [unitPlaces, lang]);
  const pictureUnits = unitPlaces ? [...axisUnits, ...units.line(visible)] : [];
  const unitParts = legendShown ? axisUnits : pictureUnits;
  const unitReserved = !!unitPlaces && !legendShown && units.line(allSeries).length > 0;
  const captureImage = () => echartImageBlob(chart.current, unitLineText(pictureUnits));
  const declaresBars = !horizontal && allSeries.some(series => series.kind === 'bar');
  const builtOption = useMemo<EChartsCoreOption>(() => {
    // A pane that was never shown draws nothing, so nothing is measured for it.
    if (plotEmpty || !panelShown) return {};
    // A mounting engine replays the option: the lazy chunk and theme CSS may have settled since the tokens were last resolved.
    // A root `data-theme` change re-resolves them too (#2723).
    void engineMounted; void themeRevision; void fontGeneration;
    return buildChartOption({
      bounds: boundsProp, boundLabels, rowGroups, statuses, emphasisFocus: p.emphasisFocus, highlightedValues: p.highlightedValues, displayed: plotSeries, rawDisplayed: displayed, reservedSeriesIds, percent, negativeShares, emptyLabels, previousIds, xType, horizontal, categories, categoryOther: plotOther, zoom, timeAxisLayout, textWidths, brushMode, selection: bandSelection, directRange: directEnabled, markContinuity: p.markContinuity, annotations: drawnAnnotations, noteSpans, noteLevels, timeExtent, chartWidth: optionWidth, tickRoom, referenceMarks, categoryValueMarks: plotCategoryValueMarks, rowLabels: plotRowLabels, emptyCategoryLabel, unit, unitPlaces, declaresBars, lang, stacked, explicitStack, areaFill, valueFormat, boundFormat, itemTooltipText: itemTooltipMode ? liveItemText : undefined, axisApplicability: liveAxisApplicability, absentText: liveAbsentText, axisTooltip: liveAxisTooltip, rowPitch, rowLabelWidth: horizontalOptions?.rowLabelWidth, activeCategory, startAlign, extremes, valueLabels, totalUnit, totals: plotTotals, totalText, totalRoomText, segmentText, rightAxis: rightAxisOption, yFit, axisBreak, ...(zoomOnly ? {} : { selectedPointKeys, selectedPointText, exactPointOutline }),
      barStackMeta,
      rowAxisFontSize,
      lowFoot: fitted,
      tooltipSeriesUnit: liveTooltipSeriesUnit,
      tooltipRowName: liveTooltipRowName,
      // Always the live reader: labels declared later must reach a held drawing's first formatter (#3771).
      tooltipRowLabel: liveTooltipRowLabel,
      palette: resolveChartPalette(plotSeries),
    });
  }, [plotEmpty, panelShown, boundsProp, boundLabels, rowGroups, statuses, p.emphasisFocus, p.highlightedValues, plotSeries, displayed, reservedSeriesIds, percent, negativeShares, emptyLabels, previousIds, xType, horizontal, categories, plotOther, zoom, timeAxisLayout, textWidths, brushMode, bandSelection, directEnabled, p.markContinuity, drawnAnnotations, noteSpans, noteLevels, timeExtent, optionWidth, tickRoom, referenceMarks, plotCategoryValueMarks, plotRowLabels, emptyCategoryLabel, unit, unitPlaces, declaresBars, lang, stacked, explicitStack, areaFill, valueFormat, boundFormat, itemTooltipMode, liveItemText, liveAxisApplicability, liveAbsentText, liveAxisTooltip, rowPitch, horizontalOptions?.rowLabelWidth, activeCategory, startAlign, extremes, valueLabels, totalUnit, plotTotals, totalText, totalRoomText, segmentText, rightAxisOption, yFit, axisBreak, selectedPointKeys, selectedPointText, exactPointOutline, barStackMeta, liveTooltipSeriesUnit, liveTooltipRowName, liveTooltipRowLabel, zoomOnly, engineMounted, themeRevision, rowAxisFontSize, fontGeneration, fitted]);
  useLayoutEffect(() => {
    if (plotEmpty) {
      chart.current = null;
      live.current.axisTooltip = undefined;
      return;
    }
    if (!measuresRowLabels) return;
    // Before the instance exists the plot box carries the caption size its engine inherits, so the first draw already has the row
    // axis font (#4426); afterwards the instance's own element stays the source.
    const engine = chart.current;
    const element = engine && !engine.isDisposed?.() ? engine.getDom?.() : undefined;
    const box = element ?? pointChart.current;
    if (box) setRowAxisFontSize(chartAxisFontSize(box));
  }, [plotEmpty, measuresRowLabels, instanceReady, themeRevision, chartWidth, builtOption, live, pointChart]);
  const option = useHeldDrawing(builtOption, declaredPanel !== null, `${lang}:${fontGeneration}`);
  const brushAxis = horizontal ? 'lineY' : 'lineX';
  const brushDrag = useBrushDrag(chart, { brush: option.brush, brushType: brushMode && brushAxis });
  const syncAxisBreak = useCallback((instance: ECharts) => {
    if (!yFit) return;
    // ECharts exposes the laid-out axis scale through its runtime model (not in its public TS surface).
    const model = (instance as unknown as { getModel?: () => { getComponent: (name: string, index: number) => { get: (key: string) => unknown; axis?: { scale?: { getExtent: () => number[] } } } | undefined } }).getModel?.();
    const axis = model?.getComponent('yAxis', 0);
    const [min = 0, max = 0] = axis?.get('scale') ? axis.axis?.scale?.getExtent() ?? [] : [];
    setAxisBreak(min > 0 ? 'bottom' : max < 0 ? 'top' : undefined);
  }, [yFit]);
  useEffect(() => { if (!yFit || plotEmpty) setAxisBreak(undefined); }, [yFit, plotEmpty]);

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

  const publishOnPointClick = p.markSelection?.publishOnPointClick;
  const pointClick = useCallback((params: PointEvent) => {
    if (brushMode || priorResult) return;
    const point = eventPoint(params);
    if (!point) return;
    if (zoomOnly) return;
    const add = addsToSelection(params.event?.event);
    const publish = add || publishOnPointClick !== false;
    const writesSet = setOutput && publish;
    // Local selection resolves the clicked series before the controlled row echoes it. Set output writes
    // after the row replacement, so that replacement cannot erase the new selection's undo step (#2734).
    if (!writesSet) choosePoint(point, { add, publish });
    if (horizontal && onActiveCategoryChange) {
      setPointerRequest(point.x);
      onActiveCategoryChange(point.x, 'pointer');
    }
    if (writesSet) choosePoint(point, { add, publish });
  }, [brushMode, priorResult, eventPoint, zoomOnly, setOutput, publishOnPointClick, choosePoint, horizontal, onActiveCategoryChange]);

  /**
   * Commits a dragged range at once, then shows its action row if that range is now the selection (#4522). A range the menu declines does not
   * scroll, unless it is the range already selected. Nothing waits: a range the URL or the menu takes later does not scroll either, because a
   * missed scroll is harmless and a late one is not.
   */
  const settleDrag = useCallback((range: Selection, commit: () => void) => {
    // Closing the editor hands focus back to its button with a scroll, which would undo the reveal: move focus there first.
    if (rangeEditorOpen) brushToggle.current?.focus({ preventScroll: true });
    flushSync(() => {
      commit();
      // The quick ranges join the action row once the editor is closed, so the row is measured without it.
      setRangeEditorOpen(false);
    });
    const settled = committedSelection.current;
    if (settled?.from === range.from && settled.to === range.to) revealRow(dragActions.current);
  }, [rangeEditorOpen, brushToggle, setRangeEditorOpen]);
  const directGesture = useFrameDirectRange({
    direct, output: frameOutput, outputKey: JSON.stringify([p.chartId, output?.panelId, output?.key]), rangeActions, settleDrag,
    markRange: !priorResult && !outputSuspended && p.markSelection?.range != null,
    clearMark: options => p.markSelection?.onChange({ range: null }, options),
  });
  const onEvents = useMemo(() => ({
    // A hidden panel's option can change before ECharts draws it. Read the axis after the engine update.
    ...(yFit ? { updated: (_: unknown, instance: ECharts) => syncAxisBreak(instance) } : {}),
    brushEnd: (params: { areas?: { coordRange?: [number, number] }[] }, instance: ECharts) => {
      const brushed = params.areas?.[0]?.coordRange;
      instance.dispatchAction({ type: 'brush', areas: [] });
      if (!brushed || outputSuspended || priorResult) return;
      if (xType === 'time') {
        // Same snap as the keyboard path, then clip. A zero-width drag only drops an open confirm.
        const snapped = snapOutward(brushed[0], brushed[1], timeBounds);
        if (!snapped) { rangeActions.snapSelect(null); return; }
        const result = clipToPeriod(snapped, global.from, global.to, compare && canCompare);
        const commit = () => { rangeActions.snapSelect(result); writeRange(result.range); };
        if (result.range) settleDrag(result.range, commit);
        else { commit(); closeEditor(); }
      } else {
        const a = realCategories[Math.max(0, Math.round(brushed[0]))]; const b = realCategories[Math.min(realCategories.length - 1, Math.round(brushed[1]))];
        const next = a && b ? { from: a, to: b } : null;
        if (next) settleDrag(next, () => { rangeActions.categorySelect(next); writeRange(next); });
        else rangeActions.categorySelect(null);
      }
    },
    datazoom: (_: unknown, instance: ECharts) => {
      const dz = (instance.getOption() as { dataZoom?: { start: number; end: number }[] }).dataZoom?.[0];
      if (dz) rangeActions.setZoom([dz.start, dz.end]);
    },
    mousedown: ctrlPress.down,
    click: (params: PointEvent) => { if (!ctrlPress.tail()) pointClick(params); },
    dblclick: (params: PointEvent) => {
      if (zoomOnly || brushMode || !canDrill) return;
      const point = eventPoint(params);
      if (point) {
        setSelectedPointKey(chartPointKey(point));
        activatePoint(point, { source: 'double-click' });
      }
    },
    contextmenu: (params: PointEvent) => {
      const event = params.event?.event;
      if (ctrlPress.menu(event)) {
        // Only a press on a chart point is the chart's: elsewhere the browser keeps its menu.
        if (eventPoint(params)) { event?.preventDefault?.(); pointClick(params); }
        return;
      }
      if (brushMode || !hasPointActions) return;
      const point = eventPoint(params);
      if (point) {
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
  }), [yFit, syncAxisBreak, xType, realCategories, brushMode, zoomOnly, canDrill, activatePoint, hasPointActions, actionsFor, eventPoint, openPointMenu, measureMenuPlot, pointChart, timeBounds, global.from, global.to, compare, canCompare, closeEditor, rangeActions, writeRange, settleDrag, setSelectedPointKey, pointClick, ctrlPress, outputSuspended, priorResult]);

  const selectedFrom = selection?.from; const selectedTo = selection?.to;
  const selectionCounts = useMemo(() => selectedFrom !== undefined && selectedTo !== undefined ? displayed.map(s => {
    const inRange = s.points.filter(([x, y]) => y !== null && (xType === 'time' ? x >= selectedFrom && x < selectedTo : categories.indexOf(x) >= categories.indexOf(selectedFrom) && categories.indexOf(x) <= categories.indexOf(selectedTo)));
    const values = inRange.map(([, y]) => y as number);
    return { s, n: values.length, avg: values.length ? exactMean(values) : null, max: values.length ? Math.max(...values) : null };
  }) : [], [selectedFrom, selectedTo, displayed, xType, categories]);

  const allEqualText = m('chartAllValuesEqual');
  /** ` · 최소` / ` · 최대` after a point that is its series' minimum or maximum, for the keyboard picker (colour is never the only cue). */
  function extremeText(point: ChartPoint) {
    const e = extremes?.get(point.seriesId);
    if (equalIds?.has(point.seriesId) && selectedPoint && chartPointKey(point) === chartPointKey(selectedPoint)) return ` · ${allEqualText}`;
    return e?.min.x === point.x ? ` · ${m('chartMin')}` : e?.max.x === point.x ? ` · ${m('chartMax')}` : '';
  }

  function toggleSeries(s: ChartSeries) {
    const next = new Set(p.visibleSeriesIds ?? allSeries.filter(item => !hidden.has(item.id)).map(item => item.id));
    if (next.has(s.id)) next.delete(s.id); else next.add(s.id);
    if (p.visibleSeriesIds === undefined) setHidden(current => { const updated = new Set(current); if (updated.has(s.id)) updated.delete(s.id); else updated.add(s.id); return updated; });
    p.onVisibleSeriesChange?.([...next]);
  }

  function exportCsv() {
    const header = [
      ...(rowGroups ? [rowGroups.header] : []), 'x', ...visible.map(columnName),
      ...(bounds ? [bounds.labels.lower, bounds.labels.upper].map(label => withUnit(label, unit)) : []),
      ...(statusEnabled ? [m('chartHeaderStatus'), m('chartHeaderReason')] : []),
      ...(categoryValueMarks ? [withUnit(categoryValueMarks.label, unit)] : []),
      ...(rowLabels ? [rowLabels.name] : []),
    ];
    // The table projection verbatim: numbers stay numbers so the formula guard never prefixes them (#297).
    const body = (rows ?? chartRows()).map(([x, values]) => [
      ...(rowGroups ? [rowGroup(rowGroups, x)] : []), categoryTableLabel(x), ...values.map(v => v ?? emptyLabels?.get(x) ?? ''),
      ...(bounds ? [bounds.at(x).lower ?? '', bounds.at(x).upper ?? ''] : []),
      ...(statusEnabled ? [statusParts(x).map(({ name, csvLabel }) => `${name}: ${csvLabel}`).join('\n'), statusParts(x).filter(({ status }) => status.reason).map(({ name, status }) => `${name}: ${status.reason}`).join('\n')] : []),
      ...(categoryValueMarks ? [categoryValueMarks.byCategory.get(x) ?? ''] : []),
      ...(rowLabels ? [rowLabels.byCategory.get(x) ?? ''] : []),
    ]);
    downloadChartCsv({ ...p, unit, context: global }, header, body);
    notify(m(host.inPlatform ? 'chartExportedVisibleCsv' : 'chartExportedVisibleCsvStandalone', { chartId: safeFileName(p.chartId) }));
  }

  const oneHour = global.to ? presetWindow(1, timeBounds, global.to) : null;
  const fourHour = global.to ? presetWindow(4, timeBounds, global.to) : null;
  const fallbackRange: Selection | null = xType === 'category' ? (realCategories.length > 0 ? { from: itemAt(realCategories, 0), to: lastAt(realCategories) } : null) : timeBounds.length >= 2 ? { from: itemAt(timeBounds, 0), to: lastAt(timeBounds) } : null;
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
  }, [canEditRange, setRangeEditorOpen]);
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
  const { stickyNextAnalysisRow, revealWithStickyRow, focusAndQueueReveal, onRangeEditorFocus } = useFrameFocusReveal({ rangeStart, focusRangeForm });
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
    const source = selection ?? preview;
    if (next && canCompare && xType === 'time' && source) {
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

  const legendMarks = plotCategoryValueMarks?.byCategory.size ? plotCategoryValueMarks : undefined;
  const showMinMax = !!extremes?.size;
  // The whole of the data given, not the zoomed part of it.
  const barSlotSummary = useMemo(
    () => plotEmpty ? { marks: [], hasNullBox: false, hasNone: false } : collectBarSlotMarks(plotSeries, displayed, {
      stacked: Boolean(stacked), lanes: drawsLanes, percent: Boolean(percent), horizontal, xType, categories,
    }),
    [plotEmpty, plotSeries, displayed, stacked, drawsLanes, percent, horizontal, xType, categories],
  );
  const absent = useMemo(() => {
    const lineAbsent = horizontal || plotEmpty ? [] : absentStates(lineSlots(plotSeries, displayed));
    const states: ('null' | 'none')[] = [];
    if (!barSlotSummary.hasNullBox && lineAbsent.includes('null')) states.push('null');
    if (barSlotSummary.hasNone || lineAbsent.includes('none')) states.push('none');
    return states;
  }, [horizontal, plotEmpty, plotSeries, displayed, barSlotSummary]);
  /** `full`: the legend that «+N» opens, beside the row that keeps the unit. */
  const legendOf = (full: boolean) => <FrameLegend legend={p.legend} chrome={chrome} side={full || p.legendPlacement === 'side'} compact={compact} horizontal={horizontal}
    unitParts={full || chrome === 'minimal' ? [] : unitParts} unitReserved={!full && chrome !== 'minimal' && unitReserved} ownUnitOf={ownUnitOf} visibleIds={visibleIds} hidden={hidden} toggleSeries={toggleSeries}
    allSeries={allSeries} series={heldSeries} compareSeries={heldCompareSeries} showPeriodGroups={showPeriodGroups}
    currentPeriodId={full ? `${currentPeriodId}-full` : currentPeriodId} previousPeriodId={full ? `${previousPeriodId}-full` : previousPeriodId} bounds={bounds} absent={absent} barNullBox={barSlotSummary.hasNullBox} statusLegend={statusLegend}
    plotCategoryValueMarks={legendMarks} showMinMax={showMinMax} t={t} m={m} />;
  const frameLegend = legendOf(false);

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
  const pointMenuProps = { menu, menuAnchor, menuActions, pointMenuOpen, menuPoint, closePointMenu, m };
  const pointTools = pointControls && <FramePointTools {...pointMenuProps} brushMode={brushMode}
    selectedPoint={selectedPoint} noActions={noActions} points={points} setSelectedPointKey={setSelectedPointKey}
    horizontal={horizontal} onActiveCategoryChange={onActiveCategoryChange} pointEntries={pointEntries}
    itemPointText={itemPointText} labelOf={labelOf} lang={lang} fmtOf={fmtOf} unitOf={unitOf} extremeText={extremeText}
    pointBoundsText={pointBoundsText} statusEnabled={statusEnabled} resolvedStatus={resolvedStatus} choosePoint={choosePoint}
    setOutput={setOutput} urlSet={urlSet} canDrill={canDrill} activatePoint={activatePoint} hasPointActions={hasPointActions}
    openPointMenu={openPointMenu} />;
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
  const confirmPeriod = !priorResult && preview && applyPeriod && xType === 'time' && <div ref={confirmation} role="group" aria-label={m('chartConfirmRange')}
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
      // The next-analysis row focuses and reveals its confirm button itself, above.
      if (p.nextAnalysis) { rangeActions.setPreview(selection); return; }
      flushSync(() => { rangeActions.setPreview(selection); });
      revealRow(confirmation.current);
    },
  } : null;
  // With an output on the next-analysis row, its own items carry «옆에 열기» (and so does the output's chip).
  const besideDays = xType !== 'time';
  const openBeside = host.inPlatform && !previewMode && !priorResult && selection && !(nextAnalysis && output)
    && (besideDays ? host.outputDimension === DATE_SELECTION_DIMENSION : p.canApplyRange !== false) && <OpenBesideMenu range={selection} dayAxis={besideDays} />;
  const applyRange = <>
    {applyRangeAction && <NextAnalysisActionButton action={applyRangeAction} buttonRef={applyRangeButton} />}
    {openBeside}
  </>;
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
    if (p.nextAnalysis) {
      const outputWritten = clearOutput();
      resetPointSelection([]);
      p.markSelection?.onChange({ pointKeys: [], range: null }, { replace: outputWritten });
    } else writeRange(null);
  }}>{t('clear')}</Button>;

  const quickRanges = showKeyboard && <div role="group" aria-label={m('chartQuickRange')} className="flex items-center gap-1">
    {oneHour && <Button type="button" variant="ghost" size="toolbar" disabled={priorResult} onClick={() => commitRange(oneHour)}>{m('chartRange1h')}</Button>}
    {fourHour && <Button type="button" variant="ghost" size="toolbar" disabled={priorResult} onClick={() => commitRange(fourHour)}>{m('chartRange4h')}</Button>}
    <Button type="button" variant="ghost" size="toolbar" disabled={priorResult} onClick={() => commitRange({ from: itemAt(timeBounds, 0), to: lastAt(timeBounds) })}>{t('all')}</Button>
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
  const singleChosenPoint = chosenPoints.length === 1 ? chosenPoints[0]?.point : undefined;
  const pointSelectionActions = !selection && !brushMode && xType === 'category' && singleChosenPoint && typeof selectionActions === 'function'
    ? () => selectionActions({ from: singleChosenPoint.x, to: singleChosenPoint.x })
    : undefined;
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
        {annotateRange}{extraSelectionActions}{pointSelectionActions?.()}{applyRange}
        {equipmentAction && <NextAnalysisActionButton action={equipmentAction} announceReason />}
        {nextSelectionCount > 0 && <span aria-live="polite" className="tabular text-text-secondary">{m('chartSetCount', { count: nextSelectionCount })}</span>}
        {urlSet?.values.length === ANALYSIS_SELECTION_MAX_VALUES && <span role="status" className="text-text-secondary">{shared('chartSetLimit', { limit: ANALYSIS_SELECTION_MAX_VALUES })}</span>}
        {clearSelection}
      </div>
      {confirmPeriod}
    </div>;
    if (nextAnalysisTarget === undefined) return row;
    return nextAnalysisTarget ? createPortal(row, nextAnalysisTarget) : confirmPeriod;
  };
  const rangeForm = rangeEditorOpen && draft && <div role="group" aria-label={m('chartRangeByStartEnd')} className="mb-2 flex flex-wrap items-center gap-2">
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
  const brushTool = !zoomOnly && !outputSuspended && <Popover open={canEditRange && rangeEditorOpen} onOpenChange={setRangeEditorOpen}>
      <PopoverTrigger asChild>{brushButton}</PopoverTrigger>
      {canEditRange && <PopoverContent align="start" aria-label={m('chartRangeByStartEnd')} className="w-max max-w-full"
        onPointerDownOutside={event => { if (brushDrag.wasCancelled(event.detail.originalEvent)) event.preventDefault(); }}
        onOpenAutoFocus={onRangeEditorFocus} onCloseAutoFocus={event => {
          // The range action can move focus to a chip or another control before the overlay unmounts.
          if (!isFocusUnclaimed()) event.preventDefault();
        }}>
        {rangeForm}
        {quickRanges}
        {brushMode && <p className="mt-2 text-xs text-text-secondary">{m('chartBrushHint')}</p>}
      </PopoverContent>}
    </Popover>;
  const brushGestureHint = useChartGestureHint({
    point: !zoomOnly && canSelectPoint,
    drill: !zoomOnly && canDrill && canSelectPoint,
    range: !zoomOnly && !priorResult && !startAlign && !outputSuspended && displayed.some(item => item.points.length > 1),
    brushing: brushMode,
  });
  const gestureHint = direct && !brushMode ? m('chartDirectHint') : brushGestureHint;
  const annotateNote = !previewMode && showAnnotate ? annotateReason : undefined;
  const hasChosenPointLine = !previewMode && !selection && chosenPoints.length > 0;
  const nothingChosen = !pointChosen && !selection && drawnActive === null;
  const extraSummaryHints: ReactNode[] = [];
  if (!previewMode && showSummary && fit?.extra === false) {
    if (!nothingChosen) {
      if (drawnActive !== null && (!!selection || hasChosenPointLine)) extraSummaryHints.push(`${m('chartActiveRow')}: ${labelOf(drawnActive)}`);
      if ((rowGroups || statusEnabled) && selectedPoint && (!!selection || hasChosenPointLine || drawnActive !== null)) {
        const st = resolvedStatus(selectedPoint);
        const seriesName = allSeries.find(s => s.id === selectedPoint.seriesId)?.name;
        extraSummaryHints.push(`${labelOf(selectedPoint.x)} · ${seriesName ?? ''}${st ? `: ${st.label}${st.reason ? ` (${st.reason})` : ''}` : ''}`);
      }
      const bText = bounds && selectedPoint && !previousIds.has(selectedPoint.seriesId) ? boundText(bounds, selectedPoint.x, readBound) : '';
      if (bText) extraSummaryHints.push(m('chartCurrentBounds', { bounds: bText }));
      if (selectedSeries && equalIds?.has(selectedSeries.id)) extraSummaryHints.push(`${selectedSeries.name}: ${allEqualText}`);
      if (selectedSeries && selectedExtremes) extraSummaryHints.push(`${selectedSeries.name}: ${m('chartMin')} ${xType === 'time' ? labelOf(selectedExtremes.min.x) : selectedExtremes.min.x} ${valueWithUnit(fmtOf(selectedSeries)(selectedExtremes.min.value), unitOf(selectedSeries))} · ${m('chartMax')} ${xType === 'time' ? labelOf(selectedExtremes.max.x) : selectedExtremes.max.x} ${valueWithUnit(fmtOf(selectedSeries)(selectedExtremes.max.value), unitOf(selectedSeries))}`);
      if (selection && selectionCounts.length > 0) {
        const stats = selectionCounts.map(c => `${c.s.name}: n=${c.n}${c.avg !== null && c.max !== null ? ` · avg ${valueWithUnit(averageOf(c.s)(c.avg), unitOf(c.s))} · max ${valueWithUnit(fmtOf(c.s)(c.max), unitOf(c.s))}` : ''}`);
        if (selectionCounts.every(c => c.n === 0)) stats.push(m('chartNoValuesInRange'));
        extraSummaryHints.push(stats.join(' · '));
      }
    }
    if (omittedAnnotations > 0) extraSummaryHints.push(m('chartAnnotationsOmitted', { count: omittedAnnotations }));
  }
  const hints: (ReactNode | false | undefined)[] = [gestureHint, fit?.hints === 0 && annotateNote, ...extraSummaryHints];
  const inlineHeading = zoomOnly ? <div className="min-w-0">
    <h3 id={titleId} className="t-card-title">{p.title}</h3>
    {p.legendCaption != null && <div className="t-caption">{p.legendCaption}</div>}
  </div> : <ChartHeading titleId={titleId} title={p.title} description={p.description} hints={hints} descriptionId={gestureDescriptionId} metricVersion={p.metricVersion}
    compact={compact || compactChrome} hideTitle={(compactChrome || queryPanel !== null) && !p.headingInToolbar} />;
  const lockDockRange = docked && declaredPanel !== null && priorResult;
  const rangeLockReason = lockDockRange ? m('chartPreviousRangeLocked') : undefined;
  const rangeLockNote = rangeLockReason ? <span id={rangeLockReasonId} className="sr-only">{rangeLockReason}</span> : null;
  const toolbar = <ChartInteractionToolbar chartTitleId={titleId} compact={compactTools} reserveCorner={!docked && analysisSection !== null}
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
    brush={direct ? undefined : brushTool}
    reset={zoomOnly ? <>
      <ChartZoomButton label={m('laneZoomReset')} icon={RotateCcw} onClick={resetLocal} disabled={lockDockRange} reason={rangeLockReason} reasonId={rangeLockReasonId} />
      {rangeLockNote}
    </> : <>
      <Button type="button" variant={chartToolVariant(compactTools)} size={toolbarButtonSize} aria-label={m('chartReset')} title={rangeLockReason ?? m('chartReset')} aria-describedby={rangeLockReason ? rangeLockReasonId : undefined} disabled={priorResult || lockDockRange} onClick={() => { resetLocal(); if (direct?.value) direct.onChange(null); }}><RotateCcw className="size-3.5" aria-hidden />{!compactTools && <span className="t-chart-tool">{m('chartReset')}</span>}</Button>
      {rangeLockNote}
    </>}
    compare={canCompare && <Button type="button" variant={chartToolVariant(compactTools, compare)} size={toolbarButtonSize} aria-label={m('chartCompare')} title={m('chartCompare')} aria-pressed={compare} disabled={priorResult} onClick={toggleCompare}><GitCompare className="size-3.5" aria-hidden />{!compactTools && <span className="t-chart-tool">{m('chartCompare')}</span>}</Button>}
    annotate={showAnnotate && <Button type="button" ref={annotateButton} variant={chartToolVariant(compactTools)} size={toolbarButtonSize} aria-label={m('chartAnnotate')} aria-describedby={annotateReason ? annotateReasonId : undefined} disabled={!selection || !!annotateReason}
      title={annotateReason ?? (selection ? m('chartAnnotate') : m('chartAnnotateBrushFirst'))} onClick={editor.openEditor}><MessageSquarePlus className="size-3.5" aria-hidden />{!compactTools && <span className="t-chart-tool">{m('chartAnnotate')}</span>}</Button>}
    table={zoomOnly && !docked ? undefined : { shown: showTable, toggle: () => setShowTable(open => !open), buttonRef: tableToggle }}
    exportCsv={canExport ? exportCsv : undefined}
    exportDisabled={priorResult}
    exportTools={canExport && <>
      {p.imageCopy && <ChartImageCopyButton disabledReason={imageDisabledReason} standalone={p.exportActions} onOutcome={host.notify} fileName={`${safeFileName(p.chartId)}.png`} capture={captureImage} />}
      {p.imagePrint && <ChartImagePrintButton disabledReason={imageDisabledReason} standalone={p.exportActions} onOutcome={host.notify} title={() => document.getElementById(titleId)?.textContent ?? ''} capture={captureImage} />}
    </>}
    secondary={(!zoomOnly || docked) && <>
      {direct && brushTool}
      {pointToolsInMore && !priorResult && pointTools}{!priorResult && p.extraActions}
      {chrome === 'minimal' && frameLegend}
      <p className="border-t border-border-subtle pt-2 text-text-secondary">{localStateNote}</p>
    </>} secondaryOpen={panelToolsOpen} onSecondaryOpenChange={setPanelToolsOpen} />;
  const basisChoices = basisActivation && basisDrill?.choices(basisActivation.value, basisActivation.point);
  const rememberedBasis = basisActivation && basisDrill?.current(basisActivation.value);
  return <section ref={frameRef} {...fillChosen(size === 'fill' && chrome === 'standard' && !nothingChosen)} role="region" aria-labelledby={titleId} data-fill-tip-id={gestureDescriptionId} data-analysis-chart={analysisSection ? '' : undefined} className={cn(compactChrome && 'group/chart', 'relative flex min-w-0 flex-col rounded-lg border border-border-subtle bg-surface-card elevation-panel', size === 'fill' && (chrome === 'standard' ? 'h-full min-h-min' : FILL_CARD_CLASS), (docked || (compactEmbedded && !zoomOnly)) && 'rounded-none border-0 shadow-none')}>
    <AnalysisChartPart enabled={analysisSection !== null}>
      {previewMode ? <h3 id={titleId} className="sr-only">{p.title}</h3> : dockHead?.toolbar ? <>
        <h2 id={titleId} className="sr-only">{p.title}</h2>
        {zoomOnly && p.legendCaption != null && <p className="t-caption px-2">{p.legendCaption}</p>}
        {(p.description || hints.some(Boolean)) && dockHead.description && createPortal(
          <InfoTip label={m('chartDescription')} descriptionId={gestureDescriptionId} data-fill-tip={gestureDescriptionId}>{chartDescriptionContent(p.description, hints)}</InfoTip>, dockHead.description,
        )}
        {createPortal(<DockChartToolbarWidth.Provider value={stripWidth ?? null}>{toolbar}</DockChartToolbarWidth.Provider>, dockHead.toolbar)}
      </> : toolbar}
      {annotateNote && <p {...fillPart('hint')} id={annotateReasonId} hidden={fit?.hints === 0} className="px-2 py-0.5 text-xs text-text-secondary">{annotateReason}</p>}
      {!previewMode && !pointToolsInMore && pointTools && <div className="px-4 pt-1">{pointTools}</div>}
      {menuAnchor && <FrameAnchoredPointMenu {...pointMenuProps} />}
      {chrome === 'full' && frameLegend}
      {chartNotes}
    </AnalysisChartPart>
    <AnalysisChartPart enabled={analysisSection !== null} body bounded={chrome === 'standard' && size === 'fill'} floor={fit !== null}>
    {allSeries.length > 0 && visible.length === 0 && <>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <p role="status" className="text-text-secondary">{m('chartAllSeriesOff')}</p>
        {!previewMode && <Button ref={showAllButton} type="button" variant="secondary" size="toolbar" onClick={showAllSeries}><Eye className="size-3.5" aria-hidden />{m('chartShowAll')}</Button>}
      </div>
    </>}
    {chrome === 'minimal' && <ChartUnitLine parts={unitParts} reserve={unitReserved} compact={compact} place="row" />}
    <ChartLegendLayout enabled={chrome === 'standard' && (p.legend !== false || plotLegendCaption != null || legendMarks !== undefined || showMinMax || unitParts.length > 0 || unitReserved)} keys={p.legend !== false} fill={size === 'fill'} floor={size === 'fill' && !fit} placement={p.legendPlacement} fit={fit} full={() => legendOf(true)} legend={frameLegend} caption={plotLegendCaption}>
    {/* Keep the plot container in place when its contents switch so focus can stay on it. */}
    {plotEmptyLabel !== undefined ? <div ref={plotTarget} data-chart-plot="" hidden={fit?.table?.place === 'instead'} tabIndex={-1} role="group" aria-label={plotEmptyLabel} id={plotEmptyReasonId} className="px-2">
      <StateMessage compact tone="neutral" icon={<ChartNoAxesColumn className="size-4" aria-hidden />} title={plotEmptyLabel} />
    </div> : <div ref={attachPlot} {...fillPart('plot')} data-chart-plot="" hidden={fit?.table?.place === 'instead'} className={cn('px-2', docked && 'pt-2', basisDrill && 'relative', size === 'fill' && fillPlotClass, rowPitch !== undefined && 'overflow-y-auto scrollbar-panel')}
      // eslint-disable-next-line shadcn/no-inline-styles -- the scroll window is the given height at runtime
      style={rowPitch !== undefined && size !== 'fill' ? { maxHeight: viewportHeight } : size === 'fill' && chrome === 'standard' ? { minHeight: fit ? fit.plotBox : fillFloor } : size === 'fill' && loweredFill ? { minHeight: fillMin } : undefined} role={plotPointControls ? 'group' : undefined} aria-label={plotPointControls ? m('chartPointsGroup') : undefined} tabIndex={plotPointControls && !priorResult ? 0 : -1}
      aria-describedby={gestureHint ? gestureDescriptionId : undefined}
      // A Ctrl+primary press off the points is not the chart's (macOS Ctrl+click): the browser keeps its menu.
      onContextMenu={event => { if (hasPointActions && !isCtrlPrimaryClick(event.nativeEvent)) event.preventDefault(); }}
      onPointerDownCapture={brushMode ? brushDrag.start : undefined}
      onKeyDown={event => {
        if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && hasPointActions) {
          event.preventDefault();
          if (!brushMode && selectedPoint && !noActions) {
            openPointMenuAtMark(selectedPoint);
          }
        }
        if (event.key === 'Enter' && canDrill && selectedPoint && !brushMode) {
          event.preventDefault();
          activatePoint(selectedPoint, { reveal: true });
        }
      }}><EChartInternal option={option} height={height} onEvents={onEvents}
        onInit={c => { live.current.axisTooltip = trackAxisTooltip(c); }}
        onReady={c => { chart.current = c; setDirectChart(c); setChartWidth(c.getWidth()); setInstanceReady(v => v + 1); syncAxisBreak(c); }} onMeasureWidth={reportWidth} onResize={setChartWidth}
      markContinuity={p.markContinuity}
      brushCursor={zoomOnly && p.markContinuity ? undefined : brushMode ? { brushType: brushAxis, brushMode: 'single' } : { brushType: false }}
      ariaLabel={`${typeof p.title === 'string' ? p.title : p.chartId}: ${visible.map(s => s.name).join(', ')}`} />
      {directLayer && directChart && <ChartDirectRange chart={directChart} categories={categories} brushing={brushMode} {...directGesture} />}
      {basisDrill && basisChoices && <ChartDrillBasisMenu anchor={basisActivation?.anchor} choices={basisChoices}
        current={basisChoices.some(choice => choice.id === rememberedBasis) ? rememberedBasis ?? undefined : undefined}
        onClose={() => setBasisActivation(null)} onCancel={() => pointChart.current?.focus({ preventScroll: true })}
        onPick={basis => {
          const mark = resolveBasisMark();
          if (basisActivation && mark && measureBasis(mark.seriesId, mark.index)) basisDrill.enter(basisActivation.value, basis, basisActivation.point);
          else setBasisActivation(null);
        }} />}
    </div>}

    </ChartLegendLayout>
    {!plotEmpty && hideEmptyCategories && <p role="status" className={hiddenCategories ? 'px-2 py-0.5 text-xs text-text-secondary' : 'sr-only'}>
      {hiddenCategories && m(hiddenCategories.size === 1 ? 'chartEmptyRowHidden' : 'chartEmptyRowsHidden', { count: formatNumber(hiddenCategories.size, lang) })}
    </p>}
    {!plotEmpty && roundedParts && <p id={roundingNoteId} className="px-2 py-0.5 text-xs text-text-secondary">{m('chartRoundingNote')}</p>}
    {!previewMode && !selection && chosenPoints.length > 0 && <p aria-live="polite" className="px-2 py-0.5 text-xs text-text-secondary break-keep">
      {chosenPoints.map(entry => {
        const { point, series } = entry;
        const itemText = itemPointText(entry);
        if (itemText) return itemText;
        const value = point.value === null ? absentLabel('null', lang) : valueWithUnit(fmtOf(series)(point.value), unitOf(series));
        return `${labelOf(point.x)} · ${series.name} · ${value}`;
      }).join(' / ')}
    </p>}

    {rows && <FrameTable fit={fit} rows={rows} titleId={!plotEmpty && roundedParts ? `${titleId} ${roundingNoteId}` : titleId} rowGroups={rowGroups} xType={xType} fmt={fmt} visible={visible}
      columnName={columnName} totals={totals} totalName={totalName} unit={unit} bounds={bounds} statusEnabled={statusEnabled}
      categoryValueMarks={categoryValueMarks} rowLabels={rowLabels} categoryTableLabel={categoryTableLabel} tableFormat={tableFormat}
      emptyLabels={emptyLabels} absentText={tableAbsentText} formatTotal={formatTotal} formatBound={formatBound} missingText={missingText} statusParts={statusParts} formatMark={formatMark} m={m}
      pointSelection={p.markSelection && !priorResult ? { pointKeys, selectedPointKeys, choosePoint } : undefined} />}

    {canExport && !host.inPlatform && <span role="status" className={host.status ? 'px-2 text-xs text-text-muted' : 'sr-only'}>{host.status}</span>}
    {!previewMode && showSummary && <FrameSummary actionsRef={dragActions} summaryFocusable={summaryFocusable} quietSummary={quietSummary} compactChrome={compactChrome}
      quietRest={quietRest} fit={fit} nothingChosen={nothingChosen} hasChosenPointLine={hasChosenPointLine} preview={preview} drawnActive={drawnActive} labelOf={labelOf} rowGroups={rowGroups}
      statusEnabled={statusEnabled} selectedPoint={selectedPoint} allSeries={allSeries} resolvedStatus={resolvedStatus}
      bounds={bounds} previousIds={previousIds} readBound={readBound} selectedSeries={selectedSeries} equalIds={equalIds}
      allEqualText={allEqualText} selectedExtremes={selectedExtremes} fmtOf={fmtOf} averageOf={averageOf} unitOf={unitOf} selection={selection}
      xType={xType} fmt={fmt} selectionCounts={selectionCounts} nextAnalysis={nextAnalysis} rangeEditorOpen={rangeEditorOpen}
      quickRanges={quickRanges} annotateRange={annotateRange} applyRange={applyRange} extraSelectionActions={extraSelectionActions}
      clearSelection={clearSelection} clipNotice={clipNotice} confirmPeriod={confirmPeriod} canAnnotate={canAnnotate}
      editor={editor} noteFormRef={watchNoteForm} notesButtonRef={notesButton} annotationAlert={annotationAlert} omittedAnnotations={omittedAnnotations}
      priorResult={priorResult} t={t} m={m} />}

    <ChartTrustFooter trust={p.trust} assessments={p.assessments} metricVersion={docked ? p.metricVersion : undefined} singleLine={docked} />
    </AnalysisChartPart>
    {!previewMode && !priorResult && nextAnalysis && !outputSuspended && (selection || urlSet || selectedPointKeys.length > 0) &&
      <NextAnalysisItems chartId={p.chartId} output={output} selection={selectionOutput.selection}
        pointDrill={!setOutput && !selection && chosenPoints.length > 0 && p.nextAnalysisPointDrill ? {
          level: p.nextAnalysisPointDrill.level,
          options: singleChosenPoint && p.nextAnalysisPointDrill.options
            ? value => p.nextAnalysisPointDrill?.options?.(value, singleChosenPoint) : undefined,
          onEnter: singleChosenPoint && p.nextAnalysisPointDrill.onEnter
            ? enter => p.nextAnalysisPointDrill?.onEnter?.(singleChosenPoint, enter) : undefined,
          value: singleChosenPoint ? p.nextAnalysisPointDrill.value(singleChosenPoint) : null,
        } : undefined}
        localActions={[rowsAction, ...plainSelectionActions, applyRangeAction, equipmentAction].filter(action => action !== null)}
        renderRow={renderNextAnalysisRow} />}
    {!priorResult && rowsOpen && !rowsOwnerChanged && rowsDeclaration && rowsSelection &&
      <NextAnalysisRowsDrawer chartId={p.chartId} declaration={rowsDeclaration} selection={rowsSelection} formatRange={formatRowsRange}
        returnFocus={rowsOpen.returnFocus} returnFocusRef={rowsButton} onClose={() => setRowsOpen(null)} />}
  </section>;
}
