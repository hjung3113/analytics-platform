import { usePanelPreview } from '../workspace/panelPreview';
import { useDockChartHead } from '../dock/DockChartHead';
import { ChartGestureHint, ChartInteractionToolbar } from './ChartInteractionToolbar';
import { chartToolVariant, type ChartChromeOptions } from './chartChrome';
import { useChartContextKey } from './chartContextKey';
import { LazySankeyChart } from './LazySankeyChart';
import type { SankeySpec } from './sankeySpec';
import type { ChartBounds, ChartBoundLabels } from './chartBounds';
import { BrushIcon, ChevronDown, ChevronUp, RotateCcw, Play, ExternalLink } from 'lucide-react';
import type { ChartTrust } from '../state/trustFormat';
import { cancelBrushDrag, useBrushDragEscape } from './brushDrag';
import { percent, unknownLabel, brushOptions, followedChartKey, isBrushableKind, isSingleSelectKind, warnMissingChartUnit } from './analysisChartShared';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useI18n, useMessages, usePlatformOptional } from '@ap/kernel';
import { Button, Checkbox, cn, type Tone } from '@ap/ui';
import type { Assessment, Reaggregation, Text } from '@ap/contracts';
import { COMPONENTS_MESSAGES } from '../messages';
import { useThemeRevision, type ThemeColorToken } from '@ap/ui/theme';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { chartTheme, EChart, EChartInternal, token } from './EChart';
import { downloadChartCsv } from './analysisChartCsv';
import { ChartImageCopyButton, ChartImagePrintButton, ImageActionStatus, useImageActionGate, type ChartExportActionsPolicy } from './ChartImageCopyButton';
import { echartImageBlob } from './chartImageCopy';
import { safeFileName } from '../table/download';
import { chartData, chartColors as colors, cellKey as keyOf, chartDiagnostic as diagnostic, heatmapNullLabel, heatmapReadingDetail, heatmapVisibleReading, type ChartRow } from './analysisChartData';
import { KindLegend } from './analysisChartKinds';
import { heatmapMinCanvasHeight, heatmapSymbol, heatmapSymbolSize } from './analysisChartGeometry';
import { HeatmapColumnAxisContext, HeatmapGridContext, chartGridRect, heatmapHoverByDom, heatmapSizeByGrid, heatmapTooltipPosition, isHeatmapSizedByEngine, visibleHeatmapRows } from './heatmapGridContext';
import { CHART_HEIGHTS, CHART_MARKS, chartFontFamily, selectionRing } from './chartMarks';
import { categoryOtherBlocked, categoryOtherWarning, validCategoryTopN, type CategoryTopN } from './categoryTopN';
import { AnalysisSectionContext, resolveAnalysisChartSize, analysisChartHeight, fillChartHeight, FILL_CARD_CLASS, FILL_PLOT_CLASS, type ChartSize } from '../archetypes/AnalysisSectionContext';
import { useElementSize } from '../state/useElementSize';
import { HeatmapRamp } from './HeatmapRamp';
import { heatmapRampScale } from './heatmapScale';
import { ChartStatusLegend } from './ChartStatusLegend';
import { ChartStatusText } from './ChartStatusText';
import { chartColorContrast, distinctStatuses, heatmapMissingOutlines, heatmapOutlineColors, heatmapSelectionOutlines, heatmapStatusLabelSize, heatmapStatusOutlines, statusColor, statusColorToken, statusLabel, statusMarker, statusRing, statusText, type ChartStatus } from './chartStatus';
import { AnalysisChartPart, ChartHeading, ChartTrustFooter, ChartLegendLabel, ChartLegendLayout } from './analysisChartFrameParts';
import { DeclaredQueryPanelContext, useEmbeddedChrome, useInWorkspacePanel, WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { useHeldDrawing, useSameValue } from './chartDrawing';
import type { ChartRowGroups } from './chartRowGroups';
import { kindItemTooltip } from './kindItemTooltip';
import { HEATMAP_CATEGORY_TOKENS, UNKNOWN_HEATMAP_CATEGORY_TOKENS } from './heatmapCategories';
import { referenceMarkOptions, type ChartReferenceOptions } from './referenceMarks';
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
const HEATMAP_TEXT_CONTRAST = 4.5;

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

export type HeatmapCell = {
  x: string; y: string; value: number | null; status?: ChartStatus; category?: string;
  /** Localized judgment and optional reason for the tooltip, selection summary, accessible name and data table. */
  reading?: Pick<ChartStatus, 'label' | 'reason'> & {
    /** The category conveys this judgment in the visible table and selection summary. */
    categoryCoversLabel?: boolean;
  };
  /** Set to false to disable Details and cell activation while keeping the cell selectable. */
  actionable?: boolean;
  /** Set to false for a placeholder that has no mark to share through markSelection. */
  markSelectable?: boolean;
};
export type HeatmapCategory = { id: string; label: Text; tone: Tone };
export type HeatmapSpec = ChartReferenceOptions & {
  kind: 'heatmap';
  /** Explicit axis order. Missing coordinates remain empty; null is an unmeasured cell. */
  xLabels: string[]; yLabels: string[]; cells: HeatmapCell[];
  /** Label for explicit null values. Defaults to the localized Not measured label. */
  nullLabel?: string;
  /** Controlled plot outline and fallback action cell by axis label. Null clears it; `label` can replace the default summary label. */
  selectedCell?: { x: string; y: string; label?: string } | null;
  /** Opt-in categorical fill and legend; missing/unknown category ids use the unknown fill and label. */
  categories?: readonly HeatmapCategory[];
  /** Positive row floor in px; fill plots scroll vertically, other sizes grow. Shows every y label. */
  minRowHeight?: number;
  /** Keep status outlines and accessible text; omit repeated cell glyphs. Default: marker. */
  statusDisplay?: 'marker' | 'border';
  /** Thresholds are only for approved real judgements, not inferred status. */
  scale?: { type: 'sequential'; domain?: [number, number] }
    | { type: 'diverging'; pivot: number; pivotLabel?: string; domain?: [number, number]; lowerIsBetter?: boolean }
    | { type: 'threshold'; breaks: [number, number]; labels: [string, string, string] };
  valueFormat?: (v: number) => string;
  /** Explicit drill from Details only; canvas clicks select. */
  onCellClick?: (x: string, y: string) => void;
  /** Opt-in canvas gesture; the keyboard selection action invokes the same callback. */
  cellActivation?: { on: 'click' | 'dblclick'; onActivate: (x: string, y: string) => void };
};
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
  id: string; x: number | null; y: number | null; group?: string; label?: string;
  /** Category mode only: a cell in xCategories.order; x is ignored. */
  category?: string;
  /** Consumer-given judgement, never inferred by the SDK. */
  status?: ChartStatus;
};
export type ScatterSpec = ChartReferenceOptions & {
  kind: 'scatter'; points: ScatterPoint[]; xUnit: string; xLabel: string; yLabel: string;
  /** Display text for a non-null y reading, without its unit. Coordinates, bounds, status and CSV stay raw. */
  valueFormat?: (v: number) => string;
  selectedId?: string | null;
  /** Opt-in calmer dense scatter; table, CSV and summary remain unchanged. */
  density?: 'default' | 'quiet';
  groups?: { id: string; label: string; color?: ThemeColorToken }[];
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
export type BoxStats = {
  /** Caller-owned whisker endpoints: extrema for minMax, outermost inliers within Tukey fences for tukey. */
  min: number; q1: number; median: number; q3: number; max: number; outliers?: number[]; n?: number;
};
export type BoxPlotSpec = ChartReferenceOptions & {
  kind: 'boxPlot'; groups: { id: string; label: string; stats: BoxStats | null }[];
  selectedId?: string | null;
  /** Changes the description and validates endpoints; never infers observations or quartiles. */
  whisker: 'minMax' | 'tukey'; referenceLines?: { value: number; label: string }[];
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
};
export type TopNBarItem = { id: string; label: string; value: number; colorToken: ThemeColorToken };
export type TopNBarSpec = ChartReferenceOptions & {
  kind: 'topNBar'; items: TopNBarItem[];
  categoryTopN?: CategoryTopN;
  /** Set to 'sum' to allow categoryTopN to group omitted values. */
  reaggregation?: Reaggregation;
  legend?: { label: string; colorToken: ThemeColorToken }[];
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
export type CategoryChartSpec = HeatmapSpec | DonutSpec | ScatterSpec | BoxPlotSpec | ParetoSpec | TopNBarSpec | HistogramSpec;
export type ChartSpec = CategoryChartSpec | SankeySpec;
export type AnalysisChartProps = ChartChromeOptions & {
  chartId: string; title: ReactNode; description?: ReactNode; metricVersion?: string; unit: string;
  /** Trust footer: the response `Trust` (shown via `DataTrustIndicator`, details in popover), `null` (no footer), or an already formatted `{ source, updated, coverage }` text triple (moved into the trust detail popover). */
  trust?: ChartTrust;
  /** Response `assessments` paired with `trust` so confirmed problems show as a warning label in the chart footer. */
  assessments?: Assessment[];
  height?: number; size?: ChartSize; emptyText?: string; spec: ChartSpec;
  /** Overrides the default empty text in the plot body and hides the legend while shown. */
  emptyContent?: ReactNode;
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

const sequential = [colors.seq0, colors.seq1, colors.seq2, colors.seq3, colors.seq4] as const;
const diverging = [colors.div0, colors.div1, colors.div2, colors.div3, colors.div4] as const;
export function AnalysisChart(p: AnalysisChartProps) {
  return p.spec.kind === 'sankey' ? <LazySankeyChart {...p} spec={p.spec} /> : <CategoryChart {...p} spec={p.spec} />;
}

/** Kind-specific chart selection is local by default. Activation and Details are explicit consumer callbacks. */
function CategoryChart(p: AnalysisChartProps & { spec: CategoryChartSpec }) {
  const { t, lang } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const platform = usePlatformOptional();
  const global = platform?.global ?? null;
  const exportGate = useImageActionGate(p.exportActions);
  const section = useContext(AnalysisSectionContext);
  // Inside a panel or a board pane the container owns the border and radius, as for AnalysisChartFrame and the table (#1166).
  const embedded = useEmbeddedChrome();
  const panel = useInWorkspacePanel();
  const declaredPanel = useContext(DeclaredQueryPanelContext);
  const panelVisible = useContext(WorkspacePanelVisibleContext);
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
  const titleId = useId(); const summaryId = useId();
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
  const [plotSize, setPlotSize] = useState({ width: 0, height: 0 });
  const heatmapXCount = spec.kind === 'heatmap' ? spec.xLabels.length : 0;
  const heatmapYCount = spec.kind === 'heatmap' ? spec.yLabels.length : 0;
  const heatmapGrid = useMemo(
    () => spec.kind === 'heatmap' ? { xCount: heatmapXCount, yCount: heatmapYCount } : null,
    [spec.kind, heatmapXCount, heatmapYCount],
  );
  const topN = spec.kind === 'topNBar';
  // Top N's numeric ticks, fitted to the drawn plot (#3467). The measurement belongs to the engine and the width it was taken at: `width` makes
  // the next read at that width a no-op (the `finished` of our own fitted option must not measure again), `split` is the only part the option sees.
  const [topNTicks, setTopNTicks] = useState<{ width: number; split: FittedSplit }>({ width: 0, split: null });
  const topNSplit = topN ? topNTicks.split : null;
  useEffect(() => {
    if (topN && !p.unit.trim()) warnMissingChartUnit(p.chartId);
  }, [p.chartId, p.unit, topN]);
  const blockedOther = 'categoryTopN' in spec && categoryOtherBlocked(spec.categoryTopN, spec.reaggregation);
  const warnedOther = useRef(false);
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' && blockedOther && !warnedOther.current) {
      console.warn(`AnalysisChart: ${categoryOtherWarning}`);
    }
    warnedOther.current = blockedOther;
  }, [blockedOther]);
  const brushable = isBrushableKind(spec.kind);
  const brushType: 'rect' | false = brushMode ? 'rect' : false;
  const liveBrushType = useRef(brushType);
  useLayoutEffect(() => { liveBrushType.current = brushType; }, [brushType]);
  const singleSelect = isSingleSelectKind(spec.kind);
  const { cells, rows, total, extended } = useMemo(() => chartData(spec, lang, p.unit), [spec, lang, p.unit]);
  const empty = extended ? extended.empty : spec.kind === 'heatmap' ? !cells.length : total === 0;
  const showLegend = !(empty && p.emptyContent != null);
  const statusLegend = useMemo(() => distinctStatuses(cells.map(c => c.status)), [cells]);
  const hasStatuses = statusLegend.length > 0;
  const summaryStatusColors = useMemo(() => {
    void themeRevision;
    const colors = new Map<ChartStatus['tone'], string>();
    for (const status of statusLegend) if (!colors.has(status.tone)) colors.set(status.tone, statusColor(status));
    return colors;
  }, [statusLegend, themeRevision]);
  // `fill`: the plot box takes the height its container leaves; a top-N bar keeps its row-count height only until that is measured.
  const minRowHeight = spec.kind === 'heatmap' ? spec.minRowHeight : undefined;
  const rowFloor = minRowHeight !== undefined && Number.isFinite(minRowHeight) && minRowHeight > 0 ? minRowHeight : undefined;
  const fill = useElementSize(size === 'fill' || rowFloor !== undefined, true, true);
  const fittedDonut = spec.kind === 'donut' && size === 'fill' && chrome === 'standard';
  const donutMinimumHeight = 112;
  // The engine's box is whole px: a fractional attach read and the observer's exact box are the same height.
  const fillHeight = fill.height === null ? null : Math.round(fill.height);
  const measuredFillHeight = chrome === 'standard' ? Math.max(0, fillHeight ?? 0) : fillChartHeight(fillHeight);
  const height = p.height ?? (size === 'fill' && fill.height !== null ? measuredFillHeight : spec.kind === 'topNBar' ? Math.max(120, rows.length * CHART_HEIGHTS.rowPitch + 24) : analysisChartHeight(size, CHART_HEIGHTS.regular));
  let canvasHeight = height;
  if (rowFloor && spec.kind === 'heatmap') canvasHeight = Math.max(height, heatmapMinCanvasHeight(spec.yLabels.length, rowFloor));
  if (fittedDonut) canvasHeight = Math.max(donutMinimumHeight, height);
  const keys = useMemo(() => rows.flatMap(row => row.groupLabel === undefined ? [row.key] : []), [rows]);
  // Selection lookups by set: a point count times a selection count of `includes` compares otherwise (#2812).
  const keySet = useMemo(() => new Set(keys), [keys]);
  const contextKey = useChartContextKey({ drill: p.markSelection !== undefined });
  const [previousContext, setPreviousContext] = useState(contextKey);
  const bound = p.markSelection !== undefined;
  const boundKeys = p.markSelection?.keys;
  const brushAddress = bound ? JSON.stringify([platform?.url, boundKeys]) : undefined;
  const sharesDonutMarks = bound && spec.kind === 'donut';
  const markKeys = useMemo(() => bound && (sharesDonutMarks || spec.kind === 'heatmap')
    ? new Set(rows.filter(row => row.markSelectable !== false && (!sharesDonutMarks || row.value !== 0) && keySet.has(row.key)).map(row => row.key))
    : keySet, [bound, sharesDonutMarks, spec.kind, rows, keySet]);
  const following = bound ? boundKeys === undefined && followedKey !== undefined : selected === null;
  const followingEmptyChart = following && empty;
  // The selection summary unmounts when a followed chart empties; if it held focus, hand it to the table toggle (or the chart).
  const chartRoot = useRef<HTMLElement>(null);
  const tableToggle = useRef<HTMLButtonElement>(null);
  const summaryHadFocus = useRef(false);
  useLayoutEffect(() => {
    if (!followingEmptyChart || !summaryHadFocus.current) return;
    summaryHadFocus.current = false;
    if (document.activeElement !== document.body) return;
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
    if (!bound && selected !== null) return selected.filter(key => keySet.has(key));
    if (followedKey == null || empty) return [];
    const drawn = extended ? extended.seriesKeys.some(keys => keys.includes(followedKey)) : keySet.has(followedKey);
    if (bound && spec.kind === 'heatmap' && !markKeys.has(followedKey)) return [];
    return drawn ? [followedKey] : [];
  }, [previousContext, contextKey, bound, boundKeys, singleSelect, selected, followedKey, keySet, markKeys, extended, empty, spec.kind]);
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
  const invalidateBrush = useCallback(() => {
    if (brush.current.kind !== 'pending') return;
    brush.current = { kind: bound ? 'invalidated' : 'idle' };
    if (bound) cancelBrushDrag(chart.current, brushOptions({ heatmap }).brush, liveBrushType.current);
  }, [bound, heatmap]);
  const hovered = useRef<{ key: string; instance: ECharts } | null>(null);
  const armBrushEscape = useBrushDragEscape(chart, () => {
    brush.current = { kind: bound ? 'invalidated' : 'idle' };
    cancelBrushDrag(chart.current, brushOptions({ heatmap }).brush, liveBrushType.current);
  });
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
    changeSelection(() => []);
    setTablePick(TABLE_PICK_NONE);
    if (brushable) clearBrush(chart.current, { silent: bound });
    if (spec.kind === 'donut') spec.onSelectedChange?.(null);
  };
  const toggle = (key: string, source: 'plot' | 'table', commit?: NonNullable<AnalysisChartProps['markSelection']>['onChange']) => {
    if (spec.kind === 'heatmap') setTablePick(source === 'table' && canPreferTableSelection ? TABLE_PICK_PENDING : TABLE_PICK_NONE);
    if (spec.kind === 'donut') {
      const next = activeSet.has(key) ? [] : [key];
      changeSelection(() => next);
      spec.onSelectedChange?.(next.length ? spec.slices.find(slice => JSON.stringify(['slice', slice.id]) === key)?.id ?? null : null);
      return;
    }
    changeSelection(previous => {
      const old = previous ?? active;
      return old.includes(key) ? old.filter(k => k !== key) : singleSelect ? [key] : [...old, key];
    }, commit);
  };
  const format = useCallback((v: number) => ('valueFormat' in spec ? spec.valueFormat?.(v) : undefined) ?? String(v), [spec]);
  const nullLabel = spec.kind === 'heatmap' ? heatmapNullLabel(spec, lang) : unknownLabel(lang);
  const valueText = useCallback((v: number | null) => v === null ? nullLabel : `${format(v)} ${p.unit}`, [nullLabel, format, p.unit]);
  // A held option can outlive the render that built its tooltip. Hover uses the latest formatter after commit.
  const liveTooltip = useRef<((params: unknown) => string) | null>(null);
  const scale = spec.kind === 'heatmap' && spec.categories === undefined ? spec.scale : undefined;
  const validThreshold = scale?.type !== 'threshold' || scale.breaks[0] < scale.breaks[1];
  const ramp = useMemo(() => {
    if (spec.kind !== 'heatmap' || spec.categories !== undefined) return undefined;
    if (scale?.type === 'threshold' && validThreshold) return undefined;
    if (!validThreshold) diagnostic('threshold breaks must be increasing; using sequential scale');
    let domain = scale && 'domain' in scale ? scale.domain : undefined;
    if (!domain) {
      const values = cells.flatMap(cell => cell.value === null ? [] : [cell.value]);
      domain = values.length ? [Math.min(...values), Math.max(...values)] : [0, 0];
    }
    if (scale?.type !== 'diverging') return heatmapRampScale(domain, sequential);
    const [min, max] = domain;
    const half = Math.max(Math.abs(min - scale.pivot), Math.abs(max - scale.pivot));
    const symmetric = [scale.pivot - half, scale.pivot + half] as const;
    const [low, lowMiddle, middle, highMiddle, high] = diverging;
    return heatmapRampScale(symmetric, scale.lowerIsBetter === false ? [high, highMiddle, middle, lowMiddle, low] : diverging);
  }, [spec, scale, validThreshold, cells]);
  const positionTooltip = useCallback((point: number[], _params: unknown, _element: unknown, _rect: unknown,
    size: { viewSize: number[]; contentSize: number[] }) => heatmapTooltipPosition(chart.current, point, size), []);
  const { builtOption, formatTooltip } = useMemo(() => {
    void themeRevision;
    const theme = chartTheme();
    // One computed-style read per token for this option, not two per cell; index and selection lookups by map and set (#822).
    const read = new Map<ThemeColorToken, string>();
    const tone = (name: ThemeColorToken) => { let value = read.get(name); if (value === undefined) { value = token(name); read.set(name, value); } return value; };
    const xIndex = new Map(spec.kind === 'heatmap' ? spec.xLabels.map((label, index) => [label, index] as const) : []);
    const yIndex = new Map(spec.kind === 'heatmap' ? spec.yLabels.map((label, index) => [label, index] as const) : []);
    const borderOnly = spec.kind === 'heatmap' && spec.statusDisplay === 'border';
    const categories = spec.kind === 'heatmap' && spec.categories !== undefined ? new Map(spec.categories.map(category => [category.id, category])) : undefined;
    const categoryTokens = (cell: HeatmapCell) => {
      const category = cell.category === undefined ? undefined : categories?.get(cell.category);
      return category ? HEATMAP_CATEGORY_TOKENS[category.tone] : UNKNOWN_HEATMAP_CATEGORY_TOKENS;
    };
    function cellColor(value: number | null) {
      if (value === null) return tone(colors.unknown);
      if (scale?.type === 'threshold' && validThreshold) return tone(value < scale.breaks[0] ? colors.good : value < scale.breaks[1] ? colors.warn : colors.critical);
      const shade = ramp?.colorFor(value);
      return shade === undefined ? undefined : tone(shade);
    }
    const heatmapSeries = () => {
      if (spec.kind !== 'heatmap') return [];
      const size = heatmapSymbolSize(plotSize.width, plotSize.height, spec.xLabels.length, spec.yLabels.length);
      const takenIds = new Set<string>();
      const selectionStroke = tone(colors.selection);
      const paint = heatmapOutlineColors(tone, theme.tooltip.textStyle.color);
      const surface = tone('surface-card');
      const foreground = theme.tooltip.textStyle.color;
      // eslint-disable-next-line shadcn/no-raw-colors -- SDK theme token for a light label on the darkest chart fills
      const valueLight = tone('text-on-accent');
      const labelFontSize = theme.referenceLine.label.fontSize;
      let labelFontFamily: string | undefined;
      const textByFill = new Map<string, { color: string; backgroundColor?: string }>();
      const categoryText = new Map<ThemeColorToken, { color: string; backgroundColor?: string }>();
      const labelPaint = (fill: string) => {
        const cached = textByFill.get(fill);
        if (cached) return cached;
        let color = foreground;
        let contrast = chartColorContrast(foreground, fill);
        for (const candidate of [valueLight, surface]) {
          const score = chartColorContrast(candidate, fill);
          if (score > contrast) { color = candidate; contrast = score; }
        }
        const result = contrast >= HEATMAP_TEXT_CONTRAST ? { color } : { color: foreground, backgroundColor: surface };
        textByFill.set(fill, result);
        return result;
      };
      const categoryLabelPaint = ({ fill, text }: { fill: ThemeColorToken; text: ThemeColorToken }) => {
        const cached = categoryText.get(fill);
        if (cached) return cached;
        const color = tone(text);
        const background = tone(fill);
        const result = chartColorContrast(color, background) >= HEATMAP_TEXT_CONTRAST ? { color } : labelPaint(background);
        categoryText.set(fill, result);
        return result;
      };
      const missingCells: (number | null)[][] = [];
      const statusCells: Parameters<typeof heatmapStatusOutlines>[0][number][] = [];
      const selectionItems: Parameters<typeof heatmapSelectionOutlines>[0][number][] = [];
      const data = cells.map(cell => {
        const key = keyOf(cell.x, cell.y);
        const controlled = key === effectiveControlledKey;
        const outlined = isOutlinedKey(key);
        const x = xIndex.get(cell.x) ?? -1;
        const y = yIndex.get(cell.y) ?? -1;
        const value = [x, y, cell.value];
        const category = categories && categoryTokens(cell);
        const fill = category ? tone(category.fill) : cellColor(cell.value);
        const status = cell.status;
        const statusPaint = status && fill !== undefined ? paint.status(status, fill) : undefined;
        if (status && fill !== undefined) statusCells.push({ value, status, fill, opacity: 1 });
        if (outlined && x >= 0 && y >= 0) selectionItems.push({ x, y, dashed: cell.value === null && !controlled });
        if (!status && cell.value === null) missingCells.push(value);
        const markerStatus = borderOnly ? undefined : status;
        const marker = markerStatus && statusMarker(markerStatus, { fontSize: labelFontSize, color: tone(statusColorToken(markerStatus)), surface });
        const label = valueText(cell.value);
        const combined = marker ? `${label}\n{statusGap| }\n${marker.formatter}` : label;
        let measuredSize: [number, number] | undefined;
        let fittedLabel = '';
        const fitLabel = ([width, height]: [number, number]) => {
          // SSR and engine substitutes can provide their own symbol size without the visual stage.
          if (!width && !height && !(heatmapGrid && heatmapSizeByGrid.has(heatmapGrid))) return combined;
          const ring = statusRing(Math.min(width, height));
          const padding = CHART_MARKS.heatmapLabelPadding + (statusPaint ? ring.border + (statusPaint.backing ? ring.backing : 0) : 0);
          if (height - 2 * padding < labelFontSize) return '';
          const font = { fontFamily: labelFontFamily ??= chartFontFamily(), fontSize: labelFontSize, fontWeight: 400 };
          const fits = (text: string | undefined, glyph: ChartStatus | undefined) => {
            const box = heatmapStatusLabelSize(text, glyph, font);
            return box.width + 2 * padding <= width && box.height + 2 * padding <= height;
          };
          if (fits(label, markerStatus)) return combined;
          if (markerStatus && fits(undefined, markerStatus)) return marker?.formatter ?? '';
          return fits(label, undefined) ? label : '';
        };
        const formatter = () => {
          const next = (heatmapGrid && heatmapSizeByGrid.get(heatmapGrid)) ?? size;
          if (next !== measuredSize) {
            fittedLabel = fitLabel(next);
            measuredSize = next;
          }
          return fittedLabel;
        };
        return {
          value,
          itemStyle: { color: fill, borderWidth: 0 },
          label: {
            ...marker, show: true, position: 'inside', fontSize: labelFontSize, formatter,
            ...(marker && { rich: { ...marker.rich, statusGap: { height: CHART_MARKS.heatmapStatusLabelGap, lineHeight: CHART_MARKS.heatmapStatusLabelGap } } }),
            ...(category ? categoryLabelPaint(category) : labelPaint(fill ?? surface)),
            textBorderWidth: 0,
          },
        };
      });
      return [
        { type: 'scatter', symbol: heatmapSymbol(size[0] > 0 && size[1] > 0 ? size : [CHART_MARKS.heatmapGap, CHART_MARKS.heatmapGap]), symbolSize: size, itemStyle: { opacity: 1 }, emphasis: { disabled: true, focus: 'none', scale: false, itemStyle: { color: 'inherit', opacity: 1 } }, ...referenceMarkOptions(theme, spec.referenceMarks), data },
        ...heatmapMissingOutlines(missingCells, size, takenIds, tone(colors.pattern)),
        ...heatmapStatusOutlines(statusCells, size, takenIds, paint.status),
        ...heatmapSelectionOutlines(selectionItems, size, takenIds, selectionStroke, () => surface),
      ];
    };
    const option: EChartsCoreOption = extended ? extended.option(active, topN ? topNSplit : undefined) : spec.kind === 'heatmap' ? {
      tooltip: kindItemTooltip<{ dataIndex: number }>(params => {
        const row = rows[params.dataIndex];
        return row && [`${row.x} · ${row.y}: ${valueText(row.value)}`, row.categoryLabel, statusText(row.status), heatmapReadingDetail(row)];
      }),
      grid: { top: 16, bottom: 16, left: 16, right: 16, containLabel: true },
      xAxis: { type: 'category', data: spec.xLabels, axisLine: theme.axisLine, axisLabel: { ...theme.axisLabel, interval: 'auto', hideOverlap: true }, splitLine: theme.splitLine },
      yAxis: { type: 'category', data: spec.yLabels, axisLine: theme.axisLine, axisLabel: { ...theme.axisLabel, interval: rowFloor ? 0 : 'auto', hideOverlap: !rowFloor }, splitLine: theme.splitLine },
      ...brushOptions({ heatmap: true }),
      series: heatmapSeries(),
    } : {
      tooltip: kindItemTooltip<{ dataIndex: number }>(params => {
        const row = rows[params.dataIndex];
        return row && [`${row.groupLabel ?? row.label}: ${valueText(row.value)}`, percent(row.share ?? 0)];
      }),
      series: [{ type: 'pie', radius: ['55%', '80%'], itemStyle: { borderRadius: CHART_MARKS.donutRadius }, selectedMode: false, emphasis: { focus: 'none', scale: false }, label: { show: false }, data: rows.map(row => ({ name: row.label, value: row.value, itemStyle: { color: row.color === undefined ? undefined : token(row.color), borderColor: token(colors.selection), borderWidth: selectionRing(activeSet.has(row.key)) } })) }],
    };
    // Each kind builds this single tooltip through kindItemTooltip.
    const tooltip = option.tooltip as { formatter: (params: unknown) => string };
    const builtOption = { ...option, tooltip: {
      ...tooltip,
      ...(rowFloor && { position: positionTooltip, hideDelay: 0, displayTransition: false }),
      formatter: (params: unknown) => liveTooltip.current?.(params) ?? '',
    } };
    return { builtOption, formatTooltip: tooltip.formatter };
  // `size` and `lang` are deliberate re-run triggers: a new option object makes ECharts re-lay out the plot for the new size/language.
  // The option does not read the height: the engine follows it through its own size (`height` prop), so a height that settles after
  // the first draw does not rebuild the option (#4426).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional triggers, see comment above
  }, [spec, cells, rows, extended, active, activeSet, controlledCell, effectiveControlledKey, isOutlinedKey, plotSize, topNSplit, topN, valueText, size, lang, rowFloor, themeRevision, heatmapGrid, scale, validThreshold, ramp, positionTooltip]);
  useLayoutEffect(() => { liveTooltip.current = formatTooltip; }, [formatTooltip]);
  const option = useHeldDrawing(builtOption, declaredPanel !== null, lang);
  /** Reads the layout Top N and the heatmap fit to: the drawn grid rect. A Top N measurement taken at the width already stored is skipped. */
  const measureGrid = useCallback((instance: ECharts | null) => {
    // A hidden panel still has the grid from its last draw. Measure after the held option is drawn on reveal.
    if (!panelVisible || !instance || instance.isDisposed?.()) return;
    if (topN) {
      const width = instance.getWidth();
      if (width <= 0 || width === topNTicks.width) return;
      const rect = chartGridRect(instance);
      setTopNTicks({ width, split: rect ? fittedSplit(rect.width) : null });
      return;
    }
    if (spec.kind === 'heatmap' && isHeatmapSizedByEngine(instance)) return;
    const rect = spec.kind === 'heatmap' ? chartGridRect(instance) : undefined;
    if (!rect) return;
    setPlotSize(old => old.width === rect.width && old.height === rect.height ? old : { width: rect.width, height: rect.height });
  }, [panelVisible, spec.kind, topN, topNTicks.width]);
  // New rows can change the drawn plot at the same width: the next `finished` must be allowed to measure again (the tick setting stays until it does).
  useEffect(() => {
    if (topN) setTopNTicks(old => old.width === 0 ? old : { width: 0, split: old.split });
  }, [extended, topN]);
  useEffect(() => {
    measureGrid(chart.current);
  }, [option, instanceReady, measureGrid]);
  const summary = extended?.summary ?? (spec.kind === 'heatmap'
    ? m('chartHeatmapSummary', { cells: cells.length, missing: spec.xLabels.length * spec.yLabels.length - cells.length, unknown: cells.filter(c => c.value === null).length, nullLabel: spec.nullLabel ?? nullLabel.toLowerCase(), unit: p.unit })
    : m('chartDonutSummary', { count: rows.length, total: format(total), unit: p.unit }));
  const controlledActionRows = controlledActionRow ? [controlledActionRow] : [];
  const actionRows = controlledCellSupplied ? controlledActionRows : selectedRows;
  const summaryRows = actionRows;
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
  const headers = extended?.headers ?? (spec.kind === 'heatmap' ? ['x', 'y', m('chartHeaderValue'), ...(categorical ? [m('chartHeaderCategory')] : []), ...(showHeatmapStatusColumn ? [m('chartHeaderStatus')] : [])] : [m('chartHeaderName'), m('chartHeaderValue'), '%']);
  const tableValues = extended?.tableValues ?? rows.map(row => {
    if (spec.kind !== 'heatmap') return [row.groupLabel ?? row.label, valueText(row.value), percent(row.share ?? 0)];
    const values = [row.x, row.y, valueText(row.value)];
    if (categorical) values.push(row.categoryLabel);
    if (showHeatmapStatusColumn) {
      const { status, detail } = heatmapVisibleReading(row);
      values.push([statusText(status), detail].filter(Boolean).join(' · '));
    }
    return values;
  });
  const tableSelectionLabel = (row: ChartRow) => {
    if (!row.reading) return row.label;
    const value = row.value === null ? undefined : valueText(row.value);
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
    const content = <>{caption}{status && <>{caption && ': '}<ChartStatusText status={status} color={summaryStatusColors.get(status.tone)} /></>}{detail && <>{(caption || status) && ' · '}{detail}</>}</>;
    return [{ key: row.key, content }];
  }) : [];
  const inlineSummaryDetail = summaryRows.length === 1 && summaryRows[0]?.reading ? summaryDetails[0] : undefined;
  const numericColumns = extended?.numericColumns ?? (spec.kind === 'donut' ? [1, 2] : []);
  // #3655: short columns stay on one line; columns of unbounded free text (outlier list, status reason) wrap so they do not widen the table.
  const wrapColumns = extended?.wrapColumns ?? (spec.kind === 'heatmap' && showHeatmapStatusColumn ? [headers.length - 1] : []);
  function exportCsv() {
    const exportHeaders = showHeatmapStatusColumn && !hasStatuses ? headers.slice(0, -1) : headers;
    const csvHeaders = extended?.csvHeaders ?? [...exportHeaders.map((header, i) => i === (spec.kind === 'heatmap' ? 2 : 1) ? `${header} (${p.unit})` : header), ...(hasStatuses ? [m('chartHeaderReason')] : [])];
    const csvValues = extended?.csvValues ?? rows.flatMap(row => {
      if (spec.kind !== 'heatmap') return [[row.groupLabel ?? row.label, row.value ?? nullLabel, row.share ?? 0]];
      const { x, y } = row;
      const categoryLabel = categorical ? row.categoryLabel : undefined;
      if (x === undefined || y === undefined || (categorical && categoryLabel === undefined)) return [];
      return [[x, y, row.value ?? nullLabel, ...(categoryLabel === undefined ? [] : [categoryLabel]),
        ...(hasStatuses ? [row.status?.label ?? '', row.status?.reason ?? ''] : [])]];
    });
    try { downloadChartCsv({ ...p, context: global ?? {} }, csvHeaders, csvValues); } catch {
      exportGate.say(m('chartExportCsvFailed', { chartId: p.chartId }), 'warning');
      return;
    }
    exportGate.say(m('chartExportedCsv', { chartId: p.chartId }));
  }
  const categoryLegend = spec.kind === 'heatmap' && spec.categories?.map(category => <span key={category.id} className={cn('inline-flex items-center gap-1', chrome === 'standard' && 'min-w-0 max-w-full')}>
    <Swatch color={token(HEATMAP_CATEGORY_TOKENS[category.tone].fill)} fixed={chrome === 'standard'} />
    {chrome === 'standard' ? <ChartLegendLabel name={category.label[lang]} /> : category.label[lang]}
  </span>);
  const thresholdColors: readonly ThemeColorToken[] = [colors.good, colors.warn, colors.critical];
  const pivotLabel = scale?.type === 'diverging' && ramp && ramp.steps.length > 1
    ? scale.pivotLabel ?? m('chartTarget', { pivot: format(scale.pivot) })
    : undefined;
  const kindLegend = <>{spec.kind === 'heatmap' && <div className={cn('px-4 py-2 text-text-secondary', compact ? 'text-tiny' : 'text-xs')}>
        {categorical && <div className="flex flex-wrap gap-3">{categoryLegend}</div>}
        {!categorical && (scale?.type === 'threshold' && validThreshold ? <div className="flex gap-3">{scale.labels.map((label, i) => {
          const shade = thresholdColors[i];
          return <span key={i} className="flex items-center gap-1"><Swatch color={shade === undefined ? undefined : token(shade)} />{label}</span>;
        })}</div> : ramp && <HeatmapRamp scale={ramp} unit={p.unit} format={format} pivot={pivotLabel} />)}
        <span className="flex items-center gap-1"><Swatch color={token(colors.unknown)} unknown />{nullLabel}</span>
        {hasStatuses && <div className="flex flex-wrap gap-3" role="group" aria-label={m('chartLegend')}><ChartStatusLegend statuses={statusLegend} /></div>}
      </div>}
      {extended && <KindLegend compact={compact} items={extended.legend} label={m('chartLegend')} />}
      {spec.kind === 'donut' && <ul aria-label={m('chartLegend')} className={cn('flex flex-wrap gap-3 px-4 py-2 text-text-secondary', compact ? 'text-tiny' : 'text-xs')}>{rows.map(row => <li key={row.key} className="flex items-center gap-1"><Swatch color={row.color === undefined ? undefined : token(row.color)} rounded />{row.label} · {valueText(row.value)} · {percent(row.share ?? 0)}</li>)}</ul>}</>;
  const standardLegend = <>
    {spec.kind === 'heatmap' && <>
      {categorical && categoryLegend}
      {!categorical && (scale?.type === 'threshold' && validThreshold ? scale.labels.map((label, i) => {
        const shade = thresholdColors[i];
        return <span key={i} className="inline-flex min-w-0 max-w-full items-center gap-1">
          <Swatch color={shade === undefined ? undefined : token(shade)} fixed /><ChartLegendLabel name={label} />
        </span>;
      }) : ramp && <HeatmapRamp scale={ramp} unit={p.unit} format={format} pivot={pivotLabel} inline />)}
      <span className="inline-flex min-w-0 max-w-full items-center gap-1"><Swatch color={token(colors.unknown)} unknown fixed /><ChartLegendLabel name={nullLabel} /></span>
      <ChartStatusLegend statuses={statusLegend} singleLine />
    </>}
    {extended && <KindLegend compact singleLine items={extended.legend} />}
    {spec.kind === 'donut' && rows.map(row => <span key={row.key} className="inline-flex min-w-0 max-w-full items-center gap-1">
      <Swatch color={row.color === undefined ? undefined : token(row.color)} fixed rounded /><ChartLegendLabel name={row.label}>{row.label} · {valueText(row.value)} · {percent(row.share ?? 0)}</ChartLegendLabel>
    </span>)}
  </>;
  const rankingToolbar = spec.kind === 'topNBar' && <ChartInteractionToolbar chartTitleId={titleId} compact={compactChrome} reserveCorner={section !== null}
    toolsReveal={chrome === 'standard' ? p.toolsReveal : undefined} secondaryOpen={panelToolsOpen} onSecondaryOpenChange={setPanelToolsOpen}
    heading={<ChartHeading titleId={titleId} title={p.title} description={p.description} metricVersion={p.metricVersion}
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
      {p.imageCopy && <ChartImageCopyButton standalone={p.exportActions} onOutcome={exportGate.say} fileName={`${safeFileName(p.chartId)}.png`} capture={() => echartImageBlob(chart.current)} />}
      {p.imagePrint && <ChartImagePrintButton standalone={p.exportActions} onOutcome={exportGate.say} title={() => document.getElementById(titleId)?.textContent ?? ''} capture={() => echartImageBlob(chart.current)} />}
    </>}
    secondary={<>
      {showLegend && chrome === 'minimal' && kindLegend}
      {rowDrill && <div className="flex flex-wrap items-center gap-1">
        <select aria-label={m('chartSelectPoint')} className="max-w-56 rounded-md border border-border-control bg-surface-card px-2 py-1 text-xs"
          value={lastSelected?.key ?? ''} onChange={event => {
            const key = event.target.value;
            changeSelection(() => [key]);
          }}>
          <option value="" disabled>{m('chartSelectPoint')}</option>
          {rows.filter(row => keySet.has(row.key)).map(row => <option key={row.key} value={row.key}>{row.label} · {valueText(row.value)}</option>)}
        </select>
        <Button type="button" size="toolbar" variant="ghost" disabled={!lastSelected?.drill} onClick={lastSelected?.drill}>{m('chartActivatePoint')}</Button>
      </div>}
      <p className="border-t border-border-subtle pt-2 text-text-secondary">{summary}</p>
    </>} />;
  const emptyBody = empty ? (p.emptyContent ?? <p className="px-4 py-3 text-text-secondary">{p.emptyText ?? m('chartNoData')}</p>) : null;
  const rendered = !(spec.kind === 'topNBar' && spec.hideWhenEmpty && empty);
  useDockChartHead(titleId, { mounted: rendered && !preview, acceptsHead: false });
  if (!rendered) return null;
  /** zrender keeps its last hovered cell when the pointer leaves the canvas, so a return to that cell sends `mousemove` and no `mouseover` (#4531). */
  const hoverCell = (params: PlotEvent, instance: ECharts) => {
    const cell = params.componentType === 'series' && params.seriesIndex === 0 ? cells[params.dataIndex] : undefined;
    if (!cell || brushMode) return;
    const key = keyOf(cell.x, cell.y);
    if (isOutlinedKey(key) || (hovered.current?.key === key && hovered.current.instance === instance)) return;
    hovered.current = { key, instance };
    heatmapHoverByDom.get(instance.getDom())?.([cell.x, cell.y]);
  };
  const leaveCell = (_: unknown, instance: ECharts) => {
    hovered.current = null;
    heatmapHoverByDom.get(instance.getDom())?.();
  };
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
  const categoryToolbar = !topN && <ChartInteractionToolbar chartTitleId={titleId} compact={compactChrome} reserveCorner={section !== null}
    toolsReveal={chrome === 'standard' ? p.toolsReveal : undefined} secondaryOpen={panelToolsOpen} onSecondaryOpenChange={setPanelToolsOpen}
    heading={<ChartHeading titleId={titleId} title={p.title} description={p.description} metricVersion={p.metricVersion}
      compact={compact || compactChrome} hideTitle={compactChrome} />}
    brush={brushable && <Button type="button" size={toolbarButtonSize} variant={chartToolVariant(compactChrome, brushMode)}
      aria-label={m('chartBrush')} title={m('chartBrush')} aria-pressed={brushMode} onClick={() => setBrushMode(!brushMode)}><BrushIcon className="size-3.5" aria-hidden />{!compactChrome && <span className="t-chart-tool">{m('chartBrush')}</span>}</Button>}
    reset={selectionEnabled && <Button type="button" size={toolbarButtonSize} variant={chartToolVariant(compactChrome)}
      aria-label={m('chartReset')} title={m('chartReset')} onClick={reset}><RotateCcw className="size-3.5" aria-hidden />{!compactChrome && <span className="t-chart-tool">{m('chartReset')}</span>}</Button>}
    table={{ shown: table, toggle: () => setTable(current => !current), buttonRef: tableToggle }}
    exportCsv={exportGate.allowed ? exportCsv : undefined}
    exportTools={exportGate.allowed && <>
      {p.imageCopy && <ChartImageCopyButton standalone={p.exportActions} onOutcome={exportGate.say} fileName={`${safeFileName(p.chartId)}.png`} capture={() => echartImageBlob(chart.current)} />}
      {p.imagePrint && <ChartImagePrintButton standalone={p.exportActions} onOutcome={exportGate.say} title={() => document.getElementById(titleId)?.textContent ?? ''} capture={() => echartImageBlob(chart.current)} />}
    </>}
    secondary={compactChrome && <>
      {showLegend && chrome === 'minimal' && kindLegend}
      <p className="border-t border-border-subtle pt-2 text-text-secondary">{summary}</p>
    </>} />;
  const ChartPlot = spec.kind === 'histogram' && spec.markContinuity ? EChartInternal : EChart;
  return <section ref={chartRoot} role="region" aria-labelledby={titleId} aria-describedby={summaryId} data-analysis-chart={section ? '' : undefined} className={cn(compactChrome && 'group/chart', 'relative flex min-w-0 flex-col rounded-lg border border-border-subtle bg-surface-card elevation-panel', size === 'fill' && (chrome === 'standard' ? 'h-full min-h-0' : FILL_CARD_CLASS), fittedDonut && 'min-h-64 overflow-y-auto', embedded && 'rounded-none border-0 shadow-none')}>
    <AnalysisChartPart enabled={section !== null}>
      {preview ? <h3 id={titleId} className="sr-only">{p.title}</h3> : topN ? <>{rankingToolbar}{showLegend && chrome === 'full' && kindLegend}
        {!compactChrome && <p id={summaryId} className="px-4 py-2 text-xs text-text-secondary">{summary}</p>}
      </> : <>{categoryToolbar}
        {showLegend && chrome === 'full' && kindLegend}
        {!compactChrome && <p id={summaryId} className="px-4 py-2 text-xs text-text-secondary">{summary}</p>}
      </>}
      {(topN || !compactChrome) && <ImageActionStatus text={exportGate.status} />}
      {!topN && compactChrome && exportGate.allowed && <span role="status" className="sr-only">{exportGate.status}</span>}
      {compactChrome && <p id={summaryId} className="sr-only">{summary}</p>}
    </AnalysisChartPart>
    <ChartCollapseBody enabled={spec.kind === 'topNBar'} bodyRef={collapsibleBody} id={bodyId} expanded={expanded}>
    <AnalysisChartPart enabled={section !== null} body bounded={chrome === 'standard' && size === 'fill'}>
      <ChartLegendLayout enabled={showLegend && chrome === 'standard'} fill={size === 'fill' && !fittedDonut} fitted={fittedDonut} placement={p.legendPlacement} legend={standardLegend} caption={p.legendCaption}>
      {!expanded ? null : empty ? emptyBody : <div ref={fill.ref} role={canDrill ? 'group' : rowFloor ? 'region' : undefined}
        onScroll={rowFloor ? () => {
          const instance = chart.current;
          if (instance && !instance.isDisposed()) instance.dispatchAction({ type: 'hideTip' });
        } : undefined}
        onPointerDownCapture={brushable && brushMode ? event => {
          if (event.button === 0 && !(event.target as Element).closest('[data-heatmap-column-axis]')) {
            if (bound) brush.current = { kind: 'pending', marks: [] };
            armBrushEscape(event);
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
        } : undefined} className={cn('relative', size === 'fill' && (chrome === 'standard' ? 'min-h-0 grow basis-0 overflow-hidden' : FILL_PLOT_CLASS), rowFloor && 'overflow-y-auto', fittedDonut && 'min-h-28')}>
        <HeatmapGridContext.Provider value={heatmapGrid}>
        <HeatmapColumnAxisContext.Provider value={rowFloor ? fill.height ?? 0 : null}><ChartPlot key={spec.kind} markContinuity={spec.kind === 'histogram' && spec.markContinuity} onReady={instance => { chart.current = instance; setInstanceReady(generation => generation + 1); }} onResize={() => measureGrid(chart.current)} option={option} height={canvasHeight} ariaLabel={typeof p.title === 'string' ? p.title : p.chartId}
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
        {spec.kind === 'donut' && <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center text-xs text-text-secondary">
          <p>{selectedRows[0]?.label ?? spec.centerLabel ?? m('chartTotal')}</p>
          <p className="t-card-title">{valueText(selectedRows[0]?.value ?? total)}</p>
          {selectedRows[0] && <p>{percent(selectedRows[0].share ?? 0)}</p>}
        </div>}
      </div>}
      </ChartLegendLayout>
      {!preview && topN && expanded && <ChartGestureHint compact={compactChrome} point={rows.length > 0} additive={!singleSelect} drill={canDrill} />}
      {!preview && selectionEnabled && !followingEmptyChart && <section onFocus={() => { summaryHadFocus.current = true; }} onBlur={(event) => { releaseFocusLater(event.currentTarget, () => { summaryHadFocus.current = false; }); }} tabIndex={compactChrome && !(spec.kind === 'heatmap' && spec.cellActivation) && !selectedActionRow?.drill ? 0 : undefined} aria-label={m('chartSelectionSummaryRegion')} className={cn(compactChrome ? 'flex max-h-16 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 overflow-y-auto px-2 py-0.5 text-xs text-text-secondary' : 'px-4 py-2 text-xs text-text-secondary', !compactChrome && (embedded ? 'border-t border-border-subtle' : 'bg-surface-sunken'))}>
        {inlineSummaryDetail ? <span>{selectionSummary} · {inlineSummaryDetail.content}</span>
          : <>{selectionSummary}{summaryDetails.map(({ key, content }) => <p key={key}>{content}</p>)}</>}
        {spec.kind === 'heatmap' && spec.cellActivation && <Button size={compactChrome ? 'icon-xs' : 'toolbar'} variant="ghost" aria-label={compactChrome ? m('chartActivatePoint') : undefined} title={compactChrome ? m('chartActivatePoint') : undefined} disabled={brushMode || !selectedCell || selectedCell.actionable === false} onClick={() => { if (!brushMode && selectedCell) spec.cellActivation?.onActivate(selectedCell.x, selectedCell.y); }}>{compactChrome ? <Play className="size-3.5" aria-hidden /> : m('chartActivatePoint')}</Button>}
        {(selectedActionRow?.drill || showDisabledHeatmapDetails) && <Button size={compactChrome ? 'icon-xs' : 'toolbar'} variant="ghost" aria-label={compactChrome ? m('chartDetails') : undefined} title={compactChrome ? m('chartDetails') : undefined} disabled={!selectedActionRow?.drill} onClick={selectedActionRow?.drill}>{compactChrome ? <ExternalLink className="size-3.5" aria-hidden /> : m('chartDetails')}</Button>}
      </section>}
      {/* Narrow panels (#3655): the chart tables' cell spacing (`FrameTable`'s `px-3`) and one line per cell except the long-text columns (`wrapColumns`); the table scrolls sideways instead of wrapping. No vertical padding, so wide panels keep their row height. */}
      {table && <div className="overflow-auto px-4 py-2"><table tabIndex={spec.kind === 'histogram' ? 0 : undefined} className="t-body w-full"><caption className="t-caption">{p.title} · {p.unit}</caption>
        <thead className="bg-surface-sunken"><tr>{(selectionEnabled ? [...headers, m('chartSelect')] : headers).map((h, i) => <th key={h} scope="col" className={cn('t-table-header', !wrapColumns.includes(i) && 'whitespace-nowrap', 'px-3', numericColumns.includes(i) && 'text-right')}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={row.key}>{itemAt(tableValues, i).map((value, j) => <td key={j} className={cn(!wrapColumns.includes(j) && 'whitespace-nowrap', 'px-3', numericColumns.includes(j) && 'text-right tabular-nums')}>{value}</td>)}{selectionEnabled && <td className="whitespace-nowrap px-3"><div className="flex items-center gap-1">
          {keySet.has(row.key) && <Checkbox aria-label={m('chartSelectItem', { label: tableSelectionLabel(row) })} checked={activeSet.has(row.key)}
            disabled={!markKeys.has(row.key)} onCheckedChange={() => toggle(row.key, 'table')} />}
          {row.drill && <Button size="toolbar" variant="ghost" onClick={row.drill}>{m('chartDetails')}</Button>}
        </div></td>}</tr>)}</tbody>
      </table></div>}
      <ChartTrustFooter trust={p.trust} assessments={p.assessments} />
    </AnalysisChartPart>
    </ChartCollapseBody>
  </section>;
}

function clearBrush(chart: ECharts | null, { silent }: { silent: boolean }) {
  if (!chart || chart.isDisposed?.()) return;
  const clear = { type: 'brush', areas: [] };
  if (silent) chart.dispatchAction(clear, { silent });
  else chart.dispatchAction(clear);
}

function Swatch({ color, unknown = false, fixed = false, rounded = false }: { color: string | undefined; unknown?: boolean; fixed?: boolean; rounded?: boolean }) {
  // eslint-disable-next-line shadcn/no-inline-styles -- swatch reflects runtime chart tokens; unknown matches the canvas dashed border
  return <span aria-hidden className={cn('inline-block size-3', fixed && 'shrink-0')} style={{ backgroundColor: color, borderRadius: rounded ? CHART_MARKS.legendSwatchRadius : undefined, border: unknown ? `1px dashed ${token(colors.pattern)}` : undefined }} />;
}

function ChartCollapseBody({ enabled, bodyRef, id, expanded, children }: { enabled: boolean; bodyRef: RefObject<HTMLDivElement | null>; id: string; expanded: boolean; children: ReactNode }) {
  return enabled ? <div ref={bodyRef} id={id} hidden={!expanded} className={expanded ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>{children}</div> : <>{children}</>;
}
