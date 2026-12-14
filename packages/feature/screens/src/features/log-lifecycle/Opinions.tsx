import { useState } from 'react';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { Button, StatusBadge, personFallbackLabel } from '@ap/ui';
import type { Opinion, OpinionEvidence, OpinionListRow, OpinionSummary, Page, ScreenProps } from './contracts';
import { opinionText, sharedText } from './messages';
import { useHostIds } from '../../lib/host/host-seam';
import { roundText } from './Round.messages';
import { hasPageNavigation, LIFECYCLE_PAGE_SIZE, Pager, ReadView } from './presentation';
import { useHostText } from '../../lib/host/host-text';

function OpinionChips({ opinion }: { opinion: Pick<OpinionSummary, 'grade' | 'mark'> }) {
  return <><StatusBadge tone="neutral" variant="outline">{opinion.grade.label ?? opinion.grade.key}</StatusBadge>{opinion.mark ? <StatusBadge tone="neutral" variant="outline">{opinion.mark.label ?? opinion.mark.key}</StatusBadge> : null}</>;
}
export function OpinionCell({ itemKey, opinion, onOpen }: { itemKey: string; opinion: OpinionSummary | null | undefined; onOpen(): void }) {
  const { shortUuidsIn } = useHostIds();
  const { tx } = useHostText();
  if (!opinion) return <span className="text-xs text-text-muted">—</span>;
  return <Button variant="link" size="toolbar" className="h-auto min-w-0 max-w-full flex-wrap justify-start whitespace-normal break-keep" title={itemKey} aria-label={tx(opinionText.historyAria(shortUuidsIn(itemKey)))} onClick={onOpen}><OpinionChips opinion={opinion} />{opinion.hasNote ? <span className="text-xs">{tx(opinionText.makerQuery)}</span> : null}{opinion.count > 1 ? <span className="text-xs">{tx(sharedText.itemCount(opinion.count))}</span> : null}</Button>;
}
export function OpinionHistory({ api, ui, itemKey, attemptId, onEvidence, onClose }: Pick<ScreenProps, 'api' | 'ui'> & { itemKey: string; attemptId: string; onEvidence(evidence: OpinionEvidence[]): void; onClose(): void }) {
  const { tx } = useHostText();
  const [page, setPage] = useState(0);
  const query = api.useRead<Page<Opinion>>('opinions', { attemptId, itemKey, page, pageSize: 25 });
  return ui.drawer({ title: tx(opinionText.historyTitle), subtitle: <span className="block whitespace-normal break-all">{itemKey}</span>, requestClose: onClose, body: <div className="break-keep"><ReadView query={query} empty={tx(opinionText.historyEmpty)}>{data => data.rows.length === 0 ? <p className="text-xs text-text-secondary">{tx(opinionText.historyEmpty)}</p> : <div className="grid gap-5"><ol className="grid gap-5">{data.rows.map(opinion => <li key={opinion.id} className="grid gap-2 border-b border-border-subtle pb-4"><div className="flex flex-wrap items-center gap-2"><OpinionChips opinion={opinion} /></div><div className="flex flex-wrap gap-2 text-xs text-text-secondary"><span>{personFallbackLabel({ id: opinion.author.id, displayName: opinion.author.displayName, unavailableText: tx(sharedText.unknownName) })}</span><FeatureTimestamp at={opinion.at} notation="feed" /></div><p className="break-all text-xs text-text-secondary">{tx(opinionText.revisionProducer(opinion.inputRevision, opinion.producer))}</p><h3 className="text-xs font-semibold">{tx(opinionText.makerQuery)}</h3>{opinion.note ? <p className="whitespace-pre-wrap break-keep text-sm">{opinion.note}</p> : <p className="text-xs text-text-muted">{tx(opinionText.noQuery)}</p>}<div className="flex flex-wrap gap-2">{opinion.evidence.map((e, index) => <Button key={`${e.fileRef}:${e.line}:${e.fileSha256}`} variant="link" size="toolbar" className="break-keep" onClick={() => onEvidence([e])}>{tx(opinionText.evidenceRef(index + 1, e.fileRef, e.line))}</Button>)}</div></li>)}</ol><Pager page={page} total={data.total} onChange={setPage} /></div>}</ReadView></div> });
}
export function UnlinkedOpinions({ api, ui, attemptId, onOpen }: Pick<ScreenProps, 'api' | 'ui'> & { attemptId: string; onOpen(itemKey: string): void }) {
  const { shortUuidsIn } = useHostIds();
  const { tx } = useHostText();
  const [page, setPage] = useState(0);
  const query = api.useRead<Page<OpinionListRow>>('opinions', { attemptId, unlinked: true, page, pageSize: LIFECYCLE_PAGE_SIZE });
  const hasTable = query.status === 'done' && !!query.data?.rows.length;
  return <section className="grid min-w-0 gap-3 break-keep">
    {!hasTable && <h3 className="text-sm font-semibold">{tx(opinionText.unlinkedTitle)}</h3>}
    <ReadView query={query}>{data => data.rows.length === 0 ? <p className="text-xs text-text-secondary">{tx(opinionText.unlinkedEmpty)}</p> : ui.table({
      title: tx(opinionText.unlinkedTitle), compact: true, rows: data.rows.map(row => ({ ...row, id: row.itemKey })),
      preferenceKey: 'log-lifecycle-unlinked-opinions', summary: tx(sharedText.itemCount(data.total)),
      pagination: hasPageNavigation(page, data.total) ? <Pager page={page} total={data.total} onChange={setPage} /> : null,
      columns: [
        { id: 'itemKey', header: tx(opinionText.colItemKey), sortable: false, cell: row => <Button variant="link" size="toolbar" title={row.itemKey} aria-label={tx(opinionText.historyAria(shortUuidsIn(row.itemKey)))} onClick={() => onOpen(row.itemKey)}><span className="font-mono text-xs">{shortUuidsIn(row.itemKey)}</span></Button> },
        { id: 'opinion', header: tx(roundText.opinion), sortable: false, cell: row => <div className="flex flex-wrap items-center gap-2"><OpinionChips opinion={row} /></div> },
        { id: 'query', header: tx(opinionText.makerQuery), sortable: false, cell: row => row.hasNote ? <span className="break-keep text-xs">{tx(opinionText.makerQuery)}</span> : <span className="text-xs text-text-muted">—</span> },
        { id: 'at', header: tx(opinionText.colCreated), sortable: false, cell: row => <FeatureTimestamp at={row.at} notation="list" className="text-xs text-text-secondary" /> },
      ],
    })}</ReadView>
  </section>;
}
