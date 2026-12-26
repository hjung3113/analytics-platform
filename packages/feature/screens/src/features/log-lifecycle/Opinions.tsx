import { useRef, useState } from 'react';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { Button, StatusBadge, personFallbackLabel, useDetachFocusFallback } from '@ap/ui';
import type { Opinion, OpinionListRow, OpinionSummary, Page, ScreenProps } from './contracts';
import { opinionText, sharedText } from './messages';
import { useHostIds } from '../../lib/host/host-seam';
import { roundText } from './Round.messages';
import { hasPageNavigation, LIFECYCLE_PAGE_SIZE, Pager, ReadView, usePagerShown } from './presentation';
import { useHostText } from '../../lib/host/host-text';
import { useSubject } from './protectedSubject';
import { evaluateSubject, proveRead } from './readAdmission';

function OpinionChips({ opinion }: { opinion: Pick<OpinionSummary, 'grade' | 'mark'> }) {
  return <><StatusBadge tone="neutral" variant="outline">{opinion.grade.label ?? opinion.grade.key}</StatusBadge>{opinion.mark ? <StatusBadge tone="neutral" variant="outline">{opinion.mark.label ?? opinion.mark.key}</StatusBadge> : null}</>;
}
export function OpinionCell({ itemKey, opinion, onOpen }: { itemKey: string; opinion: OpinionSummary | null | undefined; onOpen(): void }) {
  const { shortUuidsIn } = useHostIds();
  const { tx } = useHostText();
  if (!opinion) return <span className="text-xs text-text-muted">—</span>;
  return <Button variant="link" size="toolbar" className="h-auto min-w-0 max-w-full flex-wrap justify-start whitespace-normal break-keep" title={itemKey} aria-label={tx(opinionText.historyAria(shortUuidsIn(itemKey)))} onClick={onOpen}><OpinionChips opinion={opinion} />{opinion.hasNote ? <span className="text-xs">{tx(opinionText.makerQuery)}</span> : null}{opinion.count > 1 ? <span className="text-xs">{tx(sharedText.itemCount(opinion.count))}</span> : null}</Button>;
}
export function OpinionHistory({ api, ui, itemKey, attemptId, workspace, onClose }: Pick<ScreenProps, 'api' | 'ui'> & { itemKey: string; attemptId: string; workspace?: boolean; onClose(): void }) {
  const { tx } = useHostText();
  const [page, setPage] = useState(0);
  const query = api.useRead<Page<Opinion>>('opinions', { attemptId, itemKey, page, pageSize: 25 });
  const [location, setLocation] = useState<{ opinionId: string; index: number } | null>(null);
  const title = tx(location ? roundText.evidenceLocationTitle : opinionText.historyTitle);
  const subjectKey = JSON.stringify([attemptId, itemKey]);
  const subject = evaluateSubject(subjectKey, proveRead(query, data => data));
  const owner = useSubject(subject);
  const answeredTotal = subject.value && subject.value.rows.length > 0 ? subject.value.total : null;
  const pagerShown = usePagerShown(subjectKey, answeredTotal !== null, query.status !== 'loading' || !!query.denied);
  const historyRegionRef = useRef<HTMLDivElement>(null);
  const watchHistoryRegion = useDetachFocusFallback(() => {
    historyRegionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });
  if (location) {
    return ui.drawer({ subject, fallbackTitle: title, title, requestClose: onClose, body: <ReadView query={{ ...query, data: subject.value }}>{data => {
      const evidence = data.rows.find(row => row.id === location.opinionId)?.evidence[location.index];
      if (!evidence) return <p role="status">{tx(roundText.unresolvedSource)}</p>;
      return workspace ? <ul className="grid gap-2"><li className="break-all font-mono text-xs">{evidence.fileRef}:{evidence.line} · {evidence.fileSha256}</li></ul>
        : <div className="grid gap-3 break-keep"><div className="grid gap-1 text-xs"><p className="break-all font-mono">{evidence.fileRef}:{evidence.line}</p><p className="break-all font-mono">{evidence.fileSha256}</p><p>{tx(roundText.unresolvedSource)}</p></div></div>;
    }}</ReadView> });
  }
  return ui.drawer({ subject, fallbackTitle: title, title, subtitle: <span className="block whitespace-normal break-all">{itemKey}</span>, requestClose: onClose, body: <div ref={node => { historyRegionRef.current = node; watchHistoryRegion(node); }} role="region" aria-label={title} tabIndex={-1} className="grid gap-5 break-keep outline-none"><ReadView query={{ ...query, data: subject.value }} empty={tx(opinionText.historyEmpty)}>{data => data.rows.length === 0 ? <p className="text-xs text-text-secondary">{tx(opinionText.historyEmpty)}</p> : <ol className="grid gap-5">{data.rows.map(opinion => <li key={opinion.id} className="grid gap-2 border-b border-border-subtle pb-4"><div className="flex flex-wrap items-center gap-2"><OpinionChips opinion={opinion} /></div><div className="flex flex-wrap gap-2 text-xs text-text-secondary"><span>{personFallbackLabel({ id: opinion.author.id, displayName: opinion.author.displayName, unavailableText: tx(sharedText.unknownName) })}</span><FeatureTimestamp at={opinion.at} notation="feed" /></div><p className="break-all text-xs text-text-secondary">{tx(opinionText.revisionProducer(opinion.inputRevision, opinion.producer))}</p><h3 className="text-xs font-semibold">{tx(opinionText.makerQuery)}</h3>{opinion.note ? <p className="whitespace-pre-wrap break-keep text-sm">{opinion.note}</p> : <p className="text-xs text-text-muted">{tx(opinionText.noQuery)}</p>}<div className="flex flex-wrap gap-2">{opinion.evidence.map((e, index) => <Button key={`${e.fileRef}:${e.line}:${e.fileSha256}`} variant="link" size="toolbar" className="break-keep" onClick={() => owner.send(current => {
    const actual = current.rows.find(row => row.id === opinion.id)?.evidence[index];
    if (actual?.fileRef === e.fileRef && actual.line === e.line && actual.fileSha256 === e.fileSha256) setLocation({ opinionId: opinion.id, index });
  })}>{tx(opinionText.evidenceRef(index + 1, e.fileRef, e.line))}</Button>)}</div></li>)}</ol>}</ReadView>{pagerShown ? <Pager page={page} total={answeredTotal} busy={query.status === 'loading'} onChange={setPage} /> : null}</div> });
}
export function UnlinkedOpinions({ api, ui, attemptId, onOpen }: Pick<ScreenProps, 'api' | 'ui'> & { attemptId: string; onOpen(itemKey: string): void }) {
  const { shortUuidsIn } = useHostIds();
  const { tx } = useHostText();
  const [page, setPage] = useState(0);
  const query = api.useRead<Page<OpinionListRow>>('opinions', { attemptId, unlinked: true, page, pageSize: LIFECYCLE_PAGE_SIZE });
  const answeredTotal = query.status === 'done' && query.data?.rows.length ? query.data.total : null;
  const pagerShown = usePagerShown(
    attemptId,
    answeredTotal !== null && hasPageNavigation(page, answeredTotal),
    query.status !== 'loading' || !!query.denied,
  );
  const loading = query.status === 'loading';
  const showTable = answeredTotal !== null || (loading && pagerShown);
  const unlinkedRegionRef = useRef<HTMLElement>(null);
  const watchUnlinkedRegion = useDetachFocusFallback(() => {
    unlinkedRegionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });
  return <section ref={node => { unlinkedRegionRef.current = node; watchUnlinkedRegion(node); }} aria-label={tx(opinionText.unlinkedTitle)} tabIndex={-1} className="grid min-w-0 gap-3 break-keep outline-none">
    {!showTable && <h3 className="text-sm font-semibold">{tx(opinionText.unlinkedTitle)}</h3>}
    {showTable ? ui.table({
      title: tx(opinionText.unlinkedTitle), compact: true,
      rows: query.status === 'done' && query.data ? query.data.rows.map(row => ({ ...row, id: row.itemKey })) : [],
      loading, withholdRows: true,
      preferenceKey: 'log-lifecycle-unlinked-opinions', summary: answeredTotal !== null ? tx(sharedText.itemCount(answeredTotal)) : null,
      pagination: pagerShown ? <Pager page={page} total={answeredTotal} busy={loading} onChange={setPage} /> : null,
      columns: [
        { id: 'itemKey', header: tx(opinionText.colItemKey), sortable: false, cell: row => <Button variant="link" size="toolbar" title={row.itemKey} aria-label={tx(opinionText.historyAria(shortUuidsIn(row.itemKey)))} onClick={() => onOpen(row.itemKey)}><span className="font-mono text-xs">{shortUuidsIn(row.itemKey)}</span></Button> },
        { id: 'opinion', header: tx(roundText.opinion), sortable: false, cell: row => <div className="flex flex-wrap items-center gap-2"><OpinionChips opinion={row} /></div> },
        { id: 'query', header: tx(opinionText.makerQuery), sortable: false, cell: row => row.hasNote ? <span className="break-keep text-xs">{tx(opinionText.makerQuery)}</span> : <span className="text-xs text-text-muted">—</span> },
        { id: 'at', header: tx(opinionText.colCreated), sortable: false, cell: row => <FeatureTimestamp at={row.at} notation="list" className="text-xs text-text-secondary" /> },
      ],
    }) : <ReadView query={query}>{() => <p className="text-xs text-text-secondary">{tx(opinionText.unlinkedEmpty)}</p>}</ReadView>}
  </section>;
}
