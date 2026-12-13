import type { RoundWorkspace } from './contracts';

export const WORKSPACE_STAGES = ['logs', 'validate', 'review', 'gate', 'send'] as const;
export type WorkspaceStage = typeof WORKSPACE_STAGES[number];

export function isWorkspaceStage(value: string): value is WorkspaceStage {
  return WORKSPACE_STAGES.some(stage => stage === value);
}

export function hasPendingWorkspaceReview(round: RoundWorkspace['rounds'][number]) {
  return (round.vfSnapshot?.pendingCount ?? 0) !== 0;
}

export function workspaceStages(workspace: RoundWorkspace, selection?: string, rights = { canRound: true, canGate: true, canReview: true }) {
  const { project, rounds } = workspace;
  const open = rounds.find(round => round.id === project.openRound?.id && round.status === 'open');
  const selected = rounds.find(round => round.id === selection) ?? open ?? rounds[0];
  const done: Record<WorkspaceStage, boolean> = {
    logs: selected?.roundLogFiles.rows.some(row => !row.deleted) === true,
    validate: selected?.latestAttempt?.outcome === 'succeeded',
    review: !!selected?.vfSnapshot && !hasPendingWorkspaceReview(selected),
    gate: !!selected?.gateDecision,
    send: !!selected?.resultSent,
  };
  const action = nextAction(workspace, rights, { open, selected });
  return {
    open, selected,
    completed: WORKSPACE_STAGES.filter(stage => done[stage]),
    action, next: actionStages[action.kind],
  };
}

const actionStages = {
  logs: 'logs', returnToOpen: 'logs', validate: 'validate', queued: 'validate', running: 'validate',
  restart: 'validate', review: 'review', gate: 'gate', send: 'send',
} as const;

export function roundSendBlock(stage: string, canRound: boolean) {
  if (stage === 'cancelled') return 'projectClosed';
  return canRound ? null : 'roundPermission';
}

function nextAction(workspace: RoundWorkspace, rights: { canRound: boolean; canGate: boolean; canReview?: boolean }, {
  open, selected,
}: { open: RoundWorkspace['rounds'][number] | undefined; selected: RoundWorkspace['rounds'][number] | undefined }) {
  const roundPermission = rights.canRound ? null : 'roundPermission';
  if (!open) {
    const finalized = ['completed', 'cancelled'].includes(workspace.project.stage);
    return { kind: 'logs', reason: finalized ? 'projectClosed' : roundPermission } as const;
  }
  if (selected?.id !== open.id) return { kind: 'returnToOpen', reason: null, seq: open.seq } as const;
  if (open.validation === 'queued') return { kind: 'queued', reason: 'queued' } as const;
  if (open.validation === 'claimed') return { kind: 'running', reason: 'running' } as const;
  if (open.gateDecision) {
    const blocked = roundSendBlock(workspace.project.stage, rights.canRound);
    if (blocked === 'projectClosed') return { kind: 'logs', reason: blocked } as const;
    return { kind: 'send', reason: open.resultSent ? null : blocked } as const;
  }
  if (open.latestAttempt?.outcome !== 'succeeded') {
    return { kind: open.latestRequestCreatedAt ? 'restart' : 'validate', reason: roundPermission } as const;
  }
  const gateBlocked = workspace.project.gateAvailability?.allowed === false;
  if (hasPendingWorkspaceReview(open) && (rights.canReview || !rights.canGate || gateBlocked)) {
    return { kind: 'review', reason: rights.canReview ? null : 'reviewPermission' } as const;
  }
  if (!rights.canGate) return { kind: 'gate', reason: 'gatePermission' } as const;
  return { kind: 'gate', reason: gateBlocked ? 'gateUnavailable' : null } as const;
}

export function workspaceNext(workspace: RoundWorkspace, rights: { canRound: boolean; canGate: boolean; canReview?: boolean }) {
  return workspaceStages(workspace, undefined, { ...rights, canReview: rights.canReview === true }).action;
}
