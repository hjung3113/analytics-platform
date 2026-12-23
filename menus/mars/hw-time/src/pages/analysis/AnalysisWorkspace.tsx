import { createContext, Fragment, memo, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChartBar, ChartNoAxesCombined, History, Inbox, ListTree, TriangleAlert } from 'lucide-react';
import { EQUIPMENT_SELECTION_DIMENSION, isAnswered, panelOutputRef, readChartPanel, PANEL_INSTANCE_INPUTS_MAX, PANEL_INSTANCES_MAX, type MenuViewPanels, type PanelDeclaration, type PanelInstance, type PanelInstanceInput } from '@ap/contracts';
import { ANALYSIS_SELECTION_MAX_VALUES, analysisSelectionParam, holdsSelection, namesInstance, AnalysisSelectionInstances, formatText, HeldAnalysisSelections, parseAnalysisSelection, useAnalysisSelectionInputs, useDrill, useAnalysisSelectionOutput, useAnalysisSelectionReader, useI18n, useMenuQuery, useMessages, usePageParam, usePlatformSelector, useQueryContext, useSavedViewOpened, type DrillNavigationOptions, type DrillTrailStep, type MenuQueryState, type MenuPlatform, type Text } from '@ap/kernel';
import {
  AnalysisChart, AnalysisChartFrame, DrillLayout, LegendTree, LoadingBlock, PageKeyWarning, PanelAddMenu, PanelOptions, PanelSettingsDrawer, type PanelSettingsSection, PanelWorkspace, QueryView, StateMessage,
  column, conditional, getAnalysisSelectionFilterBadge, panelSlots, preset, resolveAnalysisSelectionFilter, split, tabs, usePanelOptions, usePinnedPanels, useWorkspacePanels, workspace, type AnalysisChartFrameProps, type AnalysisChartProps, type ChartPoint, type ChartPointAction, type LegendTreeNode, type NextAnalysisRows, type OpenPanel, type PanelOption, type PanelOptionValues, type PanelWorkspaceProps, type WorkspaceAddedRole, type WorkspacePanels, type WorkspacePlacement, type WorkspaceRole,
} from '@ap/components';
import { Button } from '@ap/ui';
import { HW_TIME_MOTION_COLORS, HW_TIME_EQUIPMENT_ID_PATTERN, HW_TIME_MAX_ROWS, HW_TIME_UNIT, MOTION_EQUIPMENT_KEY, hwTime, hwTimeOverview, validPanelDate, verdictCodec, type HtmStatus, type HwTimeMatrix, type HwTimeMatrixParams, type HwTimePanelParams, type HwTimeTableParams, type HwTimeTableRow } from '../../endpoints';
import { HW_TIME_EQUIPMENT_COMPARISON_MESSAGES, HW_TIME_MESSAGES, HW_TIME_NEW_PANEL_MESSAGES as N, HW_TIME_OVERVIEW_MESSAGES, HW_TIME_PANEL_MESSAGES as P, HW_TIME_RANGE_MESSAGES, HW_TIME_STEPPED_MESSAGES as S, HW_TIME_WORKSPACE_MESSAGES } from '../../messages';
import { TREND_RANGE_OUTPUT } from '../../panels';
import { formatSeconds } from '../../shared/format';
import { useHwTimeLevel } from '../../shared/data';
import { htmEmphasisStatus, htmGroupStatusView, htmStatusView } from '../../shared/htm';
import { DAY_BASIS_ID, HW_TIME_DRILL, MOTION_BASIS_KEY } from '../../shared/historySummary';
import { CHART_MARK_KEYS, FRAME_MARK_KEY } from '../../shared/chartMarkKeys';
import { frameMarksOverLimit, frameMarkTarget, frameTarget, isTrendFrameForSlot, useFrameMarks } from '../../shared/useFrameMarks';
import { equipmentDaysDisplay, useHwTimeFilterKeys, type HwTimeFilter } from '../../shared/useHwTimeFilter';
import { HwTimeFilterContext } from '../../shared/HwTimeFilterContext';
import { isHierarchyId, isHwTimeHierarchy, modulesForMotion, NO_TYPES, resolveTrendTarget, typeForTrend } from '../../shared/hierarchy';
import { useHwTimeDrillRules } from '../../shared/useHwTimeDrillRules';
import { COMPARE_ACTIVE_KEY, COMPARE_SOURCE_KEY, comparisonSubjectId, DISTRIBUTION_DETACHED, DISTRIBUTION_LINK_KEY, readComparisonTarget, type EquipmentComparisonTarget } from '../../shared/workbenchAddress';
import RawTablePanel, { useRawTableColumns } from '../table/RawTablePanel';
import { TableRowDetailDrawer, type TableRowDetail } from '../table/TableRowDetailDrawer';
import { drillParams, levelOf, levelRowsOf } from '../table/tableData';
import { MotionTablePanel, RunQueryPanel } from './AdditionalPanels';
import { EmptyPanelNotice, FilterNoticeScope, FilteredPanelNotice, PanelNotice, PanelSelectionNotice, filterExclusion } from './PanelNotice';
import { DistributionPanel } from './DistributionPanel';
import { EquipmentComparisonPanel, type EquipmentComparisonTab } from './EquipmentComparisonPanel';
import { MOTION_ANSWER_PANELS, MotionAnswer, type MotionAnswerId, type MotionDaysQuery } from './MotionRangePanels';
import { NoticedBody, SelectionNotice, SelectionSummary, type NoticeReason } from './SelectionSummary';
import { RunSourceTable } from './RunSourceTable';
import { createMotionRangeSelection, motionRangeDrillPatch, useMotionRangeSelection, useTrendRangeDates, type MotionDrillPath, type MotionRangeLink } from './motionRangeSelection';
import { HW_TIME_FILTER_KEYS } from '../../shared/useHwTimeFilter';
import { useStableCallback } from '../../shared/useStableCallback';
import { BoundHistoryPanel, EquipmentDaysPanel, ParetoPanel, VerdictDonut } from './NewPanels';
import { heatmapValues, hiddenMatrixPopulation, VERDICT_CATEGORIES, verdictEmphasis } from './newPanelData';
import { CATALOG_IDS, DEFAULT_TREND_SLOT, HW_TIME_WORKSPACE_KEY, chartRows, panelCatalog, projectBarData, rowLabel, stepOf, workspaceOptions, type CatalogId, type Step, hierarchyChoice, pointMotions, unavailableHierarchyInput, type HierarchyInput } from './stepped';
import { panelDeclarations, panelRunTarget, projectDisplayInputs, projectQueryInputs, workspacePanelContext } from './panelDeclaration';

import { RecipePanel } from './RecipeFace';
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
// Body heights in the picked layout. The workspace adds the tab strip to each row.
const RAW_TABLE_STACK_HEIGHTS = { step: 405, trend: 255, table: 530 };
const sourceRowId = (row: HwTimeTableRow) => row.id;

function SelectionDistribution({ link, query, equipment, color, onOpen, fallback }: {
  link?: MotionRangeLink;
  query: MotionDaysQuery;
  equipment: boolean;
  color: Parameters<typeof MotionAnswer>[0]['color'];
  onOpen: (id: string) => void;
  fallback: ReactNode;
}) {
  const { range } = useMotionRangeSelection(link);
  if (!link || (!equipment && !range && !link.brush)) return fallback;
  return <NoticedBody notice={!link.distributionLinked && <SelectionNotice reason="detached" link={link} equipment={equipment} requestedRange={!!link.brush} />}>
    <MotionAnswer id="motion-distribution" link={link.distributionLinked ? link : undefined}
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
  const setPage = usePlatformSelector(platform => platform.setPage);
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
    if (checks.motions.length === type.motions.length) return true;
    return checks.motions.length === 0 ? false : 'mixed';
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
      onVisibleChange={() => setPage({ module: null, motion: null }, { replace: true })}
      drillOnName canDrill={() => true} expanded={expansion.ids} onExpandedChange={ids => setExpansion({ currentId, ids })}
      currentId={currentId} currentLabel={m('current')} hint={m('treeHint')} onDrill={onDrill} /></div>
    {filter.unusable.length > 0 && <p className="t-caption text-text-secondary">{shared('filterUnusable')}: {filter.unusable.join(', ')}</p>}
    <p className="t-caption text-text-secondary">{m('recipe')}</p>
  </div>;
}

type BarsProps = {
  depth: Step; queries: MatrixQueries; typeId: string | null; motionId: string | null; moduleId: string | null; filter: HwTimeFilter;
  values: PanelOptionValues;
  onOpenTrend: (target: string, row: string) => void;
  onDrill: (id: string, row?: string) => void;
  drillOptions: (id: string) => DrillNavigationOptions;
  onCompareEquipment?: (mark: EquipmentComparisonTarget) => void;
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
function BarsContent({ queries, depth, typeId, motionId, moduleId, filter, values, onOpenTrend, onDrill, drillOptions, onCompareEquipment, previous = false, allMotions = false, analysisSelectionOutput, preservePublishedSelection, highlightedValues, markTarget, retainMarkedPanel }: BarsProps) {
  const setPage = usePlatformSelector(platform => platform.setPage);
  const matrices = useMatrices(queries);
  const row = usePageParam('row');
  const verdict = verdictCodec.decode(usePageParam('verdict') ?? '');
  const revealTrend = useStableCallback(onOpenTrend);
  const drillTo = useStableCallback(onDrill);
  const compareEquipment = useStableCallback((mark: EquipmentComparisonTarget) => onCompareEquipment?.(mark));
  const write = useStableCallback(setPage);
  const markSelection = useFrameMarks(markTarget ?? frameTarget(previous ? 'previous' : 'current'), retainMarkedPanel);
  return <BarsChart depth={depth} typeId={typeId} motionId={motionId} moduleId={moduleId} filter={filter} values={values} onOpenTrend={revealTrend} onDrill={drillTo} drillOptions={drillOptions} onCompareEquipment={onCompareEquipment ? compareEquipment : undefined} setPage={write}
    previous={previous} allMotions={allMotions} analysisSelectionOutput={analysisSelectionOutput} preservePublishedSelection={preservePublishedSelection} highlightedValues={highlightedValues} matrices={matrices} row={row} verdict={verdict} markSelection={markSelection} />;
}

const BarsChart = memo(function BarsChart({ depth, matrices, typeId, motionId, moduleId, filter, values, onOpenTrend: revealTrend, onDrill, drillOptions, onCompareEquipment, previous = false, allMotions = false, analysisSelectionOutput, preservePublishedSelection, highlightedValues, row, verdict, setPage, markSelection }: BarsChartProps) {
  const m = useMessages(S);
  const overview = useMessages(HW_TIME_OVERVIEW_MESSAGES);
  const compare = useMessages(HW_TIME_EQUIPMENT_COMPARISON_MESSAGES);
  const { lang } = useI18n();
  const data = typeId ? matrices[typeId] : undefined;
  const moduleType = filter.types.find(type => type.id === typeId);
  const legend = depth < 3 || allMotions;
  const [hiddenSeriesIds, setHiddenSeriesIds] = useState<ReadonlySet<string>>(() => new Set());
  const shaped = chartRows({ depth, matrices, typeOrder: filter.types.map(type => type.id), typeId, moduleType, motionId, moduleId, selection: filter.selectionFor, values, lang, allMotions, hiddenSeriesIds: legend ? hiddenSeriesIds : undefined });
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
  const drill = (point: ChartPoint) => {
    const value = drillValue(point);
    if (!drillLevel || value === undefined) return;
    onDrill(drillId(value), point.x);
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
  const selected = row;
  const hasObservation = selected !== null && (depth === 1 || data?.cells.some(cell => depth === 4
    ? cell.moduleId === moduleId && cell.equipmentId === selected
    : rowLabel(cell.equipmentId, cell.moduleId) === selected));
  const activeCategory = hasObservation && shaped.series.some(series => series.points.some(([x]) => x === selected)) ? selected : null;
  const canCompareEquipment = onCompareEquipment !== undefined && depth > 1;
  const comparisonMark = ({ x, seriesId, value }: ChartPoint): EquipmentComparisonTarget | undefined => {
    if (!canCompareEquipment || !typeId || value === null || !Number.isFinite(value)) return;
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
    return series && point ? comparisonMark({ x: category, seriesId: series.id, value: point[1] }) : undefined;
  };
  const pointActions = (point: ChartPoint) => {
    const actions: ChartPointAction[] = [];
    const value = drillValue(point);
    if (drillLevel && value !== undefined) actions.push({ id: 'drill', label: m('drillTo', { value }), onSelect: drill });
    if (depth > 1) actions.push({ id: 'trend', label: m('openTrend'), onSelect: openTrend });
    const source = comparisonMark(point);
    if (source) actions.push({ id: 'equipment-comparison', label: compare('action'), onSelect: () => onCompareEquipment?.(source), keepsFocus: true });
    return actions;
  };
  let chartId = previous ? 'hw-previous' : 'hw-current';
  if (allMotions) chartId = 'hw-module-motions';
  const scaleText = depth === 1 ? m('scaleTypes', { equipment: String(shaped.equipmentCount), types: String(filter.types.length) })
    : m('scale', { equipment: String(shaped.equipmentCount), modules: String(shaped.moduleCount) });
  const nextAnalysisPointDrill = drillLevel ? { level: drillLevel, value: drillValue, options: (value: string) => drillOptions(drillId(value)) } : undefined;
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

function readTrendBrush(pageParams: MenuPlatform['pageParams']) {
  const brush = parseAnalysisSelection('range', pageParams(TREND_RANGE_OUTPUT.key));
  return brush?.shape === 'range' ? brush : null;
}

export function AnalysisWorkspace() {
  const { invalid: invalidDrill } = useDrill();
  const syntaxFilter = useHwTimeFilterKeys();
  const { t, lang } = useI18n();
  const m = useMessages(S);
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
  const catalog = useMemo(() => panelCatalog({ step, typeId, motionId, moduleId, trend }), [step, typeId, motionId, moduleId, trend]);
  // A rejected mapping draft in the settings drawer (#2762 ③); the drawer clears it when accepted, discarded or closed.
  const [saveBlocked, setSaveBlocked] = useState<Text>();
  const panels = useWorkspacePanels(PANELS, {
    depth: step, saveBlocked, status: Object.fromEntries(catalog.map(({ id, requirement }) => [id, requirement ? 'denied' as const : 'ready' as const])),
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
    { key: 'focus', label: HW_TIME_MESSAGES.tablePageOpenRow, valid: raw => HW_TIME_EQUIPMENT_ID_PATTERN.test(raw) },
    { key: 'verdict', label: N.verdict, valid: raw => verdictCodec.decode(raw) !== null },
    { key: 'date', label: N.date, valid: raw => validPanelDate(raw, context.from, context.to) },
    { key: 'trend', label: S.trend, valid: raw => {
      const parts = raw.split('/');
      return parts.length === 2 && parts.every(isHierarchyId);
    } },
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
  if (syntaxFilter.invalid) return <PageKeyWarning sentences={syntaxFilter.invalid} onRecover={syntaxFilter.recover} />;
  if (keys.invalid) {
    const sentences = keys.sentences.map((sentence, index) => selectionRejected && keys.badKeys[index] === MOTION_EQUIPMENT_KEY
      ? m('selectionInvalid', { limit: ANALYSIS_SELECTION_MAX_VALUES }) : sentence);
    return <PageKeyWarning sentences={sentences} onRecover={keys.recover} />;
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
    if (reply?.outcome === 'ok' && types) return <>{markNotice}{warning}<StateMessage icon={<Inbox className="size-4" aria-hidden />} title={t('stateEmpty')} body={guidance} />{missingDetail}</>;
    const query = reply?.outcome === 'ok' ? { ...hierarchy, response: { ...reply, outcome: 'error' as const, data: null,
      message: 'contract_violation: invalid HW Time hierarchy' } } : hierarchy;
    return <>{markNotice}{warning}<QueryView fill query={query} emptyAction={<p>{guidance}</p>}>{() => null}</QueryView>{missingDetail}</>;
  }
  if (warning) return <>{markNotice}{warning}</>;
  const typeIds = types.map(type => type.id);
  const firstType = typeIds[0];
  const required = step <= 2 ? typeIds : typeId === null ? [] : [typeId];
  // Validate applicability before enabling any additional matrix request for a restored tab.
  const comparisonTargets = [...new Set(pageParams(COMPARE_SOURCE_KEY))].flatMap(raw => {
    const target = readComparisonTarget(raw);
    if (!target) return [];
    const { moduleType, drillModule, drillMotion } = target.params;
    return filter.selectionFor(moduleType).motionsByModule.get(drillModule)?.includes(drillMotion) ? [target] : [];
  });
  const requiredMatrices = [...new Set([...required, ...comparisonTargets.map(target => target.params.moduleType)])];
  const stepOptions = (trail: readonly DrillTrailStep[]): DrillNavigationOptions => {
    const next = { type: trail[0]?.value ?? null, motion: trail[1]?.value ?? null, module: trail[2]?.value ?? null };
    if (mounted.current?.owner === workspaceOwner) return mounted.current.options(next);
    // Without a mounted workspace, only the address can supply a range.
    const target = workspaceTrendTarget({ step, typeId, motionId, moduleId, trend });
    const { page } = motionRangeDrillPatch(filter.types, next, { type: typeId, motion: motionId, module: moduleId,
      target, brush: readTrendBrush(pageParams) ? pageParam(TREND_RANGE_OUTPUT.key) : null });
    return { page };
  };
  return <HwTimeFilterContext value={filter}><AnalysisSelectionInstances instances={panels.selection.instances} publishers={panels.selection.publishers}>
    {markNotice}
    <DrillLayout fill stepOptions={stepOptions}>
      {!invalidDrill && firstType !== undefined && <DetailOpenContext value={detailOpened}>
        <MatrixSource type={firstType} types={typeIds} required={requiredMatrices}>{queries => <Workspace {...{ workspaceOwner, step, queries, filter, typeId, motionId, moduleId, options, trend, panels, setSaveBlocked, catalog, dayPanel, marks, comparisonTargets, register }} values={state.values} onChange={state.setValue} />}</MatrixSource>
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
  unread = false, inputs = [], urlUse,
}: { unread?: boolean; inputs?: readonly PanelInstanceInput[]; urlUse?: PanelInstanceInput['use'] } = {}) {
  const { applied, rejectedHeld, requestedFilters, unavailableSources } = read;
  const input = inputs.find(input => input.key === MOTION_EQUIPMENT_KEY);
  const failedHold = unread || rejectedHeld.includes(MOTION_EQUIPMENT_KEY);
  const failedSource = unavailableSources.includes(MOTION_EQUIPMENT_KEY)
    || inputs.some(input => input.mode === 'follow' && input.key !== MOTION_EQUIPMENT_KEY);
  const holdProblem = failedHold ? 'heldRejected' : undefined;
  const problem = failedSource ? 'followUnavailable' : holdProblem;
  const blocked = failedSource || (failedHold && input?.use !== 'highlight');
  const received = applied.filter(input => input.key === MOTION_EQUIPMENT_KEY);
  const appliedFilter = received.find(input => (urlUse ?? input.use) === 'filter');
  const filter = resolveAnalysisSelectionFilter({
    requested: urlUse !== 'highlight' && requestedFilters.includes(MOTION_EQUIPMENT_KEY),
    applied: appliedFilter?.selection,
    source,
  });
  const highlighted = received.find(input => (urlUse ?? input.use) === 'highlight')?.selection;
  return { problem, blocked, filter, highlightedRowIds: highlighted?.shape === 'set' ? highlighted.values : undefined } as const;
}

const filteredEquipment = ({ filter, blocked }: ReturnType<typeof tableSelection>) =>
  !blocked && filter.kind === 'filtered' && filter.selection.shape === 'set' ? filter.selection.values : undefined;

function WorkspaceTable({ selection, local, onDrill }: { selection: ReturnType<typeof tableSelection>; local: boolean; onDrill: BarsProps['onDrill'] }) {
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
  onDrill: BarsProps['onDrill'];
}) {
  const read = useAnalysisSelectionReader(panelDeclarations.table.id)(inputs);
  return <WorkspaceTable selection={tableSelection(read, source, { unread, inputs })} local={local} onDrill={onDrill} />;
}

const equipmentOutput = { key: MOTION_EQUIPMENT_KEY, dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' } as const;

function HeldTablePanel({ open, ...table }: {
  open: OpenPanel;
  source: TableSelectionSource;
  local: boolean;
  onDrill: BarsProps['onDrill'];
}) {
  return <HeldAnalysisSelections held={open.held}><HeldWorkspaceTable {...table} inputs={open.instance.inputs} unread={open.problem !== null} /></HeldAnalysisSelections>;
}

const declarationOf = (id: string): PanelDeclaration | undefined => Object.hasOwn(panelDeclarations, id) ? panelDeclarations[id as CatalogId] : undefined;

/** The panel with every output its declaration offers, so a saved panel names what others can read. */
function withDeclaredOutputs(instance: PanelInstance, declaration: PanelDeclaration | undefined): PanelInstance {
  const outputs = declaration?.outputs.flatMap(({ key, selection }) =>
    selection && !instance.outputs.some(output => output.key === key) ? [{ key, dimension: selection.dimension, shape: selection.shape }] : []);
  return outputs?.length ? { ...instance, outputs: [...instance.outputs, ...outputs] } : instance;
}

/**
 * The raw table slots in order (#2862 ②): the first two open, a saved view may hold more (R C13); two share a row of their own. Titles,
 * layout and «새 패널» read this one state (R C14).
 */
function rawTables(panels: readonly DrawnPanel[]) {
  const open = panels.filter(({ item, open }) => item?.id === 'table' && open.problem !== 'overflow');
  const held = open.map(({ open }) => holdsSelection(open.instance));
  const second = open[1]?.id;
  const sameMode = second !== undefined && held[0] === held[1];
  const otherMode = held[0] ? 'follow' as const : 'hold' as const;
  return {
    open,
    /** Two of one mode: the second is numbered (R C5). One that cannot be read counts by what it stores, so its title stays (#4493 Q11). */
    numbered: (id: string) => sameMode && second === id,
    /** One open, or two of one mode: «새 패널» still offers the other mode, which changes the later one (R C3, C5). */
    again: open.length === 1 || sameMode ? otherMode : undefined,
  };
}

const withPanelIn = (value: MenuViewPanels, panel: PanelInstance): MenuViewPanels => ({ version: 1, instances: value.instances.map(instance => instance.id === panel.id ? panel : instance) });

type DayPanel = typeof panelDeclarations.equipmentDays | null;
/** An open panel with its catalog entry, absent for a made chart or a panel this build does not have. `id` is what its marks name. */
type DrawnPanel = { id: string; open: OpenPanel; item: ReturnType<typeof panelCatalog>[number] | undefined };

const catalogMarkKey = (id: CatalogId) => Object.hasOwn(CHART_MARK_KEYS, id) ? CHART_MARK_KEYS[id as keyof typeof CHART_MARK_KEYS] : undefined;
// With a verdict filter, an explicit empty selection overrides the donut's legacy followed slice.
const NO_DONUT_MARK = '[]';

const sourcePanelId = panelDeclarations.moduleMotions.id;

function Workspace(props: Omit<BarsProps, 'depth' | 'previous' | 'allMotions' | 'onDrill' | 'drillOptions' | 'onOpenTrend' | 'onCompareEquipment' | 'analysisSelectionOutput' | 'highlightedValues' | 'preservePublishedSelection'> & {
  /** Session, Scope and query conditions. */
  workspaceOwner: string;
  options: readonly PanelOption[]; onChange: (id: string, value: string | boolean) => void;
  step: Step; trend: string | null; panels: Panels; setSaveBlocked: (reason?: Text) => void;
  catalog: ReturnType<typeof panelCatalog>; dayPanel: DayPanel;
  marks: ReadonlyMap<string, readonly string[]>;
  comparisonTargets: readonly EquipmentComparisonTarget[];
  register: (options: Mounted['options'], closed: Mounted['closed']) => () => void;
}) {
  const { workspaceOwner, step, queries, filter, typeId, motionId, moduleId, trend, panels, catalog, dayPanel, marks } = props;
  const { scope } = panels.workspace;
  // `PanelWorkspace` ignores a removal that is there when it mounts, and new conditions mount it again behind their loading screen.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  /** Another period, Scope or session starts every body afresh, inside the workspace that stays. */
  const fresh = (body: ReactNode) => <Fragment key={workspaceOwner}>{body}</Fragment>;
  // The Module step's own trend has a dock place of its own, but its marks and equipment selection name the panel.
  const workspaceSlot = (id: string) => step === 4 && id === 'trend' ? DEFAULT_TREND_SLOT : id;
  const common = useMessages(HW_TIME_MESSAGES);
  const workspaceText = useMessages(HW_TIME_WORKSPACE_MESSAGES);
  const { lang, tx } = useI18n();
  const [settings, setSettings] = useState<{ id: string; trigger: HTMLButtonElement; query: string } | null>(null);
  // Runs is a view of the first following table, or of `run-source` without one. It is never saved.
  const [runsView, setRunsView] = useState<'runs' | 'aggregate' | null>(null);
  const [rangeDrop, setRangeDrop] = useState<{ departure: MenuPlatform['page']; arrival?: MenuPlatform['page'] } | null>(null);
  const [explained, setExplained] = useState<string | null>(null);
  const [owner, setOwner] = useState(workspaceOwner);
  if (owner !== workspaceOwner) {
    setOwner(workspaceOwner);
    setSettings(null);
    setRunsView(null);
    setRangeDrop(null);
    setExplained(null);
  }
  // An opened view replaces a settings draft too, also when it draws the same chart.
  useSavedViewOpened(() => { setRunsView(null); setSettings(null); });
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
  const can = usePlatformSelector(platform => platform.can);
  // The notice belongs to the arrival from an accepted explicit write. Discard it on the next page.
  const rangeDropped = !!rangeDrop && page !== rangeDrop.departure && (!rangeDrop.arrival || page === rangeDrop.arrival);
  if (rangeDrop && page !== rangeDrop.departure && !rangeDrop.arrival) setRangeDrop({ ...rangeDrop, arrival: page });
  else if (rangeDrop?.arrival && page !== rangeDrop.arrival) setRangeDrop(null);
  const reportRangeDrop = useStableCallback(() => setRangeDrop({ departure: page }));
  const { from, to } = useQueryContext();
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
  const openPanels = panels.open.map((open): DrawnPanel => ({ id: open.by === 'role' ? 'trend' : open.slot, open, item: catalog.find(item => item.id === open.panel) }));
  const verdict = verdictCodec.decode(pageParam('verdict') ?? '');
  const date = pageParam('date');
  const target = workspaceTrendTarget({ step, typeId, motionId, moduleId, trend });
  const resolved = target ? resolveTrendTarget(filter.types, target, typeId) : undefined;
  const trendPanels = openPanels.filter(({ item }) => item?.id === 'trend' && item.requirement === undefined);
  const hasTrendPanel = trendPanels.length > 0;
  const trendSlot = trendPanels[0]?.id ?? 'trend';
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
  const isAway = ({ item }: DrawnPanel) => linked && item?.id === 'distribution';
  const extraPanels = openPanels.filter(panel => !isAway(panel));
  const trendParams = { moduleType: resolved?.type.id ?? '', drillModule: resolved?.moduleId ?? '', drillMotion: resolved?.motionId ?? '' };
  const motionParams = { ...trendParams, ...(verdict ? { verdict } : {}), ...(date ? { date } : {}) };
  const brushRange = readTrendBrush(pageParams);
  const trendQuery = useMenuQuery(hwTimeOverview.runs, trendParams, { enabled: !!resolved && (hasTrendPanel || (hasTarget && !!brushRange)) });
  const trendDates = useTrendRangeDates(trendQuery);
  const rangeStore = useMemo(createMotionRangeSelection, [typeId, motionId, moduleId, trendParams.moduleType, target, scope, workspaceOwner, verdict, date]);
  const selectedEquipment = pageParams(MOTION_EQUIPMENT_KEY);
  const equipment = selectedEquipment.length ? [...new Set(selectedEquipment)].sort() : undefined;
  const brushFrom = brushRange?.from;
  const brushTo = brushRange?.to;
  useLayoutEffect(() => {
    if (brushFrom && brushTo) rangeStore.setLocal(null);
  }, [rangeStore, brushFrom, brushTo]);
  const brushValue = brushRange ? pageParam(TREND_RANGE_OUTPUT.key) : null;
  const rangeOptions = useCallback((next: MotionDrillPath): DrillNavigationOptions => {
    const { page: patch, dropped } = motionRangeDrillPatch(filter.types, next, { type: typeId, motion: motionId, module: moduleId,
      target, brush: brushValue, live: { snapshot: rangeStore.read(), dates: trendDates } });
    return { page: patch, onWritten: dropped ? reportRangeDrop : undefined };
  }, [filter.types, typeId, motionId, moduleId, target, brushValue, rangeStore, trendDates, reportRangeDrop]);
  const closed = useStableCallback<Parameters<Mounted['closed']>, void>((panel, cleared) => {
    if (panel.slot === primaryTable) setRunsView(null);
    if (panel.panel !== 'trend' || panel.item === null || trendPanels.length > 1 || !(cleared.length || rangeStore.read().local)) return;
    rangeStore.setLocal(null);
    reportRangeDrop();
  });
  const { register } = props;
  useLayoutEffect(() => register(rangeOptions, closed), [register, rangeOptions, closed]);
  const drillOptions = useCallback((id: string) => {
    const [type = null, motion = null, module = null] = id.split('/');
    return rangeOptions({ type, motion, module });
  }, [rangeOptions]);
  const clearBrush = useCallback(() => setPage({ [TREND_RANGE_OUTPUT.key]: null }), [setPage]);
  const distributionLinked = pageParam(DISTRIBUTION_LINK_KEY) !== DISTRIBUTION_DETACHED;
  const motionLink: MotionRangeLink | undefined = hasTarget ? { store: rangeStore, brush: brushRange, clearBrush, trendDates, distributionLinked,
    toggleDistributionLink: () => setPage({ [DISTRIBUTION_LINK_KEY]: distributionLinked ? DISTRIBUTION_DETACHED : null }) } : undefined;
  const selectedParams = { ...motionParams, ...(equipment && { [MOTION_EQUIPMENT_KEY]: equipment }) };
  const motionQuery = useMenuQuery(hwTimeOverview.motionDays, selectedParams, { enabled: hasTarget });
  const detachedQuery = useMenuQuery(hwTimeOverview.motionDays, motionParams, { enabled: hasTarget && !distributionLinked && !!equipment });
  const onDrill = (id: string, row?: string) => {
    const [type, motion, module] = id.split('/');
    if (type === undefined) return;
    const sameMotion = !!motion && type === typeId && motion === motionId;
    const { page: patch, onWritten } = drillOptions(id);
    if (!patch && pageParam('row') === (row ?? null) && pageParam('focus') === null) return;
    setPage({ moduleType: type, drillMotion: motion ?? null, drillModule: module ?? null,
      [MOTION_BASIS_KEY]: sameMotion ? pageParam(MOTION_BASIS_KEY) : null, row: row ?? null, focus: null, ...patch }, { onWritten });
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
  const tables = rawTables(extraPanels);
  const firstTable = tables.open[0];
  const primaryTable = firstTable && !holdsSelection(firstTable.open.instance) ? firstTable.id : undefined;
  const temporaryTable = !primaryTable && runsView !== null && (hasTarget || runsView === 'aggregate');
  const runTableSlot = primaryTable ?? 'run-source';
  const showingRuns = runsView === 'runs' && motionLink !== undefined;
  const stackRawTable = ((step === 4 || linked) && tables.open.length > 0) || temporaryTable;
  const linkedTableStack = linked && stackRawTable;
  const rawTableIds = new Set(tables.open.map(({ id }) => id));
  const currentId = [typeId, motionId, moduleId].filter(Boolean).join('/') || null;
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
    const dropsRange = changesTarget && (!!brushRange || !!rangeStore.read().local);
    setPage(patch, { onWritten: dropsRange ? reportRangeDrop : undefined });
    panels.show(workspaceSlot(trendSlot));
  };
  const readTableSelection = useAnalysisSelectionReader(panelDeclarations.table.id);
  const followingTables = tables.open.map(({ id, open }) => {
    if (holdsSelection(open.instance)) return { id };
    const inputs = open.reads;
    // Without a chart, an output-only reference reads the declaration's URL channel.
    const urlInput = sourceId !== undefined || open.problem ? undefined : inputs?.find(input => input.mode === 'follow'
      && input.key === MOTION_EQUIPMENT_KEY && input.from.startsWith(PANELS.record.id));
    const read = readTableSelection(urlInput ? undefined : inputs);
    return { id, selection: tableSelection(read, tableSource, { inputs, urlUse: urlInput?.use }) };
  });
  const first = followingTables[0]?.selection;
  const second = followingTables[1]?.selection;
  const firstEquipment = first && filteredEquipment(first);
  const secondEquipment = second && filteredEquipment(second);
  const firstLevel = useHwTimeLevel({ [MOTION_EQUIPMENT_KEY]: firstEquipment }, firstEquipment !== undefined);
  const secondLevel = useHwTimeLevel({ [MOTION_EQUIPMENT_KEY]: secondEquipment }, secondEquipment !== undefined);
  const badges = [first && getAnalysisSelectionFilterBadge(first.filter, firstLevel, data => data.rows.length),
    second && getAnalysisSelectionFilterBadge(second.filter, secondLevel, data => data.rows.length)];
  const heldBadge = ({ held, problem }: OpenPanel) => {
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
      exclusions={display.kind === 'filtered' ? display.exclusions : undefined} />;
    return <p role="status" className="text-sm text-text-secondary">{filter.empty ? common('filterNoneSelected') : N.equipmentDaysUnavailable[lang]}</p>;
  };
  const withRecipe = (slot: string, panel: string, front: ReactNode, { primary = false, canPin = false } = {}) =>
    <RecipePanel id={panel} open={explained === slot} context={panelContext} primary={primary} canPin={canPin} onClose={() => setExplained(null)}>{front}</RecipePanel>;
  const currentDeclaration = step === 4 && panels.selection.stored ? sourcePanelId : undefined;
  const barInputs = { queries, typeId, motionId, moduleId, filter, values: props.values, onOpenTrend, onDrill, drillOptions, onCompareEquipment: compareEquipment };
  const selectionNote = (reason: NoticeReason) => <SelectionNotice
    reason={reason} link={motionLink} equipment={!!equipment} requestedRange={!!brushRange} />;
  const changeSource = (mode: 'runs' | 'aggregate') => {
    // A table shows its own rows without a choice.
    setRunsView(mode === 'aggregate' && tables.open.length > 0 ? null : mode);
    const destination = mode === 'aggregate' && !primaryTable ? firstTable?.id ?? runTableSlot : runTableSlot;
    panels.show(destination, { focus: true, restoreHidden: true, exitMaximize: true });
  };
  const runSource = () => motionLink && <RunSourceTable link={motionLink} query={motionQuery} params={selectedParams} onBack={() => changeSource('aggregate')} />;
  const targetMatrix = resolved ? queries[resolved.type.id] : typeId ? queries[typeId] : undefined;
  const populationMatrices = targetMatrix ? [targetMatrix] : Object.values(queries);
  const equipmentMissing = equipment !== undefined && populationMatrices.length > 0
    && populationMatrices.every(query => query.status === 'done' && query.response && isAnswered(query.response.outcome))
    && equipment.some(id => !populationMatrices.some(query => {
      const matrix = query.response?.data;
      return resolved ? matrix?.cells.some(cell => cell.equipmentId === id && cell.moduleId === resolved.moduleId
        && cell.motions[resolved.motionId]?.value != null) : matrix?.equipment.includes(id);
    }));
  const color = sourceResponse?.data?.motions.find(motion => motion.id === motionId)?.color ?? HW_TIME_MOTION_COLORS[0];
  const titles = HW_TIME_RANGE_MESSAGES;
  const motionAnswer = (id: MotionAnswerId): WorkspaceRole => ({
    ...MOTION_ANSWER_PANELS[id], icon: ChartNoAxesCombined, height: 390, placement: { row: 'motion-answers' },
    render: () => {
      const detached = id === 'motion-distribution' && !distributionLinked;
      return <NoticedBody notice={detached && selectionNote('detached')}>
        <MotionAnswer id={id} link={detached ? undefined : motionLink} query={detached && equipment ? detachedQuery : motionQuery} color={color} focus={focus} onOpen={openEquipment} />
      </NoticedBody>;
    },
  });
  const stepPanelHeight = linkedTableStack ? RAW_TABLE_STACK_HEIGHTS.step : 640;
  const renderCatalogPanel = (item: (typeof catalog)[number], id: string, {
    markSelection, markKey, retainPanel, heldTable, secondTable = false, tableIndex = -1, preview = false,
  }: {
    markSelection?: AnalysisChartProps['markSelection']; markKey?: ReturnType<typeof catalogMarkKey>; retainPanel?: () => void;
    heldTable?: OpenPanel; secondTable?: boolean; tableIndex?: number; preview?: boolean;
  } = {}) => {
    const panel = item.id;
    if (item.requirement) {
      const fact = unavailableHierarchyInput(item.requirement.next, filter.moduleType, motionId, moduleId);
      return fact ? <PanelNotice title={tx(fact)} /> : <PanelSelectionNotice
        next={item.requirement.next} alternateTrend={item.requirement.alternateTrend && (panel === 'trend' || panel === 'scatter' || panel === 'distribution')} choose={chooseInput} />;
    }
    switch (panel) {
      case 'distribution': {
        const distributionTarget = panelRunTarget('scatter', projectQueryInputs(panelDeclarations.distribution, panelContext));
        return <SelectionDistribution link={distributionTarget === target ? motionLink : undefined}
          equipment={!!equipment} color={color} query={!distributionLinked && equipment ? detachedQuery : motionQuery}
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
          trendSlot={preview ? undefined : id} equipmentSelectionInstanceId={step === 4 && !preview ? id : undefined}
          sharedTrendQuery={resolved && id === trendSlot ? trendQuery : undefined}
          defaultOverlay={linked} selectionNotice={preview ? undefined : selectionNote('trend')}
          motionLink={id === trendSlot ? motionLink : undefined} /> : <PanelNotice title={tx(P.noTarget)} />;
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
        if (preview) return <Bars {...barInputs} typeId={input.moduleType} moduleId={display.drillModule} depth={4} allMotions />;
        return <SelectionSourceBars {...barInputs} typeId={input.moduleType} moduleId={display.drillModule} depth={4} allMotions
          markTarget={frameTarget(id)} retainMarkedPanel={retainPanel} instanceId={sourceSlot === id ? sourceId : undefined} />;
      }
      case 'table': {
        if (heldTable) return <HeldTablePanel open={heldTable} local={secondTable} source={tableSource} onDrill={drillFromTable} />;
        const selection = preview ? tableSelection(readTableSelection(), tableSource) : followingTables[tableIndex]?.selection;
        return selection ? <WorkspaceTable selection={selection} local={preview || secondTable} onDrill={drillFromTable} /> : <PanelNotice title={tx(P.noPanelInput)} />;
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
  // The settings drawer borrows the shared detail slot; an open equipment detail keeps its `focus` and returns on close (#3662).
  const openSettings = (id: string) => (trigger: HTMLButtonElement) => setSettings({ id, trigger, query: settingsQuery });
  const hierarchy: WorkspaceRole = {
    icon: ListTree, title: S.tree, minWidth: 200, height: stepPanelHeight, preserveStackRowHeight: true, onOpenSettings: openSettings('tree'),
    render: () => <NoticedBody notice={selectionNote('hierarchy')}><Hierarchy filter={filter} currentId={currentId} onDrill={onDrill} root={hierarchyRoot} /></NoticedBody>,
  };
  const previousStep = (step - 1) as Step;
  const previous: WorkspaceRole = {
    icon: History, title: linked ? titles.previousStep : barsTitle({ ...props, depth: previousStep, previous: true }), minWidth: 200, height: stepPanelHeight,
    preserveStackRowHeight: true, onOpenSettings: openSettings('previous'),
    // Opening the previous step takes 34% of the current chart and leaves the hierarchy's width alone.
    placement: { before: 'current', share: 34 },
    render: () => <NoticedBody notice={selectionNote('summary')}><Bars {...barInputs} depth={previousStep} previous /></NoticedBody>,
  };
  const current: WorkspaceRole = {
    icon: ChartBar, title: linked ? titles.currentStep : currentTitle, minWidth: 320, height: stepPanelHeight, preserveStackRowHeight: true,
    declarationId: currentDeclaration,
    selectionSourceId: currentHostsSelection ? sourcePanelId : undefined,
    onOpenSettings: openSettings('current'),
    render: () => {
      const front = dayPanel
        ? renderEquipmentDays(marksFor(CHART_MARK_KEYS.dayDrill), currentTitle)
        : <SelectionSourceBars {...barInputs} depth={step} instanceId={currentHostsSelection ? sourceId : undefined} />;
      return <NoticedBody notice={selectionNote(dayPanel ? 'conditions' : 'summary')}>
        {currentDeclaration ? withRecipe('current', currentDeclaration, front, { primary: !linked }) : front}</NoticedBody>;
    },
  };
  const runSourceTable = conditional({
    title: S.table, placement: RAW_TABLE_ROW, preserveStackRowHeight: true, minWidth: 200, height: RAW_TABLE_STACK_HEIGHTS.table,
    onRemove: () => setRunsView(null),
    render: () => showingRuns ? runSource() : <NoticedBody notice={selectionNote('sourceRange')}>
      <WorkspaceTable selection={tableSelection(readTableSelection(), tableSource)} local={tables.open.length > 0} onDrill={drillFromTable} />
    </NoticedBody>,
  }, temporaryTable);
  const catalogNotice = (item: (typeof catalog)[number], tableReason: NoticeReason): NoticeReason | undefined => {
    switch (item.id) {
      case 'table': return tableReason;
      case 'distribution': return item.requirement && 'conditions';
      // A trend with a target puts the reason on its last line (`RunQueryPanel`).
      case 'trend': return trendTarget && !item.requirement ? undefined : 'trend';
      case 'scatter': return 'scatter';
      case 'boundHistory': return 'history';
      case 'equipmentDays': return 'conditions';
      case 'heatmap': case 'moduleMotions': case 'motionTable': case 'donut': case 'pareto': return 'summary';
    }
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
  /** One panel beyond the step's own, under its catalog slot id. */
  const extraRole = ({ id, open, item }: DrawnPanel): WorkspaceAddedRole => {
    const { instance, slot, pin } = open;
    const keep = open.reason ? { reason: HW_TIME_WORKSPACE_MESSAGES.heldSource } : undefined;
    const markKey = item && open.index === 0 ? catalogMarkKey(item.id) : undefined;
    // Only a shared highlight opened it: it stays when that highlight is cleared.
    const markOnly = open.by === 'address' && !pin?.pinned && open.item === null;
    const retainPanel = markOnly ? () => panels.retain(slot) : undefined;
    const markSelection = markKey ? marksFor(markKey, retainPanel) : undefined;
    const onRemoveRequest = keep || open.closable ? (purge: (onRemoved: () => void) => void) => panels.close(slot, purge) : undefined;
    if (instance.source.kind === 'chart') {
      const { config } = instance.source;
      const read = readChartPanel(HW_TIME_CHART_FIELDS, instance, can);
      return { id, icon: ChartNoAxesCombined, title: read.status === 'ok' ? read.title : { ko: instance.id, en: instance.id }, height: 360, minWidth: 200,
        onRemoveRequest, keep, onOpenSettings: openSettings(id), render: () => <NoticedBody notice={selectionNote('conditions')}>
          <ChartPanel instance={instance} config={config} read={read} matrix={typeId ? queries[typeId] : undefined} drill={{ moduleType: typeId, drillModule: moduleId, drillMotion: motionId }} filter={filter} />
        </NoticedBody> };
    }
    const overflow = open.problem === 'overflow';
    if (!item || overflow) {
      const panel = open.panel ?? instance.id;
      const reason = overflow ? workspaceText('samePanelMax', { max: SAME_PANEL_MAX })
        : workspaceText(instance.source.kind === 'declared' ? 'missingPanel' : 'unsupportedPanel', { id: panel });
      return { id, title: item?.title ?? { ko: panel, en: panel }, float: false, collapse: false,
        onRemoveRequest, keep, onOpenSettings: overflow ? undefined : openSettings(id),
        render: () => <NoticedBody notice={selectionNote('conditions')}><PanelNotice title={reason} /></NoticedBody> };
    }
    const panel = item.id;
    // One table mode per slot: held tables read their own values (R C4), the rest follow the URL.
    const heldTable = panel === 'table' && holdsSelection(instance) ? open : undefined;
    // The address's row, page and sort belong to the first table; the second keeps its own (R C7).
    const secondTable = panel === 'table' && open.index === 1;
    const tableIndex = followingTables.findIndex(table => table.id === id);
    // A held table is named apart from the following one; two of one mode are numbered (R C5).
    const both = (message: Text, text: Text): Text => ({ ko: formatText(message, 'ko', { panel: text.ko }), en: formatText(message, 'en', { panel: text.en }) });
    const base = heldTable ? both(HW_TIME_WORKSPACE_MESSAGES.heldTitle, item.title) : item.title;
    const title = tables.numbered(id) ? both(HW_TIME_WORKSPACE_MESSAGES.secondTitle, base) : base;
    const isRawTable = rawTableIds.has(id);
    const ownRow = isRawTable ? RAW_TABLE_ROW : step === 4 && panel === 'trend' ? 'below' : undefined;
    const badge = heldTable ? heldBadge(heldTable) : badges[tableIndex];
    const canPin = pin !== null;
    let height = 360;
    if (isRawTable) height = RAW_TABLE_STACK_HEIGHTS.table;
    if (linkedTableStack && id === trendSlot) height = RAW_TABLE_STACK_HEIGHTS.trend;
    return { id, declarationId: panel, icon: ChartNoAxesCombined, title, placement: ownRow, preserveStackRowHeight: ownRow && true, height, minWidth: 200,
      onRemoveRequest,
      badge: showingRuns && id === primaryTable ? undefined : badge,
      keep,
      onOpenSettings: openSettings(id),
      analysisSelectionDrop: isRawTable ? holdDrop(slot) : undefined,
      menuItems: heldTable && open.followable
        ? () => [{ id: 'follow', label: HW_TIME_WORKSPACE_MESSAGES.followInstead, onSelect: () => panels.follow(slot) }] : undefined,
      pin: pin ? { pinned: pin.pinned, onToggle: () => panels.pin(slot, !pin.pinned) } : undefined,
      render: () => {
        if (showingRuns && id === primaryTable) return runSource();
        const selection = followingTables[tableIndex]?.selection;
        const tableReason = heldTable ? 'held' : selection && filteredEquipment(selection) ? 'sourceRange' : 'conditions';
        const reason = catalogNotice(item, tableReason);
        const body = withRecipe(id, panel, renderCatalogPanel(item, id, { markSelection, markKey, retainPanel, heldTable, secondTable, tableIndex }), { canPin });
        return reason ? <NoticedBody notice={selectionNote(reason)}>{body}</NoticedBody> : body;
      } };
  };
  const extraRoles = extraPanels.map(extraRole);
  const settingsPanels = [{ id: 'tree', ...hierarchy }, ...(step > 1 ? [{ id: 'previous', ...previous }] : []), { id: 'current', ...current }, ...extraRoles];
  const settingsPanel = settingsPanels.find(panel => panel.id === settings?.id);
  if (settings && (!settingsPanel || settings.query !== settingsQuery)) setSettings(null);
  const settingsSlot = settingsPanel?.id ?? '';
  const bareSettings = (): NonNullable<ReturnType<Panels['settings']>> => {
    // A panel the model does not keep, such as the hierarchy, has nothing to save.
    const panel: PanelInstance = { id: settingsSlot, source: { kind: 'declared', panel: settingsSlot }, inputs: [], outputs: [] };
    return { panel, value: { version: 1, instances: [...panels.graph?.instances ?? [], panel] }, sources: {} };
  };
  const edited = settingsPanel && (panels.settings(workspaceSlot(settingsSlot)) ?? bareSettings());
  const declaration = edited?.panel.source.kind === 'declared' ? declarationOf(edited.panel.source.panel) : undefined;
  const instance = edited && withDeclaredOutputs(edited.panel, declaration);
  const withPanel = (updated: PanelInstance): MenuViewPanels => {
    const { instances } = withPanelIn(edited?.value ?? { version: 1, instances: [] }, updated);
    // The value lists every source a connection can name; a save writes only the ones it does.
    return { version: 1, instances: instances.filter(({ id }) => id === updated.id || panels.graph?.instances.some(panel => panel.id === id) || namesInstance(instances, id)) };
  };
  const renderedPanel = ({ id }: PanelInstance) => {
    const publishes = edited?.sources[MOTION_EQUIPMENT_KEY] === panelOutputRef(id, MOTION_EQUIPMENT_KEY);
    const slot = publishes ? sourceSlot : openPanels.find(({ open }) => open.instance.id === id)?.id;
    return settingsPanels.find(panel => panel.id === slot);
  };
  const outputDeclaration = ({ source }: PanelInstance, key: string) => source.kind === 'declared'
    ? declarationOf(source.panel)?.outputs.find(output => output.key === key)?.selection : undefined;
  const editSettings = (next: MenuViewPanels, { section }: { section: PanelSettingsSection }) => {
    const updated = next.instances.find(panel => panel.id === instance?.id);
    if (!updated) return;
    // A hold filters unless it says otherwise, so only an explicit highlight is stored.
    const inputs = updated.inputs.map(({ use, ...input }) => use === undefined || (input.mode === 'hold' && use === 'filter') ? input : { ...input, use });
    // «매핑»·«모양» replace only a chart's source; only a «연결» edit changes connections (the drawer names the section, #3124).
    panels.edit({ ...updated, inputs }, { connections: section === 'connections' });
  };

  const visibleCatalog = linked ? catalog.filter(item => item.id !== 'trend' && item.id !== 'distribution') : catalog;
  const toolbarCatalog = visibleCatalog.map(item => {
    const requirement = item.requirement;
    if (requirement) {
      const fact = unavailableHierarchyInput(requirement.next, filter.moduleType, motionId, moduleId);
      return fact ? { ...item, disabledReason: fact, shortDisabledReason: fact, requirement: undefined } : item;
    }
    return panels.refused.panels[item.id] ? { ...item, disabledReason: limitReason } : item;
  });
  const toolbarRequirements = new Map(toolbarCatalog.flatMap(item => item.requirement ? [[item.id, item.requirement.next] as const] : []));
  // «새 패널» for the raw table is judged on its real slots (#2862 ②, R C3).
  const additionItems = visibleCatalog.map(item => item.id !== 'table' || !tables.open.length ? item
    : { ...item, slots: tables.open.map(({ id }) => id), ...(tables.again ? { again: tables.again } : {}) });
  // The Module step always has a trend in its own row; the earlier steps have none, so the role is closed there.
  const moduleTrend = step === 4 ? extraRoles.find(({ id }) => id === 'trend') : undefined;
  const defaultTrend = conditional({
    ...(moduleTrend ?? { title: panelDeclarations.trend.title, render: () => null }), placement: { below: 40 },
  }, moduleTrend !== undefined);
  const shared = {
    key: HW_TIME_WORKSPACE_KEY, label: HW_TIME_WORKSPACE_MESSAGES.workspace, mode: stackRawTable ? 'stack' : 'fit',
    ...panels.workspace, ...(!mounted && { removed: null }),
    added: extraRoles.filter(role => role !== moduleTrend), away: [...panels.workspace.away ?? [], ...openPanels.filter(isAway).map(({ id }) => id)],
    recipe: (panel: string, slot: string) => declarationOf(panel) ? () => setExplained(slot === DEFAULT_TREND_SLOT ? 'trend' : slot) : undefined,
    toolbar: <>
      {/* #3999 (owner decision 2A): these options change every panel, so they sit in the workspace row, folded. */}
      <PanelOptions collapsed options={props.options} values={props.values} onChange={props.onChange} />
      <PanelAddMenu items={toolbarCatalog} preview={item => {
        const declared = toolbarCatalog.find(panel => panel.id === item.id);
        return declared && fresh(renderCatalogPanel(declared, declared.id, { preview: true }));
      }} reasonAction={item => {
        const next = toolbarRequirements.get(item.id as CatalogId);
        return next ? { label: hierarchyChoice[next], onSelect: () => chooseInput(next) } : undefined;
      }} shown={[...settingsPanels.map(panel => panel.id === 'current' && dayPanel ? dayPanel.id : panel.id), ...(tables.open.length ? ['table'] : [])]}
        chartFields={HW_TIME_CHART_FIELDS} existingIds={[...panels.graph?.instances ?? [], ...panels.open.map(({ instance }) => instance)].map(({ id }) => id)}
        onAdd={(id, pin, chart) => { if (chart) panels.addChart(chart, { pin }); else panels.add(id, undefined, { pin }); }} />
    </>,
    addition: { items: additionItems, hold: true, returnsOpened: true, onAdd: draft => {
      // Follow reads the URL selection so later picks also apply; hold keeps the draft's inputs (#2862).
      const [, panelId] = draft.source.split('/');
      if (!panelId || !declarationOf(panelId)) return;
      return draft.mode === 'hold' ? panels.add(panelId, draft.inputs) : panels.add(panelId, undefined, { mode: 'follow' });
    } } satisfies PanelWorkspaceProps['analysisPanelAddition'],
  } as const;
  const panelWorkspace = linked ? workspace({
    ...shared, form: 'motion', primary: 'motion-breakdown',
    roles: {
      tree: hierarchy, previous, current,
      'motion-breakdown': motionAnswer('motion-breakdown'), 'motion-distribution': motionAnswer('motion-distribution'), 'motion-equipment': motionAnswer('motion-equipment'),
      'run-source': runSourceTable, [DEFAULT_TREND_SLOT]: defaultTrend,
    },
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
    compact: focus === null ? { below: 0 } : { below: Infinity, layout: column(
      [60, split(
        [49, tabs('motion-breakdown', 'motion-distribution', 'tree')],
        [51, tabs('motion-equipment', 'previous', 'current', '*')],
      )],
      [40, tabs(DEFAULT_TREND_SLOT)],
    ) },
  }) : workspace({
    ...shared, form: 'classic', primary: 'current', compact: { below: 0 },
    roles: { tree: hierarchy, previous: conditional(previous, step > 1), current, 'run-source': runSourceTable, [DEFAULT_TREND_SLOT]: defaultTrend },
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
    {panels.notice && <StateMessage compact tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />} title={workspaceText('unreadablePanels')} />}
    {settings && settingsPanel && edited && instance && <PanelSettingsDrawer key={settings.id} title={settingsPanel.title} panel={instance}
      value={withPanelIn(edited.value, instance)} trigger={settings.trigger} onClose={() => setSettings(null)}
      projectCandidate={withPanel}
      validateCandidate={candidate => {
        const updated = candidate.instances.find(({ id }) => id === instance.id);
        const connections = JSON.stringify(updated?.inputs) !== JSON.stringify(instance.inputs);
        return updated && panels.refused.edit(updated, { connections }) === 'instances' ? limitReason : undefined;
      }}
      mapping={instance.source.kind === 'chart' ? { fields: HW_TIME_CHART_FIELDS, granted: can } : undefined} onValidationChange={props.setSaveBlocked}
      declaredInputs={[...declaration?.queryInputs.page ?? [], ...declaration?.displayInputs.page ?? []]}
      sourceReference={key => declaration?.id === panelDeclarations.table.id ? edited.sources[key] : undefined}
      sourceTitle={panel => renderedPanel(panel)?.title} outputLabel={({ panel, output }) => outputDeclaration(panel, output.key)?.label}
      selectionOf={({ panel, output }) => {
        // The output-only source records the equipment channel for «새 패널» holds.
        // Once following, it reads the same live channel as the active publisher.
        const reserved = panel.id.startsWith(PANELS.record.id) && !openPanels.some(({ open }) => open.instance.id === panel.id);
        if (reserved) return output.key === MOTION_EQUIPMENT_KEY && output.dimension === EQUIPMENT_SELECTION_DIMENSION ? parseAnalysisSelection(output.shape, pageParams(output.key)) : null;
        const writer = renderedPanel(panel);
        const selection = outputDeclaration(panel, output.key);
        if (!writer || writer.id !== sourceSlot || selection?.shape !== output.shape || selection.dimension !== output.dimension) return null;
        return parseAnalysisSelection(output.shape, pageParams(output.key));
      }}
      onChange={editSettings} />}
    <SelectionSummary equipment={selectedEquipment} link={motionLink} query={motionQuery} date={date ?? undefined}
      changedTarget={rangeDropped} missingEquipment={equipmentMissing} requestedRange={!!brushRange} targetExcluded={targetExcluded}
      onOpen={() => changeSource('runs')} />
    <div className={activeComparison ? 'min-h-0 flex-1 overflow-y-auto has-[[data-workspace-mode=stack]]:max-h-[50dvh]' : 'contents'}>
      <FilterNoticeScope filter={filter}><PanelWorkspace {...panelWorkspace} panels={panelWorkspace.panels.map(panel => ({ ...panel, render: () => fresh(panel.render()) }))} /></FilterNoticeScope>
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
