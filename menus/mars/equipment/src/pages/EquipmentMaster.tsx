import { useMessages } from '@ap/kernel';
import { EQUIPMENT_MESSAGES } from '../messages';
import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import type { ColumnFilter } from '@ap/contracts';
import { PlatformLink, useEntityQuery, useI18n, useMenuFetch, useMenuQuery, usePageParam, usePlatformSelector, useQueryContext } from '@ap/kernel';
import { EQUIPMENT_ENTITY_TYPE, equipmentExportEndpoint, equipmentMakersEndpoint, equipmentPageEndpoint, type Equipment } from '../endpoints';
import { PanelRight } from 'lucide-react';
import { useClearFiltersAction, useTableFilterDeclaration, type TableFilterDeclaration, DetailDrawer, RowAction, ManagementLayout, type PlatformColumn, PlatformDataTable, PlatformPage, QueryView, TableQuickSearch, TableUrlWarning, useTableUrlState } from '@ap/components';
import { Button } from '@ap/ui';
import { EquipmentPanel, EquipmentStatus } from './EquipmentDetail';
import { columnFilter, equipmentDateText, exportFilterSummary, exportParams, fields, pinnedFilterKeys, sortFields, statusText } from './data';

const NO_PARAMS = {} as const;
const NO_FILTERS: ColumnFilter[] = [];
const CLEAR_SEARCH_KEYS = ['q'];
const leadingColumn = ({ key }: typeof fields[number]) => key === 'equipmentId' || key === 'status';
const getRowId = (row: Equipment) => row.equipmentId;
const tableFields = [...fields.filter(leadingColumn), ...fields.filter(field => !leadingColumn(field))];

export default function EquipmentMaster() {
  const m = useMessages(EQUIPMENT_MESSAGES);
  const { lang } = useI18n();
  const setPage = usePlatformSelector(platform => platform.setPage);
  const userId = usePlatformSelector(platform => platform.user.id);
  const revision = usePlatformSelector(platform => platform.revision);
  const queryContext = useQueryContext();
  const q = usePageParam('q') ?? '';
  const focus = usePageParam('focus');
  // ADR-0105: every condition (상태, Maker, the column filters) is one hidden repeated page key `filter`.
  // The URL codec does not check enum values against options, so the parse specs need no Maker options (they come from the makers endpoint below).
  const filterDeclarations = useMemo<TableFilterDeclaration[]>(() => fields.map(f => {
    const spec = columnFilter(f.key, [], lang);
    return { id: f.key, label: f, spec, pinned: pinnedFilterKeys.includes(f.key) ? pinnedFilterKeys.indexOf(f.key) + 1 : undefined };
  }), [lang]);
  const { urlFilters, filterColumnProps } = useTableFilterDeclaration('filter', filterDeclarations, { lang });
  const { urlState: tableUrlState, invalid: tableInvalid, sentences: invalidTableSentences, recoverKeys, cause } = useTableUrlState(sortFields, { filters: urlFilters });
  const conditions = tableUrlState?.filters ?? NO_FILTERS;
  // A settlement belongs to the applied query that received it, even when the table still shows the previous page.
  const listQuery = JSON.stringify([userId, revision, queryContext, q, conditions, tableUrlState?.sorting, tableUrlState?.page]);
  const [readyListQuery, setReadyListQuery] = useState<string | null>(null);
  const onPageReadyChange = useCallback((ready: boolean) => setReadyListQuery(ready ? listQuery : null), [listQuery]);
  const filterKey = q;
  const list = useRef<HTMLDivElement>(null);
  // #173 review P2-4: the full list is no longer the render gate. Maker options come from a small distinct-values
  // endpoint; the table renders its own outcomes.
  const makers = useMenuQuery(equipmentMakersEndpoint, NO_PARAMS, !tableInvalid);
  const makerData = makers.response?.outcome === 'ok' ? makers.response.data : undefined;
  if (makerData === null) throw new Error('Successful equipment maker list requires data');
  const makerKey = [...new Set([
    ...(makerData === undefined ? [] : makerData),
    ...conditions.flatMap(c => c.id === 'maker' && (c.op === 'in' || c.op === 'notIn') ? c.value : []), // the chosen values stay selectable while the options (re)load
  ])].sort().join('\u0000');
  // Same options → same array, so the columns (and the table's filter state) do not rebuild on every render.
  const makerOptions = useMemo(() => (makerKey ? makerKey.split('\u0000') : []).map(value => ({ value, label: value })), [makerKey]);
  const pages = useMenuFetch(equipmentPageEndpoint);
  const exports = useMenuFetch(equipmentExportEndpoint);

  // A global-Context change clears `page` in the kernel (manifest contextResetKeys); pages write no reset effect.
  const columns = useMemo<PlatformColumn<Equipment>[]>(() => tableFields.map(f => ({
    size: ['validFrom', 'validTo', 'updatedAt'].includes(f.key) ? 188 : f.key === 'equipmentId' ? 184 : 128,
    ...(f.key === 'status' && { cellKind: 'badge' }),
    ...(f.key === 'equipmentId' && { initialPin: 'left' }),
    isCellEmpty: row => row[f.key] == null,
    cell: row => f.key === 'status' ? <EquipmentStatus equipment={row} /> : <span className={f.key === 'equipmentId' ? 't-mono' : f.key.includes('At') || f.key.startsWith('valid') ? 'tabular' : ''}>{row[f.key] == null ? '—' : equipmentDateText(f.key, String(row[f.key]))}</span>,
    // The status cell shows a label badge; the export shows the same text (06 §15).
    exportValue: f.key === 'status' ? (row: Equipment) => statusText[row.status][lang]
      : f.key === 'validFrom' || f.key === 'validTo' || f.key === 'updatedAt' ? (row: Equipment) => row[f.key] == null ? '' : equipmentDateText(f.key, String(row[f.key])) : undefined,
    // ADR-0104/0105: filter fields — 상태 and Maker (pinned), the line enum, two text columns and the validity dates; the server applies them.
    ...filterColumnProps(f.key, f.key === 'maker' ? makerOptions : undefined),
    // #556d: rows can be grouped by line (a column filter, not a page filter); the export stays flat rows.
    groupable: f.key === 'line',
  })), [lang, makerOptions, filterColumnProps]);
  // One clear for the search and every condition: one `setPage`, back to page 1.
  const hasFilters = !!q || conditions.length > 0;
  const clearButton = useMemo(() => hasFilters ? <EquipmentClearFilters filterKey={urlFilters.key} /> : null, [hasFilters, urlFilters.key]);
  const searchLabel = m('equipmentMasterSearchEquipmentId');
  const search = useMemo(() => <TableQuickSearch pageKey="q" label={searchLabel} />, [searchLabel]);
  const loadPage = useCallback<NonNullable<React.ComponentProps<typeof PlatformDataTable<Equipment>>['loadPage']>>(
    (page, signal) => pages.fetch({ q, ...page }, signal), [pages, q]);
  const rowAction = useCallback<NonNullable<React.ComponentProps<typeof PlatformDataTable<Equipment>>['rowAction']>>(
    (e, { compact }) => <RowAction compact={compact} icon={PanelRight} label={m('equipmentMasterView', { equipmentId: String(e.equipmentId) })}
      text={m('equipmentMasterView2')} onClick={() => setPage({ focus: e.equipmentId, tab: null })} />, [m, setPage]);
  const exportOptions = useMemo<React.ComponentProps<typeof PlatformDataTable<Equipment>>['export']>(() => ({
    rows: (request, signal) => exports.fetch(exportParams({ q }, request), signal),
    filterSummary: exportFilterSummary({ q }, lang),
    context: equipmentExportEndpoint.context,
  }), [exports, q, lang]);
  const bulkSelectionActions = useCallback<NonNullable<React.ComponentProps<typeof PlatformDataTable<Equipment>>['bulkSelectionActions']>>(
    selection => selection.kind === 'all' ? <span className="text-xs text-text-secondary">{m('equipmentMasterAnalyzeAllHint')}</span> : null, [m]);
  const bulkActions = useCallback((ids: readonly string[]) => <EquipmentBulkLink ids={ids} />, []);
  const tableElement = useMemo(() => (
    <PlatformDataTable<Equipment>
      title={m('equipmentMasterEquipmentList')} ariaLabel={m('equipmentMasterEquipmentMasterList')}
      subtitle={m('equipmentMasterCheckRowsToExportOrOpenThem')}
      columns={columns} getRowId={getRowId} filterKey={filterKey} preferenceKey="equipment-master:columns:v1" activeRowId={focus} pageSize={25}
      urlState={tableUrlState}
      loadPage={loadPage}
      onPageReadyChange={onPageReadyChange}
      search={search}
      rowAction={rowAction}
      selectAllResults
      bulkSelectionActions={bulkSelectionActions}
      bulkActions={bulkActions}
      export={exportOptions}
      emptyAction={clearButton}
    />
  ), [m, columns, filterKey, focus, tableUrlState, loadPage, onPageReadyChange, search, rowAction, bulkSelectionActions, bulkActions, exportOptions, clearButton]);

  return <PlatformPage description={m('equipmentMasterEquipmentAttributesValidityChangeHistoryReadOnly')}>
    <ManagementLayout
      drawer={focus && <EquipmentMasterDrawer key={focus} focus={focus} q={q} conditions={conditions} tableInvalid={tableInvalid}
        listReady={readyListQuery === listQuery} list={list} />}
      table={tableInvalid ? <TableUrlWarning search={search} sentences={invalidTableSentences} recoverKeys={recoverKeys} cause={cause} /> :
    <div ref={list} role="group" aria-label={m('equipmentMasterEquipmentList')} tabIndex={-1} className="rounded-lg focus:outline-2 focus:outline-focus-ring focus:-outline-offset-2">
    {/* Maker options only feed the table's filter: their notice shows once the table has opened, so a read the two share
        failing does not fold the table's own state into a shared notice. */}
    {readyListQuery === listQuery && makers.response && makers.response.outcome !== 'ok' &&
      <QueryView query={makers} widgetName={m('equipmentMasterMakerOptions')} emptyText={m('equipmentMasterNoMakers')} compact>{() => null}</QueryView>}
    {tableElement}</div>} />

  </PlatformPage>;
}

function EquipmentClearFilters({ filterKey }: { filterKey: string }) {
  return useClearFiltersAction({ filterKey, hasFilters: true, extraKeys: CLEAR_SEARCH_KEYS });
}

function EquipmentBulkLink({ ids }: { ids: readonly string[] }) {
  const m = useMessages(EQUIPMENT_MESSAGES);
  const href = usePlatformSelector(platform => platform.linkTo('productivity-overview', { global: { selection: [...ids] } }));
  return <Button asChild size="sm"><PlatformLink href={href}>{m('equipmentMasterAnalyzeSelectedEquipment')}</PlatformLink></Button>;
}

function EquipmentMasterDrawer({ focus, q, conditions, tableInvalid, listReady, list }: {
  focus: string;
  q: string;
  conditions: ColumnFilter[];
  tableInvalid: boolean;
  listReady: boolean;
  list: RefObject<HTMLDivElement | null>;
}) {
  const m = useMessages(EQUIPMENT_MESSAGES);
  const setPage = usePlatformSelector(platform => platform.setPage);
  const scopeId = usePlatformSelector(platform => platform.global.scopeId);
  const scopeValid = usePlatformSelector(platform => platform.scope.status === 'valid');
  const drawerTab = usePageParam('tab') ?? 'attributes';
  const validTab = ['attributes', 'validity', 'audit'].includes(drawerTab);
  const detailPage = validTab && drawerTab !== 'attributes' ? { tab: drawerTab } : undefined;
  const fullPageHref = usePlatformSelector(platform => platform.linkTo('equipment-detail', {
    params: { equipmentId: focus }, page: detailPage, returnTo: true,
  }));
  const detailEnabled = scopeValid;
  const detail = useEntityQuery<Equipment>({ type: EQUIPMENT_ENTITY_TYPE, id: focus, scopeId }, null, detailEnabled);
  const equipment = detail.response?.outcome === 'ok' && detail.response.data?.equipmentId === focus ? detail.response.data : null;
  const missing = detail.response?.outcome === 'empty' || detail.response?.outcome === 'forbidden';
  // Reuse the list's scoped filter contract and constrain the read to one ID across all pages.
  const membership = useMenuQuery(equipmentExportEndpoint, {
    q, ids: focus ? [focus] : [], sorting: [], ...(conditions.length ? { filters: conditions } : {}),
  }, { enabled: detailEnabled && !tableInvalid && equipment !== null });
  let isInList: boolean | undefined;
  if (!tableInvalid && listReady && membership.status === 'done') {
    if (membership.response?.outcome === 'empty') isInList = false;
    if (membership.response?.outcome === 'ok') isInList = membership.response.data?.some(row => row.equipmentId === focus);
  }
  const clearFocus = () => setPage({ focus: null, tab: null });
  const clearExcludedFocus = () => setPage({ focus: null, tab: null }, { replace: true });
  if (missing) return <DetailDrawer id={focus} missing onClose={clearFocus} />;
  return <DetailDrawer id={focus} title={equipment?.model}
    fullPageHref={equipment ? fullPageHref : undefined}
    isInList={isInList} listFocusRef={list} onClose={clearFocus} onListLeave={clearExcludedFocus}
    tab={drawerTab} onTabRecover={() => setPage({ tab: null })} onTabChange={tab => setPage({ tab: tab === 'attributes' ? null : tab })}
    tabs={[
      { id: 'attributes', label: m('equipmentMasterAttributes'), content: <EquipmentPanel id={focus} kind="attributes" /> },
      { id: 'validity', label: m('equipmentMasterValidityHistory'), content: <EquipmentPanel id={focus} kind="validity" /> },
      { id: 'audit', label: m('equipmentMasterChangeHistory'), content: <EquipmentPanel id={focus} kind="audit" /> },
    ]} />;
}
