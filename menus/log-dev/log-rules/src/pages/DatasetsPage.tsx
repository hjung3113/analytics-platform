import { ExternalLink } from 'lucide-react';
import { useCallback } from 'react';
import { AuditTimeline, DataTrustIndicator, OutcomeView, DetailDrawer, PlatformDataTable, PlatformPage, RowAction, type TableLoadPage } from '@ap/components';
import { PlatformLink, useI18n, useMenuAction, useMenuFetch, useMenuQuery, usePlatform, useTimeNotation, type PageProps } from '@ap/kernel';
import { personFallbackLabel, isAnswered, type ApiResponse, type AuditEvent, type PageResult } from '@ap/contracts';
import { rulesMessages } from '../messages';
import { DatasetScreen, MenuQueryHost, DatasetsScreen, type Action, type BaselineEvent, type Dataset, type DatasetApi, type DatasetListParts, type Params, type Presentation, type ReadState, type TableParts } from '@ap/feature-screens/operator-screens/log-datasets';
import { DATASET_APPROVE, DATASET_MANAGE, DATASET_RUN, datasetActions, datasetEndpoints, datasetReadSpec, isUuid } from '../endpoints';

const m = rulesMessages;

function useRead<T>(name: string, params: Params, enabled = true, emptyText?: string): ReadState<T> {
  const spec = datasetReadSpec(name);
  if (!spec) throw new Error(`Unknown dataset read: ${name}`);
  const query = useMenuQuery(spec, params, enabled);
  const response = query.response;
  const answered = response ? isAnswered(response.outcome) : false;
  // The consuming panel opts into an SDK empty notice by supplying its own empty sentence.
  const notice = response && (!answered || (emptyText && response.outcome === 'empty')) ? <OutcomeView response={response} onRetry={query.refetch} emptyText={emptyText} compact={!!emptyText}>{() => null}</OutcomeView> : undefined;
  return { status: response ? answered ? 'done' : 'error' : 'loading', data: response?.data as T | null, completedAt: query.completedAt, denied: response?.outcome === 'forbidden', notice, retry: query.refetch };
}
function useAction(name: string): Action {
  const spec = datasetActions[name];
  if (!spec) throw new Error(`Unknown dataset action: ${name}`);
  return useMenuAction(spec);
}
const api: DatasetApi = { useRead, useAction };
type TableSource<T> = { rows: T[]; loading?: boolean; loadPage?: never } | { loadPage: TableLoadPage<T>; rows?: never; loading?: never };
type DatasetTableProps<T extends { id: string }> = Omit<TableParts<T>, 'rows' | 'loading'> & TableSource<T> & Pick<DatasetListParts, 'emptyText' | 'emptyBody'>;
function Table<T extends { id: string }>({ rows, title, columns, pagination, preferenceKey, fill, summary, search, pageControls, rowAction, loading, filterKey, loadPage, emptyText, emptyBody }: DatasetTableProps<T>) {
  const { lang } = useI18n();
  const source = loadPage ? { loadPage, pageSize: 25, refreshOn: [datasetEndpoints.datasets] } : { rows, rowsLoading: loading };
  return <div className={fill ? 'flex min-h-0 min-w-0 flex-1 flex-col [&_[data-table-search]]:max-w-none' : 'grid min-w-0 grid-cols-1'}><PlatformDataTable {...source} title={title} ariaLabel={title} getRowId={r => r.id} columns={columns} filterKey={filterKey} preferenceKey={preferenceKey} fill={fill} search={search} pageControls={pageControls} rowAction={rowAction ? (r, { compact }) => <RowAction compact={compact} icon={ExternalLink} label={rowAction.label(r)} text={m.open[lang]} onClick={() => rowAction.open(r)} /> : undefined} externalPagination={pagination ? { summary, controls: pagination } : undefined} emptyText={emptyText} emptyBody={emptyBody} /></div>;
}
function DatasetListTable({ params, ...parts }: DatasetListParts) {
  const { fetch } = useMenuFetch(datasetEndpoints.datasets);
  return <Table {...parts} filterKey={JSON.stringify(params)} loadPage={async ({ page, pageSize }, signal) => {
    const response = await fetch({ ...params, page, pageSize }, signal) as ApiResponse<PageResult<Dataset>>;
    if (response.outcome !== 'ok') return response;
    if (!response.data) return { ...response, outcome: 'error', message: 'Dataset list response is missing its page.' };
    return response.data.total === 0 ? { ...response, outcome: 'empty' } : response;
  }} />;
}
/** `ui.timeline` is a render callback, so the language is read in the component it returns. */
const timeline: Presentation['timeline'] = (events, baselineId) => <BaselineTimeline events={events} baselineId={baselineId} />;
function BaselineTimeline({ events, baselineId }: { events: BaselineEvent[]; baselineId: string }) {
  const { lang } = useI18n();
  const mapped: AuditEvent[] = events.map(e => ({ id: e.id, at: e.at, actor: e.actor.id, actorLabel: personFallbackLabel({ ...e.actor, unavailableText: m.nameUnavailable[lang] }), action: e.kind === 'created' ? 'create' : 'update', source: 'user', target: { type: 'dataset_baseline', id: baselineId, scopeId: null }, reason: [e.reason, e.selfApproved ? m.selfApproved[lang] : null].filter(Boolean).join(' · ') || undefined, changes: { [(m.baselineEvent as Record<string, { ko: string; en: string }>)[e.kind]?.[lang] ?? e.kind]: [JSON.stringify(e.before), JSON.stringify(e.after)] } }));
  return <AuditTimeline events={mapped} />;
}
const ui: Presentation = {
  page: parts => <DatasetPageFrame {...parts} />,
  cellLink: parts => <DatasetCellLink {...parts} />,
  table: parts => <Table {...parts} />,
  drawer: parts => <DatasetDrawer {...parts} />,
  timeline,
  trust: reasons => <DataTrustIndicator summary wrap showWithoutTrust trust={null} assessments={reasons.map(detail => ({ kind: 'coverage', state: 'unknown', reason: 'check_failed', detail }))} />,
};
function DatasetDrawer(parts: Parameters<Presentation['drawer']>[0]) {
  const { lang } = useI18n();
  return <DetailDrawer title={parts.title} copyPage={null} onClose={parts.requestClose} returnFocusRef={parts.returnFocusRef} footer={parts.footer} tabs={[{ id: 'detail', label: m.detail[lang], content: parts.body }]} />;
}
function DatasetPageFrame(parts: Parameters<Presentation['page']>[0]) {
  const { linkTo } = usePlatform();
  // The Registry already supplies the list parent crumb on both hidden detail routes.
  const crumbs = parts.crumbs?.filter(c => c.id !== 'datasets').map(c => ({ label: c.label, ...(c.datasetId ? { href: linkTo('log-dataset', { params: { datasetId: c.datasetId } }) } : {}) }));
  return <PlatformPage layout="fill" title={parts.title} crumbs={crumbs} primaryAction={parts.primaryAction}>{parts.children}</PlatformPage>;
}
function DatasetCellLink(parts: Parameters<Presentation['cellLink']>[0]) {
  const { linkTo } = usePlatform();
  return parts.datasetId ? <PlatformLink className="min-w-0 truncate text-accent-primary hover:underline" href={linkTo('log-dataset', { params: { datasetId: parts.datasetId }, returnTo: true })}>{parts.children}</PlatformLink> : <button type="button" aria-label={parts.label} className="min-w-0 truncate text-left text-accent-primary hover:underline" onClick={parts.onClick}>{parts.children}</button>;
}
// One entry, in memory only: retain run paging across the route outlet's ID remounts.
// Session/workspace revision + actor + dataset identity prevents reuse across access boundaries.
let rememberedRuns: { identity: string; current: { suiteId: string; page: number; suitePage: number } } | undefined;
export default function DatasetsPage({ params = {} }: PageProps) {
  const { user, revision, can, navigate, linkTo } = usePlatform();
  const { lang } = useI18n();
  // Dataset, Revision, Baseline approval and run times are server instants: the Kernel notation in the viewer's zone (#2587).
  const time = useTimeNotation();
  const navigateDataset = useCallback((datasetId?: string, suiteRunId?: string) => {
    if (!datasetId) navigate(linkTo('log-datasets'));
    else if (isUuid(datasetId) && (!suiteRunId || isUuid(suiteRunId))) navigate(linkTo(suiteRunId ? 'log-dataset-run' : 'log-dataset', { params: { datasetId, ...(suiteRunId ? { suiteRunId } : {}) }, returnTo: true }));
  }, [navigate, linkTo]);
  const invalid = params.datasetId && !isUuid(params.datasetId) || params.suiteRunId && !isUuid(params.suiteRunId);
  const identity = JSON.stringify([user.id, revision, params.datasetId]);
  const runNavigation = { current: rememberedRuns?.identity === identity ? rememberedRuns.current : { suiteId: '', page: 0, suitePage: 0 }, change(next: { suiteId: string; page: number; suitePage: number }) { runNavigation.current = next; rememberedRuns = { identity, current: next }; } };
  const props = { api, ui, runNavigation, actorId: user.id, canManage: can(DATASET_MANAGE), canApprove: can(DATASET_APPROVE), canRun: can(DATASET_RUN), navigate: navigateDataset };
  return <MenuQueryHost time={time} lang={lang}><div key={`${user.id}:${revision}:${params.datasetId ?? 'list'}`} className="flex min-h-0 min-w-0 flex-1 flex-col break-keep">{invalid ? <PlatformPage><p role="alert" className="text-sm">{m.invalidId[lang]}</p></PlatformPage> : params.datasetId ? <DatasetScreen {...props} datasetId={params.datasetId} {...(params.suiteRunId ? { suiteRunId: params.suiteRunId } : {})} /> : <DatasetsScreen {...props} renderList={parts => <DatasetListTable {...parts} />} />}</div></MenuQueryHost>;
}
