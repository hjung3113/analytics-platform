import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { Button, Card, Checkbox, COMMENT_BODY_MAX, FormField, Input, Textarea, personFallbackLabel, useDetachFocusFallback, useImeEnterGuard, useValidatedSubmit, type ValidationErrors } from '@ap/ui';
import { VALIDATION_ISSUE_LIMITS as ISSUE_LIMITS, type EvidenceRef } from '@ap/feature-shared';
import { ISSUE_READ_FOLLOWS, type CursorPage, type DiscussionComment, type LifecycleApi, type Params, type Project, type ReadState, type RoundDetail, type RuleResult, type ScreenProps, type ValidationIssueRow, type WriteResult } from './contracts';
import { ReadView, Section, writeFailure, WriteError } from './presentation';
import { formText, projectText, sharedText } from './messages';
import { discussionText } from './Discussion.messages';
import { roundText } from './Round.messages';
import { useHostUnsavedGuard } from '../../lib/host/host-seam';
import { useHostText } from '../../lib/host/host-text';
import { evaluateSubject, proveRead, requireRight } from './readAdmission';
import { useWriteAdmission } from './useWriteAdmission';
import { useWriteAction, WriteActionSlot } from './WriteActionSlot';

/**
 * Human validation records (#1808 N3). Issues, their threads and the Round discussion are separate targets with
 * separate reads; nothing here reads or writes a verdict, opinion, Gate or rule result. Prose is plain text and
 * evidence is shown as locations only: Source text stays behind the audited excerpt read.
 */
const length = (value: string) => [...value].length;
const withoutLabels = (_ids: readonly string[]) => () => undefined;
/** One person's label through the host's rule (`LifecycleApi.useActorLabels`), else «이름 확인 불가» (never an ID fragment). */
export function ActorName({ api, id }: { api: LifecycleApi; id: string }) {
  const { tx } = useHostText();
  const useActorLabels = api.useActorLabels ?? withoutLabels;
  const label = personFallbackLabel({
    id,
    displayName: useActorLabels([id])(id),
    unavailableText: tx(sharedText.unknownName),
  });
  return <span>{label}</span>;
}

type Draft = Record<string, string>;
type EvidencePointer = EvidenceRef;
/** The finished rule-result link, kept with the Round so a retry or a drawer swap still reports it. */
export type LinkDone = { issueId: string; added: boolean; count: number | null };
type LinkChain = { issueId: string; refs: EvidencePointer[] | null };
type PendingEvidence = { token: symbol; identity: string; generation: number; key: string; occurrenceId: string; refs: EvidencePointer[]; occurrence: LinkDone };
type EvidenceDiscardReason = 'round-closed' | 'permission';
type DiscardedLink = { linked: LinkDone; reason: EvidenceDiscardReason | null };
type OccurrenceDelivery = { identity: string; generation: number; operation: symbol };
type DiscussionAction = 'roundDiscussionComment' | 'validationIssueRegister' | 'validationIssueLinkOccurrence' | 'validationIssueLinkEvidence';
type Slot = { draft: Draft; result: WriteResult | null; action?: DiscussionAction; operation?: symbol; linked?: LinkDone | null; chain?: LinkChain; occurrence?: LinkDone };
const EMPTY: Slot = { draft: {}, result: null };
const noopAction = () => {};

function discardReasonText(reason: EvidenceDiscardReason) {
  return reason === 'round-closed' ? discussionText.evidenceSkippedRoundClosed : discussionText.evidenceSkippedPermission;
}

function useDiscussionSlots(owner: ReturnType<typeof useWriteAdmission>) {
  const { generation } = owner;
  const [stored, setStored] = useState({ generation, slots: {} as Record<string, Slot> });
  const current = stored.generation === generation ? stored : { generation, slots: {} };
  if (current !== stored) setStored(current);
  const patch = (key: string, next: Partial<Slot>) => setStored(old => old.generation === generation
    ? { generation, slots: { ...old.slots, [key]: { ...(old.slots[key] ?? EMPTY), ...next } } } : old);
  function edit(key: string, field: string, value: string) {
    if (!owner.isCurrent()) return;
    owner.acknowledge();
    setStored(old => {
      if (old.generation !== generation) return old;
      const entry = old.slots[key] ?? EMPTY;
      return { generation, slots: { ...old.slots, [key]: { ...entry, draft: { ...entry.draft, [field]: value },
        result: entry.result?.outcome === 'ok' ? null : entry.result } } };
    });
  }
  return { slots: current.slots, patch, edit };
}

/** A Round keeps write state and the reference data needed to finish linking evidence. */
export function useDiscussionController(api: LifecycleApi, round: RoundDetail, identity: string, roundProof: ReadState<RoundDetail>,
  projectProof: ReadState<Pick<Project, 'id'>>, canContribute: boolean | undefined, canLink: boolean | undefined, discussionVisited: boolean,
  roundClosed = round.status === 'closed' || roundProof.data?.status === 'closed') {
  const firstPage = useRoundDiscussionRead(api, round.id, discussionVisited);
  const project = proveRead(projectProof, data => data?.id === round.projectId ? data : null);
  const currentRound = proveRead(roundProof, data => data?.id === round.id && data.projectId === round.projectId ? data : null);
  const issueSubject = evaluateSubject(identity, currentRound, project);
  const issueLost = issueSubject.isLost;
  const contribute = requireRight(canContribute === true);
  const commentSubject = evaluateSubject(identity, currentRound, project, contribute, proveRead(firstPage, answer => answer));
  const comment = useWriteAdmission(commentSubject, firstPage);
  const register = useWriteAdmission(evaluateSubject(identity, currentRound, project, contribute), roundProof);
  const linking = useWriteAdmission(evaluateSubject(identity, currentRound, project, requireRight(canLink === true)), roundProof);
  const commentSlots = useDiscussionSlots(comment);
  const registerSlots = useDiscussionSlots(register);
  const linkSlots = useDiscussionSlots(linking);
  // The text outlives its drawer and tab, so only leaving the Round drops it. A link is picked, not typed.
  useHostUnsavedGuard([commentSlots, registerSlots].some(store =>
    Object.values(store.slots).some(entry => Object.values(entry.draft).some(value => value.trim() !== ''))));
  const commentAction = useWriteAction(comment.generation, comment.active);
  const registerAction = useWriteAction(register.generation, register.active);
  const occurrenceAction = useWriteAction(linking.generation, linking.active);
  const evidenceAction = useWriteAction(linking.generation, linking.active);
  const actions = {
    roundDiscussionComment: { ...commentAction, owner: comment, store: commentSlots },
    validationIssueRegister: { ...registerAction, owner: register, store: registerSlots },
    validationIssueLinkOccurrence: { ...occurrenceAction, owner: linking, store: linkSlots },
    validationIssueLinkEvidence: { ...evidenceAction, owner: linking, store: linkSlots },
  };
  // A saved occurrence may start its evidence write after a rerender. Use the committed action for that generation.
  const evidence = useRef(actions.validationIssueLinkEvidence);
  useLayoutEffect(() => { evidence.current = actions.validationIssueLinkEvidence; });
  const storeFor = (key: string) => key.startsWith('round:') ? commentSlots : key.startsWith('register:') ? registerSlots : linkSlots;
  const ownerFor = (key: string) => key.startsWith('round:') ? comment : key.startsWith('register:') ? register : linking;
  const slot = (key: string): Slot => storeFor(key).slots[key] ?? EMPTY;
  type Binding = (typeof actions)[DiscussionAction];
  const inFlight = useRef(new Map<DiscussionAction, { operation: symbol; generation: number }>());
  const [linkGeneration, setLinkGeneration] = useState<number | null>(null);
  const [pendingEvidence, setPendingEvidence] = useState<PendingEvidence | null>(null);
  const [occurrenceDeliveries, setOccurrenceDeliveries] = useState<readonly OccurrenceDelivery[]>([]);
  const resetDeliveries = occurrenceDeliveries.some(entry => entry.identity !== identity)
    || (issueLost && occurrenceDeliveries.length > 0);
  const currentDeliveries = resetDeliveries
    ? (issueLost ? [] : occurrenceDeliveries.filter(entry => entry.identity === identity))
    : occurrenceDeliveries;
  if (currentDeliveries !== occurrenceDeliveries) setOccurrenceDeliveries(currentDeliveries);
  const [discarded, setDiscarded] = useState<{ identity: string; byKey: Record<string, DiscardedLink> }>({ identity, byKey: {} });
  const resetDiscarded = discarded.identity !== identity
    || (issueLost && Object.keys(discarded.byKey).length > 0);
  const currentDiscarded = resetDiscarded ? { identity, byKey: {} } : discarded;
  if (currentDiscarded !== discarded) setDiscarded(currentDiscarded);
  const readableRef = useRef({ mounted: true, identity, issueLost, roundClosed });
  useLayoutEffect(() => {
    readableRef.current = { mounted: true, identity, issueLost, roundClosed };
    return () => { readableRef.current.mounted = false; };
  });
  const recordDiscarded = (key: string, linked: LinkDone, reason: EvidenceDiscardReason | null) => {
    setDiscarded(previous => {
      if (!readableRef.current.mounted || readableRef.current.identity !== identity || readableRef.current.issueLost) {
        return previous;
      }
      const base = previous.identity === identity ? previous.byKey : {};
      return { identity, byKey: { ...base, [key]: { linked, reason } } };
    });
  };
  const clearDiscarded = (key: string) => {
    setDiscarded(previous => {
      if (previous.identity !== identity || !Object.hasOwn(previous.byKey, key)) return previous;
      const next = { ...previous.byKey };
      delete next[key];
      return { identity, byKey: next };
    });
  };
  const hasPendingEvidence = pendingEvidence !== null && pendingEvidence.identity === identity && pendingEvidence.generation === linking.generation;
  const linkPending = linkGeneration === linking.generation || hasPendingEvidence || occurrenceAction.action?.pending === true || evidenceAction.action?.pending === true;

  function launch(key: string, name: DiscussionAction, binding: Binding, start: () => Promise<WriteResult>, chain?: LinkChain, occurrence?: LinkDone): symbol | undefined {
    const { owner, store } = binding;
    // Both link steps share one slot. The continuation takes it synchronously when the occurrence resolves.
    const isLink = name === 'validationIssueLinkEvidence' || name === 'validationIssueLinkOccurrence';
    const actionKey = isLink ? 'validationIssueLinkOccurrence' : name;
    if (!binding.action || owner.nextStep() !== 'send' || binding.action.pending || inFlight.current.get(actionKey)?.generation === owner.generation) return;
    const operation = Symbol(name);
    const startedIdentity = identity;
    const startedGeneration = owner.generation;
    inFlight.current.set(actionKey, { operation, generation: startedGeneration });
    if (isLink) setLinkGeneration(startedGeneration);
    if (name === 'validationIssueLinkOccurrence') {
      setOccurrenceDeliveries(previous => [...previous, { identity: startedIdentity, generation: startedGeneration, operation }]);
    }
    store.patch(key, { action: name, operation, ...(chain ? { chain } : {}), ...(occurrence ? { occurrence } : {}) });
    const release = () => {
      if (name === 'validationIssueLinkOccurrence') {
        setOccurrenceDeliveries(previous => previous.filter(entry => entry.operation !== operation));
      }
      if (inFlight.current.get(actionKey)?.operation !== operation) return;
      inFlight.current.delete(actionKey);
      if (isLink) setLinkGeneration(null);
    };
    void start().then(next => {
      release();
      if (!owner.isCurrent()) {
        // Keep delivery of an already-sent occurrence separate from permission to dispatch the evidence step.
        if (
          name === 'validationIssueLinkOccurrence'
          && next.outcome === 'ok'
          && chain
          && readableRef.current.mounted
          && readableRef.current.identity === startedIdentity
          && !readableRef.current.issueLost
        ) {
          const linked: LinkDone = { issueId: chain.issueId, added: next.data?.added !== false, count: null };
          const reason: EvidenceDiscardReason | null = chain.refs
            ? (readableRef.current.roundClosed ? 'round-closed' : 'permission')
            : null;
          recordDiscarded(key, linked, reason);
        }
        return;
      }
      if (next.outcome === 'forbidden') {
        if (name === 'validationIssueLinkEvidence' && occurrence) {
          recordDiscarded(key.slice(0, -':evidence'.length), occurrence, 'permission');
        }
        owner.refuse(next);
        return;
      }
      store.patch(key, next.outcome === 'ok' ? { draft: {}, result: next } : { result: next });
      if (next.outcome !== 'ok') return;
      if (name === 'validationIssueLinkEvidence') {
        const parentKey = key.slice(0, -':evidence'.length);
        if (occurrence) store.patch(parentKey, { linked: { ...occurrence, count: Number(next.data?.count ?? 0) } });
      }
      if (name !== 'validationIssueLinkOccurrence' || !chain) return;
      const linked: LinkDone = { issueId: chain.issueId, added: next.data?.added !== false, count: null };
      const occurrenceId = next.data?.id;
      if (!chain.refs || typeof occurrenceId !== 'string') { store.patch(key, { linked }); return; }
      const nextAction = evidence.current;
      const step = nextAction.owner.nextStep();
      if (step === 'discard' || nextAction.owner.generation !== startedGeneration) {
        recordDiscarded(key, linked, readableRef.current.roundClosed ? 'round-closed' : 'permission');
        return;
      }
      if (step === 'wait' || !nextAction.action) {
        store.patch(key, { linked });
        setPendingEvidence({ token: Symbol('linkEvidence'), identity: startedIdentity, generation: startedGeneration, key, occurrenceId, refs: chain.refs, occurrence: linked });
        return;
      }
      const send = nextAction.action.run;
      launch(`${key}:evidence`, 'validationIssueLinkEvidence', nextAction, () => send({ occurrenceId, refs: chain.refs }), undefined, linked);
    }, (cause: unknown) => {
      release();
      if (!owner.isCurrent()) return;
      const failure = writeFailure(cause);
      if (failure) store.patch(key, { result: failure });
    });
    return operation;
  }

  const pendingHandlers = useRef({ launch, recordDiscarded });
  useLayoutEffect(() => { pendingHandlers.current = { launch, recordDiscarded }; });
  const dispatchedEvidence = useRef<symbol | null>(null);
  useEffect(() => {
    if (!pendingEvidence) return;
    if (issueLost || pendingEvidence.identity !== identity) {
      setPendingEvidence(null);
      return;
    }
    if (linking.decision === 'discard' || pendingEvidence.generation !== linking.generation) {
      if (dispatchedEvidence.current === pendingEvidence.token) return;
      dispatchedEvidence.current = pendingEvidence.token;
      setPendingEvidence(null);
      pendingHandlers.current.recordDiscarded(
        pendingEvidence.key,
        pendingEvidence.occurrence,
        readableRef.current.roundClosed ? 'round-closed' : 'permission',
      );
      return;
    }
    if (linking.decision === 'send' && evidenceAction.action) {
      if (dispatchedEvidence.current === pendingEvidence.token) return;
      dispatchedEvidence.current = pendingEvidence.token;
      setPendingEvidence(null);
      const nextAction = evidence.current;
      const send = nextAction.action?.run;
      if (!send) return;
      pendingHandlers.current.launch(
        `${pendingEvidence.key}:evidence`,
        'validationIssueLinkEvidence',
        nextAction,
        () => send({ occurrenceId: pendingEvidence.occurrenceId, refs: pendingEvidence.refs }),
        undefined,
        pendingEvidence.occurrence,
      );
    }
  }, [pendingEvidence, issueLost, identity, linking.decision, linking.generation, evidenceAction.action]);

  const occurrenceGens = new Set<number>();
  if (linking.active) occurrenceGens.add(linking.generation);
  if (!issueLost) {
    for (const delivery of currentDeliveries) {
      if (delivery.identity === identity) occurrenceGens.add(delivery.generation);
    }
  }
  const mountedOccurrenceGens = [...occurrenceGens].sort((a, b) => a - b);

  function submit(key: string, name: DiscussionAction, input: Params, chain?: LinkChain) {
    const binding = actions[name];
    if (!binding.action || !binding.owner.canSubmit) return;
    const send = binding.action.run;
    return launch(key, name, binding, () => send(input), chain);
  }
  return {
    actionSlot: <>
      {comment.active && <WriteActionSlot key={`comment:${comment.generation}`} api={api} name="roundDiscussionComment" onAction={commentAction.onAction} />}
      {register.active && <WriteActionSlot key={`register:${register.generation}`} api={api} name="validationIssueRegister" onAction={registerAction.onAction} />}
      {mountedOccurrenceGens.map(gen => (
        <WriteActionSlot
          key={`occurrence:${gen}`}
          api={api}
          name="validationIssueLinkOccurrence"
          onAction={linking.active && gen === linking.generation ? occurrenceAction.onAction : noopAction}
        />
      ))}
      {linking.active && <WriteActionSlot key={`evidence:${linking.generation}`} api={api} name="validationIssueLinkEvidence" onAction={evidenceAction.onAction} />}
    </>,
    firstPage, commentSubject, commentRefusal: comment.refusal, registerRefusal: register.refusal, linkRefusal: linking.refusal,
    awaitingCommentProof: comment.awaitingProof, awaitingRegisterProof: register.awaitingProof, awaitingLinkProof: linking.awaitingProof,
    canRegister: register.canSubmit, canLink: linking.canSubmit,
    canRetry: (key: string) => ownerFor(key).canSubmit,
    discardedLink: (key: string): DiscardedLink | null => (Object.hasOwn(currentDiscarded.byKey, key) ? currentDiscarded.byKey[key] ?? null : null),
    slot,
    edit(key: string, field: string, value: string) {
      storeFor(key).edit(key, field, value);
    },
    pending: (name: DiscussionAction) => actions[name].action?.pending === true,
    linkPending,
    busy(key: string) { const name = slot(key).action; return key.startsWith('link:') ? linkPending : !!name && actions[name].action?.pending === true; },
    submit,
    retry(key: string) {
      const { action, result, chain, occurrence } = slot(key);
      if (action && result?.retry) return launch(key, action, actions[action], result.retry, chain, occurrence);
    },
    unlock: (key: string) => storeFor(key).patch(key, { result: null }),
    link(key: string, input: { issueId: string; roundId: string; attemptId: string; ruleResultId: string }, refs: EvidencePointer[] | null) {
      if (submit(key, 'validationIssueLinkOccurrence', input, { issueId: input.issueId, refs })) {
        clearDiscarded(key);
        linkSlots.patch(key, { linked: null });
        linkSlots.patch(`${key}:evidence`, { result: null });
      }
    },
  };
}
export type DiscussionController = ReturnType<typeof useDiscussionController>;

/**
 * `validationIssues` carries no visible total (N2 contract). Page lengths are never presented as one: until the server
 * supplies an ACL-filtered count the header says the total is unavailable (C7, blocker for N2).
 */
export const ISSUE_TOTAL_UNAVAILABLE = sharedText.issueTotalUnavailable.ko;
export function IssueCount() { const { tx } = useHostText(); return <span>{tx(sharedText.issueTotalUnavailable)}</span>; }

/**
 * Plain-text composer: the count stays visible and marks oversize input at once; the form refuses blank or oversize input on
 * submit (#2574), with the error tied to the control and focus on the first one. Input is never truncated.
 */
function TextField({ id, label, value, limit, multiline = true, required = false, disabled, error, onChange, footerAction }: { id: string; label: string; value: string; limit: number; multiline?: boolean; required?: boolean; disabled: boolean; error?: string | undefined; onChange(value: string): void; footerAction?: ReactNode }) {
  const { tx } = useHostText();
  const n = length(value);
  const over = n > limit;
  const countId = footerAction ? `${id}-hint` : undefined;
  const count = <span id={countId} className={over ? 'text-text-danger-label' : 'text-text-secondary'}>{tx(discussionText.charCount(n, limit, over))}</span>;
  const resolvedError = error === 'tooLong' ? tx(formText.tooLong(limit)) : error === 'commentRequired' || error === 'issueTitleRequired' || error === 'issueBodyRequired' ? tx(formText[error]) : error;
  return <FormField id={id} label={label} required={required} requiredMark="text" requiredText={tx(sharedText.requiredMark)} hint={footerAction ? undefined : count} error={resolvedError}>{control => {
    const describedBy = [countId, control['aria-describedby']].filter(Boolean).join(' ') || undefined;
    const props = { ...control, 'aria-describedby': describedBy, 'aria-invalid': control['aria-invalid'] ?? (over || undefined), value, disabled, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
    return <>
      {multiline ? <Textarea {...props} /> : <Input inputSize="toolbar" {...props} />}
      {footerAction && <div className="flex flex-wrap items-center gap-2 break-keep text-xs">{count}{footerAction}</div>}
    </>;
  }}</FormField>;
}
/** The submit-time error of one text field: blank when required, or over its limit. */
const textError = (value: string | undefined, limit: number, required: string | null) => required !== null && !(value ?? '').trim() ? required : length(value ?? '') > limit ? 'tooLong' : undefined;
/** A pending send or an answer awaiting the same-request retry locks the draft so a new key cannot duplicate it. */
const lockedBy = (result: WriteResult | null, pending: boolean) => pending || !!result?.retry;
function WriteFeedback({ controller, slotKey, onRetry }: { controller: DiscussionController; slotKey: string; onRetry?(): void }) {
  const { tx } = useHostText();
  const { result } = controller.slot(slotKey);
  const busy = controller.busy(slotKey);
  const retryDisabled = busy || !controller.canRetry(slotKey);
  const showing = !!result && result.outcome !== 'ok';
  return <div className={showing ? 'grid gap-2' : 'contents'}>
    <WriteError result={result} retryDisabled={retryDisabled} onRetry={onRetry ?? (() => controller.retry(slotKey))} />
    {showing && result.outcome === 'error' && result.retry ? <Button type="button" variant="ghost" size="toolbar" className="justify-self-start" disabled={busy} onClick={() => controller.unlock(slotKey)}>{tx(discussionText.editAndResend)}</Button> : null}
  </div>;
}

export function CommentComposer({ controller, slotKey, input, label, disabled = false }: { controller: DiscussionController; slotKey: string; input: Params; label: string; disabled?: boolean }) {
  const { tx } = useHostText();
  const ime = useImeEnterGuard();
  const formRef = useRef<HTMLFormElement>(null);
  const watchFormRegion = useDetachFocusFallback(() => {
    formRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });
  const { draft, result } = controller.slot(slotKey);
  const action = 'roundDiscussionComment';
  const pending = controller.pending(action);
  const locked = lockedBy(result, pending) || disabled;
  const body = draft.body ?? '';
  const id = `comment-${slotKey.replace(/[^a-z0-9]/gi, '-')}`;
  const { errors, handleSubmit, clearError } = useValidatedSubmit<{ body: string }>({
    validate: values => { const error = textError(values.body, COMMENT_BODY_MAX, 'commentRequired'); return error ? { body: error } : {}; },
    onValid: values => { void controller.submit(slotKey, action, { ...input, body: values.body }); },
  });
  const submit = handleSubmit({ body });
  return <form ref={node => { formRef.current = node; watchFormRegion(node); }} tabIndex={-1} onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-2 outline-none" aria-label={label} onSubmit={e => { if (locked) e.preventDefault(); else submit(e); }}>
    <TextField id={id} label={label} value={body} limit={COMMENT_BODY_MAX} required disabled={locked} error={errors.body} onChange={value => { controller.edit(slotKey, 'body', value); clearError('body'); }}
      footerAction={<Button type="submit" variant="primary" size="toolbar" className="ml-auto" disabled={locked}>{pending ? tx(formText.saving) : tx(discussionText.postComment)}</Button>} />
    <WriteFeedback controller={controller} slotKey={slotKey} />
    {result?.outcome === 'ok' ? <p role="status" className="text-xs text-text-secondary">{tx(discussionText.commentPosted)}</p> : null}
  </form>;
}

/** Calls `onRefresh` when this read instance receives a second answer: a re-read (write refresh, retry) is a new server snapshot. */
function useRefreshed(completedAt: number | null | undefined, onRefresh: () => void, key?: string) {
  const seen = useRef<{ time: number; key: string | undefined } | null>(null);
  useEffect(() => {
    if (seen.current?.key !== key) seen.current = null;
    if (completedAt === null || completedAt === undefined) return;
    if (seen.current && seen.current.time !== completedAt) onRefresh();
    seen.current = { time: completedAt, key };
  }, [completedAt, key, onRefresh]);
}
/**
 * One cursor page. Server cursors carry the first page's timestamp cutoff, so a page that is answered again (a write
 * invalidated it) belongs to a new snapshot: the feed drops every later cursor and pages again from the fresh first page
 * (C2). A failed later page (expired or refused cursor) offers a restart from the first page instead of the same cursor.
 */
type FeedPageProps<T, D> = {
  cursor: string | undefined; last: boolean; select(data: D): CursorPage<T>; render(row: T): ReactNode; empty: string;
  onMore(cursor: string): void; onRestart(): void;
};
function FeedPage<T extends { id: string }, D>({ api, name, params, ...props }: FeedPageProps<T, D> & { api: LifecycleApi; name: string; params: Params }) {
  const { cursor } = props;
  const query = api.useRead<D>(name, { ...params, ...(cursor ? { cursor } : {}), limit: ISSUE_LIMITS.pageDefault });
  return <FeedPageView {...props} query={query} />;
}
function FeedPageView<T extends { id: string }, D>({ query, cursor, last, select, render, empty, onMore, onRestart }: FeedPageProps<T, D> & { query: ReadState<D> }) {
  const { tx } = useHostText();
  useRefreshed(query.completedAt, onRestart);
  if (cursor && query.status === 'error') return <li className="grid gap-2"><p role="alert" className="text-xs text-text-danger-label">{tx(discussionText.nextPageError)}</p><Button variant="secondary" size="toolbar" className="justify-self-start" onClick={onRestart}>{tx(discussionText.restartFirstPage)}</Button></li>;
  return <ReadView query={query} empty={tx(sharedText.notFound)}>{data => { const page = select(data); return <>{page.rows.length === 0 && !cursor ? <li><p role="status" className="text-xs text-text-secondary">{empty}</p></li> : page.rows.map(row => <li key={row.id}>{render(row)}</li>)}{last && page.nextCursor ? <li><Button variant="secondary" size="toolbar" onClick={() => { if (page.nextCursor) onMore(page.nextCursor); }}>{tx(discussionText.loadMore)}</Button></li> : null}</>; }}</ReadView>;
}
export function CursorFeed<T extends { id: string }, D = CursorPage<T>>({ api, name, params, label, empty, render, firstPage, select = data => data as unknown as CursorPage<T> }: { api: LifecycleApi; name: string; params: Params; label: string; empty: string; render(row: T): ReactNode; select?: (data: D) => CursorPage<T>; firstPage?: ReadState<D> | undefined }) {
  const [cursors, setCursors] = useState<string[]>([]);
  const restart = useCallback(() => setCursors(old => old.length ? [] : old), []);
  const pages: (string | undefined)[] = [undefined, ...cursors];
  const loadMore = (next: string) => setCursors(old => old.includes(next) ? old : [...old, next]);
  return <ol aria-label={label} className="grid gap-3">{pages.map((cursor, i) => {
    const parts = { cursor, last: i === pages.length - 1, select, render, empty, onMore: loadMore, onRestart: restart };
    return !cursor && firstPage
      ? <FeedPageView key="first" {...parts} query={firstPage} />
      : <FeedPage<T, D> key={cursor ?? 'first'} api={api} name={name} params={params} {...parts} />;
  })}</ol>;
}
export function useIssueTableRead(api: LifecycleApi, roundId: string, cursor: string | undefined, onRefresh: () => void, enabled: boolean) {
  const readKey = JSON.stringify([roundId, cursor]);
  const query = api.useRead<CursorPage<ValidationIssueRow>>('validationIssues', {
    roundId, limit: ISSUE_LIMITS.pageDefault, ...(cursor ? { cursor } : {}),
  }, enabled, readKey, ISSUE_READ_FOLLOWS);
  useRefreshed(query.completedAt, onRefresh, readKey);
  return query;
}

/** One page of the Round's issue table. Its owner remains mounted when the Results view is concealed. */
export function IssueTablePage({ query, cursor, onRefresh, pageControls, description, children }: {
  query: ReadState<CursorPage<ValidationIssueRow>>; cursor: string | undefined; onRefresh(): void;
  pageControls: ReactNode; description: ReactNode; children(page: CursorPage<ValidationIssueRow> | null, state: { loading: boolean; outcome?: ReactNode }): ReactNode;
}) {
  const { tx } = useHostText();
  const data = query.data;
  const [tableMounted, setTableMounted] = useState(false);
  const showTable = query.status === 'done' && !!data && (data.rows.length > 0 || !!cursor || !!data.nextCursor);
  if (showTable && !tableMounted) setTableMounted(true);
  else if (!showTable && query.status !== 'loading' && tableMounted) setTableMounted(false);

  const readOutcome = <ReadView query={query}>{() => <p role="status" className="text-xs text-text-secondary">{tx(roundText.noIssues)}</p>}</ReadView>;
  const outcome = cursor && query.status !== 'done' ? <div className="grid gap-2">
    {query.status === 'error' ? <p role="alert" className="text-xs text-text-danger-label">{tx(discussionText.nextPageError)}</p> : readOutcome}
    <Button variant="secondary" size="toolbar" className="justify-self-start" onClick={onRefresh}>{tx(discussionText.restartFirstPage)}</Button>
  </div> : readOutcome;
  if (showTable) return children(data, { loading: false });
  if (tableMounted && query.status === 'loading') {
    return children(null, { loading: true, outcome });
  }
  return <Card className="min-w-0">
    <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 px-2 py-1.5">
      <h2 className="text-sm font-semibold">{tx(roundText.issuesTitle)}</h2>
      {pageControls}
    </div>
    <div className="min-w-0 px-2 pb-2 whitespace-normal wrap-anywhere">{description}</div>
    <div className="border-t border-border-subtle p-3">{outcome}</div>
  </Card>;
}
function CommentItem({ api, comment }: { api: LifecycleApi; comment: DiscussionComment }) {
  const { tx } = useHostText();
  return <article className="grid gap-1 border-b border-border-subtle pb-2 text-sm"><p className="text-xs text-text-secondary"><ActorName api={api} id={comment.authorActorId} /> · <FeatureTimestamp at={comment.createdAt} notation="feed" />{comment.correctsCommentId ? tx(discussionText.correctsComment) : ''}</p><p className="whitespace-pre-wrap break-words">{comment.body}</p></article>;
}

/** Round-wide conversation: its own target and list, never issue comments and never their counts. */
function useRoundDiscussionRead(api: LifecycleApi, roundId: string, enabled: boolean) {
  return api.useRead<CursorPage<DiscussionComment>>('roundDiscussion', { roundId, limit: ISSUE_LIMITS.pageDefault }, enabled);
}

export function RoundDiscussion({ api, round, canContribute, controller }: {
  api: LifecycleApi; round: RoundDetail; canContribute: boolean; controller: DiscussionController;
}) {
  const { tx } = useHostText();
  return <Section title={tx(discussionText.roundDiscussionTitle)}><p className="text-xs text-text-secondary">{tx(discussionText.roundDiscussionDesc(round.seq))}</p>
    <CursorFeed<DiscussionComment> api={api} name="roundDiscussion" params={{ roundId: round.id }} label={tx(discussionText.roundCommentsLabel)} empty={tx(discussionText.noRoundComments)} render={c => <CommentItem api={api} comment={c} />} firstPage={controller.firstPage} />
    {controller.commentRefusal && <WriteError result={controller.commentRefusal} />}
    {canContribute && !controller.awaitingCommentProof && !controller.commentSubject.isLost ? <CommentComposer controller={controller} slotKey={`round:${round.id}`} input={{ roundId: round.id }} label={tx(discussionText.roundCommentsLabel)} disabled={!controller.commentSubject.isHeld} /> : null}
  </Section>;
}

/** Registration without a rule: title and free description (optional expected/actual/repro). Saved → its thread opens. */
export function IssueRegister({ ui, round, controller, returnFocusRef, onClose, onSaved, withholdRound }: Pick<ScreenProps, 'ui'> & { round: RoundDetail; controller: DiscussionController; returnFocusRef: RefObject<HTMLElement | null>; onClose(): void; onSaved(issueId: string): void; withholdRound?: boolean }) {
  const { tx } = useHostText();
  const ime = useImeEnterGuard();
  const key = `register:${round.id}`;
  const { draft, result, operation } = controller.slot(key);
  const requested = useRef<symbol>(undefined);
  const pending = controller.pending('validationIssueRegister');
  const locked = lockedBy(result, pending);
  // This composer observes only the send or retry it started. Closing it drops that subscription.
  useLayoutEffect(() => {
    if (!operation || operation !== requested.current || result?.outcome !== 'ok') return;
    requested.current = undefined;
    const id = result.data?.id;
    if (typeof id === 'string') onSaved(id);
  });
  const { errors, handleSubmit, clearError } = useValidatedSubmit<Draft>({
    validate: values => {
      const errors: ValidationErrors<Draft> = {};
      for (const [name, limit, required] of [['title', ISSUE_LIMITS.title, 'issueTitleRequired'], ['body', ISSUE_LIMITS.body, 'issueBodyRequired'], ['expected', ISSUE_LIMITS.body, null], ['actual', ISSUE_LIMITS.body, null], ['repro', ISSUE_LIMITS.body, null]] as const) {
        const error = textError(values[name], limit, required);
        if (error) errors[name] = error;
      }
      return errors;
    },
    onValid: values => {
      const optional = Object.fromEntries((['expected', 'actual', 'repro'] as const).flatMap(f => values[f]?.trim() ? [[f, values[f]]] : []));
      requested.current = controller.submit(key, 'validationIssueRegister', { projectId: round.projectId, firstRoundId: round.id, title: values.title ?? '', body: values.body ?? '', ...optional });
    },
  });
  const submit = handleSubmit(draft);
  const field = (name: string, label: string, limit: number, required = false, multiline = true) => <TextField key={name} id={`issue-${name}`} label={label} value={draft[name] ?? ''} limit={limit} required={required} multiline={multiline} disabled={locked} error={errors[name]} onChange={value => { controller.edit(key, name, value); clearError(name); }} />;
  const body = <><WriteError result={controller.registerRefusal} />{!controller.awaitingRegisterProof && <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-4 break-keep" onSubmit={e => { if (locked) e.preventDefault(); else submit(e); }}>
    <p className="text-xs text-text-secondary">{tx(discussionText.issueRegisterNote)}</p>
    {field('title', tx(sharedText.title), ISSUE_LIMITS.title, true, false)}{field('body', tx(sharedText.description), ISSUE_LIMITS.body, true)}{field('expected', tx(sharedText.expected), ISSUE_LIMITS.body)}{field('actual', tx(sharedText.actual), ISSUE_LIMITS.body)}{field('repro', tx(sharedText.repro), ISSUE_LIMITS.body)}
    <WriteFeedback controller={controller} slotKey={key} onRetry={() => { requested.current = controller.retry(key); }} />
    <div className="flex justify-end gap-2"><Button type="button" variant="secondary" size="toolbar" onClick={onClose}>{tx(formText.close)}</Button><Button type="submit" variant="primary" size="toolbar" disabled={locked || !controller.canRegister}>{pending ? tx(formText.saving) : tx(roundText.registerItem)}</Button></div>
  </form>}</>;
  return ui.drawer({ draft: true, title: tx(roundText.registerItem), ...(withholdRound ? {} : { subtitle: tx(projectText.roundSeq(round.seq)) }), body, requestClose: onClose, returnFocusRef });
}

/** Read-only status shown when a saved occurrence's pending evidence step was discarded after link access ended. */
export function DiscardedIssueLink({ ruleId, controller, onOpenIssue }: { ruleId: string; controller: DiscussionController; onOpenIssue(issueId: string): void }) {
  const { tx } = useHostText();
  const discarded = controller.discardedLink(`link:${ruleId}`);
  if (!discarded) return null;
  const { linked, reason } = discarded;
  return <Section title={tx(discussionText.linkSectionTitle)}>
    {reason && <p role="alert" className="text-sm text-text-danger-label">{tx(discardReasonText(reason))}</p>}
    <div role="status" className="flex flex-wrap items-center gap-2 text-xs">
      <span>
        {tx(linked.added ? discussionText.linkedAdded : discussionText.linkedExisting)}
        {reason ? tx(discussionText.linkedEvidenceSkipped) : ''}
      </span>
      <Button type="button" variant="link" size="toolbar" onClick={() => onOpenIssue(linked.issueId)}>{tx(discussionText.openItem)}</Button>
    </div>
  </Section>;
}

/**
 * Links the selected rule result (and, by choice, its evidence locations) to an existing issue: references only, no text
 * copy. Candidates are every readable issue of the development project, paged by cursor, so an issue first registered in
 * an earlier Round can recur here (C5); the table and header stay Round-scoped.
 */
export function IssueLink({ api, round, attemptId, rule, controller, onOpenIssue }: { api: LifecycleApi; round: RoundDetail; attemptId: string; rule: RuleResult; controller: DiscussionController; onOpenIssue(issueId: string): void }) {
  const { tx } = useHostText();
  const ime = useImeEnterGuard();
  const linkRegionRef = useRef<HTMLDivElement>(null);
  const watchLinkRegion = useDetachFocusFallback(() => {
    linkRegionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });
  const key = `link:${rule.id}`;
  const evidenceKey = `${key}:evidence`;
  const { draft, result, linked: slotLinked } = controller.slot(key);
  const evidenceResult = controller.slot(evidenceKey).result;
  const discarded = !slotLinked && !result && !evidenceResult ? controller.discardedLink(key) : null;
  const linked = slotLinked ?? discarded?.linked ?? null;
  const pending = controller.linkPending;
  const locked = lockedBy(result, pending) || lockedBy(evidenceResult, false);
  const refs = rule.evidence.slice(0, ISSUE_LIMITS.evidencePerOccurrence).map(({ fileRef, line, fileSha256 }) => ({ fileRef, line, fileSha256 }));
  const withEvidence = draft.evidence !== 'false' && refs.length > 0;
  const issueId = draft.issueId ?? '';
  const link = () => { if (!locked && controller.canLink && issueId) void controller.link(key, { issueId, roundId: round.id, attemptId, ruleResultId: rule.id }, withEvidence ? refs : null); };
  // The candidate list stays outside the form: its «더 보기» and retry buttons must never submit a link.
  if (controller.awaitingLinkProof) return <WriteError result={controller.linkRefusal} />;
  return <div ref={node => { linkRegionRef.current = node; watchLinkRegion(node); }} role="region" aria-label={tx(discussionText.linkSectionTitle)} tabIndex={-1} className="outline-none"><Section title={tx(discussionText.linkSectionTitle)}>
    {controller.linkRefusal ? <WriteError result={controller.linkRefusal} /> : discarded?.reason ? <p role="alert" className="text-sm text-text-danger-label">{tx(discardReasonText(discarded.reason))}</p> : null}
    <CursorFeed<ValidationIssueRow> api={api} name="validationIssues" params={{ projectId: round.projectId }} label={tx(discussionText.linkListLabel)} empty={tx(discussionText.noLinkCandidates)} render={row => <Button type="button" variant={row.id === issueId ? 'secondary' : 'ghost'} size="toolbar" className="h-auto max-w-full justify-start whitespace-normal text-left" aria-pressed={row.id === issueId} disabled={locked} onClick={() => controller.edit(key, 'issueId', row.id)}><span className="grid gap-0.5"><span className="text-sm">{row.title}</span><span className="text-xs text-text-secondary">{tx(discussionText.candidateMeta(row.firstRoundId === round.id, row.occurrenceCount, row.roundCount))}</span></span></Button>} />
    <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-3" onSubmit={e => { e.preventDefault(); link(); }}>
    <div className="flex flex-wrap items-center gap-2">
      {refs.length ? <label htmlFor={`link-evidence-${rule.id}`} className="flex items-center gap-2 text-xs"><Checkbox id={`link-evidence-${rule.id}`} checked={withEvidence} disabled={locked} onCheckedChange={value => controller.edit(key, 'evidence', String(value === true))} />{tx(discussionText.linkWithEvidence(refs.length))}</label> : <p className="text-xs text-text-secondary">{tx(discussionText.linkWithoutEvidence)}</p>}
      <Button type="submit" variant="secondary" size="toolbar" className="ml-auto" disabled={locked || !controller.canLink || !issueId}>{pending ? tx(discussionText.linking) : tx(discussionText.linkRuleResult)}</Button>
    </div>
    <WriteFeedback controller={controller} slotKey={key} />
    <WriteFeedback controller={controller} slotKey={evidenceKey} />
    {linked ? <div role="status" className="flex flex-wrap items-center gap-2 text-xs"><span>{tx(linked.added ? discussionText.linkedAdded : discussionText.linkedExisting)}{linked.count !== null ? tx(discussionText.linkedEvidenceCount(linked.count)) : discarded?.reason ? tx(discussionText.linkedEvidenceSkipped) : ''}</span><Button type="button" variant="link" size="toolbar" onClick={() => onOpenIssue(linked.issueId)}>{tx(discussionText.openItem)}</Button></div> : null}
  </form></Section></div>;
}
