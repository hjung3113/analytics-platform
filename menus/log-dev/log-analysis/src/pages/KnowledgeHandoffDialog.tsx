import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { OutcomeView } from '@ap/components';
import { isAnswered, type ActionResult, type ApiResponse } from '@ap/contracts';
import { formatListTime, useI18n, useMenuAction, useMessages, useUnsavedGuard } from '@ap/kernel';
import { Button, Callout, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DirtyConfirmation, FieldLabel, Input, Label, RadioGroup, RadioGroupItem, Skeleton, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from '@ap/ui';
import { evidenceHandoff, handoffCheckEndpoint, handoffDraftsEndpoint, handoffRoundModelEndpoint, isUuid, type EvidenceRef, type HandoffResult, type Investigation } from '../endpoints';
import { EXPLORER_MESSAGES, msg, type ExplorerMessageKey, type MessageRef } from '../messages';
import { HandoffOwnerFields, type HandoffOwner } from './HandoffOwnerFields';
import { usePageKeys } from './pageKeys';
import { useSourceRead } from './useSourceRead';
import { InvestigationDetailRetryNotice, useInvestigationDetailRetry } from './InvestigationDetailRetry';

export function knowledgeHandoffBlock(investigation: Investigation): ExplorerMessageKey | null {
  if (!investigation.handoff?.knowledgeDraft) return 'handoffNoPermission';
  if (investigation.status !== 'open') return 'handoffOnlyOpen';
  if (!investigation.evidence.length) return 'handoffNoEvidence';
  return null;
}
const STATUS_KEYS: Record<string, ExplorerMessageKey> = {
  draft: 'draftStatusDraft',
  submitted: 'draftStatusSubmitted',
  changes_requested: 'draftStatusChangesRequested',
};
type Answer = ActionResult<HandoffResult>;
type Mode = 'create' | 'append';
/** The draft each target mode was refused for. A mode's conflict neither shows nor blocks in the other mode. */
type Conflicts = Partial<Record<Mode, { draftId: string; version: string | undefined }>>;
const NO_CONFLICTS: Conflicts = {};
/** Reading the list again can help: it answered, or its failure offers Retry in `OutcomeView`. */
function listRereadable(answer: ApiResponse<unknown> | null): boolean {
  if (!answer) return false;
  if (isAnswered(answer.outcome)) return true;
  return (answer.outcome === 'error' || answer.outcome === 'timeout') && answer.recovery?.retryable === true;
}
type InvalidField = 'model' | 'software' | 'title' | 'observation' | 'draft';
const FIELD_MESSAGE_KEYS: Record<'title' | 'observation' | 'draft' | 'owner', Record<string, ExplorerMessageKey>> = {
  title: { required: 'knowledgeTitleRequired', required_one: 'knowledgeTitleRequired', too_long: 'knowledgeTitleTooLong', malformed: 'knowledgeTitleMalformed', not_found: 'knowledgeTitleNotFound' },
  observation: { required: 'knowledgeObservationRequired', required_one: 'knowledgeObservationRequired', too_long: 'knowledgeObservationTooLong', malformed: 'knowledgeObservationMalformed', not_found: 'knowledgeObservationNotFound' },
  draft: { required: 'knowledgeDraftRequired', required_one: 'knowledgeDraftRequired', too_long: 'knowledgeDraftReselect', malformed: 'knowledgeDraftReselect', not_found: 'knowledgeDraftNotFound' },
  owner: { required: 'knowledgeOwnerRequired', required_one: 'knowledgeOwnerRequired', too_long: 'knowledgeOwnerReselect', malformed: 'knowledgeOwnerReselect', not_found: 'knowledgeOwnerNotFound' },
};
const REFS_ERROR_KEYS: Record<string, ExplorerMessageKey> = {
  source_forbidden: 'knowledgeSourceForbidden',
  source_unavailable: 'knowledgeSourceUnavailable',
  too_many: 'knowledgeTooMany',
};
const ADD_ERROR_KEYS: Record<string, ExplorerMessageKey> = {
  too_many: 'writeLineBasketFull',
  duplicate: 'investigationChangedReopen',
};
function fieldGuidance(field: Answer['fieldErrors'][number], mode: 'create' | 'append', ownerKind: HandoffOwner['ownerKind']): { control?: InvalidField; message: MessageRef } {
  const path = field.path.filter(part => part !== 'target').join('.');
  const control: InvalidField | undefined = path === 'title' || path === 'observation' ? path
    : path === 'draftId' || path === 'draftExpectedVersion' ? 'draft'
    : path === 'modelId' || path === 'owner.modelId' ? 'model'
    : path === 'softwareId' || path === 'owner.softwareId' ? 'software'
    : field.path[0] === 'target' ? mode === 'append' ? 'draft' : ownerKind : undefined;
  if (control) {
    const group = control === 'model' || control === 'software' ? 'owner' : control;
    return { control, message: msg(FIELD_MESSAGE_KEYS[group][field.code] ?? 'knowledgeCorrectInput') };
  }
  if (field.path[0] === 'add') return { message: msg(ADD_ERROR_KEYS[field.code] ?? 'knowledgeCorrectInput') };
  return { message: msg(field.path[0] === 'refs' ? REFS_ERROR_KEYS[field.code] ?? 'knowledgeCorrectInput' : 'knowledgeCorrectInput') };
}
type AuthorityRefusal = 'none' | 'source' | 'handoff' | 'receiver';

export function KnowledgeHandoffDialog({ investigation, lineDraft, detailRefreshing = false, sourceDenied = false, onSourceDenied, onClose, onDone, onCloseAutoFocus }: { investigation: Investigation; lineDraft?: { ref: EvidenceRef; held: boolean }; detailRefreshing?: boolean; sourceDenied?: boolean; onSourceDenied?: () => void; onClose: () => void; onDone: (message: MessageRef, version?: string | null) => void; onCloseAutoFocus?: (event: Event) => void }) {
  const isLineDraft = lineDraft !== undefined;
  const freshLine = lineDraft !== undefined && !lineDraft.held;
  const uid = useId();
  const t = useMessages(EXPLORER_MESSAGES);
  const { t: kt } = useI18n();
  const { drawer, focus } = usePageKeys();
  const detailRetry = useInvestigationDetailRetry();
  const send = useMenuAction(evidenceHandoff);
  const selectedRef = lineDraft?.ref;
  const targetEvidence: Investigation['evidence'] = lineDraft
    ? [{ ref: lineDraft.ref, state: { code: 'available' }, sourceAccess: 'unchecked' }]
    : investigation.evidence;
  const fromRound = investigation.origin === 'round';
  const [refusal, setRefusal] = useState<AuthorityRefusal>('none');
  const [modelDenied, setModelDenied] = useState(false);
  const precheckDropped = refusal !== 'none' || sourceDenied;
  const snapshot = JSON.stringify([investigation.version, lineDraft?.held, selectedRef?.fileSha256]);
  const check = useSourceRead(handoffCheckEndpoint, { investigationId: investigation.id, ...(selectedRef ? { ref: { fileRef: selectedRef.fileRef, line: selectedRef.line } } : {}) }, !precheckDropped && !detailRetry, snapshot);
  const checkAnswer = check.cancelled ? null : check.response;
  const checkSourceForbidden = !precheckDropped && checkAnswer?.outcome === 'ok' && checkAnswer.data?.state === 'source_forbidden';
  const checkHandoffForbidden = !precheckDropped && checkAnswer?.outcome === 'forbidden';
  const roundModelEnabled = fromRound && !precheckDropped && !checkSourceForbidden && !checkHandoffForbidden;
  const roundModelRead = useSourceRead(handoffRoundModelEndpoint, { investigationId: investigation.id }, roundModelEnabled);
  const roundModelAnswer = roundModelRead.cancelled ? null : roundModelRead.response;
  const roundModelForbidden = roundModelEnabled && roundModelAnswer?.outcome === 'forbidden';
  let effectiveRefusal: AuthorityRefusal = refusal;
  if (effectiveRefusal === 'none') {
    if (sourceDenied || checkSourceForbidden) effectiveRefusal = 'source';
    else if (checkHandoffForbidden || roundModelForbidden) effectiveRefusal = 'handoff';
  }
  const sourceRefused = effectiveRefusal === 'source';
  const handoffOrReceiverRefused = effectiveRefusal === 'handoff' || effectiveRefusal === 'receiver';
  const drafts = useSourceRead(handoffDraftsEndpoint, {}, !isLineDraft && !handoffOrReceiverRefused);
  const [mode, setMode] = useState<'create' | 'append'>('create');
  const [edited, setForm] = useState<HandoffOwner & { title: string; observation: string }>({ ownerKind: 'model', modelId: '', softwareId: '', title: '', observation: '' });
  const [modelPicked, setModelPicked] = useState(false);
  const [draftId, setDraftId] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorRefs, setErrorRefs] = useState<MessageRef[]>([]);
  const [errorOnFields, setErrorOnFields] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<InvalidField, MessageRef>>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const observationRef = useRef<HTMLTextAreaElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const conflictRef = useRef<HTMLDivElement>(null);
  const draftListRef = useRef<HTMLElement>(null);
  const leftFocusedCallout = useRef<HTMLDivElement>(null);
  // React runs this cleanup before it removes the callout, while the callout still holds focus. StrictMode also replays it with the callout in the page, so it only notes the focus.
  const conflictCallout = useCallback((callout: HTMLDivElement) => {
    conflictRef.current = callout;
    return () => {
      conflictRef.current = null;
      leftFocusedCallout.current = callout.contains(document.activeElement) ? callout : null;
    };
  }, []);
  // Runs in the commit that removed the callout, before the dialog's focus trap can take the lost focus.
  useLayoutEffect(() => {
    const callout = leftFocusedCallout.current;
    leftFocusedCallout.current = null;
    if (callout && !callout.isConnected) draftListRef.current?.focus();
  });
  const [conflicts, setConflicts] = useState(NO_CONFLICTS);
  const draftAnswer = drafts.cancelled ? null : drafts.response;
  const [seenDraftAnswer, setSeenDraftAnswer] = useState(draftAnswer);
  if (seenDraftAnswer !== draftAnswer) {
    setSeenDraftAnswer(draftAnswer);
    // A list that arrives after the conflict resolves it. A list that cannot be read withdraws the choice made from the earlier one.
    if (draftAnswer && isAnswered(draftAnswer.outcome)) setConflicts(NO_CONFLICTS);
    else if (draftAnswer && !listRereadable(draftAnswer)) setDraftId('');
  }
  const [retry, setRetry] = useState<{ run: () => Promise<Answer>; mode: typeof mode; outcome: 'unknown' | 'error' } | null>(null);
  const pending = busy || send.pending;
  const locked = pending || retry !== null;
  const closeBlocked = pending;
  const dirty = Boolean(edited.title || edited.observation || edited.modelId || edited.softwareId || draftId);
  const closeMessage = t(retry?.outcome === 'unknown' ? 'knowledgeSaveUnknownClose' : 'dirtyCloseMessage');
  useUnsavedGuard(dirty || locked, { leaves: { pageKeys: [drawer, focus] }, message: closeMessage });
  useEffect(() => {
    if (sourceRefused) onSourceDenied?.();
  }, [sourceRefused, onSourceDenied]);
  useEffect(() => {
    if (!checkHandoffForbidden && !roundModelForbidden) return;
    setForm(previous => (previous.modelId || previous.softwareId ? { ...previous, modelId: '', softwareId: '' } : previous));
    setModelPicked(false);
    setDraftId('');
  }, [checkHandoffForbidden, roundModelForbidden]);
  const error = errorRefs.length ? [...new Set(errorRefs.map(ref => t(ref.key, ref.params)))].join(' · ') : '';
  useEffect(() => {
    if (pending || errorRefs.length === 0) return;
    const invalid = formRef.current?.querySelector<HTMLElement>('button[aria-invalid="true"], input[aria-invalid="true"], textarea[aria-invalid="true"]');
    (invalid ?? alertRef.current)?.focus();
  }, [errorRefs, pending, fieldErrors]);
  // Only a new conflict takes focus: typing and mode changes leave it where the person is.
  useEffect(() => {
    if (!pending) conflictRef.current?.focus();
  }, [conflicts, pending]);
  const checkNotice = !precheckDropped && Boolean(checkAnswer && checkAnswer.outcome !== 'ok');
  let checkOutcomeAnswer: ApiResponse<unknown> | null = null;
  if (checkNotice && checkAnswer) checkOutcomeAnswer = checkAnswer;
  else if (roundModelForbidden && roundModelAnswer) checkOutcomeAnswer = roundModelAnswer;
  const draftNotice = draftAnswer && draftAnswer.outcome !== 'ok';
  const data = precheckDropped || effectiveRefusal !== 'none' ? null : (checkAnswer?.outcome === 'ok' ? checkAnswer.data : null);
  const suggested = roundModelEnabled && roundModelAnswer?.outcome === 'ok' ? roundModelAnswer.data?.roundModel : undefined;
  const roundDefault = !modelDenied && effectiveRefusal === 'none' && fromRound && !modelPicked && suggested && isUuid(suggested.id) && typeof suggested.code === 'string' && typeof suggested.name === 'string' ? suggested : undefined;
  const form = { ...edited, modelId: handoffOrReceiverRefused ? '' : (roundDefault?.id ?? edited.modelId) };
  let roundHint: ExplorerMessageKey | undefined;
  if (effectiveRefusal === 'none' && !modelDenied && fromRound && !modelPicked) {
    if (roundModelRead.loading) roundHint = 'roundModelChecking';
    else roundHint = roundDefault ? 'roundModelSelected' : 'roundModelUnavailable';
  }
  const rows = !handoffOrReceiverRefused && draftAnswer?.outcome === 'ok' ? draftAnswer.data?.rows ?? [] : [];
  const selected = rows.find(row => row.draftId === draftId);
  const canReloadDrafts = listRereadable(draftAnswer);
  // A failed list offers its own Retry, so the conflict does not repeat it.
  const conflictReload = drafts.loading || (draftAnswer !== null && isAnswered(draftAnswer.outcome));
  const appendConflict = conflicts.append;
  const appendConflicted = appendConflict !== undefined && (!selected || (selected.draftId === appendConflict.draftId && selected.version === appendConflict.version));
  // On a list that cannot be read again, its own state is the guidance.
  const conflictShown = mode === 'append' ? appendConflicted && (drafts.loading || canReloadDrafts) : conflicts.create !== undefined;
  const statuses = new Map(data?.refs.map(ref => [`${ref.fileRef}:${ref.line}`, ref.status]));
  // A missing status is never guessed eligible (including stale or incomplete check responses).
  const eligible = data?.state === 'ok' ? targetEvidence.filter(({ ref }) => { const status = statuses.get(`${ref.fileRef}:${ref.line}`); return status === 'ok' || status === 'hash_mismatch'; }) : [];
  const excluded = targetEvidence.length - eligible.length;
  const mismatched = eligible.filter(({ ref }) => statuses.get(`${ref.fileRef}:${ref.line}`) === 'hash_mismatch').length;
  const total = eligible.length + (mode === 'append' ? selected?.evidenceCount ?? 0 : 0);
  const certainCount = Math.max(eligible.length, mode === 'append' ? selected?.evidenceCount ?? 0 : 0);
  const required = form.title.trim() && form.observation.trim() && (form.ownerKind === 'model' ? form.modelId : form.softwareId);
  const sourceUnavailable = !detailRetry && !precheckDropped && !check.loading && !checkNotice && data?.state !== 'ok';
  let sourceError: MessageRef | null = null;
  if (sourceRefused) sourceError = msg('knowledgeSourceForbidden');
  else if (!handoffOrReceiverRefused && sourceUnavailable) sourceError = msg('knowledgeSourceUnavailable');
  const basketBlock = isLineDraft ? null : knowledgeHandoffBlock(investigation);
  const investigationBlock = basketBlock ?? (investigation.status === 'archived' ? 'handoffOnlyOpen' : null);
  let reason: MessageRef | null = null;
  if (detailRetry) reason = msg('knowledgeChecking');
  else if (investigationBlock) reason = msg(investigationBlock);
  else if (detailRefreshing || check.loading) reason = msg('knowledgeChecking');
  else if (sourceError) reason = sourceError;
  else if (handoffOrReceiverRefused) reason = msg('handoffErrForbidden');
  else if (eligible.length === 0) reason = msg('knowledgeNoEligible');
  else if (certainCount > 20) reason = msg('knowledgeTooManyCount', { count: certainCount });
  else if (mode === 'create' && !required) reason = msg('knowledgeCreateRequired');
  else if (mode === 'append' && !selected) reason = msg('knowledgeAppendRequired');
  const visibleReason = !detailRetry && !handoffOrReceiverRefused && (investigationBlock || (!sourceError && !checkNotice)) ? reason : null;
  const submitDescription = visibleReason ? `${uid}-reason` : checkNotice ? `${uid}-check-outcome` : undefined;
  const close = () => { if (closeBlocked) return; if (dirty || retry) setAsking(true); else onClose(); };
  function edit(patch: Partial<typeof form>) {
    if (patch.modelId !== undefined) setModelPicked(true);
    setForm(previous => ({ ...previous, ...patch })); setErrorRefs([]); setFieldErrors({});
  }
  function clearModelSelection() {
    setModelDenied(true);
    setModelPicked(false);
    setForm(previous => (previous.modelId || previous.softwareId ? { ...previous, modelId: '', softwareId: '' } : previous));
  }
  function settle(r: Answer, submittedMode: 'create' | 'append') {
    setBusy(false);
    if (r.outcome === 'ok' && r.data?.targetKind === 'knowledgeDraft') {
      setRetry(null);
      const count = r.data.handedOff;
      const doneKey = submittedMode === 'create'
        ? (count === 1 ? 'knowledgeCreatedDoneOne' : 'knowledgeCreatedDone')
        : (count === 1 ? 'knowledgeAppendedDoneOne' : 'knowledgeAppendedDone');
      onDone(msg(doneKey, { count }), r.version);
      return;
    }
    if ((r.outcome === 'unknown' || r.outcome === 'error') && r.retry) {
      const run = r.retry;
      const outcome = retry?.outcome === 'unknown' ? 'unknown' : r.outcome;
      setRetry({ run, mode: submittedMode, outcome });
      setErrorRefs([msg(outcome === 'unknown' ? 'handoffUnknown' : 'handoffRetryError')]);
      return;
    }
    setRetry(null);
    if (r.fieldErrors.some(field => field.path.join('.') === 'expectedVersion' && field.code === 'conflict')) { setConflicts(previous => ({ ...previous, [submittedMode]: { draftId, version: selected?.version } })); return; }
    if (r.fieldErrors.some(field => field.path[0] === 'refs' && field.code === 'source_forbidden')) {
      setRefusal('source');
      onSourceDenied?.();
      setFieldErrors({});
      setErrorOnFields(false);
      setErrorRefs([]);
      return;
    }
    const isReceiverForbidden = r.fieldErrors.some(field => field.path[0] === 'target' && field.code === 'forbidden');
    if (r.outcome === 'forbidden' || isReceiverForbidden) {
      setRefusal(r.outcome === 'forbidden' ? 'handoff' : 'receiver');
      setForm(previous => ({ ...previous, modelId: '', softwareId: '' }));
      setModelPicked(false);
      setDraftId('');
      setFieldErrors({});
      setErrorOnFields(false);
      setErrorRefs([msg('handoffErrForbidden')]);
      return;
    }
    if (r.fieldErrors.some(field => field.path[0] === 'refs' && field.code === 'unresolved')) { setErrorRefs([msg('knowledgeUnresolvedRetry')]); check.retry(); return; }
    const guidance = r.fieldErrors.map(field => fieldGuidance(field, submittedMode, form.ownerKind));
    const invalid: Partial<Record<InvalidField, MessageRef>> = {};
    for (const field of guidance) if (field.control && !invalid[field.control]) invalid[field.control] = field.message;
    setFieldErrors(invalid);
    setErrorOnFields(r.outcome === 'invalid' && guidance.length > 0 && guidance.every(field => field.control));
    setErrorRefs(r.outcome === 'conflict' ? [msg('investigationChangedReopen')] : guidance.length ? guidance.map(field => field.message) : [msg('knowledgeCorrectInput')]);
  }
  const submitBlocked = !!detailRetry || !!investigationBlock || pending || check.loading || checkNotice || !!sourceError || handoffOrReceiverRefused
    || (!retry && (!!reason || (mode === 'append' && appendConflicted)));
  function reloadDrafts() {
    if (!canReloadDrafts) return;
    // The pressed button is about to be disabled or removed. The list's own Retry is inside the list; the other one is in the callout.
    const list = draftListRef.current;
    if (list?.contains(document.activeElement)) list.focus();
    else conflictRef.current?.focus();
    setDraftId('');
    drafts.retry();
  }
  function confirm() {
    if (submitBlocked) return;
    setBusy(true); setErrorRefs([]); setFieldErrors({});
    if (conflicts.create && mode === 'create') setConflicts({ ...conflicts, create: undefined });
    const refs = eligible.map(({ ref }) => ({ fileRef: ref.fileRef, line: ref.line, fileSha256: ref.fileSha256 }));
    const [first] = refs;
    const addPayload = freshLine && refs.length === 1 && first ? { add: first } : {};
    const work = retry ? retry.run() : send.run({ id: investigation.id, refs, ...addPayload, target: mode === 'create'
      ? { kind: 'knowledgeDraft', mode: 'create', owner: form.ownerKind === 'model' ? { modelId: form.modelId } : { softwareId: form.softwareId }, title: form.title.trim(), observation: form.observation.trim() }
      : { kind: 'knowledgeDraft', mode: 'append', draftId, draftExpectedVersion: selected?.version ?? '' } }, { expectedVersion: investigation.version });
    void work.then(r => settle(r, retry?.mode ?? mode)).catch(() => { setBusy(false); setErrorRefs([msg('handoffFailed')]); });
  }
  return <><Dialog open onOpenChange={open => { if (!open) close(); }}><DialogContent closeLabel={kt('close')} className="flex max-h-11/12 max-w-xl flex-col break-keep" onOpenAutoFocus={isLineDraft ? event => { event.preventDefault(); observationRef.current?.focus(); } : undefined} onCloseAutoFocus={onCloseAutoFocus} onEscapeKeyDown={event => { if (closeBlocked) event.preventDefault(); }} onInteractOutside={event => { if (closeBlocked) event.preventDefault(); }}>
    <DialogHeader><DialogTitle>{t('knowledgeDialogTitle')}</DialogTitle><DialogDescription>{t('handoffConfirmNotice')}</DialogDescription></DialogHeader>
    <InvestigationDetailRetryNotice />
    <form ref={formRef} className="contents" onSubmit={event => { event.preventDefault(); confirm(); }}>
    <div className="-m-1 grid min-h-0 gap-4 overflow-y-auto p-1">
      {freshLine && <p className="text-xs text-text-secondary">{t('writeLineBasketOnSave')}</p>}
      {!detailRetry && <section className="grid gap-2 text-xs" aria-label={t('knowledgePrecheckAria')}>
        {check.loading && <div aria-label={t('knowledgeCheckingAria')} aria-busy="true"><Skeleton className="h-4" /></div>}
        {checkOutcomeAnswer && <div id={`${uid}-check-outcome`}><OutcomeView<unknown> compact response={checkOutcomeAnswer} onRetry={check.retry}>{() => null}</OutcomeView></div>}
        {sourceError && <p role="alert" className="text-text-danger-label">{t(sourceError.key, sourceError.params)}</p>}
        {!check.loading && !checkNotice && !sourceError && !handoffOrReceiverRefused && <>
          <p className="font-semibold">{t('knowledgeCheckCounts', { eligible: eligible.length, excluded, mismatched })}</p>
          <p className="text-text-secondary">{t('knowledgeMismatchNote')}</p>
          <details><summary className="cursor-pointer">{t(targetEvidence.length === 1 ? 'knowledgeCheckDetailsOne' : 'knowledgeCheckDetails', { count: targetEvidence.length })}</summary><ul className="mt-2 grid gap-2" aria-label={t('knowledgeCheckListAria')}>{targetEvidence.map(({ ref }) => {
            const status = statuses.get(`${ref.fileRef}:${ref.line}`) ?? 'unresolved';
            return <li key={`${ref.fileRef}:${ref.line}`} className="grid gap-1 border-b border-border-subtle pb-2"><div className="flex flex-wrap items-center gap-2"><span className="t-mono">{ref.fileRef}:{ref.line}</span><StatusBadge tone={status === 'unresolved' ? 'danger' : status === 'hash_mismatch' ? 'warning' : 'neutral'}>{t(status === 'unresolved' ? 'knowledgeStatusUnresolved' : status === 'hash_mismatch' ? 'knowledgeStatusMismatch' : 'knowledgeStatusOk')}</StatusBadge></div><p className="break-all t-mono">SHA-256 {ref.fileSha256}</p><p>{status === 'unresolved' ? t('knowledgeUnresolvedDetail') : status === 'hash_mismatch' ? t('knowledgeMismatchPreview', { note: ref.note ?? '' }) : ref.note ?? ''}</p></li>;
          })}</ul></details>
        </>}
      </section>}
      <Tabs value={mode} onValueChange={next => { if (!locked) { setMode(next === 'append' ? 'append' : 'create'); setErrorRefs([]); setFieldErrors({}); } }}>
        <TabsList aria-label={t('knowledgeTargetTabsAria')}><TabsTrigger value="create" disabled={locked}>{t('knowledgeTabCreate')}</TabsTrigger>{!isLineDraft && <TabsTrigger value="append" disabled={locked}>{t('knowledgeTabAppend')}</TabsTrigger>}</TabsList>
        <TabsContent value="create" forceMount hidden={mode !== 'create'}><div className="grid gap-4 text-sm">
          <HandoffOwnerFields uid={uid} value={form} roundDefault={roundDefault} roundHint={roundHint} authorityRefused={handoffOrReceiverRefused} onModelForbidden={clearModelSelection} disabled={locked || mode !== 'create'} errors={{ model: fieldErrors.model ? t(fieldErrors.model.key, fieldErrors.model.params) : undefined, software: fieldErrors.software ? t(fieldErrors.software.key, fieldErrors.software.params) : undefined }} onChange={edit} />
          <div className="grid content-start gap-1.5"><FieldLabel htmlFor={`${uid}-title`} required>{t('knowledgeTitleLabel')}</FieldLabel><Input id={`${uid}-title`} required aria-required="true" aria-invalid={!!fieldErrors.title} aria-describedby={`${uid}-title-hint${fieldErrors.title ? ` ${uid}-title-error` : ''}`} maxLength={200} disabled={locked || mode !== 'create'} value={form.title} onChange={e => edit({ title: e.target.value })} placeholder={t('knowledgeTitlePlaceholder')} /><p id={`${uid}-title-hint`} className="sr-only">{t('knowledgeTitleHint')}</p>{fieldErrors.title && <p id={`${uid}-title-error`} className="text-xs text-text-danger-label">{t(fieldErrors.title.key, fieldErrors.title.params)}</p>}</div>
          <div className="grid content-start gap-1.5"><FieldLabel htmlFor={`${uid}-observation`} required>{t('knowledgeObservationLabel')}</FieldLabel><Textarea ref={observationRef} id={`${uid}-observation`} required aria-required="true" aria-invalid={!!fieldErrors.observation} aria-describedby={`${uid}-observation-hint${fieldErrors.observation ? ` ${uid}-observation-error` : ''}`} rows={3} maxLength={20000} disabled={locked || mode !== 'create'} value={form.observation} onChange={e => edit({ observation: e.target.value })} placeholder={t('knowledgeObservationPlaceholder')} /><p id={`${uid}-observation-hint`} className="sr-only">{t('knowledgeObservationHint')}</p>{fieldErrors.observation && <p id={`${uid}-observation-error`} className="text-xs text-text-danger-label">{t(fieldErrors.observation.key, fieldErrors.observation.params)}</p>}</div>
          <p className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">{t('knowledgeTypeLabel')} <StatusBadge tone="neutral">{t('knowledgeTypeNeedsCheck')}</StatusBadge><span>{t('knowledgeVisibilityNote')}</span></p>
        </div></TabsContent>
        <TabsContent value="append"><section ref={draftListRef} tabIndex={-1} className="grid gap-3 text-sm" aria-label={t('knowledgeMyDraftsAria')}>
          {(!draftNotice || draftAnswer.outcome === 'empty') && <p className="text-xs text-text-secondary">{t(rows.length === 1 ? 'knowledgeMyDraftsSummaryOne' : 'knowledgeMyDraftsSummary', { count: rows.length })}</p>}
          {drafts.loading && <Skeleton className="h-16" />}
          {draftNotice && <OutcomeView compact response={draftAnswer} onRetry={reloadDrafts} emptyText={t('knowledgeNoDrafts')}>{() => null}</OutcomeView>}
          {!drafts.loading && !draftNotice && !rows.length && <p>{t('knowledgeNoDrafts')}</p>}
          <RadioGroup aria-label={t('knowledgeSelectDraftAria')} disabled={locked} value={draftId} onValueChange={value => { setDraftId(value); setErrorRefs([]); setFieldErrors({}); }}>{rows.map(row => <div key={row.draftId} className="flex items-start gap-2 border-b border-border-subtle py-2"><RadioGroupItem id={`${uid}-${row.draftId}`} value={row.draftId} aria-invalid={!!fieldErrors.draft} aria-describedby={`${uid}-${row.draftId}-meta${fieldErrors.draft ? ` ${uid}-draft-error` : ''}`} /><Label htmlFor={`${uid}-${row.draftId}`} className="min-w-0 flex-1"><span className="block text-sm">{row.title}</span><span id={`${uid}-${row.draftId}-meta`} className="mt-1 flex flex-wrap items-center gap-2 text-xs text-text-secondary"><span>{row.ownerLabel}</span><StatusBadge tone={row.status === 'changes_requested' ? 'warning' : 'neutral'}>{STATUS_KEYS[row.status] ? t(STATUS_KEYS[row.status]) : row.status}</StatusBadge><span>{t('knowledgeDraftEvidenceCount', { count: row.evidenceCount })}</span><span>{t('knowledgeDraftLastUpdated', { time: formatListTime(row.updatedAt) })}</span></span></Label></div>)}</RadioGroup>
          {fieldErrors.draft && <p id={`${uid}-draft-error`} className="text-xs text-text-danger-label">{t(fieldErrors.draft.key, fieldErrors.draft.params)}</p>}
        </section></TabsContent>
      </Tabs>
      <div className="grid gap-2 text-xs empty:hidden">
      {!detailRetry && mode === 'append' && selected && <p>{t('knowledgeAppendSummary', { existing: selected.evidenceCount, added: eligible.length, total })}</p>}
      {visibleReason && <p id={`${uid}-reason`} className="text-xs text-text-secondary">{t(visibleReason.key, visibleReason.params)}</p>}
      {!reason && !handoffOrReceiverRefused && <p className="text-xs text-text-secondary">{mode === 'create' ? t(eligible.length === 1 ? 'knowledgeCreateReadyOne' : 'knowledgeCreateReady', { count: eligible.length }) : t('knowledgeAppendReady')}</p>}
      {error && <p ref={alertRef} role="alert" tabIndex={-1} className={errorOnFields && Object.keys(fieldErrors).length > 0 ? 'sr-only' : 'text-sm text-text-danger-label'}>{error}</p>}
      {conflictShown && <div ref={conflictCallout} role="alert" tabIndex={-1}><Callout tone="amber" title={t('knowledgeConflictTitle')} action={conflictReload && <Button type="button" size="sm" variant="secondary" disabled={pending || drafts.loading} onClick={reloadDrafts}>{t('knowledgeReloadList')}</Button>}>{t('knowledgeConflictBody')}</Callout></div>}
      </div>
    </div>
    <DialogFooter><Button type="button" variant="ghost" disabled={closeBlocked} onClick={close}>{kt('cancel')}</Button><Button type="submit" disabled={submitBlocked} aria-describedby={submitDescription}>{pending ? t('handoffSending') : retry ? t('roundInvestigationRetry') : mode === 'create' ? t('knowledgeSubmitCreate') : t('knowledgeTabAppend')}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>
    <DirtyConfirmation open={asking} title={t('dirtyCloseTitle')} message={closeMessage} confirmLabel={kt('close')} cancelLabel={t('dirtyKeepEditing')} onCancel={() => setAsking(false)} onConfirm={() => { if (!pending) onClose(); }} />
  </>;
}
