import { createContext, Fragment, lazy, memo, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChartBar, ChartNoAxesCombined, History, Inbox, ListTree, TriangleAlert } from 'lucide-react';
import { EQUIPMENT_SELECTION_DIMENSION, isAnswered, PANEL_INSTANCE_INPUTS_MAX, PANEL_INSTANCES_MAX, type PanelInstanceInput } from '@ap/contracts';
import { ANALYSIS_SELECTION_MAX_VALUES, analysisSelectionParam, holdsSelection, AnalysisSelectionInstances, formatText, parseAnalysisSelection, useAnalysisSelectionInputs, useDrill, useAnalysisSelectionOutput, useAnalysisSelectionReader, useI18n, useMenuQuery, useMessages, usePageParam, usePlatformSelector, useQueryContext, useSavedViewOpened, useSideBySide, type DrillNavigationOptions, type DrillTrailStep, type MenuQueryState, type MenuPlatform, type Text } from '@ap/kernel';
import {
  AnalysisChart, AnalysisChartFrame, DrillLayout, LegendTree, LoadingBlock, PageKeyWarning, QueryView, StateMessage,
  column, conditional, declaredWorkspace, DeclaredWorkspace, focusChartPlot, focusPageFallback, getAnalysisSelectionFilterBadge, panelSlots, preset, resolveAnalysisSelectionFilter, split, tabs, usePanelOptions, usePinnedPanels, useWorkspacePanels, type AnalysisChartFrameProps, type AnalysisChartProps, type ChartPoint, type ChartPointAction, type LegendTreeNode, type MadeChartPanel, type NextAnalysisRows, type OpenPanel, type PanelOption, type PanelOptionValues, type WorkspacePanels, type WorkspacePlacement, type WorkspaceRole,
} from '@ap/components';
import { Button, isFocusUnclaimed } from '@ap/ui';
import { HW_TIME_MOTION_COLORS, HW_TIME_EQUIPMENT_ID_PATTERN, HW_TIME_MAX_ROWS, HW_TIME_UNIT, MOTION_EQUIPMENT_KEY, hwTime, hwTimeOverview, validPanelDate, verdictCodec, type HtmStatus, type HwTimeMatrix, type HwTimeMatrixParams, type HwTimePanelParams, type HwTimeTableParams, type HwTimeTableRow } from '../../endpoints';
import { HW_TIME_EQUIPMENT_COMPARISON_MESSAGES, HW_TIME_MESSAGES, HW_TIME_NEW_PANEL_MESSAGES as N, HW_TIME_OVERVIEW_MESSAGES, HW_TIME_PANEL_MESSAGES as P, HW_TIME_RANGE_MESSAGES, HW_TIME_RUN_SOURCE_MESSAGES, HW_TIME_STEPPED_MESSAGES as S, HW_TIME_WORKSPACE_MESSAGES } from '../../messages';
import { TREND_RANGE_OUTPUT } from '../../panels';
import { formatSeconds } from '../../shared/format';
import { useHwTimeLevel } from '../../shared/data';
import { htmEmphasisStatus, htmGroupStatusView, htmStatusView } from '../../shared/htm';
import { DAY_BASIS_ID, HW_TIME_DRILL, MOTION_BASIS_KEY } from '../../shared/historySummary';
import { CHART_MARK_KEYS, FRAME_MARK_KEY } from '../../shared/chartMarkKeys';
import { frameMarksOverLimit, frameMarkTarget, frameTarget, isTrendFrameForSlot, useFrameMarks } from '../../shared/useFrameMarks';
import { equipmentDaysDisplay, useHwTimeFilterKeys, type HwTimeFilter } from '../../shared/useHwTimeFilter';
import { HwTimeFilterContext } from '../../shared/HwTimeFilterContext';
import { isHierarchyId, isHwTimeHierarchy, modulesForMotion, NO_TYPES, resolveTrendTarget, typeCheck, typeForTrend } from '../../shared/hierarchy';
import { useHwTimeDrillRules } from '../../shared/useHwTimeDrillRules';
import { describeRecentScreen } from '../../shared/recentScreen';
import { admittedComparisons, COMPARE_ACTIVE_KEY, COMPARE_SOURCE_KEY, comparisonSubjectId, DISTRIBUTION_DETACHED, DISTRIBUTION_LINK_KEY, isTrendTarget, readComparisonTarget, TABLE_VIEW_KEY, TABLE_VIEW_RUNS, type EquipmentComparisonTarget } from '../../shared/workbenchAddress';
import RawTablePanel, { useRawTableColumns } from '../table/RawTablePanel';
import { TableRowDetailDrawer, type TableRowDetail } from '../table/TableRowDetailDrawer';
import { drillParams, levelOf, levelRowsOf } from '../table/tableData';
import { MotionTablePanel, RunQueryPanel } from './AdditionalPanels';
import { EmptyPanelNotice, FilterNoticeScope, FilteredPanelNotice, PanelNotice, PanelSelectionNotice, filterExclusion } from './PanelNotice';
import { DistributionPanel } from './DistributionPanel';
import { EquipmentComparisonPanel, type EquipmentComparisonTab } from './EquipmentComparisonPanel';
import { MOTION_ANSWER_PANELS, MotionAnswer, type MotionAnswerId, type MotionDaysQuery } from './MotionRangePanels';
import { NoticedBody, SelectionNotice, SelectionSummary, type NoticeReason } from './SelectionSummary';
import { equipmentClearHolds, isConclusivePopulation, type EquipmentClearCurrent, type EquipmentClearOpening } from './equipmentNotice';
import { arriveAtRuns, NO_RUNS, runsScreenId, type RunsRequest } from './runsArrival';
import { RunSourceTable } from './RunSourceTable';
import { createMotionRangeSelection, motionRangeDrillPatch, NO_INPUTS, useMotionRangeSelection, useTrendBrush, useTrendRangeDates, type MotionDrillPath, type MotionRangeLink } from './motionRangeSelection';
import { HW_TIME_FILTER_KEYS } from '../../shared/useHwTimeFilter';
import { useStableCallback } from '../../shared/useStableCallback';
import { BoundHistoryPanel, EquipmentDaysPanel, ParetoPanel, VerdictDonut } from './NewPanels';
import { drawsBar, heatmapValues, hiddenBars, hiddenMatrixPopulation, VERDICT_CATEGORIES, verdictEmphasis } from './newPanelData';
import { CATALOG_IDS, DEFAULT_TREND_SLOT, HW_TIME_WORKSPACE_KEY, chartRows, panelCatalog, projectBarData, rowLabel, stepOf, workspaceOptions, type CatalogId, type Step, hierarchyChoice, pointMotions, unavailableHierarchyInput, type HierarchyInput } from './stepped';
import { panelDeclarations, panelRunTarget, projectDisplayInputs, projectQueryInputs, workspacePanelContext } from './panelDeclaration';

/** The recipe and its source-counting model load only when a panel is turned over, so the screen chunk carries no `?raw` sources (v0.40 review-quality Q3). */
const RecipeBack = lazy(() => import('./PanelRecipe'));
import { ChartPanel } from './ChartPanel';
import { HW_TIME_CHART_FIELDS } from '../../chartFields';

/** `pins` values accepted on read only, so an address written by a newer build still opens after a rollback (#4493). Never catalog panels or writers. */
const TOLERATED_FUTURE_PINS: readonly string[] = ['motion-distribution', 'motion-equipment'];

/** Lowest plot height before its panel body scrolls (px). */
const CHART_FILL_MIN = 200;
/** Raw tables that open at once: one following and one held, to compare before and after (#2862 ②). */
const SAME_PANEL_MAX = 2;
const BAR_ROW_PITCH = 28;
/** Raw tables, two at most, share one row below the step's panels so both can be read at once. */
const RAW_TABLE_ROW: WorkspacePlacement = { row: 'table-pair' };
/** The row of the Module step's own trend. */
const TREND_ROW: WorkspacePlacement = { below: 40 };
// Body heights in the picked layout. The workspace adds the tab strip to each row.
const RAW_TABLE_STACK_HEIGHTS = { step: 405, trend: 255, table: 530 };
const sourceRowId = (row: HwTimeTableRow) => row.id;

function SelectionDistribution({ link, inputs, query, equipment, color, onOpen, fallback }: {
  link?: MotionRangeLink;
  inputs?: readonly PanelInstanceInput[];
  query: MotionDaysQuery;
  equipment: boolean;
  color: Parameters<typeof MotionAnswer>[0]['color'];
  onOpen: (id: string) => void;
  fallback: ReactNode;
}) {
  const { range } = useMotionRangeSelection(link);
  if (!link || (!equipment && !range && !link.brush)) return fallback;
  return <NoticedBody notice={!link.distributionLinked && <SelectionNotice reason="detached" link={link} equipment={equipment} requestedRange={!!link.brush} />}>
    <MotionAnswer id="motion-distribution" panel={panelDeclarations.distribution.id} link={link} inputs={inputs}
      query={query} color={color} focus={null} onOpen={onOpen} />
  </NoticedBody>;
}

export function chartStatuses(data: HwTimeMatrix, lang: 'ko' | 'en') {
  const byLabel = new Map(data.cells.map(cell => [rowLabel(cell.equipmentId, cell.moduleId), cell]));
  const pointStatusOf = (point: Pick<ChartPoint, 'x' | 'seriesId'>) => htmStatusView(byLabel.get(point.x)?.motions[point.seriesId], lang);
  const barStatusOf = (point: ChartPoint) => htmEmphasisStatus(pointStatusOf(point));
  const cellStatus = new Map(data.cells.map(cell => [rowLabel(cell.equipmentId, cell.moduleId), htmEmphasisStatus(htmStatusView(cell.module, lang))]));
  /** The heatmap cell's mark: the worst server status among the checked Motions' bar pieces (over before under), so with every Motion
   * checked it is the server's Module roll-up and with fewer it matches what the bar row shows. Picks among server statuses, judges nothing. */
  const cellStatusOf = (label: string, motions: readonly string[]) => motions.map(seriesId => barStatusOf({ x: label, seriesId } as ChartPoint))
    .reduce<ReturnType<typeof barStatusOf>>((worst, status) => !worst || status?.tone === 'danger' ? status ?? worst : worst, undefined);
  const rowGroups = { header: HW_TIME_OVERVIEW_MESSAGES.equipment[lang], byCategory: new Map(data.cells.map(cell => [rowLabel(cell.equipmentId, cell.moduleId), { group: cell.equipmentId, label: cell.moduleId }])) };
  return { pointStatusOf, barStatusOf, cellStatus, cellStatusOf, rowGroups };
}


type MatrixQuery = MenuQueryState<HwTimeMatrixParams, HwTimeMatrix>;
type MatrixQueries = Readonly<Record<string, MatrixQuery>>;
/** Keep the matrix owners mounted across drills, and read only the types used by the current panels. */
function MatrixSource({ type, index = 0, queries = {}, types, required, children }: {
  type: string; index?: number; queries?: MatrixQueries; types: readonly string[]; required: readonly string[]; children: (queries: MatrixQueries) => ReactNode;
}) {
  const query = useMenuQuery(hwTimeOverview.matrix, { moduleType: type }, { enabled: required.includes(type) });
  const next = { ...queries, [type]: query };
  const nextType = types[index + 1];
  if (nextType !== undefined) return <MatrixSource type={nextType} index={index + 1} queries={next} types={types} required={required}>{children}</MatrixSource>;
  return children(next);
}
function matricesView(queries: MatrixQueries, required: readonly string[], body: ReactNode): ReactNode {
  return required.reduceRight<ReactNode>((content, id) => {
    const query = queries[id];
    return query ? <QueryView key={id} fill query={query}>{() => content}</QueryView> : content;
  }, body);
}

function Hierarchy({ filter, currentId, onDrill, root }: { filter: HwTimeFilter; currentId: string | null; onDrill: (id: string) => void; root: React.RefObject<HTMLDivElement | null> }) {
  const m = useMessages(S);
  const shared = useMessages(HW_TIME_MESSAGES);
  const path = currentId?.split('/') ?? [];
  const pathIds = path.map((_, index) => path.slice(0, index + 1).join('/'));
  const [expansion, setExpansion] = useState(() => ({ currentId, ids: new Set(pathIds) }));
  if (expansion.currentId !== currentId) {
    setExpansion({ currentId, ids: new Set([...expansion.ids, ...pathIds]) });
  }
  const nodes: LegendTreeNode[] = filter.types.map(type => ({ id: type.id, label: type.id,
    children: type.motions.map(motion => ({ id: `${type.id}/${motion}`, label: motion,
      children: modulesForMotion(type, motion).map(module => ({ id: `${type.id}/${motion}/${module}`, label: module })),
    })),
  }));
  // Leaf visibility only controls the SDK's show-all recovery; node checks use the two independent axes below.
  const visible = new Set(filter.types.flatMap(type => {
    const checks = filter.selectionFor(type.id);
    return checks.motions.flatMap(motion => modulesForMotion(type, motion).filter(module => checks.modules.includes(module)).map(module => `${type.id}/${motion}/${module}`));
  }));
  const checkedOf = (id: string): boolean | 'mixed' => {
    const [typeId, motion, module] = id.split('/');
    const type = filter.types.find(type => type.id === typeId);
    if (!type) return false;
    const checks = filter.selectionFor(type.id);
    if (module) return checks.modules.includes(module);
    if (motion) return checks.motions.includes(motion);
    return typeCheck(type, checks);
  };
  const onCheck = (id: string, checked: boolean) => {
    const [typeId, motion, module] = id.split('/');
    const type = filter.types.find(type => type.id === typeId);
    if (!type) return;
    const checks = filter.selectionFor(type.id);
    if (!motion) {
      filter.setTypeChecked(type.id, { motions: checked ? [...type.motions] : [] });
      return;
    }
    const list = module ? 'modules' : 'motions';
    const value = module ?? motion;
    const selected = new Set(checks[list]);
    if (checked) selected.add(value); else selected.delete(value);
    filter.setTypeChecked(type.id, { [list]: [...selected] });
  };
  return <div ref={root} className="flex h-full min-h-0 flex-col gap-2 p-2">
    <div className="min-h-0 flex-1 overflow-auto"><LegendTree label={m('tree')} nodes={nodes} visible={visible} checkedOf={checkedOf} onCheck={onCheck}
      onVisibleChange={filter.checkAll}
      drillOnName canDrill={() => true} expanded={expansion.ids} onExpandedChange={ids => setExpansion({ currentId, ids })}
      currentId={currentId} currentLabel={m('current')} hint={m('treeHint')} onDrill={onDrill} /></div>
    {filter.unusable.length > 0 && <p className="t-caption text-text-secondary">{shared('filterUnusable')}: {filter.unusable.join(', ')}</p>}
    <p className="t-caption text-text-secondary">{m('recipe')}</p>
  </div>;
}

/** The screens a measured point opens: its Module with that equipment, or the source runs behind it. */
type PointView = 'module' | 'runs';
type BarsProps = {
  depth: Step; queries: MatrixQueries; typeId: string | null; motionId: string | null; moduleId: string | null; filter: HwTimeFilter;
  values: PanelOptionValues;
  onOpenTrend: (target: string, row: string) => void;
  drillOptions: (id: string, row?: string) => DrillNavigationOptions;
  onCompareEquipment?: (mark: EquipmentComparisonTarget) => void;
  onOpenPoint: (mark: EquipmentComparisonTarget, view: PointView, sourceRow: string) => void;
  previous?: boolean; allMotions?: boolean;
  analysisSelectionOutput?: { panelId: string; key: string; instanceId?: string } | null;
  preservePublishedSelection?: boolean;
  highlightedValues?: readonly string[];
  markTarget?: string;
  retainMarkedPanel?: () => void;
};
const noHighlightedEquipment: readonly string[] = [];
/** The localized drill title of a slot; `dayBasis` names the step-3 «일별» heatmap (its catalogue name) instead of the Motion bars (#3046). */
function barsTitle({ depth, typeId, motionId, moduleId, previous = false, allMotions = false, dayBasis = false }: Pick<BarsProps, 'depth' | 'typeId' | 'motionId' | 'moduleId' | 'previous' | 'allMotions'> & { dayBasis?: boolean }) {
  let message: Text = S.overview;
  if (depth === 2) message = S.typeBars;
  if (depth === 3) message = dayBasis ? S.motionDays : S.motionBars;
  if (depth === 4) message = allMotions ? S.moduleMotions : S.moduleBars;
  const params = (lang: 'ko' | 'en') => ({ type: typeId ?? '', motion: motionId ?? '', module: moduleId ?? '', panel: N.equipmentDays[lang] });
  const title = { ko: formatText(message, 'ko', params('ko')), en: formatText(message, 'en', params('en')) };
  return previous ? { ko: `${title.ko} · ${S.previous.ko}`, en: `${title.en} · ${S.previous.en}` } : title;
}
function Bars(props: BarsProps) {
  const { depth, queries, typeId, filter } = props;
  const ids = depth === 1 ? filter.types.map(type => type.id) : typeId === null ? [] : [typeId];
  const required = ids.map(id => queries[id]).filter(query => query !== undefined);
  const blocking = required.find(query => query.status === 'idle' || query.response?.outcome !== 'ok');
  const refreshing = required.find(query => query.status === 'refreshing' && query.response?.outcome === 'ok');
  // A refreshing matrix can wrap a sibling's blocking state without borrowing its retry action.
  const showSiblingRefresh = refreshing && blocking && blocking.status !== 'refreshing';
  const gate = (showSiblingRefresh ? refreshing : blocking ?? refreshing) ?? required[0];
  const body = <BarsContent {...props} />;
  return gate ? <QueryView fill query={gate}>{() => showSiblingRefresh
    ? <QueryView fill query={blocking}>{() => null}</QueryView>
    : body}</QueryView> : body;
}

type BarsChartProps = Omit<BarsProps, 'queries'> & {
  enterDrill: ReturnType<typeof useDrill>['enter'];
  markSelection?: AnalysisChartFrameProps['markSelection'];
  matrices: Record<string, HwTimeMatrix | undefined>;
  /** The address's active row: the chart highlights and reveals it. */
  row: string | null;
  verdict: HtmStatus | null;
  /** The address writer under one identity: the chart must not read the platform context, which changes with every page key. */
  setPage: MenuPlatform['setPage'];
};

/** The matrices the charts draw. A query state is a new object on every address change; its data changes only when a reply arrives (#3641). */
function useMatrices(queries: MatrixQueries) {
  const replies = Object.values(queries).map(query => query.response?.data);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `replies` is the value identity of the queries' data
  return useMemo(() => Object.fromEntries(Object.entries(queries).map(([id, query]) => [id, query.response?.data ?? undefined])), replies);
}

/** Reads the address values the chart draws and hands the chart stable inputs, so a table sort or page change leaves it unrendered (#3641). */
function BarsContent({ queries, depth, typeId, motionId, moduleId, filter, values, onOpenTrend, drillOptions, onCompareEquipment, onOpenPoint, previous = false, allMotions = false, analysisSelectionOutput, preservePublishedSelection, highlightedValues, markTarget, retainMarkedPanel }: BarsProps) {
  const setPage = usePlatformSelector(platform => platform.setPage);
  const matrices = useMatrices(queries);
  const row = usePageParam('row');
  const verdict = verdictCodec.decode(usePageParam('verdict') ?? '');
  const revealTrend = useStableCallback(onOpenTrend);
  const enterDrill = useStableCallback(useDrill().enter);
  const compareEquipment = useStableCallback((mark: EquipmentComparisonTarget) => onCompareEquipment?.(mark));
  const openPoint = useStableCallback(onOpenPoint);
  const write = useStableCallback(setPage);
  const markSelection = useFrameMarks(markTarget ?? frameTarget(previous ? 'previous' : 'current'), retainMarkedPanel);
  return <BarsChart depth={depth} typeId={typeId} motionId={motionId} moduleId={moduleId} filter={filter} values={values} onOpenTrend={revealTrend} enterDrill={enterDrill} drillOptions={drillOptions} onCompareEquipment={onCompareEquipment ? compareEquipment : undefined} onOpenPoint={openPoint} setPage={write}
    previous={previous} allMotions={allMotions} analysisSelectionOutput={analysisSelectionOutput} preservePublishedSelection={preservePublishedSelection} highlightedValues={highlightedValues} matrices={matrices} row={row} verdict={verdict} markSelection={markSelection} />;
}

const BarsChart = memo(function BarsChart({ depth, matrices, typeId, motionId, moduleId, filter, values, onOpenTrend: revealTrend, enterDrill, drillOptions, onCompareEquipment, onOpenPoint, previous = false, allMotions = false, analysisSelectionOutput, preservePublishedSelection, highlightedValues, row, verdict, setPage, markSelection }: BarsChartProps) {
  const m = useMessages(S);
  const overview = useMessages(HW_TIME_OVERVIEW_MESSAGES);
  const compare = useMessages(HW_TIME_EQUIPMENT_COMPARISON_MESSAGES);
  const runSource = useMessages(HW_TIME_RUN_SOURCE_MESSAGES);
  const { lang } = useI18n();
  const data = typeId ? matrices[typeId] : undefined;
  const moduleType = filter.types.find(type => type.id === typeId);
  const legend = depth < 3 || allMotions;
  const [hiddenSeriesIds, setHiddenSeriesIds] = useState<ReadonlySet<string>>(() => new Set());
  const bars = { depth, matrices, typeOrder: filter.types.map(type => type.id), typeId, moduleType, motionId, moduleId, values, lang, allMotions };
  const shaped = chartRows({ ...bars, selection: filter.selectionFor, hiddenSeriesIds: legend ? hiddenSeriesIds : undefined });
  const onVisibleSeriesChange = (ids: string[]) => {
    const shown = new Set(ids);
    setHiddenSeriesIds(previouslyHidden => {
      const hidden = new Set(previouslyHidden);
      for (const { id } of shaped.series) {
        if (shown.has(id)) hidden.delete(id);
        else hidden.add(id);
      }
      return hidden;
    });
  };
  const statuses = useMemo(() => data ? chartStatuses(data, lang) : null, [data, lang]);
  const title = barsTitle({ depth, typeId, motionId, moduleId, previous, allMotions });
  const drillLevel = previous ? undefined : HW_TIME_DRILL.levels[depth - 1]?.key;
  const drillValue = (point: ChartPoint) => depth === 3 ? point.x.split(' · ')[1] : point.seriesId;
  const drillId = (value: string) => [...([typeId, motionId].slice(0, depth - 1)), value].join('/');
  const pointDrillOptions = (value: string, point: ChartPoint) => drillOptions(drillId(value), point.x);
  // One entry path for every point-driven move to a deeper step or screen, so Back restores the point's row.
  const enterFromPoint = (point: ChartPoint, enter: (sourceRow: string) => void) => {
    if (row === point.x) enter(point.x);
    else setPage({ row: point.x }, { replace: true, preserveSelectionUndo: true, onWritten: () => enter(point.x) });
  };
  const drill = (point: ChartPoint) => {
    const value = drillValue(point);
    if (!drillLevel || value === undefined) return;
    enterFromPoint(point, sourceRow => enterDrill(drillLevel, value, { ...drillOptions(drillId(value), sourceRow), basis: undefined }));
  };
  const openTrend = (point: ChartPoint) => {
    const module = depth === 4 ? moduleId : point.x.split(' · ')[1];
    if (module && typeForTrend(filter.types, `${module}/${point.seriesId}`, typeId)) revealTrend(`${module}/${point.seriesId}`, point.x);
  };
  const statusOf = (point: ChartPoint) => {
    if (depth === 1 && verdict) {
      const checks = filter.selectionFor(point.seriesId);
      const matches = matrices[point.seriesId]?.cells.filter(cell => cell.equipmentId === point.x)
        .flatMap(cell => (checks.motionsByModule.get(cell.moduleId) ?? []).map(id => cell.motions[id]))
        .filter((judgement): judgement is NonNullable<typeof judgement> => judgement?.status === verdict) ?? [];
      if (matches.length === 0) return undefined;
      return verdict === 'normal' ? verdictEmphasis(matches[0], verdict, lang) : htmGroupStatusView(matches, lang);
    }
    if (!statuses || depth === 1) return undefined;
    if (depth === 4 && moduleId === null) return undefined;
    const label = depth === 4 && moduleId !== null ? rowLabel(point.x, moduleId) : point.x;
    if (verdict) {
      const cell = data?.cells.find(cell => rowLabel(cell.equipmentId, cell.moduleId) === label);
      return verdictEmphasis(cell?.motions[point.seriesId], verdict, lang);
    }
    return statuses.barStatusOf(depth === 4 ? { ...point, x: label } : point);
  };
  // At the Module step a row is only an equipment; the step itself says which Module is being read.
  const [equipmentId, sourceModule = moduleId] = row?.split(' · ') ?? [];
  const exposedRows = shaped.series.filter(series => shaped.visibleSeriesIds.includes(series.id));
  const drawn = (category: string) => exposedRows.some(series => series.points.some(([x, value]) => x === category && value !== null));
  const activeCategory = !equipmentId ? null : allMotions
    ? row === equipmentId && drawn(equipmentId) ? equipmentId : null
    : depth === 1 || depth === 4
      ? drawn(equipmentId) ? equipmentId : null
      : sourceModule && drawn(rowLabel(equipmentId, sourceModule)) ? rowLabel(equipmentId, sourceModule)
        : exposedRows[0]?.points.find(([x]) => x.startsWith(`${equipmentId} · `) && drawn(x))?.[0] ?? null;
  const canCompareEquipment = onCompareEquipment !== undefined && depth > 1;
  /** The equipment, Module and Motion of a measured point. */
  const pointMark = ({ x, seriesId, value }: ChartPoint): EquipmentComparisonTarget | undefined => {
    if (depth === 1 || !typeId || value === null || !Number.isFinite(value)) return;
    const [equipmentId, module] = depth === 4 ? [x, moduleId] : x.split(' · ');
    if (!equipmentId || !module || !data?.equipment.includes(equipmentId)) return;
    return { equipmentId, params: { moduleType: typeId, drillModule: module, drillMotion: seriesId } };
  };
  const markedPointKey = markSelection?.range == null && markSelection?.pointKeys?.length === 1 ? markSelection.pointKeys[0] : undefined;
  const selectedComparison = (category: string) => {
    if (markedPointKey === undefined) return;
    // Display bindings identify a point by series and category, including when bars are stacked.
    const series = shaped.series.find(item => shaped.visibleSeriesIds.includes(item.id) && JSON.stringify([item.id, category]) === markedPointKey);
    const point = series?.points.find(([x]) => x === category);
    return series && point ? pointMark({ x: category, seriesId: series.id, value: point[1] }) : undefined;
  };
  const pointActions = (point: ChartPoint) => {
    const actions: ChartPointAction[] = [];
    const value = drillValue(point);
    const source = pointMark(point);
    if (source) {
      const { moduleType, drillMotion, drillModule } = source.params;
      if (moduleType !== typeId || drillMotion !== motionId || drillModule !== moduleId) {
        actions.push({ id: 'module', label: m('openModule'), onSelect: target => enterFromPoint(target, sourceRow => onOpenPoint(source, 'module', sourceRow)) });
      }
      actions.push({ id: 'runs', label: runSource('source'), onSelect: target => enterFromPoint(target, sourceRow => onOpenPoint(source, 'runs', sourceRow)), keepsFocus: true });
    }
    // At the Module choice «모듈 상세» is the step down.
    if (drillLevel && value !== undefined && !(source && depth === 3)) actions.push({ id: 'drill', label: m('drillTo', { value }), onSelect: drill });
    if (depth > 1) actions.push({ id: 'trend', label: m('openTrend'), onSelect: openTrend });
    if (source && canCompareEquipment) actions.push({ id: 'equipment-comparison', label: compare('action'), onSelect: () => onCompareEquipment?.(source), keepsFocus: true });
    return actions;
  };
  let chartId = previous ? 'hw-previous' : 'hw-current';
  if (allMotions) chartId = 'hw-module-motions';
  const scaleText = depth === 1 ? m('scaleTypes', { equipment: String(shaped.equipmentCount), types: String(filter.types.length) })
    : m('scale', { equipment: String(shaped.equipmentCount), modules: String(shaped.moduleCount) });
  const nextAnalysisPointDrill = drillLevel ? {
    level: drillLevel, value: drillValue, onEnter: enterFromPoint, options: pointDrillOptions,
  } : undefined;
  const sourceMotion = allMotions ? null : motionId;
  const sourceType = filter.types.find(type => type.id === typeId) ?? filter.moduleType;
  const sourceMotions = sourceType ? filter.selectionFor(sourceType.id).motions : filter.motions;
  const sourceSeries = sourceType && moduleId ? sourceMotions.filter(id => modulesForMotion(sourceType, id).includes(moduleId)) : sourceMotions;
  const sourceColumns = useRawTableColumns(levelOf(moduleId, sourceMotion), sourceMotion, sourceSeries, { projected: true });
  const sourceRows: NextAnalysisRows<HwTimeTableParams, HwTimeTableRow> | undefined = analysisSelectionOutput && moduleId ? {
    endpoint: hwTime.tableRows,
    params: selection => ({
      ...drillParams(moduleId, sourceMotion), moduleType: typeId ?? undefined,
      [MOTION_EQUIPMENT_KEY]: selection.shape === 'set' ? selection.values : [],
      page: 0, pageSize: HW_TIME_MAX_ROWS.level, sorting: [],
    }),
    columns: sourceColumns, getRowId: sourceRowId, maxRows: HW_TIME_MAX_ROWS.level, closeOnSuperseded: true,
  } : undefined;
  const exclusions = drawsBar(shaped) ? [] : hiddenBars(bars, filter);
  // The frame's tools sit in the panel head, so a chart the checks emptied leaves together with them.
  if (exclusions.length) return <FilteredPanelNotice exclusions={exclusions} />;
  return <div className="flex h-full min-h-0 flex-col">
    <AnalysisChartFrame chartId={chartId} title={title[lang]} summary="quiet" tooltipMode="item"
      highlightedValues={highlightedValues} analysisSelectionOutput={analysisSelectionOutput}
      markSelection={markSelection && canCompareEquipment && analysisSelectionOutput && preservePublishedSelection
        ? { ...markSelection, publishOnPointClick: false } : markSelection}
      nextAnalysis={analysisSelectionOutput !== undefined || !!nextAnalysisPointDrill || canCompareEquipment} nextAnalysisPointDrill={nextAnalysisPointDrill} nextAnalysisRows={sourceRows}
      selectionActions={canCompareEquipment ? ({ from, to }) => {
        const source = from === to && selectedComparison(from);
        return source && <Button type="button" size="toolbar" onClick={() => onCompareEquipment?.(source)}>{compare('action')}</Button>;
      } : undefined}
      series={shaped.series} unit={HW_TIME_UNIT[lang]} valueFormat={value => formatSeconds(value, lang)} description={<>{overview('synthetic')}<br />{scaleText}</>}
      legend={legend} visibleSeriesIds={shaped.visibleSeriesIds} onVisibleSeriesChange={legend ? onVisibleSeriesChange : undefined}
      legendPlacement="bottom" toolsReveal="always" xType="category" orientation="horizontal" stacked
      horizontal={{
        startAlign: values.align === true,
        minMax: values.minMax === true,
        rowPitch: BAR_ROW_PITCH,
        rowLabelWidth: 'auto',
        rowGroups: shaped.rowGroups,
        hideEmptyCategories: true,
        activeCategory,
        revealActive: true,
        revealActiveRevision: allMotions ? undefined : depth,
        onActiveCategoryChange: (nextRow, via) => {
          if (nextRow !== row) setPage({ row: nextRow }, { replace: true, preserveSelectionUndo: !!analysisSelectionOutput && via === 'pointer' });
        },
        valueLabels: 'both',
        totalUnit: true,
      }} emphasisFocus="none" size="fill" fillMin={CHART_FILL_MIN}
      canApplyRange={false} reaggregation="sum" pointStatus={statusOf}
      pointActivation={drillLevel ? { on: 'dblclick', onActivate: drill, skipBasisOnDoubleClick: true } : undefined} pointActions={pointActions} />
  </div>;
});
/**
 * Counts the user's equipment-detail opens on this screen. Each open brings the detail in front again (`reveal`), even for the
 * equipment already in `focus`, so it takes the slot from a drawer that borrowed it (panel settings) instead of waiting behind it (#3662).
 */
const DetailOpenContext = createContext<() => void>(() => {});
function Heatmap({ query, filter, typeId, motionId, verdict, markSelection }: {
  query: MatrixQuery; filter: HwTimeFilter; typeId: string; motionId: string | null; verdict: HtmStatus | null; markSelection?: AnalysisChartProps['markSelection'];
}) {
  const m = useMessages(S);
  const { lang } = useI18n();
  const setPage = usePlatformSelector(platform => platform.setPage);
  const checks = filter.selectionFor(typeId);
  const exclusion = filterExclusion(filter, typeId, null, motionId);
  // «상세» highlights the equipment–Module row and opens the workspace's equipment drawer with values per Module (#3639).
  const opened = use(DetailOpenContext);
  const openCell = (module: string, equipment: string) => {
    setPage({ row: rowLabel(equipment, module), focus: equipment }, { replace: true });
    opened();
  };
  return <QueryView fill query={query}>{data => {
    const exclusions = hiddenMatrixPopulation({ [typeId]: data }, filter, motionId);
    if (exclusions.length) return <FilteredPanelNotice exclusions={exclusions} />;
    if (exclusion) return <FilteredPanelNotice exclusions={exclusion} />;
    const cells = heatmapValues(data, checks, motionId, verdict, lang);
    return <AnalysisChart chartId="hw-overview-matrix" emptyContent={<EmptyPanelNotice />} title={m('heatmap')} unit={HW_TIME_UNIT[lang]} size="fill" legendPlacement="top" toolsReveal="always" markSelection={markSelection}
      spec={{ kind: 'heatmap', categories: VERDICT_CATEGORIES, minRowHeight: 24, statusDisplay: 'border', xLabels: data.modules.filter(id => motionId ? checks.motionsByModule.get(id)?.includes(motionId) : checks.motionsByModule.has(id)), yLabels: data.equipment, cells,
        valueFormat: value => formatSeconds(value, lang), onCellClick: openCell,
      }} />;
  }}</QueryView>;
}

const markFor = (key: string) => ({ marks: { key } });
/** Which panels are open and what each one keeps through a drill, a query change, a pin and a save (#4493). */
const PANELS = panelSlots({
  source: { panel: panelDeclarations.moduleMotions.id, role: { id: 'current', depth: 4 }, reserved: 'held-source' },
  keep: { depth: 'held', query: 'pinned' }, pins: 'pins', toleratedPins: TOLERATED_FUTURE_PINS, layoutPerView: true,
  // D6, open with the owner: a panel only its pin opened has no «삭제». Delete this line if it should.
  closePinned: false,
  // D7, open with the owner: a chart a hold took its values from cannot go. Delete this line if it can.
  closeSource: false,
  panels: {
    table: { beside: 'table-held', forward: true, inputs: { [MOTION_EQUIPMENT_KEY]: { dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' } } },
    trend: { address: { item: 'trend' }, clears: [TREND_RANGE_OUTPUT.key], role: { depth: 4, slot: DEFAULT_TREND_SLOT },
      marks: { key: FRAME_MARK_KEY, of: (raw, slot) => isTrendFrameForSlot(frameMarkTarget(raw) ?? '', slot) } },
    moduleMotions: { marks: { key: FRAME_MARK_KEY, of: (raw, slot) => frameMarkTarget(raw) === frameTarget(slot) } },
    heatmap: markFor(CHART_MARK_KEYS.heatmap), scatter: markFor(CHART_MARK_KEYS.scatter), donut: markFor(CHART_MARK_KEYS.donut),
    pareto: markFor(CHART_MARK_KEYS.pareto), equipmentDays: markFor(CHART_MARK_KEYS.equipmentDays),
    distribution: {}, motionTable: {}, boundHistory: {},
  },
});
type Panels = WorkspacePanels<undefined>;
/** What the workspace on screen answers for the page: the range a drill keeps, and what else ends with a closed panel. */
type Mounted = { owner: string; options: (next: MotionDrillPath) => DrillNavigationOptions; closed: (panel: OpenPanel, cleared: readonly string[]) => void };

function WorkspaceFocusDrawer({ focus, opens, moduleStep, onClose }: {
  focus: string; opens: number; moduleStep: boolean; onClose: () => void;
}) {
  const m = useMessages(HW_TIME_RANGE_MESSAGES);
  // Use the linked table's root grain, with the equipment from the address as the only panel-level selection.
  const query = useHwTimeLevel({ ...drillParams(null, null), [MOTION_EQUIPMENT_KEY]: [focus] });
  const response = query.showingPrevious ? null : query.response;
  const data = response && isAnswered(response.outcome) ? response.data : null;
  const row = data ? levelRowsOf(data).find(row => !row.auxiliary && row.id === focus) : undefined;
  let detail: TableRowDetail = { kind: 'query', query };
  if (data && row) detail = { kind: 'row', data, row };
  else if (data || response?.outcome === 'empty') detail = { kind: 'missing' };
  const subtitle = moduleStep && detail.kind === 'row' ? m('drawerPopulation') : undefined;
  return <TableRowDetailDrawer focus={focus} level={0} detail={detail} subtitle={subtitle} reveal={opens} onClose={onClose} />;
}

function readChartMarks(read: MenuPlatform['pageParams']) {
  const marks = new Map<string, readonly string[]>();
  let overLimit = frameMarksOverLimit(read(FRAME_MARK_KEY));
  for (const key of Object.values(CHART_MARK_KEYS)) {
    const raw = read(key);
    if (raw.length === 0) continue;
    const decoded = parseAnalysisSelection('set', raw);
    marks.set(key, decoded?.shape === 'set' ? decoded.values : []);
    // A nonempty set has one rejection reason in the set codec: too many distinct values.
    if (decoded === null && raw.some(value => value !== '')) overLimit = true;
  }
  return { marks, overLimit };
}

function workspaceTrendTarget(path: Parameters<typeof workspacePanelContext>[0]) {
  return panelRunTarget('trend', projectQueryInputs(panelDeclarations.trend, workspacePanelContext(path)));
}

/** Keep the active row when moving up to an ancestor, with the Module of the step being left when the row names none; at root keep only its equipment part. */
function ancestorDrillRow(current: MotionDrillPath, next: MotionDrillPath, row: string | null): string | undefined {
  if (!row) return undefined;
  const isAncestor = stepOf(next.type, next.motion, next.module) < stepOf(current.type, current.motion, current.module)
    && (next.type === null || next.type === current.type)
    && (next.motion === null || next.motion === current.motion)
    && (next.module === null || next.module === current.module);
  if (!isAncestor) return undefined;
  const [equipmentId, module = current.module] = row.split(' · ');
  return next.type && module ? rowLabel(equipmentId, module) : equipmentId;
}

export function AnalysisWorkspace() {
  const [equipmentStatus, setEquipmentStatus] = useState('');
  return <>
    <p role="status" className="sr-only">{equipmentStatus}</p>
    <AnalysisWorkspaceBody onEquipmentStatus={setEquipmentStatus} />
  </>;
}

function AnalysisWorkspaceBody({ onEquipmentStatus }: { onEquipmentStatus: (text: string) => void }) {
  const { invalid: invalidDrill } = useDrill();
  const syntaxFilter = useHwTimeFilterKeys();
  const { t, lang } = useI18n();
  const m = useMessages(S);
  const global = usePlatformSelector(platform => platform.global);
  const pageParam = usePlatformSelector(platform => platform.pageParam);
  const pageParams = usePlatformSelector(platform => platform.pageParams);
  const setPage = usePlatformSelector(platform => platform.setPage);
  const session = usePlatformSelector(platform => platform.session);
  const revision = usePlatformSelector(platform => platform.revision);
  const { marks, overLimit } = useMemo(() => readChartMarks(pageParams), [pageParams]);
  const context = useQueryContext();
  const [detailOpens, setDetailOpens] = useState(0);
  const detailOpened = useCallback(() => setDetailOpens(count => count + 1), []);
  const typeId = pageParam('moduleType'), motionId = pageParam('drillMotion'), moduleId = pageParam('drillModule');
  const step = stepOf(typeId, motionId, moduleId);
  const dayPanel = step === 3 && pageParam(MOTION_BASIS_KEY) === DAY_BASIS_ID ? panelDeclarations.equipmentDays : null;
  const owner = JSON.stringify([session.user.id, revision, context.scopeId]);
  const workspaceOwner = JSON.stringify([owner, context]);
  // One rule (#4764): the last accepted opening by the person on this screen took a nonempty equipment pick away,
  // and the owner, conditions, drill and empty equipment it produced are still the current ones.
  const selectedEquipment = pageParams(MOTION_EQUIPMENT_KEY);
  const currentClearState: EquipmentClearCurrent = {
    userId: session.user.id, revision, global, typeId, motionId, moduleId, selectedEquipment,
  };
  const [clearedOpening, setClearedOpening] = useState<EquipmentClearOpening | null>(null);
  useSavedViewOpened(({ before, after }) => {
    const hadEquipment = before.page.some(([key]) => key === MOTION_EQUIPMENT_KEY);
    const hasEquipment = after.page.some(([key]) => key === MOTION_EQUIPMENT_KEY);
    if (!hadEquipment || hasEquipment) { setClearedOpening(null); return; }
    const paramOf = (name: string) => after.page.find(([key]) => key === name)?.[1] ?? null;
    setClearedOpening({
      userId: session.user.id, revision, global: after.global,
      typeId: paramOf('moduleType'), motionId: paramOf('drillMotion'), moduleId: paramOf('drillModule'),
    });
  }, { when: 'accepted' });
  const equipmentCleared = equipmentClearHolds(clearedOpening, currentClearState);
  useEffect(() => {
    if (clearedOpening !== null && !equipmentCleared) setClearedOpening(null);
  }, [clearedOpening, equipmentCleared]);
  const mounted = useRef<Mounted | null>(null);
  const register = useCallback((options: Mounted['options'], closed: Mounted['closed']) => {
    const registration = { owner: workspaceOwner, options, closed };
    mounted.current = registration;
    return () => { if (mounted.current === registration) mounted.current = null; };
  }, [workspaceOwner]);
  const options = useMemo(() => workspaceOptions(step), [step]);
  const state = usePanelOptions(options);
  const pinKey = usePinnedPanels('pins', CATALOG_IDS);
  const trend = pageParam('trend');
  const trendBrush = useTrendBrush();
  const catalog = useMemo(() => panelCatalog({ step, typeId, motionId, moduleId, trend }), [step, typeId, motionId, moduleId, trend]);
  const panels = useWorkspacePanels(PANELS, {
    depth: step, depthOf: param => stepOf(param('moduleType'), param('drillMotion'), param('drillModule')),
    status: Object.fromEntries(catalog.map(({ id, requirement }) => [id, requirement ? 'denied' as const : 'ready' as const])),
    away: dayPanel ? [dayPanel.id] : [], onClosed: (panel, cleared) => mounted.current?.closed(panel, cleared),
  });
  // A saved view can pin a panel the catalog no longer has. The hook takes that pin out of the address; until then the rule accepts it.
  // A plain address with an unknown pin still warns.
  const pinRules = pinKey.rules.map(rule => ({ ...rule, valid: (raw: string) => rule.valid(raw) || panels.missingPins.includes(raw) || TOLERATED_FUTURE_PINS.includes(raw) }));
  const selectionInputs = useAnalysisSelectionInputs(panelDeclarations.table.id);
  const selectionRejected = selectionInputs.rejected.includes(MOTION_EQUIPMENT_KEY);
  const keys = useHwTimeDrillRules(undefined, [...state.rules, ...pinRules,
    { key: COMPARE_SOURCE_KEY, label: HW_TIME_EQUIPMENT_COMPARISON_MESSAGES.source, repeated: true, valid: raw => !!readComparisonTarget(raw) },
    { key: COMPARE_ACTIVE_KEY, label: HW_TIME_EQUIPMENT_COMPARISON_MESSAGES.action, valid: raw => !!readComparisonTarget(raw) },
    { key: DISTRIBUTION_LINK_KEY, label: MOTION_ANSWER_PANELS['motion-distribution'].title, valid: raw => raw === DISTRIBUTION_DETACHED },
    { key: TABLE_VIEW_KEY, label: HW_TIME_RUN_SOURCE_MESSAGES.source, valid: raw => raw === TABLE_VIEW_RUNS },
    { key: 'focus', label: HW_TIME_MESSAGES.tablePageOpenRow, valid: raw => HW_TIME_EQUIPMENT_ID_PATTERN.test(raw) },
    { key: 'verdict', label: N.verdict, valid: raw => verdictCodec.decode(raw) !== null },
    { key: 'date', label: N.date, valid: raw => validPanelDate(raw, context.from, context.to) },
    { key: 'trend', label: S.trend, valid: isTrendTarget },
    { key: MOTION_EQUIPMENT_KEY, label: S.selectionEquipment, repeated: true, valid: raw => !selectionRejected && HW_TIME_EQUIPMENT_ID_PATTERN.test(raw) },
    { key: 'row', label: HW_TIME_WORKSPACE_MESSAGES.activeRow, valid: raw => {
      if (HW_TIME_EQUIPMENT_ID_PATTERN.test(raw)) return true;
      const [equipment, module, extra] = raw.split(' · ');
      return extra === undefined && HW_TIME_EQUIPMENT_ID_PATTERN.test(equipment ?? '') && !!typeId && !!module && isHierarchyId(module);
    } },
  ]);
  const hierarchy = useMenuQuery(hwTimeOverview.hierarchy, {}, { enabled: !syntaxFilter.invalid && !keys.invalid });
  const reply = hierarchy.response;
  const empty = reply?.outcome === 'empty';
  const data = reply?.outcome === 'ok' && isHwTimeHierarchy(reply.data) ? reply.data : undefined;
  const types = empty ? NO_TYPES : data;
  // The filter is the same value while the address's filter keys are (#3641): the charts take it as one stable input.
  const filterKey = JSON.stringify([lang, types, pageParam(HW_TIME_FILTER_KEYS.moduleType), pageParam(HW_TIME_FILTER_KEYS.split), pageParams(HW_TIME_FILTER_KEYS.module), pageParams(HW_TIME_FILTER_KEYS.motion)]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `filterKey` is the value identity of the filter keys and types
  const filter = useMemo(() => syntaxFilter.project(types), [filterKey]);
  // An empty answer says nothing about membership (#3637): drill levels and the trend/row rules are checked only against an answered hierarchy.
  const membership = useHwTimeDrillRules(data, data ? [
    { key: 'trend', label: S.trend, valid: raw => !!typeForTrend(data, raw, typeId) },
    { key: 'row', label: HW_TIME_WORKSPACE_MESSAGES.activeRow, valid: raw => {
      if (HW_TIME_EQUIPMENT_ID_PATTERN.test(raw)) return true;
      const module = raw.split(' · ')[1];
      return data.find(type => type.id === typeId)?.modules.includes(module ?? '') === true;
    } },
  ] : []);
  // Only a conclusive empty hierarchy may explain equipment non-match; pending, refused, failed and caused-empty reads keep their own status (COM-05, #4764).
  const hierarchyEmpty = !hierarchy.showingPrevious && hierarchy.status !== 'loading' && hierarchy.status !== 'refreshing'
    && isConclusivePopulation(reply)
    && (empty || (reply?.outcome === 'ok' && data !== undefined && data.length === 0));
  const fallbackSummary = (
    <SelectionSummary
      equipment={selectedEquipment}
      missingEquipment={hierarchyEmpty && selectedEquipment.length > 0}
      clearedEquipment={equipmentCleared}
      onStatusChange={onEquipmentStatus}
    />
  );
  if (syntaxFilter.invalid) return <>{fallbackSummary}<PageKeyWarning sentences={syntaxFilter.invalid} onRecover={syntaxFilter.recover} /></>;
  if (keys.invalid) {
    const sentences = keys.sentences.map((sentence, index) => selectionRejected && keys.badKeys[index] === MOTION_EQUIPMENT_KEY
      ? m('selectionInvalid', { limit: ANALYSIS_SELECTION_MAX_VALUES }) : sentence);
    return <>{fallbackSummary}<PageKeyWarning sentences={sentences} onRecover={keys.recover} /></>;
  }
  const markNotice = overLimit && <StateMessage compact tone="warning"
    icon={<TriangleAlert className="size-4" aria-hidden />} title={formatText(N.markLimit, lang, { limit: ANALYSIS_SELECTION_MAX_VALUES })} />;
  const warning = membership.invalid ? <PageKeyWarning sentences={membership.sentences} onRecover={membership.recover} /> : null;
  const focus = pageParam('focus');
  const closeFocus = () => setPage({ focus: null });
  if (!types?.length) {
    const guidance = t('stateIdleSeeQueryBar');
    const missingDetail = types && focus !== null && <TableRowDetailDrawer key={JSON.stringify([workspaceOwner, focus])}
      focus={focus} level={0} detail={{ kind: 'missing' }} onClose={closeFocus} />;
    if (reply?.outcome === 'ok' && types) return <>{markNotice}{warning}{fallbackSummary}<StateMessage icon={<Inbox className="size-4" aria-hidden />} title={t('stateEmpty')} body={guidance} />{missingDetail}</>;
    const query = reply?.outcome === 'ok' ? { ...hierarchy, response: { ...reply, outcome: 'error' as const, data: null,
      message: 'contract_violation: invalid HW Time hierarchy' } } : hierarchy;
    return <>{markNotice}{warning}{fallbackSummary}<QueryView fill query={query} emptyAction={<p>{guidance}</p>}>{() => null}</QueryView>{missingDetail}</>;
  }
  if (warning) return <>{markNotice}{warning}{fallbackSummary}</>;
  const typeIds = types.map(type => type.id);
  const firstType = typeIds[0];
  const required = step <= 2 ? typeIds : typeId === null ? [] : [typeId];
  // Validate applicability before enabling any additional matrix request for a restored tab.
  const comparisonTargets = admittedComparisons(pageParams(COMPARE_SOURCE_KEY), filter.selectionFor);
  const requiredMatrices = [...new Set([...required, ...comparisonTargets.map(target => target.params.moduleType)])];
  const stepOptions = (trail: readonly DrillTrailStep[]): DrillNavigationOptions => {
    const next = { type: trail[0]?.value ?? null, motion: trail[1]?.value ?? null, module: trail[2]?.value ?? null };
    if (mounted.current?.owner === workspaceOwner) return mounted.current.options(next);
    // Without a mounted workspace, only the address can supply a range.
    const current = { type: typeId, motion: motionId, module: moduleId };
    const target = workspaceTrendTarget({ step, typeId, motionId, moduleId, trend });
    const { page: patch } = motionRangeDrillPatch(filter.types, next, { ...current, target,
      brush: trendBrush ? pageParam(TREND_RANGE_OUTPUT.key) : null });
    const carriedRow = ancestorDrillRow(current, next, pageParam('row'));
    return { page: patch && carriedRow ? { ...patch, row: carriedRow } : patch };
  };
  return <HwTimeFilterContext value={filter}><AnalysisSelectionInstances instances={panels.selection.instances} publishers={panels.selection.publishers}>
    {markNotice}
    {(invalidDrill || firstType === undefined) && fallbackSummary}
    <DrillLayout fill stepOptions={stepOptions} recentScreens={screen => describeRecentScreen(screen, lang, types, hierarchy.status === 'done')}>
      {!invalidDrill && firstType !== undefined && <DetailOpenContext value={detailOpened}>
        <MatrixSource type={firstType} types={typeIds} required={requiredMatrices}>{queries => <Workspace {...{ workspaceOwner, step, queries, filter, typeId, motionId, moduleId, options, trend, panels, catalog, dayPanel, marks, comparisonTargets, equipmentCleared, onEquipmentStatus, register }} values={state.values} onChange={state.setValues} />}</MatrixSource>
      </DetailOpenContext>}
    </DrillLayout>
  </AnalysisSelectionInstances>
    {focus !== null && <WorkspaceFocusDrawer key={JSON.stringify([workspaceOwner, focus])} focus={focus} opens={detailOpens}
      moduleStep={step === 4} onClose={closeFocus} />}
  </HwTimeFilterContext>;
}
/** Keep the hover subscription inside the chart assigned to the selection source. */
function SelectionSourceBars({ instanceId, ...props }: Omit<BarsProps, 'highlightedValues' | 'preservePublishedSelection'> & {
  instanceId?: string;
}) {
  const panelId = panelDeclarations.moduleMotions.id;
  const { highlighted, selection } = useAnalysisSelectionOutput(panelId, MOTION_EQUIPMENT_KEY, { instanceId, subscribeHighlight: instanceId !== undefined });
  const showingPrevious = props.typeId ? props.queries[props.typeId]?.showingPrevious : false;
  const output = useMemo(() => showingPrevious ? null : { panelId, key: MOTION_EQUIPMENT_KEY, instanceId }, [showingPrevious, instanceId, panelId]);
  const highlightedValues = highlighted && selection?.shape === 'set' ? selection.values : noHighlightedEquipment;
  const preservePublishedSelection = selection?.shape === 'set' && selection.values.length > 0;
  return <Bars {...props} highlightedValues={instanceId ? highlightedValues : undefined}
    analysisSelectionOutput={instanceId ? output : undefined} preservePublishedSelection={preservePublishedSelection} />;
}

type TableSelectionSource = Parameters<typeof resolveAnalysisSelectionFilter>[0]['source'];

function tableSelection(read: ReturnType<ReturnType<typeof useAnalysisSelectionReader>>, source: TableSelectionSource, {
  unread = false, inputs = [],
}: { unread?: boolean; inputs?: readonly PanelInstanceInput[] } = {}) {
  const { applied, rejectedHeld, requestedFilters, unavailableSources } = read;
  const input = inputs.find(input => input.key === MOTION_EQUIPMENT_KEY);
  const failedHold = unread || rejectedHeld.includes(MOTION_EQUIPMENT_KEY);
  const failedSource = unavailableSources.includes(MOTION_EQUIPMENT_KEY)
    || inputs.some(input => input.mode === 'follow' && input.key !== MOTION_EQUIPMENT_KEY);
  const holdProblem = failedHold ? 'heldRejected' : undefined;
  const problem = failedSource ? 'followUnavailable' : holdProblem;
  const blocked = failedSource || (failedHold && input?.use !== 'highlight');
  const received = applied.filter(input => input.key === MOTION_EQUIPMENT_KEY);
  const appliedFilter = received.find(input => input.use === 'filter');
  const filter = resolveAnalysisSelectionFilter({
    requested: requestedFilters.includes(MOTION_EQUIPMENT_KEY),
    applied: appliedFilter?.selection,
    source,
  });
  const highlighted = received.find(input => input.use === 'highlight')?.selection;
  return { problem, blocked, filter, highlightedRowIds: highlighted?.shape === 'set' ? highlighted.values : undefined } as const;
}

const filteredEquipment = ({ filter, blocked }: ReturnType<typeof tableSelection>) =>
  !blocked && filter.kind === 'filtered' && filter.selection.shape === 'set' ? filter.selection.values : undefined;

function WorkspaceTable({ selection, local, onDrill }: { selection: ReturnType<typeof tableSelection>; local: boolean; onDrill: (id: string) => void }) {
  const workspace = useMessages(HW_TIME_WORKSPACE_MESSAGES);
  const { problem, blocked, filter, highlightedRowIds } = selection;
  const detailOpened = use(DetailOpenContext);
  return <>
    {problem && <div role="alert"><StateMessage compact tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />} title={workspace(problem)} /></div>}
    {!blocked && (filter.kind === 'waiting' ? <LoadingBlock /> :
      <RawTablePanel params={{}} linked equipment={filteredEquipment(selection)} highlightedRowIds={highlightedRowIds} local={local} addressFocusOwner="workspace"
        onOpenFocus={detailOpened} onDrill={onDrill} />)}
  </>;
}

function HeldWorkspaceTable({ inputs, unread, source, local, onDrill }: {
  inputs: readonly PanelInstanceInput[];
  unread: boolean;
  source: TableSelectionSource;
  local: boolean;
  onDrill: (id: string) => void;
}) {
  const read = useAnalysisSelectionReader(panelDeclarations.table.id)(inputs);
  return <WorkspaceTable selection={tableSelection(read, source, { unread, inputs })} local={local} onDrill={onDrill} />;
}

const equipmentOutput = { key: MOTION_EQUIPMENT_KEY, dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' } as const;

type DayPanel = typeof panelDeclarations.equipmentDays | null;
type CatalogItem = ReturnType<typeof panelCatalog>[number];
/** What marks and the equipment selection call an open panel. The Module step's own trend has a dock place of its own, but they say `trend`. */
const nameOf = ({ by, slot }: OpenPanel) => by === 'role' ? 'trend' : slot;

const catalogMarkKey = (id: CatalogId) => Object.hasOwn(CHART_MARK_KEYS, id) ? CHART_MARK_KEYS[id as keyof typeof CHART_MARK_KEYS] : undefined;
// With a verdict filter, an explicit empty selection overrides the donut's legacy followed slice.
const NO_DONUT_MARK = '[]';

const sourcePanelId = panelDeclarations.moduleMotions.id;

function Workspace(props: Omit<BarsProps, 'depth' | 'previous' | 'allMotions' | 'drillOptions' | 'onOpenTrend' | 'onCompareEquipment' | 'onOpenPoint' | 'analysisSelectionOutput' | 'highlightedValues' | 'preservePublishedSelection'> & {
  /** Session, Scope and query conditions. */
  workspaceOwner: string;
  options: readonly PanelOption[]; onChange: (next: PanelOptionValues) => void;
  step: Step; trend: string | null; panels: Panels;
  catalog: readonly CatalogItem[]; dayPanel: DayPanel;
  marks: ReadonlyMap<string, readonly string[]>;
  comparisonTargets: readonly EquipmentComparisonTarget[];
  equipmentCleared: boolean;
  onEquipmentStatus: (text: string) => void;
  register: (options: Mounted['options'], closed: Mounted['closed']) => () => void;
}) {
  const { workspaceOwner, step, queries, filter, typeId, motionId, moduleId, trend, panels, catalog, dayPanel, marks } = props;
  const { scope } = panels.workspace;
  /** Another period, Scope or session starts every body afresh, inside the workspace that stays. */
  const fresh = (body: ReactNode) => <Fragment key={workspaceOwner}>{body}</Fragment>;
  const freshBody = (role: WorkspaceRole): WorkspaceRole => ({ ...role, render: () => fresh(role.render()) });
  const common = useMessages(HW_TIME_MESSAGES);
  const workspaceText = useMessages(HW_TIME_WORKSPACE_MESSAGES);
  const { lang, tx } = useI18n();
  // Runs is a view of the first following table, or of `run-source` without one. The address holds it, a saved view does not.
  const runsInAddress = usePageParam(TABLE_VIEW_KEY) === TABLE_VIEW_RUNS;
  /** The temporary table that shows its own rows after its runs, with no raw table open. */
  const [ownRowsOpen, setOwnRowsOpen] = useState(false);
  if (runsInAddress && ownRowsOpen) setOwnRowsOpen(false);
  /** The page that follows takes it (`arriveAtRuns`). */
  const [runsRequest, setRunsRequest] = useState<RunsRequest | null>(null);
  const [rangeDrop, setRangeDrop] = useState<{ departure: MenuPlatform['page']; arrival?: MenuPlatform['page'] } | null>(null);
  const [owner, setOwner] = useState(workspaceOwner);
  if (owner !== workspaceOwner) {
    setOwner(workspaceOwner);
    setOwnRowsOpen(false);
    setRangeDrop(null);
  }
  const workspaceRoot = useRef<HTMLDivElement>(null);
  const hierarchyRoot = useRef<HTMLDivElement>(null);
  const [hierarchyRequest, setHierarchyRequest] = useState<{ next: HierarchyInput; parent: string | null; motionChoices?: ReadonlySet<string> } | null>(null);
  const chooseInput = (next: HierarchyInput) => {
    const parent = next === 'module' && typeId && motionId ? `${typeId}/${motionId}` : typeId;
    const type = filter.types.find(item => item.id === typeId);
    const motionChoices = next === 'motion' && type ? new Set(pointMotions(type, moduleId).map(motion => `${type.id}/${motion}`)) : undefined;
    setHierarchyRequest({ next, parent, motionChoices });
    panels.show('tree', { restoreHidden: true, exitMaximize: true });
  };
  useEffect(() => {
    if (!hierarchyRequest) return;
    const { next, parent, motionChoices } = hierarchyRequest;
    const focusHierarchy = () => {
      const root = hierarchyRoot.current;
      if (!root || root.closest('[inert], [hidden]')) return false;
      const rows = Array.from(root.querySelectorAll<HTMLElement>('[role="treeitem"]'));
      const candidate = next === 'type' ? rows[0] : rows.find(row => {
        const id = row.dataset.id;
        return id && id.slice(0, id.lastIndexOf('/')) === parent && (!motionChoices || motionChoices.has(id));
      });
      const target = candidate ?? rows.find(row => row.dataset.id === parent) ?? rows.find(row => row.tabIndex === 0);
      target?.focus();
      return target !== undefined && target.ownerDocument.activeElement === target;
    };
    let frame = requestAnimationFrame(() => {
      if (focusHierarchy()) return;
      // A collapsed hierarchy retains its dock placement and opens through its edge control.
      const edge = workspaceRoot.current?.querySelector<HTMLButtonElement>('[data-workspace-edge-panel="tree"]');
      edge?.focus();
      if (edge?.getAttribute('aria-expanded') === 'false') edge.click();
      frame = requestAnimationFrame(focusHierarchy);
    });
    return () => cancelAnimationFrame(frame);
  }, [hierarchyRequest]);
  const page = usePlatformSelector(platform => platform.page);
  const pageParam = usePlatformSelector(platform => platform.pageParam);
  const pageParams = usePlatformSelector(platform => platform.pageParams);
  const setPage = usePlatformSelector(platform => platform.setPage);
  const toast = usePlatformSelector(platform => platform.toast);
  // The notice belongs to the arrival from an accepted explicit write. Discard it on the next page.
  const rangeDropped = !!rangeDrop && page !== rangeDrop.departure && (!rangeDrop.arrival || page === rangeDrop.arrival);
  if (rangeDrop && page !== rangeDrop.departure && !rangeDrop.arrival) setRangeDrop({ ...rangeDrop, arrival: page });
  else if (rangeDrop?.arrival && page !== rangeDrop.arrival) setRangeDrop(null);
  const reportRangeDrop = useStableCallback(() => setRangeDrop({ departure: page }));
  const context = useQueryContext();
  const { from, to } = context;
  const comparisons = new Map<string, EquipmentComparisonTab>();
  for (const target of from && to ? props.comparisonTargets : []) {
    const { equipmentId, params } = target;
    const query = queries[params.moduleType];
    if (!query) continue;
    const response = query.showingPrevious ? null : query.response;
    const id = comparisonSubjectId(target);
    if (!response || !isAnswered(response.outcome)) {
      comparisons.set(id, { target, query });
      continue;
    }
    const matrix = response.outcome === 'ok' ? response.data : null;
    if (!matrix?.equipment.includes(equipmentId) || !matrix.modules.includes(params.drillModule)) continue;
    const cell = matrix.cells.find(cell => cell.equipmentId === equipmentId && cell.moduleId === params.drillModule);
    const value = cell?.motions[params.drillMotion]?.value;
    if (typeof value === 'number' && Number.isFinite(value)) {
      comparisons.set(id, { target, query, value });
    }
  }
  const comparisonIds = [...comparisons.keys()];
  const requestedActive = pageParam(COMPARE_ACTIVE_KEY);
  const activeComparison = requestedActive && comparisons.has(requestedActive) ? requestedActive : comparisonIds[0];
  const writeComparison = (sources: readonly string[], active?: string) => {
    setPage({ [COMPARE_SOURCE_KEY]: sources.length ? sources : null, [COMPARE_ACTIVE_KEY]: active ?? null });
  };
  const compareEquipment = (target: EquipmentComparisonTarget) => {
    if (!from || !to) return;
    const active = comparisonSubjectId(target);
    const sources = props.comparisonTargets.map(comparisonSubjectId);
    if (active === requestedActive && sources.includes(active)) return;
    writeComparison([...new Set([...sources, active])], active);
  };
  const verdict = verdictCodec.decode(pageParam('verdict') ?? '');
  const date = pageParam('date');
  const target = workspaceTrendTarget({ step, typeId, motionId, moduleId, trend });
  const resolved = target ? resolveTrendTarget(filter.types, target, typeId) : undefined;
  const trendPanels = panels.open.filter(({ panel }) => panel === 'trend' && !catalog.some(({ id, requirement }) => id === 'trend' && requirement));
  const hasTrendPanel = trendPanels.length > 0;
  const trendSlot = trendPanels[0] ? nameOf(trendPanels[0]) : 'trend';
  // A page that opens with a trend, or reaches another period, Scope, session or drill step with one, shows it in front, whatever tab the layout has there.
  // This only selects its tab: a hidden trend stays hidden and another maximized panel stays maximized. The Module step has it in a row of its own.
  useEffect(() => {
    if (trend && step !== 4) panels.show(trendSlot);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per owner and step: the panel model brings another trend forward itself.
  }, [workspaceOwner, step]);
  const targetExcluded = !!resolved && !!filterExclusion(filter, resolved.type.id, resolved.moduleId, resolved.motionId);
  const hasTarget = !!resolved && !targetExcluded;
  const linked = hasTarget && hasTrendPanel && step === 4 && target === `${moduleId}/${motionId}`;
  // The linked layout draws the distribution itself. That needs the hierarchy's answer, which comes after the panels, so it is set apart here.
  const isAway = ({ panel }: OpenPanel) => linked && panel === 'distribution';
  const trendParams = { moduleType: resolved?.type.id ?? '', drillModule: resolved?.moduleId ?? '', drillMotion: resolved?.motionId ?? '' };
  const motionParams = { ...trendParams, ...(verdict ? { verdict } : {}), ...(date ? { date } : {}) };
  const brushRange = useTrendBrush();
  const trendQuery = useMenuQuery(hwTimeOverview.runs, trendParams, { enabled: !!resolved && (hasTrendPanel || (hasTarget && !!brushRange)) });
  const trendDates = useTrendRangeDates(trendQuery);
  const rangeStore = useMemo(createMotionRangeSelection, [typeId, motionId, moduleId, trendParams.moduleType, target, scope, workspaceOwner, verdict, date]);
  const selectedEquipment = pageParams(MOTION_EQUIPMENT_KEY);
  const equipment = selectedEquipment.length ? [...new Set(selectedEquipment)].sort() : undefined;
  const brushValue = brushRange ? pageParam(TREND_RANGE_OUTPUT.key) : null;
  const currentRow = pageParam('row');
  const rangeOptions = useCallback((next: MotionDrillPath): DrillNavigationOptions => {
    const current = { type: typeId, motion: motionId, module: moduleId };
    const { page: patch, dropped } = motionRangeDrillPatch(filter.types, next, { ...current, target, brush: brushValue });
    const carriedRow = ancestorDrillRow(current, next, currentRow);
    // The runs belong to one Module and Motion: they follow a move to another Module and end with a step up.
    const page = patch ? {
      ...patch,
      ...(runsInAddress && next.module ? { [TABLE_VIEW_KEY]: TABLE_VIEW_RUNS } : {}),
      ...(carriedRow ? { row: carriedRow } : {}),
    } : undefined;
    return { page, onWritten: dropped ? reportRangeDrop : undefined };
  }, [filter.types, typeId, motionId, moduleId, target, brushValue, currentRow, runsInAddress, reportRangeDrop]);
  /** The table goes back to its own rows without a history step: the panel that showed the runs was deleted. */
  const endRuns = () => {
    setOwnRowsOpen(false);
    if (runsInAddress) setPage({ [TABLE_VIEW_KEY]: null }, { replace: true });
  };
  useSavedViewOpened(() => setOwnRowsOpen(false));
  const closed = useStableCallback<Parameters<Mounted['closed']>, void>((panel, cleared) => {
    if (panel.slot === primaryTable) endRuns();
    if (panel.panel !== 'trend' || panel.item === null || trendPanels.length > 1 || !cleared.length) return;
    reportRangeDrop();
  });
  const { register } = props;
  useLayoutEffect(() => register(rangeOptions, closed), [register, rangeOptions, closed]);
  const drillOptions = useCallback((id: string, sourceRow?: string) => {
    const [type = null, motion = null, module = null] = id.split('/');
    const options = rangeOptions({ type, motion, module });
    return sourceRow === undefined ? options : { ...options, page: { ...options.page, row: sourceRow } };
  }, [rangeOptions]);
  /** A range clear that reached the address: the control that had the focus as it was used, and the range and step it was used on. */
  const cleared = useRef<{ source: HTMLElement; range: string; place: string } | null>(null);
  const place = JSON.stringify([typeId, motionId, moduleId, target]);
  const clearBrush = useCallback((source: HTMLElement) => {
    const range = brushValue;
    const focused = source.ownerDocument.activeElement === source;
    setPage({ [TREND_RANGE_OUTPUT.key]: null }, { onWritten: () => {
      if (range !== null && focused) cleared.current = { source, range, place };
    } });
  }, [setPage, brushValue, place]);
  // After the clear is drawn: without its range an overlay may go back to the split view, which has no plot of its own.
  useLayoutEffect(() => {
    const request = cleared.current;
    // The range is still drawn: the clear is on its way.
    if (!request || (request.place === place && request.range === brushValue)) return;
    cleared.current = null;
    const { source } = request;
    if (request.place !== place || brushValue !== null) return;
    if (source.isConnected && !source.matches(':disabled')) return;
    if (!isFocusUnclaimed() && document.activeElement !== source) return;
    const slot = trendPanels[0]?.slot ?? '';
    const panel = workspaceRoot.current?.querySelector<HTMLElement>(`[data-dock-panel=${JSON.stringify(slot)}][data-dock-visible="true"]`);
    if (!panel) focusPageFallback(workspaceRoot.current);
    else if (!focusChartPlot(panel)) panel.focus({ preventScroll: true });
  });
  const distributionLinked = pageParam(DISTRIBUTION_LINK_KEY) !== DISTRIBUTION_DETACHED;
  const motionLink: MotionRangeLink | undefined = hasTarget ? { store: rangeStore, brush: brushRange, clearBrush, trendDates, distributionLinked,
    toggleDistributionLink: () => setPage({ [DISTRIBUTION_LINK_KEY]: distributionLinked ? DISTRIBUTION_DETACHED : null }) } : undefined;
  // Unlinked, the distribution ignores the range and the selected equipment. Its declaration stays.
  const distributionInputs = distributionLinked ? undefined : NO_INPUTS;
  const selectedParams = { ...motionParams, ...(equipment && { [MOTION_EQUIPMENT_KEY]: equipment }) };
  const motionQuery = useMenuQuery(hwTimeOverview.motionDays, selectedParams, { enabled: hasTarget });
  const detachedQuery = useMenuQuery(hwTimeOverview.motionDays, motionParams, { enabled: hasTarget && !distributionLinked && !!equipment });
  const onDrill = (id: string) => {
    const [type, motion, module] = id.split('/');
    if (type === undefined) return;
    const sameMotion = !!motion && type === typeId && motion === motionId;
    const { page: patch, onWritten } = drillOptions(id);
    if (!patch && pageParam('row') === null && pageParam('focus') === null) return;
    setPage({ moduleType: type, drillMotion: motion ?? null, drillModule: module ?? null,
      [MOTION_BASIS_KEY]: sameMotion ? pageParam(MOTION_BASIS_KEY) : null, row: null, focus: null, ...patch }, { onWritten });
  };
  const drillFromTable = useStableCallback(onDrill);
  const changeMotion = (motion: string) => {
    const { page: patch, onWritten } = rangeOptions({ type: typeId, motion, module: moduleId });
    if (!patch && pageParam('focus') === null) return;
    setPage({ drillMotion: motion, focus: null, ...patch }, { onWritten });
  };
  const focus = pageParam('focus');
  const reportOpen = use(DetailOpenContext);
  const openEquipment = (equipmentId: string) => {
    setPage({ focus: equipmentId }, { replace: true });
    reportOpen?.();
  };
  // The first two raw tables open and share a row of their own; a saved view may hold more (#2862 ②, R C13).
  const tables = panels.open.filter(({ panel, problem }) => panel === 'table' && problem !== 'overflow');
  const [firstTable, secondTable] = tables;
  /** Two of one mode: the second is numbered (R C5). One that cannot be read counts by what it stores, so its title stays (#4493 Q11). */
  const numberedTable = firstTable && secondTable && holdsSelection(firstTable.instance) === holdsSelection(secondTable.instance) ? secondTable.slot : undefined;
  const primaryTable = firstTable && !holdsSelection(firstTable.instance) ? firstTable.slot : undefined;
  const temporaryTable = !primaryTable && (runsInAddress ? hasTarget : ownRowsOpen);
  const runTableSlot = primaryTable ?? 'run-source';
  const showingRuns = runsInAddress && motionLink !== undefined;
  const currentId = [typeId, motionId, moduleId].filter(Boolean).join('/') || null;
  const shownPath: MotionDrillPath = { type: typeId, motion: motionId, module: moduleId };
  const runsScreen = runsInAddress ? runsScreenId(context, shownPath, pageParam(MOTION_BASIS_KEY)) : null;
  const runsArrival = useRef(NO_RUNS);
  const sideBySide = useSideBySide();
  useEffect(() => {
    const { next, act } = arriveAtRuns(runsArrival.current, { screen: runsScreen, page, canRender: showingRuns, request: runsRequest });
    runsArrival.current = next;
    if (act) panels.show(runTableSlot, { restoreHidden: true, exitMaximize: true, ...(act === 'focus' && { focus: true }) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per committed page and request: a table opened later must not take the front again.
  }, [runsScreen, page, showingRuns, runsRequest]);
  const stackRawTable = ((step === 4 || linked) && tables.length > 0) || temporaryTable;
  const linkedTableStack = linked && stackRawTable;
  const sourceQuery = typeId && step === 4 ? queries[typeId] : undefined;
  const sourceResponse = sourceQuery?.showingPrevious ? null : sourceQuery?.response;
  const source = typeId && sourceResponse && isAnswered(sourceResponse.outcome)
    ? projectBarData(sourceResponse.data ?? undefined, filter.selectionFor(typeId), { depth: 4, moduleId, motionId, allMotions: true })
    : undefined;
  const sourceEquipment = source && (source.motions.length
    ? (sourceResponse?.data?.cells ?? []).filter(cell => source.motionsByModule.has(cell.moduleId)).map(cell => cell.equipmentId)
    : []);
  const { slot: sourceSlot, publishers } = panels.selection;
  const sourceId = publishers.get(MOTION_EQUIPMENT_KEY) ?? undefined;
  const currentHostsSelection = sourceSlot === 'current';
  const selectionOutput = useAnalysisSelectionOutput(sourcePanelId, MOTION_EQUIPMENT_KEY,
    { available: sourceEquipment, instanceId: sourceId, subscribeHighlight: false });
  const tableSource = { availabilityCurrent: sourceId === undefined || selectionOutput.availabilityCurrent, query: sourceQuery };
  const panelContext = { ...workspacePanelContext({ step, typeId, motionId, moduleId, trend }), verdict, date, [MOTION_EQUIPMENT_KEY]: selectedEquipment };
  const settingsQuery = JSON.stringify([panelContext, dayPanel?.id, pageParams('module'), pageParams('motion'), pageParam('sort'), pageParam('page')]);
  const trendTarget = target;
  const onOpenTrend = (target: string, row: string) => {
    const patch: Record<string, string | null> = { trend: target, row };
    const changesTarget = target !== trendTarget;
    if (changesTarget) patch[TREND_RANGE_OUTPUT.key] = null;
    const dropsRange = changesTarget && !!brushRange;
    setPage(patch, { onWritten: dropsRange ? reportRangeDrop : undefined });
    panels.show(trendPanels[0]?.slot ?? (step === 4 ? DEFAULT_TREND_SLOT : 'trend'));
  };
  const readTableSelection = useAnalysisSelectionReader(panelDeclarations.table.id);
  const followingTables = tables.map(({ slot, instance, reads: inputs }) =>
    holdsSelection(instance) ? { slot } : { slot, selection: tableSelection(readTableSelection(inputs), tableSource, { inputs }) });
  const first = followingTables[0]?.selection;
  const second = followingTables[1]?.selection;
  const firstEquipment = first && filteredEquipment(first);
  const secondEquipment = second && filteredEquipment(second);
  const firstLevel = useHwTimeLevel({ [MOTION_EQUIPMENT_KEY]: firstEquipment }, firstEquipment !== undefined);
  const secondLevel = useHwTimeLevel({ [MOTION_EQUIPMENT_KEY]: secondEquipment }, secondEquipment !== undefined);
  const badges = [first && getAnalysisSelectionFilterBadge(first.filter, firstLevel, data => data.rows.length),
    second && getAnalysisSelectionFilterBadge(second.filter, secondLevel, data => data.rows.length)];
  const heldBadge = ({ held, problem }: OpenPanel) => {
    if (problem === 'checking' || problem === 'unconfirmed' || problem === 'checkFailed') return undefined;
    const unread = problem !== null, selection = held[MOTION_EQUIPMENT_KEY]?.selection;
    const count = !unread && selection?.shape === 'set' ? selection.values.length : 0;
    const text = unread ? HW_TIME_WORKSPACE_MESSAGES.heldRejected : HW_TIME_WORKSPACE_MESSAGES.heldPanel;
    return { tone: unread ? 'warning' as const : 'neutral' as const, description: { ko: formatText(text, 'ko', { count }), en: formatText(text, 'en', { count }) } };
  };
  const matrixData = (input: { moduleType?: string | null }) => {
    const required = input.moduleType ? [input.moduleType] : Object.keys(queries);
    return { required, matrices: Object.fromEntries(required.flatMap(id => {
      const data = queries[id]?.response?.data;
      return data ? [[id, data]] : [];
    })) };
  };
  const endpointInput = (panel: 'equipmentDays' | 'boundHistory'): HwTimePanelParams => {
    const input = projectQueryInputs(panelDeclarations[panel], panelContext);
    return { ...(input.moduleType ? { moduleType: input.moduleType } : {}), ...(input.drillModule ? { drillModule: input.drillModule } : {}), ...(input.drillMotion ? { drillMotion: input.drillMotion } : {}) };
  };
  const limitParams = { max: PANEL_INSTANCES_MAX };
  const limitMessage = HW_TIME_WORKSPACE_MESSAGES.panelsFull;
  const limitReason = { ko: formatText(limitMessage, 'ko', limitParams), en: formatText(limitMessage, 'en', limitParams) };
  const currentTitle = barsTitle({ ...props, depth: step, dayBasis: dayPanel !== null });
  const marksFor = (key: string, retainPanel?: () => void): NonNullable<AnalysisChartProps['markSelection']> => {
    const write = (keys: readonly string[], filters: { date?: string | null } = {}) => {
      const dateWrite = 'date' in filters;
      const pageFilters = dateWrite ? { ...filters, [DISTRIBUTION_LINK_KEY]: null } : filters;
      if (keys.length > ANALYSIS_SELECTION_MAX_VALUES) {
        toast(formatText(N.markLimit, lang, { limit: ANALYSIS_SELECTION_MAX_VALUES }), { tone: 'warning' });
        if (dateWrite) setPage(pageFilters);
        return;
      }
      const emptyMark = key === CHART_MARK_KEYS.donut && verdict ? NO_DONUT_MARK : null;
      const value = keys.length ? analysisSelectionParam({ shape: 'set', values: keys }) : emptyMark;
      setPage({ ...pageFilters, [key]: value }, { onWritten: value === null ? retainPanel : undefined });
    };
    const daily = key === CHART_MARK_KEYS.equipmentDays || key === CHART_MARK_KEYS.dayDrill;
    return {
      keys: marks.get(key),
      onChange: write,
      onCellActivate: daily ? (cell, keys) => write(keys, { date: cell.x === date ? null : cell.x }) : undefined,
    };
  };
  const renderEquipmentDays = (markSelection?: AnalysisChartProps['markSelection'], title?: Text) => {
    const input = endpointInput('equipmentDays');
    const display = equipmentDaysDisplay(input, filter);
    if (display.kind !== 'unavailable') return <EquipmentDaysPanel input={input} verdict={verdict} date={date} title={title} markSelection={markSelection}
      revealRow={title ? pageParam('row')?.split(' · ')[0] : undefined}
      exclusions={display.kind === 'filtered' ? display.exclusions : undefined} />;
    return <p role="status" className="text-sm text-text-secondary">{filter.empty ? common('filterNoneSelected') : N.equipmentDaysUnavailable[lang]}</p>;
  };
  const selectionNote = (reason: NoticeReason) => <SelectionNotice
    reason={reason} link={motionLink} equipment={!!equipment} requestedRange={!!brushRange} />;
  /** Goes to a page and then runs `arrived`, also when the address already holds every value: that writes no history step. */
  const goTo = (patch: Record<string, string | string[] | null>, arrived: () => void) => {
    const held = Object.entries(patch).every(([key, value]) => {
      const now = pageParams(key);
      const next = value === null ? [] : [value].flat();
      return now.length === next.length && next.every((item, index) => item === now[index]);
    });
    if (held) arrived();
    else setPage(patch, { onWritten: arrived });
  };
  const askForRuns = (path: MotionDrillPath, basis: string | null) => setRunsRequest({ screen: runsScreenId(context, path, basis) });
  const openRuns = () => goTo({ [TABLE_VIEW_KEY]: TABLE_VIEW_RUNS }, () => askForRuns(shownPath, pageParam(MOTION_BASIS_KEY)));
  const openOwnRows = () => setPage({ [TABLE_VIEW_KEY]: null }, { onWritten: () => {
    // A table shows its own rows without a choice.
    setOwnRowsOpen(tables.length === 0);
    panels.show(primaryTable ?? firstTable?.slot ?? runTableSlot, { focus: true, restoreHidden: true, exitMaximize: true });
  } });
  const openPoint: BarsProps['onOpenPoint'] = ({ equipmentId, params }, view, sourceRow) => {
    const { moduleType, drillMotion, drillModule } = params;
    const drillChanged = moduleType !== typeId || drillMotion !== motionId || drillModule !== moduleId;
    const sameTarget = resolved?.type.id === moduleType && resolved.motionId === drillMotion && resolved.moduleId === drillModule;
    const dropsRange = !!brushValue && !sameTarget;
    const basis = moduleType === typeId && drillMotion === motionId ? pageParam(MOTION_BASIS_KEY) : null;
    goTo({ ...params, [MOTION_BASIS_KEY]: basis,
      ...(drillChanged ? { row: sourceRow } : {}), focus: null, trend: null, [TREND_RANGE_OUTPUT.key]: sameTarget ? brushValue : null,
      [MOTION_EQUIPMENT_KEY]: [equipmentId], [TABLE_VIEW_KEY]: view === 'runs' ? TABLE_VIEW_RUNS : null,
    }, () => {
      if (dropsRange) reportRangeDrop();
      if (view === 'runs') askForRuns({ type: moduleType, motion: drillMotion, module: drillModule }, basis);
    });
  };
  const barInputs = { queries, typeId, motionId, moduleId, filter, values: props.values, onOpenTrend, drillOptions, onCompareEquipment: compareEquipment, onOpenPoint: openPoint };
  const runSource = () => motionLink && <RunSourceTable link={motionLink} query={motionQuery} params={selectedParams} onBack={openOwnRows} />;
  const showsRuns = ({ slot }: OpenPanel) => showingRuns && slot === primaryTable;
  const targetMatrix = resolved ? queries[resolved.type.id] : typeId ? queries[typeId] : undefined;
  const populationMatrices = targetMatrix ? [targetMatrix] : Object.values(queries);
  const equipmentMissing = equipment !== undefined && populationMatrices.length > 0
    && populationMatrices.every(query => !query.showingPrevious && query.status === 'done' && isConclusivePopulation(query.response))
    && equipment.some(id => !populationMatrices.some(query => {
      const matrix = query.response?.data;
      return resolved ? matrix?.cells.some(cell => cell.equipmentId === id && cell.moduleId === resolved.moduleId
        && cell.motions[resolved.motionId]?.value != null) : matrix?.equipment.includes(id);
    }));
  const color = sourceResponse?.data?.motions.find(motion => motion.id === motionId)?.color ?? HW_TIME_MOTION_COLORS[0];
  const titles = HW_TIME_RANGE_MESSAGES;
  const answerQuery = (inputs?: readonly PanelInstanceInput[]) => inputs && equipment ? detachedQuery : motionQuery;
  const motionAnswer = (id: MotionAnswerId): WorkspaceRole => ({
    ...MOTION_ANSWER_PANELS[id], icon: ChartNoAxesCombined, height: 390, placement: { row: 'motion-answers' }, onOpenSettings: undefined,
    render: () => {
      const inputs = id === 'motion-distribution' ? distributionInputs : undefined;
      return <NoticedBody notice={inputs && selectionNote('detached')}>
        <MotionAnswer id={id} link={motionLink} inputs={inputs} query={answerQuery(inputs)} color={color} focus={focus} onOpen={openEquipment} />
      </NoticedBody>;
    },
  });
  const stepPanelHeight = linkedTableStack ? RAW_TABLE_STACK_HEIGHTS.step : 640;
  /** The body of a catalog panel. Without `open` it is the read-only preview of «패널 추가». */
  const renderCatalogPanel = (item: CatalogItem, open?: OpenPanel) => {
    const panel = item.id;
    const name = open ? nameOf(open) : panel;
    // Only a shared highlight opened it: it stays when that highlight is cleared.
    const markOnly = open?.by === 'address' && !open.pin?.pinned && open.item === null;
    const retainPanel = markOnly ? () => panels.retain(open.slot) : undefined;
    const markKey = open?.index === 0 ? catalogMarkKey(panel) : undefined;
    const markSelection = markKey ? marksFor(markKey, retainPanel) : undefined;
    if (item.requirement) {
      const fact = unavailableHierarchyInput(item.requirement.next, filter.moduleType, motionId, moduleId);
      return fact ? <PanelNotice title={tx(fact)} /> : <PanelSelectionNotice
        next={item.requirement.next} alternateTrend={item.requirement.alternateTrend && (panel === 'trend' || panel === 'scatter' || panel === 'distribution')} choose={chooseInput} />;
    }
    switch (panel) {
      case 'distribution': {
        const distributionTarget = panelRunTarget('scatter', projectQueryInputs(panelDeclarations.distribution, panelContext));
        return <SelectionDistribution link={distributionTarget === target ? motionLink : undefined} inputs={distributionInputs}
          equipment={!!equipment} color={color} query={answerQuery(distributionInputs)}
          onOpen={openEquipment} fallback={<NoticedBody notice={(!motionLink || distributionTarget !== target) && selectionNote('conditions')}>
            <DistributionPanel input={panelContext} filter={filter} choose={chooseInput} />
          </NoticedBody>} />;
      }
      case 'heatmap': {
        const input = projectQueryInputs(panelDeclarations.heatmap, panelContext);
        const display = projectDisplayInputs(panelDeclarations.heatmap, panelContext);
        const query = input.moduleType ? queries[input.moduleType] : undefined;
        return input.moduleType && query ? <Heatmap query={query} filter={filter} typeId={input.moduleType} motionId={display.drillMotion} verdict={display.verdict} markSelection={markSelection} />
          : <PanelNotice title={tx(P.noTypeData)} />;
      }
      case 'trend': {
        const display = projectDisplayInputs(panelDeclarations.trend, panelContext);
        return trendTarget ? <RunQueryPanel
          kind={panel} target={trendTarget} filter={filter} date={display.date}
          trendSlot={open && name} equipmentSelectionInstanceId={step === 4 && open ? name : undefined}
          sharedTrendQuery={resolved && name === trendSlot ? trendQuery : undefined}
          defaultOverlay={linked} selectionNotice={open && selectionNote('trend')}
          motionLink={name === trendSlot ? motionLink : undefined} /> : <PanelNotice title={tx(P.noTarget)} />;
      }
      case 'scatter': {
        const input = projectQueryInputs(panelDeclarations.scatter, panelContext);
        const target = panelRunTarget(panel, input);
        return target ? <RunQueryPanel kind={panel} target={target} filter={filter} verdict={input.verdict} date={input.date} markSelection={markSelection} /> : <PanelNotice title={tx(P.noTarget)} />;
      }
      case 'motionTable': {
        const input = projectQueryInputs(panelDeclarations.motionTable, panelContext);
        return input.drillModule ? <MotionTablePanel moduleId={input.drillModule} filter={filter} onMotion={changeMotion} /> : <PanelSelectionNotice next="module" choose={chooseInput} />;
      }
      case 'moduleMotions': {
        const input = projectQueryInputs(panelDeclarations.moduleMotions, panelContext);
        const display = projectDisplayInputs(panelDeclarations.moduleMotions, panelContext);
        if (!open) return <Bars {...barInputs} typeId={input.moduleType} moduleId={display.drillModule} depth={4} allMotions />;
        return <SelectionSourceBars {...barInputs} typeId={input.moduleType} moduleId={display.drillModule} depth={4} allMotions
          markTarget={frameTarget(name)} retainMarkedPanel={retainPanel} instanceId={sourceSlot === name ? sourceId : undefined} />;
      }
      case 'table': {
        const local = !open || open.index === 1;
        if (open && holdsSelection(open.instance)) return <HeldWorkspaceTable inputs={open.reads ?? open.instance.inputs} unread={open.problem !== null} local={local} source={tableSource} onDrill={drillFromTable} />;
        const selection = open ? followingTables.find(({ slot }) => slot === open.slot)?.selection : tableSelection(readTableSelection(), tableSource);
        return selection ? <WorkspaceTable selection={selection} local={local} onDrill={drillFromTable} /> : <PanelNotice title={tx(P.noPanelInput)} />;
      }
      case 'donut': {
        const data = matrixData(projectQueryInputs(panelDeclarations.donut, panelContext));
        return matricesView(queries, data.required, <VerdictDonut matrices={data.matrices} filter={filter} verdict={verdict}
          markSelection={markSelection} onVerdictChange={markKey
            ? next => setPage({ verdict: next, [markKey]: null, [DISTRIBUTION_LINK_KEY]: null }, { onWritten: retainPanel }) : undefined} />);
      }
      case 'pareto': {
        const data = matrixData(projectQueryInputs(panelDeclarations.pareto, panelContext));
        return matricesView(queries, data.required, <ParetoPanel matrices={data.matrices} filter={filter} markSelection={markSelection} />);
      }
      case 'equipmentDays': return renderEquipmentDays(markSelection);
      case 'boundHistory': return <BoundHistoryPanel input={endpointInput(panel)} />;
    }
  };
  const hierarchy: WorkspaceRole = {
    icon: ListTree, title: S.tree, minWidth: 200, height: stepPanelHeight, preserveStackRowHeight: true,
    render: () => <NoticedBody notice={selectionNote('hierarchy')}><Hierarchy filter={filter} currentId={currentId} onDrill={onDrill} root={hierarchyRoot} /></NoticedBody>,
  };
  const previousStep = (step - 1) as Step;
  const previous: WorkspaceRole = {
    icon: History, title: linked ? titles.previousStep : barsTitle({ ...props, depth: previousStep, previous: true }), minWidth: 200, height: stepPanelHeight,
    preserveStackRowHeight: true,
    // Opening the previous step takes 34% of the current chart and leaves the hierarchy's width alone.
    placement: { before: 'current', share: 34 },
    render: () => <NoticedBody notice={selectionNote('summary')}><Bars {...barInputs} depth={previousStep} previous /></NoticedBody>,
  };
  const current: WorkspaceRole = {
    icon: ChartBar, title: linked ? titles.currentStep : currentTitle, minWidth: 320, height: stepPanelHeight, preserveStackRowHeight: true,
    declarationId: step === 4 && panels.selection.stored ? sourcePanelId : undefined,
    selectionSourceId: currentHostsSelection ? sourcePanelId : undefined,
    render: () => <NoticedBody notice={selectionNote(dayPanel ? 'conditions' : 'summary')}>{dayPanel
      ? renderEquipmentDays(marksFor(CHART_MARK_KEYS.dayDrill), currentTitle)
      : <SelectionSourceBars {...barInputs} depth={step} instanceId={currentHostsSelection ? sourceId : undefined} />}</NoticedBody>,
  };
  const runSourceTable = conditional({
    title: S.table, placement: RAW_TABLE_ROW, preserveStackRowHeight: true, minWidth: 200, height: RAW_TABLE_STACK_HEIGHTS.table,
    onRemove: endRuns, onOpenSettings: undefined,
    render: () => showingRuns ? runSource() : <NoticedBody notice={selectionNote('sourceRange')}>
      <WorkspaceTable selection={tableSelection(readTableSelection(), tableSource)} local={tables.length > 0} onDrill={drillFromTable} />
    </NoticedBody>,
  }, temporaryTable);
  const noticeReason = (item: CatalogItem, open: OpenPanel): NoticeReason | undefined => {
    switch (item.id) {
      case 'table': {
        if (holdsSelection(open.instance)) return 'held';
        const selection = followingTables.find(({ slot }) => slot === open.slot)?.selection;
        return selection && filteredEquipment(selection) ? 'sourceRange' : 'conditions';
      }
      case 'distribution': return item.requirement && 'conditions';
      // A trend with a target puts the reason on its last line (`RunQueryPanel`).
      case 'trend': return trendTarget && !item.requirement ? undefined : 'trend';
      case 'scatter': return 'scatter';
      case 'boundHistory': return 'history';
      case 'equipmentDays': return 'conditions';
      case 'heatmap': case 'moduleMotions': case 'motionTable': case 'donut': case 'pareto': return 'summary';
    }
  };
  const noticed = (item: CatalogItem, open: OpenPanel, body: ReactNode) => {
    const reason = noticeReason(item, open);
    return reason ? <NoticedBody notice={selectionNote(reason)}>{body}</NoticedBody> : body;
  };
  const holdDrop = (slot: string): WorkspaceRole['analysisSelectionDrop'] => ({
    reason: ({ key, dimension, selection }) => {
      const other = key !== equipmentOutput.key || dimension !== equipmentOutput.dimension;
      const refused = other ? 'value' : panels.refused.hold(slot, { [key]: selection });
      if (!refused) return;
      if (refused === 'instances') return limitReason;
      const message = HW_TIME_WORKSPACE_MESSAGES[refused === 'value' ? 'heldEquipmentOnly' : refused === 'inputs' ? 'heldInputsFull' : 'heldConfigurationInvalid'];
      const params = { max: PANEL_INSTANCE_INPUTS_MAX };
      return { ko: formatText(message, 'ko', params), en: formatText(message, 'en', params) };
    },
    onDrop: ({ key, selection }) => panels.hold(slot, { [key]: selection }),
  });
  /** A panel of the catalog while it is open. One with a problem keeps its title and badge, and `reason` draws it (Q11). */
  const catalogBody = (item: CatalogItem, open: OpenPanel): WorkspaceRole => {
    // A third table is kept as it was saved, without a place of its own.
    if (open.problem === 'overflow') return { title: item.title, float: false, collapse: false, render: () => null };
    const { slot } = open;
    const isTable = item.id === 'table';
    const held = isTable && holdsSelection(open.instance);
    // A held table is named apart from the following one; two of one mode are numbered (R C5).
    const both = (message: Text, text: Text): Text => ({ ko: formatText(message, 'ko', { panel: text.ko }), en: formatText(message, 'en', { panel: text.en }) });
    const base = held ? both(HW_TIME_WORKSPACE_MESSAGES.heldTitle, item.title) : item.title;
    const trendRow = slot === DEFAULT_TREND_SLOT ? TREND_ROW : 'below';
    const placement = isTable ? RAW_TABLE_ROW : step === 4 && item.id === 'trend' ? trendRow : undefined;
    let height = 360;
    if (isTable) height = RAW_TABLE_STACK_HEIGHTS.table;
    if (linkedTableStack && nameOf(open) === trendSlot) height = RAW_TABLE_STACK_HEIGHTS.trend;
    return { declarationId: item.id, icon: ChartNoAxesCombined, title: isTable && numberedTable === slot ? both(HW_TIME_WORKSPACE_MESSAGES.secondTitle, base) : base,
      placement, preserveStackRowHeight: placement && true, height, minWidth: 200,
      badge: showsRuns(open) ? undefined : held ? heldBadge(open) : badges[followingTables.findIndex(table => table.slot === slot)],
      analysisSelectionDrop: isTable ? holdDrop(slot) : undefined,
      render: () => drawCatalogPanel(item, open) };
  };
  const drawCatalogPanel = (item: CatalogItem, open: OpenPanel) => showsRuns(open) ? runSource() : noticed(item, open, renderCatalogPanel(item, open));
  const inConditions = (body: ReactNode) => <NoticedBody notice={selectionNote('conditions')}>{body}</NoticedBody>;
  const itemOf = (open: OpenPanel | undefined) => catalog.find(({ id }) => id === open?.panel);

  const addItems = catalog.filter(({ id }) => !linked || (id !== 'trend' && id !== 'distribution')).map(item => {
    const fact = item.requirement && unavailableHierarchyInput(item.requirement.next, filter.moduleType, motionId, moduleId);
    return fact ? { ...item, disabledReason: fact, shortDisabledReason: fact, requirement: undefined } : item;
  });
  // Only its place in the layout: the Module step always has a trend there (`catalogBody`), the earlier steps have none.
  const trendPlace = conditional({ title: panelDeclarations.trend.title, placement: TREND_ROW, render: () => null }, false);
  const freshRoles = <R extends Readonly<Record<string, WorkspaceRole>>>(roles: R) => Object.fromEntries(Object.entries(roles).map(([id, role]) => [id, freshBody(role)])) as R;
  const shared = {
    key: HW_TIME_WORKSPACE_KEY, label: HW_TIME_WORKSPACE_MESSAGES.workspace, mode: stackRawTable ? 'stack' : 'fit',
    panels, away: panels.open.filter(isAway).map(({ slot }) => slot),
    bodies: Object.fromEntries(catalog.map(item => [item.id, (open: OpenPanel) => freshBody(catalogBody(item, open))])) as Record<CatalogId, (open: OpenPanel) => WorkspaceRole>,
    reason: (open: OpenPanel, sentence: string) => {
      if (open.problem === 'checking' || open.problem === 'unconfirmed' || open.problem === 'checkFailed') return undefined;
      const item = itemOf(open);
      if (item && open.problem !== 'overflow') return fresh(drawCatalogPanel(item, open));
      const own = open.problem === 'overflow' ? workspaceText('samePanelMax', { max: SAME_PANEL_MAX }) : open.panel !== null && workspaceText('missingPanel', { id: open.panel });
      return fresh(inConditions(<PanelNotice title={own || sentence} />));
    },
    charts: { height: 360, body: (chart: MadeChartPanel) => fresh(inConditions(
      <ChartPanel chart={chart} matrix={typeId ? queries[typeId] : undefined} drill={{ moduleType: typeId, drillModule: moduleId, drillMotion: motionId }} filter={filter} />)) },
    settings: { subject: settingsQuery },
    explain: { except: Object.keys(MOTION_ANSWER_PANELS), back: (panel: string, onClose: () => void, { panel: open }: { panel?: OpenPanel }) => {
      if (open && showsRuns(open)) return fresh(runSource());
      const item = itemOf(open);
      const back = <RecipeBack id={panel} context={panelContext} primary={!open && !linked} canPin={!!open?.pin} onClose={onClose} />;
      return fresh(open && item ? noticed(item, open, back) : <NoticedBody notice={selectionNote('summary')}>{back}</NoticedBody>);
    } },
    // #3999 (owner decision 2A): these options change every panel, so they sit in the workspace row, folded.
    options: { items: props.options, value: props.values, onChange: props.onChange },
    add: {
      items: addItems, shown: dayPanel ? [dayPanel.id] : [], chartDisabledReason: undefined,
      preview: ({ id }: { id: string }) => { const item = addItems.find(other => other.id === id); return item && fresh(renderCatalogPanel(item)); },
      reasonAction: ({ id }: { id: string }) => {
        const next = addItems.find(item => item.id === id)?.requirement?.next;
        return next && { label: hierarchyChoice[next], onSelect: () => chooseInput(next) };
      },
    },
  } as const;
  // Beside another screen the panels share two groups whatever its width, so the width a drawer takes changes no arrangement. Such a
  // workspace fits its height, and an open raw table would keep one line under a trend with a row of its own.
  const trendInTab = sideBySide && stackRawTable;
  const declaration = linked ? declaredWorkspace({
    ...shared, form: 'motion', primary: 'motion-breakdown',
    roles: freshRoles({
      tree: hierarchy, previous, current,
      'motion-breakdown': motionAnswer('motion-breakdown'), 'motion-distribution': motionAnswer('motion-distribution'), 'motion-equipment': motionAnswer('motion-equipment'),
      'run-source': runSourceTable, [DEFAULT_TREND_SLOT]: trendPlace,
    }),
    layout: preset('step', HW_TIME_WORKSPACE_MESSAGES.defaultLayout, column(
      [60, split(
        [20, tabs('tree', 'previous')],
        [25, tabs('motion-breakdown', 'current')],
        [23, tabs('motion-distribution', '*')],
        [32, tabs('motion-equipment')],
      )],
      [40, tabs(DEFAULT_TREND_SLOT)],
    )),
    // An open equipment detail narrows the workspace, so the answers share two groups whatever its width.
    compact: { below: sideBySide || focus !== null ? Infinity : 0, layout: trendInTab ? split(
      [49, tabs('motion-breakdown', 'motion-distribution', 'tree', DEFAULT_TREND_SLOT)],
      [51, tabs('motion-equipment', 'previous', 'current', '*')],
    ) : column(
      [60, split(
        [49, tabs('motion-breakdown', 'motion-distribution', 'tree')],
        [51, tabs('motion-equipment', 'previous', 'current', '*')],
      )],
      [40, tabs(DEFAULT_TREND_SLOT)],
    ) },
  }) : declaredWorkspace({
    ...shared, form: 'classic', primary: 'current',
    compact: { below: sideBySide ? Infinity : 0, layout: trendInTab ? split([30, tabs('tree')], [70, tabs('current', 'previous', '*', DEFAULT_TREND_SLOT)]) : column(
      [60, split([30, tabs('tree')], [70, tabs('current', 'previous', '*')])],
      [40, tabs(DEFAULT_TREND_SLOT)],
    ) },
    // This step does not have these panels, so the arrangement made where it does waits for them.
    away: [...shared.away, ...Object.keys(MOTION_ANSWER_PANELS), ...(step > 1 ? [] : ['previous']), ...(step < 4 ? [DEFAULT_TREND_SLOT] : [])],
    roles: freshRoles({ tree: hierarchy, previous: conditional(previous, step > 1), current, 'run-source': runSourceTable, [DEFAULT_TREND_SLOT]: trendPlace }),
    // The left hierarchy is about 220px in the approved 1440px desktop capture.
    layout: preset('step', HW_TIME_WORKSPACE_MESSAGES.defaultLayout, column(
      [60, split(
        [20, tabs('tree')],
        [80, split([34, tabs('previous')], [66, tabs('current', '*')])],
      )],
      [40, tabs(DEFAULT_TREND_SLOT)],
    )),
  });
  return <div ref={workspaceRoot} className="flex min-h-0 flex-1 flex-col gap-2">
    {filter.empty && <p role="status" className="text-sm text-text-secondary">{common('filterNoneSelected')}</p>}
    {panels.notice && <StateMessage compact tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />} title={tx(panels.notice)} />}
    <SelectionSummary equipment={selectedEquipment} link={motionLink} query={motionQuery} date={date ?? undefined}
      changedTarget={rangeDropped} missingEquipment={equipmentMissing} clearedEquipment={props.equipmentCleared} requestedRange={!!brushRange} targetExcluded={targetExcluded}
      onOpen={openRuns} onStatusChange={props.onEquipmentStatus} />
    <div className={activeComparison ? 'min-h-0 flex-1 overflow-y-auto has-[[data-workspace-mode=stack]]:max-h-[50dvh]' : 'contents'}>
      <FilterNoticeScope filter={filter}><DeclaredWorkspace {...declaration} /></FilterNoticeScope>
    </div>
    {from && to && activeComparison && fresh(<EquipmentComparisonPanel subjects={comparisons} active={activeComparison} from={from} to={to}
      onSelect={active => setPage({ [COMPARE_ACTIVE_KEY]: active })}
      onClose={() => {
        const index = comparisonIds.indexOf(activeComparison);
        const remaining = comparisonIds.filter(id => id !== activeComparison);
        writeComparison(remaining, remaining[index] ?? remaining.at(-1));
      }} />)}
  </div>;
}
