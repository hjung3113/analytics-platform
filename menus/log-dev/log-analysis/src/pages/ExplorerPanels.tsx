import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import { formatNumber, type ActionResult } from '@ap/contracts';
import { useI18n, useMenuAction, useMenuQuery, useMessages, usePlatform, useUnsavedGuard, type Lang } from '@ap/kernel';
import { DetailDrawer, OutcomeView, StateMessage } from '@ap/components';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger, Input, Label, Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue, Skeleton, Textarea } from '@ap/ui';
import { usePageKeys } from './pageKeys';
import { EVIDENCE_REFS_MAX, evidenceAdd, evidenceHandoff, evidenceRemove, investigationCreate, investigationDetailEndpoint, investigationsEndpoint, parsedEndpoint, windowEndpoint, type EvidenceRef, type HandoffResult, type Investigation, type InvestigationSummary, type SampleSet, type SourceAnswer, type SourceState } from '../endpoints';
import { evidenceFor, exportRange, sourceReadable } from './explorerModel';
import { KnowledgeHandoffDialog, knowledgeHandoffBlock } from './KnowledgeHandoffDialog';
import { useSourceRead } from './useSourceRead';
import { EXPLORER_MESSAGES, msg, type ExplorerMessageKey, type MessageRef } from '../messages';

const SAMPLE_SET_MAX_FILES = 1000;
const SAMPLE_TEXT_MAX_LENGTH = 200;
const SAMPLE_OWNER_MAX_LENGTH = SAMPLE_TEXT_MAX_LENGTH;
const SAMPLE_FILE_REF_MAX_LENGTH = 1024;
const SAMPLE_LINE_OFFSET = 1;
const INVESTIGATION_LIST_PAGE_SIZE = 200;
const RECENT_SOURCE_LIMIT = 5;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const SOURCE_REASON_KEYS: Record<string, ExplorerMessageKey> = {
  source_not_connected: 'sourceReasonNotConnected',
  source_missing: 'sourceReasonMissing',
  capability_not_held: 'sourceReasonCapabilityNotHeld',
  source_owner_not_granted: 'sourceReasonOwnerNotGranted',
  source_denied: 'sourceReasonDenied',
  parser_not_connected: 'sourceReasonParserNotConnected',
  periods_not_supported: 'sourceReasonPeriodsNotSupported',
  capability_missing: 'sourceReasonCapabilityMissing',
};
const SOURCE_STATE_KEYS: Record<Exclude<SourceState, 'ok'>, ExplorerMessageKey> = {
  partial: 'sourceStatePartial',
  truncated: 'sourceStateTruncated',
  source_absent: 'sourceStateAbsent',
  permission_denied: 'sourceStateDenied',
  unsupported: 'sourceStateUnsupported',
};
export function SourceNotice({ answer }: { answer: SourceAnswer | null | undefined }) {
  const t = useMessages(EXPLORER_MESSAGES);
  if (!answer || answer.state === 'ok') return null;
  return <StateMessage compact icon={<Info aria-hidden className="size-4" />} tone={answer.state === 'permission_denied' ? 'warning' : 'neutral'} title={t(SOURCE_STATE_KEYS[answer.state])} body={answer.reason && SOURCE_REASON_KEYS[answer.reason] ? t(SOURCE_REASON_KEYS[answer.reason]) : undefined} />;
}
const HANDOFF_ERROR_KEYS: Record<string, ExplorerMessageKey> = {
  source_unavailable: 'handoffErrSourceUnavailable',
  source_forbidden: 'handoffErrSourceForbidden',
  round_closed: 'handoffErrRoundClosed',
  not_in_sample_set: 'handoffErrNotInSampleSet',
  forbidden: 'handoffErrForbidden',
};
/** Why 「Round」 is not offered, in the order a person can act on it; null = offered. */
export function roundHandoffBlock(investigation: Investigation): ExplorerMessageKey | null {
  if (investigation.origin !== 'round' || !investigation.roundId) return 'roundHandoffOnlyRound';
  if (!investigation.handoff?.round) return 'handoffNoPermission';
  if (investigation.status !== 'open') return 'handoffOnlyOpen';
  if (investigation.evidence.length === 0) return 'handoffNoEvidence';
  return null;
}
type HandoffAnswer = ActionResult<HandoffResult>;
function RoundHandoffDialog({ investigation, onOpenChange, onDone, onCloseAutoFocus }: { investigation: Investigation; onOpenChange: (open: boolean) => void; onDone: (message: MessageRef) => void; onCloseAutoFocus: (event: Event) => void }) {
  const t = useMessages(EXPLORER_MESSAGES);
  const { t: kt } = useI18n();
  const { drawer } = usePageKeys();
  const send = useMenuAction(evidenceHandoff);
  const [error, setError] = useState<MessageRef | null>(null);
  const [busy, setBusy] = useState(false);
  // An unknown answer is uncertain: the next click resends the same request (same idempotency key), never a new handoff.
  const [again, setAgain] = useState<null | (() => Promise<HandoffAnswer>)>(null);
  const pending = busy || send.pending;
  useUnsavedGuard(pending || again !== null, { leaves: { pageKeys: [drawer] } });
  const refs = investigation.evidence.map(({ ref }) => ({ fileRef: ref.fileRef, line: ref.line, fileSha256: ref.fileSha256 }));
  function settle(r: HandoffAnswer) {
    setBusy(false);
    if (r.outcome === 'ok' && r.data?.targetKind === 'round') { setAgain(null); onDone(msg('roundHandoffDone', { handedOff: r.data.handedOff, alreadyAttached: r.data.alreadyAttached, unresolved: r.data.byStatus.unresolved })); return; }
    if ((r.outcome === 'unknown' || r.outcome === 'error') && r.retry) { setAgain(() => r.retry!); setError(msg(r.outcome === 'unknown' ? 'handoffUnknown' : 'handoffRetryError')); return; }
    setAgain(null);
    setError(msg(r.outcome === 'conflict' ? 'investigationChangedReopen' : r.outcome === 'forbidden' ? 'handoffErrForbidden' : HANDOFF_ERROR_KEYS[r.fieldErrors[0]?.code ?? ''] ?? 'handoffFailed'));
  }
  function fail() { setBusy(false); setAgain(null); setError(msg('handoffFailed')); }
  function confirm() {
    if (!investigation.roundId) return;
    setError(null); setBusy(true);
    if (again) { void again().then(settle).catch(fail); return; }
    void send.run({ id: investigation.id, refs, target: { kind: 'round', roundId: investigation.roundId } }, { expectedVersion: investigation.version }).then(settle).catch(fail);
  }
  return <AlertDialog open onOpenChange={open => { if (!open && !pending) onOpenChange(false); }}><AlertDialogContent onCloseAutoFocus={onCloseAutoFocus} onEscapeKeyDown={event => { if (pending) event.preventDefault(); }}><AlertDialogHeader><AlertDialogTitle>{t(refs.length === 1 ? 'roundHandoffTitleOne' : 'roundHandoffTitle', { count: refs.length })}</AlertDialogTitle><AlertDialogDescription className="break-keep">{t('roundHandoffDescription')}</AlertDialogDescription></AlertDialogHeader>
    <p className="break-keep text-xs text-text-secondary">{t('roundHandoffNote')}</p>
    {error && <p role="alert" className="break-keep text-sm text-text-danger-label">{t(error.key, error.params)}</p>}
    <AlertDialogFooter><AlertDialogCancel disabled={pending}>{kt('cancel')}</AlertDialogCancel>{/* A plain button, not AlertDialogAction: a refusal keeps the dialog open. */}<Button disabled={pending} onClick={confirm}>{pending ? t('handoffSending') : again ? t('roundInvestigationRetry') : t('roundHandoffConfirm')}</Button></AlertDialogFooter>
  </AlertDialogContent></AlertDialog>;
}
export function BasketDrawer({ investigation, onClose, onVersion, onDenied }: { investigation: Investigation; onClose: () => void; onVersion: (version: string) => void; onDenied?: () => void }) {
  const { can, setPage } = usePlatform();
  const t = useMessages(EXPLORER_MESSAGES);
  const keys = usePageKeys();
  const remove = useMenuAction(evidenceRemove);
  const [notice, setNotice] = useState<MessageRef | null>(null);
  const [round, setRound] = useState(false);
  const [knowledge, setKnowledge] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const block = roundHandoffBlock(investigation);
  const knowledgeBlock = can(evidenceHandoff.permission) ? knowledgeHandoffBlock(investigation) : 'handoffNoPermission';
  return <DetailDrawer title={t('basketTitle')} subtitle={t('basketSubtitle', { count: investigation.evidence.length, max: EVIDENCE_REFS_MAX })} onClose={onClose} tabs={[{ id: 'basket', label: t('evidenceLocation'), content: <div className="flex flex-col gap-4 break-keep text-sm">
    <p className="text-xs text-text-secondary">{t('handoffConfirmNotice')}</p>
    <DropdownMenu><DropdownMenuTrigger asChild><Button ref={trigger} variant="secondary" size="toolbar">{t('handoffButton')}</Button></DropdownMenuTrigger><DropdownMenuContent align="start" side="bottom" className="min-w-64"><DropdownMenuGroup>
      <DropdownMenuItem disabled={block !== null} onSelect={() => setRound(true)}>{block ? t('handoffRoundBlocked', { reason: t(block) }) : t('handoffRound')}</DropdownMenuItem><DropdownMenuItem disabled={knowledgeBlock !== null} onSelect={() => setKnowledge(true)}>{knowledgeBlock ? t('handoffKnowledgeBlocked', { reason: t(knowledgeBlock) }) : t('handoffKnowledge')}</DropdownMenuItem><DropdownMenuItem disabled>{t('handoffDefectUnavailable')}</DropdownMenuItem>
    </DropdownMenuGroup></DropdownMenuContent></DropdownMenu>
    {round && <RoundHandoffDialog investigation={investigation} onOpenChange={open => { if (!open) setRound(false); }} onDone={message => { setRound(false); setNotice(message); }} onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }} />}
    {knowledge && knowledgeBlock === null && <KnowledgeHandoffDialog investigation={investigation} onSourceDenied={onDenied} onClose={() => setKnowledge(false)} onDone={message => { setKnowledge(false); setNotice(message); }} onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }} />}
    {investigation.evidence.length === 0 && <p className="text-text-secondary">{t('basketEmpty')}</p>}
    {investigation.evidence.map(({ ref, state }) => <div key={`${ref.fileRef}:${ref.line}`} className="flex items-start gap-2">
      <div className="min-w-0 flex-1"><Button variant="link" size="sm" disabled={state.code === 'no_access'} onClick={() => { const file = investigation.sampleSet?.files.find(f => f.fileRef === ref.fileRef); if (file) setPage({ [keys.focus]: `${file.order}:${ref.line}`, [keys.drawer]: 'record' }); }}>{ref.fileRef}:{ref.line}</Button>
        <p className="text-xs text-text-secondary">{t('fileHash')}</p><p className="t-mono break-all">{ref.fileSha256}</p>{ref.note && <p>{ref.note}</p>}{state.code === 'no_access' && <p className="text-xs text-text-secondary">{t('sourceNoAccess', { reason: state.reason })}</p>}</div>
      <Button variant="ghost" size="toolbar" disabled={!investigation.canInvestigate || investigation.status !== 'open' || remove.pending} onClick={() => { void remove.run({ id: investigation.id, ref: { fileRef: ref.fileRef, line: ref.line } }, { expectedVersion: investigation.version }).then(r => { if (r.outcome === 'ok' && r.version) onVersion?.(r.version); setNotice(msg(r.outcome === 'ok' ? 'evidenceRemoved' : r.outcome === 'conflict' ? 'investigationConflict' : r.outcome === 'unknown' ? 'evidenceRemoveUnknown' : 'evidenceRemoveFailed')); }).catch(() => undefined); }}>{t('removeEvidence')}</Button>
    </div>)}<p role="status" className="text-xs text-text-secondary">{notice ? t(notice.key, notice.params) : ''}</p>
  </div> }]} />;
}
export type RoundStartLocation = 'toolbar' | 'drawer';
type RoundStartRetry = { run: () => Promise<ActionResult<{ id: string; version: string }>>; focus?: string };
type RoundStartState = { identity: string; again: RoundStartRetry | null; notice: string; noticeLocation: RoundStartLocation | null };
export type RoundStartController = {
  pending: boolean;
  retrying: boolean;
  reason: string | null;
  notice: string;
  noticeLocation: RoundStartLocation | null;
  start: (focus: string | undefined, location: RoundStartLocation) => void;
};

export function useRoundInvestigationStart(investigation: Investigation): RoundStartController {
  const create = useMenuAction(investigationCreate);
  const { can, navigate, linkTo, user, revision, scope } = usePlatform();
  const t = useMessages(EXPLORER_MESSAGES);
  const identity = JSON.stringify([user.id, revision, scope.scopeId]);
  const [attempt, setAttempt] = useState<RoundStartState>(() => ({ identity, again: null, notice: '', noticeLocation: null }));
  const currentAttempt = attempt.identity === identity ? attempt : { identity, again: null, notice: '', noticeLocation: null };
  if (attempt.identity !== identity) setAttempt(currentAttempt);
  const { again, notice, noticeLocation } = currentAttempt;
  function updateAttempt(patch: Partial<Omit<RoundStartState, 'identity'>>) {
    setAttempt(previous => ({
      identity,
      again: previous.identity === identity ? previous.again : null,
      notice: previous.identity === identity ? previous.notice : '',
      noticeLocation: previous.identity === identity ? previous.noticeLocation : null,
      ...patch,
    }));
  }
  const allowed = can(investigationCreate.permission);
  let reason: string | null = null;
  if (!allowed) reason = t('roundInvestigationPermission');
  else if (!investigation.roundId) reason = t('roundInvestigationMissing');
  const pending = create.pending;

  function settle(answer: ActionResult<{ id: string; version: string }>, focus: string | undefined, location: RoundStartLocation) {
    if (answer.outcome === 'ok' && answer.data?.id) {
      updateAttempt({ again: null, notice: '', noticeLocation: null });
      const page = focus ? { focus } : undefined;
      navigate(linkTo('log-explorer-view', { params: { investigationId: answer.data.id }, ...(page ? { page } : {}) }));
      return;
    }
    if ((answer.outcome === 'unknown' || answer.outcome === 'error') && answer.retry) {
      const retry = { run: answer.retry!, focus };
      const retryMessage = answer.outcome === 'unknown' ? 'roundInvestigationUnknown' : 'roundInvestigationError';
      updateAttempt({ again: retry, notice: t(retryMessage), noticeLocation: location });
      return;
    }
    updateAttempt({ again: null });
    const roundMissing = answer.fieldErrors.some(field => field.path[0] === 'roundId' && field.code === 'not_found');
    let message = t('roundInvestigationFailed');
    if (answer.outcome === 'forbidden') message = t('roundInvestigationPermission');
    else if (roundMissing) message = t('roundInvestigationMissing');
    updateAttempt({ notice: message, noticeLocation: location });
  }

  function fail(location: RoundStartLocation) {
    updateAttempt({ again: null, notice: t('roundInvestigationFailed'), noticeLocation: location });
  }

  function start(focus: string | undefined, location: RoundStartLocation) {
    if (pending || reason) return;
    updateAttempt({ notice: '', noticeLocation: null });
    if (again) {
      const retry = again;
      void retry.run().then(answer => settle(answer, retry.focus, location)).catch(() => fail(location));
      return;
    }
    const firstFile = investigation.sampleSet?.files.slice().sort((a, b) => a.order - b.order)[0]?.fileRef;
    let title = firstFile ? t('roundInvestigationTitle', { fileRef: firstFile }) : t('roundInvestigationTitleFallback');
    if (firstFile && [...title].length > SAMPLE_TEXT_MAX_LENGTH) {
      const prefix = t('roundInvestigationTitle', { fileRef: '' });
      const available = SAMPLE_TEXT_MAX_LENGTH - [...prefix].length - 1;
      const shortenedFile = [...firstFile].slice(0, available).join('') + '…';
      title = t('roundInvestigationTitle', { fileRef: shortenedFile });
    }
    void create.run({ title, origin: 'round', roundId: investigation.roundId! }).then(answer => settle(answer, focus, location)).catch(() => fail(location));
  }

  return { pending, retrying: again !== null, reason, notice, noticeLocation, start };
}

export function RoundStartButton({ action, location, focus }: { action: RoundStartController; location: RoundStartLocation; focus?: string }) {
  const t = useMessages(EXPLORER_MESSAGES);
  const id = useId();
  const reasonId = id + '-reason';
  const noticeId = id + '-notice';
  const showNotice = action.notice !== '' && action.noticeLocation === location;
  const describedBy = [action.reason ? reasonId : '', showNotice ? noticeId : ''].filter(Boolean).join(' ') || undefined;
  let buttonLabel = t('roundInvestigationStart');
  if (action.pending) buttonLabel = t('roundInvestigationStarting');
  else if (action.retrying) buttonLabel = t('roundInvestigationRetry');
  return <div className="flex flex-col items-start gap-1">
    <Button variant="secondary" size="toolbar" disabled={action.pending || action.reason !== null} aria-describedby={describedBy} onClick={() => action.start(focus, location)}>{buttonLabel}</Button>
    {action.reason && <p id={reasonId} className="text-xs text-text-secondary">{action.reason}</p>}
    {showNotice && <p id={noticeId} role="alert" className="text-xs text-text-danger-label">{action.notice}</p>}
  </div>;
}

export type ProvisionalLine = { ref: EvidenceRef; evidence: Investigation['evidence'][number] };
export type ProvisionalOp =
  | { phase: 'idle' }
  | { phase: 'adding'; opId: number; line: ProvisionalLine; discardRequested: boolean }
  | { phase: 'open'; opId: number; kind: 'held' | 'added'; version: string; line: ProvisionalLine }
  | { phase: 'removing'; opId: number; version: string; line: ProvisionalLine; inPlace: boolean };

export type ProvisionalLineDraftController = {
  op: ProvisionalOp;
  busy: boolean;
  start: (line: ProvisionalLine, options: { held: boolean; expectedVersion: string }) => void;
  cancelInPlace: () => void;
  discard: () => void;
  discardForClose: () => void;
  complete: (message: MessageRef) => void;
};

const IDLE_OP: ProvisionalOp = { phase: 'idle' };

/**
 * Owns the provisional evidenceAdd / draft / rollback lifecycle at the investigation level so closing the record
 * drawer, browser Back or focus switches cannot orphan an in-flight add or lose a rollback outcome. Keyed by
 * `identity` (investigation, user, permission revision, Scope) so pending writes never cross user or Scope.
 */
export function useProvisionalLineDraft({
  investigationId,
  identity,
  activeSelection,
  onVersion,
  onNotice,
}: {
  investigationId: string;
  identity: string;
  activeSelection: { fileRef: string; line: number } | null;
  onVersion: (version: string) => void;
  onNotice: (message: MessageRef | null) => void;
}): ProvisionalLineDraftController {
  const t = useMessages(EXPLORER_MESSAGES);
  const pageKeys = usePageKeys();
  const add = useMenuAction(evidenceAdd);
  const remove = useMenuAction(evidenceRemove);
  const removeRun = remove.run;
  const [state, setState] = useState<{ identity: string; op: ProvisionalOp }>(() => ({ identity, op: IDLE_OP }));
  const op: ProvisionalOp = state.identity === identity ? state.op : IDLE_OP;
  if (state.identity !== identity) setState({ identity, op: IDLE_OP });

  const identityRef = useRef(identity);
  const selectionRef = useRef(activeSelection);
  const onVersionRef = useRef(onVersion);
  const onNoticeRef = useRef(onNotice);
  const opIdRef = useRef(0);
  const activeOpIdRef = useRef(0);
  const discardedOpIdRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    identityRef.current = identity;
    selectionRef.current = activeSelection;
    onVersionRef.current = onVersion;
    onNoticeRef.current = onNotice;
  });

  useEffect(() => {
    activeOpIdRef.current = 0;
    discardedOpIdRef.current = null;
  }, [identity]);

  const rollbackAdded = useCallback((opId: number, originIdentity: string, line: ProvisionalLine, version: string, inPlace: boolean) => {
    setState({ identity: originIdentity, op: { phase: 'removing', opId, version, line, inPlace } });
    // Keep the add receipt's version: a newer location at the same file and line may belong to another action.
    void removeRun({ id: investigationId, ref: { fileRef: line.ref.fileRef, line: line.ref.line } }, { expectedVersion: version }).then(result => {
      if (identityRef.current !== originIdentity || activeOpIdRef.current !== opId) return;
      if (result.outcome === 'ok' && result.version) onVersionRef.current(result.version);
      activeOpIdRef.current = 0;
      setState({ identity: originIdentity, op: { phase: 'idle' } });
      onNoticeRef.current(msg(result.outcome === 'ok' ? 'evidenceRemoved' : 'writeLineCancelRetained'));
    }).catch(() => {
      if (identityRef.current !== originIdentity || activeOpIdRef.current !== opId) return;
      activeOpIdRef.current = 0;
      setState({ identity: originIdentity, op: { phase: 'idle' } });
      onNoticeRef.current(msg('writeLineCancelRetained'));
    });
  }, [investigationId, removeRun]);

  useEffect(() => {
    if (op.phase === 'idle' || op.phase === 'removing') return;
    const sameRow = activeSelection !== null && activeSelection.fileRef === op.line.ref.fileRef && activeSelection.line === op.line.ref.line;
    if (sameRow) return;
    // Hidden page keys (such as `focus`) bypass address-based navigation guards; leaving the originating row still reconciles the provisional write.
    if (op.phase === 'adding') {
      if (!op.discardRequested) {
        discardedOpIdRef.current = op.opId;
        setState({ identity, op: { ...op, discardRequested: true } });
      }
      return;
    }
    if (op.kind === 'held') {
      activeOpIdRef.current = 0;
      setState({ identity, op: { phase: 'idle' } });
      return;
    }
    rollbackAdded(op.opId, identity, op.line, op.version, false);
  }, [activeSelection, identity, op, rollbackAdded]);

  function cancel(inPlace: boolean) {
    if (op.phase === 'idle' || op.phase === 'removing') return;
    if (op.phase === 'adding') {
      discardedOpIdRef.current = op.opId;
      setState({ identity: identityRef.current, op: { ...op, discardRequested: true } });
      return;
    }
    if (op.kind === 'held') {
      activeOpIdRef.current = 0;
      setState({ identity: identityRef.current, op: { phase: 'idle' } });
      return;
    }
    rollbackAdded(op.opId, identityRef.current, op.line, op.version, inPlace);
  }

  function discard() {
    cancel(false);
  }

  const releaseAddGuard = useUnsavedGuard(op.phase === 'adding' && !op.discardRequested, {
    leaves: { pageKeys: [pageKeys.drawer, pageKeys.focus] },
    message: t('provisionalAddLeaveMessage'),
    onDiscard: discard,
  });
  useUnsavedGuard(op.phase === 'removing', {
    leaves: 'path',
    message: t('provisionalRemoveLeaveMessage'),
  });

  function start(line: ProvisionalLine, options: { held: boolean; expectedVersion: string }) {
    if (op.phase !== 'idle' || add.pending || remove.pending) return;
    onNoticeRef.current(null);
    const opId = ++opIdRef.current;
    const originIdentity = identityRef.current;
    activeOpIdRef.current = opId;
    discardedOpIdRef.current = null;
    if (options.held) {
      setState({ identity: originIdentity, op: { phase: 'open', opId, kind: 'held', version: options.expectedVersion, line } });
      return;
    }
    setState({ identity: originIdentity, op: { phase: 'adding', opId, line, discardRequested: false } });
    void add.run({ id: investigationId, ref: line.ref }, { expectedVersion: options.expectedVersion }).then(result => {
      if (identityRef.current !== originIdentity || activeOpIdRef.current !== opId) return;
      if (result.outcome === 'ok' && result.version) {
        onVersionRef.current(result.version);
        const currentSel = selectionRef.current;
        const stillViewing = currentSel !== null && currentSel.fileRef === line.ref.fileRef && currentSel.line === line.ref.line;
        if (discardedOpIdRef.current === opId || !stillViewing) {
          rollbackAdded(opId, originIdentity, line, result.version, false);
        } else {
          setState({ identity: originIdentity, op: { phase: 'open', opId, kind: 'added', version: result.version, line } });
        }
        return;
      }
      activeOpIdRef.current = 0;
      setState({ identity: originIdentity, op: { phase: 'idle' } });
      let key: ExplorerMessageKey = 'evidenceAddFailed';
      if (result.outcome === 'conflict') key = 'investigationConflict';
      else if (result.outcome === 'unknown') key = 'evidenceAddUnknown';
      onNoticeRef.current(msg(key));
    }).catch(() => {
      if (identityRef.current !== originIdentity || activeOpIdRef.current !== opId) return;
      activeOpIdRef.current = 0;
      setState({ identity: originIdentity, op: { phase: 'idle' } });
      onNoticeRef.current(msg('evidenceAddFailed'));
    });
  }

  function discardForClose() {
    cancel(false);
    releaseAddGuard();
  }

  function complete(message: MessageRef) {
    activeOpIdRef.current = 0;
    discardedOpIdRef.current = null;
    setState({ identity: identityRef.current, op: { phase: 'idle' } });
    onNoticeRef.current(message);
  }

  return {
    op,
    busy: op.phase !== 'idle' || add.pending || remove.pending,
    start,
    cancelInPlace: () => cancel(true),
    discard,
    discardForClose,
    complete,
  };
}

export function RecordDrawer({ investigation, set, selection, blocked, embedded = false, roundStart, provisional, onDenied, onClose, onVersion }: { onVersion?: (version: string) => void; blocked: boolean; embedded?: boolean; roundStart?: RoundStartController; provisional?: ProvisionalLineDraftController; onDenied: () => void; investigation: Investigation; set: SampleSet; selection: { fileRef: string; line: number }; onClose: () => void }) {
  const t = useMessages(EXPLORER_MESSAGES);
  const { can } = usePlatform();
  const uid = useId();
  const location = { fileRef: selection.fileRef, line: selection.line }; // the read contracts reject unknown keys such as fileOrder
  const windowRead = useSourceRead(windowEndpoint, { sourceOwner: set.sourceOwner, ...location, before: 3, after: 3, ...(investigation.roundId ? { roundId: investigation.roundId } : {}) }, !blocked);
  const parsedRead = useSourceRead(parsedEndpoint, { sourceOwner: set.sourceOwner, ...location }, !blocked);
  const add = useMenuAction(evidenceAdd);
  const [notice, setNotice] = useState<MessageRef | null>(null);
  const writeLineButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusAfterAddRef = useRef(false);
  const windowOutcome = windowRead.cancelled ? null : windowRead.response;
  const parsedOutcome = parsedRead.cancelled ? null : parsedRead.response;
  const windowData = windowOutcome?.outcome === 'ok' ? windowOutcome.data : null;
  const parsed = parsedOutcome?.outcome === 'ok' ? parsedOutcome.data : null;
  const refused = windowOutcome?.outcome === 'forbidden' || parsedOutcome?.outcome === 'forbidden';
  // A refusal from either read hides every source-derived field in this drawer, including the other request's older answer.
  const denied = blocked || refused || windowData?.state === 'permission_denied' || parsed?.state === 'permission_denied';
  useEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  const row = !denied && windowData && sourceReadable(windowData.state) ? windowData.rows.find(r => r.fileRef === selection.fileRef && r.line === selection.line) : null;
  const ref = evidenceFor(set, selection);
  const held = investigation.evidence.find(e => e.ref.fileRef === selection.fileRef && e.ref.line === selection.line);
  const full = investigation.evidence.length >= EVIDENCE_REFS_MAX;
  const provisionalOp = provisional?.op ?? { phase: 'idle' as const };
  const provisionalBusy = provisional?.busy ?? false;
  const sameLine = (line: ProvisionalLine) => line.ref.fileRef === selection.fileRef && line.ref.line === selection.line;
  const activeDraft =
    (provisionalOp.phase === 'open' && sameLine(provisionalOp.line))
      ? { entry: provisionalOp.kind, version: provisionalOp.version, evidence: provisionalOp.line.evidence, cancelling: false }
      : (provisionalOp.phase === 'removing' && provisionalOp.inPlace && sameLine(provisionalOp.line))
        ? { entry: 'added' as const, version: provisionalOp.version, evidence: provisionalOp.line.evidence, cancelling: true }
        : null;
  const writable = investigation.canInvestigate && investigation.status === 'open' && !!row && !!ref && !held && !full;
  let writeBlock: ExplorerMessageKey | null = null;
  if (investigation.status !== 'open') writeBlock = 'handoffOnlyOpen';
  else if (!can(evidenceHandoff.permission) || !investigation.handoff?.knowledgeDraft || (!held && (!can(evidenceAdd.permission) || !investigation.canInvestigate))) writeBlock = 'writeLineUnavailable';
  else if (denied || held?.state.code === 'no_access') writeBlock = 'writeLineSourceUnavailable';
  else if (windowRead.loading || parsedRead.loading) writeBlock = 'loadingSource';
  else if (!row || !ref) writeBlock = 'writeLineSourceUnavailable';
  else if (!held && full) writeBlock = 'writeLineBasketFull';

  async function addLine(evidence: EvidenceRef) {
    setNotice(null);
    try {
      const result = await add.run({ id: investigation.id, ref: evidence }, { expectedVersion: investigation.version });
      if (result.outcome === 'ok' && result.version) {
        onVersion?.(result.version);
        setNotice(msg('evidenceAddedNotice'));
        return;
      }
      let key: ExplorerMessageKey = 'evidenceAddFailed';
      if (result.outcome === 'conflict') key = 'investigationConflict';
      if (result.outcome === 'unknown') key = 'evidenceAddUnknown';
      setNotice(msg(key));
    } catch {
      setNotice(msg('evidenceAddFailed'));
    }
  }
  useEffect(() => {
    if (provisionalOp.phase === 'open') {
      returnFocusAfterAddRef.current = false;
      return;
    }
    if (!returnFocusAfterAddRef.current || provisionalOp.phase !== 'idle' || provisionalBusy || add.pending) return;
    returnFocusAfterAddRef.current = false;
    const target = writeLineButtonRef.current;
    const active = document.activeElement;
    if (target && target.isConnected && !target.disabled && (active === null || active === document.body)) {
      target.focus();
    }
  }, [provisionalOp.phase, provisionalBusy, add.pending]);

  function focusWriteLineButton(event: Event) {
    const target = writeLineButtonRef.current;
    if (!target || !target.isConnected || target.disabled) return;
    event.preventDefault();
    target.focus();
  }

  function startDraft() {
    if (writeBlock || !ref || add.pending || provisionalBusy || !provisional) return;
    setNotice(null);
    returnFocusAfterAddRef.current = !held;
    const line: ProvisionalLine = held
      ? { ref: held.ref, evidence: held }
      : { ref, evidence: { ref, state: { code: 'available' }, sourceAccess: 'unchecked' } };
    provisional.start(line, { held: Boolean(held), expectedVersion: investigation.version });
  }
  const selectedFile = set.files.find(item => item.fileRef === selection.fileRef);
  const startFocus = selectedFile ? String(selectedFile.order) + ':' + selection.line : undefined;
  return <DetailDrawer id={`${selection.fileRef}:${selection.line}`} title={t('recordDetailTitle')} onClose={onClose} tabs={[{ id: 'record', label: t('recordDetailTitle'), content: <div className="flex flex-col gap-5 break-keep text-xs">
    <section className="flex flex-col gap-2"><h3 className="text-xs font-semibold text-text-secondary">{t('evidenceLocation')}</h3><p className="t-mono break-all">{selection.fileRef}:{selection.line}</p><p className="text-text-secondary">{t('fileHash')}</p><p className="t-mono break-all">{ref?.fileSha256}</p>
      {embedded && roundStart && <RoundStartButton action={roundStart} location="drawer" focus={startFocus} />}
      {!embedded && <><Button variant="secondary" size="toolbar" disabled={!writable || add.pending || provisionalBusy} onClick={() => { if (ref) void addLine(ref); }}>{held ? t('evidenceAddedLabel') : t('addEvidenceButton')}</Button>
      <Button ref={writeLineButtonRef} variant="secondary" size="toolbar" disabled={writeBlock !== null || add.pending || provisionalBusy} aria-describedby={writeBlock ? `${uid}-line-draft` : undefined} onClick={startDraft}>{t('writeLineObservation')}</Button>
      {writeBlock && <p id={`${uid}-line-draft`} className="text-text-secondary">{t(writeBlock)}</p>}
      {activeDraft && provisional && investigation.handoff.knowledgeDraft && can(evidenceHandoff.permission) && <KnowledgeHandoffDialog entry={activeDraft.entry} cancelling={activeDraft.cancelling} sourceDenied={denied} onSourceDenied={onDenied} investigation={{ ...investigation, version: activeDraft.version, evidence: [activeDraft.evidence] }} onClose={provisional.cancelInPlace} onDiscardLeave={provisional.discard} onDone={provisional.complete} onCloseAutoFocus={focusWriteLineButton} />}
      {!investigation.canInvestigate && <p>{t('roundInvestigationPermission')}</p>}<p role="status">{notice ? t(notice.key, notice.params) : ''}</p></>}
    </section>
    {windowRead.loading || parsedRead.loading ? <div aria-busy="true"><Skeleton className="h-16" /><p>{t('loadingSource')}</p></div> : null}
    {windowOutcome && windowOutcome.outcome !== 'ok' && (!denied || windowOutcome.outcome === 'forbidden')
      && <OutcomeView compact response={windowOutcome} onRetry={windowRead.retry}>{() => null}</OutcomeView>}
    {denied ? !refused && <SourceNotice answer={{ state: 'permission_denied', reason: null, synthetic: false, label: null }} /> : <><SourceNotice answer={windowData} /><SourceNotice answer={parsed} />
      {row && <><section><h3 className="text-xs font-semibold text-text-secondary">{t('sourceLineHeading')}</h3><pre className="mt-2 whitespace-pre-wrap break-all t-mono">{row.text}</pre>{row.timeReversal && <p>{t('timeReversalNote')}</p>}</section>
        <details><summary>{t('surroundingLines')}</summary>{windowData?.rows.map(r => <pre key={`${r.fileRef}:${r.line}`} className="mt-2 whitespace-pre-wrap break-all t-mono">{r.line} {r.text}</pre>)}</details></>}
      {parsed && sourceReadable(parsed.state) && <><section><h3 className="text-xs font-semibold text-text-secondary">{t('extractedFields')}</h3><dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">{Object.entries(parsed.extractedFields ?? {}).map(([k, v]) => <div key={k} className="contents"><dt className="text-text-secondary">{k}</dt><dd className="min-w-0 break-all">{v}</dd></div>)}</dl></section>
        <section><h3 className="text-xs font-semibold text-text-secondary">{t('parserInOut')}</h3><p className="mt-2 text-text-secondary">{t('parserInput')}</p><pre className="whitespace-pre-wrap break-all t-mono">{parsed.parserIn}</pre><p className="mt-3 text-text-secondary">{t('parserOutput')}</p><pre className="whitespace-pre-wrap break-all t-mono">{parsed.parserOut}</pre></section></>}
    </>}
    {parsedOutcome && parsedOutcome.outcome !== 'ok' && (!denied || parsedOutcome.outcome === 'forbidden')
      && <OutcomeView compact response={parsedOutcome} onRetry={parsedRead.retry}>{() => null}</OutcomeView>}
  </div> }]} />;
}

/** No export adapter exists yet. Keep the confirmed range/limit dialog and an honest disabled reason; never bypass PlatformAdapter. */
export function ExportDialog({ open, onOpenChange, set, querySummary, onCloseAutoFocus }: { onCloseAutoFocus?: (event: Event) => void; open: boolean; onOpenChange: (open: boolean) => void; set: SampleSet; querySummary: string }) {
  const t = useMessages(EXPLORER_MESSAGES);
  const { t: kt } = useI18n();
  const [rows, setRows] = useState('200');
  const [format, setFormat] = useState('csv');
  const range = exportRange(Number(rows));
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent closeLabel={kt('close')} onCloseAutoFocus={onCloseAutoFocus}><DialogHeader><DialogTitle>{t('exportTitle')}</DialogTitle><DialogDescription>{t('exportDescription')}</DialogDescription></DialogHeader>
    <div className="flex flex-col gap-3 break-keep text-sm"><p>{[...set.files].sort((a, b) => a.order - b.order).map(f => f.fileRef).join(' → ')}</p><p>{querySummary}</p>
      <Label htmlFor="explorer-export-rows">{t('exportRowsLabel')}</Label><Input id="explorer-export-rows" type="number" min={1} max={10000} value={rows} onChange={e => setRows(e.target.value)} aria-invalid={!range} />
      {!range && <p role="alert">{t('exportRowsError')}</p>}
      <Label htmlFor="explorer-export-format">{t('exportFormatLabel')}</Label><Select value={format} onValueChange={setFormat}><SelectTrigger id="explorer-export-format"><SelectValue /></SelectTrigger><SelectContent><SelectGroup><SelectItem value="csv">CSV</SelectItem><SelectItem value="jsonl">JSONL</SelectItem></SelectGroup></SelectContent></Select>
      <p className="text-xs text-text-secondary">{t('exportLimits')}</p>
      <p id="explorer-export-reason" className="text-xs text-text-secondary">{t('exportAdapterUnsupported')}</p>
    </div><DialogFooter><Button variant="ghost" onClick={() => onOpenChange(false)}>{kt('close')}</Button><Button disabled aria-describedby="explorer-export-reason">{t('exportButton')}</Button></DialogFooter>
  </DialogContent></Dialog>;
}

function hasSampleControl(value: string) {
  return /[\u0000-\u001f\u007f-\u009f]/u.test(value) || /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u.test(value);
}

function sampleFieldMessage(code: string, field: string, lang: Lang): MessageRef {
  const messages: Record<string, Record<string, MessageRef>> = {
    title: { required: msg('sampleTitleRequired'), too_long: msg('sampleTitleTooLong', { limit: SAMPLE_TEXT_MAX_LENGTH }) },
    sourceOwner: { required: msg('sampleOwnerRequired'), malformed: msg('sampleOwnerMalformed'), too_long: msg('sampleMaxLength', { limit: SAMPLE_OWNER_MAX_LENGTH }) },
    files: { required: msg('sampleFilesRequired'), too_many: msg('sampleFilesTooMany', { limit: formatNumber(SAMPLE_SET_MAX_FILES, lang) }), malformed: msg('sampleFilesMalformed'), order_invalid: msg('sampleFilesOrderInvalid') },
    fileRef: { required: msg('sampleFileRefRequired'), malformed: msg('sampleControlChars'), too_long: msg('sampleMaxLength', { limit: formatNumber(SAMPLE_FILE_REF_MAX_LENGTH, lang) }), duplicate: msg('sampleFileRefDuplicate') },
    sha256: { malformed: msg('sampleSha256Malformed') },
  };
  return messages[field]?.[code] ?? msg('sampleInputInvalid');
}

function sampleFieldErrors(errors: readonly { path: readonly string[]; code: string }[], lang: Lang) {
  const mapped: Record<string, MessageRef> = {};
  for (const error of errors) {
    const [root, section, index, field] = error.path;
    if (root === 'title') { mapped.title = sampleFieldMessage(error.code, 'title', lang); continue; }
    if (root !== 'sampleSet') continue;
    if (section === 'sourceOwner') { mapped.sourceOwner = sampleFieldMessage(error.code, 'sourceOwner', lang); continue; }
    if (section !== 'files') continue;
    if (index === undefined) { mapped.files = sampleFieldMessage(error.code, 'files', lang); continue; }
    const line = Number(index) + SAMPLE_LINE_OFFSET;
    if (Number.isInteger(line) && line > 0 && (field === 'fileRef' || field === 'sha256')) mapped[`file:${line}:${field}`] = sampleFieldMessage(error.code, field, lang);
    else mapped.files = sampleFieldMessage(error.code, 'files', lang);
  }
  return mapped;
}

type RecentSourcesState = {
  identity: string;
  page: number;
  rows: InvestigationSummary[];
  loaded: number;
  status: 'idle' | 'loading' | 'done' | 'error';
  processedPage: number | null;
  responseKey: string | null;
};
type RecentSourcesAction =
  | { type: 'reset'; identity: string }
  | { type: 'page'; identity: string; page: number; responseKey: string; rows: InvestigationSummary[]; total: number }
  | { type: 'error'; identity: string; page: number; responseKey: string; clearRows?: boolean };

export function recentSourcesReducer(state: RecentSourcesState, action: RecentSourcesAction): RecentSourcesState {
  if (action.type === 'reset') return { identity: action.identity, page: 0, rows: [], loaded: 0, status: 'idle', processedPage: null, responseKey: null };
  const current = state.identity === action.identity ? state : { identity: action.identity, page: 0, rows: [], loaded: 0, status: 'idle' as const, processedPage: null, responseKey: null };
  const firstPage = action.page === 0;
  if (action.type === 'error' && action.clearRows && current.page === action.page) {
    if (current.status === 'error' && current.responseKey === action.responseKey && current.loaded === 0) return current;
    // A refusal revokes the entire accumulated list, even after its last page completed.
    return { ...current, rows: [], loaded: 0, status: 'error', processedPage: firstPage ? null : action.page - 1, responseKey: action.responseKey };
  }
  if (!firstPage && (current.status === 'done' || current.processedPage !== action.page - 1)) return current;
  if (current.processedPage === action.page && current.responseKey === action.responseKey) return current;
  if (action.type === 'error') {
    if (current.status === 'done') return current;
    return { ...current, status: 'error', responseKey: action.responseKey };
  }
  const baseRows = firstPage ? [] : current.rows;
  const baseLoaded = firstPage ? 0 : current.loaded;
  const rowsById = new Map([...baseRows, ...action.rows].map(row => [row.id, row]));
  const rows = [...rowsById.values()];
  const standaloneCount = rows.filter(row => row.origin === 'standalone' && row.status === 'open').length;
  const loaded = baseLoaded + action.rows.length;
  const complete = standaloneCount >= RECENT_SOURCE_LIMIT || loaded >= action.total || action.rows.length < INVESTIGATION_LIST_PAGE_SIZE;
  return { ...current, page: complete ? action.page : action.page + 1, rows, loaded, status: complete ? 'done' : 'loading', processedPage: action.page, responseKey: action.responseKey };
}

function withoutCopiedFiles(text: string, files: SampleSet['files']): string {
  const refs = new Set(files.map(file => file.fileRef));
  const hashes = new Set(files.map(file => file.sha256.toLowerCase()));
  return text.split('\n').flatMap(line => {
    const fields = line.split('\t');
    const manual = fields.map(field => refs.has(field.trim()) || hashes.has(field.trim().toLowerCase()) ? '' : field);
    return manual.every(field => field === '') && fields.some(field => field !== '') ? [] : [manual.join('\t')];
  }).join('\n');
}

export function SampleDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { user, revision, scope } = usePlatform();
  const identity = JSON.stringify([user.id, revision, scope.scopeId]);
  return <SampleDialogContent key={identity} identity={identity} open={open} onOpenChange={onOpenChange} />;
}

function SampleDialogContent({ open, onOpenChange, identity }: { open: boolean; onOpenChange: (open: boolean) => void; identity: string }) {
  const create = useMenuAction(investigationCreate);
  const { can, navigate, linkTo } = usePlatform();
  const { lang, t: kt } = useI18n();
  const t = useMessages(EXPLORER_MESSAGES);
  const recentIdentity = identity;
  const [recentState, dispatchRecent] = useReducer(recentSourcesReducer, { identity: recentIdentity, page: 0, rows: [], loaded: 0, status: 'idle', processedPage: null, responseKey: null });
  const recentPage = recentState.identity === recentIdentity ? recentState.page : 0;
  const recent = useMenuQuery(investigationsEndpoint, { status: 'open', page: recentPage, pageSize: INVESTIGATION_LIST_PAGE_SIZE }, { enabled: open });
  const recentAnswer = recent.status === 'done' ? recent.response : null;
  const recentRows = recentState.identity === recentIdentity && recent.response?.outcome !== 'forbidden' ? recentState.rows : [];
  const recentStatus = recentState.identity === recentIdentity ? recentState.status : 'idle';
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const selectedSource = useMenuQuery(investigationDetailEndpoint, { investigationId: selectedSourceId ?? '' }, { enabled: open && !!selectedSourceId });
  const [manualOpen, setManualOpen] = useState(false);
  const selectedAnswer = selectedSourceId && selectedSource.status === 'done' ? selectedSource.response : null;
  const source = selectedAnswer?.outcome === 'ok' ? selectedAnswer.data : null;
  const selectedSampleSet = source && source.id === selectedSourceId && source.origin === 'standalone' && source.status === 'open'
    ? source.sampleSet : null;
  const invalidSource = selectedAnswer?.outcome === 'ok' && !selectedSampleSet;
  const prefilledSourceId = useRef<string | null>(null);
  const [copied, setCopied] = useState<SampleSet | null>(null);
  const [revokedSourceIds, setRevokedSourceIds] = useState<ReadonlySet<string>>(() => new Set());
  const unavailableSource = invalidSource || selectedAnswer?.outcome === 'forbidden' || selectedAnswer?.outcome === 'too_large';
  const [title, setTitle] = useState('');
  const [sourceOwner, setOwner] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<MessageRef | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, MessageRef>>({});
  // An unknown answer is uncertain: the next click resends the same request (same idempotency key), never a new create.
  const [retry, setAgain] = useState<{ run: () => Promise<ActionResult<{ id: string }>>; source: SampleSet | null } | null>(null);
  const again = retry && (retry.source === null || retry.source === copied) ? retry : null;

  function discardCopied() {
    if (!copied) return;
    if (sourceOwner.trim() === copied.sourceOwner) setOwner('');
    setText(withoutCopiedFiles(text, copied.files));
    setCopied(null);
    if (retry?.source === copied) {
      setAgain(null);
      setError(null);
    }
  }

  // A pending create may answer after its Source is revoked. Its retry still carries the old input.
  if (retry && !again) {
    setAgain(null);
    setError(null);
  }
  if (selectedSourceId && unavailableSource && !revokedSourceIds.has(selectedSourceId)) {
    setRevokedSourceIds(new Set([...revokedSourceIds, selectedSourceId]));
    discardCopied();
  }
  const recentSources = recentRows.filter(row => row.origin === 'standalone' && row.status === 'open' && !revokedSourceIds.has(row.id))
    .slice().sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, RECENT_SOURCE_LIMIT);
  const recentLoading = recentStatus === 'idle' || recentStatus === 'loading' || recent.status === 'loading' || recent.status === 'refreshing';
  const recentNotice = recentAnswer && recentAnswer.outcome !== 'ok' && (recentAnswer.outcome !== 'empty' || recentSources.length === 0);

  useEffect(() => {
    if (!open) {
      dispatchRecent({ type: 'reset', identity: recentIdentity });
      setSelectedSourceId(null);
      prefilledSourceId.current = null;
      setCopied(null);
      setRevokedSourceIds(new Set());
      setManualOpen(false);
      setTitle('');
      setOwner('');
      setText('');
      setError(null);
      setFieldErrors({});
      setAgain(null);
      return;
    }
    if (recent.status !== 'done' || !recent.response) return;
    const response = recent.response;
    if (response.outcome === 'ok' && response.data) {
      dispatchRecent({ type: 'page', identity: recentIdentity, page: recentPage, responseKey: response.correlationId, rows: response.data.rows, total: response.data.total });
    } else if (response.outcome === 'empty') {
      dispatchRecent({ type: 'page', identity: recentIdentity, page: recentPage, responseKey: response.correlationId, rows: [], total: 0 });
    } else {
      dispatchRecent({ type: 'error', identity: recentIdentity, page: recentPage, responseKey: response.correlationId, clearRows: response.outcome === 'forbidden' });
    }
  }, [open, recentIdentity, recent.status, recent.response, recentPage]);

  useEffect(() => {
    if (open && recentStatus === 'done' && recentSources.length === 0) setManualOpen(true);
  }, [open, recentStatus, recentSources.length]);

  useEffect(() => {
    if (!open || !selectedSourceId || !selectedSampleSet || revokedSourceIds.has(selectedSourceId) || prefilledSourceId.current === selectedSourceId) return;
    prefilledSourceId.current = selectedSourceId;
    setCopied(selectedSampleSet);
    setOwner(selectedSampleSet.sourceOwner);
    setText(selectedSampleSet.files.slice().sort((a, b) => a.order - b.order).map(file => file.fileRef + '\t' + file.sha256).join('\n'));
    setError(null);
    setFieldErrors({});
    setAgain(null);
  }, [open, selectedSourceId, selectedSampleSet, revokedSourceIds]);

  function chooseRecentSource(id: string) {
    if (id === selectedSourceId && selectedAnswer?.outcome === 'ok') selectedSource.refetch();
    if (id !== selectedSourceId) discardCopied();
    prefilledSourceId.current = null;
    setSelectedSourceId(id);
    setManualOpen(true);
  }

  const edit = (set: (value: string) => void) => (value: string) => { set(value); setAgain(null); setError(null); setFieldErrors({}); };
  const editSource = (set: (value: string) => void) => (value: string) => { if (selectedSourceId) prefilledSourceId.current = selectedSourceId; edit(set)(value); };
  function settle(r: ActionResult<{ id: string }>, source: SampleSet | null) {
    if (r.outcome === 'ok' && r.data) { setAgain(null); setTitle(''); setOwner(''); setText(''); setCopied(null); setError(null); setFieldErrors({}); setSelectedSourceId(null); setManualOpen(false); onOpenChange(false); navigate(linkTo('log-explorer-view', { params: { investigationId: r.data.id } })); return; }
    if ((r.outcome === 'unknown' || r.outcome === 'error') && r.retry) { setAgain({ run: r.retry, source }); setError(msg(r.outcome === 'unknown' ? 'createUnknown' : 'createRetryError')); return; }
    setAgain(null);
    const mapped = sampleFieldErrors(r.fieldErrors, lang);
    setFieldErrors(mapped);
    if (Object.keys(mapped).some(key => key === 'sourceOwner' || key === 'files' || key.startsWith('file:'))) setManualOpen(true);
    setError(Object.keys(mapped).length ? null : msg('createFailed'));
  }
  function submit() {
    setManualOpen(true);
    if (again) { void again.run().then(result => settle(result, again.source)).catch(() => undefined); return; }
    const lines = text.trim() ? text.trim().split('\n') : [];
    const files = lines.map((line, i) => { const at = line.lastIndexOf('\t'); return { fileRef: at < 0 ? '' : line.slice(0, at).trim(), sha256: at < 0 ? '' : line.slice(at + 1).trim(), order: i + 1 }; });
    const localErrors: Record<string, MessageRef> = {};
    const titleValue = title.trim();
    const owner = sourceOwner.trim();
    if (!titleValue) localErrors.title = sampleFieldMessage('required', 'title', lang);
    else if ([...titleValue].length > SAMPLE_TEXT_MAX_LENGTH) localErrors.title = sampleFieldMessage('too_long', 'title', lang);
    if (!owner) localErrors.sourceOwner = sampleFieldMessage('required', 'sourceOwner', lang);
    else if (hasSampleControl(owner)) localErrors.sourceOwner = sampleFieldMessage('malformed', 'fileRef', lang);
    else if ([...owner].length > SAMPLE_OWNER_MAX_LENGTH) localErrors.sourceOwner = sampleFieldMessage('too_long', 'sourceOwner', lang);
    if (!files.length) localErrors.files = sampleFieldMessage('required', 'files', lang);
    else if (files.length > SAMPLE_SET_MAX_FILES) localErrors.files = sampleFieldMessage('too_many', 'files', lang);
    else {
      const seen = new Set<string>();
      files.forEach((file, index) => {
        const lineNumber = index + SAMPLE_LINE_OFFSET;
        const fileRef = file.fileRef;
        if (!fileRef) localErrors[`file:${lineNumber}:fileRef`] = sampleFieldMessage('required', 'fileRef', lang);
        else if (hasSampleControl(fileRef)) localErrors[`file:${lineNumber}:fileRef`] = sampleFieldMessage('malformed', 'fileRef', lang);
        else if ([...fileRef].length > SAMPLE_FILE_REF_MAX_LENGTH) localErrors[`file:${lineNumber}:fileRef`] = sampleFieldMessage('too_long', 'fileRef', lang);
        else if (seen.has(fileRef)) localErrors[`file:${lineNumber}:fileRef`] = sampleFieldMessage('duplicate', 'fileRef', lang);
        else seen.add(fileRef);
        if (!SHA256_HEX.test(file.sha256)) localErrors[`file:${lineNumber}:sha256`] = sampleFieldMessage('malformed', 'sha256', lang);
      });
    }
    if (Object.keys(localErrors).length) { setFieldErrors(localErrors); setError(null); return; }
    setFieldErrors({});
    const source = copied && (owner === copied.sourceOwner || withoutCopiedFiles(text, copied.files) !== text) ? copied : null;
    void create.run({ title: titleValue, origin: 'standalone', sampleSet: { sourceOwner: owner, files } }).then(result => settle(result, source)).catch(() => undefined);
  }
  const fileErrorKeys = Object.keys(fieldErrors).filter(key => key.startsWith('file:'));
  const filesDescribedBy = [fieldErrors.files ? 'explorer-files-error' : '', ...fileErrorKeys.map(key => `explorer-files-line-${key.split(':')[1]}-${key.split(':')[2]}-error`)].filter(Boolean).join(' ') || undefined;
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent closeLabel={kt('close')}><DialogHeader><DialogTitle>{t('createInvestigation')}</DialogTitle><DialogDescription>{t('createInvestigationDescription')}</DialogDescription></DialogHeader>
    <section aria-labelledby="explorer-recent-heading" className="grid gap-2">
      <h3 id="explorer-recent-heading" className="text-sm font-semibold">{t('recentSources')}</h3>
      {recentLoading && <p role="status" className="text-xs text-text-secondary">{t('recentSourcesLoading')}</p>}
      {recentNotice && <OutcomeView compact response={recentAnswer} onRetry={recent.refetch} emptyText={t('recentSourcesEmpty')}>{() => null}</OutcomeView>}
      {!recentLoading && !recentNotice && recentSources.length === 0 && <p className="text-xs text-text-secondary">{t('recentSourcesEmpty')}</p>}
      {recentSources.length > 0 && <ul className="grid gap-1">{recentSources.map(source => <li key={source.id}>
        <Button type="button" variant={selectedSourceId === source.id ? 'secondary' : 'ghost'} size="sm" onClick={() => chooseRecentSource(source.id)}>{source.title}</Button>
      </li>)}</ul>}
      {selectedSourceId && (selectedSource.status === 'loading' || selectedSource.status === 'refreshing') && <p role="status" className="text-xs text-text-secondary">{t('recentSourceLoading')}</p>}
      {selectedAnswer && selectedAnswer.outcome !== 'ok' && <OutcomeView compact response={selectedAnswer} onRetry={selectedSource.refetch}>{() => null}</OutcomeView>}
      {invalidSource && <p role="alert" className="text-xs text-text-danger-label">{t('recentSourceError')}</p>}
    </section>
    <Label htmlFor="explorer-title">{t('investigationTitleLabel')}</Label><Input id="explorer-title" aria-invalid={!!fieldErrors.title || undefined} aria-describedby={fieldErrors.title ? 'explorer-title-error' : undefined} value={title} onChange={e => edit(setTitle)(e.target.value)} maxLength={SAMPLE_OWNER_MAX_LENGTH} />
    {fieldErrors.title && <p id="explorer-title-error" className="text-xs text-text-danger-label">{t(fieldErrors.title.key, fieldErrors.title.params)}</p>}
    <details open={manualOpen} onToggle={event => setManualOpen(event.currentTarget.open)} className="grid gap-2">
      <summary className="cursor-pointer text-sm font-medium">{t('directInput')}</summary>
    <Label htmlFor="explorer-owner">{t('sourceOwnerLabel')}</Label><Input id="explorer-owner" aria-invalid={!!fieldErrors.sourceOwner || undefined} aria-describedby={fieldErrors.sourceOwner ? 'explorer-owner-error' : undefined} value={sourceOwner} onChange={e => editSource(setOwner)(e.target.value)} maxLength={SAMPLE_OWNER_MAX_LENGTH} />
    {fieldErrors.sourceOwner && <p id="explorer-owner-error" className="text-xs text-text-danger-label">{t(fieldErrors.sourceOwner.key, fieldErrors.sourceOwner.params)}</p>}
    <Label htmlFor="explorer-files">{t('fileListLabel')}</Label><Textarea id="explorer-files" aria-invalid={!!filesDescribedBy || undefined} aria-describedby={filesDescribedBy} value={text} onChange={e => editSource(setText)(e.target.value)} />
    </details>
    {fieldErrors.files && <p id="explorer-files-error" className="text-xs text-text-danger-label">{t(fieldErrors.files.key, fieldErrors.files.params)}</p>}
    {fileErrorKeys.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(key => { const [, line, field] = key.split(':'); const ref = fieldErrors[key]!; return <p key={key} id={`explorer-files-line-${line}-${field}-error`} className="text-xs text-text-danger-label">{t('sampleFileLineError', { line, field: t(field === 'fileRef' ? 'fieldFileRef' : 'fieldSha256'), message: t(ref.key, ref.params) })}</p>; })}
    {error && <p role="alert" className="text-sm">{t(error.key, error.params)}</p>}{!can(investigationCreate.permission) && <p className="text-xs text-text-secondary">{t('roundInvestigationPermission')}</p>}
    <DialogFooter><Button variant="ghost" onClick={() => onOpenChange(false)}>{kt('cancel')}</Button><Button disabled={create.pending || !can(investigationCreate.permission)} onClick={submit}>{again ? t('roundInvestigationRetry') : t('createInvestigation')}</Button></DialogFooter>
  </DialogContent></Dialog>;
}
