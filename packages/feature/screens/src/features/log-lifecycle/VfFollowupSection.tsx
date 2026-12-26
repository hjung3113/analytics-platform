import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { AlertTriangle, Check, Clock3, Minus, X } from 'lucide-react';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle, Button, Callout, DecisionReasonField, FieldList, FieldRow, StatusBadge, type Tone, useFormSurface,
  useDetachFocusFallback,
} from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import type { LifecycleApi, ReadState, ScreenProps, WriteResult } from './contracts';
import { WriteError } from './presentation';
import { vfReasonTooLong, vfReasonValidationError } from './VfReviewConflict';
import { requestsText, sharedText } from './messages';
import { useHostIds } from '../../lib/host/host-seam';
import { CopyEvidenceButton } from './CopyEvidenceButton';
import { vfText } from './VfReview.messages';
import { vfItemLabels } from './vf-item-labels';
import type { VfFollowup, VfReference, VfReview, VfRow, VfTarget } from './VfReview.types';
import type { VfFollowupWrite, VfWriteController } from './VfWriteController';
import { useHostText } from '../../lib/host/host-text';

const MISSING_PAGE_LIMIT = 100;
const CURSOR_INVALID = 'cursor_invalid';

export type VfFollowupBlock = 'denied' | 'hidden';

const FOLLOWUP_STATE_META: Record<VfFollowup['state'], { tone: Tone; Icon: typeof Check }> = {
  queued: { tone: 'info', Icon: Clock3 },
  claimed: { tone: 'info', Icon: Clock3 },
  succeeded: { tone: 'success', Icon: Check },
  failed: { tone: 'danger', Icon: X },
  expired: { tone: 'warning', Icon: AlertTriangle },
  cancelled: { tone: 'neutral', Icon: Minus },
  reason_reentry_required: { tone: 'warning', Icon: AlertTriangle },
};

/** Computes creation block reasons for «검토 묶음 적용» and «재병합 요청» from one shared rule. */
export function followupBlockedReasons({ roundOpen, hasOpen, includedCount, lang = 'ko' }: {
  roundOpen: boolean; hasOpen: boolean; includedCount: number; lang?: 'ko' | 'en';
}): { openReason?: string; applyReason?: string } {
  const closedReason = roundOpen ? undefined : vfText.blockedClosed[lang];
  const openReason = closedReason ?? (hasOpen ? vfText.blockedOpen[lang] : undefined);
  const applyReason = openReason ?? (includedCount > 0 ? undefined : vfText.blockedNoDecisions[lang]);
  return {
    ...(openReason ? { openReason } : {}),
    ...(applyReason ? { applyReason } : {}),
  };
}

type ReportHref = { href: string; external: boolean };

/** A backslash or control character, which browsers normalise while parsing an HTTP(S) URL (`/\\host` → `//host`). */
function unsafeUrlCharacter(raw: string): boolean {
  for (const char of raw) {
    const code = char.charCodeAt(0);
    if (char === '\\' || code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * The Kernel's app-path rule (`isAppPath`/`hasDotSegment`, kernel `context/location.ts`), applied to a report path: no
 * empty segment (`//` anywhere) and no raw or percent-encoded dot segment, because parsing folds `/..//host` into the
 * path `//host`, which a browser reads as another origin. An undecodable segment fails closed.
 */
function plainAppPath(path: string): boolean {
  if (!path.startsWith('/') || path.includes('//')) return false;
  for (const segment of path.split('/')) {
    let decoded: string;
    try { decoded = decodeURIComponent(segment); } catch { return false; }
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) return false;
  }
  return true;
}

/**
 * Validates an approved resolver's URL the way the browser will resolve it. A relative candidate must be a plain app
 * path (no backslash, control character, empty or dot segment) that still resolves to this app's origin and keeps its
 * path; anything else must be an absolute `http(s):` URL. Raw `artifact:` locators and other schemes are never drawn as
 * links.
 */
function approvedReportHref(resolve: ScreenProps['resolveVfReport'], ref: VfReference | null): ReportHref | null {
  if (!resolve || !ref) return null;
  const raw = resolve(ref)?.trim();
  if (!raw || unsafeUrlCharacter(raw)) return null;
  try {
    if (raw.startsWith('/')) {
      const [path = ''] = raw.split(/[?#]/);
      if (!plainAppPath(path)) return null;
      const origin = window.location.origin;
      const parsed = new URL(raw, origin);
      if (parsed.origin !== origin || parsed.pathname.startsWith('//')) return null;
      return { href: `${parsed.pathname}${parsed.search}${parsed.hash}`, external: false };
    }
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? { href: parsed.toString(), external: true } : null;
  } catch {
    return null;
  }
}

function VfFollowupStateBadge({ entry }: { entry: VfFollowup }) {
  const { tx } = useHostText();
  const { tone, Icon } = FOLLOWUP_STATE_META[entry.state];
  const label = entry.state === 'succeeded' && entry.unchanged
    ? `${tx(vfText.requestState.succeeded)} (${tx(vfText.unchanged)})`
    : tx(vfText.requestState[entry.state]);
  return <StatusBadge tone={tone}><Icon className="size-3" aria-hidden />{label}</StatusBadge>;
}

function FollowupRequestLabel({ entry }: { entry: VfFollowup }) {
  const { isUuid, shortId } = useHostIds();
  const { tx } = useHostText();
  if (!isUuid(entry.requestedByActorId)) return entry.requestedByActorId;
  return <span title={entry.followupId}>{tx(requestsText.colRequest)} {shortId(entry.followupId, { style: 'prefix' })}</span>;
}

function VfReportControl({ reportRef, isApplySucceeded, resolveVfReport }: {
  reportRef: VfReference | null; isApplySucceeded: boolean; resolveVfReport?: ScreenProps['resolveVfReport'] | undefined;
}) {
  const { tx } = useHostText();
  if (!reportRef) return isApplySucceeded ? <span className="text-xs text-text-secondary">{tx(vfText.reportUnavailable)}</span> : null;
  const link = approvedReportHref(resolveVfReport, reportRef);
  return <div className="grid min-w-0 gap-1">
    {link && <Button asChild variant="link" size="toolbar" className="justify-self-start">
      <a href={link.href} {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{tx(vfText.report)}</a>
    </Button>}
    <span className="break-all font-mono text-xs text-text-secondary">{link ? reportRef.locator : tx(vfText.reportRefUnavailable(reportRef.locator))}</span>
    <CopyEvidenceButton key={reportRef.locator} text={reportRef.locator} label={tx(vfText.copyReportLocation)} />
  </div>;
}

function blockedFromQuery(query: ReadState<VfReview>): VfFollowupBlock | null {
  if (query.denied) return 'denied';
  return query.status === 'done' && !query.data ? 'hidden' : null;
}

type MissingPage = { rows: VfRow[]; nextCursor: string | null; verdictRevision: string | null; decisionSetDigest: string | null };

function MissingPageRead({ api, params, onWithdraw, onPage, onError }: {
  api: LifecycleApi; params: Record<string, unknown>;
  onWithdraw(reason: VfFollowupBlock, notice?: ReactNode, label?: ReactNode): void;
  onPage(page: MissingPage): void;
  onError(code?: string): void;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', params);
  const blocked = blockedFromQuery(query);
  useLayoutEffect(() => { if (blocked) onWithdraw(blocked, query.notice, query.noticeLabel); }, [blocked, onWithdraw, query.notice, query.noticeLabel]);
  const reported = useRef(false);
  useEffect(() => {
    if (blocked || reported.current) return;
    if (query.status === 'done' && query.data) {
      reported.current = true;
      const { rows, nextCursor, verdictRevision, decisionSetDigest } = query.data;
      onPage({ rows: rows.filter(row => row.reviewState === 'missing'), nextCursor, verdictRevision, decisionSetDigest });
    } else if (query.status === 'error') {
      reported.current = true;
      onError(query.code);
    }
  }, [blocked, query.status, query.data, query.code, onPage, onError]);
  return null;
}

export type VfMissingStatus = 'loading' | 'ready' | 'failed';
type MissingState = { rows: VfRow[]; cursor?: string; status: VfMissingStatus; restarted: boolean; step: number };

/**
 * Pages through `exceptions: ['missing']` while the apply confirmation is open (API doc §Screen queries). Every page must
 * answer the confirmation's own revision and decision set; another one makes the whole confirmation stale (review-final
 * F2). It reports its status so the confirmation can submit only once the same projection's full list is shown.
 */
function VfMissingExcludedItems({ api, visible, target, missingCount, verdictRevision, decisionSetDigest, onStatus, onStale, onWithdraw }: {
  api: LifecycleApi; visible: boolean; target: VfTarget; missingCount: number; verdictRevision: string; decisionSetDigest: string;
  onStatus(status: VfMissingStatus): void; onStale(): void; onWithdraw(reason: VfFollowupBlock, notice?: ReactNode, label?: ReactNode): void;
}) {
  const { shortUuidsIn } = useHostIds();
  const { tx } = useHostText();
  const [state, setState] = useState<MissingState>({ rows: [], status: 'loading', restarted: false, step: 0 });
  const [stale, setStale] = useState(false);
  const onPage = useCallback((page: MissingPage) => {
    if (page.verdictRevision !== verdictRevision || page.decisionSetDigest !== decisionSetDigest) {
      setStale(true);
      return;
    }
    setState(old => {
      const seen = new Set(old.rows.map(row => row.itemId));
      const merged = [...old.rows, ...page.rows.filter(row => !seen.has(row.itemId))];
      if (page.nextCursor) return { ...old, rows: merged, cursor: page.nextCursor, step: old.step + 1 };
      return { ...old, rows: merged, status: 'ready' };
    });
  }, [verdictRevision, decisionSetDigest]);
  const onError = useCallback((code?: string) => {
    setState(old => {
      if (old.cursor && code === CURSOR_INVALID && !old.restarted) {
        return { rows: [], status: 'loading', restarted: true, step: old.step + 1 };
      }
      // An expired cursor is never retried: a second `cursor_invalid` fails with the cursor dropped, so the retry reads
      // the list again from its first page (recheck R4).
      if (code === CURSOR_INVALID) return { rows: [], status: 'failed', restarted: true, step: old.step };
      return { ...old, status: 'failed' };
    });
  }, []);
  const retryPage = () => setState(old => ({ ...old, status: 'loading', step: old.step + 1 }));
  useLayoutEffect(() => { onStatus(state.status); }, [state.status, onStatus]);
  useLayoutEffect(() => { if (stale) onStale(); }, [stale, onStale]);
  const remaining = Math.max(0, missingCount - state.rows.length);
  const labels = visible ? vfItemLabels(state.rows, shortUuidsIn) : null;
  return <>
    {state.status === 'loading' && !stale ? <MissingPageRead key={state.step} api={api}
      params={{ ...target, exceptions: ['missing'], limit: MISSING_PAGE_LIMIT, ...(state.cursor ? { cursor: state.cursor } : {}) }}
      onWithdraw={onWithdraw} onPage={onPage} onError={onError} /> : null}
    {visible ? <>
    {state.rows.map(row => <li key={`missing:${row.itemId}`}><span className="font-mono text-xs" title={row.itemId}>{labels?.get(row.itemId)}</span> · {tx(vfText.kindLabel[row.reviewKind])} · {tx(vfText.filters.missing)}</li>)}
    {remaining > 0 ? <li className="text-text-secondary">{tx(vfText.missingExcludedCount(remaining))}</li> : null}
    {state.status === 'loading' ? <li role="status" className="text-text-secondary">{tx(vfText.missingLoading)}</li> : null}
    {state.status === 'failed' ? <li role="alert" className="flex flex-wrap items-center gap-2 text-text-danger-label">
      {tx(vfText.missingFailed)}
      <Button type="button" size="toolbar" variant="secondary" onClick={retryPage}>{tx(vfText.retry)}</Button>
    </li> : null}
    </> : null}
  </>;
}

function followupErrorCode(result: WriteResult): string | undefined {
  if (result.outcome === 'invalid') return result.fieldErrors[0]?.code;
  if (result.outcome === 'error' && result.message === 'idempotency_key_reuse') return 'idempotency_key_reuse';
  return undefined;
}

function FollowupFeedback({ write, projectionNotice, canRequestFollowup, pending, onRetry }: {
  write: VfFollowupWrite | null;
  projectionNotice: VfFollowup['kind'] | null;
  canRequestFollowup: boolean;
  pending: boolean;
  onRetry(): void;
}) {
  const { tx } = useHostText();
  if (projectionNotice) {
    return <Callout tone="amber" size="compact">{projectionNotice === 'apply' ? tx(vfText.changedApply) : tx(vfText.changedProjection)}</Callout>;
  }
  if (!write) return null;
  const { result, operation, refused } = write;
  // The latest read decides whether a same-request recheck may be sent: without the follow-up right, none is (F4).
  const rightNote = canRequestFollowup ? null : <p className="text-xs text-text-secondary">{tx(vfText.followupRecheckRefused)}</p>;
  if (result.outcome === 'unknown') {
    const activeRefusal = refused && !canRequestFollowup ? refused : null;
    return <div role="status" className="grid gap-2">
      {activeRefusal ? <WriteError result={activeRefusal} /> : null}
      {rightNote}
      <WriteError result={result} onRetry={onRetry} retryDisabled={pending || !canRequestFollowup} />
    </div>;
  }
  switch (followupErrorCode(result)) {
    case 'projection_changed':
      return <Callout tone="amber" size="compact">{operation.op === 'create' && operation.kind === 'apply' ? tx(vfText.changedApply) : tx(vfText.changedProjection)}</Callout>;
    case 'illegal_transition':
      return <p role="alert" className="text-xs text-text-danger-label">{tx(vfText.cancelIllegalTransition)}</p>;
    case 'no_applicable_decisions':
      return <p role="alert" className="text-xs text-text-danger-label">{tx(vfText.blockedNoDecisions)}</p>;
    case 'followup_already_open':
      return <p role="alert" className="text-xs text-text-danger-label">{tx(vfText.blockedOpen)}</p>;
    case 'proposal_pending':
      return <p role="alert" className="text-xs text-text-danger-label">{tx(vfText.followupProposalPending)}</p>;
    case 'round_closed':
      return <p role="alert" className="text-xs text-text-danger-label">{tx(vfText.blockedClosed)}</p>;
    case 'idempotency_key_reuse':
      return <p role="alert" className="text-xs text-text-danger-label">{tx(vfText.followupIdReused)}</p>;
    case undefined:
    default:
      return <div className="grid gap-2">
        <WriteError result={result} onRetry={onRetry} retryDisabled={pending || !canRequestFollowup} />
        {result.retry ? rightNote : null}
      </div>;
  }
}

function FollowupStatusRow({ open, lastApply, updateNeeded, canRequestFollowup, locked, resolveVfReport, onCancel }: {
  open: VfFollowup | null;
  lastApply: VfFollowup | null;
  updateNeeded: boolean;
  canRequestFollowup: boolean;
  locked: boolean;
  resolveVfReport?: ScreenProps['resolveVfReport'] | undefined;
  onCancel(entry: VfFollowup, event: MouseEvent<HTMLButtonElement>): void;
}) {
  const { tx } = useHostText();
  if (open) {
    return <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" role="status">
      <span>{tx(vfText.requestKind[open.kind])}</span>
      <VfFollowupStateBadge entry={open} />
      <span className="text-text-secondary"><FollowupRequestLabel entry={open} /> · <FeatureTimestamp at={open.createdAt} notation="summary" /></span>
      {canRequestFollowup ? <Button type="button" size="toolbar" variant="secondary" disabled={locked} onClick={event => onCancel(open, event)}>{tx(vfText.cancel)}</Button> : null}
    </div>;
  }
  if (lastApply) {
    return <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" role="status">
      <span>{tx(vfText.lastApply)} <FeatureTimestamp at={lastApply.createdAt} notation="summary" /> {tx(vfText.requestState.succeeded)}</span>
      <StatusBadge tone={updateNeeded ? 'warning' : 'success'}>{tx(updateNeeded ? vfText.appliedStale : vfText.appliedCurrent)}</StatusBadge>
      <VfReportControl reportRef={lastApply.reportRef} isApplySucceeded resolveVfReport={resolveVfReport} />
    </div>;
  }
  return <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" role="status">
    <span>{tx(vfText.noApplied)}</span>
  </div>;
}

type CreateConfirm =
  | { kind: 'apply'; verdictRevision: string; decisionSetDigest: string; apply: VfReview['apply'] }
  | { kind: 'remerge'; verdictRevision: string };

export function VfFollowupSection({ api, useReading, target, review, roundOpen, writes, resolveVfReport, applyShortcut, onWithdraw }: {
  api: LifecycleApi;
  useReading(): boolean;
  target: VfTarget;
  review: VfReview;
  roundOpen: boolean;
  writes: VfWriteController;
  resolveVfReport?: ScreenProps['resolveVfReport'] | undefined;
  applyShortcut?: { trigger: HTMLElement | null; seq: number } | null | undefined;
  onWithdraw(reason: VfFollowupBlock, notice?: ReactNode, label?: ReactNode): void;
}) {
  const { shortUuidsIn } = useHostIds();
  const { lang, tx } = useHostText();
  const reading = useReading();
  const visible = useRef(!reading);
  useLayoutEffect(() => {
    visible.current = !reading;
    return () => { visible.current = false; };
  }, [reading]);
  const disabledReasonId = useId();
  const cancelReasonId = useId();

  const followups = review.followups;
  const open = followups?.open ?? null;
  const lastApply = followups?.lastSuccessfulApply ?? null;
  const history = followups?.history ?? [];
  const hasMoreHistory = followups?.hasMoreHistory ?? false;
  const updateNeeded = followups?.updateNeeded ?? false;
  const apply = review.apply ?? { included: [], excluded: [], missingCount: 0 };
  const canRequestFollowup = review.canRequestFollowup === true;
  const verdictRevision = review.verdictRevision;
  const decisionSetDigest = review.decisionSetDigest;

  const { openReason, applyReason } = followupBlockedReasons({
    roundOpen, hasOpen: open !== null, includedCount: apply.included.length, lang,
  });

  const [confirm, setConfirm] = useState<CreateConfirm | null>(null);
  const [cancelTarget, setCancelTarget] = useState<VfFollowup | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelChecked, setCancelChecked] = useState(false);
  const [projectionNotice, setProjectionNotice] = useState<VfFollowup['kind'] | null>(null);
  // The apply confirmation's missing-items list: submit waits until the same projection's full list is shown (F2).
  const [missingStatus, setMissingStatus] = useState<VfMissingStatus>('ready');
  const [seenShortcutSeq, setSeenShortcutSeq] = useState(applyShortcut?.seq ?? 0);
  const opener = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!reading && applyShortcut?.trigger) opener.current = applyShortcut.trigger;
  }, [applyShortcut, reading]);

  // Open the apply confirmation when invoked from the last-item completion banner in the detail drawer.
  if (applyShortcut && applyShortcut.seq !== seenShortcutSeq) {
    setSeenShortcutSeq(applyShortcut.seq);
    if (!reading && canRequestFollowup && !applyReason && !writes.followupLocked && verdictRevision && decisionSetDigest) {
      setProjectionNotice(null);
      setConfirm({ kind: 'apply', verdictRevision, decisionSetDigest, apply });
    }
  }

  // If the displayed revision or decision set changed while the confirm dialog was open, force a refreshed confirm.
  const confirmStale = confirm !== null && (
    confirm.verdictRevision !== verdictRevision
    || (confirm.kind === 'apply' && confirm.decisionSetDigest !== decisionSetDigest)
  );
  if (confirmStale && confirm) {
    setProjectionNotice(confirm.kind);
    setConfirm(null);
  }

  // Drop open dialogs if the permission is revoked on a re-read.
  if (!canRequestFollowup && (confirm !== null || cancelTarget !== null)) {
    setConfirm(null);
    setCancelTarget(null);
  }

  function openCreate(kind: VfFollowup['kind'], event: MouseEvent<HTMLButtonElement>) {
    if (!visible.current || !canRequestFollowup || !verdictRevision || writes.followupLocked) return;
    if (kind === 'apply') {
      if (applyReason || !decisionSetDigest) return;
      opener.current = event.currentTarget;
      setProjectionNotice(null);
      writes.clearFollowup();
      setConfirm({ kind: 'apply', verdictRevision, decisionSetDigest, apply });
      return;
    }
    if (openReason) return;
    opener.current = event.currentTarget;
    setProjectionNotice(null);
    writes.clearFollowup();
    setConfirm({ kind: 'remerge', verdictRevision });
  }

  const missingBlocked = confirm?.kind === 'apply' && confirm.apply.missingCount > 0 && missingStatus !== 'ready';
  const { confirmChanged } = writes;
  const missingStale = useCallback(() => {
    setConfirm(null);
    confirmChanged('apply');
  }, [confirmChanged]);

  function handleConfirmCreate() {
    if (!visible.current || !canRequestFollowup || !confirm || writes.followupLocked || missingBlocked) return;
    if (confirm.verdictRevision !== verdictRevision || (confirm.kind === 'apply' && confirm.decisionSetDigest !== decisionSetDigest)) {
      setProjectionNotice(confirm.kind);
      setConfirm(null);
      return;
    }
    if (confirm.kind === 'apply') {
      if (confirm.apply.included.length === 0) {
        setConfirm(null);
        return;
      }
      writes.createFollowup({ kind: 'apply', verdictRevision: confirm.verdictRevision, decisionSetDigest: confirm.decisionSetDigest });
    } else {
      writes.createFollowup({ kind: 'remerge', verdictRevision: confirm.verdictRevision });
    }
    setConfirm(null);
  }

  function openCancel(entry: VfFollowup, event: MouseEvent<HTMLButtonElement>) {
    if (!visible.current || !canRequestFollowup || writes.followupLocked) return;
    opener.current = event.currentTarget;
    setProjectionNotice(null);
    writes.clearFollowup();
    setCancelReason('');
    setCancelChecked(false);
    setCancelTarget(entry);
  }

  const cancelReasonError = vfReasonValidationError(cancelReason, lang, vfText.cancelReasonRequired, 'codePoint');
  const cancelForm = useFormSurface({
    values: { reason: cancelReason }, dirty: cancelReason.trim() !== '', active: cancelTarget !== null, modal: true,
    onSubmitAttempt: () => { if (visible.current && canRequestFollowup) setCancelChecked(true); },
    validate: () => cancelReasonError ? { reason: cancelReasonError } : {},
    onClose: () => setCancelTarget(null), onSubmit: handleConfirmCancel,
  });
  function handleConfirmCancel() {
    if (!visible.current || !canRequestFollowup || !cancelTarget || writes.followupLocked) return;
    writes.cancelFollowup(cancelTarget.followupId, cancelReason);
    setCancelTarget(null);
    setCancelReason('');
    setCancelChecked(false);
  }

  const totalExcluded = confirm?.kind === 'apply' ? confirm.apply.excluded.length + confirm.apply.missingCount : 0;
  const followupRegionRef = useRef<HTMLElement>(null);
  const watchFollowupRegion = useDetachFocusFallback(() => {
    followupRegionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });

  return <section ref={node => { followupRegionRef.current = node; watchFollowupRegion(node); }} id="vf-followup-anchor" tabIndex={-1} className="grid min-w-0 gap-2 border-t border-border-subtle pt-3 break-keep outline-none" aria-label={tx(vfText.followup)} data-testid="vf-followups">
    <h3 className="text-sm font-semibold">{tx(vfText.followup)}</h3>
    <FollowupStatusRow open={open} lastApply={lastApply} updateNeeded={updateNeeded} canRequestFollowup={canRequestFollowup} locked={writes.followupLocked} resolveVfReport={resolveVfReport} onCancel={openCancel} />
    <p className="text-xs text-text-secondary">{tx(vfText.followupInfo)}</p>
    {canRequestFollowup ? <div className="flex flex-wrap items-center gap-2">
      <Button size="toolbar" variant="secondary" type="button" disabled={!!applyReason || writes.followupLocked} aria-describedby={applyReason ? disabledReasonId : undefined} onClick={event => openCreate('apply', event)}>{tx(vfText.apply)}</Button>
      <Button size="toolbar" variant="ghost" type="button" disabled={!!openReason || writes.followupLocked} aria-describedby={openReason ? disabledReasonId : undefined} onClick={event => openCreate('remerge', event)}>{tx(vfText.remerge)}</Button>
      {applyReason ? <span id={disabledReasonId} className="text-xs text-text-secondary">{applyReason}</span> : null}
    </div> : null}
    <FollowupFeedback write={writes.followup} projectionNotice={projectionNotice ?? writes.followupNotice} canRequestFollowup={canRequestFollowup} pending={writes.followupPending} onRetry={() => { if (visible.current && canRequestFollowup) writes.retryFollowup(); }} />
    <FieldList layout="inline">
      <FieldRow label={tx(vfText.history)}>
        {history.length ? <div className="grid gap-1">
          <ul className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {history.map(entry => <li key={entry.followupId} className="flex flex-wrap items-center gap-1.5">
              <span>{tx(vfText.requestKind[entry.kind])}</span>
              <VfFollowupStateBadge entry={entry} />
              <span className="text-text-secondary"><FollowupRequestLabel entry={entry} /> · <FeatureTimestamp at={entry.createdAt} notation="feed" /></span>
              {entry.late ? <span className="text-xs text-text-secondary">{tx(vfText.late)}</span> : null}
              {entry.state === 'failed' && entry.failureCode ? <span className="font-mono text-xs text-text-danger-label">{tx(vfText.failureCode(entry.failureCode))}</span> : null}
              <VfReportControl reportRef={entry.reportRef} isApplySucceeded={entry.kind === 'apply' && entry.state === 'succeeded'} resolveVfReport={resolveVfReport} />
            </li>)}
          </ul>
          {hasMoreHistory ? <p className="text-xs text-text-secondary">{tx(vfText.moreFollowupHistory)}</p> : null}
        </div> : tx(vfText.noHistory)}
      </FieldRow>
    </FieldList>

    <AlertDialog open={confirm !== null} onOpenChange={nextOpen => { if (!nextOpen) setConfirm(null); }}>
      <AlertDialogContent className="break-keep" onCloseAutoFocus={event => {
        event.preventDefault();
        if (visible.current) opener.current?.focus();
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirm?.kind === 'remerge' ? tx(vfText.remerge) : tx(vfText.apply)}</AlertDialogTitle>
          <AlertDialogDescription>{confirm?.kind === 'remerge' ? tx(vfText.remergeWarning) : tx(vfText.applyConfirm)}</AlertDialogDescription>
        </AlertDialogHeader>
        {reading ? <div aria-hidden className="h-12 rounded bg-surface-sunken" /> : null}
        {confirm?.kind === 'apply' ? <div hidden={reading} className={reading ? undefined : "grid max-h-72 gap-3 overflow-y-auto text-sm"}>
          {!reading ? <div>
            <p className="font-semibold">{tx(vfText.included(confirm.apply.included.length))}</p>
            <ul className="mt-1 grid gap-1 text-xs">
              {confirm.apply.included.map(item => <li key={item.itemId}>
                <span className="font-mono" title={item.itemId}>{shortUuidsIn(item.itemId)}</span> · {tx(vfText.kindLabel[item.reviewKind])} · {item.decision ? tx(vfText.choice[item.decision.choice]) : tx(vfText.none)}
              </li>)}
            </ul>
          </div> : null}
          <div>
            {!reading && <p className="font-semibold">{tx(vfText.excluded(totalExcluded))}</p>}
            {totalExcluded > 0 ? <ul className="mt-1 grid gap-1 text-xs">
              {!reading && confirm.apply.excluded.map(item => <li key={item.itemId}>
                <span className="font-mono" title={item.itemId}>{shortUuidsIn(item.itemId)}</span> · {tx(vfText.kindLabel[item.reviewKind])} · {tx(item.reason === 'reason_reentry_required' ? vfText.reasonReentryRequired : vfText.filters[item.reason])}
              </li>)}
              {confirm.apply.missingCount > 0 && <VfMissingExcludedItems
                api={api} visible={!reading} target={target} missingCount={confirm.apply.missingCount}
                verdictRevision={confirm.verdictRevision} decisionSetDigest={confirm.decisionSetDigest}
                onStatus={setMissingStatus} onStale={missingStale} onWithdraw={onWithdraw} />}
            </ul> : !reading && <p className="text-xs text-text-secondary">{tx(vfText.none)}</p>}
          </div>
        </div> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={writes.followupPending}>{tx(vfText.dismiss)}</AlertDialogCancel>
          <Button type="button" variant="primary" disabled={reading || writes.followupLocked || missingBlocked} onClick={handleConfirmCreate}>
            {writes.followupPending ? tx(vfText.submittingRequest) : tx(vfText.submitRequest)}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <AlertDialog open={cancelTarget !== null} onOpenChange={nextOpen => { if (!writes.followupPending) cancelForm.onOpenChange(nextOpen); }}>
      <AlertDialogContent className="break-keep" onCloseAutoFocus={event => {
        event.preventDefault();
        if (visible.current) opener.current?.focus();
      }}>
        <form {...cancelForm.formProps} className="grid gap-4">
          <AlertDialogHeader>
            <AlertDialogTitle>{tx(vfText.cancelTitle)}</AlertDialogTitle>
            <AlertDialogDescription>
              {!reading && cancelTarget ? tx(vfText.cancelDescription(tx(vfText.requestKind[cancelTarget.kind]), tx(vfText.requestState[cancelTarget.state]))) : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <DecisionReasonField
            kind="judgment"
            id={cancelReasonId}
            value={cancelReason}
            disabled={writes.followupLocked}
            onChange={setCancelReason}
            error={!reading && (cancelChecked || vfReasonTooLong(cancelReason, 'codePoint')) ? cancelReasonError : undefined}
            messages={{ reasonLabel: tx(vfText.cancelReasonOneLine), requiredMark: tx(sharedText.requiredMark) }}
          />
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={writes.followupPending}>{tx(vfText.dismiss)}</AlertDialogCancel>
            <Button type="submit" variant="primary" disabled={reading || writes.followupLocked}>
              {writes.followupPending ? tx(vfText.cancellingRequest) : tx(vfText.cancel)}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
    {cancelForm.confirmation}
  </section>;
}
