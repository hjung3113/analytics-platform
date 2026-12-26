import { useHostIds, useHostUnsavedGuard } from '../../lib/host/host-seam';
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FeatureTimestamp, useFeatureTime } from '../../components/FeatureTimestamp';
import { ChevronDown } from 'lucide-react';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, DecisionReasonField, FieldList, FieldRow, FormField, Input, Label, RadioGroup, RadioGroupItem, Textarea, personFallbackLabel, requiredDecisionReasonError, useDetachFocusFallback, useImeEnterGuard, useValidatedSubmit, type ValidationErrors } from '@ap/ui';
import { GATE_TEXT, ISSUE_READ_FOLLOWS, REASON_TEXT, STATE_TEXT, type Action, type Attempt, type CursorPage, type Page, type ProtectedPresentation, type ValidationIssueRow, type ReadState, type RequestDetail, type RuleResult, type RoundDetail, type ScreenProps, type WriteResult } from './contracts';
import { Disclosure, GateBadge, HeldRegion, ReadView, writeFailure, WriteError } from './presentation';
import { decisiveReference, type OwnedRequestRead } from './RoundExecution';
import { formText, projectText, sharedText } from './messages';
import { CopyEvidenceButton } from './CopyEvidenceButton';
import { gateText } from './Gate.messages';
import { roundText } from './Round.messages';
import { evaluateSubject, proveRead, requireRight, type SubjectHandle } from './readAdmission';
import { useWriteAction, WriteActionSlot } from './WriteActionSlot';
import type { useSubject } from './protectedSubject';
import { useWriteAdmission } from './useWriteAdmission';
import { useHostText, type HostText } from '../../lib/host/host-text';

const NO_ACTOR_NAMES: ReadonlyMap<string, string> = new Map();
const noActorNames = () => NO_ACTOR_NAMES;
const withoutActorLabels = (_ids: readonly string[]) => () => undefined;
const GATE_DECISIONS = ['approved', 'rejected', 'exception'] as const;
type GateFields = { reason: string; riskActor: string; scope: string };
/** Submit-time errors of the Gate decision form (#2574): the reason always, the exception fields for an exception. */
function validateGate(decision: GateDraft['decision'], values: GateFields): ValidationErrors<GateFields> {
  const errors: ValidationErrors<GateFields> = {};
  if (requiredDecisionReasonError(values.reason)) errors.reason = 'decisionReasonRequired';
  if (decision === 'exception') {
    if (!values.riskActor.trim()) errors.riskActor = 'riskActorRequired';
    if (!values.scope.trim()) errors.scope = 'scopeRequired';
  }
  return errors;
}

export type GateDraft = { decision: 'approved' | 'rejected' | 'exception' | ''; reason: string; riskActor: string; scope: string; until: string; result: WriteResult | null };
export function emptyGateDraft(actorId: string): GateDraft { return { decision: '', reason: '', riskActor: actorId, scope: '', until: '', result: null }; }
type GateProps = Pick<ScreenProps, 'api' | 'ui' | 'actorId'> & { round: RoundDetail; completedAt?: number | null; selectedAttempt?: Pick<Attempt, 'id' | 'attemptNo'>; vfSummary?: ReactNode; readOnly?: boolean;
  sharedBasis?: OwnedRequestRead | undefined;
  basisSurface?: { ui: Pick<ProtectedPresentation, 'region'>; subject: SubjectHandle<RoundDetail> };
  openRule?(requestId: string, attemptId: string, ruleId: string): void;
  openIssue?(issueId: string): void;
  openResults?(): void;
};
export function gatePermissionWithdrawn(reasons: readonly string[] | undefined) {
  return reasons?.some(reason => reason === 'permission_denied' || reason === 'session_required') === true;
}
type GateRound = Pick<RoundDetail, 'id' | 'projectId' | 'status'> & { gateAvailability?: Pick<RoundDetail['gateAvailability'], 'reasons'> | undefined };

export function gateSubject<T extends GateRound>(identity: string, { canGate, roundId, projectId, round, project, requireOpenRound }: {
  canGate: boolean | undefined;
  roundId: string;
  projectId: string;
  round: ReadState<T>;
  project: ReadState<{ id: string }>;
  requireOpenRound: boolean;
}, ...required: readonly ReturnType<typeof requireRight>[]) {
  return evaluateSubject(identity, proveRead(round, value =>
    value?.id === roundId && value.projectId === projectId && !gatePermissionWithdrawn(value.gateAvailability?.reasons)
    && (!requireOpenRound || value.status === 'open') ? value : null),
  proveRead(project, value => value?.id === projectId ? value : null), requireRight(canGate === true), ...required);
}

type GateBinding = ReturnType<typeof useSubject<RoundDetail>>;
const LinkedGateAdmitted = createContext(true);
/** A Gate opened from a result keeps its draft for the address's request and attempt only. */
const LINKED_GATE_GUARD = { leaves: { pageKeys: ['round', 'request', 'attempt'] } };

function useGateController(action: Action | null, actorId: string, generation: number, canSubmit: boolean, owner?: ReturnType<typeof useWriteAdmission>, gate?: GateBinding, canInteract?: () => boolean, guard?: typeof LINKED_GATE_GUARD) {
  const [stored, setStored] = useState(() => ({ generation, draft: emptyGateDraft(actorId) }));
  const current = stored.generation === generation ? stored : { generation, draft: emptyGateDraft(actorId) };
  if (current !== stored) setStored(current);
  const { draft } = current;
  // The Round keeps the draft across its views, so only leaving the Round drops it, or what `guard` names.
  // Another decision hides the exception's own fields and sends none of them.
  const unsent = draft.reason.trim() !== ''
    || draft.decision === 'exception' && (draft.scope.trim() !== '' || draft.until !== '' || draft.riskActor !== actorId);
  useHostUnsavedGuard(unsent, guard);
  const update = (patch: Partial<GateDraft>) => {
    if (owner && !owner.isCurrent() || gate && !gate.isCurrent()) return;
    owner?.acknowledge();
    setStored(previous => previous.generation === generation
      ? { generation, draft: { ...previous.draft, ...patch } }
      : previous);
  };
  const receive = (result: WriteResult) => {
    if (gate && !gate.isCurrent()) return;
    if (owner && result.outcome === 'forbidden') owner.refuse(result);
    else update({ result, ...(result.outcome === 'ok' ? { ...emptyGateDraft(actorId), decision: draft.decision, result } : {}) });
  };
  const fail = (cause: unknown) => { const failure = writeFailure(cause); if (failure) update({ result: failure }); };
  const canDispatch = () => (!canInteract || canInteract()) && (!owner || owner.nextStep() === 'send') && (!gate || gate.canSend());
  async function submit(round: RoundDetail) {
    const { decision, reason, riskActor, scope, until } = draft;
    if (!canSubmit || !canDispatch() || !action || action.pending || draft.result?.outcome === 'unknown' || draft.result?.outcome === 'error' || !decision) return;
    const execute = (live: RoundDetail) => {
      const available = live.gateAvailability;
      if (!available.decisions[decision]?.allowed) return;
      return action.run({ roundId: live.id, targetStage: available.targetStage, decision, reason: reason.trim(),
        ...(decision === 'exception' ? { exception: { riskAcceptedBy: riskActor, scope: scope.trim(), ...(until ? { until } : {}) } } : {}) },
      { expectedVersion: available.projectVersion });
    };
    try {
      let running: Promise<WriteResult> | undefined;
      if (gate) gate.send(live => { running = execute(live); });
      else running = execute(round);
      if (running) receive(await running);
    } catch (cause) { fail(cause); }
  }
  async function retry() {
    if (!canDispatch() || !action || action.pending) return;
    try { const next = await draft.result?.retry?.(); if (next) receive(next); } catch (cause) { fail(cause); }
  }
  const edit = (patch: Partial<GateDraft>) => {
    if (!canInteract || canDispatch()) update(patch);
  };
  return { draft, unsent, update: edit, defaultRiskActor: actorId, pending: action?.pending ?? false, canSubmit, canDispatch, submit, retry, refusal: owner?.refusal ?? null, awaitingProof: owner?.awaitingProof ?? false };
}
export type GateController = ReturnType<typeof useGateController>;

/** Only the action leaf is keyed. A lost generation clears the draft and ends its Kernel delivery. */
export function RoundGateOwner({ api, actorId, proof, gate, linkedPresentation, enabled = true, children }: Pick<GateProps, 'api' | 'actorId'> & {
  proof: ReadState<RoundDetail>; gate: GateBinding; linkedPresentation?: boolean; enabled?: boolean; children(controller: GateController): ReactNode;
}) {
  const owner = useWriteAdmission(gate.subject, proof);
  const active = enabled && owner.active;
  const { action, onAction } = useWriteAction(owner.generation, active);
  const presented = useRef(false);
  useLayoutEffect(() => {
    presented.current = linkedPresentation === true;
    return () => { presented.current = false; };
  }, [linkedPresentation]);
  const canInteract = linkedPresentation === undefined ? undefined : () => presented.current;
  const controller = useGateController(action, actorId, owner.generation, owner.canSubmit, owner, gate, canInteract,
    linkedPresentation === undefined ? undefined : LINKED_GATE_GUARD);
  return <>{active && <WriteActionSlot key={owner.generation} api={api} name="gateDecide" onAction={onAction} />}
    <LinkedGateAdmitted.Provider value={linkedPresentation !== true || gate.subject.isHeld}>{children(controller)}</LinkedGateAdmitted.Provider>
  </>;
}

const GATE_DIGEST_PREVIEW_LENGTH = 12;
type GateBasisAttempt = { attemptId: string; requestId?: string | undefined; attemptNo?: number | undefined; verdict?: string | null | undefined; ruleSetRevision?: string | null | undefined; endedAt?: string | null | undefined };
type GateBasisSummary = { attempts: GateBasisAttempt[]; decisiveAttemptId: string | null | undefined; decisiveAttempt: GateBasisAttempt | null; specPinRevision: string | null | undefined; sampleManifestDigest: string | undefined; evidenceLinkCount: number | undefined };
function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function readBasisAttempt(value: unknown): GateBasisAttempt | null {
  const attempt = recordOf(value);
  if (!attempt || typeof attempt.attemptId !== 'string' || !attempt.attemptId.trim()) return null;
  const requestId = typeof attempt.requestId === 'string' && attempt.requestId.trim() ? attempt.requestId : undefined;
  const attemptNo = typeof attempt.attemptNo === 'number' && Number.isSafeInteger(attempt.attemptNo) && attempt.attemptNo > 0 ? attempt.attemptNo : undefined;
  const verdict = typeof attempt.verdict === 'string' || attempt.verdict === null ? attempt.verdict : undefined;
  let ruleSetRevision: string | null | undefined = undefined;
  if (typeof attempt.ruleSetRevision === 'string' && attempt.ruleSetRevision.trim()) ruleSetRevision = attempt.ruleSetRevision;
  else if (attempt.ruleSetRevision === null) ruleSetRevision = null;
  const endedAt = typeof attempt.endedAt === 'string' || attempt.endedAt === null ? attempt.endedAt : undefined;
  return {
    attemptId: attempt.attemptId,
    requestId,
    attemptNo,
    verdict,
    ruleSetRevision,
    endedAt,
  };
}
function readGateBasis(value: unknown, reference: ReturnType<typeof decisiveReference>): GateBasisSummary | null {
  const basis = recordOf(value);
  if (!basis || !Array.isArray(basis.attempts)) return null;
  const attempts = basis.attempts.map(readBasisAttempt);
  if (attempts.some(attempt => attempt === null)) return null;
  const parsedAttempts = attempts as GateBasisAttempt[];
  let decisiveAttemptId: string | null | undefined = undefined;
  if (typeof basis.decisiveAttemptId === 'string') decisiveAttemptId = basis.decisiveAttemptId;
  else if (basis.decisiveAttemptId === null) decisiveAttemptId = null;
  const decisiveAttempt = reference
    ? parsedAttempts.find(attempt => attempt.attemptId === reference.attemptId && attempt.requestId === reference.requestId) ?? null
    : null;
  let specPinRevision: string | null | undefined = undefined;
  if (Object.prototype.hasOwnProperty.call(basis, 'specPin')) {
    if (basis.specPin === null) specPinRevision = null;
    else {
      const specPin = recordOf(basis.specPin);
      if (typeof specPin?.revisionId === 'string' && specPin.revisionId.trim()) specPinRevision = specPin.revisionId;
      else if (specPin?.revisionId === null) specPinRevision = null;
    }
  }
  const sampleManifestDigest = typeof basis.sampleManifestDigest === 'string' && basis.sampleManifestDigest.trim() ? basis.sampleManifestDigest : undefined;
  const evidenceLinks = Array.isArray(basis.evidenceLinks) ? basis.evidenceLinks : null;
  let evidenceLinkCount: number | undefined;
  if (evidenceLinks && evidenceLinks.every(value => {
    const link = recordOf(value);
    return !!link && typeof link.attachmentId === 'string' && !!link.attachmentId.trim() && typeof link.linkedAt === 'string' && !!link.linkedAt.trim();
  })) evidenceLinkCount = evidenceLinks.length;
  return {
    attempts: parsedAttempts,
    decisiveAttemptId,
    decisiveAttempt,
    specPinRevision,
    sampleManifestDigest,
    evidenceLinkCount,
  };
}
function countValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function sparseCountValue(counts: Record<string, unknown> | null, key: string): number | undefined {
  if (!counts) return undefined;
  return Object.prototype.hasOwnProperty.call(counts, key) ? countValue(counts[key]) : 0;
}
function countSummary(tx: (t: HostText) => string, label: string, count: number | undefined): string {
  if (count === undefined) return `${label} ${tx(gateText.unavailable)}`;
  return tx(gateText.countItem(label, count));
}
function gateResultSummary(tx: (t: HostText) => string, decisive: Attempt | undefined, failureCount: number | undefined, uncheckedCount: number | undefined, ruleCount: number | undefined): string {
  if (!decisive) return tx(gateText.unavailable);
  const rules = ruleCount === undefined ? tx(gateText.totalRulesUnavailable) : tx(gateText.totalRules(ruleCount));
  return `${countSummary(tx, tx(gateText.fail), failureCount)} · ${countSummary(tx, tx(gateText.unchecked), uncheckedCount)} / ${rules}`;
}
function digestPreview(tx: (t: HostText) => string, value: string | undefined): string {
  return value ? `${value.slice(0, GATE_DIGEST_PREVIEW_LENGTH)}…` : tx(gateText.unavailable);
}
function basisAttemptSummary(tx: (t: HostText) => string, basis: GateBasisSummary | null, summaryTime: (at: string) => string, selectedAttempt?: Pick<Attempt, 'id' | 'attemptNo'>): string {
  if (!basis || basis.decisiveAttemptId === undefined) return tx(gateText.unavailable);
  if (basis.decisiveAttemptId === null) return tx(sharedText.noCompletedAttempt);
  const attempt = basis.decisiveAttempt;
  if (!attempt) return tx(gateText.unavailable);
  const attemptNumber = attempt.attemptNo === undefined ? tx(gateText.unavailable) : `#${attempt.attemptNo}`;
  const selectedAttemptNote = selectedAttempt && selectedAttempt.id !== attempt.attemptId ? tx(gateText.differsFromSelected(selectedAttempt.attemptNo)) : '';
  const verdictText = typeof attempt.verdict === 'string' ? STATE_TEXT[attempt.verdict] : undefined;
  const verdict = verdictText ? tx(verdictText) : tx(gateText.unavailable);
  const endedAt = typeof attempt.endedAt === 'string' && Number.isFinite(Date.parse(attempt.endedAt)) ? summaryTime(attempt.endedAt) : tx(gateText.unavailable);
  return tx(gateText.completedAttemptSummary(attemptNumber, selectedAttemptNote, verdict, endedAt));
}
function ruleRevisionSummary(tx: (t: HostText) => string, attempt: GateBasisAttempt | null | undefined): string {
  if (!attempt) return tx(gateText.unavailable);
  if (attempt.ruleSetRevision === null) return tx(gateText.noRuleVersion);
  return attempt.ruleSetRevision ?? tx(gateText.unavailable);
}
function specPinSummary(tx: (t: HostText) => string, basis: GateBasisSummary | null): string {
  if (!basis || basis.specPinRevision === undefined) return tx(gateText.unavailable);
  return basis.specPinRevision ?? tx(gateText.unpinned);
}
function BasisJson({ basis }: { basis: unknown }) {
  const { tx } = useHostText();
  const text = JSON.stringify(basis, null, 2);
  return <div className="grid min-w-0 gap-2">
    <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all text-xs">{text ?? tx(gateText.unavailable)}</pre>
    {text !== undefined && <CopyEvidenceButton key={text} text={text} label={tx(gateText.copyBasis)} />}
  </div>;
}

// Standalone hosts retain the same entry; the workbench always supplies its Round-owned controller.
export function GatePanel(props: GateProps & { controller?: GateController }) {
  return props.controller ? <GatePanelView {...props} controller={props.controller} /> : <StandaloneGatePanel {...props} />;
}
function StandaloneGatePanel(props: GateProps) {
  const controller = useGateController(props.api.useAction('gateDecide'), props.actorId, 0, true);
  return <GatePanelView {...props} controller={controller} />;
}
function GatePanelView({ api, ui, round, completedAt, selectedAttempt, vfSummary, sharedBasis, basisSurface, controller, readOnly, openRule, openIssue, openResults }: GateProps & { controller: GateController }) {
  const linkedAdmitted = useContext(LinkedGateAdmitted);
  const { shortUuidsIn } = useHostIds();
  const { tx } = useHostText();
  const ime = useImeEnterGuard();
  const format = useFeatureTime();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [rawBasisOpen, setRawBasisOpen] = useState(false);
  const rawBasisId = useId();
  const panelRegionRef = useRef<HTMLElement>(null);
  const watchPanelRegion = useDetachFocusFallback(() => {
    panelRegionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });
  const available = round.gateAvailability;
  const orderedGateDecisions = [...round.gateDecisions].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const latestGateDecision = orderedGateDecisions.at(-1);
  const { draft: { decision, reason, riskActor, scope, until, result }, update, pending, canSubmit, canDispatch, submit, retry, refusal, awaitingProof } = controller;
  const showBasis = basisSurface?.subject.isHeld !== false;
  const riskActorIds = showBasis ? [
    ...round.gateDecisions.flatMap(({ exception }) => exception ? [exception.riskAcceptedBy] : []),
    ...(confirmOpen && decision === 'exception' ? [riskActor] : []),
  ] : [];
  const useActorLabelsHook = api.useActorLabels ?? withoutActorLabels;
  const useActorNames = api.useActorNames ?? noActorNames;
  const actorLabelFromHost = useActorLabelsHook(api.useActorLabels ? riskActorIds : []);
  const actorNames = useActorNames(api.useActorLabels ? [] : riskActorIds);
  const resolveRiskActor = (id: string) =>
    personFallbackLabel({
      id,
      displayName: api.useActorLabels ? actorLabelFromHost(id) : actorNames.get(id),
      unavailableText: tx(sharedText.unknownName),
    });
  const reference = decisiveReference(round);
  const basis = readGateBasis(available.basis, reference);
  const basisAttempt = basis?.decisiveAttempt ?? null;
  const hasReference = reference !== null;
  const shared = sharedBasis && sharedBasis.requestId === reference?.requestId ? sharedBasis.read : null;
  const fallback = api.useRead<RequestDetail>('requestDetail', { requestId: reference?.requestId ?? '' }, hasReference && !shared);
  const request = shared ?? fallback;
  let decisive: Attempt | undefined;
  if (reference && basisAttempt && basisAttempt.requestId === reference.requestId && basisAttempt.attemptId === reference.attemptId && request.data && request.data.id === reference.requestId && request.data.roundId === round.id && Array.isArray(request.data.attempts)) {
    decisive = request.data.attempts.find(attempt => attempt.id === basisAttempt.attemptId);
  }
  const failing = api.useRead<Page<RuleResult>>('ruleResults', { attemptId: reference?.attemptId ?? '', results: ['FAIL'], page: 0, pageSize: 25 }, hasReference);
  const issues = api.useRead<CursorPage<ValidationIssueRow>>('validationIssues', { roundId: round.id, limit: 10 }, true, undefined, ISSUE_READ_FOLLOWS);
  const selected = showBasis && decision ? available.decisions[decision] : undefined;
  const reasons = [...new Set([...available.reasons, ...(selected?.reasons ?? [])])];
  const locked = pending || result?.outcome === 'unknown' || result?.outcome === 'error';
  const { errors, handleSubmit, clearError } = useValidatedSubmit<GateFields>({
    validate: values => validateGate(decision, values),
    onValid: () => { if (canSubmit && canDispatch() && !locked && selected?.allowed) setConfirmOpen(true); },
  });
  // Only the decision choice still disables the submit; it names why (a radio choice has no field error to focus).
  let submitBlockedReason: string | undefined;
  if (!readOnly && showBasis && !selected?.allowed) submitBlockedReason = GATE_DECISIONS.some(d => available.decisions[d].allowed) ? tx(formText.decisionRequired) : tx(formText.noDecisionAllowed);
  const errorText = (code: string | undefined) => (code === 'decisionReasonRequired' ? tx(gateText.decisionReasonRequired) : code === 'riskActorRequired' || code === 'scopeRequired' ? tx(formText[code]) : code);
  const selectedDecisionText = decision ? GATE_TEXT[decision] : undefined;
  const counts = recordOf(decisive?.counts);
  const failureCount = sparseCountValue(counts, 'FAIL');
  const uncheckedCount = sparseCountValue(counts, 'NOT_CHECKED');
  const ruleCount = countValue(decisive?.ruleCount);
  const requiredCount = countValue(decisive?.requiredUnchecked);
  const resultSummary = gateResultSummary(tx, decisive, failureCount, uncheckedCount, ruleCount);
  const requiredSummary = requiredCount === undefined ? tx(gateText.unavailable) : tx(roundText.requiredUnchecked(requiredCount));
  const ruleRevision = ruleRevisionSummary(tx, basisAttempt);
  const specPin = specPinSummary(tx, basis);
  const unavailableReferenceMessage = basis?.decisiveAttemptId === null
    ? tx(gateText.noBasisAttempt)
    : tx(gateText.basisAttemptError);
  const basisLabel = tx(projectText.roundAction(round.seq, gateText.serverBasis));
  const basisBody = <>
    <div className="flex items-center justify-between gap-2"><GateBadge decision={latestGateDecision?.decision} /><span className="text-xs text-text-muted">{tx(gateText.humanApproval)}</span></div>
    {reasons.length > 0 ? <div className="grid gap-2">{ui.trust(reasons, completedAt)}{reasons.map(r => <p key={r} className="text-xs text-text-secondary">{tx(REASON_TEXT[r] ?? gateText.availabilityUnknown)}</p>)}</div> : null}
    <section aria-label={basisLabel} className="grid gap-2 text-xs">
      <h3 className="font-semibold">{basisLabel}</h3>
      <div className="grid min-w-0 gap-1">
        <FieldList layout="inline" className="min-w-0"><FieldRow label={tx(gateText.basisAttempt)}>{basisAttemptSummary(tx, basis, format.summary, selectedAttempt)}</FieldRow></FieldList>
        <FieldList layout="inline" className="min-w-0"><FieldRow label={tx(gateText.validationResults)}>{resultSummary}</FieldRow><FieldRow label={tx(gateText.requiredVerdict)}>{requiredSummary}</FieldRow></FieldList>
        <FieldList layout="inline" className="min-w-0"><FieldRow label={tx(gateText.rules)}><span title={basisAttempt?.ruleSetRevision ?? undefined}>{shortUuidsIn(ruleRevision)}</span></FieldRow><FieldRow label={tx(gateText.spec)}><span title={basis?.specPinRevision ?? undefined}>{shortUuidsIn(specPin)}</span></FieldRow><FieldRow label={tx(gateText.samples)} mono>{digestPreview(tx, basis?.sampleManifestDigest)}</FieldRow><FieldRow label={tx(gateText.evidenceLinks)}>{basis?.evidenceLinkCount === undefined ? tx(gateText.unavailable) : tx(gateText.linkCount(basis.evidenceLinkCount))}</FieldRow><FieldRow label={tx(gateText.attempts)}>{basis ? tx(gateText.linkCount(basis.attempts.length)) : tx(gateText.unavailable)}</FieldRow></FieldList>
      </div>
      {reference ? <ReadView query={request}>{detail => {
        const hasAttempt = Array.isArray(detail.attempts) && detail.attempts.some(attempt => attempt.id === reference.attemptId);
        if (detail.id === reference.requestId && detail.roundId === round.id && hasAttempt) return null;
        return <p>{tx(gateText.basisAttemptError)}</p>;
      }}</ReadView> : <p>{unavailableReferenceMessage}</p>}
      {decisive ? <ReadView query={failing}>{data => <><p>{data.rows.length ? data.rows.map((rule, index) => <span key={rule.id}>{index > 0 ? ' · ' : ''}<span title={rule.ruleId}>{openRule && reference ? <Button type="button" variant="link" size="toolbar" onClick={() => openRule(reference.requestId, reference.attemptId, rule.id)}>{shortUuidsIn(rule.ruleId)}</Button> : shortUuidsIn(rule.ruleId)}</span></span>) : failureCount === 0 ? tx(gateText.noFailingRules) : tx(gateText.unavailable)}</p>{data.total > data.rows.length ? <p>{tx(gateText.failingShown(data.total, data.rows.length))}</p> : null}</>}</ReadView> : null}
      <p>{tx(gateText.issuesNote)}</p>
      {vfSummary}
      {issues.status === 'done' && issues.data?.rows.length ? <><p className="text-text-secondary">{tx(gateText.recentIssues(issues.data.nextCursor ? issues.data.rows.length : null))}</p>{issues.data.rows.map(row => <p key={row.id}>{openIssue ? <Button type="button" variant="link" size="toolbar" onClick={() => openIssue(row.id)}>{row.title}</Button> : row.title}</p>)}</> : null}
      {openResults && <Button type="button" variant="link" size="toolbar" className="justify-self-start" onClick={openResults}>{tx(roundText.tabVerify)}</Button>}
      <Button type="button" variant="secondary" size="toolbar" className="min-w-0 max-w-full justify-between" aria-expanded={rawBasisOpen} aria-controls={rawBasisId} onClick={() => setRawBasisOpen(open => !open)}>
        <span>{tx(gateText.rawBasisJson)}</span><ChevronDown aria-hidden className={`size-4 transition-transform${rawBasisOpen ? ' rotate-180' : ''}`} />
      </Button>
      <div id={rawBasisId} hidden={!rawBasisOpen} className="min-w-0"><BasisJson basis={available.basis} /></div>
    </section>
  </>;
  const region = (content: ReactNode, key: string) => basisSurface
    ? <HeldRegion ui={basisSurface.ui} subject={basisSurface.subject} outcome={null} announce={false}>{() => <div className="grid gap-4" key={key}>{content}</div>}</HeldRegion> : content;
  return <section ref={node => { panelRegionRef.current = node; watchPanelRegion(node); }} tabIndex={-1} aria-label={tx(gateText.gateDecision)} className="grid min-w-0 grid-cols-1 gap-4 break-keep outline-none">
    {region(basisBody, 'basis')}
    {refusal && <WriteError result={refusal} />}
    {!readOnly && !awaitingProof && <><form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid gap-3" onSubmit={handleSubmit({ reason, riskActor, scope })}>
      <fieldset disabled={locked || !showBasis}><legend className="mb-2 text-sm">{tx(gateText.decision)}</legend><RadioGroup aria-label={tx(gateText.decision)} value={!showBasis || selected?.allowed ? decision : ''} onValueChange={v => { update({ decision: v as typeof decision, result: null }); clearError('riskActor'); clearError('scope'); }} orientation="horizontal">
        {GATE_DECISIONS.map(d => { const label = GATE_TEXT[d]; return <label key={d} className="flex items-center gap-2 text-sm"><RadioGroupItem value={d} disabled={!showBasis || !available.decisions[d].allowed} />{label ? tx(label) : d}</label>; })}
      </RadioGroup></fieldset>
      <DecisionReasonField
        kind="judgment"
        id={`gate-reason-${round.id}`}
        value={reason}
        error={errorText(errors.reason)}
        disabled={locked}
        maxLength={2000}
        messages={{ reasonLabel: tx(gateText.reasonOneLine), requiredMark: tx(sharedText.requiredMark) }}
        onChange={value => {
          update({ reason: value });
          clearError('reason');
        }}
      />
      {decision === 'exception' ? <><FormField id="gate-risk" label={tx(gateText.riskAccepter)} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={errorText(errors.riskActor)}>{control => <Input {...control} inputSize="toolbar" value={showBasis || riskActor !== controller.defaultRiskActor ? riskActor : ''} onChange={e => { update({ riskActor: e.target.value }); clearError('riskActor'); }} disabled={locked} />}</FormField><FormField id="gate-scope" label={tx(gateText.exceptionScope)} required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={errorText(errors.scope)}>{control => <Textarea {...control} value={scope} onChange={e => { update({ scope: e.target.value }); clearError('scope'); }} disabled={locked} />}</FormField><Label htmlFor="gate-until">{tx(gateText.exceptionUntil)}</Label><Input inputSize="toolbar" id="gate-until" type="date" value={until} onChange={e => update({ until: e.target.value })} disabled={locked} /></> : null}
      <WriteError result={result} retryDisabled={pending || !canSubmit} onRetry={() => { void retry(); }} />
      <Button type="submit" variant="primary" size="toolbar" className="w-full" disabled={!canSubmit || locked || !selected?.allowed} disabledReason={locked ? undefined : submitBlockedReason}>{pending ? tx(gateText.recording) : tx(gateText.recordDecision)}</Button>
      {result?.outcome === 'ok' ? <p role="status" className="text-xs">{tx(gateText.recorded)}</p> : null}<p className="text-xs text-text-muted">{tx(gateText.verdictKept)}</p>
    </form>
    <AlertDialog open={linkedAdmitted && confirmOpen} onOpenChange={open => { if (!locked && (!open || canDispatch())) setConfirmOpen(open); }}><AlertDialogContent onEscapeKeyDown={event => { if (locked) event.preventDefault(); }}><AlertDialogHeader className="space-y-2"><AlertDialogTitle>{tx(gateText.recordDecision)}</AlertDialogTitle><AlertDialogDescription className="grid break-keep">
      <span>{selectedDecisionText ? tx(selectedDecisionText) : ''}</span><span className="line-clamp-1 break-all" title={reason}>{reason}</span>
      {decision === 'exception' && showBasis ? <span className="[overflow-wrap:anywhere]" title={riskActor}>{tx(gateText.exceptionConfirm(scope, resolveRiskActor(riskActor)))}</span> : null}
      <span>{tx(gateText.immutableWarning)}</span>
    </AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={locked}>{tx(gateText.cancel)}</AlertDialogCancel><Button disabled={!canSubmit || locked || !selected?.allowed} onClick={() => { if (canDispatch()) { setConfirmOpen(false); void submit(round); } }}>{tx(gateText.record)}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog></>}
    {region(<><h3 className="text-sm font-semibold">{tx(gateText.historyTitle)}</h3>
    {orderedGateDecisions.length === 0 ? <p className="text-xs text-text-muted">{tx(gateText.noDecisions)}</p> : orderedGateDecisions.map(d => <div key={d.id} className="grid gap-2 border-t border-border-subtle pt-3 text-xs"><GateBadge decision={d.decision} /><p>{personFallbackLabel({ id: d.decidedBy.id, displayName: d.decidedBy.displayName, unavailableText: tx(sharedText.unknownName) })} · <FeatureTimestamp at={d.at} notation="feed" />{d.selfApproved ? tx(gateText.selfApproved) : ''}</p><p>{d.reason}</p>{d.exception ? <p className="[overflow-wrap:anywhere]" title={d.exception.riskAcceptedBy}>{tx(gateText.exceptionHistory(d.exception.scope, resolveRiskActor(d.exception.riskAcceptedBy), d.exception.until))}</p> : null}<Disclosure label={tx(projectText.roundAction(round.seq, gateText.basisAtDecision))}><BasisJson basis={d.basis} /></Disclosure></div>)}</>, 'history')}
  </section>;
}
