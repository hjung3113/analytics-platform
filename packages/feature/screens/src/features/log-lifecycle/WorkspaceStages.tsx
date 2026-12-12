import { useId, type MouseEventHandler, type ReactNode } from 'react';
import { Button, Stepper } from '@ap/ui';
import { useHostText } from '../../lib/host/host-text';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { GATE_TEXT, REASON_TEXT, STATE_TEXT, type RoundWorkspace, type WriteResult } from './contracts';
import { gateText } from './Gate.messages';
import { projectText, sharedText, workspaceText as text } from './messages';
import { WriteError } from './presentation';
import { WORKSPACE_STAGES, workspaceNext, workspaceStages, type WorkspaceStage } from './workspace-stages';

const actionText = {
  materials: text.uploadMaterials, logs: text.uploadLogs, closeRound: text.uploadLogs,
  validate: text.start, queued: STATE_TEXT.queued, running: STATE_TEXT.claimed, restart: text.restart,
  review: text.reviewAction, gate: text.gate, send: text.results,
};
const reasons = {
  roundPermission: projectText.roundPermission, reviewPermission: text.reviewPermission,
  gatePermission: REASON_TEXT.permission_denied ?? gateText.availabilityUnknown, projectClosed: text.projectClosed,
};

export type WorkspaceKickoff = {
  allowed: boolean;
  pending: boolean;
  error: WriteResult | null;
  onStart: MouseEventHandler<HTMLButtonElement>;
  onRetry: MouseEventHandler<HTMLButtonElement>;
  onOpenRound(roundId: string, options?: { gate?: boolean }): void;
};

export function WorkspaceStages({ workspace, rights, selected, onStage, onSelect, kickoff }: {
  workspace: RoundWorkspace;
  rights: Parameters<typeof workspaceNext>[1];
  selected: WorkspaceStage;
  onStage(stage: WorkspaceStage): void;
  onSelect(kind: ReturnType<typeof workspaceNext>['kind']): void;
  kickoff?: WorkspaceKickoff;
}) {
  const { tx } = useHostText();
  const reasonId = useId();
  const kickoffReasonId = useId();
  const { next, completed, logSeq, open } = workspaceStages(workspace);
  const action = workspaceNext(workspace, rights);
  const pending = open?.vfSnapshot?.pendingCount;
  const gate = workspace.project.gateAvailability;
  const gateReasons = gate?.reasons.map(code => tx((Object.hasOwn(REASON_TEXT, code) ? REASON_TEXT[code] : undefined) ?? gateText.availabilityUnknown)).join(' ');
  const gateState = gate?.allowed ? tx(text.gateReady) : tx(text.gateBlocked);
  const gateStatus = gate && <>{gateState}{gateReasons && <> · {gateReasons}</>}</>;
  const attempt = open?.latestAttempt;
  const active = open?.validation === 'queued' || open?.validation === 'claimed' ? open.validation : null;
  const execution = active ?? attempt?.outcome ?? open?.validation ?? 'none';
  const executionText = (Object.hasOwn(STATE_TEXT, execution) ? STATE_TEXT[execution] : undefined) ?? STATE_TEXT.none;
  const queuedSince = open?.latestRequestCreatedAt && <FeatureTimestamp at={open.latestRequestCreatedAt} notation="summary" />;
  const runningSince = attempt && <><FeatureTimestamp at={attempt.startedAt} notation="summary" />{attempt.endedAt && <> – <FeatureTimestamp at={attempt.endedAt} notation="summary" /></>}</>;
  const verdict = open?.latestCompletedVerdict ?? attempt?.verdict;
  const verdictText = verdict && Object.hasOwn(STATE_TEXT, verdict) ? STATE_TEXT[verdict] : null;
  const gateDecision = open?.gateDecision;
  const reviewDecision = gateDecision && Object.hasOwn(GATE_TEXT, gateDecision) ? GATE_TEXT[gateDecision] : null;
  const fileCount = (count: number) => count ? tx(text.files(count)) : tx(text.noFiles);
  const statuses = {
    materials: fileCount(workspace.materials.rows.length),
    logs: fileCount(open?.roundLogFiles.rows.filter(row => !row.deleted).length ?? 0),
    validate: <>
      <span className="flex flex-wrap items-baseline gap-x-1.5">
        <span>{tx(executionText)}</span>
        {active === 'queued' && action.kind !== 'queued' && <span className="whitespace-nowrap">{queuedSince}</span>}
        {active === 'claimed' && action.kind !== 'running' && <span className="whitespace-nowrap">{runningSince}</span>}
      </span>
      {verdictText && <span className="block whitespace-nowrap">{tx(projectText.colVerdict)}: {tx(verdictText)}</span>}
    </>,
    review: pending ? tx(text.reviewPending(pending))
      : (reviewDecision && tx(reviewDecision)) || gateStatus || tx(text.noReview),
    send: tx(open?.resultSent ? text.sent : text.notSent),
  };
  const steps = WORKSPACE_STAGES.map(id => {
    const label = id === 'logs' ? text.logs(logSeq) : id === 'materials' ? projectText.materials : text[id];
    return { id, label: <><Button type="button" size="toolbar" variant={selected === id ? 'toggle' : 'ghost'}
      aria-pressed={selected === id} className="h-auto justify-start whitespace-normal break-keep text-left" onClick={() => onStage(id)}>{tx(label)}</Button><span className="block font-normal text-text-secondary">{statuses[id]}</span></> };
  });
  const label = action.kind === 'review' && pending
    ? tx(text.reviewCount(pending))
    : tx(actionText[action.kind]);
  let reason: ReactNode = null;
  switch (action.reason) {
    case 'queued':
      reason = queuedSince;
      break;
    case 'running':
      reason = runningSince;
      break;
    case 'gateUnavailable': reason = gateReasons || tx(gateText.availabilityUnknown); break;
    case null:
      if (action.kind === 'closeRound') reason = tx(projectText.closeForLogs);
      break;
    default: reason = tx(reasons[action.reason]);
  }
  const openRound = workspace.project.openRound;
  const showKickoff = kickoff && workspace.project.stage === 'registered';
  const kickoffDisabled = !kickoff?.allowed || kickoff.pending || kickoff.error?.outcome === 'unknown';
  return <section className="grid min-w-0 gap-3 rounded-md border border-border-subtle bg-surface-card p-4">
    <Stepper steps={steps} current={next} completed={completed} aria-label={tx(text.title)} completedLabel={tx(sharedText.stageDone)} />
    <div className="flex flex-wrap items-start gap-4">
      {showKickoff && <div className="grid justify-items-start gap-1">
        <span className="text-xs text-text-secondary">{tx(sharedText.stage)}</span>
        {openRound ? <>
          <Button type="button" variant="secondary" onClick={() => kickoff.onOpenRound(openRound.id, { gate: rights.canGate })}>{tx(rights.canGate ? text.openRoundGate(openRound.seq) : text.openRound(openRound.seq))}</Button>
          <p className="min-h-5 text-xs text-text-secondary">{tx(rights.canGate ? text.kickoffOpenRound(openRound.seq) : text.kickoffOpenRoundNoGate(openRound.seq))}</p>
        </> : <>
          <Button type="button" variant="secondary" disabled={kickoffDisabled} aria-describedby={kickoffReasonId} onClick={kickoff.onStart}>{tx(text.kickoff)}</Button>
          <p id={kickoffReasonId} className="min-h-5 text-xs text-text-secondary">{!kickoff.allowed ? tx(projectText.projectPermission) : null}</p>
        </>}
        {kickoff.error && <WriteError result={kickoff.error} retryDisabled={kickoff.pending} onRetry={kickoff.onRetry} />}
      </div>}
      <div className="grid justify-items-start gap-1">
        <span className="text-xs text-text-secondary">{tx(text.next)}</span>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="primary" disabled={action.reason !== null} aria-describedby={reasonId} onClick={() => onSelect(action.kind)}>{label}</Button>
          {action.kind === 'logs' && !completed.includes('materials') && <Button type="button" variant="secondary" disabled={!rights.canRound} aria-describedby={!rights.canRound ? reasonId : undefined} onClick={() => onSelect('materials')}>{tx(text.uploadMaterials)}</Button>}
        </div>
        <p id={reasonId} className="min-h-5 text-xs text-text-secondary">{reason}</p>
      </div>
    </div>
  </section>;
}
