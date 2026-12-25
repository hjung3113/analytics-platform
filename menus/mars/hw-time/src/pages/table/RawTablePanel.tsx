import type { TextParams } from '@ap/kernel';
import { useMessages, formatText } from '@ap/kernel';
import { HW_TIME_MESSAGES } from '../../messages';
import { panelDeclarations } from '../analysis/panelDeclaration';
/**
 * HW Time raw table (ADR-0078): paging, export and a detail drawer over existing SDK pieces.
 * In the linked workspace, raw rows stay at the root grain and can be filtered by the declared analysis selection.
 * Standalone consumers follow the §12.7 drill level; entry is a visible `<값> 들어가기` button in a series cell.
 * Export belongs to the table (`export` bundle). The drawer reuses the shared stack and trend panels with that one row.
 */
import { ChevronRight, Inbox, PanelRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useI18n, useMenuFetch, usePlatform, useQueryContext, type PageProps } from '@ap/kernel';
import {
  LoadingBlock, encodeTableSort, PageKeyWarning, PlatformDataTable, QueryView, RowAction, StateMessage, TableUrlWarning, useTableUrlState, type PlatformColumn, type TableUrlState,
  usePanelPreview,
} from '@ap/components';
import { StatusBadge } from '@ap/ui';
import { useHwTimeFilterContext } from '../../shared/HwTimeFilterContext';
import { useHwTimeDrillRules } from '../../shared/useHwTimeDrillRules';
import { modulesForMotion } from '../../shared/hierarchy';
import { filterRow } from '../../shared/filterData';
import { worstJudgement } from '../../shared/JudgementSummary';
import { checkedHtmJudgement, htmStatusText, htmStatusView } from '../../shared/htm';
import { MOTION_EQUIPMENT_KEY, hwTime, isHwTimeTrendId, type HtmJudgement, type HwTimeLevelData, type HwTimeRow, type HwTimeTableRow } from '../../endpoints';
import { MOTION_BASIS_KEY } from '../../shared/historySummary';
import { shownDrill } from '../../shared/shownDrill';
import { useStableCallback } from '../../shared/useStableCallback';
import { useHwTimeLevel } from '../../shared/data';
import { rowIdLabel } from '../../shared/format';
import { TableRowDetailDrawer, TableRowMissing } from './TableRowDetailDrawer';
import {
  auxiliaryText, columnSizeOf, drillParams, exportFilterSummary, exportNumber, exportParams, levelOf, levelRowsOf, seriesColumnId, sortFields, unitOf, valueText, type TableLevel,
} from './tableData';
import { formatPeriod, isAnswered } from '@ap/contracts';

const NO_ROWS: HwTimeRow[] = [];

function ownValue(values: Readonly<Record<string, number | null>>, id: string): number | null {
  return Object.hasOwn(values, id) ? (values[id] ?? null) : null;
}

function EnterButton({ ko, value, onClick }: { ko: boolean; value: string; onClick: () => void }) {
  const m = (key: keyof typeof HW_TIME_MESSAGES, params?: TextParams) => formatText(HW_TIME_MESSAGES[key], (ko ? 'ko' : 'en'), params);
  return <button type="button" aria-label={m('tablePageEnter', { value: String(value) })} onClick={onClick}
    className="inline-flex size-6 items-center justify-center rounded-sm text-text-secondary hover:bg-surface-sunken hover:text-text-primary">
    <ChevronRight className="size-3.5" aria-hidden />
  </button>;
}

export function useRawTableColumns(level: TableLevel, motion: string | null, activeSeries: readonly string[], { projected = false, enter }: { projected?: boolean; enter?: (value: string) => void } = {}) {
  const m = useMessages(HW_TIME_MESSAGES);
  const { lang } = useI18n();
  return useMemo<PlatformColumn<HwTimeTableRow>[]>(() => {
    const project = (row: HwTimeTableRow) => projected ? filterRow(row, activeSeries) : row;
    const rowVerdict = (row: HwTimeTableRow) => {
      if (row.auxiliary) return undefined;
      const visible = project(row);
      if (level === 0) return worstJudgement(visible.judgements);
      const judgements = new Map<string, HtmJudgement>(
        Object.entries(visible.judgements ?? {}).filter(([id]) => activeSeries.includes(id) && (level !== 2 || id === motion)),
      );
      for (const [id, value] of Object.entries(visible.values)) {
        if (activeSeries.includes(id) && (level !== 2 || id === motion) && value === null) {
          judgements.set(id, checkedHtmJudgement(visible.judgements, id));
        }
      }
      return worstJudgement([...judgements.values()]);
    };
    const unit = unitOf(lang);
    const size = columnSizeOf(level);
    const series: PlatformColumn<HwTimeTableRow>[] = activeSeries.filter(id => level !== 2 || id === motion).map(id => ({
      id: seriesColumnId(id), header: `${id} (${unit})`, align: 'right', size: size.value,
      value: row => ownValue(project(row).values, id),
      cell: row => row.auxiliary ? null : <span className="inline-flex items-center justify-end gap-1">
        <span className="tabular whitespace-nowrap">{valueText(ownValue(project(row).values, id), lang)}</span>
        {level < 2 && enter && <EnterButton ko={(lang === 'ko')} value={id} onClick={() => enter(id)} />}
      </span>,
      exportValue: row => row.auxiliary ? null : exportNumber(ownValue(project(row).values, id), lang),
    }));
    return [
      { id: 'equipmentId', header: 'EquipmentID', size: size.equipmentId, cell: row => <span className="t-mono">{row.equipmentId}</span> },
      ...(level === 0 ? [] : [{
        id: 'subItem', header: m('tablePageSubItem'), size: size.subItem,
        value: (row: HwTimeTableRow) => row.auxiliary ? auxiliaryText(row, lang) : row.subItem ?? '',
        cell: (row: HwTimeTableRow) => <span className="t-mono">{row.auxiliary ? auxiliaryText(row, lang) : row.subItem}</span>,
      }]),
      ...series,
      {
        id: 'judgement', header: m('judgement'), size: 160, sortable: false,
        value: row => { const judgement = rowVerdict(row); return judgement ? htmStatusText(judgement, lang) : ''; },
        cell: row => {
          const judgement = rowVerdict(row);
          if (!judgement) return null;
          const status = htmStatusView(judgement, lang);
          return <StatusBadge tone={status?.tone ?? 'neutral'} className="min-w-0 whitespace-normal">{htmStatusText(judgement, lang)}</StatusBadge>;
        },
      },
      {
        id: 'total', header: `${m('tablePageTotal')} (${unit})`, align: 'right', size: size.total,
        value: row => project(row).total,
        cell: row => row.auxiliary ? null : <span className="tabular whitespace-nowrap">{valueText(project(row).total, lang)}</span>,
        exportValue: row => row.auxiliary ? null : exportNumber(project(row).total, lang),
      },
    ];
  }, [m, lang, level, motion, projected, activeSeries, enter]);
}

const NO_SERIES: readonly string[] = [];
const FOCUS_RULE = [{ key: 'focus', label: HW_TIME_MESSAGES.tablePageOpenRow, valid: isHwTimeTrendId }];
const NO_FOCUS_RULE: typeof FOCUS_RULE = [];

export default function RawTablePanel({ linked = false, equipment, highlightedRowIds, local = false, addressFocusOwner = 'table', onOpenFocus, onDrill }: PageProps & {
  linked?: boolean;
  equipment?: readonly string[];
  highlightedRowIds?: readonly string[];
  /** A second raw table on the screen (#2862 ②): its open row and paging stay in this panel, so the address's `focus`/`page`/`sort` belong to the first. */
  local?: boolean;
  /** AnalysisWorkspace renders the address-driven drawer beside its panels. */
  addressFocusOwner?: 'table' | 'workspace';
  /** Told on each row open when the workspace renders the drawer, so a repeated open of the same row registers it again (#3662). */
  onOpenFocus?: () => void;
  /** The analysis workspace owns the range and writes it with the destination drill. */
  onDrill?: (id: string) => void;
}) {
  const preview = usePanelPreview();
  const m = useMessages(HW_TIME_MESSAGES);
  const { lang } = useI18n();
  const { pageParam, setPage } = usePlatform();
  const { from, to } = useQueryContext();
  const period = from && to ? formatPeriod(from, to, lang) : undefined;
  const [beforePeriod, afterPeriod] = HW_TIME_MESSAGES.tablePageQueryPeriod[lang].split('{period}');
  const filter = useHwTimeFilterContext();
  const module = linked ? null : pageParam('drillModule');
  const motion = linked ? null : pageParam('drillMotion');
  const level = levelOf(module, motion);
  const checkedSeries = level === 0
    ? filter?.modules
    : filter?.motions && module && filter.moduleType
      ? filter.motions.filter(id => modulesForMotion(filter.moduleType, id).includes(module))
      : filter?.motions;
  const queryDrill = { ...drillParams(module, motion), ...(filter?.moduleType ? { moduleType: filter.moduleType.id } : {}), ...(equipment ? { [MOTION_EQUIPMENT_KEY]: equipment } : {}) };
  const [localFocus, setLocalFocus] = useState<string | null>(null);
  const focus = local ? localFocus : pageParam('focus');
  const setFocus = (id: string | null) => { if (local) setLocalFocus(id); else setPage({ focus: id }); };
  // Each row open brings its detail in front again, even for the row already open (#3662): it takes the slot from panel settings.
  const [opens, setOpens] = useState(0);
  const openRow = (id: string) => {
    setFocus(id);
    if (addressFocusOwner === 'workspace' && !local) onOpenFocus?.();
    else setOpens(count => count + 1);
  };
  // A local table, and the first table in the workspace, leave the address's `focus` to the workspace (#2862 ② R C7).
  const focusKeys = useHwTimeDrillRules(filter?.types, local || addressFocusOwner === 'workspace' ? NO_FOCUS_RULE : FOCUS_RULE);
  const pages = useMenuFetch(hwTime.tableRows);
  const exports = useMenuFetch(hwTime.exportRows);

  // The level response gives the empty/partial states and the drawer's row at every level; the table pages through its own fetch.
  const levelQ = useHwTimeLevel(queryDrill, !focusKeys.invalid);
  // The row counts below describe the kept level result (#1365): they name the Module/Motion it was loaded with.
  const kept = shownDrill(levelQ, drillParams(module, motion));
  const response: HwTimeLevelData | null = levelQ.response && isAnswered(levelQ.response.outcome) && !(linked && levelQ.showingPrevious) ? levelQ.response.data : null;
  const resultSeries = (response?.level === 2 ? response.detail?.series : response?.series)?.map(series => series.id);
  const activeSeries = checkedSeries ?? resultSeries ?? NO_SERIES;
  const sortSeries = (level === 0 ? filter?.moduleType?.modules : filter?.moduleType?.motions) ?? resultSeries ?? NO_SERIES;
  const sortKeys = sortFields(level === 2 ? sortSeries.filter(id => id === motion) : sortSeries, level);
  const tableState = useTableUrlState([...sortKeys.keys()]);
  const serverSorting = (sorting: TableUrlState['sorting']) => sorting.map(sort => ({ ...sort, id: sortKeys.get(sort.id) ?? sort.id }));
  // Chart-only sort values from old steps/compare links are ignored, not rejected as malformed table sorts.
  const legacyChartSort = linked && ['total-desc', 'total-asc'].includes(pageParam('sort') ?? '');
  const { sentences, parsedPage } = tableState;
  // A local table keeps page and one-column sort in this panel, under the same single-sort contract as the address (R C12).
  const [localState, setLocalState] = useState<Pick<TableUrlState, 'page' | 'sorting'> & { query: string }>({ page: null, sorting: [], query: '' });
  // The page owns its resets (TableUrlState): a new query starts the local table on its first page again.
  const queryKey = JSON.stringify(queryDrill);
  if (local && localState.query !== queryKey) setLocalState(current => ({ ...current, page: current.query === '' ? current.page : null, query: queryKey }));
  const tableInvalid = (!local || preview) && (legacyChartSort ? !parsedPage.ok : tableState.invalid);
  const addressState: TableUrlState | undefined = legacyChartSort && parsedPage.ok ? {
    page: parsedPage.page === 1 ? null : parsedPage.page, sorting: [],
    onChange: ({ page, sorting }, reason) => setPage({ sort: encodeTableSort(sorting), page: page === null ? null : String(page) }, { replace: reason === 'clamp' }),
  } : tableState.urlState;
  // The SDK keeps automatic writes local in preview mode. Start from the first table's sort, with its page reset.
  const urlState: TableUrlState | undefined = preview ? (addressState && { ...addressState, page: null })
    : local ? { page: localState.page, sorting: localState.sorting, onChange: ({ page, sorting }) => setLocalState(current => ({ ...current, page, sorting })) }
      : addressState;

  const listed = response ? levelRowsOf(response) : NO_ROWS;
  const dataRows = listed.filter(row => !row.auxiliary);
  const partial = dataRows.filter(row => Object.values(row.values).some(value => value === null)).length;
  const emptyDetail = level === 2 && response !== null && dataRows.length === 0;
  const drawerFocus = addressFocusOwner === 'workspace' && !local ? null : focus;
  const focusRow = drawerFocus === null ? undefined : dataRows.find(row => row.id === drawerFocus);
  // The workspace reports an empty level summary separately from its paged table.
  const levelFailure = levelQ.response && !isAnswered(levelQ.response.outcome) ? levelQ.response : null;
  const localDrawerShowsLevel = local && drawerFocus !== null && response === null;
  const showLevelNotice = levelFailure || (linked && levelQ.response?.outcome === 'empty' && !levelQ.showingPrevious && !emptyDetail && !localDrawerShowsLevel);

  // The raw table's Module action follows the same type → Motion → Module path as the charts.
  const responseType = !levelQ.showingPrevious && resultSeries?.length ? response?.moduleType : undefined;
  const enter = useStableCallback((value: string) => {
    const type = filter?.types.find(type => type.id === filter.moduleType?.id && type.modules.includes(value));
    const typeId = type?.id ?? responseType;
    if (!typeId) return;
    const selectedMotion = pageParam('drillMotion');
    const motion = selectedMotion && modulesForMotion(type, selectedMotion).includes(value) ? selectedMotion : null;
    // A Module needs a Motion now: first open its type when no compatible Motion has been chosen.
    if (onDrill) {
      onDrill(motion ? `${typeId}/${motion}/${value}` : typeId);
      return;
    }
    setPage({ moduleType: typeId, drillMotion: motion, drillModule: motion ? value : null, row: null, trend: null, focus: null,
      [MOTION_BASIS_KEY]: motion && typeId === pageParam('moduleType') ? pageParam(MOTION_BASIS_KEY) : null });
  });
  const columns = useRawTableColumns(level, motion, activeSeries, { projected: checkedSeries !== undefined, enter: !preview && (filter?.moduleType || responseType) ? enter : undefined });

  const megRows = listed.length - dataRows.length;
  const rowCount = megRows > 0 ? (m('tablePageSubItemRowsMegRows', { length: String(dataRows.length), megRows: String(megRows) }))
    : (m('tablePageRows', { length: String(dataRows.length) }));
  const summary = kept.module === null ? undefined
    : `Module ${kept.module}${kept.motion ? ` · Motion ${kept.motion}` : ''}${response ? ` · ${rowCount}${partial > 0 ? ` · ${m('tablePagePartlyNotMeasured', { partial: String(partial) })}` : ''}` : ''}`;

  const closeDrawer = () => setFocus(null);

  const awaitingSeries = !filter && response === null && pages.ready && !levelFailure;
  const table = awaitingSeries && !focusKeys.invalid ? <LoadingBlock /> : tableInvalid ? <TableUrlWarning sentences={sentences} />
    : emptyDetail ? <StateMessage icon={<Inbox className="size-4" aria-hidden />} title={m('tablePageNoRecordsForModule', { module: String(kept.module), motion: String(kept.motion) })}
      body={m('tablePageOtherMotionsOfThisModuleAreOne')} />
      : <PlatformDataTable<HwTimeTableRow> fill editableColumnGroups showRowActionOverflowCue
        title={m('tablePageHwTimeTable')} ariaLabel={m('tablePageHwTimeOperationTimeTable')}
        subtitle={level === 2 ? undefined : (m('tablePageUseTheArrowBesideAValueTo'))}
        resultSummaryText={period === undefined ? undefined : <>{beforePeriod}<span className="whitespace-nowrap">{period}</span>{afterPeriod}</>}
        resultSummaryTextRepeatsPageContext
        columns={columns} getRowId={row => row.id} filterKey={JSON.stringify(queryDrill)} preferenceKey={`hw-time-table:columns:v1:L${level + 1}`}
        activeRowId={focus} highlightedRowIds={highlightedRowIds} pageSize={25} urlState={urlState}
        loadPage={(query, signal) => pages.fetch({ ...queryDrill, ...query, sorting: serverSorting(query.sorting) }, signal)}
        rowAction={preview ? undefined : (row, { compact }) => row.auxiliary ? null
          : <RowAction compact={compact} icon={PanelRight} label={m('tablePageView', { value: String(rowIdLabel(row.id)) })} text={m('tablePageView2')} onClick={() => openRow(row.id)} />}
        export={!preview && panelDeclarations.table.csvExport ? {
          rows: async (request, signal) => {
            const response = await exports.fetch(exportParams(queryDrill, { ...request, sorting: serverSorting(request.sorting) }), signal);
            return response.data && filter ? { ...response, data: response.data.map(row => filterRow(row, activeSeries)) } : response;
          },
          note: m('tablePageRowsOfTheCurrentLevelValuesNot'),
          filterSummary: exportFilterSummary(module, motion, lang === 'ko'),
          context: hwTime.exportRows.context,
        } : undefined}
      />;

  // Fit the table in the remaining panel height when a summary notice is present.
  return <div className={linked && showLevelNotice ? 'flex h-full min-h-0 flex-col' : 'contents'}>
    {summary && <p className="t-caption text-text-secondary">{summary}</p>}
    {/* Inset like the embedded table toolbar (px-2) so the notice's name lines up with the tab and the table. */}
    {showLevelNotice && <div className="px-2 pt-2">
      <QueryView query={levelQ} widgetName={m('tablePageLevelSummary')} compact>{() => null}</QueryView>
    </div>}
    {focusKeys.invalid ? <PageKeyWarning sentences={focusKeys.sentences} onRecover={focusKeys.recover} /> : <>
      {drawerFocus !== null && response !== null && !focusRow && <TableRowMissing onClose={closeDrawer} />}
      {table}
    </>}
    {drawerFocus !== null && (focusRow || response === null) &&
      <TableRowDetailDrawer key={drawerFocus} focus={drawerFocus} level={level} reveal={opens}
        detail={focusRow && response ? { kind: 'row', row: focusRow, data: response } : { kind: 'query', query: levelQ }}
        onClose={closeDrawer} />}
  </div>;
}
