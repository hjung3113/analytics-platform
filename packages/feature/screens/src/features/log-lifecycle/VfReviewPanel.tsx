import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import { Button, Callout, ToggleGroup, ToggleGroupItem } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import type { LifecycleApi, ReadState, ScreenProps, TableParts } from './contracts';
import { ReadView, WriteError } from './presentation';
import { VfConflictOnlyDrawer, VfDecisionBadges, VfReviewDrawer, type VfReviewDrawerSubmit, type VfReviewDrawerWrite } from './VfReviewDrawer';
import { clearVfDraftsForRequest, deleteVfDraft, nextPendingInPage, pruneVfDraftsForSession, setVfDraft, useVfDraft } from './VfReviewDrafts';
import type { VfWriteController } from './VfWriteController';
import { vfCopy as copy } from './VfReview.messages';
import {
  VF_EXCEPTIONS, type VfDraft, type VfDraftScope, type VfException, type VfFilter, type VfOverview, type VfReview, type VfRow, type VfTarget,
} from './VfReview.types';

const VF_REVIEW_PAGE_SIZE = 25;
/** Server maximum page size for `vfReviewItems` (API doc §Screen queries); used when scanning for the next pending item. */
const VF_PENDING_SCAN_LIMIT = 100;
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
 * current epoch withdraws every VF surface; only a new epoch (another target, a VF tab entry, retry) reads again. Page,
 * filter and Gate changes never release it.
 */
function nextAccess(state: VfAccess, event: VfAccessEvent): VfAccess {
  switch (event.type) {
    case 'target': return { scope: event.scope, epoch: state.epoch + 1, tabOpen: state.tabOpen, withdrawn: null };
    case 'tab': return event.open && state.withdrawn ? { ...state, tabOpen: true, epoch: state.epoch + 1, withdrawn: null } : { ...state, tabOpen: event.open };
    case 'withdraw': return event.epoch === state.epoch && state.withdrawn !== event.reason ? { ...state, withdrawn: event.reason } : state;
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
function useVfReport(query: ReadState<VfReview>, onWithdraw: (reason: VfBlock) => void, onData: (data: VfReview) => void, onAnswer?: (overview: VfOverview | null) => void) {
  const { status, data } = query;
  const overview = useMemo(() => overviewOf(status, data), [status, data]);
  const blocked = withdrawal(query);
  useLayoutEffect(() => { onAnswer?.(overview); }, [overview, onAnswer]);
  useLayoutEffect(() => { if (status === 'done' && data) onData(data); }, [status, data, onData]);
  useLayoutEffect(() => { if (blocked) onWithdraw(blocked); }, [blocked, onWithdraw]);
  return blocked;
}

type Browse = { itemId: string; filter: VfFilter; exceptions: VfException[]; cursors: string[]; read: number };

/**
 * The VF tab panel owns its list read: it mounts with the tab, so every entry reads afresh. Each browse step (filter, chip,
 * page) is a new read instance, so returning to an earlier page never replays its cached answer, also offline.
 */
export function VfReviewPanel({ api, ui, writes, target, draftScope, itemId, roundSeq, attemptNo, ruleLabels, drawerAvailable, QueueReturnLink, onItem, onOpenRule, onAnswer, onWithdraw }: Pick<ScreenProps, 'api' | 'ui'> & {
  /** The Round-owned write controller of this target: writes, retries and the post-save state outlive this panel. */
  writes: VfWriteController;
  target: VfTarget; draftScope: VfDraftScope; itemId: string; roundSeq: number; attemptNo?: number | undefined;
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

  // The panel calls the controller from effects; the ref keeps its latest render (written after render, never during it).
  const writer = useRef(writes);
  useLayoutEffect(() => { writer.current = writes; });
  const observe = useCallback((data: VfReview) => writer.current.observe(target.attemptId, data), [target.attemptId]);
  const followupRef = useRef<HTMLDivElement | null>(null);
  const [followupJump, setFollowupJump] = useState(0);
  const lastFollowupJump = useRef(0);
  useEffect(() => {
    if (followupJump !== lastFollowupJump.current) {
      followupRef.current?.scrollIntoView({ block: 'start' });
      followupRef.current?.focus();
      lastFollowupJump.current = followupJump;
    }
  }, [followupJump]);

  const activeScope = useRef(draftScope);
  useLayoutEffect(() => { activeScope.current = draftScope; }, [draftScope]);
  useLayoutEffect(() => { pruneVfDraftsForSession(draftScope.sessionGeneration); }, [draftScope.sessionGeneration]);

  const handleWithdraw = useCallback((reason: VfBlock) => {
    clearVfDraftsForRequest(draftScope);
    onWithdraw(reason);
  }, [draftScope, onWithdraw]);

  const opener = useRef<HTMLElement | null>(null);
  const updateItem = useCallback((id: string) => { setBrowse(old => ({ ...old, itemId: id })); onItem(id); }, [onItem]);
  const openItem = (id: string, trigger: HTMLElement) => {
    opener.current = trigger;
    writes.dismiss();
    updateItem(id);
  };
  const handler = useRef(openItem);
  useLayoutEffect(() => { handler.current = openItem; });

  const handleScanDone = useCallback((nextItemId: string | null, scanPending: number) => {
    writer.current.scanDone(nextItemId, scanPending);
    if (nextItemId) {
      setBrowse(old => ({ itemId: nextItemId, filter: 'pending', exceptions: [], cursors: [], read: old.read + 1 }));
      onItem(nextItemId);
    }
  }, [onItem]);
  const scanCallbacks = useMemo(() => ({
    onPage: (cursor: string, wrap: string | null) => writer.current.scanPage(cursor, wrap),
    onRestart: () => writer.current.scanRestart(),
    onError: () => writer.current.scanFailed(),
  }), []);

  const goToFollowup = useCallback(() => {
    updateItem('');
    setFollowupJump(n => n + 1);
  }, [updateItem]);

  const columns = useMemo<TableParts<VfRow & { id: string }>['columns']>(() => [
    { id: 'item', header: copy.item, size: 210, sortable: false, cell: row => <Button type="button" variant="link" size="toolbar" className="h-auto justify-start whitespace-normal text-left" onClick={event => handler.current(row.itemId, event.currentTarget)}><span className="break-all font-mono text-xs">{row.itemId}</span></Button> },
    { id: 'decision', header: copy.decision, size: 250, sortable: false, cell: row => <VfDecisionBadges item={row} /> },
    { id: 'kind', header: copy.kind, size: 96, sortable: false, cell: row => copy.kindLabel[row.reviewKind] },
    { id: 'actor', header: copy.decidedBy, size: 90, sortable: false, cell: row => (row.currentDecision ?? row.previousDecision)?.actor.displayName || '—' },
    { id: 'at', header: copy.decidedAt, size: 156, sortable: false, cell: row => <FeatureTimestamp at={(row.currentDecision ?? row.previousDecision)?.recordedAt} notation="list" /> },
  ], []);

  const linked = !!itemId && drawerAvailable;
  const post = writes.postSave;
  const scan = post?.phase === 'scanning' ? post : null;
  const write = writes.write(itemId);
  return <div className="grid min-w-0 grid-cols-1 gap-3 break-keep" data-testid="vf-review-items">
    <VfListRead key={`${browse.read}:${writes.reads}`} api={api} params={{ ...target, limit: VF_REVIEW_PAGE_SIZE, filter, exceptions, ...(cursor ? { cursor } : {}) }}
      paged={cursor !== undefined} onAnswer={onAnswer} onData={observe} onWithdraw={handleWithdraw} onRestart={restart}>{data => {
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
    <div ref={followupRef} tabIndex={-1} aria-label={copy.followupArea} data-testid="vf-followup-anchor" className="focus-visible:outline focus-visible:outline-focus-ring" />
    {scan ? <VfNextPendingScan key={`${scan.scan.run}:${scan.scan.cursor ?? ''}`} api={api} target={target}
      fromItemId={scan.fromItemId} cursor={scan.scan.cursor} firstPending={scan.scan.firstPending} restarted={scan.scan.restarted}
      {...scanCallbacks} onDone={handleScanDone} onData={observe} onWithdraw={handleWithdraw} /> : null}
    {linked ? <SelectedVfReview key={`${itemId}:${writes.reads}`} api={api} ui={ui} target={target} draftScope={draftScope}
      itemId={itemId} roundSeq={roundSeq} attemptNo={attemptNo} ruleLabels={ruleLabels} opener={opener}
      pending={writes.pending || scan !== null}
      writeResult={write?.result ?? null}
      unconfirmed={writes.unconfirmed(itemId)}
      status={<VfWriteStatus writes={writes} itemId={itemId} attemptId={target.attemptId} QueueReturnLink={QueueReturnLink} onGoToFollowup={goToFollowup} />}
      hasStatus={hasVfWriteStatus(writes, itemId)}
      onSubmit={(choice, reason, options) => writes.submit(itemId, choice, reason, options)}
      onRetryWrite={() => writes.retry(itemId)}
      onClose={() => updateItem('')} onOpenRule={onOpenRule} onData={observe} onWithdraw={handleWithdraw} /> : null}
  </div>;
}

/** Scans refreshed pending pages (ascending `itemId`) after a save to open the next pending item, wrapping once. */
function VfNextPendingScan({ api, target, fromItemId, cursor, firstPending, restarted, onPage, onRestart, onDone, onError, onData, onWithdraw }: {
  api: LifecycleApi; target: VfTarget; fromItemId: string; cursor: string | null; firstPending: string | null; restarted: boolean;
  onPage(nextCursor: string, wrap: string | null): void; onRestart(): void; onDone(nextItemId: string | null, scanPending: number): void;
  onError(): void; onData(data: VfReview): void; onWithdraw(reason: VfBlock): void;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', {
    ...target, filter: 'pending', limit: VF_PENDING_SCAN_LIMIT, ...(cursor ? { cursor } : {}),
  });
  const blocked = useVfReport(query, onWithdraw, onData);
  useEffect(() => {
    if (blocked) return;
    if (query.status === 'error') {
      if (cursor && query.code === CURSOR_INVALID && !restarted) onRestart();
      else onError();
      return;
    }
    if (query.status !== 'done' || !query.data) return;
    const found = nextPendingInPage(query.data.rows, fromItemId, firstPending);
    if (found.nextAfter) { onDone(found.nextAfter, query.data.counts.pending); return; }
    if (query.data.nextCursor && query.data.rows.length > 0) { onPage(query.data.nextCursor, found.firstPending); return; }
    onDone(found.firstPending, query.data.counts.pending);
  }, [blocked, query.status, query.data, query.code, cursor, restarted, fromItemId, firstPending, onPage, onRestart, onDone, onError]);
  return null;
}

/** One browse step's list read. Its answer feeds the badge and summaries while the tab is open. */
function VfListRead({ api, params, paged, onAnswer, onData, onWithdraw, onRestart, children }: {
  api: LifecycleApi; params: Record<string, unknown>; paged: boolean; onAnswer(overview: VfOverview | null): void; onData(data: VfReview): void;
  onWithdraw(reason: VfBlock): void; onRestart(): void; children(data: VfReview): ReactNode;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', params);
  const blocked = useVfReport(query, onWithdraw, onData, onAnswer);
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

/** Whether the write controller has something to show for this item (see `VfWriteStatus`). */
function hasVfWriteStatus(writes: VfWriteController, itemId: string): boolean {
  const post = writes.postSave;
  if (writes.unconfirmed(itemId)) return true;
  if (!post) return false;
  return post.phase === 'next' ? post.nextItemId === itemId : post.fromItemId === itemId;
}

/**
 * The controller's state for one item, drawn above the detail so it stays while the detail loads, fails or lost its item:
 * an unconfirmed write's same-request retry, then the post-save receipt with the scan state. «모두 처리했습니다» needs the
 * latest protected answer of this attempt to report `counts.pending === 0`.
 */
function VfWriteStatus({ writes, itemId, attemptId, QueueReturnLink, onGoToFollowup }: {
  writes: VfWriteController; itemId: string; attemptId: string; QueueReturnLink?: ScreenProps['QueueReturnLink'] | undefined; onGoToFollowup(): void;
}) {
  const write = writes.write(itemId);
  const post = writes.postSave;
  const unconfirmed = write && writes.unconfirmed(itemId) ? <WriteError result={write.result} onRetry={() => writes.retry(itemId)} retryDisabled={writes.pending} /> : null;
  let receipt: ReactNode = null;
  switch (post?.phase) {
    case 'scanning':
      if (post.fromItemId === itemId) receipt = <Callout tone="emerald" size="compact" title={copy.saved}>{null}</Callout>;
      break;
    case 'next':
      if (post.nextItemId === itemId) receipt = <Callout tone="emerald" size="compact" title={copy.nextItem}>{null}</Callout>;
      break;
    case 'failed':
      if (post.fromItemId === itemId) {
        receipt = <Callout tone="amber" size="compact" title={copy.saved}>
          <div className="flex flex-wrap items-center gap-2">
            <p>{copy.scanFailed}</p>
            <Button type="button" size="toolbar" variant="secondary" onClick={writes.retryScan}>{copy.scanRetry}</Button>
          </div>
        </Callout>;
      }
      break;
    case 'exhausted': {
      if (post.fromItemId !== itemId) break;
      const observed = writes.observed;
      const allDone = observed?.attemptId === attemptId && observed.pending === 0;
      receipt = allDone ? <Callout tone="emerald" size="compact" title={copy.resultSaved}>
        <div className="flex flex-wrap items-center gap-2">
          {observed.canRequestFollowup ? <Button type="button" size="toolbar" variant="secondary" onClick={onGoToFollowup}>{copy.apply}</Button> : null}
          {QueueReturnLink ? <Button asChild variant="link" size="toolbar"><QueueReturnLink>{copy.returnPending}</QueueReturnLink></Button> : null}
        </div>
      </Callout> : <Callout tone="emerald" size="compact" title={copy.saved}>{null}</Callout>;
      break;
    }
    case undefined:
      break;
  }
  if (!unconfirmed && !receipt) return null;
  return <div role="status" className="grid gap-2">{unconfirmed}{receipt}</div>;
}

/**
 * A fresh protected read on every open. A refusal or a hidden target here withdraws the whole target, not just the drawer.
 * While the controller has a status for the item, the drawer stays open around the detail's loading, error or not-found state.
 */
function SelectedVfReview({ api, ui, target, draftScope, itemId, roundSeq, attemptNo, ruleLabels, opener, pending, writeResult, unconfirmed, status, hasStatus, onSubmit, onRetryWrite, onClose, onOpenRule, onData, onWithdraw }: Pick<ScreenProps, 'api' | 'ui'> & {
  target: VfTarget; draftScope: VfDraftScope; itemId: string; roundSeq: number; attemptNo?: number | undefined; ruleLabels: Record<string, string>;
  opener: RefObject<HTMLElement | null>; pending: boolean; writeResult: VfReviewDrawerWrite; unconfirmed: boolean; status: ReactNode; hasStatus: boolean;
  onSubmit: VfReviewDrawerSubmit; onRetryWrite(): void;
  onClose(): void; onOpenRule(id: string): void; onData(data: VfReview): void; onWithdraw(reason: VfBlock): void;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', { ...target, itemId, limit: 1 });
  const blocked = useVfReport(query, onWithdraw, onData);
  const draft = useVfDraft(draftScope, itemId);
  const missingWithoutConflict = !blocked && query.status === 'done' && query.data !== null && query.data.selected?.itemId !== itemId && !draft?.conflict;
  useLayoutEffect(() => {
    if (missingWithoutConflict) deleteVfDraft(draftScope, itemId);
  }, [missingWithoutConflict, draftScope, itemId]);
  if (blocked) return null;
  const dismissDraft = () => deleteVfDraft(draftScope, itemId);
  const changeDraft = (next: VfDraft) => setVfDraft(draftScope, itemId, next);
  const selected = query.status === 'done' && query.data?.selected?.itemId === itemId ? query.data.selected : null;
  const detail = <ReadView query={query} empty={copy.notFound}>{data => {
    if (!selected) {
      if (draft?.conflict) return <VfConflictOnlyDrawer itemId={itemId} conflict={draft.conflict} draft={draft} onDismiss={() => { dismissDraft(); onClose(); }} />;
      return <p role="status" className="text-sm text-text-secondary">{copy.notFound}</p>;
    }
    return <VfReviewDrawer item={selected} ruleLabels={ruleLabels} onOpenRule={onOpenRule}
      canDecide={data.canDecide === true} draft={draft} pending={pending} writeResult={writeResult} unconfirmed={unconfirmed}
      onChangeDraft={changeDraft} onDismissDraft={dismissDraft} onSubmit={onSubmit} onRetryWrite={onRetryWrite} />;
  }}</ReadView>;
  const opened = hasStatus || !!selected || (query.status === 'done' && !!query.data && !!draft?.conflict);
  if (!opened) return detail;
  return ui.drawer({
    id: itemId, title: copy.drawerTitle, subtitle: copy.drawerSubtitle(roundSeq, attemptNo), returnFocusRef: opener, requestClose: onClose,
    body: <div className="grid min-w-0 gap-4">{status}{detail}</div>,
  });
}
