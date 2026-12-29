import { useHostIds } from '../../lib/host/host-seam';
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button, Callout, StatusBadge, ToggleGroup, ToggleGroupItem, personFallbackLabel, useFocusHome } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import type { LifecycleApi, ReadState, ScreenProps, TableParts } from './contracts';
import { ReadView } from './presentation';
import { followupBlockedReasons, VfFollowupSection } from './VfFollowupSection';
import { postSaveItemId, type VfPostSave, type VfWriteController } from './VfWriteController';
import { sharedText } from './messages';
import { vfText } from './VfReview.messages';
import { vfItemLabels } from './vf-item-labels';
import { VF_EXCEPTIONS, type VfBlock, type VfException, type VfFilter, type VfOverview, type VfReview, type VfRow, type VfTarget } from './VfReview.types';
import { useHostText } from '../../lib/host/host-text';

const VF_REVIEW_PAGE_SIZE = 25;
const VF_PENDING_SCAN_LIMIT = 100;
const VF_REVIEW_COL_SIZE = {
  ko: { item: 210, decision: 250, kind: 96, actor: 90, at: 156 },
  en: { item: 210, decision: 270, kind: 120, actor: 112, at: 156 },
} as const;
/** The server's answer to a cursor of another snapshot revision or filter (API doc §Screen queries); the only code that restarts at page one. */
const CURSOR_INVALID = 'cursor_invalid';
const filters = ['all', 'pending'] as const;
const useVisibleReading = () => false;


/** The item's current (or kept previous) decision and its waiting state, shared by the table and the item detail. */
export function VfDecisionBadges({ item }: { item: VfRow }) {
  const { tx } = useHostText();
  const decision = item.currentDecision ?? item.previousDecision;
  // A decision kept from an earlier binding (stale or missing item) reads as previous, as in the approved #3417 v2 prototype.
  const previous = !item.currentDecision;
  const status = item.reviewState === 'missing' ? tx(vfText.missing) : item.stale ? tx(vfText.staleItem) :
    item.reviewState === 'hold' ? tx(vfText.filters.hold) : tx(vfText.filters.pending);
  return <div className="flex flex-wrap items-center gap-1">
    {decision ? <StatusBadge tone={previous || decision.choice !== 'confirm' ? 'neutral' : 'success'}>{tx(vfText.choice[decision.choice])}{previous ? tx(vfText.previousMark) : null}</StatusBadge> : null}
    {!item.currentDecision || item.reviewState === 'hold' ? <StatusBadge tone={item.reviewState === 'missing' ? 'neutral' : 'warning'} variant="outline">{status}</StatusBadge> : null}
    {item.reasonReentryRequired ? <StatusBadge tone="warning" variant="outline">{tx(vfText.reasonReentryRequired)}</StatusBadge> : null}
  </div>;
}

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

type VfWithdrawal = { reason: VfBlock; notice?: ReactNode; label?: ReactNode };
type VfAccess = { scope: string; epoch: number; tabOpen: boolean; withdrawn: VfWithdrawal | null };
type VfAccessEvent =
  | { type: 'target'; scope: string }
  | { type: 'tab'; open: boolean }
  | { type: 'withdraw'; withdrawal: VfWithdrawal; epoch: number }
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
    case 'withdraw': return event.epoch === state.epoch && !state.withdrawn ? { ...state, epoch: state.epoch + 1, withdrawn: event.withdrawal } : state;
    case 'retry': return { ...state, epoch: state.epoch + 1, withdrawn: null };
  }
}

/** One Round's VF access state; `tabOpen` is whether the VF tab panel is mounted. */
export function useVfAccess(scope: string, tabOpen: boolean) {
  const [access, dispatch] = useReducer(nextAccess, { scope, epoch: 0, tabOpen, withdrawn: null });
  if (access.scope !== scope) dispatch({ type: 'target', scope });
  else if (access.tabOpen !== tabOpen) dispatch({ type: 'tab', open: tabOpen });
  const { epoch } = access;
  const withdraw = useCallback((reason: VfBlock, notice?: ReactNode, label?: ReactNode) => dispatch({ type: 'withdraw', withdrawal: { reason, notice, label }, epoch }), [epoch]);
  const retry = useCallback(() => dispatch({ type: 'retry' }), []);
  const withdrawal = access.scope === scope ? access.withdrawn : null;
  // `withdrawnNotice` and `withdrawnLabel` are the host's SDK notice of the refused read and its short name, when the host gave them.
  return { epoch, withdrawn: withdrawal?.reason ?? null, withdrawnNotice: withdrawal?.notice, withdrawnLabel: withdrawal?.label, withdraw, retry };
}

/** Reports one read instance's answer before paint; a new instance reports nothing (loading) before its first paint. */
function useVfReport(query: ReadState<VfReview>, onWithdraw: (reason: VfBlock, notice?: ReactNode, label?: ReactNode) => void, onAnswer?: (overview: VfOverview | null) => void) {
  const { status, data } = query;
  const overview = useMemo(() => overviewOf(status, data), [status, data]);
  const blocked = withdrawal(query);
  useLayoutEffect(() => { onAnswer?.(overview); }, [overview, onAnswer]);
  useLayoutEffect(() => { if (blocked) onWithdraw(blocked, query.notice, query.noticeLabel); }, [blocked, onWithdraw, query.notice, query.noticeLabel]);
  return blocked;
}

export type Browse = { itemId: string; filter: VfFilter; exceptions: VfException[]; cursors: string[]; read: number };

/**
 * The restart an expired cursor asks for, bound to the browse generation (`read`) whose read reported it. A browse step
 * since then (filter, chip, page, linked item, or an earlier restart) already ended that generation, so its late report
 * changes nothing; the same holds when React replays the report's effect.
 */
export function restartBrowse(old: Browse, generation: number): Browse {
  return old.read === generation ? { ...old, cursors: [], read: old.read + 1 } : old;
}

/**
 * The VF tab panel owns its list read: it mounts with the tab, so every entry reads afresh. Each browse step (filter, chip,
 * page) is a new read instance, so returning to an earlier page never replays its cached answer, also offline.
 */
export function VfReviewPanel({ api, ui, writes, projectId, target, itemId, roundSeq, attemptNo, roundOpen, ruleLabels, issueLabels, drawerAvailable, resolveVfReport, onItem, onOpenRule, onOpenIssue, onAnswer, onWithdraw }: Pick<ScreenProps, 'api' | 'ui'> & {
  /** The Round-owned draft and write owner of this target's generation: drafts, writes and retries outlive this panel. */
  writes: VfWriteController;
  projectId: string; target: VfTarget; itemId: string; roundSeq: number; attemptNo?: number | undefined; roundOpen: boolean;
  ruleLabels: Record<string, string>; issueLabels: Record<string, string>; drawerAvailable: boolean;
  resolveVfReport?: ScreenProps['resolveVfReport'] | undefined;
  onItem(id: string): void; onOpenRule(id: string): void; onOpenIssue(issueId: string): void;
  onAnswer(overview: VfOverview | null): void; onWithdraw(reason: VfBlock, notice?: ReactNode, label?: ReactNode): void;
}) {
  const useReading = ui.useReading ?? useVisibleReading;
  const reading = useReading();
  const visible = useRef(!reading);
  useLayoutEffect(() => {
    visible.current = !reading;
    return () => { visible.current = false; };
  }, [reading]);
  const { shortUuidsIn } = useHostIds();
  const { lang, tx } = useHostText();
  const [browse, setBrowse] = useState<Browse>(() => ({ itemId, filter: itemId ? 'pending' : 'all', exceptions: [], cursors: [], read: 0 }));
  // A newly linked item restarts on «결정 필요»; opening one from the table sets `itemId` first and keeps the browse.
  if (browse.itemId !== itemId) setBrowse({ itemId, filter: itemId ? 'pending' : browse.filter, exceptions: [], cursors: [], read: browse.read + 1 });
  const step = useCallback((patch: Partial<Omit<Browse, 'read'>>) => setBrowse(old => ({ ...old, ...patch, read: old.read + 1 })), []);
  const restart = useCallback((generation: number) => setBrowse(old => restartBrowse(old, generation)), []);
  const { filter, exceptions, cursors } = browse;
  const cursor = cursors.at(-1);
  const filtered = filter !== 'all' || exceptions.length > 0 || cursor !== undefined;

  const [listPending, setListPending] = useState<number | null>(null);
  const [itemMissing, setItemMissing] = useState(false);
  const [applyShortcut, setApplyShortcut] = useState<{ trigger: HTMLElement | null; seq: number } | null>(null);
  const { observeRead, clearFollowup } = writes;
  const handleListAnswer = useCallback((overview: VfOverview | null) => {
    onAnswer(overview);
    setListPending(overview ? overview.counts.pending : null);
    if (overview) observeRead(overview.counts.pending, true);
  }, [onAnswer, observeRead]);
  const requestApplyFromDrawer = useCallback((trigger: HTMLElement) => {
    if (!visible.current) return;
    // Like the section's own apply button, a fresh confirmation drops the earlier answered notice (recheck R5). The
    // write owner is cleared here, in the click, never while the section renders.
    clearFollowup();
    setApplyShortcut(old => ({ trigger, seq: (old?.seq ?? 0) + 1 }));
  }, [clearFollowup]);

  const opener = useRef<HTMLElement | null>(null);
  const updateItem = useCallback((id: string) => { setBrowse(old => ({ ...old, itemId: id })); onItem(id); }, [onItem]);
  const closeItem = useCallback(() => {
    setItemMissing(false);
    updateItem('');
  }, [updateItem]);
  const closeMissingItem = useCallback(() => {
    setItemMissing(true);
    updateItem('');
  }, [updateItem]);
  const withdrawItem = useCallback((reason: VfBlock, notice?: ReactNode, label?: ReactNode) => {
    onWithdraw(reason, notice, label);
    closeItem();
  }, [onWithdraw, closeItem]);
  const openItem = (id: string, trigger: HTMLElement) => {
    if (!visible.current) return;
    opener.current = trigger;
    setItemMissing(false);
    writes.dismiss(id);
    updateItem(id);
  };
  const handler = useRef(openItem);
  useLayoutEffect(() => { handler.current = openItem; });

  const columns = useMemo<TableParts<VfRow & { id: string; label: string }>['columns']>(() => [
    // Reserved column slot: roundState (차수 상태), #3933 k8.
    { id: 'item', header: vfText.item[lang], size: VF_REVIEW_COL_SIZE[lang].item, sortable: false, cell: row => <Button type="button" variant="link" size="toolbar" className="h-auto justify-start whitespace-normal text-left" onClick={event => handler.current(row.itemId, event.currentTarget)}><span className="break-all font-mono text-xs" title={row.itemId}>{row.label}</span></Button> },
    { id: 'decision', header: vfText.decision[lang], size: VF_REVIEW_COL_SIZE[lang].decision, sortable: false, cell: row => <VfDecisionBadges item={row} /> },
    { id: 'kind', header: vfText.kind[lang], size: VF_REVIEW_COL_SIZE[lang].kind, sortable: false, cell: row => vfText.kindLabel[row.reviewKind][lang] },
    { id: 'actor', header: vfText.decidedBy[lang], size: VF_REVIEW_COL_SIZE[lang].actor, sortable: false, cell: row => {
      const decision = row.currentDecision ?? row.previousDecision;
      if (!decision) return '—';
      return personFallbackLabel({
        id: decision.actor.id,
        displayName: decision.actor.displayName,
        unavailableText: sharedText.unknownName[lang],
      });
    } },
    { id: 'at', header: vfText.decidedAt[lang], size: VF_REVIEW_COL_SIZE[lang].at, sortable: false, cell: row => <FeatureTimestamp at={(row.currentDecision ?? row.previousDecision)?.recordedAt} notation="list" /> },
  ], [lang]);

  const scanning = writes.postSave?.kind === 'scanning' ? writes.postSave : null;
  const linked = !!itemId && drawerAvailable;
  const home = useFocusHome<HTMLDivElement>();
  return <div className="grid min-w-0 grid-cols-1 gap-3 break-keep outline-hidden" data-testid="vf-review-items" {...home}>
    {scanning ? <VfNextPendingScan
      key={scanning.scanId}
      api={api}
      target={target}
      fromItemId={scanning.fromItemId}
      onFound={nextId => {
        writes.scanFound(scanning.scanId, nextId);
        if (visible.current && nextId !== itemId) onItem(nextId);
      }}
      onEmpty={pendingCount => writes.scanEmpty(scanning.scanId, pendingCount)}
      onError={() => writes.scanFailed(scanning.scanId)}
      onWithdraw={onWithdraw}
    /> : null}
    <div key={`${browse.read}:${writes.reads}`} className="contents"><VfListRead generation={browse.read} api={api} params={{ ...target, limit: VF_REVIEW_PAGE_SIZE, filter, exceptions, ...(cursor ? { cursor } : {}) }}
      paged={cursor !== undefined} onAnswer={handleListAnswer} onWithdraw={onWithdraw} onRestart={restart}>{data => {
      if (data.verdictRevision === null) return !linked ? <p role="status" className="text-sm text-text-secondary">{tx(vfText.noSnapshot)}</p> : null;
      const { counts, nextCursor } = data;
      const pageControls = <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={tx(vfText.title)}>
        <ToggleGroup type="single" appearance="filter" size="sm" aria-label={tx(vfText.queueStatus)} value={filter} onValueChange={value => {
          const match = filters.find(option => option === value);
          if (match) step({ filter: match, cursors: [] });
        }}>
          {filters.map(key => <ToggleGroupItem key={key} value={key} appearance="selected-filter"><span>{tx(vfText.filters[key])} <strong>{counts[key]}</strong></span></ToggleGroupItem>)}
        </ToggleGroup>
        <div className="flex flex-wrap items-center gap-1">
          {VF_EXCEPTIONS.map(key => <Button key={key} type="button" size="toolbar" variant={exceptions.includes(key) ? 'secondary' : 'ghost'} aria-pressed={exceptions.includes(key)}
            onClick={() => step({ cursors: [], exceptions: exceptions.includes(key) ? exceptions.filter(value => value !== key) : [...exceptions, key] })}>
            {tx(vfText.filters[key])} <strong>{counts[key]}</strong>{exceptions.includes(key) ? <X className="size-3" aria-hidden /> : null}
          </Button>)}
        </div>
      </div>;
      const labels = vfItemLabels(data.rows, shortUuidsIn);
      return <>
        {ui.table({ title: tx(vfText.title), rows: data.rows.map(row => ({ ...row, id: row.itemId, label: labels.get(row.itemId) ?? row.itemId })), columns, activeRowId: itemId, pageControls,
          emptyAction: filtered ? <Button size="toolbar" variant="secondary" onClick={() => step({ filter: 'all', exceptions: [], cursors: [] })}>{tx(vfText.filters.all)}</Button> : null,
          pagination: <div className="flex items-center justify-end gap-2 text-xs">
            <span>{tx(vfText.page(cursors.length + 1))}</span>
            <Button type="button" variant="secondary" size="toolbar" disabled={!cursor} onClick={() => step({ cursors: cursors.slice(0, -1) })}>{tx(vfText.previous)}</Button>
            <Button type="button" variant="secondary" size="toolbar" disabled={!nextCursor} onClick={() => { if (nextCursor) step({ cursors: [...cursors, nextCursor] }); }}>{tx(vfText.next)}</Button>
          </div>,
          preferenceKey: 'log-lifecycle-vf-review', fill: true, filterKey: JSON.stringify([filter, exceptions, cursor]),
        })}
        <VfFollowupSection useReading={useReading} api={api} target={target} review={data} roundOpen={roundOpen} writes={writes}
          resolveVfReport={resolveVfReport} applyShortcut={applyShortcut} onWithdraw={onWithdraw} />
      </>;
    }}</VfListRead></div>
    {!linked && itemMissing ? <p role="status" className="text-sm text-text-secondary">{tx(vfText.notFound)}</p> : null}
    {/* The menu draws the item and owns its protected detail read; the Round lends its write owner and after-save receipt. */}
    {linked ? ui.vfItemDetail?.({
      projectId, target, itemId, roundSeq, attemptNo, writes, ruleLabels, issueLabels, onOpenRule, onOpenIssue,
      onWithdraw: withdrawItem, onMissing: closeMissingItem, returnFocusRef: opener, onClose: closeItem,
      postSave: detail => <VfPostSaveBanner useReading={useReading} postSave={writes.postSave} itemId={itemId} listPending={listPending}
        detailQuery={detail} roundOpen={roundOpen} followupLocked={writes.followupLocked}
        onRetryScan={writes.retryScan} onRequestApply={requestApplyFromDrawer} />,
    }) : null}
  </div>;
}

/** One page of the after-save next-pending scan (fresh protected read instance per page). */
function VfScanPage({ api, params, onWithdraw, onDone, onError }: {
  api: LifecycleApi; params: Record<string, unknown>;
  onWithdraw(reason: VfBlock, notice?: ReactNode, label?: ReactNode): void;
  onDone(data: VfReview): void;
  onError(code?: string): void;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', params);
  const blocked = useVfReport(query, onWithdraw);
  const reported = useRef(false);
  useEffect(() => {
    if (blocked || reported.current) return;
    if (query.status === 'done' && query.data) {
      reported.current = true;
      onDone(query.data);
    } else if (query.status === 'error') {
      reported.current = true;
      onError(query.code);
    }
  }, [blocked, query.status, query.data, query.code, onDone, onError]);
  return null;
}

type ScanCursor = { cursor?: string; wrap: boolean; restarted: boolean; step: number };

/** The wrap target in one answered pending page: the first other pending item, else the saved item if it is pending again. */
function wrapCandidate(rows: VfRow[], fromItemId: string): string | null {
  const pendingRows = rows.filter(row => row.pending);
  return pendingRows.find(row => row.itemId !== fromItemId)?.itemId ?? (pendingRows.some(row => row.itemId === fromItemId) ? fromItemId : null);
}

/**
 * Walks pending pages after a save to find the next pending item in ascending `itemId` order, wrapping once from the end
 * (including `fromItemId` itself if a concurrent remerge made it pending again, F3). A wrap target always comes from the
 * answer that names it: a one-page walk takes it from that page, a longer walk re-reads the first pending page, so an
 * item decided meanwhile is never opened; an end page answering 0 pending ends the walk (review-final F3).
 */
function VfNextPendingScan({ api, target, fromItemId, onFound, onEmpty, onError, onWithdraw }: {
  api: LifecycleApi; target: VfTarget; fromItemId: string;
  onFound(itemId: string): void; onEmpty(pendingCount: number): void; onError(): void; onWithdraw(reason: VfBlock, notice?: ReactNode, label?: ReactNode): void;
}) {
  const [scan, setScan] = useState<ScanCursor>({ wrap: false, restarted: false, step: 0 });
  const callbacks = useRef({ onFound, onEmpty, onError });
  useLayoutEffect(() => { callbacks.current = { onFound, onEmpty, onError }; });

  const handleDone = useCallback((data: VfReview) => {
    if (scan.wrap) {
      const wrapped = data.counts.pending > 0 ? wrapCandidate(data.rows, fromItemId) : null;
      if (wrapped) callbacks.current.onFound(wrapped);
      else callbacks.current.onEmpty(data.counts.pending);
      return;
    }
    const after = data.rows.find(row => row.pending && row.itemId > fromItemId)?.itemId ?? null;
    if (after) {
      callbacks.current.onFound(after);
      return;
    }
    const { nextCursor } = data;
    if (nextCursor) {
      setScan(old => ({ cursor: nextCursor, wrap: false, restarted: old.restarted, step: old.step + 1 }));
      return;
    }
    if (data.counts.pending === 0) {
      callbacks.current.onEmpty(0);
      return;
    }
    if (scan.cursor === undefined) {
      // The whole walk was this one answer: its own first pending row is current.
      const wrapped = wrapCandidate(data.rows, fromItemId);
      if (wrapped) callbacks.current.onFound(wrapped);
      else callbacks.current.onEmpty(data.counts.pending);
      return;
    }
    setScan(old => ({ wrap: true, restarted: old.restarted, step: old.step + 1 }));
  }, [fromItemId, scan.wrap, scan.cursor]);

  const handleError = useCallback((code?: string) => {
    if (scan.cursor && code === CURSOR_INVALID && !scan.restarted) {
      setScan(old => ({ wrap: false, restarted: true, step: old.step + 1 }));
      return;
    }
    callbacks.current.onError();
  }, [scan.cursor, scan.restarted]);

  return <VfScanPage key={scan.step} api={api}
    params={{ ...target, filter: 'pending', limit: VF_PENDING_SCAN_LIMIT, ...(scan.cursor ? { cursor: scan.cursor } : {}) }}
    onWithdraw={onWithdraw} onDone={handleDone} onError={handleError} />;
}

/** One browse step's list read. Its answer feeds the badge and summaries while the tab is open. */
function VfListRead({ api, params, paged, generation, onAnswer, onWithdraw, onRestart, children }: {
  api: LifecycleApi; params: Record<string, unknown>; paged: boolean; generation: number; onAnswer(overview: VfOverview | null): void;
  onWithdraw(reason: VfBlock, notice?: ReactNode, label?: ReactNode): void; onRestart(generation: number): void; children(data: VfReview): ReactNode;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', params);
  const blocked = useVfReport(query, onWithdraw, onAnswer);
  // Only an expired cursor restarts, once, at page one. A timeout, 429 or other failure keeps the page and its retry.
  const expired = paged && query.status === 'error' && query.code === CURSOR_INVALID;
  useEffect(() => { if (expired) onRestart(generation); }, [expired, generation, onRestart]);
  if (blocked || expired) return null;
  return <ReadView query={query}>{children}</ReadView>;
}

/** What the tab shows once a target is withdrawn; retry starts a new epoch of reads. */
export function VfWithdrawn({ reason, retry }: { reason: VfBlock; retry(): void }) {
  const { tx } = useHostText();
  if (reason === 'denied') return <ReadView query={{ status: 'error', denied: true, data: null, retry }}>{() => null}</ReadView>;
  return <div className="grid justify-items-start gap-2">
    <p role="status" className="text-sm text-text-secondary">{tx(vfText.notFound)}</p>
    <Button type="button" variant="secondary" size="toolbar" onClick={retry}>{tx(vfText.retry)}</Button>
  </div>;
}

function VfPostSaveBanner({ useReading, postSave, itemId, listPending, detailQuery, roundOpen, followupLocked, onRetryScan, onRequestApply }: {
  useReading(): boolean;
  postSave: VfPostSave | null;
  itemId: string;
  listPending: number | null;
  detailQuery: ReadState<VfReview>;
  roundOpen: boolean;
  followupLocked: boolean;
  onRetryScan(): void;
  onRequestApply(trigger: HTMLElement): void;
}) {
  const { lang, tx } = useHostText();
  const reading = useReading();
  const visible = useRef(!reading);
  useLayoutEffect(() => {
    visible.current = !reading;
    return () => { visible.current = false; };
  }, [reading]);
  if (!postSave || postSaveItemId(postSave) !== itemId) return null;
  switch (postSave.kind) {
    case 'scanning':
      return <div role="status"><Callout tone="emerald" size="compact" title={tx(vfText.saved)}>{null}</Callout></div>;
    case 'moved':
      return <div role="status"><Callout tone="emerald" size="compact" title={tx(vfText.nextItem)}>{null}</Callout></div>;
    case 'scan_failed':
      return <div role="status">
        <Callout tone="amber" size="compact" title={tx(vfText.saved)} action={<Button type="button" size="toolbar" variant="secondary" onClick={() => { if (visible.current) onRetryScan(); }}>{tx(vfText.scanRetry)}</Button>}>
          {tx(vfText.scanFailed)}
        </Callout>
      </div>;
    case 'settled': {
      const detailData = detailQuery.status === 'done' && detailQuery.data?.verdictRevision ? detailQuery.data : null;
      const detailPending = detailData ? detailData.counts.pending : null;
      // Completion shows only when the latest protected list + detail answers both confirm counts.pending === 0 (F3, C3).
      const showCompletion = postSave.completionValid && listPending === 0 && detailPending === 0 && detailData !== null;
      if (!showCompletion) {
        return <div role="status"><Callout tone="emerald" size="compact" title={tx(vfText.saved)}>{null}</Callout></div>;
      }
      const canRequestFollowup = detailData.canRequestFollowup === true;
      const { applyReason } = followupBlockedReasons({
        roundOpen, hasOpen: detailData.followups?.open !== null && detailData.followups?.open !== undefined,
        includedCount: detailData.apply?.included.length ?? 0, lang,
      });
      return <div role="status">
        <Callout tone="emerald" size="compact" title={tx(vfText.resultSaved)}>
          {canRequestFollowup ? <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="toolbar" variant="secondary" disabled={reading || !!applyReason || followupLocked}
              onClick={event => { if (visible.current) onRequestApply(event.currentTarget); }}>{tx(vfText.apply)}</Button>
            {applyReason ? <span className="text-xs text-text-secondary">{applyReason}</span> : null}
          </div> : null}
        </Callout>
      </div>;
    }
  }
}
