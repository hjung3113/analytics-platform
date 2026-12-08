import { useState } from 'react';
import { SearchInput, StatusBadge } from '@ap/ui';
import type { Dataset, Page, ScreenProps } from './contracts';
import { FeatureTimestamp, useFeatureTime } from '../../components/FeatureTimestamp';
import { Choice, Pager, ReadView, TAG_LABEL, pageSummary } from './presentation';
import { datasetMessages as m } from './messages';
import { useHostText } from '../../lib/host/host-text';
/** Initial column widths per language; the English cell «Normal · Regression» and header «Latest Revision» are longer than Korean. */
const COL_SIZE = { tags: { ko: 150, en: 190 }, revision: { ko: 110, en: 140 } } as const;

export function DatasetsScreen(props: ScreenProps) {
  const format = useFeatureTime();
  const { lang, tx } = useHostText();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [status, setStatus] = useState('active');
  const [sort, setSort] = useState('updatedAt');
  const searchTerm = q.trim();
  const query = props.api.useRead<Page<Dataset>>('datasets', { q: searchTerm || null, page, pageSize: 25, sorting: [{ id: sort, desc: sort === 'updatedAt' }], filters: status === 'all' ? [] : [{ id: 'status', op: 'in', value: [status] }] });
  const ready = query.status === 'done' ? query.data : null;
  // The default Active view can be empty even when archived datasets exist.
  const checkAllStates = status === 'active' && !searchTerm && ready?.total === 0;
  const allStates = props.api.useRead<Pick<Page<Dataset>, 'total'>>('datasets', FIRST_USE_CHECK, checkAllStates);
  const unfilteredTotal = status === 'all' ? ready?.total : allStates.data?.total;
  const showFirstUse = !searchTerm && (status === 'all' || (checkAllStates && allStates.status === 'done')) && unfilteredTotal === 0;
  const loading = query.status === 'loading' || (checkAllStates && allStates.status === 'loading');
  const searchInput = <SearchInput className="min-w-0 flex-1" value={q} size="toolbar" onValueChange={v => { setQ(v.slice(0, 200)); setPage(0); }} placeholder={tx(m.searchPlaceholder)} aria-label={tx(m.searchDatasets)} />;
  const choices = <>
    <Choice filter label={tx(m.stateFilter)} value={status} onChange={v => { setStatus(v); setPage(0); }} options={['active', 'archived', 'all'].map(v => [v, v === 'active' ? tx(m.state.active) : v === 'archived' ? tx(m.state.archived) : tx(m.allStates)])} />
    <Choice filter label={tx(m.sort)} value={sort} onChange={v => { setSort(v); setPage(0); }} options={[['updatedAt', tx(m.sortUpdated)], ['name', tx(m.sortName)]]} />
  </>;
  // The state and sort choices go in the measured page-control slot in both languages: inside the one-field search slot
  // they left the Korean search field 0px wide (#3764).
  const search = searchInput;
  const pageControls = choices;
  const none = tx(m.none);
  const anyModel = tx(m.anyModel);
  const table = (data: Page<Dataset>, loading = false, failed = false) => props.ui.table({ title: tx(m.listTitle), rows: data.rows, loading, filterKey: JSON.stringify([q, page, status, sort]), search, pageControls, summary: loading ? tx(m.loading) : failed ? tx(m.couldNotLoad) : pageSummary(data.total, page, lang), preferenceKey: 'log-datasets-list', fill: true, pagination: <Pager showCount={false} page={page} total={data.total} onChange={setPage} />, rowAction: { label: r => tx(m.openName(r.name)), open: r => props.navigate(r.id) }, columns: [
    { id: 'name', header: tx(m.colName), size: 230, sortable: false, cell: r => <div className="flex min-w-0 items-center gap-2">{props.ui.cellLink({ datasetId: r.id, children: r.name })}{r.synthetic ? <StatusBadge tone="neutral">{tx(m.synthetic)}</StatusBadge> : null}</div>, exportValue: r => r.name },
    { id: 'tags', header: tx(m.colTags), size: COL_SIZE.tags[lang], sortable: false, cell: r => <span className="truncate">{r.scenarioTags.map(t => TAG_LABEL[t]?.[lang] ?? t).join(' · ') || none}</span>, exportValue: r => r.scenarioTags.join(', ') },
    { id: 'models', header: tx(m.colModels), size: 180, sortable: false, cell: r => <span className="truncate">{r.modelIds.join(' · ') || anyModel}</span>, exportValue: r => r.modelIds.join(', ') || anyModel },
    { id: 'revision', header: tx(m.colLatestRevision), size: COL_SIZE.revision[lang], sortable: false, cell: r => r.latestRevisionSeq === null ? none : `r${r.latestRevisionSeq}`, exportValue: r => r.latestRevisionSeq },
    { id: 'owner', header: tx(m.colOwner), size: 100, sortable: false, cell: r => r.owner.displayName || tx(m.nameUnavailable), exportValue: r => r.owner.displayName },
    { id: 'updatedAt', header: tx(m.colUpdated), size: 170, sortable: false, cell: r => <FeatureTimestamp at={r.updatedAt} notation="list" />, exportValue: r => format.list(r.updatedAt) },
  ] });
  return props.ui.page({
    children: <div className="flex min-h-0 flex-1 flex-col gap-3 break-keep">
      <p className="text-xs text-text-muted">{tx(m.listIntro)}</p>
      {query.status === 'error' || (query.status === 'done' && !query.data) ? <ReadView query={query}>{() => null}</ReadView> : null}
      {showFirstUse ? (
        <section role="status" className="rounded-lg border border-border-subtle bg-surface-card elevation-panel p-4">
          <h3 className="text-sm font-semibold">{tx(m.noneRegisteredTitle)}</h3>
          <p className="mt-2 text-sm text-text-secondary">{tx(m.noneRegisteredBody)}</p>
        </section>
      ) : table(ready ?? EMPTY_PAGE, loading, !ready && !loading)}
    </div>,
  });
}

const FIRST_USE_CHECK = { q: null, page: 0, pageSize: 1, filters: [] };
const EMPTY_PAGE: Page<Dataset> = { rows: [], total: 0 };
