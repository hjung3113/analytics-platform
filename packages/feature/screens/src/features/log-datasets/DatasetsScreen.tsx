import { useState, type ReactNode } from 'react';
import { SearchInput, StatusBadge } from '@ap/ui';
import type { Dataset, DatasetListParts, ScreenProps } from './contracts';
import { FeatureTimestamp, useFeatureTime } from '../../components/FeatureTimestamp';
import { Choice, datasetPersonLabel, TAG_LABEL } from './presentation';
import { datasetMessages as m } from './messages';
import { useHostText } from '../../lib/host/host-text';
/** Initial column widths per language; the English cell «Normal · Regression» and header «Latest Revision» are longer than Korean. */
const COL_SIZE = { tags: { ko: 150, en: 190 }, revision: { ko: 110, en: 140 } } as const;

export function DatasetsScreen(props: ScreenProps & { renderList(parts: DatasetListParts): ReactNode }) {
  const format = useFeatureTime();
  const { lang, tx } = useHostText();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const [sort, setSort] = useState('updatedAt');
  const searchTerm = q.trim();
  let emptyCopy: Pick<DatasetListParts, 'emptyText' | 'emptyBody'> | undefined;
  if (!searchTerm && status === 'all') emptyCopy = { emptyText: tx(m.noneRegisteredTitle), emptyBody: tx(m.noneRegisteredBody) };
  if (!searchTerm && status === 'active') emptyCopy = { emptyText: tx(m.noneActiveTitle), emptyBody: tx(m.noneActiveBody) };
  const searchInput = <SearchInput className="min-w-0 flex-1" value={q} size="toolbar" onValueChange={v => setQ(v.slice(0, 200))} placeholder={tx(m.searchPlaceholder)} aria-label={tx(m.searchDatasets)} />;
  const choices = <>
    <Choice filter label={tx(m.stateFilter)} value={status} onChange={setStatus} options={[['active', tx(m.state.active)], ['archived', tx(m.state.archived)], ['all', tx(m.allStates)]]} />
    <Choice filter label={tx(m.sort)} value={sort} onChange={setSort} options={[['updatedAt', tx(m.sortUpdated)], ['name', tx(m.sortName)]]} />
  </>;
  // The state and sort choices go in the measured page-control slot in both languages: inside the one-field search slot
  // they left the Korean search field 0px wide (#3764).
  const search = searchInput;
  const pageControls = choices;
  const none = tx(m.none);
  const ownerLabel = (row: Dataset) => datasetPersonLabel(row.owner, lang);
  const anyModel = tx(m.anyModel);
  const list = props.renderList({
    title: tx(m.listTitle), search, pageControls, preferenceKey: 'log-datasets-list', fill: true,
    ...emptyCopy,
    params: { q: searchTerm || null, sorting: [{ id: sort, desc: sort === 'updatedAt' }], filters: status === 'all' ? [] : [{ id: 'status', op: 'in', value: [status] }] },
    rowAction: { label: r => tx(m.openName(r.name)), open: r => props.navigate(r.id) }, columns: [
    { id: 'name', header: tx(m.colName), size: 230, sortable: false, cell: r => <div className="flex min-w-0 items-center gap-2">{props.ui.cellLink({ datasetId: r.id, children: r.name })}{r.synthetic ? <StatusBadge tone="neutral">{tx(m.synthetic)}</StatusBadge> : null}</div>, exportValue: r => r.name },
    { id: 'tags', header: tx(m.colTags), size: COL_SIZE.tags[lang], sortable: false, cell: r => <span className="truncate">{r.scenarioTags.map(t => TAG_LABEL[t]?.[lang] ?? t).join(' · ') || none}</span>, exportValue: r => r.scenarioTags.join(', ') },
    { id: 'models', header: tx(m.colModels), size: 180, sortable: false, cell: r => <span className="truncate">{r.modelIds.join(' · ') || anyModel}</span>, exportValue: r => r.modelIds.join(', ') || anyModel },
    { id: 'revision', header: tx(m.colLatestRevision), size: COL_SIZE.revision[lang], sortable: false, cell: r => r.latestRevisionSeq === null ? none : `r${r.latestRevisionSeq}`, exportValue: r => r.latestRevisionSeq },
    { id: 'owner', header: tx(m.colOwner), size: 100, sortable: false, cell: ownerLabel, exportValue: ownerLabel },
    { id: 'updatedAt', header: tx(m.colUpdated), size: 170, sortable: false, cell: r => <FeatureTimestamp at={r.updatedAt} notation="list" />, exportValue: r => format.list(r.updatedAt) },
  ] });
  return props.ui.page({
    children: <div className="flex min-h-0 flex-1 flex-col gap-3 break-keep">
      <p className="text-xs text-text-muted">{tx(m.listIntro)}</p>
      {list}
    </div>,
  });
}
