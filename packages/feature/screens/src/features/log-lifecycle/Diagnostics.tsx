import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';
import { Button } from '@ap/ui';
import type { Attempt, DiagnosticItem, DiagnosticList, DiagnosticListRow, DiagnosticTable, RoundDetail, ScreenProps } from './contracts';
import { hasPageNavigation, Pager, ReadView, Section, usePagerShown } from './presentation';
import { usePageValue } from './usePageValue';
import { diagnosticMessages as copy, diagnosticRowCount } from './Diagnostics.messages';
import { useHostIds } from '../../lib/host/host-seam';
import { sharedText } from './messages';
import { useHostText } from '../../lib/host/host-text';

const CELL_PREVIEW_LENGTH = 80;
const TABLE_PAGE_SIZE = 100;
const COLUMN_WIDTHS = { string: 200, number: 120, boolean: 100 };
type Props = ScreenProps & { round: RoundDetail; attempt: Attempt | undefined; ruleLabels: Readonly<Record<string, string>>; inResults?: boolean; onOpenSource?: (order: number, line: number) => void };
type TableRead = { kind: 'initial' } | { kind: 'page'; tableKey: string; rowOffset: number };
type Shape = Pick<DiagnosticListRow, 'itemKey' | 'tableCount' | 'rowCounts' | 'evidenceCount'>;
type DiagnosticStateKind = 'no_permission' | 'erased_retention' | 'erased_admin' | 'empty' | 'no_attempt' | 'incomplete_attempt';

/** One framing for unavailable bodies; all server-provided shape metadata remains visible. */
function DiagnosticState({ state, shape }: { state: DiagnosticStateKind; shape?: Shape }) {
  const { tx } = useHostText();
  const titles = { no_permission: tx(copy.no_permission), erased_retention: tx(copy.erased_retention), erased_admin: tx(copy.erased_admin), empty: tx(copy.noItems), no_attempt: tx(copy.noAttempt), incomplete_attempt: tx(copy.incompleteAttempt) };
  const reasons: Partial<Record<DiagnosticStateKind, string>> = { no_permission: tx(copy.denied), erased_retention: tx(copy.retained), erased_admin: tx(copy.admin) };
  return <div role="status" className="grid min-w-0 gap-2 rounded-md border border-border-subtle bg-surface-card p-3 text-sm text-text-secondary"><p className="flex items-center gap-2 font-semibold"><Info className="size-4" aria-hidden />{titles[state]}</p><div className="grid gap-2">
    {reasons[state] ? <p>{reasons[state]}</p> : null}
    {shape ? <dl aria-label={tx(copy.shape)} className="grid gap-1">
      <dt>{tx(copy.key)}</dt><dd className="break-all font-mono">{shape.itemKey}</dd>
      <dt>{tx(copy.tables)}</dt><dd>{shape.tableCount} · {tx(diagnosticRowCount(shape.rowCounts))}</dd>
      <dt>{tx(copy.evidence)}</dt><dd>{shape.evidenceCount}</dd>
    </dl> : null}
  </div></div>;
}
export function Diagnostics(props: Props) {
  const { attempt } = props;
  if (!attempt) return <DiagnosticState state="no_attempt" />;
  if (attempt.outcome !== 'succeeded') return <DiagnosticState state="incomplete_attempt" />;
  return <section className="@container flex min-w-0 flex-1 flex-col gap-3"><DiagnosticListView key={attempt.id} {...props} attempt={attempt} /></section>;
}
function DiagnosticListView(props: Props & { attempt: Attempt }) {
  const { shortUuidsIn } = useHostIds();
  const { tx } = useHostText();
  const { attempt } = props;
  const [filter, setFilter] = usePageValue(props, 'diagnosticRule', '', ['diagnostic']);
  const [selected, setSelected] = usePageValue(props, 'diagnostic', '', []);
  const regionRef = useRef<HTMLDivElement>(null);
  const ruleLabel = props.ruleLabels[filter] ?? filter;
  return <div ref={regionRef} tabIndex={-1} aria-label={tx(copy.list)} className="flex min-w-0 flex-col gap-3 outline-none @5xl:flex-1">
    {filter ? <div className="flex min-w-0 flex-wrap items-center gap-2"><span title={ruleLabel} className="rounded-md bg-surface-card px-2 py-1 text-sm">{tx(copy.filter)} · {shortUuidsIn(ruleLabel)}</span><Button variant="link" size="toolbar" onClick={() => { regionRef.current?.focus({ preventScroll: true }); setFilter(''); }}>{tx(copy.clearFilter)}</Button></div> : null}
    <DiagnosticListPage key={filter} {...props} attempt={attempt} filter={filter} selected={selected} onSelect={setSelected} />
  </div>;
}
function DiagnosticListPage(props: Props & { attempt: Attempt; filter: string; selected: string; onSelect(value: string): void; }) {
  const [listRead, setListRead] = useState({ page: 0, generation: 0 });
  const onPage = useCallback((page: number) => setListRead(previous => ({ page, generation: previous.generation + 1 })), []);
  return <DiagnosticListReader {...props} page={listRead.page} generation={listRead.generation} onPage={onPage} />;
}
function DiagnosticListReader(props: Props & { attempt: Attempt; filter: string; selected: string; onSelect(value: string): void; page: number; generation: number; onPage(page: number): void }) {
  const { shortUuidsIn } = useHostIds();
  const { tx } = useHostText();
  const { api, ui, attempt, filter, selected, onSelect, page, generation, onPage, inResults } = props;
  const [sourceAccess, setSourceAccess] = useState<{ generation: number; state: 'from_list' | 'denied' }>({ generation, state: 'from_list' });
  const currentSourceAccess = sourceAccess.generation === generation ? sourceAccess.state : 'from_list';
  const onDenied = useCallback(() => setSourceAccess({ generation, state: 'denied' }), [generation]);
  // Key read instance by generation so returning to an earlier page starts a fresh read without remounting the pager.
  const query = api.useRead<DiagnosticList>('diagnostics', { attemptId: attempt.id, page, pageSize: 25, ...(filter ? { ruleResultId: filter } : {}) }, true, `diagnostics:${generation}`);
  const data = query.status === 'done' ? query.data : null;
  // A later detail denial also invalidates Source-derived titles from the already loaded list.
  const denied = currentSourceAccess === 'denied' || query.denied === true || data?.access === 'no_permission';
  const hasListPager = !!data && data.rows.length > 0 && (!inResults || hasPageNavigation(page, data.total));
  const pagerShown = usePagerShown(JSON.stringify([attempt.id, filter]), hasListPager, query.status === 'done' || denied);
  const loading = query.status === 'loading';
  const failed = query.status === 'error' && !denied;
  if (!data && !((loading || failed) && pagerShown)) {
    return <ReadView query={query}>{() => null}</ReadView>;
  }
  const rows = data ? data.rows.map(r => ({ ...r, id: `${r.producer}:${r.itemKey}` })) : [];
  // Explicit URL identities are authoritative, even when absent from this page. Only an absent key defaults locally.
  const identity = selected || (!denied ? rows[0]?.id ?? '' : '');
  const selectedRow = rows.find(r => r.id === identity);
  let detail: ReactNode = null;
  if (loading) detail = <p role="status" className="text-sm text-text-secondary">{tx(sharedText.loading)}</p>;
  else if (failed) detail = null;
  else if (denied) detail = <DiagnosticState state="no_permission" {...(selectedRow ? { shape: selectedRow } : {})} />;
  else if (identity) detail = <DiagnosticItemView key={identity} {...props} identity={identity} metadata={selectedRow} onDenied={onDenied} />;
  else if (data && data.documents.length === 0) detail = <DiagnosticState state="empty" />;
  else if (filter) detail = <div role="status" className="grid gap-2 text-sm"><p>{tx(copy.emptyFilter)}</p></div>;
  const rowTitle = (row: DiagnosticListRow) => {
    if (denied) return tx(copy.hiddenTitle);
    const fallback = row.bodyState === 'live' ? tx(copy.untitled) : tx(copy[row.bodyState]);
    return row.title ?? fallback;
  };
  // The frames share a natural-height grid row above 64rem. The table fills its content-sized frame
  // so Main owns vertical scrolling even when the list is longer than the detail.
  return <div className="flex min-w-0 flex-col @5xl:flex-1">
    <div className="grid min-w-0 grid-cols-1 items-stretch gap-4 @5xl:flex-1 @5xl:grid-cols-4">
      <div data-testid="diagnostic-list-frame" className="flex min-w-0 flex-col self-stretch rounded-lg border border-border-subtle bg-surface-card elevation-panel">
        {(rows.length > 0 || loading || failed) ? ui.table({ title: tx(copy.list), hideTitle: !inResults, fill: true, embedded: true, preferenceKey: 'log-lifecycle-diagnostic-list', rows, loading, withholdRows: true, activeRowId: identity,
          summary: failed ? null : undefined,
          emptyText: failed ? tx(sharedText.loadError) : undefined,
          emptyAction: failed ? <ReadView query={query}>{() => null}</ReadView> : undefined,
          pagination: pagerShown ? <Pager page={page} total={data?.total ?? null} busy={loading} onChange={onPage} /> : null,
          columns: [{ id: 'title', header: tx(copy.title), sortable: false, cell: r => <div className="grid min-w-0 gap-1 break-keep">
        <Button variant="link" size="toolbar" className="h-auto max-w-full justify-start whitespace-normal text-left" onClick={() => onSelect(r.id)}>{rowTitle(r)}</Button>
        <p className="break-all font-mono text-sm text-text-secondary">{r.producer}</p>
        <p className="text-sm text-text-secondary">{tx(copy[r.origin])} · {tx(copy.tables)} {r.tableCount} · {tx(diagnosticRowCount(r.rowCounts))} · {tx(copy.evidence)} {r.evidenceCount} · {tx(copy[r.bodyState])}</p>
        <p className="break-all font-mono text-sm text-text-muted" title={r.itemKey}>{shortUuidsIn(r.itemKey)}</p>
      </div> }] }) : null}</div>
      <div data-testid="diagnostic-detail-frame" className="grid min-w-0 content-start gap-3 self-stretch rounded-lg border border-border-subtle bg-surface-card elevation-panel p-3 @5xl:col-span-3">
        {detail}
      </div>
    </div>
  </div>;
}
function DiagnosticItemView(props: Props & { attempt: Attempt; identity: string; metadata: DiagnosticListRow | undefined; onDenied(): void }) {
  const [itemRead, setItemRead] = useState<{ tableRead: TableRead; generation: number }>({ tableRead: { kind: 'initial' }, generation: 0 });
  const onTableRead = useCallback((tableRead: TableRead) => setItemRead(previous => ({ tableRead, generation: previous.generation + 1 })), []);
  return <DiagnosticItemReader {...props} tableRead={itemRead.tableRead} generation={itemRead.generation} onTableRead={onTableRead} />;
}
function DiagnosticItemReader(props: Props & { attempt: Attempt; identity: string; metadata: DiagnosticListRow | undefined; tableRead: TableRead; generation: number; onTableRead(next: TableRead): void; onDenied(): void }) {
  const { shortUuidsIn } = useHostIds();
  const { tx } = useHostText();
  const { api, attempt, identity, metadata, tableRead, generation, onTableRead, onDenied } = props;
  const separator = identity.indexOf(':');
  const producer = identity.slice(0, separator);
  const itemKey = identity.slice(separator + 1);
  const paging = tableRead.kind === 'page' ? { tableKey: tableRead.tableKey, rowOffset: tableRead.rowOffset } : {};
  // Key read instance by generation so table paging and returning to all tables start a fresh read without remounting the pager.
  const query = api.useRead<{ item: DiagnosticItem }>('diagnosticItem', { attemptId: attempt.id, producer, itemKey, ...paging }, true, `diagnosticItem:${generation}`);
  useEffect(() => { if (query.denied) onDenied(); }, [query.denied, onDenied]);
  const itemSubjectKey = JSON.stringify([attempt.id, identity]);
  const [held, setHeld] = useState<{ key: string; generation: number; item: DiagnosticItem } | null>(null);
  const answeredItem = !query.denied && query.status === 'done' && query.data?.item && query.data.item.producer === producer && query.data.item.itemKey === itemKey ? query.data.item : null;
  const nextHeld = query.denied
    ? null
    : answeredItem
      ? (held?.key === itemSubjectKey && held.generation === generation ? held : { key: itemSubjectKey, generation, item: answeredItem })
      : held?.key === itemSubjectKey ? held : null;
  if (nextHeld !== held) setHeld(nextHeld);
  if (query.denied) return <DiagnosticState state="no_permission" {...(metadata ? { shape: metadata } : {})} />;
  const loadingPage = query.status === 'loading' && tableRead.kind === 'page' && nextHeld !== null;
  const failedPage = query.status === 'error' && tableRead.kind === 'page' && nextHeld !== null;
  const item = answeredItem ?? (loadingPage || failedPage ? nextHeld.item : null);
  if (!item) {
    return <ReadView query={query} empty={tx(copy.missing)}>{() => <p role="status" className="text-sm">{tx(copy.missing)}</p>}</ReadView>;
  }
  const shape: Shape = metadata ?? { itemKey: item.itemKey, tableCount: item.tables.length, rowCounts: item.tables.map(t => t.totalRows), evidenceCount: item.evidenceRefs.length };
  const occurrences = new Map<string, number>();
  const evidenceRows = item.evidenceRefs.map(ref => {
    const location = `${ref.fileRef}:${ref.line}:${ref.fileSha256}`;
    const occurrence = occurrences.get(location) ?? 0;
    occurrences.set(location, occurrence + 1);
    return { ref, key: `${location}:${occurrence}` };
  });
  const tables = (loadingPage || failedPage) && tableRead.kind === 'page'
    ? item.tables.filter(t => t.tableKey === tableRead.tableKey).map(t => ({ ...t, rowOffset: tableRead.rowOffset, rows: [] }))
    : item.tables;
  return <div className="grid min-w-0 grid-cols-1 gap-4 break-keep">
    <div className="grid min-w-0 gap-1"><h3 className="break-words text-sm font-semibold">{item.title ?? tx(copy.untitled)}</h3><p className="break-all font-mono text-sm text-text-secondary">{item.producer}</p><p className="break-all font-mono text-sm text-text-muted">{item.itemKey}</p></div>
    {item.origin === 'rule' && item.ruleResultId ? <Button variant="link" size="toolbar" className="justify-self-start" title={props.ruleLabels[item.ruleResultId] ?? item.ruleResultId} onClick={() => props.setState?.({ view: 'verify', rule: item.ruleResultId ?? undefined, issue: undefined })}>{shortUuidsIn(props.ruleLabels[item.ruleResultId] ?? tx(copy.openRule))}</Button> : null}
    {tableRead.kind === 'page' ? <div className="flex flex-wrap items-center gap-2 text-sm"><span className="break-all">{tx(copy.selectedTable)} · {tableRead.tableKey}</span><Button variant="link" size="toolbar" onClick={() => onTableRead({ kind: 'initial' })}>{tx(copy.allTables)}</Button></div> : null}
    {item.bodyState !== 'live' ? <DiagnosticState state={item.bodyState} shape={shape} /> : <>
      {item.explanation ? <Section title={tx(copy.explanation)}><p className="whitespace-pre-wrap break-words text-sm">{item.explanation}</p></Section> : null}
      {tables.map(table => <DiagnosticTableView key={table.tableKey} ui={props.ui} table={table} loading={loadingPage} failed={failedPage} retryAction={failedPage ? <ReadView query={query}>{() => null}</ReadView> : undefined} onPage={page => onTableRead({ kind: 'page', tableKey: table.tableKey, rowOffset: page * TABLE_PAGE_SIZE })} />)}
    </>}
    <Section title={tx(copy.evidence)}>{item.evidenceRefs.length ? evidenceRows.map(({ ref, key }) => {
      const file = props.round.sampleSet.files.find(f => f.fileRef === ref.fileRef && f.sha256 === ref.fileSha256);
      const available = !!file && !!props.onOpenSource;
      return <div key={key} className="grid min-w-0 gap-1 text-sm"><p className="break-all font-mono">{ref.fileRef}:{ref.line}</p><Button variant="link" size="toolbar" className="justify-self-start" disabled={!available} onClick={() => { if (file) props.onOpenSource?.(file.order, ref.line); }}>{tx(sharedText.openSource)}</Button>{!available ? <p className="text-text-secondary">{props.onOpenSource ? tx(copy.unavailableSource) : tx(copy.sourceUnavailable)}</p> : null}</div>;
    }) : <p role="status" className="text-sm text-text-secondary">{tx(copy.noEvidence)}</p>}</Section>
  </div>;
}
function DiagnosticCell({ value }: { value: string | number | boolean | null | undefined }) {
  const { tx } = useHostText();
  const [expanded, setExpanded] = useState(false);
  if (typeof value === 'number') return <span className="block w-full text-right font-mono tabular-nums">{value}</span>;
  if (typeof value === 'boolean') return <span>{value ? tx(copy.yes) : tx(copy.no)}</span>;
  const text = value === null || value === undefined ? '—' : String(value);
  const long = text.length > CELL_PREVIEW_LENGTH;
  return <div className="grid min-w-0 gap-1 text-sm"><span className={expanded ? 'whitespace-pre-wrap break-words' : 'line-clamp-2 break-words'}>{long && !expanded ? `${text.slice(0, CELL_PREVIEW_LENGTH)}…` : text}</span>{long ? <Button variant="link" size="toolbar" className="justify-self-start" aria-expanded={expanded} onClick={() => setExpanded(old => !old)}>{expanded ? tx(copy.collapse) : tx(copy.expand)}</Button> : null}</div>;
}
function DiagnosticTableView({ ui, table, loading = false, failed = false, retryAction, onPage }: Pick<ScreenProps, 'ui'> & { table: DiagnosticTable; loading?: boolean; failed?: boolean; retryAction?: ReactNode; onPage(page: number): void }) {
  const { tx } = useHostText();
  const columns = useMemo(() => table.columns.map(column => ({ id: column.key, header: column.label ?? column.key, sortable: false as const, size: COLUMN_WIDTHS[column.type], ...(column.type === 'number' ? { align: 'right' as const } : {}), cell: (row: { cells: Record<string, string | number | boolean | null> }) => <DiagnosticCell value={row.cells[column.key]} /> })), [table.columns]);
  return <div className="min-w-0 max-w-full overflow-x-auto">{ui.table({ title: table.title ?? table.tableKey, hideTitle: false, fill: true, loading, withholdRows: true, summary: failed ? null : undefined, emptyText: failed ? tx(sharedText.loadError) : undefined, emptyAction: retryAction, preferenceKey: `log-lifecycle-diagnostic-table-${table.tableKey}`, rows: table.rows.map((cells, index) => ({ id: `${table.tableKey}:${table.rowOffset + index}`, cells })), columns, pagination: <Pager page={table.rowOffset / TABLE_PAGE_SIZE} size={TABLE_PAGE_SIZE} total={failed ? null : table.totalRows} busy={loading} onChange={onPage} /> })}</div>;
}
