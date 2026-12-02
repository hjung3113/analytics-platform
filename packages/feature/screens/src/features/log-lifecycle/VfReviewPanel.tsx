import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import { Button, ToggleGroup, ToggleGroupItem } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import type { LifecycleApi, ReadState, ScreenProps, TableParts } from './contracts';
import { ReadView, WriteError } from './presentation';
import { VfConflictOnlyDrawer, VfDecisionBadges, VfReviewDrawer } from './VfReviewDrawer';
import type { VfWriteController } from './VfWriteController';
import { vfCopy as copy } from './VfReview.messages';
import { VF_EXCEPTIONS, type VfException, type VfFilter, type VfOverview, type VfReview, type VfRow, type VfTarget } from './VfReview.types';

const VF_REVIEW_PAGE_SIZE = 25;
/** The server's answer to a cursor of another snapshot revision or filter (API doc §Screen queries); the only code that restarts at page one. */
const CURSOR_INVALID = 'cursor_invalid';
const filters = ['all', 'pending'] as const;

/** Why every VF surface of a target is withdrawn: a read of it was refused, or the whole target answered `ok/null`. */
export type VfBlock = 'denied' | 'hidden';

/** `ok` with a body and `selected: null` is one missing item; `ok/null` hides the whole target (API doc §Screen queries). */
export function withdrawal(query: ReadState<VfReview>): VfBlock | null {
  if (query.denied) return 'denied';
  return query.status === 'done' && !query.data ? 'hidden' : null;
}

/** What the badge and the header/Gate summaries draw from one answered read; nothing while it loads, fails or has no snapshot. */
export function overviewOf(status: ReadState<VfReview>['status'], data: VfReview | null): VfOverview | null {
  if (status !== 'done' || !data?.verdictRevision) return null;
  return { verdictRevision: data.verdictRevision, counts: data.counts, updateNeeded: data.followups.updateNeeded };
}

type VfAccess = { scope: string; epoch: number; tabOpen: boolean; withdrawn: VfBlock | null };
type VfAccessEvent =
  | { type: 'target'; scope: string }
  | { type: 'tab'; open: boolean }
  | { type: 'withdraw'; reason: VfBlock; epoch: number }
  | { type: 'retry' };

/**
 * The legal moves of a target's VF access. Every VF read is a protected per-instance read keyed by `epoch`: a new epoch
 * remounts them, so nothing shows until a read started after it answers. A refusal or hidden target from any read of the
 * current epoch withdraws every VF surface and, in the same transition, ends the epoch: the write owner's generation (its
 * drafts, writes and late answers) ends with it. Only a new epoch (another target, a VF tab entry, retry) reads again.
 * Page, filter and Gate changes never release it.
 */
function nextAccess(state: VfAccess, event: VfAccessEvent): VfAccess {
  switch (event.type) {
    case 'target': return { scope: event.scope, epoch: state.epoch + 1, tabOpen: state.tabOpen, withdrawn: null };
    case 'tab': return event.open && state.withdrawn ? { ...state, tabOpen: true, epoch: state.epoch + 1, withdrawn: null } : { ...state, tabOpen: event.open };
    case 'withdraw': return event.epoch === state.epoch && !state.withdrawn ? { ...state, epoch: state.epoch + 1, withdrawn: event.reason } : state;
    case 'retry': return { ...state, epoch: state.epoch + 1, withdrawn: null };
  }
}

/** One Round's VF access state; `tabOpen` is whether the VF tab panel is mounted. */
export function useVfAccess(scope: string, tabOpen: boolean) {
  const [access, dispatch] = useReducer(nextAccess, { scope, epoch: 0, tabOpen, withdrawn: null });
  if (access.scope !== scope) dispatch({ type: 'target', scope });
  else if (access.tabOpen !== tabOpen) dispatch({ type: 'tab', open: tabOpen });
  const { epoch } = access;
  const withdraw = useCallback((reason: VfBlock) => dispatch({ type: 'withdraw', reason, epoch }), [epoch]);
  const retry = useCallback(() => dispatch({ type: 'retry' }), []);
  return { epoch, withdrawn: access.scope === scope ? access.withdrawn : null, withdraw, retry };
}

/** Reports one read instance's answer before paint; a new instance reports nothing (loading) before its first paint. */
function useVfReport(query: ReadState<VfReview>, onWithdraw: (reason: VfBlock) => void, onAnswer?: (overview: VfOverview | null) => void) {
  const { status, data } = query;
  const overview = useMemo(() => overviewOf(status, data), [status, data]);
  const blocked = withdrawal(query);
  useLayoutEffect(() => { onAnswer?.(overview); }, [overview, onAnswer]);
  useLayoutEffect(() => { if (blocked) onWithdraw(blocked); }, [blocked, onWithdraw]);
  return blocked;
}

type Browse = { itemId: string; filter: VfFilter; exceptions: VfException[]; cursors: string[]; read: number };

/**
 * The VF tab panel owns its list read: it mounts with the tab, so every entry reads afresh. Each browse step (filter, chip,
 * page) is a new read instance, so returning to an earlier page never replays its cached answer, also offline.
 */
export function VfReviewPanel({ api, ui, writes, target, itemId, roundSeq, attemptNo, ruleLabels, drawerAvailable, QueueReturnLink, onItem, onOpenRule, onAnswer, onWithdraw }: Pick<ScreenProps, 'api' | 'ui'> & {
  /** The Round-owned draft and write owner of this target's generation: drafts, writes and retries outlive this panel. */
  writes: VfWriteController;
  target: VfTarget; itemId: string; roundSeq: number; attemptNo?: number | undefined;
  ruleLabels: Record<string, string>; drawerAvailable: boolean; QueueReturnLink?: ScreenProps['QueueReturnLink'] | undefined;
  onItem(id: string): void; onOpenRule(id: string): void;
  onAnswer(overview: VfOverview | null): void; onWithdraw(reason: VfBlock): void;
}) {
  const [browse, setBrowse] = useState<Browse>(() => ({ itemId, filter: itemId ? 'pending' : 'all', exceptions: [], cursors: [], read: 0 }));
  // A newly linked item restarts on «결정 필요»; opening one from the table sets `itemId` first and keeps the browse.
  if (browse.itemId !== itemId) setBrowse({ itemId, filter: itemId ? 'pending' : browse.filter, exceptions: [], cursors: [], read: browse.read + 1 });
  const step = useCallback((patch: Partial<Omit<Browse, 'read'>>) => setBrowse(old => ({ ...old, ...patch, read: old.read + 1 })), []);
  const restart = useCallback(() => step({ cursors: [] }), [step]);
  const { filter, exceptions, cursors } = browse;
  const cursor = cursors.at(-1);
  const filtered = filter !== 'all' || exceptions.length > 0 || cursor !== undefined;

  const opener = useRef<HTMLElement | null>(null);
  const updateItem = useCallback((id: string) => { setBrowse(old => ({ ...old, itemId: id })); onItem(id); }, [onItem]);
  const openItem = (id: string, trigger: HTMLElement) => {
    opener.current = trigger;
    writes.dismiss();
    updateItem(id);
  };
  const handler = useRef(openItem);
  useLayoutEffect(() => { handler.current = openItem; });

  const columns = useMemo<TableParts<VfRow & { id: string }>['columns']>(() => [
    { id: 'item', header: copy.item, size: 210, sortable: false, cell: row => <Button type="button" variant="link" size="toolbar" className="h-auto justify-start whitespace-normal text-left" onClick={event => handler.current(row.itemId, event.currentTarget)}><span className="break-all font-mono text-xs">{row.itemId}</span></Button> },
    { id: 'decision', header: copy.decision, size: 250, sortable: false, cell: row => <VfDecisionBadges item={row} /> },
    { id: 'kind', header: copy.kind, size: 96, sortable: false, cell: row => copy.kindLabel[row.reviewKind] },
    { id: 'actor', header: copy.decidedBy, size: 90, sortable: false, cell: row => (row.currentDecision ?? row.previousDecision)?.actor.displayName || '—' },
    { id: 'at', header: copy.decidedAt, size: 156, sortable: false, cell: row => <FeatureTimestamp at={(row.currentDecision ?? row.previousDecision)?.recordedAt} notation="list" /> },
  ], []);

  const linked = !!itemId && drawerAvailable;
  return <div className="grid min-w-0 grid-cols-1 gap-3 break-keep" data-testid="vf-review-items">
    {QueueReturnLink ? <div className="flex justify-end"><Button asChild variant="link" size="toolbar"><QueueReturnLink>{copy.returnPending}</QueueReturnLink></Button></div> : null}
    <VfListRead key={`${browse.read}:${writes.reads}`} api={api} params={{ ...target, limit: VF_REVIEW_PAGE_SIZE, filter, exceptions, ...(cursor ? { cursor } : {}) }}
      paged={cursor !== undefined} onAnswer={onAnswer} onWithdraw={onWithdraw} onRestart={restart}>{data => {
      if (data.verdictRevision === null) return !linked ? <p role="status" className="text-sm text-text-secondary">{copy.noSnapshot}</p> : null;
      const { counts, nextCursor } = data;
      const pageControls = <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={copy.title}>
        <ToggleGroup type="single" appearance="filter" size="sm" aria-label={copy.queueStatus} value={filter} onValueChange={value => {
          const match = filters.find(option => option === value);
          if (match) step({ filter: match, cursors: [] });
        }}>
          {filters.map(key => <ToggleGroupItem key={key} value={key} appearance="selected-filter">{copy.filters[key]} <strong>{counts[key]}</strong></ToggleGroupItem>)}
        </ToggleGroup>
        <div className="flex flex-wrap items-center gap-1">
          {VF_EXCEPTIONS.map(key => <Button key={key} type="button" size="toolbar" variant={exceptions.includes(key) ? 'secondary' : 'ghost'} aria-pressed={exceptions.includes(key)}
            onClick={() => step({ cursors: [], exceptions: exceptions.includes(key) ? exceptions.filter(value => value !== key) : [...exceptions, key] })}>
            {copy.filters[key]} <strong>{counts[key]}</strong>{exceptions.includes(key) ? <X className="size-3" aria-hidden /> : null}
          </Button>)}
        </div>
      </div>;
      return ui.table({ title: copy.title, rows: data.rows.map(row => ({ ...row, id: row.itemId })), columns, activeRowId: itemId, pageControls,
        emptyAction: filtered ? <Button size="toolbar" variant="secondary" onClick={() => step({ filter: 'all', exceptions: [], cursors: [] })}>{copy.filters.all}</Button> : null,
        pagination: <div className="flex items-center justify-end gap-2 text-xs">
          <span>{copy.page(cursors.length + 1)}</span>
          <Button type="button" variant="secondary" size="toolbar" disabled={!cursor} onClick={() => step({ cursors: cursors.slice(0, -1) })}>{copy.previous}</Button>
          <Button type="button" variant="secondary" size="toolbar" disabled={!nextCursor} onClick={() => { if (nextCursor) step({ cursors: [...cursors, nextCursor] }); }}>{copy.next}</Button>
        </div>,
        preferenceKey: 'log-lifecycle-vf-review', fill: true, filterKey: JSON.stringify([filter, exceptions, cursor]),
      });
    }}</VfListRead>
    {linked ? <SelectedVfReview key={itemId} api={api} ui={ui} target={target} writes={writes}
      itemId={itemId} roundSeq={roundSeq} attemptNo={attemptNo} ruleLabels={ruleLabels} opener={opener}
      onClose={() => updateItem('')} onOpenRule={onOpenRule} onWithdraw={onWithdraw} /> : null}
  </div>;
}

/** One browse step's list read. Its answer feeds the badge and summaries while the tab is open. */
function VfListRead({ api, params, paged, onAnswer, onWithdraw, onRestart, children }: {
  api: LifecycleApi; params: Record<string, unknown>; paged: boolean; onAnswer(overview: VfOverview | null): void;
  onWithdraw(reason: VfBlock): void; onRestart(): void; children(data: VfReview): ReactNode;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', params);
  const blocked = useVfReport(query, onWithdraw, onAnswer);
  // Only an expired cursor restarts, once, at page one. A timeout, 429 or other failure keeps the page and its retry.
  const expired = paged && query.status === 'error' && query.code === CURSOR_INVALID;
  useEffect(() => { if (expired) onRestart(); }, [expired, onRestart]);
  if (blocked || expired) return null;
  return <ReadView query={query}>{children}</ReadView>;
}

/** What the tab shows once a target is withdrawn; retry starts a new epoch of reads. */
export function VfWithdrawn({ reason, retry }: { reason: VfBlock; retry(): void }) {
  if (reason === 'denied') return <ReadView query={{ status: 'error', denied: true, data: null, retry }}>{() => null}</ReadView>;
  return <div className="grid justify-items-start gap-2">
    <p role="status" className="text-sm text-text-secondary">{copy.notFound}</p>
    <Button type="button" variant="secondary" size="toolbar" onClick={retry}>{copy.retry}</Button>
  </div>;
}

type DetailRead = { reads: number; query: ReadState<VfReview>; blocked: VfBlock | null };
const DETAIL_LOADING: ReadState<VfReview> = { status: 'loading', data: null, retry: () => undefined };

function sameDetailRead(old: DetailRead, query: ReadState<VfReview>, blocked: VfBlock | null): boolean {
  const before = old.query;
  return old.blocked === blocked && before.status === query.status && before.denied === query.denied && before.code === query.code
    && before.retry === query.retry && (before.data === query.data || JSON.stringify(before.data) === JSON.stringify(query.data));
}

/**
 * One protected detail read, rendering nothing: keyed by the owner's `reads`, so the re-read after an answer is a new read
 * instance (never the prior answer) while the drawer around it stays. It reports its state up and withdraws the target on
 * a refusal or hidden answer.
 */
function VfDetailRead({ api, params, onWithdraw, onRead }: {
  api: LifecycleApi; params: Record<string, unknown>; onWithdraw(reason: VfBlock): void;
  onRead(query: ReadState<VfReview>, blocked: VfBlock | null): void;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', params);
  const blocked = useVfReport(query, onWithdraw);
  const latestRetry = useRef(query.retry);
  useLayoutEffect(() => { latestRetry.current = query.retry; });
  const retry = useCallback(() => latestRetry.current(), []);
  const { status, data, denied, code } = query;
  useLayoutEffect(() => {
    onRead({ status, data, code, retry, ...(denied === undefined ? {} : { denied }) }, blocked);
  }, [status, data, denied, code, retry, blocked, onRead]);
  return null;
}

/**
 * The open item: a fresh protected read on every open and after every answer. A refusal or a hidden target here withdraws
 * the whole target, drawer included. Once the item's drawer has opened it stays open through later re-reads, with their
 * loading, failure and read retry inside it. An unconfirmed write keeps the drawer open with its same-request retry above
 * the detail, also while the detail loads, fails or lost its item, and every send path of the item stays locked until it
 * settles; a recheck refused for the write right waits for the re-read to show the right again.
 */
function SelectedVfReview({ api, ui, target, writes, itemId, roundSeq, attemptNo, ruleLabels, opener, onClose, onOpenRule, onWithdraw }: Pick<ScreenProps, 'api' | 'ui'> & {
  target: VfTarget; writes: VfWriteController; itemId: string; roundSeq: number; attemptNo?: number | undefined; ruleLabels: Record<string, string>;
  opener: RefObject<HTMLElement | null>; onClose(): void; onOpenRule(id: string): void; onWithdraw(reason: VfBlock): void;
}) {
  const { reads, deleteDraft } = writes;
  const [read, setRead] = useState<DetailRead | null>(null);
  const [kept, setKept] = useState(false);
  // An equal answer (same state, structurally equal body) keeps the stored read, so a reader whose body is rebuilt per render settles.
  const onRead = useCallback((query: ReadState<VfReview>, blocked: VfBlock | null) => setRead(old => old?.reads === reads && sameDetailRead(old, query, blocked) ? old : { reads, query, blocked }), [reads]);
  const current = read?.reads === reads ? read : null;
  const query = current?.query ?? DETAIL_LOADING;
  const blocked = current?.blocked ?? null;
  const draft = writes.draft(itemId);
  const write = writes.write(itemId);
  const unconfirmed = writes.unconfirmed(itemId);
  const missingWithoutConflict = !blocked && query.status === 'done' && query.data !== null && query.data.selected?.itemId !== itemId && !draft?.conflict;
  useLayoutEffect(() => {
    if (missingWithoutConflict) deleteDraft(itemId);
  }, [missingWithoutConflict, deleteDraft, itemId]);
  const reader = <VfDetailRead key={reads} api={api} params={{ ...target, itemId, limit: 1 }} onWithdraw={onWithdraw} onRead={onRead} />;
  const selected = !blocked && query.status === 'done' && query.data?.selected?.itemId === itemId ? query.data.selected : null;
  const opened = !blocked && (kept || unconfirmed || !!selected || (query.status === 'done' && !!query.data && !!draft?.conflict));
  if (opened && !kept) setKept(true);
  if (blocked) return <>{reader}{null}</>;
  const detail = <ReadView query={query} empty={copy.notFound}>{data => {
    if (!selected) {
      if (draft?.conflict) return <VfConflictOnlyDrawer itemId={itemId} conflict={draft.conflict} draft={draft} onDismiss={() => { writes.deleteDraft(itemId); onClose(); }} />;
      return <p role="status" className="text-sm text-text-secondary">{copy.notFound}</p>;
    }
    return <VfReviewDrawer item={selected} ruleLabels={ruleLabels} onOpenRule={onOpenRule}
      canDecide={data.canDecide === true} draft={draft} pending={writes.pending} writeResult={write?.result ?? null} unconfirmed={unconfirmed}
      onChangeDraft={next => writes.setDraft(itemId, next)} onDismissDraft={() => writes.deleteDraft(itemId)}
      onSubmit={(choice, reason, options) => writes.submit(itemId, choice, reason, options)} onRetryWrite={() => writes.retry(itemId)} />;
  }}</ReadView>;
  if (!opened) return <>{reader}{detail}</>;
  // A refused recheck shows until a re-read answers with the write right again; only then may the same request be rechecked.
  const decidable = query.status === 'done' && query.data?.canDecide === true;
  const refused = write?.refused && !decidable ? write.refused : null;
  const status = unconfirmed && write
    ? <div role="status" className="grid gap-2">
      {refused ? <><WriteError result={refused} /><p className="text-xs text-text-secondary">{copy.recheckRefused}</p></> : null}
      <WriteError result={write.result} onRetry={() => writes.retry(itemId)} retryDisabled={writes.pending || (!!write.refused && !decidable)} />
    </div>
    : null;
  return <>{reader}{ui.drawer({
    id: itemId, title: copy.drawerTitle, subtitle: copy.drawerSubtitle(roundSeq, attemptNo), returnFocusRef: opener, requestClose: onClose,
    body: <div className="grid min-w-0 gap-4">{status}{detail}</div>,
  })}</>;
}
