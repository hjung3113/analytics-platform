import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import { Button, Callout, ToggleGroup, ToggleGroupItem } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import type { LifecycleApi, ReadState, ScreenProps, TableParts, WriteResult } from './contracts';
import { ReadView, writeFailure } from './presentation';
import { VfConflictOnlyDrawer, VfDecisionBadges, VfReviewDrawer } from './VfReviewDrawer';
import {
  clearVfDraftsForRequest, deleteVfDraft, getVfDraft, nextPendingInPage, pruneVfDraftsForSession, setVfDraft, useVfDraft, vfConflictCode,
} from './VfReviewDrafts';
import { vfCopy as copy } from './VfReview.messages';
import {
  VF_EXCEPTIONS, type VfBinding, type VfChoice, type VfCompletion, type VfDraft, type VfDraftScope, type VfException, type VfFilter, type VfOverview, type VfReview, type VfRow, type VfTarget,
} from './VfReview.types';

const VF_REVIEW_PAGE_SIZE = 25;
/** Server maximum page size for `vfReviewItems` (API doc §Screen queries); used when scanning for the next pending item. */
const VF_PENDING_SCAN_LIMIT = 100;
/** The server's answer to a cursor of another snapshot revision or filter (API doc §Screen queries); the only code that restarts at page one. */
const CURSOR_INVALID = 'cursor_invalid';
/** The HTTP adapter's `unknown` message for a 404 write reply: the target is gone or hidden (API doc §Human actions). */
const WRITE_TARGET_GONE = 'http_404';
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
function useVfReport(query: ReadState<VfReview>, onWithdraw: (reason: VfBlock) => void, onAnswer?: (overview: VfOverview | null) => void) {
  const { status, data } = query;
  const overview = useMemo(() => overviewOf(status, data), [status, data]);
  const blocked = withdrawal(query);
  useLayoutEffect(() => { onAnswer?.(overview); }, [overview, onAnswer]);
  useLayoutEffect(() => { if (blocked) onWithdraw(blocked); }, [blocked, onWithdraw]);
  return blocked;
}

type Browse = { itemId: string; filter: VfFilter; exceptions: VfException[]; cursors: string[]; read: number };
type ScanState = { fromItemId: string; run: number; cursor: string | null; firstPending: string | null; restarted: boolean };
type SubmittedDraft = { choice: VfChoice; reason: string; expectedVersion: number; binding: VfBinding };
type WriteFeedback = { itemId: string; result: WriteResult; submitted: SubmittedDraft };

/** A write reply that says the target itself is gone or hidden: the same withdrawal as a refused or `ok/null` read. */
function targetGone(result: WriteResult): boolean {
  return result.outcome === 'not_found' || (result.outcome === 'unknown' && result.message === WRITE_TARGET_GONE);
}

/**
 * The VF tab panel owns its list read: it mounts with the tab, so every entry reads afresh. Each browse step (filter, chip,
 * page) is a new read instance, so returning to an earlier page never replays its cached answer, also offline.
 */
export function VfReviewPanel({ api, ui, target, draftScope, itemId, roundSeq, attemptNo, ruleLabels, drawerAvailable, QueueReturnLink, onItem, onOpenRule, onAnswer, onWithdraw }: Pick<ScreenProps, 'api' | 'ui'> & {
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

  const decideAction = api.useAction('itemDecide');
  const [detailRead, setDetailRead] = useState(0);
  const [completion, setCompletion] = useState<VfCompletion | null>(null);
  const [scan, setScan] = useState<ScanState | null>(null);
  const [writeFeedback, setWriteFeedback] = useState<WriteFeedback | null>(null);
  // Writes whose outcome is not known yet, per item. Until one settles, its item sends nothing but that request's `retry()`.
  const [unconfirmed, setUnconfirmed] = useState<Record<string, WriteFeedback>>({});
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
    setScan(null);
    onWithdraw(reason);
  }, [draftScope, onWithdraw]);

  const opener = useRef<HTMLElement | null>(null);
  const updateItem = useCallback((id: string) => { setBrowse(old => ({ ...old, itemId: id })); onItem(id); }, [onItem]);
  const openItem = (id: string, trigger: HTMLElement) => {
    opener.current = trigger;
    setCompletion(null);
    setWriteFeedback(null);
    updateItem(id);
  };
  const handler = useRef(openItem);
  useLayoutEffect(() => { handler.current = openItem; });

  const settleWrite = useCallback((result: WriteResult, targetItemId: string, scope: VfDraftScope, submitted: SubmittedDraft) => {
    if (activeScope.current !== scope) return;
    if (targetGone(result)) {
      handleWithdraw('hidden');
      return;
    }
    if (result.outcome === 'unknown') {
      setUnconfirmed(old => ({ ...old, [targetItemId]: { itemId: targetItemId, result, submitted } }));
      return;
    }
    setUnconfirmed(old => {
      if (!(targetItemId in old)) return old;
      const { [targetItemId]: _settled, ...rest } = old;
      return rest;
    });
    if (result.outcome === 'ok') {
      deleteVfDraft(scope, targetItemId);
      setWriteFeedback(null);
      setScan(old => ({ fromItemId: targetItemId, run: (old?.run ?? 0) + 1, cursor: null, firstPending: null, restarted: false }));
      return;
    }
    const conflict = vfConflictCode(result);
    if (conflict) {
      const existing = getVfDraft(scope, targetItemId);
      setVfDraft(scope, targetItemId, {
        choice: existing?.choice || submitted.choice,
        reason: existing?.reason ?? submitted.reason,
        baseVersion: existing?.baseVersion ?? submitted.expectedVersion,
        baseBinding: existing?.baseBinding ?? submitted.binding,
        conflict,
      });
      setWriteFeedback(null);
      setDetailRead(n => n + 1);
      step({});
      return;
    }
    if (result.outcome === 'forbidden') {
      deleteVfDraft(scope, targetItemId);
      setWriteFeedback({ itemId: targetItemId, result, submitted });
      setDetailRead(n => n + 1);
      step({});
      return;
    }
    if (result.outcome === 'invalid' && result.fieldErrors[0]?.code === 'round_closed') {
      setWriteFeedback({ itemId: targetItemId, result, submitted });
      setDetailRead(n => n + 1);
      step({});
      return;
    }
    setWriteFeedback({ itemId: targetItemId, result, submitted });
  }, [handleWithdraw, step]);

  const submitDecision = useCallback(async (targetItemId: string, choice: VfChoice, reason: string, options: { expectedVersion: number; binding: VfBinding }) => {
    if (unconfirmed[targetItemId]) return;
    const scope = draftScope;
    const submitted: SubmittedDraft = { choice, reason, expectedVersion: options.expectedVersion, binding: options.binding };
    setWriteFeedback(null);
    setCompletion(null);
    const payload = {
      requestId: target.requestId,
      itemId: targetItemId,
      verdictRevision: options.binding.verdictRevision,
      snapshotDigest: options.binding.snapshotDigest,
      claimDigest: options.binding.claimDigest,
      membershipDigest: options.binding.membershipDigest,
      evidenceDigest: options.binding.evidenceDigest,
      ruleDigest: options.binding.ruleDigest,
      expectedVersion: options.expectedVersion,
      choice,
      reason: reason.trim(),
    };
    try {
      const result = await decideAction.run(payload);
      settleWrite(result, targetItemId, scope, submitted);
    } catch (cause) {
      const failure = writeFailure(cause);
      if (failure) settleWrite(failure, targetItemId, scope, submitted);
    }
  }, [decideAction, draftScope, settleWrite, target.requestId, unconfirmed]);

  /** The write an item's drawer shows: its unconfirmed request first, else the last answered failure. */
  const feedbackFor = (id: string): WriteFeedback | null => unconfirmed[id] ?? (writeFeedback?.itemId === id ? writeFeedback : null);
  const retryWrite = useCallback(async (feedback: WriteFeedback | null) => {
    if (!feedback?.result.retry) return;
    const scope = draftScope;
    const { itemId: targetItemId, submitted } = feedback;
    try {
      const next = await feedback.result.retry();
      settleWrite(next, targetItemId, scope, submitted);
    } catch (cause) {
      const failure = writeFailure(cause);
      if (failure) settleWrite(failure, targetItemId, scope, submitted);
    }
  }, [draftScope, settleWrite]);

  const handleScanPage = useCallback((nextCursor: string, wrap: string | null) => {
    setScan(old => old ? { ...old, cursor: nextCursor, firstPending: wrap } : null);
  }, []);
  const handleScanRestart = useCallback(() => {
    setScan(old => old && !old.restarted ? { ...old, run: old.run + 1, cursor: null, firstPending: null, restarted: true } : null);
  }, []);
  /** `remaining` is `counts.pending` of the scan's latest read; only 0 there may claim that nothing is left. */
  const handleScanDone = useCallback((fromItemId: string, nextItemId: string | null, remaining: number) => {
    setScan(null);
    // The next item may be the just-decided one (pending again after a remerge), so the detail always reads afresh.
    setDetailRead(n => n + 1);
    if (nextItemId) {
      setCompletion({ itemId: nextItemId, status: 'next' });
      setBrowse(old => ({ itemId: nextItemId, filter: 'pending', exceptions: [], cursors: [], read: old.read + 1 }));
      onItem(nextItemId);
    } else {
      setCompletion({ itemId: fromItemId, status: remaining === 0 ? 'done' : 'saved' });
      setBrowse(old => ({ ...old, read: old.read + 1 }));
    }
  }, [onItem]);
  // The write already succeeded: keep its receipt with the scan failure and offer a scan-only retry.
  const handleScanError = useCallback((fromItemId: string) => {
    setScan(null);
    setCompletion({ itemId: fromItemId, status: 'scanFailed' });
    setDetailRead(n => n + 1);
    setBrowse(old => ({ ...old, read: old.read + 1 }));
  }, []);
  const retryScan = useCallback((fromItemId: string) => {
    setScan(old => ({ fromItemId, run: (old?.run ?? 0) + 1, cursor: null, firstPending: null, restarted: false }));
  }, []);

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
  const itemFeedback = feedbackFor(itemId);
  return <div className="grid min-w-0 grid-cols-1 gap-3 break-keep" data-testid="vf-review-items">
    <VfListRead key={browse.read} api={api} params={{ ...target, limit: VF_REVIEW_PAGE_SIZE, filter, exceptions, ...(cursor ? { cursor } : {}) }}
      paged={cursor !== undefined} onAnswer={onAnswer} onWithdraw={handleWithdraw} onRestart={restart}>{data => {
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
    {scan ? <VfNextPendingScan key={`${scan.run}:${scan.cursor ?? ''}`} api={api} target={target}
      fromItemId={scan.fromItemId} cursor={scan.cursor} firstPending={scan.firstPending} restarted={scan.restarted}
      onPage={handleScanPage} onRestart={handleScanRestart} onDone={handleScanDone} onError={handleScanError} onWithdraw={handleWithdraw} /> : null}
    {linked ? <SelectedVfReview key={`${itemId}:${detailRead}`} api={api} ui={ui} target={target} draftScope={draftScope}
      itemId={itemId} roundSeq={roundSeq} attemptNo={attemptNo} ruleLabels={ruleLabels} opener={opener}
      pending={decideAction.pending || scan !== null}
      writeResult={itemFeedback?.result ?? null}
      completion={completion?.itemId === itemId ? completion : null}
      QueueReturnLink={QueueReturnLink}
      onSubmit={(choice, reason, options) => { void submitDecision(itemId, choice, reason, options); }}
      onRetryWrite={() => { void retryWrite(itemFeedback); }}
      onRetryScan={() => retryScan(itemId)}
      onGoToFollowup={goToFollowup}
      onClose={() => updateItem('')} onOpenRule={onOpenRule} onWithdraw={handleWithdraw} /> : null}
  </div>;
}

/** Scans refreshed pending pages (ascending `itemId`) after a save to open the next pending item, wrapping once. */
function VfNextPendingScan({ api, target, fromItemId, cursor, firstPending, restarted, onPage, onRestart, onDone, onError, onWithdraw }: {
  api: LifecycleApi; target: VfTarget; fromItemId: string; cursor: string | null; firstPending: string | null; restarted: boolean;
  onPage(nextCursor: string, wrap: string | null): void; onRestart(): void; onDone(fromItemId: string, nextItemId: string | null, remaining: number): void;
  onError(fromItemId: string): void; onWithdraw(reason: VfBlock): void;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', {
    ...target, filter: 'pending', limit: VF_PENDING_SCAN_LIMIT, ...(cursor ? { cursor } : {}),
  });
  const blocked = useVfReport(query, onWithdraw);
  useEffect(() => {
    if (blocked) return;
    if (query.status === 'error') {
      if (cursor && query.code === CURSOR_INVALID && !restarted) onRestart();
      else onError(fromItemId);
      return;
    }
    if (query.status !== 'done' || !query.data) return;
    const found = nextPendingInPage(query.data.rows, fromItemId, firstPending);
    if (found.nextAfter) { onDone(fromItemId, found.nextAfter, query.data.counts.pending); return; }
    if (query.data.nextCursor && query.data.rows.length > 0) { onPage(query.data.nextCursor, found.firstPending); return; }
    onDone(fromItemId, found.firstPending, query.data.counts.pending);
  }, [blocked, query.status, query.data, query.code, cursor, restarted, fromItemId, firstPending, onPage, onRestart, onDone, onError]);
  return null;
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

/** A fresh protected read on every open. A refusal or a hidden target here withdraws the whole target, not just the drawer. */
function SelectedVfReview({ api, ui, target, draftScope, itemId, roundSeq, attemptNo, ruleLabels, opener, pending, writeResult, completion, QueueReturnLink, onSubmit, onRetryWrite, onRetryScan, onGoToFollowup, onClose, onOpenRule, onWithdraw }: Pick<ScreenProps, 'api' | 'ui'> & {
  target: VfTarget; draftScope: VfDraftScope; itemId: string; roundSeq: number; attemptNo?: number | undefined; ruleLabels: Record<string, string>;
  opener: RefObject<HTMLElement | null>; pending: boolean; writeResult: WriteResult | null; completion: VfCompletion | null;
  QueueReturnLink?: ScreenProps['QueueReturnLink'] | undefined;
  onSubmit(choice: VfChoice, reason: string, options: { expectedVersion: number; binding: VfBinding }): void;
  onRetryWrite(): void; onRetryScan(): void; onGoToFollowup(): void;
  onClose(): void; onOpenRule(id: string): void; onWithdraw(reason: VfBlock): void;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', { ...target, itemId, limit: 1 });
  const blocked = useVfReport(query, onWithdraw);
  const draft = useVfDraft(draftScope, itemId);
  const missingWithoutConflict = !blocked && query.status === 'done' && query.data !== null && query.data.selected?.itemId !== itemId && !draft?.conflict;
  useLayoutEffect(() => {
    if (missingWithoutConflict) deleteVfDraft(draftScope, itemId);
  }, [missingWithoutConflict, draftScope, itemId]);
  if (blocked) return null;
  const dismissDraft = () => deleteVfDraft(draftScope, itemId);
  const changeDraft = (next: VfDraft) => setVfDraft(draftScope, itemId, next);
  return <ReadView query={query} empty={copy.notFound}>{data => {
    const selected = data.selected?.itemId === itemId ? data.selected : null;
    if (!selected) {
      if (draft?.conflict) {
        return ui.drawer({
          id: itemId, title: copy.drawerTitle, subtitle: copy.drawerSubtitle(roundSeq, attemptNo), returnFocusRef: opener, requestClose: onClose,
          body: <VfConflictOnlyDrawer itemId={itemId} conflict={draft.conflict} draft={draft} onDismiss={() => { dismissDraft(); onClose(); }} />,
        });
      }
      return <p role="status" className="text-sm text-text-secondary">{copy.notFound}</p>;
    }
    let completionNode: ReactNode = null;
    switch (completion?.status) {
      case 'next':
      case 'saved':
        completionNode = <div role="status"><Callout tone="emerald" size="compact" title={completion.status === 'next' ? copy.nextItem : copy.saved}>{null}</Callout></div>;
        break;
      case 'done':
        completionNode = <div role="status"><Callout tone="emerald" size="compact" title={copy.resultSaved}>
          <div className="flex flex-wrap items-center gap-2">
            {data.canRequestFollowup === true ? <Button type="button" size="toolbar" variant="secondary" onClick={onGoToFollowup}>{copy.apply}</Button> : null}
            {QueueReturnLink ? <Button asChild variant="link" size="toolbar"><QueueReturnLink>{copy.returnPending}</QueueReturnLink></Button> : null}
          </div>
        </Callout></div>;
        break;
      case 'scanFailed':
        completionNode = <div role="status"><Callout tone="amber" size="compact" title={copy.saved}>
          <div className="flex flex-wrap items-center gap-2">
            <p>{copy.scanFailed}</p>
            <Button type="button" size="toolbar" variant="secondary" disabled={pending} onClick={onRetryScan}>{copy.scanRetry}</Button>
          </div>
        </Callout></div>;
        break;
      case undefined:
        break;
    }
    return ui.drawer({
      id: itemId, title: copy.drawerTitle, subtitle: copy.drawerSubtitle(roundSeq, attemptNo), returnFocusRef: opener, requestClose: onClose,
      body: <VfReviewDrawer item={selected} ruleLabels={ruleLabels} onOpenRule={onOpenRule}
        canDecide={data.canDecide === true} draft={draft} pending={pending} writeResult={writeResult} completion={completionNode}
        onChangeDraft={changeDraft} onDismissDraft={dismissDraft} onSubmit={onSubmit} onRetryWrite={onRetryWrite} />,
    });
  }}</ReadView>;
}
