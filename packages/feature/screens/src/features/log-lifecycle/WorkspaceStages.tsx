import { useId, useRef, type MouseEventHandler } from 'react';
import { Button, Stepper, useDetachFocusFallback } from '@ap/ui';
import { useHostIds } from '../../lib/host/host-seam';
import { useHostText, type HostText } from '../../lib/host/host-text';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { GATE_TEXT, REASON_TEXT, STATE_TEXT, type RoundWorkspace, type WriteResult } from './contracts';
import { gateText } from './Gate.messages';
import { projectText, sharedText, workspaceText as text } from './messages';
import { roundText } from './Round.messages';
import { StateBadge, WriteError } from './presentation';
import { WORKSPACE_STAGES, type workspaceStages, type WorkspaceStage } from './workspace-stages';

type Progress = ReturnType<typeof workspaceStages>;
type CountSubject = NonNullable<RoundWorkspace['rounds'][number]['latestCompletedRequiredUncheckedSubject']>;

function executionState(round: Progress['selected']) {
  const state = round?.validation;
  return state === 'queued' || state === 'claimed' ? state : round?.latestAttempt?.outcome ?? state ?? 'none';
}

function stateText(value: string) {
  return (Object.hasOwn(STATE_TEXT, value) ? STATE_TEXT[value] : undefined) ?? STATE_TEXT.none;
}

export function WorkspaceStages({ workspace, progress, selected, upload, onStage, onRequiredResults }: {
  workspace: RoundWorkspace; progress: Progress; selected: WorkspaceStage; upload: boolean; onStage(stage: WorkspaceStage): void;
  onRequiredResults?: (subject: CountSubject) => void;
}) {
  const { tx } = useHostText();
  const { isUuid } = useHostIds();
  const { selected: round, next, completed } = progress;
  const fileCount = round?.roundLogFiles.rows.filter(row => !row.deleted).length ?? 0;
  const verdict = round?.latestCompletedVerdict === undefined && round?.latestAttempt?.outcome === 'succeeded'
    ? round.latestAttempt.verdict : round?.latestCompletedVerdict;
  const count = round?.latestCompletedRequiredUnchecked;
  const subject = round?.latestCompletedRequiredUncheckedSubject;
  const validSubject = subject && typeof subject.requestId === 'string' && isUuid(subject.requestId)
    && typeof subject.attemptId === 'string' && isUuid(subject.attemptId);
  const knownCount = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0;
  const required = tx(knownCount ? roundText.requiredUnchecked(count) : roundText.requiredUncheckedUnavailable);
  const pending = round?.vfSnapshot?.pendingCount;
  const decision = round?.gateDecision;
  const decisionLabel = decision && Object.hasOwn(GATE_TEXT, decision) ? GATE_TEXT[decision] : undefined;
  const gate = round && round.id === progress.open?.id ? workspace.project.gateAvailability : undefined;
  let reviewStatus: HostText = text.noReview;
  if (pending) reviewStatus = text.reviewPending(pending);
  else if (pending === 0) reviewStatus = sharedText.stageDone;
  const gateAvailability = gate && (gate.allowed ? text.gateReady : text.gateBlocked);
  const closedGateStatus = round?.status === 'closed' && !decision ? GATE_TEXT.none : undefined;
  const gateStatus = decisionLabel ?? gateAvailability ?? closedGateStatus;
  const current = round?.status === 'closed' ? null : next;
  const statuses = !upload && round ? {
    logs: tx(fileCount ? text.files(fileCount) : text.noFiles),
    validate: <>{tx(stateText(executionState(round)))}{verdict && <span className="block">{tx(projectText.colVerdict)}: {tx(stateText(verdict))}</span>}
      {knownCount && count > 0 && verdict && validSubject && onRequiredResults ? <button type="button" className="block text-left text-accent-primary underline" onClick={() => onRequiredResults(subject)}>{required}</button>
        : <span className="block">{required}</span>}</>,
    review: tx(reviewStatus),
    gate: gateStatus && tx(gateStatus),
    send: tx(round.resultSent ? text.sent : text.notSent),
  } : null;
  const steps = WORKSPACE_STAGES.map(id => ({
    id,
    label: <><Button type="button" size="toolbar" variant={selected === id ? 'toggle' : 'ghost'}
      aria-pressed={selected === id} className="h-auto justify-start whitespace-normal break-keep text-left" onClick={() => onStage(id)}>{tx(text[id])}</Button>
      {statuses?.[id] && <span data-validation-status={id === 'validate' || undefined} className="block break-keep font-normal text-text-secondary">{statuses[id]}</span>}</>,
  }));
  // Let the existing flex stepper wrap against Main's width. Validation needs room for verdict and count.
  return <div className="min-w-0 [&>ol>li]:basis-24 [&>ol>li:has([data-validation-status])]:basis-40">
    <Stepper steps={steps} current={upload ? 'logs' : current}
      completed={upload ? [] : completed} aria-label={tx(text.title)} completedLabel={tx(sharedText.stageDone)} />
  </div>;
}

export function WorkspaceKickoff({ workspace, allowed, canGate, pending, error, onStart, onRetry, onOpenRound }: {
  workspace: RoundWorkspace; allowed: boolean; canGate: boolean; pending: boolean; error: WriteResult | null;
  onStart: MouseEventHandler<HTMLButtonElement>; onRetry: MouseEventHandler<HTMLButtonElement>;
  onOpenRound(roundId: string): void;
}) {
  const { tx } = useHostText();
  const reasonId = useId();
  const open = workspace.project.openRound;
  const kickoffRegionRef = useRef<HTMLDivElement>(null);
  const watchKickoffRegion = useDetachFocusFallback(() => {
    kickoffRegionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });
  return <div ref={node => { kickoffRegionRef.current = node; watchKickoffRegion(node); }} role="region" aria-label={tx(text.kickoff)} tabIndex={-1} className="grid justify-items-start gap-1 outline-none">
    {open ? <>
      <Button type="button" variant="secondary" onClick={() => onOpenRound(open.id)}>{tx(canGate ? text.openRoundGate(open.seq) : text.openRound(open.seq))}</Button>
      <p className="text-xs text-text-secondary">{tx(canGate ? text.kickoffOpenRound(open.seq) : text.kickoffOpenRoundNoGate(open.seq))}</p>
    </> : <>
      <Button type="button" variant="secondary" disabled={!allowed || pending || error?.outcome === 'unknown'} aria-describedby={reasonId} onClick={onStart}>{tx(text.kickoff)}</Button>
      <p id={reasonId} className="text-xs text-text-secondary">{!allowed && tx(projectText.projectPermission)}</p>
    </>}
    {error && <WriteError result={error} retryDisabled={pending} onRetry={onRetry} />}
  </div>;
}

export function WorkspaceAction({ workspace, progress, onRequest }: {
  workspace: RoundWorkspace; progress: Progress; onRequest(): void;
}) {
  const { tx } = useHostText();
  const reasonId = useId();
  const { action, selected: round } = progress;
  if (action.kind === 'queued' || action.kind === 'running') {
    const attempt = round?.latestAttempt;
    return <div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
      <StateBadge value={executionState(round)} />
      {action.kind === 'queued' ? round?.latestRequestCreatedAt && <FeatureTimestamp at={round.latestRequestCreatedAt} notation="summary" />
        : attempt && <><FeatureTimestamp at={attempt.startedAt} notation="summary" />{attempt.endedAt && <> – <FeatureTimestamp at={attempt.endedAt} notation="summary" /></>}</>}
      <span>{tx(action.kind === 'queued' ? text.queuedHint : text.runningHint)}</span>
    </div>;
  }
  const reason = action.reason;
  const reasons = {
    roundPermission: projectText.roundPermission, reviewPermission: text.reviewPermission,
    gatePermission: REASON_TEXT.permission_denied ?? gateText.availabilityUnknown, projectClosed: text.projectClosed,
  };
  let explanation;
  if (reason === 'gateUnavailable') {
    explanation = workspace.project.gateAvailability?.reasons.map(code => tx((Object.hasOwn(REASON_TEXT, code) ? REASON_TEXT[code] : undefined) ?? gateText.availabilityUnknown)).join(' ') || tx(gateText.availabilityUnknown);
  } else if (reason) explanation = tx(reasons[reason]);
  else if (action.kind === 'restart') explanation = tx(stateText(executionState(round)));
  const request = action.kind === 'validate' || action.kind === 'restart';
  return <>
    {request && <Button type="button" variant="primary" className="justify-self-start" disabled={reason !== null}
      aria-describedby={explanation ? reasonId : undefined} onClick={onRequest}>{tx(action.kind === 'restart' ? text.restart : text.start)}</Button>}
    {explanation && <p id={reasonId} className="text-xs text-text-secondary">{explanation}</p>}
  </>;
}
