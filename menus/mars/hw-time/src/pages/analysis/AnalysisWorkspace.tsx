import { createContext, memo, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChartBar, ChartNoAxesCombined, History, Inbox, ListTree, TriangleAlert } from 'lucide-react';
import { isAnswered, panelOutputRef, readChartPanel, PANEL_INSTANCE_INPUTS_MAX, PANEL_INSTANCES_MAX, type MenuViewPanels, type PanelDeclaration, type PanelInstance, type PanelInstanceInput } from '@ap/contracts';
import { ANALYSIS_SELECTION_MAX_VALUES, analysisSelectionParam, holdsSelection, namesInstance, AnalysisSelectionInstances, formatText, HeldAnalysisSelections, parseAnalysisSelection, useAnalysisSelectionInputs, useDrill, useAnalysisSelectionOutput, useAnalysisSelectionReader, useI18n, useMenuQuery, useMessages, usePageParam, usePlatformSelector, useQueryContext, useSavedViewPanels, type AnalysisSelectionChip, type DrillNavigationOptions, type DrillTrailStep, type MenuQueryState, type MenuPlatform, type Text } from '@ap/kernel';
import {
  AnalysisChart, AnalysisChartFrame, DrillLayout, LegendTree, LoadingBlock, PageKeyWarning, PanelAddMenu, PanelOptions, PanelSettingsDrawer, type PanelSettingsSection, PanelWorkspace, QueryView, StateMessage,
  column, conditional, getAnalysisSelectionFilterBadge, preset, resolveAnalysisSelectionFilter, split, tabs, usePanelOptions, usePinnedPanels, workspace, type AnalysisChartFrameProps, type AnalysisChartProps, type ChartPoint, type ChartPointAction, type LegendTreeNode, type NextAnalysisRows, type PanelOption, type PanelOptionValues, type PanelWorkspaceProps, type WorkspaceAddedRole, type WorkspacePlacement, type WorkspaceRole,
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
import { frameMarksOverLimit, frameTarget, hasFrameMarks, isTrendFrameForSlot, useFrameMarks, withoutFrameMarks } from '../../shared/useFrameMarks';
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
import { buildSavedPanels, defaultPanels, defaultTableInput, exceedsPanelLimit, fillsTablePin, followPanel, heldOf, heldOutput, heldSourceFor, heldTableInput, holdsFrom, isEquipmentOutput, isHeldSource, keepHeld, newPanelInstance, newFollowingTable, instanceSlot, keepPinned, noPanels, planAdd, planTableHold, preserveFollowingTable, SAME_PANEL_MAX, withFollowingTable, withFollowingTableAt, type AddedPanel, type AddIntent, type CustomPanels, type PanelConfiguration } from './heldPanels';
import { CATALOG_IDS, DEFAULT_TREND_SLOT, HW_TIME_WORKSPACE_KEY, chartRows, panelCatalog, projectBarData, rowLabel, stepOf, workspaceOptions, type CatalogId, type Step, hierarchyChoice, pointMotions, unavailableHierarchyInput, type HierarchyInput } from './stepped';
import { panelDeclarations, panelRunTarget, projectDisplayInputs, projectQueryInputs, workspacePanelContext } from './panelDeclaration';

import { RecipePanel } from './RecipeFace';
import { ChartPanel } from './ChartPanel';
import { HW_TIME_CHART_FIELDS } from '../../chartFields';

/** `pins` values accepted on read only, so an address written by a newer build still opens after a rollback (#4493). Never catalog panels or writers. */
const TOLERATED_FUTURE_PINS: readonly string[] = ['motion-distribution', 'motion-equipment'];

/** Lowest plot height before its panel body scrolls (px). */
const CHART_FILL_MIN = 200;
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

function declaredPanelId(instance: PanelInstance): string | undefined {
  return instance.source.kind === 'declared' ? instance.source.panel : undefined;
}

/**
 * The configuration for this render. Another user or Scope clears local additions. Opening a view can change the step and query Context in the
 * same navigation, so an open carries across that change. Connection edits stay within their owner.
 * Ordinary additions reset on a query change, and a drill in the same query keeps held tables.
 */
function resetConfig(state: { owner: string; query: string; config: PanelConfiguration; opening: boolean }, owner: string, query: string, samePopulation: boolean): PanelConfiguration | undefined {
  if (state.owner !== owner) return defaultPanels;
  if (samePopulation || state.opening) return;
  if (state.config.kind === 'custom' && state.config.connectionsEdited) return;
  if (state.query === query) return { ...keepHeld(state.config), viewId: state.config.viewId };
  return keepPinned(state.config);
}

function droppedWorkspaceSlots(previous: PanelConfiguration, next: PanelConfiguration): string[] {
  if (previous.kind !== 'custom') return [];
  const kept = new Set(next.kind === 'custom' ? next.added.map(panel => panel.slot) : []);
  return [...new Set(previous.added
    .filter(panel => panel.slot !== 'current' && !kept.has(panel.slot))
    .map(panel => panel.slot))];
}

type PendingWorkspaceRemoval = {
  owner: string;
  viewId: string | undefined;
  ids: readonly string[];
};

function useWorkspacePanels(owner: string, query: string, step: Step, {
  pinned, publisherFor, unpin,
}: { pinned: readonly string[]; publisherFor: (config: PanelConfiguration, at?: Step) => ReturnType<typeof selectionPublisher>; unpin: (id: string) => void }) {
  const population = JSON.stringify([step, query]);
  const [state, setState] = useState<{
    owner: string;
    query: string;
    population: string;
    config: PanelConfiguration;
    opening: boolean;
    clearTablePin: boolean;
    lifetime: object;
    /** Renewed only when a view is opened; `lifetime` also renews on a configuration reset. */
    visit: object;
    pendingRemoval: PendingWorkspaceRemoval | null;
    removed: { ids: readonly string[]; seq: number } | null;
  }>(() => ({ owner, query, population, config: defaultPanels, opening: false, clearTablePin: false, lifetime: {}, visit: {}, pendingRemoval: null, removed: null }));
  const samePopulation = state.population === population;
  const reset = resetConfig(state, owner, query, samePopulation);
  const next = reset ?? state.config;
  const config = withFollowingTable(next, pinned.includes('table'));
  const lifetime = reset ? {} : state.lifetime;
  const sameLayoutScope = state.owner === owner && state.config.viewId === config.viewId;
  const dropped = reset && sameLayoutScope ? droppedWorkspaceSlots(state.config, next) : [];
  const existingPending = sameLayoutScope && state.pendingRemoval?.owner === owner && state.pendingRemoval.viewId === config.viewId
    ? state.pendingRemoval.ids : [];
  const pendingIds = dropped.length > 0 ? [...new Set([...existingPending, ...dropped])] : existingPending;
  const pendingRemoval: PendingWorkspaceRemoval | null = pendingIds.length > 0 ? { owner, viewId: config.viewId, ids: pendingIds } : null;
  if (state.owner !== owner || !samePopulation || state.opening || config !== next) {
    // A following-table allocation alone keeps a pending address-pin clear.
    const clearTablePin = state.owner === owner && samePopulation && !state.opening && state.clearTablePin;
    setState({ owner, query, population, config, opening: false, clearTablePin, lifetime, visit: state.visit, pendingRemoval, removed: state.removed });
  }
  const deliverRemoved = useCallback((expectedOwner: string, expectedViewId: string | undefined) => {
    setState(current => {
      const pending = current.pendingRemoval;
      if (!pending || pending.owner !== expectedOwner || pending.viewId !== expectedViewId) return current;
      if (current.owner !== expectedOwner || current.config.viewId !== expectedViewId) {
        return { ...current, pendingRemoval: null };
      }
      return {
        ...current,
        pendingRemoval: null,
        removed: { ids: pending.ids, seq: (current.removed?.seq ?? 0) + 1 },
      };
    });
  }, []);
  useLayoutEffect(() => {
    if (!state.clearTablePin) return;
    // Clear the address pin only after the hold plan commits successfully.
    unpin('table');
    setState(current => ({ ...current, clearTablePin: false }));
  }, [state.clearTablePin, unpin]);
  const projectCandidates = (candidate: CustomPanels, { acrossSteps = false } = {}): [MenuViewPanels, ...MenuViewPanels[]] => {
    candidate = preserveFollowingTable(candidate);
    const atStep = (at: Step) => {
      const { source, reserved } = publisherFor(candidate, at);
      return buildSavedPanels(candidate, acrossSteps ? undefined : at, reserved ?? source);
    };
    const current = atStep(step);
    if (!acrossSteps || step === 4) return [current];
    // The module step can need a separate saved chart in place of a shared output-only reference.
    return [current, atStep(4)];
  };
  const project = (candidate: CustomPanels, options?: { acrossSteps?: boolean }) => {
    const [current, module] = projectCandidates(candidate, options);
    return module && exceedsPanelLimit(module) ? module : current;
  };
  const overflows = (plan: ReturnType<typeof planAdd>) => plan.overflows
    || (plan.config !== null && exceedsPanelLimit(project(plan.config, { acrossSteps: plan.config.connectionsEdited })));
  // A rejected mapping draft in the settings drawer (#2762 ③); the drawer clears it when accepted, discarded or closed.
  const [saveBlocked, setSaveBlocked] = useState<Text>();
  useSavedViewPanels({
    lifetime,
    saveBlocked,
    value: config.kind === 'custom' ? project(config) : null,
    onOpen: (outcome, viewId) => {
      let next: PanelConfiguration;
      switch (outcome) {
        case null: next = defaultPanels; break;
        case 'unreadable': next = { kind: 'unreadable' }; break;
        default: {
          const added: AddedPanel[] = [];
          const sources: PanelInstance[] = [];
          for (const instance of outcome.instances) {
            if (isHeldSource(instance)) sources.push(instance);
            else added.push({ slot: instanceSlot(instance), instance });
          }
          next = { kind: 'custom', added, sources };
        }
      }
      setState(current => ({ ...current, config: { ...next, viewId }, opening: true, lifetime: {}, visit: {}, pendingRemoval: null }));
    },
    onViewIdChange: viewId => setState(current => {
      if (current.config.viewId === (viewId ?? undefined)) return current;
      // The unreadable notice belongs to the view it came from (#4493).
      const config = current.config.kind === 'unreadable' ? { ...current.config, kind: 'default' as const } : current.config;
      return { ...current, config: { ...config, viewId: viewId ?? undefined }, pendingRemoval: null };
    }),
  });
  /** Every add path: refused as a whole when the saved panels would pass the v1 limit (R C2); `slot` is what it opened or reveals. */
  const add = (id: string, intent?: AddIntent, options?: { materialize?: boolean; pin?: boolean; targetSlot?: string }): { ok: boolean; slot: string } => {
    const plan = planAdd(config, id, step, intent, options?.materialize, options?.targetSlot);
    if (overflows(plan)) return { ok: false, slot: plan.slot };
    const pinAlias = options?.pin && id !== 'table' && plan.slot !== id;
    if (plan.config || pinAlias) setState(current => {
      const { viewId, followingTable, pinSlots } = current.config;
      return { ...current, config: {
        ...(plan.config ?? current.config),
        viewId, followingTable,
        pinSlots: pinAlias ? new Map(pinSlots).set(id, plan.slot) : pinSlots,
      } };
    });
    return { ok: true, slot: plan.slot };
  };
  /** A chart made from settings (#2761) joins the added panels in its own slot; refused like any add past the v1 limit. */
  const addChart = (instance: PanelInstance, { pin }: { pin: boolean }): { ok: boolean; slot: string } => {
    const slot = instanceSlot(instance);
    const custom = config.kind === 'custom' ? config : { ...noPanels, viewId: config.viewId, followingTable: config.followingTable, pinSlots: config.pinSlots };
    const next: CustomPanels = { ...custom, added: [...custom.added, { slot, instance, ...(pin && { pinned: true as const }) }] };
    if (exceedsPanelLimit(project(next, { acrossSteps: next.connectionsEdited }))) return { ok: false, slot };
    setState(current => ({ ...current, config: { ...next, viewId: current.config.viewId } }));
    return { ok: true, slot };
  };
  const forgetPin = (id: string) => setState(current => {
    if (!current.config.pinSlots?.has(id)) return current;
    const pinSlots = new Map(current.config.pinSlots);
    pinSlots.delete(id);
    return { ...current, config: { ...current.config, pinSlots } };
  });
  /** «따라가기로 바꾸기»: the panel drops its held values and reads the URL again. */
  const follow = (slot: string) => setState(current => current.config.kind !== 'custom' ? current : { ...current, config: { ...current.config,
    added: current.config.added.map(panel => panel.slot === slot ? followPanel(panel) : panel) } });
  const remove = (instanceId: string) => setState(current => {
    if (current.config.kind !== 'custom') return current;
    const disconnect = (instance: PanelInstance) => {
      const inputs = instance.inputs.filter(input => !input.from.startsWith(`${instanceId}.`));
      return inputs.length === instance.inputs.length ? instance : { ...instance, inputs };
    };
    const added = current.config.added.filter(panel => panel.instance.id !== instanceId)
      .map(panel => ({ ...panel, instance: disconnect(panel.instance) }));
    return { ...current, config: { ...current.config, added, sources: current.config.sources.map(disconnect) } };
  });
  /** A connection edit keeps the configuration across drills and queries; a mapping-only edit keeps the reset rules as they were (#2762). */
  const editConnections = (config: CustomPanels, { connections }: { connections: boolean }) => setState(current => ({ ...current,
    config: { ...config, ...(connections && { connectionsEdited: true as const }), viewId: current.config.viewId } }));
  const planHold = (candidate: PanelConfiguration, slot: string, chip: AnalysisSelectionChip, from?: string) =>
    planTableHold(withFollowingTableAt(candidate, slot), slot, chip, next => projectCandidates(next, { acrossSteps: next.connectionsEdited }), from);
  const holdTable = (slot: string, chip: AnalysisSelectionChip, options: { from?: string; clearPin: boolean }) => setState(current => {
    if (current.owner !== owner || current.population !== population) return current;
    const plan = planHold(current.config, slot, chip, options.from);
    if (plan.kind === 'refused') return current;
    // A hold is a local edit: the configuration keeps its view and pin slots, and its following table unless the hold took it over (#3080).
    const { viewId, followingTable, pinSlots } = current.config;
    const kept = followingTable && instanceSlot(followingTable) !== slot ? followingTable : undefined;
    return { ...current, config: { ...plan.config, viewId, followingTable: kept, pinSlots }, clearTablePin: current.clearTablePin || options.clearPin };
  });
  return { config, visit: state.visit, removed: state.removed, pendingRemoval, deliverRemoved, add, addChart, setSaveBlocked, remove, follow, forgetPin, editConnections, project, holdTable,
    planHold: (slot: string, chip: AnalysisSelectionChip, from?: string) => planHold(config, slot, chip, from),
    additionOverflows: (id: string) => overflows(planAdd(config, id, step)) };
}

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
  const pathRange = useRef<{ owner: string; options: (next: MotionDrillPath) => DrillNavigationOptions } | null>(null);
  const registerPathRange = useCallback((options: (next: MotionDrillPath) => DrillNavigationOptions) => {
    const registration = { owner: workspaceOwner, options };
    pathRange.current = registration;
    return () => { if (pathRange.current === registration) pathRange.current = null; };
  }, [workspaceOwner]);
  const options = useMemo(() => workspaceOptions(step), [step]);
  const state = usePanelOptions(options);
  const pins = usePinnedPanels('pins', CATALOG_IDS);
  const trend = pageParam('trend');
  const catalog = useMemo(() => panelCatalog({ step, typeId, motionId, moduleId, trend }), [step, typeId, motionId, moduleId, trend]);
  const { pinned } = pins;
  const publisherFor = useCallback((config: PanelConfiguration, at = step) => {
    const available = at === step ? catalog : panelCatalog({ step: at, typeId, motionId, moduleId, trend });
    return selectionPublisher(config, available, at, trend, pinned, at === step ? dayPanel : null);
  }, [catalog, step, typeId, motionId, moduleId, trend, pinned, dayPanel]);
  const savedPanels = useWorkspacePanels(owner, JSON.stringify(context), step, { pinned, publisherFor, unpin: pins.unpin });
  const publisher = useMemo(() => publisherFor(savedPanels.config), [publisherFor, savedPanels.config]);
  // A saved view can pin a panel the catalog no longer has. Its reason slot shows the panel, so the opened address drops that pin
  // (one replace) instead of warning; until then the rule accepts it. A plain address with an unknown pin still warns.
  const missingPins = savedPanels.config.kind === 'custom' ? savedPanels.config.added.flatMap(({ instance }) => {
    const panel = declaredPanelId(instance);
    return panel !== undefined && !CATALOG_IDS.some(id => id === panel) && !TOLERATED_FUTURE_PINS.includes(panel) ? [panel] : [];
  }) : [];
  const pinRules = pins.rules.map(rule => ({ ...rule, valid: (raw: string) => rule.valid(raw) || missingPins.includes(raw) || TOLERATED_FUTURE_PINS.includes(raw) }));
  const rawPins = pageParams('pins');
  const stalePins = rawPins.filter(id => missingPins.includes(id));
  const stalePinsKey = JSON.stringify([rawPins, stalePins]);
  useEffect(() => {
    if (stalePins.length === 0) return;
    const rest = rawPins.filter(id => !stalePins.includes(id));
    setPage({ pins: rest.length > 0 ? rest : null }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `stalePinsKey` is the value identity of `rawPins`/`stalePins`
  }, [stalePinsKey, setPage]);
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
    const mounted = pathRange.current;
    if (mounted?.owner === workspaceOwner) return mounted.options(next);
    // Without a mounted workspace, only the address can supply a range.
    const target = workspaceTrendTarget({ step, typeId, motionId, moduleId, trend });
    const { page } = motionRangeDrillPatch(filter.types, next, { type: typeId, motion: motionId, module: moduleId,
      target, brush: readTrendBrush(pageParams) ? pageParam(TREND_RANGE_OUTPUT.key) : null });
    return { page };
  };
  return <HwTimeFilterContext value={filter}><AnalysisSelectionInstances instances={publisher.instances} publishers={publisher.owners}>
    {markNotice}
    <DrillLayout fill stepOptions={stepOptions}>
      {!invalidDrill && firstType !== undefined && <DetailOpenContext value={detailOpened}>
        <MatrixSource type={firstType} types={typeIds} required={requiredMatrices}>{queries => <WorkspacePanels key={workspaceOwner} {...{ owner, step, queries, filter, typeId, motionId, moduleId, options, trend, pins, savedPanels, catalog, publisher, marks, comparisonTargets }} values={state.values} onChange={state.setValue} registerPathRange={registerPathRange} />}</MatrixSource>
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

function HeldTablePanel({ instance, instances, ...table }: {
  instance: PanelInstance;
  instances: readonly PanelInstance[];
  source: TableSelectionSource;
  local: boolean;
  onDrill: BarsProps['onDrill'];
}) {
  const { held, unread } = useMemo(() => heldOf(instance, instances), [instance, instances]);
  return <HeldAnalysisSelections held={held}><HeldWorkspaceTable {...table} inputs={instance.inputs} unread={unread} /></HeldAnalysisSelections>;
}

const declarationOf = (id: string): PanelDeclaration | undefined => Object.hasOwn(panelDeclarations, id) ? panelDeclarations[id as CatalogId] : undefined;

function settingsInstance(slot: string, declaration: PanelDeclaration | undefined, stored: PanelInstance | undefined, instances: readonly PanelInstance[]): PanelInstance {
  const instance = stored ?? newPanelInstance(slot, declaration?.id ?? slot, instances.map(instance => instance.id));
  const outputs = declaration?.outputs.flatMap(({ key, selection }) =>
    selection && !instance.outputs.some(output => output.key === key) ? [{ key, dimension: selection.dimension, shape: selection.shape }] : []);
  return outputs?.length ? { ...instance, outputs: [...instance.outputs, ...outputs] } : instance;
}

/**
 * The raw table slots in order (#2862 ②): the first two open, a saved view may hold more (R C13); two share a row of their own. Titles,
 * layout, «새 패널» and the address ownership all read this one state (R C14).
 */
function rawTables(slots: readonly { id: string; instance?: PanelInstance; item?: { id: string; disabledReason?: Text } }[]) {
  const all = slots.filter(({ item }) => item?.id === 'table' && !item.disabledReason);
  const open = all.slice(0, SAME_PANEL_MAX);
  const held = open.map(({ instance }) => instance !== undefined && holdsSelection(instance));
  const second = open[1]?.id;
  const sameMode = second !== undefined && held[0] === held[1];
  const otherMode: AddIntent['mode'] = held[0] ? 'follow' : 'hold';
  return {
    open,
    // The declared slot owns the linked pin when open, regardless of the saved order.
    pinSlot: open.find(({ id }) => id === 'table')?.id ?? open[0]?.id,
    overflow: new Set(all.slice(SAME_PANEL_MAX).map(({ id }) => id)),
    /** The address's row, page and sort belong to the first; the second keeps its own (R C7). */
    local: (id: string) => second === id,
    /** Two of one mode: the second is numbered (R C5). */
    numbered: (id: string) => sameMode && second === id,
    /** One open, or two of one mode: «새 패널» still offers the other mode, which changes the later one (R C3, C5). */
    again: open.length === 1 || sameMode ? otherMode : undefined,
  };
}

type DayPanel = typeof panelDeclarations.equipmentDays | null;

const catalogPinSlot = (config: PanelConfiguration, id: string) => config.pinSlots?.get(id) ?? id;

const catalogMarkKey = (id: CatalogId) => Object.hasOwn(CHART_MARK_KEYS, id) ? CHART_MARK_KEYS[id as keyof typeof CHART_MARK_KEYS] : undefined;
// With a verdict filter, an explicit empty selection overrides the donut's legacy followed slice.
const NO_DONUT_MARK = '[]';

function workspaceExtraPanels(config: PanelConfiguration, catalog: ReturnType<typeof panelCatalog>, step: Step, trend: string | null,
  pinned: readonly string[], dayPanel: DayPanel) {
  const added = config.kind === 'custom' ? config.added : [];
  const extras = added.filter(panel => panel.slot !== 'current' && (step !== 4 || panel.slot !== 'trend')).map(({ slot, instance, heldFrom }) => ({
    id: slot, instance, heldFrom, item: catalog.find(item => item.id === declaredPanelId(instance)),
  }));
  const autoIds = new Set([...pinned, ...(trend || step === 4 ? ['trend'] : [])]);
  // A pinned raw table uses its future instance slot even before an edit materializes it.
  const followingTable = config.followingTable ?? newFollowingTable(config);
  const taken = new Set(extras.map(extra => extra.id));
  const automatic = [...autoIds].flatMap(id => {
    const item = catalog.find(item => item.id === id);
    // The pinned raw table is the following one: it is not drawn again while a following instance is open, or when two tables already are
    // (#2862 ②). A held table alone (kept across a drill) leaves it drawn. Other panels keep their own slot rule (R C11).
    const tableInstances = extras.filter(extra => extra.item?.id === 'table');
    const tableTaken = id === 'table' && fillsTablePin(tableInstances);
    const slot = id === 'table' ? instanceSlot(followingTable) : id === 'trend' && step === 4 ? id : catalogPinSlot(config, id);
    return item && !tableTaken && !taken.has(slot) ? [{ id: slot, item, instance: undefined, heldFrom: undefined }] : [];
  });
  // When the heatmap is the primary panel, keep its saved pin or slot for the default basis.
  const extraPanels = [...extras, ...automatic].filter(({ item }) => !dayPanel || item?.id !== dayPanel.id);
  return { added, extras, automatic, extraPanels, dayPanel, followingTable };
}

const sourcePanelId = panelDeclarations.moduleMotions.id;

function selectionPublisher(config: PanelConfiguration, catalog: ReturnType<typeof panelCatalog>, step: Step, trend: string | null,
  pinned: readonly string[], dayPanel: DayPanel) {
  const work = workspaceExtraPanels(config, catalog, step, trend, pinned, dayPanel);
  const { added, extraPanels } = work;
  const sources = config.kind === 'custom' ? config.sources : [];
  const saved = [...added.map(entry => entry.instance), ...sources];
  const motionSlots = extraPanels.filter(({ item }) => item?.id === sourcePanelId && !item.disabledReason);
  const slot = motionSlots[0]?.id ?? (step === 4 ? 'current' : undefined);
  const stored = added.find(entry => entry.slot === slot)?.instance;
  const source = slot ? settingsInstance(slot, panelDeclarations.moduleMotions, stored, saved) : undefined;
  const staleOutput = source && !source.outputs.some(isEquipmentOutput);
  // Use an output-only reference without a chart, or when saving the chart would hide it or rewrite a stale output.
  const reserved = !source || isHeldSource(source) || staleOutput ? heldSourceFor({ kind: 'custom', added, sources }, { reservedOnly: true }) : undefined;
  const reservedSource = reserved?.sources.find(instance => instance.id === reserved.id);
  const instances = saved.map(instance => source?.id === instance.id ? source : instance);
  // A drawn chart still publishes its declared channel when its saved output metadata is stale.
  const live = source && staleOutput
    ? { ...newPanelInstance(source.id, sourcePanelId, instances.map(instance => instance.id)), outputs: [heldOutput] } : source;
  if (live && !instances.some(instance => instance.id === live.id)) instances.push(live);
  // A converted #2862 hold names the old output-only equipment channel. Resolve that reference for live reads only.
  const aliases = new Set(sources.filter(isHeldSource).flatMap(instance =>
    instance.outputs.filter(isEquipmentOutput).map(output => panelOutputRef(instance.id, output.key))));
  const runtime = live && aliases.size ? instances.map(instance => ({
    ...instance, inputs: instance.inputs.map(input => input.mode === 'follow' && aliases.has(input.from)
      ? { ...input, from: defaultTableInput(live).from } : input),
  })) : instances;
  const byId = new Map(runtime.map(instance => [instance.id, instance]));
  return { work, slot, source, live, reserved: reservedSource, sources: reserved?.sources ?? sources, instances: runtime, byId, aliases,
    owners: new Map([[MOTION_EQUIPMENT_KEY, live?.id ?? null]]),
    selectionHost: motionSlots.length <= 1 ? slot : undefined,
  };
}

function WorkspacePanels(props: Omit<BarsProps, 'depth' | 'previous' | 'allMotions' | 'onDrill' | 'drillOptions' | 'onOpenTrend' | 'onCompareEquipment' | 'analysisSelectionOutput' | 'highlightedValues' | 'preservePublishedSelection'> & {
  owner: string;
  options: readonly PanelOption[]; onChange: (id: string, value: string | boolean) => void;
  step: Step; trend: string | null; pins: ReturnType<typeof usePinnedPanels>;
  catalog: ReturnType<typeof panelCatalog>; publisher: ReturnType<typeof selectionPublisher>;
  savedPanels: ReturnType<typeof useWorkspacePanels>;
  marks: ReadonlyMap<string, readonly string[]>;
  comparisonTargets: readonly EquipmentComparisonTarget[];
  registerPathRange: (options: (next: MotionDrillPath) => DrillNavigationOptions) => () => void;
}) {
  const { owner, step, queries, filter, typeId, motionId, moduleId, trend, pins, savedPanels, catalog, publisher, marks } = props;
  const { pendingRemoval, deliverRemoved } = savedPanels;
  const currentViewId = savedPanels.config.viewId;
  useLayoutEffect(() => {
    if (!pendingRemoval) return;
    if (pendingRemoval.owner === owner && pendingRemoval.viewId === currentViewId) {
      deliverRemoved(owner, currentViewId);
    }
  }, [pendingRemoval, owner, currentViewId, deliverRemoved]);
  // The Module step's automatic row has its own dock identity. The catalog and saved panel instances still use the trend declaration.
  const workspaceSlot = (id: string) => step === 4 && id === 'trend' ? DEFAULT_TREND_SLOT : id;
  const common = useMessages(HW_TIME_MESSAGES);
  const workspaceText = useMessages(HW_TIME_WORKSPACE_MESSAGES);
  const { lang, tx } = useI18n();
  const [settings, setSettings] = useState<{ id: string; trigger: HTMLButtonElement; query: string } | null>(null);
  // The source choice belongs to the view visit it was made in, so another Open does not inherit it.
  const [sourceChoice, setSourceChoice] = useState<{ mode: 'runs' | 'aggregate'; visit: object } | null>(null);
  const sourceMode = sourceChoice?.visit === savedPanels.visit ? sourceChoice.mode : null;
  const [rangeDrop, setRangeDrop] = useState<{ departure: MenuPlatform['page']; arrival?: MenuPlatform['page'] } | null>(null);
  const [explained, setExplained] = useState<string | null>(null);
  const [reveal, setReveal] = useState<(NonNullable<PanelWorkspaceProps['revealRequest']> & { population?: string }) | null>(null);
  const workspaceRoot = useRef<HTMLDivElement>(null);
  const hierarchyRoot = useRef<HTMLDivElement>(null);
  const [hierarchyRequest, setHierarchyRequest] = useState<{ next: HierarchyInput; parent: string | null; motionChoices?: ReadonlySet<string> } | null>(null);
  const chooseInput = (next: HierarchyInput) => {
    const parent = next === 'module' && typeId && motionId ? `${typeId}/${motionId}` : typeId;
    const type = filter.types.find(item => item.id === typeId);
    const motionChoices = next === 'motion' && type ? new Set(pointMotions(type, moduleId).map(motion => `${type.id}/${motion}`)) : undefined;
    setHierarchyRequest({ next, parent, motionChoices });
    setReveal(current => ({ panelId: 'tree', seq: (current?.seq ?? 0) + 1, restoreHidden: true, exitMaximize: true }));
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
  // A reveal that follows the one just requested: the first table of a new pair, with the same options (R C1, R2 C1).
  const followUp = useRef<{ restoreHidden?: boolean } | null>(null);
  useEffect(() => {
    if (trend && step !== 4) setReveal(current => ({ panelId: 'trend', seq: (current?.seq ?? 0) + 1 }));
  }, [trend, step]);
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
  const context = useQueryContext();
  const { scopeId } = context;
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
  const { added, extras, automatic, extraPanels: placedPanels, dayPanel, followingTable } = publisher.work;
  // A shared highlight can reopen its known catalog chart. Custom definitions and other panel inputs are untouched.
  const addressPanels = catalog.flatMap(item => {
    const key = catalogMarkKey(item.id);
    const categorical = key && marks.has(key) && item.id !== dayPanel?.id && !placedPanels.some(panel => panel.item?.id === item.id);
    const frame = item.id === 'moduleMotions' && hasFrameMarks(pageParams(FRAME_MARK_KEY), frameTarget(item.id));
    return (categorical || frame) && !placedPanels.some(panel => panel.id === item.id)
      ? [{ id: item.id, item, instance: undefined, heldFrom: undefined }] : [];
  });
  const declaredExtras = [...placedPanels, ...addressPanels];
  const verdict = verdictCodec.decode(pageParam('verdict') ?? '');
  const date = pageParam('date');
  const target = workspaceTrendTarget({ step, typeId, motionId, moduleId, trend });
  const resolved = target ? resolveTrendTarget(filter.types, target, typeId) : undefined;
  const hasTrendPanel = declaredExtras.some(({ id, item }) => id === 'trend' && item?.requirement === undefined);
  const targetExcluded = !!resolved && !!filterExclusion(filter, resolved.type.id, resolved.moduleId, resolved.motionId);
  const hasTarget = !!resolved && !targetExcluded;
  const linked = hasTarget && hasTrendPanel && step === 4 && target === `${moduleId}/${motionId}`;
  const awayExtras = new Set(linked ? declaredExtras.filter(({ item }) => item?.id === 'distribution').map(({ id }) => id) : []);
  const extraPanels = awayExtras.size ? declaredExtras.filter(({ id }) => !awayExtras.has(id)) : declaredExtras;
  const trendParams = { moduleType: resolved?.type.id ?? '', drillModule: resolved?.moduleId ?? '', drillMotion: resolved?.motionId ?? '' };
  const motionParams = { ...trendParams, ...(verdict ? { verdict } : {}), ...(date ? { date } : {}) };
  const brushRange = readTrendBrush(pageParams);
  const trendQuery = useMenuQuery(hwTimeOverview.runs, trendParams, { enabled: !!resolved && (hasTrendPanel || (hasTarget && !!brushRange)) });
  const trendDates = useTrendRangeDates(trendQuery);
  const rangeStore = useMemo(createMotionRangeSelection, [typeId, motionId, moduleId, trendParams.moduleType, target, currentViewId, verdict, date]);
  const selectedEquipment = pageParams(MOTION_EQUIPMENT_KEY);
  const equipment = selectedEquipment.length ? [...new Set(selectedEquipment)].sort() : undefined;
  const revealPopulation = JSON.stringify([owner, context, linked, motionParams, step, currentViewId, selectedEquipment]);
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
  const { registerPathRange } = props;
  useLayoutEffect(() => registerPathRange(rangeOptions), [registerPathRange, rangeOptions]);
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
  // «붙잡기» (#2862): each held table reads its own values (R C4); a chart a held value came from stays while it holds (R C7).
  const savedInstances = useMemo(() => savedPanels.config.kind === 'custom'
    ? [...savedPanels.config.added.map(panel => panel.instance), ...savedPanels.config.sources] : [], [savedPanels.config]);
  const sources = savedPanels.config.kind === 'custom' ? savedPanels.config.sources : [];
  const tables = rawTables(extraPanels);
  const firstTable = tables.open[0];
  const primaryTable = firstTable && (!firstTable.instance || !holdsSelection(firstTable.instance)) ? firstTable.id : undefined;
  const temporaryTable = !primaryTable && sourceMode !== null && (hasTarget || sourceMode === 'aggregate');
  const runTableSlot = primaryTable ?? 'run-source';
  const showingRuns = sourceMode === 'runs' && motionLink !== undefined;
  const stackRawTable = ((step === 4 || linked) && tables.open.length > 0) || temporaryTable;
  const linkedTableStack = linked && stackRawTable;
  useEffect(() => {
    const pending = followUp.current;
    if (pending === null) return;
    followUp.current = null;
    if (reveal?.population !== revealPopulation) return;
    // Found in the new configuration: making the pinned table an instance can move it to a free slot (R2 C1).
    const first = tables.open.find(({ id }) => id !== reveal?.panelId)?.id;
    if (first !== undefined) setReveal(current => ({
      panelId: first, seq: (current?.seq ?? 0) + 1, ...pending, focus: true, population: revealPopulation,
    }));
  }, [reveal, revealPopulation, tables.open]);
  const heldSlots = extras.filter(({ id, instance, item }) => item?.id === 'table' && holdsSelection(instance) && !tables.overflow.has(id));
  const keptSources = new Set(heldSlots.flatMap(({ heldFrom }) => heldFrom ? [heldFrom] : []));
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
  const { slot: sourceSlot, source: chartSource, live, reserved, sources: draftSources, selectionHost } = publisher;
  const sourceId = live?.id;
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
    setReveal(current => ({ panelId: 'trend', seq: (current?.seq ?? 0) + 1 }));
  };
  const readTableSelection = useAnalysisSelectionReader(panelDeclarations.table.id);
  const followingTables = tables.open.map(({ id, instance }) => {
    if (instance && holdsSelection(instance)) return { id };
    const implicit = added.some(entry => entry.slot === id && entry.implicitFollow);
    const inputs = !implicit && instance ? publisher.byId.get(instance.id)?.inputs : undefined;
    // Without a chart, an output-only reference reads the declaration's URL channel.
    const urlInput = live ? undefined : inputs?.find(input => input.mode === 'follow'
      && input.key === MOTION_EQUIPMENT_KEY && publisher.aliases.has(input.from));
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
  const heldBadge = (instance: PanelInstance) => {
    const { unread, count } = heldOf(instance, savedInstances);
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
  const restoredPrimary = added.find(panel => panel.slot === 'current')?.instance;
  const currentDeclaration = step === 4 && restoredPrimary ? declaredPanelId(restoredPrimary) : undefined;
  const barInputs = { queries, typeId, motionId, moduleId, filter, values: props.values, onOpenTrend, onDrill, drillOptions, onCompareEquipment: compareEquipment };
  const selectionNote = (reason: NoticeReason) => <SelectionNotice
    reason={reason} link={motionLink} equipment={!!equipment} requestedRange={!!brushRange} />;
  const changeSource = (mode: 'runs' | 'aggregate') => {
    setSourceChoice(mode === 'aggregate' && !primaryTable && tables.open.length > 0 ? null : { mode, visit: savedPanels.visit });
    const destination = mode === 'aggregate' && !primaryTable ? firstTable?.id ?? runTableSlot : runTableSlot;
    setReveal(current => ({ panelId: destination, seq: (current?.seq ?? 0) + 1, focus: true, restoreHidden: true, exitMaximize: true }));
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
    heldTable?: PanelInstance; secondTable?: boolean; tableIndex?: number; preview?: boolean;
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
          sharedTrendQuery={resolved && id === 'trend' ? trendQuery : undefined}
          defaultOverlay={linked} selectionNotice={preview ? undefined : selectionNote('trend')}
          motionLink={id === 'trend' ? motionLink : undefined} /> : <PanelNotice title={tx(P.noTarget)} />;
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
        if (heldTable) return <HeldTablePanel instance={heldTable} instances={savedInstances} local={secondTable} source={tableSource} onDrill={drillFromTable} />;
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
    onRemove: () => setSourceChoice(null),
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
  const holdDrop = (id: string): WorkspaceRole['analysisSelectionDrop'] => ({
    reason: chip => {
      const plan = savedPanels.planHold(id, chip, selectionHost);
      if (plan.kind === 'held') return;
      if (plan.reason === 'panelsFull') return limitReason;
      const message = HW_TIME_WORKSPACE_MESSAGES[plan.reason];
      const params = { max: PANEL_INSTANCE_INPUTS_MAX };
      return { ko: formatText(message, 'ko', params), en: formatText(message, 'en', params) };
    },
    onDrop: chip => {
      // Clear the pin when holding the only table so it does not open a replacement following table.
      savedPanels.holdTable(id, chip, { from: selectionHost, clearPin: tables.open.length === 1 && pins.isPinned('table') });
    },
  });
  /** One panel beyond the step's own, under its catalog slot id. */
  const extraRole = ({ id, instance, item }: (typeof extraPanels)[number]): WorkspaceAddedRole => {
    const keep = keptSources.has(id) || (instance && holdsFrom(added, instance.id)) ? { reason: HW_TIME_WORKSPACE_MESSAGES.heldSource } : undefined;
    const fromAddress = addressPanels.some(panel => panel.id === id);
    const markKey = item && extraPanels.find(panel => panel.item?.id === item.id)?.id === id ? catalogMarkKey(item.id) : undefined;
    const retainPanel = fromAddress && item ? () => { savedPanels.add(item.id); } : undefined;
    const markSelection = markKey ? marksFor(markKey, retainPanel) : undefined;
    const onRemove = instance || fromAddress ? () => {
      const frameMarks = pageParams(FRAME_MARK_KEY);
      let remainingFrameMarks: readonly string[] | undefined;
      if (item?.id === 'trend') remainingFrameMarks = withoutFrameMarks(frameMarks, target => isTrendFrameForSlot(target, id));
      if (item?.id === 'moduleMotions') {
        const ownTarget = frameTarget(id);
        remainingFrameMarks = withoutFrameMarks(frameMarks, target => target === ownTarget);
      }
      const clearsMarks = markKey !== undefined || remainingFrameMarks !== undefined;
      const markPatch = {
        ...(markKey ? { [markKey]: null } : {}),
        ...(remainingFrameMarks ? { [FRAME_MARK_KEY]: remainingFrameMarks } : {}),
      };
      if (!instance) {
        if (clearsMarks) setPage(markPatch);
        return;
      }
      savedPanels.remove(instance.id);
      if (item?.id === 'table') {
        const remaining = extraPanels.filter(extra => extra.item?.id === 'table' && extra.id !== id);
        // Keep the pin when a remaining table satisfies it. Otherwise the pin would open a replacement.
        if (!fillsTablePin(remaining)) pins.unpin('table');
      } else if (id === 'trend' && trend) {
        const remainingPins = pins.pinned.filter(pin => pin !== id);
        const dropsRange = !!brushRange || !!rangeStore.read().local;
        setPage({ ...markPatch, trend: null, [TREND_RANGE_OUTPUT.key]: null, pins: remainingPins.length > 0 ? remainingPins : null }, {
          onWritten: dropsRange ? () => {
            rangeStore.setLocal(null);
            reportRangeDrop();
          } : undefined,
        });
        return;
      } else if (item && catalogPinSlot(savedPanels.config, item.id) === id) {
        savedPanels.forgetPin(item.id);
        if (clearsMarks && pins.isPinned(item.id)) {
          const remainingPins = pins.pinned.filter(pin => pin !== item.id);
          setPage({ ...markPatch, pins: remainingPins.length > 0 ? remainingPins : null });
          return;
        }
        pins.unpin(item.id);
      }
      if (clearsMarks) setPage(markPatch);
    } : undefined;
    if (instance?.source.kind === 'chart') {
      const { config } = instance.source;
      const read = readChartPanel(HW_TIME_CHART_FIELDS, instance, can);
      return { id, icon: ChartNoAxesCombined, title: read.status === 'ok' ? read.title : { ko: instance.id, en: instance.id }, height: 360, minWidth: 200,
        onRemove, keep, onOpenSettings: openSettings(id), render: () => <NoticedBody notice={selectionNote('conditions')}>
          <ChartPanel instance={instance} config={config} read={read} matrix={typeId ? queries[typeId] : undefined} drill={{ moduleType: typeId, drillModule: moduleId, drillMotion: motionId }} filter={filter} />
        </NoticedBody> };
    }
    const overflow = tables.overflow.has(id);
    if (!item || overflow) {
      const panel = (instance && declaredPanelId(instance)) ?? instance?.id ?? id;
      const reason = overflow ? workspaceText('samePanelMax', { max: SAME_PANEL_MAX })
        : workspaceText(!instance || instance.source.kind === 'declared' ? 'missingPanel' : 'unsupportedPanel', { id: panel });
      return { id, title: item?.title ?? { ko: panel, en: panel }, float: false, collapse: false,
        onRemove, keep, onOpenSettings: overflow ? undefined : openSettings(id),
        render: () => <NoticedBody notice={selectionNote('conditions')}><PanelNotice title={reason} /></NoticedBody> };
    }
    const panel = item.id;
    // One table mode per slot: held tables read their own values (R C4), the rest follow the URL.
    const heldTable = panel === 'table' && instance && holdsSelection(instance) ? instance : undefined;
    const secondTable = tables.local(id);
    const tableIndex = followingTables.findIndex(table => table.id === id);
    // A held table is named apart from the following one; two of one mode are numbered (R C5).
    const both = (message: Text, text: Text): Text => ({ ko: formatText(message, 'ko', { panel: text.ko }), en: formatText(message, 'en', { panel: text.en }) });
    const base = heldTable ? both(HW_TIME_WORKSPACE_MESSAGES.heldTitle, item.title) : item.title;
    const title = tables.numbered(id) ? both(HW_TIME_WORKSPACE_MESSAGES.secondTitle, base) : base;
    const isRawTable = rawTableIds.has(id);
    const ownRow = isRawTable ? RAW_TABLE_ROW : step === 4 && panel === 'trend' ? 'below' : undefined;
    const badge = heldTable ? heldBadge(heldTable) : badges[tableIndex];
    const canPin = panel === 'table' ? tables.pinSlot === id : catalogPinSlot(savedPanels.config, panel) === id;
    let height = 360;
    if (isRawTable) height = RAW_TABLE_STACK_HEIGHTS.table;
    if (linkedTableStack && id === 'trend') height = RAW_TABLE_STACK_HEIGHTS.trend;
    return { id, declarationId: panel, icon: ChartNoAxesCombined, title, placement: ownRow, preserveStackRowHeight: ownRow && true, height, minWidth: 200,
      onRemove,
      badge: showingRuns && id === primaryTable ? undefined : badge,
      keep,
      onOpenSettings: openSettings(id),
      analysisSelectionDrop: isRawTable ? holdDrop(id) : undefined,
      menuItems: heldSlots.some(slot => slot.id === id)
        ? () => [{ id: 'follow', label: HW_TIME_WORKSPACE_MESSAGES.followInstead, onSelect: () => savedPanels.follow(id) }] : undefined,
      pin: canPin ? { pinned: pins.isPinned(panel), onToggle: () => {
        const unpinning = pins.isPinned(panel);
        // A panel shown only by its pin is the following one: it stays as a following instance, beside a held table too (R2 C11).
        const automaticPin = automatic.find(extra => extra.item.id === panel);
        const result = savedPanels.add(panel, automaticPin ? { mode: 'follow' } : undefined, {
          pin: !unpinning,
          targetSlot: panel === 'table' ? undefined : automaticPin?.id ?? id,
        });
        if (!result.ok) toast(limitReason[lang], { tone: 'warning' });
        // Unpinning still takes effect when there is no room to keep the instance (R C2, C11).
        if (result.ok || unpinning) pins.toggle(panel);
      } } : undefined,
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
  const storedPanel = added.find(panel => panel.slot === settingsPanel?.id)?.instance;
  const declarationId = (storedPanel && declaredPanelId(storedPanel))
    ?? extraPanels.find(panel => panel.id === settingsPanel?.id)?.item?.id ?? (currentHostsSelection && settingsPanel?.id === 'current' ? sourcePanelId : '');
  const declaration = declarationOf(declarationId);
  const instanceAt = (slot: string, declaration: PanelDeclaration | undefined) =>
    settingsInstance(slot, declaration, added.find(panel => panel.slot === slot)?.instance
      ?? (declaration?.id === 'table' && slot === instanceSlot(followingTable) ? followingTable : undefined), savedInstances);
  const selectionSource = reserved ?? chartSource;
  const isReservedPublisher = (panel: PanelInstance) => draftSources.includes(panel) && isHeldSource(panel);
  const selected = settingsPanel && instanceAt(settingsPanel.id, declaration);
  const implicit = selected && added.find(panel => panel.instance.id === selected.id)?.implicitFollow;
  const drawerPanel = selected && implicit && selectionSource ? { ...selected, inputs: [defaultTableInput(selectionSource)] } : selected;
  const instance = selected && isHeldSource(selected) ? storedPanel : drawerPanel;
  const drawerInstances = new Map(settingsPanel ? savedInstances.map(panel => [panel.id, panel]) : []);
  if (selectionSource) drawerInstances.set(selectionSource.id, selectionSource);
  if (instance) drawerInstances.set(instance.id, instance);
  const renderedPanel = (instance: PanelInstance) => {
    const slot = instance.id === selectionSource?.id ? sourceSlot : added.find(entry => entry.instance.id === instance.id)?.slot;
    return settingsPanels.find(panel => panel.id === slot);
  };
  const outputDeclaration = (panel: PanelInstance, key: string) => {
    const declarationId = declaredPanelId(panel);
    return declarationId === undefined ? undefined : declarationOf(declarationId)?.outputs.find(output => output.key === key)?.selection;
  };
  const settingsConfig = (slot: string, updated: PanelInstance): CustomPanels => {
    const entries = new Map(added.map(panel => [panel.instance.id, panel]));
    const editedInstances = [updated, ...added.filter(panel => panel.instance.id !== updated.id).map(panel => panel.instance)];
    if (!reserved && chartSource && sourceSlot && namesInstance(editedInstances, chartSource.id)) {
      entries.set(chartSource.id, { ...entries.get(chartSource.id), slot: sourceSlot, instance: chartSource });
    }
    const previous = entries.get(updated.id);
    const before = instance?.inputs.find(input => input.key === MOTION_EQUIPMENT_KEY);
    const after = updated.inputs.find(input => input.key === MOTION_EQUIPMENT_KEY);
    let entry: AddedPanel = { slot, instance: updated, heldFrom: previous?.heldFrom, ...(previous?.pinned && { pinned: previous.pinned }) };
    if (declaration?.id === panelDeclarations.table.id && after?.mode !== 'hold') entry = { slot, instance: updated };
    if (declaration?.id === panelDeclarations.table.id && before?.mode !== 'hold' && after?.mode === 'hold') {
      const held = heldTableInput(after);
      const writer = [...drawerInstances.values()].find(panel => panel.outputs.some(output => panelOutputRef(panel.id, output.key) === after.from));
      const heldFrom = writer && (renderedPanel(writer)?.id ?? (isReservedPublisher(writer) ? selectionHost : undefined));
      entry = { slot, heldFrom, instance: { ...updated, inputs: updated.inputs.map(input => input === after ? held : input) } };
    }
    entries.set(updated.id, entry);
    return { ...savedPanels.config, kind: 'custom', added: [...entries.values()], sources: draftSources };
  };
  const editSettings = (next: MenuViewPanels, { section }: { section: PanelSettingsSection }) => {
    const updated = next.instances.find(panel => panel.id === instance?.id);
    if (!updated || !settingsPanel) return;
    const config = settingsConfig(settingsPanel.id, updated);
    const retained = new Set(next.instances.map(panel => panel.id));
    // «매핑»·«모양» replace only a chart's source; only a «연결» edit changes connections (the drawer names the section, #3124).
    savedPanels.editConnections({ ...config, sources: config.sources.filter(source => retained.has(source.id)) }, { connections: section === 'connections' });
  };

  /** Adds and reveals; returns the slot it opened (for the «새 패널» focus hand-off) or nothing when the saved panels would be too many. */
  const addPanel = (id: string, pin: boolean, options?: { restoreHidden: boolean }, intent?: AddIntent): string | undefined => {
    // A pinned panel shows without an instance; a hold or explicit follow makes it one first, so a second instance can sit beside it (#2862 ②).
    const pinnedOnly = intent !== undefined && automatic.some(panel => panel.item.id === id);
    const result = savedPanels.add(id, intent, { materialize: pinnedOnly, pin });
    if (!result.ok) {
      toast(limitReason[lang], { tone: 'warning' });
      return undefined;
    }
    if (pin) pins.pin(id);
    // The slot added or changed is shown first (it leaves a maximized panel or comes back from hidden); when it makes a new pair, the first
    // table is brought forward next, so both read at once (R C1).
    const [first, second] = tables.open;
    followUp.current = id === 'table' && first && !second && first.id !== result.slot ? { ...options } : null;
    const rawTable = id === 'table';
    setReveal(current => ({ panelId: result.slot, seq: (current?.seq ?? 0) + 1, ...options,
      ...(rawTable && { focus: true, restoreHidden: true, exitMaximize: true, population: revealPopulation }),
    }));
    return workspaceSlot(result.slot);
  };
  /** A chart made from settings keeps «추가하면 고정» on its own entry: it is not a catalog panel, so the `pins` key does not hold it. */
  const addChart = (chart: PanelInstance, pin: boolean) => {
    const result = savedPanels.addChart(chart, { pin });
    if (!result.ok) toast(limitReason[lang], { tone: 'warning' });
    else setReveal(current => ({ panelId: result.slot, seq: (current?.seq ?? 0) + 1 }));
  };
  const visibleCatalog = linked ? catalog.filter(item => item.id !== 'trend' && item.id !== 'distribution') : catalog;
  const toolbarCatalog = visibleCatalog.map(item => {
    const requirement = item.requirement;
    if (requirement) {
      const fact = unavailableHierarchyInput(requirement.next, filter.moduleType, motionId, moduleId);
      return fact ? { ...item, disabledReason: fact, shortDisabledReason: fact, requirement: undefined } : item;
    }
    return savedPanels.additionOverflows(item.id) ? { ...item, disabledReason: limitReason } : item;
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
    scope: JSON.stringify([scopeId, savedPanels.config.viewId]),
    added: extraRoles.filter(role => role !== moduleTrend), away: [...awayExtras], removed: savedPanels.removed,
    reveal: reveal && (reveal.population === undefined || reveal.population === revealPopulation)
      ? { ...reveal, panelId: workspaceSlot(reveal.panelId) } : null,
    recipe: (panel: string, slot: string) => declarationOf(panel) ? () => setExplained(slot === DEFAULT_TREND_SLOT ? 'trend' : slot) : undefined,
    toolbar: <>
      {/* #3999 (owner decision 2A): these options change every panel, so they sit in the workspace row, folded. */}
      <PanelOptions collapsed options={props.options} values={props.values} onChange={props.onChange} />
      <PanelAddMenu items={toolbarCatalog} preview={item => {
        const declared = toolbarCatalog.find(panel => panel.id === item.id);
        return declared && renderCatalogPanel(declared, declared.id, { preview: true });
      }} reasonAction={item => {
        const next = toolbarRequirements.get(item.id as CatalogId);
        return next ? { label: hierarchyChoice[next], onSelect: () => chooseInput(next) } : undefined;
      }} shown={[...settingsPanels.map(panel => panel.id === 'current' && dayPanel ? dayPanel.id : panel.id), ...(tables.open.length ? ['table'] : [])]}
        chartFields={HW_TIME_CHART_FIELDS} existingIds={[...savedInstances.map(panel => panel.id), followingTable.id]}
        onAdd={(id, pin, chart) => { if (chart) addChart(chart, pin); else addPanel(id, pin); }} />
    </>,
    addition: { items: additionItems, hold: true, returnsOpened: true, onAdd: draft => {
      // Follow reads the URL selection so later picks also apply; hold keeps the draft's inputs (#2862).
      const [, panelId] = draft.source.split('/');
      if (!panelId || !declarationOf(panelId)) return;
      return addPanel(panelId, pins.isPinned(panelId), { restoreHidden: true }, draft.mode === 'hold' ? { mode: 'hold', held: draft.inputs, from: selectionHost } : { mode: 'follow' });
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
    {savedPanels.config.kind === 'unreadable' && <StateMessage compact tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />} title={workspaceText('unreadablePanels')} />}
    {settings && settingsPanel && instance && <PanelSettingsDrawer key={settings.id} title={settingsPanel.title} panel={instance}
      value={{ version: 1, instances: [...drawerInstances.values()] }} trigger={settings.trigger} onClose={() => setSettings(null)}
      projectCandidate={updated => savedPanels.project(settingsConfig(settingsPanel.id, updated), { acrossSteps: true })}
      validateCandidate={candidate => exceedsPanelLimit(candidate) ? limitReason : undefined}
      mapping={instance.source.kind === 'chart' ? { fields: HW_TIME_CHART_FIELDS, granted: can } : undefined} onValidationChange={savedPanels.setSaveBlocked}
      declaredInputs={[...declaration?.queryInputs.page ?? [], ...declaration?.displayInputs.page ?? []]}
      sourceReference={key => {
        if (declaration?.id !== panelDeclarations.table.id || key !== MOTION_EQUIPMENT_KEY || !selectionSource) return;
        const expected = outputDeclaration(selectionSource, key);
        const output = selectionSource.outputs.find(output => output.key === key);
        if (output && output.shape === expected?.shape && output.dimension === expected.dimension) return panelOutputRef(selectionSource.id, key);
      }}
      sourceTitle={panel => renderedPanel(panel)?.title} outputLabel={({ panel, output }) => outputDeclaration(panel, output.key)?.label}
      selectionOf={({ panel, output }) => {
        // The output-only source records the equipment channel for «새 패널» holds.
        // Once following, it reads the same live channel as the active publisher.
        if (isReservedPublisher(panel)) {
          if (selectionSource && isEquipmentOutput(output)) {
            return parseAnalysisSelection(output.shape, pageParams(output.key));
          }
          return null;
        }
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
      <FilterNoticeScope filter={filter}><PanelWorkspace {...panelWorkspace} /></FilterNoticeScope>
    </div>
    {from && to && activeComparison && <EquipmentComparisonPanel subjects={comparisons} active={activeComparison} from={from} to={to}
      onSelect={active => setPage({ [COMPARE_ACTIVE_KEY]: active })}
      onClose={() => {
        const index = comparisonIds.indexOf(activeComparison);
        const remaining = comparisonIds.filter(id => id !== activeComparison);
        writeComparison(remaining, remaining[index] ?? remaining.at(-1));
      }} />}
  </div>;
}
