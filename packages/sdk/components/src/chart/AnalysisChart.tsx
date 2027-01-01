import { createPortal } from 'react-dom';
import { usePanelPreview } from '../workspace/panelPreview';
import { DockChartToolbarWidth, useDockChartHead } from '../dock/DockChartHead';
import { ChartGestureHint, ChartInteractionToolbar, useChartGestureHint } from './ChartInteractionToolbar';
import { fillChosen, fillPart, fittedTable, usePanelFit } from './usePanelFit';
import { chartToolVariant, type ChartChromeOptions } from './chartChrome';
import { useChartContextKey } from './chartContextKey';
import { LazySankeyChart } from './LazySankeyChart';
import type { SankeySpec } from './sankeySpec';
import type { ChartBounds, ChartBoundLabels } from './chartBounds';
import { BrushIcon, ChevronDown, ChevronUp, RotateCcw, Play, ExternalLink } from 'lucide-react';
import type { ChartTrust } from '../state/trustFormat';
import { useBrushDrag } from './brushDrag';
import { brushOptions, followedChartKey, isBrushableKind, isSingleSelectKind, warnMissingChartUnit } from './analysisChartShared';
import { absentLabel, absentStates } from './chartApplicability';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useI18n, useMessages, usePlatformOptional, usePreferenceController, usePreferenceState } from '@ap/kernel';
import { Button, Checkbox, cn, InfoTip, isFocusUnclaimed } from '@ap/ui';
import type { Assessment, Reaggregation } from '@ap/contracts';
import { CHART_MESSAGES } from './messages';
import { useThemeRevision, type ThemeColorToken } from '@ap/ui/theme';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { EChart, EChartInternal, token } from './EChart';
import { downloadChartCsv } from './analysisChartCsv';
import { ChartImageCopyButton, ChartImagePrintButton, ImageActionStatus, useImageActionGate, type ChartExportActionsPolicy } from './ChartImageCopyButton';
import { echartImageBlob } from './chartImageCopy';
import { safeFileName } from '../table/download';
import { chartData, chartColors as colors, cellKey as keyOf, heatmapNullLabel, heatmapReadingDetail, heatmapSlots, heatmapVisibleReading, type ChartRow } from './analysisChartData';
import { rowKey } from './analysisChartShared';
import { AbsentKey } from './AbsentKey';
import { KindLegend } from './KindLegend';
import { buildDonutOption } from './donutOption';
import { othersIn, type PlotFoot } from './chartTextFit';
import { DonutCentre, DonutLegendLabel } from './DonutTexts';
import { buildHeatmapOption, heatmapColumnTimes, heatmapRamp, type HeatmapCategory, type HeatmapCell, type HeatmapSpec } from './heatmapOption';
import { heatmapMinCanvasHeight } from './analysisChartGeometry';
import { isTimeScatter } from './scatterTimeAxis';
import { bindScatterTimeView, type ScatterTimeViewBinding } from './scatterTimeView';
import { chartKeymap, readChartKeys } from './input/chartKeymap';
import type { TimelineView } from './timeline/timelineView';
import { drawsOlderOption, usePlotFit } from './usePlotFit';
import { HeatmapColumnAxisContext, HeatmapGridContext, chartGridRect, heatmapHoverByDom, heatmapTooltipPosition, isHeatmapSizedByEngine, revealHeatmapRow, visibleHeatmapRows } from './heatmapGridContext';
import { CHART_HEIGHTS, CHART_MARKS } from './chartMarks';
import { addsUp, chartPrecision, roundingShows, shareNumber, sharePrecision, sharesRound, valueWriter } from './chartNumbers';
import { categoryOtherBlocked, categoryOtherWarning, validCategoryTopN, type CategoryTopN } from './categoryTopN';
import { AnalysisSectionContext, resolveAnalysisChartSize, analysisChartHeight, fillChartHeight, FILL_CARD_CLASS, FILL_PLOT_CLASS, type ChartSize } from '../archetypes/AnalysisSectionContext';
import { useElementSize } from '../state/useElementSize';
import { HeatmapEmptyNames } from './HeatmapEmptyNames';
import { ChartUnitLine } from './ChartUnitLine';
import { bareUnit, placeUnits, unitLineText, unitTexts, valueWithUnit, withUnit } from './chartUnit';
import { HeatmapRampLegend, WhenShown } from './chartLegendText';
import { CHART_LEGEND_ITEM, CHART_LEGEND_ROW, ChartLegendLabel, ChartLegendSample, ChartStatusLegend, ChartStatusSample, type LegendEdgeMark } from './ChartStatusLegend';
import { ChartStatusText } from './ChartStatusText';
import { distinctStatuses, statusBorderColor, statusColor, statusKey, statusLabel, statusText, type ChartStatus } from './chartStatus';
import { AnalysisChartPart, chartDescriptionContent, ChartHeading, ChartTrustFooter, ChartLegendLayout } from './analysisChartFrameParts';
import { DeclaredQueryPanelContext, useEmbeddedChrome, useInWorkspacePanel, WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { useHeldDrawing, useSameValue } from './chartDrawing';
import { createTextWidths, useChartFontGeneration } from './chartTextMeasure';
import { usePanelShown } from './usePanelShown';
import type { ChartRowGroups } from './chartRowGroups';
import { HEATMAP_CATEGORY_TOKENS } from './heatmapCategories';
import { type ChartReferenceOptions } from './referenceMarks';
import { releaseFocusLater } from '../state/releaseFocusLater';
import { fittedSplit, type FittedSplit } from './valueAxisTicks';
import { itemAt } from '../itemAt';
import { addsToSelection, useCtrlPrimaryPress, type PointerGesture } from '../selectionGesture';

/** ECharts series mouse event; `event.event` is the native event. */
type PlotEvent = { componentType?: string; seriesIndex: number; dataIndex: number; event?: { event?: PointerGesture & { preventDefault?: () => void } } };
type BrushMark = { key: string; y?: string };
type PendingBrush = { kind: 'idle' | 'invalidated' } | { kind: 'pending'; marks: BrushMark[] };
type TablePick =
  | { kind: 'none' }
  | { kind: 'pending' }
  | { kind: 'tableOnly' }
  | { kind: 'picked'; key: string };

const TABLE_PICK_NONE: TablePick = { kind: 'none' };
const TABLE_PICK_PENDING: TablePick = { kind: 'pending' };
const TABLE_PICK_ONLY: TablePick = { kind: 'tableOnly' };

function isTablePickActive(pick: TablePick, onlySelected: ChartRow | undefined, canPrefer: boolean): boolean {
  if (!canPrefer || !onlySelected) return false;
  switch (pick.kind) {
    case 'none':
    case 'tableOnly':
      return false;
    case 'pending':
      return onlySelected.value !== null;
    case 'picked':
      return onlySelected.key === pick.key;
  }
}

function nextTablePick(pick: TablePick, onlySelected: ChartRow | undefined, canPrefer: boolean, hasSelection: boolean): TablePick {
  if (!canPrefer) return TABLE_PICK_NONE;
  switch (pick.kind) {
    case 'none':
    case 'tableOnly':
      return pick;
    case 'pending':
      if (onlySelected && onlySelected.value !== null) return { kind: 'picked', key: onlySelected.key };
      return hasSelection ? TABLE_PICK_ONLY : TABLE_PICK_NONE;
    case 'picked':
      return onlySelected?.key === pick.key ? pick : TABLE_PICK_NONE;
  }
}

function sameTablePick(a: TablePick, b: TablePick): boolean {
  return a.kind === b.kind && (a.kind !== 'picked' || b.kind !== 'picked' || a.key === b.key);
}

export type DonutSlice = { id: string; label: string; value: number; color?: ThemeColorToken };
export type DonutSpec = {
  kind: 'donut'; slices: DonutSlice[];
  categoryTopN?: CategoryTopN;
  /** Set to 'sum' to allow categoryTopN to group omitted values. */
  reaggregation?: Reaggregation;
  /** Known denominator; excess is Unclassified. A denominator below the sum falls back to the sum. */
  total?: number;
  /** Defaults to 5, clamps to 2..5 including Other; Unclassified is always separate. */
  maxSlices?: number;
  centerLabel?: string;
  valueFormat?: (v: number) => string;
  /** Explicit drill from Details only; canvas clicks select. */
  onSliceClick?: (id: string) => void;
  /** Follows this slice until a local click or Reset; a changed value resumes following, as for TopNBarSpec. */
  selectedId?: string | null;
  /** Selection only, separate from Details. Clearing or selecting a synthetic aggregate reports null. */
  onSelectedChange?: (id: string | null) => void;
};
export type ScatterPoint = {
  id: string; /** On a time axis, epoch ms. */ x: number | null; y: number | null; group?: string; label?: string;
  /** Category mode only: a cell in xCategories.order; x is ignored. */
  category?: string;
  /** Consumer-given judgement, never inferred by the SDK. */
  status?: ChartStatus;
};
export type ScatterSpec = ChartReferenceOptions & {
  kind: 'scatter'; points: ScatterPoint[]; xUnit: string; xLabel: string; yLabel: string;
  /** Display text for a non-null y reading, without its unit. The x reading and the bounds keep the chart's own digits; status and CSV stay raw. */
  valueFormat?: (v: number) => string;
  /** False leaves out the title of the x axis, where a chart above says it already; the plot gets its line. Tooltip, table and CSV keep the label. */
  xTitle?: false;
  selectedId?: string | null;
  /** Selection only, separate from Details. Clicking a point reports its id; Reset reports null. */
  onSelectedChange?: (id: string | null) => void;
  /** Opt-in calmer dense scatter; table, CSV and summary remain unchanged. */
  density?: 'default' | 'quiet';
  groups?: { id: string; label: string; color?: ThemeColorToken; soft?: boolean }[];
  referenceLines?: { axis: 'x' | 'y'; value: number; label: string }[];
  onPointClick?: (id: string) => void;
  xCategories?: {
    /** Left-to-right cells; points outside this order are diagnosed and dropped. */
    order: readonly string[];
    /** Consecutive group spans and short cell labels, also used in table/CSV/summary. */
    groups?: ChartRowGroups;
    /** Stable id-hash spread as a fraction of cell width; clamped to [0, 0.9], default 0.6. */
    jitter?: number;
    bounds?: ChartBounds;
    /** Defaults: Upper bound / Lower bound / Bound range (localized). */
    boundLabels?: ChartBoundLabels;
  };
};
/** A scatter over time: the `x` of the points and of the marks on that axis is epoch ms, as the bars of a `Timeline` have it, so there is no unit. */
export type TimeScatterSpec = Omit<ScatterSpec, 'xUnit' | 'xCategories'> & {
  xType: 'time'; xUnit?: undefined; xCategories?: undefined;
  /** Shows the same period as this timeline view (`useTimelineView`), outside React. Omitted, all points. */
  timeView?: TimelineView;
};
export type BoxStats = {
  /** Caller-owned whisker endpoints: extrema for minMax, outermost inliers within Tukey fences for tukey. */
  min: number; q1: number; median: number; q3: number; max: number; outliers?: number[]; n?: number;
};
export type BoxPlotSpec = ChartReferenceOptions & {
  kind: 'boxPlot'; groups: { id: string; label: string; stats: BoxStats | null }[];
  selectedId?: string | null;
  /** Changes the description and validates endpoints; never infers observations or quartiles. */
  whisker: 'minMax' | 'tukey'; referenceLines?: { value: number; label: string }[];
  /** Display text for a statistic or outlier, without its unit. Without it the chart decides the digits; `n` and CSV stay whole and raw. */
  valueFormat?: (v: number) => string;
  onGroupClick?: (id: string) => void;
};
export type ParetoSpec = ChartReferenceOptions & {
  kind: 'pareto'; items: { id: string; label: string; value: number }[];
  categoryTopN?: CategoryTopN;
  /** Set to 'sum' to allow categoryTopN to group omitted values. */
  reaggregation?: Reaggregation;
  selectedId?: string | null;
  /** Finite fraction in (0,1], default 0.8. */
  cumulativeTarget?: number;
  /** Total displayed cap including Other; floors and clamps to at least 2, default 10. */
  maxItems?: number; onItemClick?: (id: string) => void;
  /** Display text for a value or the total, without its unit. Without it the chart decides the digits; shares and CSV do not use it. */
  valueFormat?: (v: number) => string;
};
export type TopNBarItem = { id: string; label: string; value: number; colorToken: ThemeColorToken };
export type TopNBarSpec = ChartReferenceOptions & {
  kind: 'topNBar'; items: TopNBarItem[];
  categoryTopN?: CategoryTopN;
  /** Set to 'sum' to allow categoryTopN to group omitted values. */
  reaggregation?: Reaggregation;
  legend?: { label: string; colorToken: ThemeColorToken }[];
  /** Display text for a value, without its unit. Without it the chart decides the digits; CSV stays raw. */
  valueFormat?: (v: number) => string;
  topN?: number; expanded?: boolean; defaultExpanded?: boolean;
  onExpandedChange?: (next: boolean) => void; hideWhenEmpty?: boolean;
  onItemClick?: (id: string) => void;
  /**
   * The item the page currently shows (for example the one an address names). Present → the chart follows it: its bar is the selection
   * whenever it is drawn (also when rows arrive or N grows later); while it is not drawn but is a valid input item, the selection summary
   * names it as outside the drawn top N. A click, Reset or brush makes the selection local until this value or the global Context
   * changes, which returns to following. `null` follows nothing (no selection). Absent → selection is local only, as before.
   */
  selectedId?: string | null;
};
export type HistogramBin = { start: number; end: number; count: number };
export type HistogramSpec = ChartReferenceOptions & {
  kind: 'histogram'; xUnit: string; xLabel: string;
  /** Display text for a bin edge, without its unit. Without it the bins' own step decides the digits; counts and CSV do not use it. */
  valueFormat?: (v: number) => string;
  /** Minimum count-axis ceiling. Useful when comparing subsets on a common count scale. */
  yMax?: number;
  /** Retain marks with stable identities across compatible updates. Geometry draws at its final value. */
  markContinuity?: boolean;
  selectedBin?: { start: number; end: number } | null;
  referenceLines?: { id: string; value: number; label: string; tone?: ChartStatus['tone'] }[];
  /** Consumer judgement only; never inferred from reference lines. */
  binStatus?: (bin: HistogramBin) => ChartStatus | undefined;
} & (
  { bins: HistogramBin[]; values?: never; binning?: never }
  | { bins?: never; values: number[]; binning?: { width?: number; count?: number; domain?: [number, number] } }
);
/** The kinds drawn here; `sankey` has its own chunk (`sankeyChunk.ts`). */
type PublishedSpec = HeatmapSpec | DonutSpec | ScatterSpec | BoxPlotSpec | ParetoSpec | TopNBarSpec | HistogramSpec;
export type CategoryChartSpec = PublishedSpec | TimeScatterSpec;
/** `TimeScatterSpec` is given beside these: `kind: 'scatter'` tells a menu that it has a `ScatterSpec`. */
export type ChartSpec = PublishedSpec | SankeySpec;
export type AnalysisChartProps = ChartChromeOptions & {
  chartId: string; title: ReactNode; description?: ReactNode; metricVersion?: string; unit: string;
  /** Trust footer: the response `Trust` (shown via `DataTrustIndicator`, details in popover), `null` (no footer), or an already formatted `{ source, updated, coverage }` text triple (moved into the trust detail popover). */
  trust?: ChartTrust;
  /** Response `assessments` paired with `trust` so confirmed problems show as a warning label in the chart footer. */
  assessments?: Assessment[];
  height?: number; size?: ChartSize; emptyText?: string; spec: Exclude<ChartSpec, ScatterSpec> | (ScatterSpec & { xType?: undefined }) | TimeScatterSpec;
  /** Overrides the default empty text in the plot body and hides the legend while shown. */
  emptyContent?: ReactNode;
  /** Shows the selection summary strip below the chart (default true). Pass false when an owning surface already summarizes the selection. */
  showSelectionSummary?: boolean;
  /**
   * Controls the displayed selection. Keep the opaque keys from onChange and return them unchanged.
   * Omit keys to follow the spec's initial selection, or pass [] to clear it. A set with a missing mark
   * displays no selection. Restoration never invokes activation or Details.
   */
  markSelection?: {
    keys?: readonly string[];
    onChange: (keys: readonly string[]) => void;
    /** Takes over a heatmap's configured canvas click activation so both changes can be committed together. */
    onCellActivate?: (cell: Pick<HeatmapCell, 'x' | 'y'>, keys: readonly string[]) => void;
  };
  /** Adds a `이미지 복사` button (PNG to the clipboard, or a download when the clipboard is unavailable), shown only when the current menu manifest enables `features.export`. */
  imageCopy?: boolean;
  /** Adds a `인쇄` button: the same image as `imageCopy`, printed under the chart's title. Shown only when the current menu manifest enables `features.export`. */
  imagePrint?: boolean;
  /**
   * Outside a platform only (#1953 B): the chart renders with `I18nProvider` alone, and this opens its `내보내기` (CSV), `imageCopy` and `imagePrint`
   * buttons (default off, `exportAllowed: true` opens them) and says where their result text goes (`notify`, default a status line beside the button).
   * Inside a `PlatformProvider` it is ignored and the menu's `features.export` decides; it never widens a menu's permission.
   */
  exportActions?: ChartExportActionsPolicy;
};

const CHART_KEYS_PREFERENCE = ['chartKeys'] as const;

export function AnalysisChart(p: AnalysisChartProps) {
  return p.spec.kind === 'sankey' ? <LazySankeyChart {...p} spec={p.spec} /> : <CategoryChart {...p} spec={p.spec} />;
}

/** Kind-specific chart selection is local by default. Activation and Details are explicit consumer callbacks. */
function CategoryChart(p: AnalysisChartProps & { spec: CategoryChartSpec }) {
  const { lang } = useI18n();
  const m = useMessages(CHART_MESSAGES);
  const platform = usePlatformOptional();
  const global = platform?.global ?? null;
  const exportGate = useImageActionGate(p.exportActions);
  const section = useContext(AnalysisSectionContext);
  // Inside a panel or a board pane the container owns the border and radius, as for AnalysisChartFrame and the table (#1166).
  const embedded = useEmbeddedChrome();
  const panel = useInWorkspacePanel();
  const declaredPanel = useContext(DeclaredQueryPanelContext);
  const panelVisible = useContext(WorkspacePanelVisibleContext);
  const panelShown = usePanelShown();
  const preview = usePanelPreview();
  const chrome = p.chrome ?? (panel || preview ? 'standard' : 'full');
  const compactChrome = chrome !== 'full';
  const size = resolveAnalysisChartSize(p.size, section);
  const compact = size === 'compact';
  const bodyId = useId();
  const collapseButton = useRef<HTMLButtonElement>(null);
  const [localExpanded, setLocalExpanded] = useState(p.spec.kind === 'topNBar' ? p.spec.defaultExpanded ?? false : false);
  const expanded = p.spec.kind !== 'topNBar' || (p.spec.expanded ?? localExpanded);
  if (p.spec.kind === 'topNBar' && p.spec.expanded !== undefined && localExpanded !== p.spec.expanded) setLocalExpanded(p.spec.expanded);
  const collapsibleBody = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!expanded && collapsibleBody.current?.contains(document.activeElement)) collapseButton.current?.focus();
  }, [expanded]);
  const titleId = useId(); const summaryId = useId(); const unitId = useId();
  const unit = bareUnit(p.unit);
  const [textWidths] = useState(createTextWidths);
  const [table, setTable] = useState(false);
  const [panelToolsOpen, setPanelToolsOpen] = useState(false);
  const chart = useRef<ECharts | null>(null);
  // An equal inline spec keeps its identity, so it does not rebuild the option (#4426).
  const spec = useSameValue(p.spec);
  // `selected === null` follows the page's current item whenever it is drawn. A click, Reset or Brush makes the selection
  // local until the followed key or Context changes.
  const followedKey = followedChartKey(spec);
  const selectionEnabled = spec.kind !== 'histogram' || followedKey !== undefined;
  const unfollowed: string[] | null = followedKey === undefined ? [] : null;
  const [selected, setSelected] = useState<string[] | null>(unfollowed);
  const [tablePick, setTablePick] = useState<TablePick>(TABLE_PICK_NONE);
  const [previousFollowed, setPreviousFollowed] = useState(followedKey);
  const controlledCell = spec.kind === 'heatmap' && p.markSelection?.keys === undefined ? spec.selectedCell : undefined;
  const controlledCellSupplied = controlledCell !== undefined;
  const canPreferTableSelection = spec.kind === 'heatmap' && controlledCellSupplied && !!spec.cellActivation;
  const controlledKey = controlledCell ? keyOf(controlledCell.x, controlledCell.y) : null;
  // Compare controlled selection by coordinates (or null/undefined), not object identity, since menus recreate objects per render.
  const controlledToken = controlledCellSupplied ? controlledKey : undefined;
  const [previousControlled, setPreviousControlled] = useState(controlledToken);
  const brush = useRef<PendingBrush>({ kind: 'idle' });
  const [brushMode, setBrushMode] = useState(false);
  const ctrlPress = useCtrlPrimaryPress();
  const [instanceReady, setInstanceReady] = useState(0);
  // Colours are resolved while building the option: a root `data-theme` change rebuilds it (#2723).
  const themeRevision = useThemeRevision();
  const columnTimes = useMemo(() => spec.kind === 'heatmap' ? heatmapColumnTimes(spec) : null, [spec]);
  // Time columns are fitted to their font, so an arrived font rebuilds the option as a new theme does (#4577).
  const fontGeneration = useChartFontGeneration({ enabled: columnTimes !== null });
  const [plotSize, setPlotSize] = useState({ width: 0, height: 0 });
  const heatmapXCount = spec.kind === 'heatmap' ? spec.xLabels.length : 0;
  const heatmapYCount = spec.kind === 'heatmap' ? spec.yLabels.length : 0;
  const heatmapGrid = useMemo(
    () => spec.kind === 'heatmap' ? { xCount: heatmapXCount, yCount: heatmapYCount } : null,
    [spec.kind, heatmapXCount, heatmapYCount],
  );
  const topN = spec.kind === 'topNBar';
  const timed = spec.kind === 'scatter' && isTimeScatter(spec);
  const timeView = timed ? spec.timeView : undefined;
  const account = usePreferenceController();
  usePreferenceState(timeView ? account : null, CHART_KEYS_PREFERENCE);
  const chartKeys = timeView ? account?.get('chartKeys') : undefined;
  const scatterKeymap = useMemo(() => chartKeymap(readChartKeys(chartKeys)), [chartKeys]);
  const scatterTimeBinding = useRef<ScatterTimeViewBinding | null>(null);
  useEffect(() => {
    if (topN && !unit) warnMissingChartUnit(p.chartId);
  }, [p.chartId, unit, topN]);
  const blockedOther = 'categoryTopN' in spec && categoryOtherBlocked(spec.categoryTopN, spec.reaggregation);
  const warnedOther = useRef(false);
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' && blockedOther && !warnedOther.current) {
      console.warn(`AnalysisChart: ${categoryOtherWarning}`);
    }
    warnedOther.current = blockedOther;
  }, [blockedOther]);
  const bound = p.markSelection !== undefined;
  const controlledScatter = spec.kind === 'scatter' && !bound && spec.onSelectedChange !== undefined;
  const brushable = isBrushableKind(spec.kind) && !controlledScatter;
  const brushType: 'rect' | false = brushMode ? 'rect' : false;
  const singleSelect = isSingleSelectKind(spec.kind);
  const { cells, rows, total, extended } = useMemo(() => chartData(spec, lang, unit), [spec, lang, unit]);
  // Top N's numeric ticks, fitted to the drawn plot (#3467). The key is all that `topNData` places the plot
  // by: the names and values on its axes, the unit and the reference marks. Equal rows in a new object keep the fitted ticks. Without a plot
  // the key is `null`: the next engine starts anew.
  const topNRows = useMemo(() => spec.kind === 'topNBar' && expanded && panelShown ? JSON.stringify([unit, rows.map(row => [row.label, row.value]), spec.referenceMarks]) : null, [spec, expanded, panelShown, unit, rows]);
  const [topNSplit, takeTopNSplit] = usePlotFit<FittedSplit>(null, topNRows, 'restart');
  // The plot a time axis places its ticks for: a text that reaches past the plot makes it narrower.
  const [timePlot, takeTimePlot] = usePlotFit<number | null>(null, extended, 'carry');
  const empty = extended ? extended.empty : spec.kind === 'heatmap' ? !cells.length : total === 0;
  const showLegend = !(empty && p.emptyContent != null);
  const statusLegend = useMemo(() => distinctStatuses(cells.map(c => c.status)), [cells]);
  const hasStatuses = statusLegend.length > 0;
  // A status marked on an edge stands in the legend with its category, whose fill it is drawn on. One that other cells mark with its glyph
  // has that sample there too, beside the first name it gets.
  const { listedStatuses, edgeStatuses, glyphOwners } = useMemo(() => {
    const byCategory = new Map<string | undefined, ChartStatus[]>();
    cells.forEach(({ category, status }, index) => {
      if (!status || !rows[index]?.statusEdge) return;
      const statuses = byCategory.get(category);
      if (statuses) statuses.push(status); else byCategory.set(category, [status]);
    });
    const firstCategory = new Map<string, string | undefined>();
    for (const [category, statuses] of byCategory) {
      const distinct = distinctStatuses(statuses);
      byCategory.set(category, distinct);
      for (const key of distinct.map(statusKey)) if (!firstCategory.has(key)) firstCategory.set(key, category);
    }
    const listed: ChartStatus[] = [];
    const owners = new Map<string, string | undefined>();
    for (const status of distinctStatuses(cells.map((cell, index) => rows[index]?.statusEdge ? undefined : cell.status))) {
      const key = statusKey(status);
      if (firstCategory.has(key)) owners.set(key, firstCategory.get(key)); else listed.push(status);
    }
    return { listedStatuses: listed, edgeStatuses: byCategory, glyphOwners: owners };
  }, [cells, rows]);
  const summaryStatusColors = useMemo(() => {
    void themeRevision;
    const colors = new Map<ChartStatus['tone'], string>();
    for (const status of statusLegend) if (!colors.has(status.tone)) colors.set(status.tone, statusColor(status));
    return colors;
  }, [statusLegend, themeRevision]);
  // `fill`: the plot box takes the height its container leaves; a top-N bar keeps its row-count height only until that is measured.
  const minRowHeight = spec.kind === 'heatmap' ? spec.minRowHeight : undefined;
  const rowFloor = minRowHeight !== undefined && Number.isFinite(minRowHeight) && minRowHeight > 0 ? minRowHeight : undefined;
  const chartRoot = useRef<HTMLElement>(null);
  const fit = usePanelFit(chartRoot, size === 'fill' && chrome === 'standard' && p.height === undefined, spec.kind !== 'donut');
  const fitted = fit !== null;
  const fill = useElementSize(size === 'fill' || rowFloor !== undefined, true, true);
  const fittedDonut = spec.kind === 'donut' && size === 'fill' && chrome === 'standard';
  // The least heights of the card and the ring, for a panel that divides no height (06 §16.15).
  const donutFloor = fittedDonut && !fit;
  const donutMinimumHeight = 112;
  // The engine's box is whole px: a fractional attach read and the observer's exact box are the same height.
  const fillHeight = fit?.plot ?? (fill.height === null ? null : Math.round(fill.height));
  const measuredFillHeight = chrome === 'standard' ? Math.max(0, fillHeight ?? 0) : fillChartHeight(fillHeight);
  const height = p.height ?? (size === 'fill' && fillHeight !== null ? measuredFillHeight : spec.kind === 'topNBar' ? Math.max(120, rows.length * CHART_HEIGHTS.rowPitch + 24) : analysisChartHeight(size, CHART_HEIGHTS.regular));
  let canvasHeight = height;
  if (rowFloor && spec.kind === 'heatmap') canvasHeight = Math.max(height, heatmapMinCanvasHeight(spec.yLabels.length, rowFloor));
  if (donutFloor) canvasHeight = Math.max(donutMinimumHeight, height);
  const keys = useMemo(() => rows.flatMap(row => row.groupLabel === undefined ? [row.key] : []), [rows]);
  // Selection lookups by set: a point count times a selection count of `includes` compares otherwise (#2812).
  const keySet = useMemo(() => new Set(keys), [keys]);
  const contextKey = useChartContextKey({ drill: p.markSelection !== undefined });
  const [previousContext, setPreviousContext] = useState(contextKey);
  const boundKeys = p.markSelection?.keys;
  const brushAddress = bound ? JSON.stringify([platform?.url, boundKeys]) : undefined;
  const sharesDonutMarks = bound && spec.kind === 'donut';
  const markKeys = useMemo(() => bound && (sharesDonutMarks || spec.kind === 'heatmap')
    ? new Set(rows.filter(row => row.markSelectable !== false && (!sharesDonutMarks || row.value !== 0) && keySet.has(row.key)).map(row => row.key))
    : keySet, [bound, sharesDonutMarks, spec.kind, rows, keySet]);
  const following = bound ? boundKeys === undefined && followedKey !== undefined : controlledScatter ? followedKey !== undefined : selected === null;
  const followingEmptyChart = following && empty;
  // The selection summary unmounts when a followed chart empties; if it held focus, hand it to the table toggle (or the chart).
  const tableToggle = useRef<HTMLButtonElement>(null);
  const summaryHadFocus = useRef(false);
  useLayoutEffect(() => {
    if (!followingEmptyChart || !summaryHadFocus.current) return;
    summaryHadFocus.current = false;
    if (!isFocusUnclaimed()) return;
    const root = chartRoot.current;
    const toggle = tableToggle.current;
    if (toggle?.isConnected && !toggle.disabled) toggle.focus();
    else if (root) { root.tabIndex = -1; root.focus(); }
  }, [followingEmptyChart]);
  const active = useMemo(() => {
    if (previousContext !== contextKey) return [];
    if (boundKeys !== undefined) {
      return !empty && (!singleSelect || boundKeys.length <= 1) && boundKeys.every(key => markKeys.has(key)) ? [...boundKeys] : [];
    }
    if (controlledScatter) {
      if (followedKey == null || empty) return [];
      const drawn = extended ? extended.seriesKeys.some(keys => keys.includes(followedKey)) : keySet.has(followedKey);
      return drawn ? [followedKey] : [];
    }
    if (!bound && selected !== null) return selected.filter(key => keySet.has(key));
    if (followedKey == null || empty) return [];
    const drawn = extended ? extended.seriesKeys.some(keys => keys.includes(followedKey)) : keySet.has(followedKey);
    if (bound && spec.kind === 'heatmap' && !markKeys.has(followedKey)) return [];
    return drawn ? [followedKey] : [];
  }, [previousContext, contextKey, bound, boundKeys, controlledScatter, singleSelect, selected, followedKey, keySet, markKeys, extended, empty, spec.kind]);
  const activeSet = useMemo(() => new Set(active), [active]);
  const selectedRows = useMemo(() => rows.filter(row => activeSet.has(row.key)), [rows, activeSet]);
  const onlySelected = selectedRows.length === 1 ? selectedRows[0] : undefined;
  const contextChanged = previousContext !== contextKey;
  const followedChanged = previousFollowed !== followedKey;
  const controlledChanged = previousControlled !== controlledToken;
  if (contextChanged) setPreviousContext(contextKey);
  if (followedChanged) setPreviousFollowed(followedKey);
  if (controlledChanged) setPreviousControlled(controlledToken);
  const releaseTableSelection = controlledChanged && tablePick.kind !== 'none';
  if (contextChanged || followedChanged || releaseTableSelection) {
    setSelected(unfollowed);
    setTablePick(TABLE_PICK_NONE);
  } else if (!bound && selected !== null && active.length !== selected.length) {
    setSelected(active);
    setTablePick(TABLE_PICK_NONE);
  } else {
    const nextPick = nextTablePick(tablePick, onlySelected, canPreferTableSelection, active.length > 0);
    if (!sameTablePick(tablePick, nextPick)) setTablePick(nextPick);
  }
  const controlledRow = controlledKey === null ? undefined : rows.find(row => row.key === controlledKey);
  const useTableSelection = isTablePickActive(tablePick, onlySelected, canPreferTableSelection);
  const controlledActionRow = useTableSelection ? onlySelected : controlledRow;
  const effectiveControlledKey = controlledActionRow?.key ?? null;
  const isOutlinedKey = useCallback(
    (key: string) => controlledCellSupplied ? key === effectiveControlledKey : activeSet.has(key),
    [controlledCellSupplied, effectiveControlledKey, activeSet],
  );
  const heatmap = spec.kind === 'heatmap';
  const dropBrushMarks = useCallback(() => { brush.current = { kind: bound ? 'invalidated' : 'idle' }; }, [bound]);
  const brushDrag = useBrushDrag(chart, { brush: brushOptions({ heatmap }).brush, brushType, onCancel: dropBrushMarks });
  const invalidateBrush = useCallback(() => {
    if (brush.current.kind !== 'pending') return;
    dropBrushMarks();
    if (bound) brushDrag.cancel();
  }, [bound, brushDrag, dropBrushMarks]);
  useLayoutEffect(invalidateBrush, [invalidateBrush, brushAddress, contextKey, spec.kind]);
  const brushReset = JSON.stringify([contextKey, brushable, bound]);
  const previousBrushReset = useRef(brushReset);
  useEffect(() => {
    // Not on mount: there is no area yet, and clearing repaints the plot that has just been drawn (#4426).
    if (previousBrushReset.current === brushReset) return;
    previousBrushReset.current = brushReset;
    if (brushable) clearBrush(chart.current, { silent: bound });
  }, [brushReset, brushable, bound]);
  useEffect(() => { setBrushMode(false); }, [spec.kind]);
  const changeSelection = (update: (previous: string[] | null) => string[], commit = p.markSelection?.onChange) => {
    if (commit) commit(update(active));
    else setSelected(update);
  };
  const reset = () => {
    invalidateBrush();
    if (!controlledScatter) changeSelection(() => []);
    setTablePick(TABLE_PICK_NONE);
    if (brushable) clearBrush(chart.current, { silent: bound });
    if (spec.kind === 'donut' || spec.kind === 'scatter') spec.onSelectedChange?.(null);
  };
  const toggle = (key: string, source: 'plot' | 'table', commit?: NonNullable<AnalysisChartProps['markSelection']>['onChange']) => {
    if (spec.kind === 'heatmap') setTablePick(source === 'table' && canPreferTableSelection ? TABLE_PICK_PENDING : TABLE_PICK_NONE);
    if (spec.kind === 'donut') {
      const next = activeSet.has(key) ? [] : [key];
      changeSelection(() => next);
      spec.onSelectedChange?.(next.length ? spec.slices.find(slice => JSON.stringify(['slice', slice.id]) === key)?.id ?? null : null);
      return;
    }
    if (controlledScatter) {
      const pointId = spec.points.find(point => rowKey('scatter', point.id) === key)?.id ?? null;
      spec.onSelectedChange?.(source === 'table' && activeSet.has(key) ? null : pointId);
      return;
    }
    changeSelection(previous => {
      const old = previous ?? active;
      return old.includes(key) ? old.filter(k => k !== key) : singleSelect ? [key] : [...old, key];
    }, commit);
  };
  const { format, shareTexts, rounds } = useMemo(() => {
    const values = rows.map(row => row.value);
    const donut = spec.kind === 'donut';
    const precision = chartPrecision(donut ? [...values, total] : values);
    // A group holds every slice without a row, so alone it is the whole in whatever order its slices were added.
    const isWhole = (row: ChartRow) => row.key === 'other' && rows.every(other => other === row || !other.value);
    const shares = donut ? rows.map(row => isWhole(row) ? 100 : row.share ?? 0) : [];
    const sharesAt = sharePrecision(shares);
    const parts = values.filter(value => value !== null);
    return {
      format: valueWriter(spec.valueFormat, precision, lang),
      shareTexts: new Map(shares.map((share, i) => [rows[i]?.key, shareNumber(share, sharesAt, lang)])),
      // A donut can leave slices out, and then no rounding is to blame. A menu format's digits are unknown, so only the chart's own are checked.
      rounds: donut && addsUp(parts, total) && (sharesRound(shares, sharesAt)
        || (!spec.valueFormat && roundingShows(parts, total, precision, { madeBy: 'chart' }))),
    };
  }, [spec, rows, total, lang]);
  /** A share where nothing beside it says `%`; the table's column header does. */
  const shareOf = useCallback((row: ChartRow) => { const share = shareTexts.get(row.key); return share === undefined ? '' : `${share}%`; }, [shareTexts]);
  const nullLabel = spec.kind === 'heatmap' ? heatmapNullLabel(spec, lang) : absentLabel('null', lang);
  /** What the picture and the table write: their unit stands on the axis, the unit line or the column header. */
  const cellText = useCallback((v: number | null) => v === null ? nullLabel : format(v), [nullLabel, format]);
  /** What the tooltip, the keyboard and the summary read. */
  const valueText = useCallback((v: number | null) => v === null ? nullLabel : valueWithUnit(format(v), unit), [nullLabel, format, unit]);
  // A held option can outlive the render that built its tooltip. Hover uses the latest formatter after commit.
  const liveTooltip = useRef<((params: unknown) => string) | null>(null);
  const scale = spec.kind === 'heatmap' && spec.categories === undefined ? spec.scale : undefined;
  const validThreshold = scale?.type !== 'threshold' || scale.breaks[0] < scale.breaks[1];
  const ramp = useMemo(() => {
    if (spec.kind !== 'heatmap' || spec.categories !== undefined) return undefined;
    if (scale?.type === 'threshold' && validThreshold) return undefined;
    return heatmapRamp({ scale, validThreshold, cells });
  }, [spec, scale, validThreshold, cells]);
  const positionTooltip = useCallback((point: number[], _params: unknown, _element: unknown, _rect: unknown,
    size: { viewSize: number[]; contentSize: number[] }) => heatmapTooltipPosition(chart.current, point, size), []);
  const plotShown = expanded && !empty;
  // Equal axes keep the drawing.
  const unitAxes = useSameValue(useMemo(() => {
    if (!plotShown || !panelShown) return [];
    return extended ? extended.unitAxes?.() ?? [] : [{ unit, room: 0 }];
  }, [plotShown, panelShown, extended, unit]));
  const { names: axisNames, line: unitParts } = useMemo(() => unitTexts(placeUnits(unitAxes), lang), [unitAxes, lang]);
  const unitLine = unitLineText(unitParts);
  const { builtOption, formatTooltip } = useMemo(() => {
    // A plot that is not drawn, as in a pane that was never shown, paints no text.
    if (!plotShown || !panelShown) return { builtOption: {}, formatTooltip: () => '' };
    void themeRevision; void fontGeneration;
    const option: EChartsCoreOption = extended ? extended.option(active, topN ? topNSplit : undefined, axisNames, timePlot ?? undefined) : spec.kind === 'heatmap'
      ? buildHeatmapOption({ spec, columnTimes, cells, rows, scale, validThreshold, ramp, plotSize, heatmapGrid, rowFloor, effectiveControlledKey, isOutlinedKey, valueText: cellText, unit, textWidths })
      : buildDonutOption({ rows, activeSet, valueText, share: shareOf, low: fitted });
    // Each kind builds this single tooltip through kindItemTooltip.
    const tooltip = option.tooltip as { formatter: (params: unknown) => string };
    const builtOption = { ...option, ...(fitted && spec.kind !== 'donut' && withFoot(option)), tooltip: {
      ...tooltip,
      ...(rowFloor && { position: positionTooltip, hideDelay: 0, displayTransition: false }),
      formatter: (params: unknown) => liveTooltip.current?.(params) ?? '',
    } };
    return { builtOption, formatTooltip: tooltip.formatter };
  // `size` and `lang` are deliberate re-run triggers: a new option object makes ECharts re-lay out the plot for the new size/language.
  // The option does not read the height: the engine follows it through its own size (`height` prop), so a height that settles after
  // the first draw does not rebuild the option (#4426).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional triggers, see comment above
  }, [plotShown, panelShown, spec, columnTimes, cells, rows, extended, active, activeSet, controlledCell, effectiveControlledKey, isOutlinedKey, plotSize, timePlot, topNSplit, topN, axisNames, cellText, valueText, unit, textWidths, shareOf, size, lang, rowFloor, themeRevision, fontGeneration, heatmapGrid, scale, validThreshold, ramp, positionTooltip, fitted]);
  useLayoutEffect(() => { liveTooltip.current = formatTooltip; }, [formatTooltip]);
  const option = useHeldDrawing(builtOption, declaredPanel !== null, `${lang}:${fontGeneration}`, timeView);
  /** The engine width of the last Top N measurement. A report of that same width moved nothing: what a drawing changed comes with `finished`. */
  const measuredWidth = useRef<number>(undefined);
  const revealRow = spec.kind === 'heatmap' && rowFloor !== undefined &&
    spec.revealRow !== undefined && spec.yLabels.includes(spec.revealRow) ? spec.revealRow : undefined;
  const revealRowCount = spec.kind === 'heatmap' ? spec.yLabels.length : 0;
  const revealedRow = useRef<{ row: string; instance: ECharts } | null>(null);
  useLayoutEffect(() => { revealedRow.current = null; }, [revealRow]);
  /** Reads the layout Top N and the heatmap fit to: the drawn grid rect. */
  const measureGrid = useCallback((instance: ECharts | null) => {
    // A hidden panel still has the grid from its last draw. Measure after the held option is drawn on reveal.
    if (!panelVisible || !instance || instance.isDisposed?.()) return;
    if (revealRow !== undefined && (revealedRow.current?.row !== revealRow || revealedRow.current.instance !== instance)
      && !drawsOlderOption(instance, option) && revealHeatmapRow(instance, revealRow, revealRowCount)) {
      revealedRow.current = { row: revealRow, instance };
    }
    if (topN) {
      const rect = drawsOlderOption(instance, option) ? undefined : chartGridRect(instance);
      if (!rect || instance.getWidth() <= 0) return;
      measuredWidth.current = instance.getWidth();
      takeTopNSplit(instance, rect.width, fittedSplit(rect.width));
      return;
    }
    if (timed) {
      if (timeView) return;
      const plot = drawsOlderOption(instance, option) ? undefined : chartGridRect(instance)?.width;
      if (plot) takeTimePlot(instance, plot, plot);
      return;
    }
    if (spec.kind === 'heatmap' && isHeatmapSizedByEngine(instance)) return;
    const rect = spec.kind === 'heatmap' ? chartGridRect(instance) : undefined;
    if (!rect) return;
    setPlotSize(old => old.width === rect.width && old.height === rect.height ? old : { width: rect.width, height: rect.height });
  }, [panelVisible, revealRow, revealRowCount, spec.kind, timed, timeView, takeTimePlot, topN, takeTopNSplit, option]);
  useEffect(() => {
    measureGrid(chart.current);
  }, [option, instanceReady, measureGrid]);
  const hasTimeScatter = extended?.timeScatter !== undefined;
  useEffect(() => {
    const instance = chart.current;
    if (!timeView || !hasTimeScatter || empty || !instance || instance.isDisposed?.()) return;
    const binding = bindScatterTimeView(instance, timeView);
    scatterTimeBinding.current = binding;
    return () => {
      binding.destroy();
      if (scatterTimeBinding.current === binding) scatterTimeBinding.current = null;
    };
  }, [timeView, hasTimeScatter, empty, instanceReady]);
  useEffect(() => {
    scatterTimeBinding.current?.setKeymap(scatterKeymap);
  }, [scatterKeymap, timeView, hasTimeScatter, instanceReady]);
  useEffect(() => {
    scatterTimeBinding.current?.setMarkVisible(!table && panelVisible);
  }, [table, panelVisible, timeView, hasTimeScatter, empty, instanceReady]);
  const summary = extended?.summary ?? (spec.kind === 'heatmap'
    ? m('chartHeatmapSummary', { cells: cells.length, missing: spec.xLabels.length * spec.yLabels.length - cells.length, noDataLabel: m('chartNoData').toLowerCase(), unknown: cells.filter(c => c.value === null).length, nullLabel: spec.nullLabel ?? nullLabel.toLowerCase() })
    : m('chartDonutSummary', { count: rows.length, total: valueWithUnit(format(total), unit) }));
  const controlledActionRows = controlledActionRow ? [controlledActionRow] : [];
  const actionRows = controlledCellSupplied ? controlledActionRows : selectedRows;
  const summaryRows = !preview && selectionEnabled ? actionRows : [];
  const controlledLabel = controlledActionRow === controlledRow ? controlledCell?.label : undefined;
  const controlledNullLabel = controlledLabel !== undefined && summaryRows[0]?.value === null ? nullLabel : undefined;
  const summaryLabels = controlledLabel === undefined ? summaryRows.map(row => row.label).join(', ')
    : [controlledLabel, controlledNullLabel].filter(Boolean).join(' · ');
  let selectionSummary = summaryRows.length ? m(spec.kind === 'heatmap' ? 'chartHeatmapSelectionSummary' : 'chartSelectionSummary', { labels: summaryLabels, count: summaryRows.length }) : m('chartNoSelection');
  if ((spec.kind === 'scatter' || spec.kind === 'pareto') && active.length > 3) {
    const labels = selectedRows.slice(0, 3).map(row => row.label).join(', ');
    selectionSummary = m('chartSelectionOverflow', { count: active.length, labels, more: active.length - 3 });
  }
  // Still following an item whose bar is not drawn: name it as outside the drawn top N (only a valid input item; a rejected one is no rank).
  const outsideLabel = following && spec.kind === 'topNBar' && spec.selectedId != null && !active.length
    ? extended?.labels?.get(spec.selectedId) : undefined;
  if (outsideLabel !== undefined && spec.kind === 'topNBar') {
    selectionSummary = spec.categoryTopN && validCategoryTopN(spec.categoryTopN)
      ? m('chartSelectionOutsideCategories', { label: outsideLabel })
      : m('chartSelectionOutsideTopN', { label: outsideLabel, count: rows.length });
  }
  const nothingSelected = !summaryRows.length && !active.length && outsideLabel === undefined;
  if (spec.kind === 'heatmap' && summaryRows.length > 3) {
    const range = (labels: string[], axis: 'x' | 'y') => {
      const chosen = new Set(selectedRows.map(row => row[axis]));
      const selectedLabels = labels.filter(label => chosen.has(label));
      return selectedLabels.length === 1 ? itemAt(selectedLabels, 0) : `${itemAt(selectedLabels, 0)}–${selectedLabels.at(-1)}`;
    };
    selectionSummary = m('chartHeatmapRangeSelection', { count: active.length, yRange: range(spec.yLabels, 'y'), xRange: range(spec.xLabels, 'x') });
  }
  const lastSelected = rows.find(row => row.key === active.at(-1));
  const rowDrill = topN && rows.some(row => !!row.drill);
  const cellDrill = spec.kind === 'heatmap' && spec.cellActivation?.on === 'dblclick';
  const canDrill = rowDrill;
  const plotKey = (seriesIndex: number, dataIndex: number) =>
    extended ? extended.seriesKeys[seriesIndex]?.[dataIndex] : rows[dataIndex]?.key;
  const selectedCell = spec.kind === 'heatmap' && actionRows.length === 1 ? cells.find(cell => keyOf(cell.x, cell.y) === itemAt(actionRows, 0).key) : undefined;
  const selectedActionRow = actionRows.length === 1 ? actionRows[0] : undefined;
  const showDisabledHeatmapDetails = controlledCellSupplied && spec.kind === 'heatmap' && !!spec.onCellClick;
  const activatingCell = (gesture: 'click' | 'dblclick', params: { componentType?: string; seriesIndex?: number; dataIndex: number }) => {
    if (brushMode || spec.kind !== 'heatmap' || spec.cellActivation?.on !== gesture || params.componentType !== 'series' || params.seriesIndex !== 0) return;
    const cell = cells[params.dataIndex];
    if (cell?.actionable !== false) return cell;
  };
  const activateCell = (cell: HeatmapCell) => {
    if (spec.kind === 'heatmap') spec.cellActivation?.onActivate(cell.x, cell.y);
  };
  const categorical = spec.kind === 'heatmap' && spec.categories !== undefined;
  const showHeatmapStatusColumn = hasStatuses || cells.some(cell => cell.reading !== undefined);
  const headers = extended?.headers ?? (spec.kind === 'heatmap' ? ['x', 'y', withUnit(m('chartHeaderValue'), unit), ...(categorical ? [m('chartHeaderCategory')] : []), ...(showHeatmapStatusColumn ? [m('chartHeaderStatus')] : [])] : [m('chartHeaderName'), withUnit(m('chartHeaderValue'), unit), '%']);
  // Written only for an open table on screen. A collapsed body keeps its cells empty, so the focus it holds can be handed back.
  const tableValues = !table || !expanded ? undefined : extended?.tableValues ?? rows.map(row => {
    if (spec.kind !== 'heatmap') return [row.groupLabel ?? row.label, cellText(row.value), shareTexts.get(row.key) ?? ''];
    const values = [row.x, row.y, cellText(row.value)];
    if (categorical) values.push(row.categoryLabel);
    if (showHeatmapStatusColumn) {
      const { status, detail } = heatmapVisibleReading(row);
      values.push([statusText(status, row.statusEdge), detail].filter(Boolean).join(' · '));
    }
    return values;
  });
  const tableSelectionLabel = (row: ChartRow) => {
    if (!row.reading && !row.statusEdge) return row.label;
    const value = !row.reading || row.value === null ? undefined : valueText(row.value);
    const status = row.status?.label === row.categoryLabel ? row.status?.reason : row.status && statusLabel(row.status);
    return [row.label, value, status, heatmapReadingDetail(row)].filter(Boolean).join(' · ');
  };
  const summaryDetails = showHeatmapStatusColumn ? summaryRows.flatMap(row => {
    if (!row.status && !row.reading) return [];
    const label = row.reading && summaryRows.length === 1 ? undefined : row.label;
    const value = row.reading && row.value !== null ? valueText(row.value) : undefined;
    const caption = [label, value].filter(Boolean).join(' · ');
    const { status, detail } = heatmapVisibleReading(row, { categoryShown: controlledLabel === undefined });
    if (!caption && !status && !detail) return [];
    const content = <>{caption}{status && <>{caption && ': '}<ChartStatusText status={status} edge={row.statusEdge} color={summaryStatusColors.get(status.tone)} /></>}{detail && <>{(caption || status) && ' · '}{detail}</>}</>;
    return [{ key: row.key, content }];
  }) : [];
  const inlineSummaryDetail = summaryRows.length === 1 && summaryRows[0]?.reading ? summaryDetails[0] : undefined;
  // A donut's legend shows the parts; the other kinds show theirs only in the table.
  const roundingNote = !empty && (rounds || (table && extended?.tableRounds)) ? m('chartRoundingNote') : null;
  const numericColumns = extended?.numericColumns ?? (spec.kind === 'donut' ? [1, 2] : []);
  // #3655: short columns stay on one line; columns of unbounded free text (outlier list, status reason) wrap so they do not widen the table.
  const wrapColumns = extended?.wrapColumns ?? (spec.kind === 'heatmap' && showHeatmapStatusColumn ? [headers.length - 1] : []);
  function exportCsv() {
    const exportHeaders = showHeatmapStatusColumn && !hasStatuses ? headers.slice(0, -1) : headers;
    const csvHeaders = extended?.csvHeaders ?? [...exportHeaders, ...(hasStatuses ? [m('chartHeaderReason')] : [])];
    const csvValues = extended?.csvValues ?? rows.flatMap(row => {
      if (spec.kind !== 'heatmap') return [[row.groupLabel ?? row.label, row.value ?? nullLabel, row.share ?? 0]];
      const { x, y } = row;
      const categoryLabel = categorical ? row.categoryLabel : undefined;
      if (x === undefined || y === undefined || (categorical && categoryLabel === undefined)) return [];
      return [[x, y, row.value ?? nullLabel, ...(categoryLabel === undefined ? [] : [categoryLabel]),
        ...(hasStatuses ? [row.status?.label ?? '', row.status?.reason ?? ''] : [])]];
    });
    try { downloadChartCsv({ ...p, unit, context: global ?? {} }, csvHeaders, csvValues); } catch {
      exportGate.say(m('chartExportCsvFailed', { chartId: p.chartId }), 'warning');
      return;
    }
    exportGate.say(m('chartExportedCsv', { chartId: p.chartId }));
  }
  /** A category, marked by the judgement its name conveys, then each other judgement marked on its cells. Labels decide, never how many there are. */
  const categoryEntries = ({ id, label, tone, statusEdge, coversStatus }: HeatmapCategory) => {
    const statuses = edgeStatuses.get(id) ?? [];
    const name = label[lang];
    const covered = coversStatus?.[lang];
    const isConveyed = (status: ChartStatus) => status.label === name || status.label === covered;
    const fill = token(HEATMAP_CATEGORY_TOKENS[tone].fill);
    const entry = (key: string, name: string, marks: readonly ChartStatus[]) => <span key={key} className={cn(CHART_LEGEND_ITEM, chrome === 'standard' && 'min-w-0 max-w-full')}>
      {marks.length === 0 && <Swatch color={fill} fixed={chrome === 'standard'} />}
      {marks.map(status => <Swatch key={statusKey(status)} color={fill} fixed={chrome === 'standard'} mark={statusEdge && { edge: statusEdge, color: statusBorderColor(status, fill) }} />)}
      {marks.filter(status => glyphOwners.get(statusKey(status)) === id).map(status => <ChartStatusSample key={statusKey(status)} status={status} fixed={chrome === 'standard'} />)}
      {chrome === 'standard' ? <ChartLegendLabel name={name} /> : name}
    </span>;
    return [entry(id, name, statuses.filter(isConveyed)), ...statuses.filter(status => !isConveyed(status)).map(status => entry(JSON.stringify([id, statusKey(status)]), status.label, [status]))];
  };
  const categoryLegend = spec.kind === 'heatmap' && spec.categories?.flatMap(categoryEntries);
  const thresholdColors: readonly ThemeColorToken[] = [colors.good, colors.warn, colors.critical];
  const rampLegend = ramp && <HeatmapRampLegend ramp={ramp} lang={lang} menuFormat={spec.valueFormat} inline
    pivot={scale?.type === 'diverging' ? { value: scale.pivot, label: scale.pivotLabel } : undefined} />;
  /** The empty places of a heatmap: a null cell keeps its swatch, a missing one shows no mark of its own. */
  const absent = spec.kind === 'heatmap' && !empty ? absentStates(heatmapSlots(spec, cells)) : [];
  /** Whether the legend has a key. The only check, for every kind, chrome and place of the legend. */
  const hasKeys = showLegend && (extended ? extended.legend.length > 0
    : spec.kind !== 'heatmap' ? rows.length > 0
    : !spec.categories || spec.categories.length + absent.length + listedStatuses.length > 0);
  // The minimal chrome keeps its legend in a closed menu, so there the line stands above the plot.
  const unitRow = chrome === 'minimal' || (chrome === 'full' && (preview || !hasKeys));
  const kindUnitParts = unitRow ? [] : unitParts;
  const kindLegend = <WhenShown>{() => <>{spec.kind === 'heatmap' && <div className="flex flex-col gap-1 px-4 py-2 text-xs text-text-secondary">
        {(kindUnitParts.length > 0 || (categorical ? !!spec.categories?.length : (scale?.type === 'threshold' && validThreshold) || !!rampLegend)) && <div className="flex items-center gap-x-3"><ChartUnitLine id={unitId} parts={kindUnitParts} compact={compact} place="beside" />
        {categorical && <div className={cn(CHART_LEGEND_ROW, 'min-w-0 flex-1')}>{categoryLegend}</div>}
        {!categorical && (scale?.type === 'threshold' && validThreshold ? <div className={cn(CHART_LEGEND_ROW, 'min-w-0 flex-1')}>{scale.labels.map((label, i) => {
          const shade = thresholdColors[i];
          return <span key={i} className={CHART_LEGEND_ITEM}><Swatch color={shade === undefined ? undefined : token(shade)} />{label}</span>;
        })}</div> : rampLegend)}</div>}
        {absent.length > 0 && <div className={CHART_LEGEND_ROW}>
          {absent.includes('null') && <span className={CHART_LEGEND_ITEM}><Swatch color={token(colors.unknown)} unknown />{nullLabel}</span>}
          <AbsentKey states={absent.filter(state => state === 'none')} compact={compact} />
        </div>}
        {listedStatuses.length > 0 && <div className={CHART_LEGEND_ROW} role="group" aria-label={m('chartLegend')}><ChartStatusLegend statuses={listedStatuses} /></div>}
      </div>}
      {extended && <KindLegend compact={compact} items={extended.legend} unitParts={kindUnitParts} label={m('chartLegend')} />}
      {spec.kind === 'donut' && <ul aria-label={m('chartLegend')} className={cn(CHART_LEGEND_ROW, 'px-4 py-2 text-xs text-text-secondary')}><ChartUnitLine as="li" parts={kindUnitParts} compact={compact} />{rows.map(row => <li key={row.key} className={CHART_LEGEND_ITEM}><Swatch color={row.color === undefined ? undefined : token(row.color)} rounded />{row.label} · {cellText(row.value)} · {shareOf(row)}</li>)}</ul>}</>}</WhenShown>;
  const donutNames = useSameValue(spec.kind === 'donut' ? rows.map(row => row.label) : []);
  const donutOthers = useMemo(() => othersIn(donutNames), [donutNames]);
  /** `full`: the legend that «+N» opens, beside the row that keeps the unit and the colour ramp. */
  const legendOf = (full: boolean) => <>{!full && !(ramp && hasKeys) && <ChartUnitLine id={unitId} parts={unitParts} place={p.legendPlacement === 'side' ? 'stack' : 'wrap'} />}{hasKeys && <WhenShown>{() => <>
    {spec.kind === 'heatmap' && <>
      {categorical && categoryLegend}
      {!categorical && (scale?.type === 'threshold' && validThreshold ? scale.labels.map((label, i) => {
        const shade = thresholdColors[i];
        return <span key={i} className={cn(CHART_LEGEND_ITEM, 'min-w-0 max-w-full')}>
          <Swatch color={shade === undefined ? undefined : token(shade)} fixed /><ChartLegendLabel name={label} />
        </span>;
      }) : ramp && !full && <div data-legend-keep="" className="flex w-96 max-w-full min-w-0 items-center gap-x-3"><ChartUnitLine id={unitId} parts={unitParts} place="beside" />{rampLegend}</div>)}
      {absent.includes('null') && <span className={cn(CHART_LEGEND_ITEM, 'min-w-0 max-w-full')}><Swatch color={token(colors.unknown)} unknown fixed /><ChartLegendLabel name={nullLabel} /></span>}
      <AbsentKey states={absent.filter(state => state === 'none')} />
      <ChartStatusLegend statuses={listedStatuses} singleLine />
    </>}
    {extended && <KindLegend compact singleLine items={extended.legend} />}
    {spec.kind === 'donut' && rows.map(row => <span key={row.key} className={cn(CHART_LEGEND_ITEM, 'min-w-0 max-w-full')}>
      <Swatch color={row.color === undefined ? undefined : token(row.color)} fixed rounded /><DonutLegendLabel name={row.label} others={donutOthers} value={cellText(row.value)} share={shareOf(row)} />
    </span>)}
  </>}</WhenShown>}</>;
  const topNHint = useChartGestureHint({ point: rows.length > 0, additive: !singleSelect, drill: canDrill });
  const gestureHint = !preview && topN && expanded ? topNHint : '';
  const extraSummaryHints = !preview && !nothingSelected && !inlineSummaryDetail && fit?.extra === false ? summaryDetails.map(({ content }) => content) : [];
  /** The row of a donut's card that has its own least height, or whose keys stand beside the ring. */
  const sharedRow = fittedDonut && (!fit || p.legendPlacement === 'side');
  const rankingToolbar = spec.kind === 'topNBar' && <ChartInteractionToolbar chartTitleId={titleId} compact={compactChrome} reserveCorner={section !== null}
    toolsReveal={chrome === 'standard' ? p.toolsReveal : undefined} secondaryOpen={panelToolsOpen} onSecondaryOpenChange={setPanelToolsOpen}
    heading={<ChartHeading titleId={titleId} title={p.title} description={p.description} hints={[fit?.hints === 0 && gestureHint, ...extraSummaryHints]} metricVersion={p.metricVersion}
      compact={compact || compactChrome} hideTitle={compactChrome} />}
    start={<Button type="button" ref={collapseButton} size={compactChrome ? 'icon-xs' : 'toolbar'} variant={chartToolVariant(compactChrome)}
      aria-label={m(expanded ? 'chartHide' : 'chartShow')} title={m(expanded ? 'chartHide' : 'chartShow')} aria-expanded={expanded} aria-controls={bodyId} onClick={() => {
        const next = !expanded;
        if (spec.expanded === undefined) setLocalExpanded(next);
        spec.onExpandedChange?.(next);
      }}>{expanded ? <ChevronUp className="size-3.5" aria-hidden /> : <ChevronDown className="size-3.5" aria-hidden />}
      {!compactChrome && <span className="t-chart-tool">{m(expanded ? 'chartHide' : 'chartShow')}</span>}
    </Button>}
    reset={<Button type="button" variant={chartToolVariant(compactChrome)} size={compactChrome ? 'icon-xs' : 'toolbar'} aria-label={m('chartReset')} title={m('chartReset')} onClick={reset}>
      <RotateCcw className="size-3.5" aria-hidden />{!compactChrome && <span className="t-chart-tool">{m('chartReset')}</span>}
    </Button>}
    table={{ shown: expanded && table, toggle: () => {
      if (!expanded) {
        if (spec.expanded === undefined) setLocalExpanded(true);
        spec.onExpandedChange?.(true);
        setTable(true);
      } else setTable(current => !current);
    } }}
    exportCsv={exportGate.allowed ? exportCsv : undefined}
    exportTools={exportGate.allowed && <>
      {p.imageCopy && <ChartImageCopyButton standalone={p.exportActions} onOutcome={exportGate.say} fileName={`${safeFileName(p.chartId)}.png`} capture={() => echartImageBlob(chart.current, unitLine)} />}
      {p.imagePrint && <ChartImagePrintButton standalone={p.exportActions} onOutcome={exportGate.say} title={() => document.getElementById(titleId)?.textContent ?? ''} capture={() => echartImageBlob(chart.current, unitLine)} />}
    </>}
    secondary={<>
      {hasKeys && chrome === 'minimal' && kindLegend}
      {rowDrill && <div className="flex flex-wrap items-center gap-1">
        <select aria-label={m('chartSelectPoint')} className="max-w-56 rounded-md border border-border-control bg-surface-card px-2 py-1 text-xs"
          value={lastSelected?.key ?? ''} onChange={event => {
            const key = event.target.value;
            changeSelection(() => [key]);
          }}>
          <option value="" disabled>{m('chartSelectPoint')}</option>
          <WhenShown>{() => rows.filter(row => keySet.has(row.key)).map(row => <option key={row.key} value={row.key}>{row.label} · {valueText(row.value)}</option>)}</WhenShown>
        </select>
        <Button type="button" size="toolbar" variant="ghost" disabled={!lastSelected?.drill} onClick={lastSelected?.drill}>{m('chartActivatePoint')}</Button>
      </div>}
      <p className="border-t border-border-subtle pt-2 text-text-secondary">{summary}</p>
    </>} />;
  const emptyBody = empty ? (p.emptyContent ?? <p className="px-4 py-3 text-text-secondary">{p.emptyText ?? m('chartNoData')}</p>) : null;
  const rendered = !(spec.kind === 'topNBar' && spec.hideWhenEmpty && empty);
  // A scatter that shares its time axis with a Timeline stands in its panel as the Timeline does: alone there, its tools go to the head.
  const { targets: dockHead, stripWidth, layoutActions: dockLayoutActions, setMaximize: setDockMaximize } = useDockChartHead(titleId, { mounted: rendered && !preview, acceptsHead: timeView !== undefined && chrome === 'standard' });
  const docked = !preview && Boolean(dockHead?.toolbar);
  if (!rendered) return null;
  /** zrender keeps its last hovered cell when the pointer leaves the canvas, so a return to that cell sends `mousemove` and no `mouseover` (#4531). */
  const hoverCell = (params: PlotEvent, instance: ECharts) => {
    const cell = params.componentType === 'series' && params.seriesIndex === 0 ? cells[params.dataIndex] : undefined;
    if (!cell || brushMode) return;
    if (isOutlinedKey(keyOf(cell.x, cell.y))) return;
    heatmapHoverByDom.get(instance.getDom())?.([cell.x, cell.y]);
  };
  const leaveCell = (_: unknown, instance: ECharts) => { heatmapHoverByDom.get(instance.getDom())?.(); };
  const plotClick = (params: PlotEvent) => {
    if (!selectionEnabled || params.componentType !== 'series' || (spec.kind === 'heatmap' && params.seriesIndex > 0)) return;
    const cell = activatingCell('click', params);
    const onCellActivate = p.markSelection?.onCellActivate;
    const commit = cell && onCellActivate ? (keys: readonly string[]) => onCellActivate(cell, keys) : undefined;
    if (cell && !commit) activateCell(cell);
    const key = plotKey(params.seriesIndex, params.dataIndex);
    if (!key || !markKeys.has(key)) return;
    if (!topN) {
      toggle(key, 'plot', commit);
      return;
    }
    if (brushMode) return;
    const add = !singleSelect && addsToSelection(params.event?.event);
    changeSelection(previous => add ? [...(previous ?? active).filter(item => item !== key), key] : [key]);
  };
  const toolbarButtonSize = compactChrome ? 'icon-xs' : 'toolbar';
  const categoryToolbar = !topN && <ChartInteractionToolbar {...(dockHead?.toolbar && { dockToolsRevealed: true, dockMaximize: <div ref={setDockMaximize} className="flex empty:hidden" />, dockLayoutActions })} chartTitleId={titleId} compact={compactChrome} reserveCorner={section !== null}
    toolsReveal={chrome === 'standard' ? p.toolsReveal : undefined} secondaryOpen={panelToolsOpen} onSecondaryOpenChange={setPanelToolsOpen}
    heading={dockHead?.toolbar ? null : <ChartHeading titleId={titleId} title={p.title} description={p.description} hints={extraSummaryHints} metricVersion={p.metricVersion}
      compact={compact || compactChrome} hideTitle={compactChrome} />}
    brush={brushable && <Button type="button" size={toolbarButtonSize} variant={chartToolVariant(compactChrome, brushMode)}
      aria-label={m('chartBrush')} title={m('chartBrush')} aria-pressed={brushMode} onClick={() => setBrushMode(!brushMode)}><BrushIcon className="size-3.5" aria-hidden />{!compactChrome && <span className="t-chart-tool">{m('chartBrush')}</span>}</Button>}
    reset={selectionEnabled && <Button type="button" size={toolbarButtonSize} variant={chartToolVariant(compactChrome)}
      aria-label={m('chartReset')} title={m('chartReset')} onClick={reset}><RotateCcw className="size-3.5" aria-hidden />{!compactChrome && <span className="t-chart-tool">{m('chartReset')}</span>}</Button>}
    table={{ shown: table, toggle: () => setTable(current => !current), buttonRef: tableToggle }}
    exportCsv={exportGate.allowed ? exportCsv : undefined}
    exportTools={exportGate.allowed && <>
      {p.imageCopy && <ChartImageCopyButton standalone={p.exportActions} onOutcome={exportGate.say} fileName={`${safeFileName(p.chartId)}.png`} capture={() => echartImageBlob(chart.current, unitLine)} />}
      {p.imagePrint && <ChartImagePrintButton standalone={p.exportActions} onOutcome={exportGate.say} title={() => document.getElementById(titleId)?.textContent ?? ''} capture={() => echartImageBlob(chart.current, unitLine)} />}
    </>}
    secondary={compactChrome && <>
      {hasKeys && chrome === 'minimal' && kindLegend}
      <p className="border-t border-border-subtle pt-2 text-text-secondary">{summary}</p>
    </>} />;
  const showSelectionSummary = p.showSelectionSummary !== false;
  const ChartPlot = spec.kind === 'histogram' && spec.markContinuity ? EChartInternal : EChart;
  return <section ref={chartRoot} {...fillChosen(size === 'fill' && chrome === 'standard' && showSelectionSummary && !nothingSelected)} role="region" aria-labelledby={titleId} aria-describedby={heatmap && unitLine ? `${summaryId} ${unitId}` : summaryId} data-analysis-chart={section ? '' : undefined} className={cn(compactChrome && 'group/chart', 'relative flex min-w-0 flex-col rounded-lg border border-border-subtle bg-surface-card elevation-panel', size === 'fill' && (chrome === 'standard' ? cn('h-full', fit ? 'min-h-min' : 'min-h-0') : FILL_CARD_CLASS), donutFloor && 'min-h-64 overflow-y-auto', embedded && 'rounded-none border-0 shadow-none')}>
    <AnalysisChartPart enabled={section !== null}>
      {preview ? <h3 id={titleId} className="sr-only">{p.title}</h3> : topN ? <>{rankingToolbar}{hasKeys && chrome === 'full' && kindLegend}
        {!compactChrome && <p id={summaryId} className="px-4 py-2 text-xs text-text-secondary">{summary}</p>}
      </> : <>{dockHead?.toolbar ? <>
        <h2 id={titleId} className="sr-only">{p.title}</h2>
        {(p.description || extraSummaryHints.some(Boolean)) && dockHead.description && createPortal(
          <InfoTip label={m('chartDescription')}>{chartDescriptionContent(p.description, extraSummaryHints)}</InfoTip>,
          dockHead.description,
        )}
        {createPortal(<DockChartToolbarWidth.Provider value={stripWidth ?? null}>{categoryToolbar}</DockChartToolbarWidth.Provider>, dockHead.toolbar)}
      </> : categoryToolbar}
        {hasKeys && chrome === 'full' && kindLegend}
        {!compactChrome && <p id={summaryId} className="px-4 py-2 text-xs text-text-secondary">{summary}</p>}
      </>}
      {(topN || !compactChrome) && <ImageActionStatus text={exportGate.status} />}
      {!topN && compactChrome && exportGate.allowed && <span role="status" className="sr-only">{exportGate.status}</span>}
      {compactChrome && <p id={summaryId} className="sr-only">{summary}</p>}
    </AnalysisChartPart>
    <ChartCollapseBody enabled={spec.kind === 'topNBar'} bodyRef={collapsibleBody} id={bodyId} expanded={expanded}>
    <AnalysisChartPart enabled={section !== null} body bounded={chrome === 'standard' && size === 'fill'} floor={fit !== null}>
      {unitRow && <ChartUnitLine id={unitId} parts={unitParts} compact={compact} place="row" />}
      <ChartLegendLayout enabled={chrome === 'standard' && (showLegend || !!unitLine)} row={hasKeys || !!unitLine || (showLegend && p.legendCaption != null)} keys={hasKeys} fill={size === 'fill' && !sharedRow} fitted={sharedRow} fit={fit} full={() => legendOf(true)} round={spec.kind === 'donut'} placement={p.legendPlacement} legend={legendOf(false)} caption={showLegend && p.legendCaption} wideCaption={timeView !== undefined}>
      {!expanded ? null : empty ? emptyBody : <div ref={fill.ref} {...fillPart('plot')} hidden={fit?.table?.place === 'instead'} role={canDrill ? 'group' : rowFloor ? 'region' : undefined}
        onScroll={rowFloor ? () => {
          const instance = chart.current;
          if (instance && !instance.isDisposed()) instance.dispatchAction({ type: 'hideTip' });
        } : undefined}
        onPointerDownCapture={brushable && brushMode ? event => {
          if (event.button === 0 && !(event.target as Element).closest('[data-heatmap-column-axis]')) {
            if (bound) brush.current = { kind: 'pending', marks: [] };
            brushDrag.start(event);
          }
        } : undefined}
        aria-label={canDrill ? m('chartPointsGroup') : undefined} aria-labelledby={rowFloor && !canDrill ? titleId : undefined}
        tabIndex={rowFloor || canDrill ? 0 : undefined} onMouseDown={spec.kind === 'heatmap' && rowFloor ? event => {
          // The scroll viewport is a keyboard stop. A canvas press, including Shift+click, should not move focus to it.
          if (event.button === 0 && event.target instanceof HTMLCanvasElement) event.preventDefault();
        } : undefined} onKeyDown={canDrill ? event => {
          if (event.key !== 'Enter' || brushMode) return;
          if (lastSelected?.drill) {
            event.preventDefault();
            lastSelected.drill();
          }
        } : undefined}
        // eslint-disable-next-line shadcn/no-inline-styles -- the plot keeps its fitted floor so the panel scrolls instead of clipping
        style={fit ? { minHeight: fit.plotBox } : undefined}
        className={cn('relative', size === 'fill' && (chrome === 'standard' ? cn('min-h-0 grow basis-0 overflow-hidden', fit && 'contain-size') : FILL_PLOT_CLASS), rowFloor && 'overflow-y-auto', donutFloor && 'min-h-28')}>
        <HeatmapGridContext.Provider value={heatmapGrid}>
        <HeatmapColumnAxisContext.Provider value={rowFloor ? fit?.plot ?? fill.height ?? 0 : null}><ChartPlot key={spec.kind} markContinuity={spec.kind === 'histogram' && spec.markContinuity} onReady={instance => { chart.current = instance; setInstanceReady(generation => generation + 1); }} onResize={width => { if (!topN || width !== measuredWidth.current) measureGrid(chart.current); }} option={option} height={canvasHeight} ariaLabel={typeof p.title === 'string' ? p.title : p.chartId}
          brushCursor={brushable ? { brushType, brushMode: 'single', silent: true } : undefined}
          onEvents={{
          ...(spec.kind === 'heatmap' && {
            mouseover: hoverCell,
            mousemove: hoverCell,
            mouseout: leaveCell,
            globalout: leaveCell,
          }),
          mousedown: ctrlPress.down,
          click: (params: PlotEvent) => { if (!ctrlPress.tail()) plotClick(params); },
          contextmenu: (params: PlotEvent) => {
            const event = params.event?.event;
            // Only a press on a chart mark is the chart's: elsewhere the browser keeps its menu.
            if (!ctrlPress.menu(event) || params.componentType !== 'series') return;
            event?.preventDefault?.();
            plotClick(params);
          },
          ...(canDrill || cellDrill ? { dblclick: (params: { componentType?: string; seriesIndex: number; dataIndex: number }) => {
            if (brushMode || params.componentType !== 'series') return;
            if (cellDrill) {
              const cell = activatingCell('dblclick', params);
              if (cell) activateCell(cell);
            }
            else rows.find(row => row.key === plotKey(params.seriesIndex, params.dataIndex))?.drill?.();
          } } : {}),
          finished: (_, instance) => measureGrid(instance),
          globalcursortaken: params => { if (brushable) setBrushMode(params.key === 'brush' && params.brushOption?.brushType === 'rect'); },
          brushselected: params => {
            if (!brushable || brush.current.kind === 'invalidated') return;
            const selections: { seriesIndex: number; dataIndex: number[] }[] = params.batch?.[0]?.selected ?? [];
            const marks = new Map<string, BrushMark>();
            for (const { seriesIndex, dataIndex } of selections) {
              if (!extended && seriesIndex !== 0) continue;
              for (const index of dataIndex) {
                const key = plotKey(seriesIndex, index);
                if (key) marks.set(key, { key, y: spec.kind === 'heatmap' ? rows[index]?.y : undefined });
              }
            }
            brush.current = { kind: 'pending', marks: [...marks.values()] };
          },
          brushEnd: (_, instance) => {
            if (!brushable) return;
            const pending = brush.current;
            if (bound) {
              brush.current = { kind: 'idle' };
              if (pending.kind === 'invalidated') clearBrush(chart.current, { silent: true });
              if (pending.kind !== 'pending') return;
            }
            const window = visibleHeatmapRows(instance);
            const visibleByRow = new Map<string, boolean>();
            const next = pending.kind === 'pending' ? pending.marks.flatMap(({ key, y }) => {
              if (!markKeys.has(key)) return [];
              if (!window || y === undefined) return [key];
              // ECharts Brush selects mark centers. Check both scroll edges when the drag ends.
              let visible = visibleByRow.get(y);
              if (visible === undefined) {
                const center = Number(instance.convertToPixel('yAxis', y));
                visible = center >= window.top && center < window.bottom;
                visibleByRow.set(y, visible);
              }
              return visible ? [key] : [];
            }) : [];
            const nextSet = new Set(next);
            if (spec.kind === 'heatmap') setTablePick(TABLE_PICK_NONE);
            changeSelection(old => old !== null && old.length === next.length && old.every(key => nextSet.has(key)) ? old : next);
          },
        }} /></HeatmapColumnAxisContext.Provider></HeatmapGridContext.Provider>
        {spec.kind === 'donut' && <DonutCentre name={selectedRows[0]?.label ?? spec.centerLabel ?? m('chartTotal')} value={cellText(selectedRows[0]?.value ?? total)} share={selectedRows[0] && shareOf(selectedRows[0])} height={canvasHeight} low={fitted} />}
      </div>}
      </ChartLegendLayout>
      {roundingNote && <p className="px-2 py-0.5 text-xs text-text-secondary">{roundingNote}</p>}
      <ChartGestureHint compact={compactChrome} hint={gestureHint} hidden={fit?.hints === 0} />
      {!preview && showSelectionSummary && selectionEnabled && !followingEmptyChart && <section {...(nothingSelected ? fillPart('quiet') : !inlineSummaryDetail && summaryDetails.length > 0 ? fillPart('extra-host') : undefined)} onFocus={() => { summaryHadFocus.current = true; }} onBlur={(event) => { releaseFocusLater(event.currentTarget, () => { summaryHadFocus.current = false; }); }} tabIndex={compactChrome && !(nothingSelected && fit?.quiet === false) && !(spec.kind === 'heatmap' && spec.cellActivation) && !selectedActionRow?.drill ? 0 : undefined} aria-label={m('chartSelectionSummaryRegion')} className={cn(compactChrome ? 'flex max-h-16 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 overflow-y-auto px-2 py-0.5 text-xs text-text-secondary' : 'px-4 py-2 text-xs text-text-secondary', !compactChrome && (embedded ? 'border-t border-border-subtle' : 'bg-surface-sunken'), nothingSelected && fit?.quiet === false && 'sr-only')}>
        {inlineSummaryDetail ? <span>{selectionSummary} · {inlineSummaryDetail.content}</span>
          : <>{selectionSummary}{summaryDetails.map(({ key, content }) => <p key={key} {...fillPart('extra')} hidden={fit?.extra === false}>{content}</p>)}</>}
        {spec.kind === 'heatmap' && spec.cellActivation && <Button size={compactChrome ? 'icon-xs' : 'toolbar'} variant="ghost" aria-label={compactChrome ? m('chartActivatePoint') : undefined} title={compactChrome ? m('chartActivatePoint') : undefined} disabled={brushMode || !selectedCell || selectedCell.actionable === false} onClick={() => { if (!brushMode && selectedCell) spec.cellActivation?.onActivate(selectedCell.x, selectedCell.y); }}>{compactChrome ? <Play className="size-3.5" aria-hidden /> : m('chartActivatePoint')}</Button>}
        {(selectedActionRow?.drill || showDisabledHeatmapDetails) && <Button size={compactChrome ? 'icon-xs' : 'toolbar'} variant="ghost" aria-label={compactChrome ? m('chartDetails') : undefined} title={compactChrome ? m('chartDetails') : undefined} disabled={!selectedActionRow?.drill} onClick={selectedActionRow?.drill}>{compactChrome ? <ExternalLink className="size-3.5" aria-hidden /> : m('chartDetails')}</Button>}
      </section>}
      {/* Narrow panels (#3655): the chart tables' cell spacing (`FrameTable`'s `px-3`) and one line per cell except the long-text columns (`wrapColumns`); the table scrolls sideways instead of wrapping. No vertical padding, so wide panels keep their row height. */}
      {/* eslint-disable-next-line shadcn/no-inline-styles -- the height a filled panel has left at runtime */}
      {table && <div {...fillPart('table')} style={fittedTable(fit)} className="overflow-auto px-4 py-2"><table tabIndex={spec.kind === 'histogram' ? 0 : undefined} className="t-body w-full"><caption className="t-caption">{p.title}{roundingNote && ` · ${roundingNote}`}</caption>
        <thead className={cn('bg-surface-sunken', fit && 'sticky top-0 z-1')}><tr>{(selectionEnabled ? [...headers, m('chartSelect')] : headers).map((h, i) => <th key={h} scope="col" className={cn('t-table-header', !wrapColumns.includes(i) && 'whitespace-nowrap', 'px-3', numericColumns.includes(i) && 'text-right')}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={row.key}>{(tableValues ? itemAt(tableValues, i) : headers.map(() => '')).map((value, j) => <td key={j} className={cn(!wrapColumns.includes(j) && 'whitespace-nowrap', 'px-3', numericColumns.includes(j) && 'text-right tabular-nums')}>{value}</td>)}{selectionEnabled && <td className="whitespace-nowrap px-3"><div className="flex items-center gap-1">
          {keySet.has(row.key) && <Checkbox aria-label={m('chartSelectItem', { label: tableSelectionLabel(row) })} checked={activeSet.has(row.key)}
            disabled={!markKeys.has(row.key)} onCheckedChange={() => toggle(row.key, 'table')} />}
          {row.drill && <Button size="toolbar" variant="ghost" onClick={row.drill}>{m('chartDetails')}</Button>}
        </div></td>}</tr>)}</tbody>
        {spec.kind === 'heatmap' && <HeatmapEmptyNames spec={spec} rows={rows} columnCount={headers.length + Number(selectionEnabled)} />}
      </table></div>}
      <ChartTrustFooter trust={p.trust} assessments={p.assessments} metricVersion={docked ? p.metricVersion : undefined} singleLine={docked} />
    </AnalysisChartPart>
    </ChartCollapseBody>
  </section>;
}

/** The room around the plot of a filled panel. Under a low one only a centred axis name and an edge stay; above it the name of an axis has its whole line. */
function withFoot({ grid, xAxis, yAxis }: EChartsCoreOption) {
  const { nameLocation, nameGap } = xAxis as { nameLocation?: string; nameGap?: number };
  const { top, bottom } = grid as { top: number; bottom: number };
  const named = [yAxis].flat().some(axis => !!(axis as { name?: string } | undefined)?.name);
  const least = nameLocation === 'middle' && nameGap !== undefined ? nameGap - 4 : 4;
  return { grid: { ...(grid as object), ...(named && { top: Math.max(top, CHART_MARKS.axisNameTop) }), foot: [Math.min(least, bottom), bottom] satisfies PlotFoot } };
}

function clearBrush(chart: ECharts | null, { silent }: { silent: boolean }) {
  if (!chart || chart.isDisposed?.()) return;
  const clear = { type: 'brush', areas: [] };
  if (silent) chart.dispatchAction(clear, { silent });
  else chart.dispatchAction(clear);
}

function Swatch({ color, unknown = false, fixed = false, rounded = false, mark }: { color: string | undefined; unknown?: boolean; fixed?: boolean; rounded?: boolean; mark?: LegendEdgeMark }) {
  return <ChartLegendSample kind="rect" fill={color} stroke={unknown ? token(colors.pattern) : undefined} dashed={unknown} rx={rounded ? CHART_MARKS.legendSwatchRadius : undefined} mark={mark} fixed={fixed} />;
}

function ChartCollapseBody({ enabled, bodyRef, id, expanded, children }: { enabled: boolean; bodyRef: RefObject<HTMLDivElement | null>; id: string; expanded: boolean; children: ReactNode }) {
  return enabled ? <div ref={bodyRef} id={id} hidden={!expanded} className={expanded ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>{children}</div> : <>{children}</>;
}
