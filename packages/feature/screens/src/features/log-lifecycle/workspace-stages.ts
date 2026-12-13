import type { RoundWorkspace } from './contracts';

export const WORKSPACE_STAGES = ['materials', 'logs', 'validate', 'review', 'send'] as const;
export type WorkspaceStage = typeof WORKSPACE_STAGES[number];

export function isWorkspaceStage(value: string): value is WorkspaceStage {
  return WORKSPACE_STAGES.some(stage => stage === value);
}

export function workspaceStages(workspace: RoundWorkspace, selection?: string, rights = { canRound: true, canGate: true, canReview: true }) {
  const { project, rounds, materials } = workspace;
  const open = rounds.find(round => round.id === project.openRound?.id && round.status === 'open');
  const selected = rounds.find(round => round.id === selection) ?? open ?? rounds[0];
  const snapshot = selected?.vfSnapshot;
  const done: Record<WorkspaceStage, boolean> = {
    materials: materials.rows.length > 0,
    logs: selected?.roundLogFiles.rows.some(row => !row.deleted) === true,
    validate: selected?.latestAttempt?.outcome === 'succeeded',
    review: (!snapshot || snapshot.pendingCount === 0) && !!selected?.gateDecision,
    send: !!selected?.resultSent,
  };
  const action = nextAction(workspace, rights, { open, selected });
  return {
    open, selected, showRounds: rounds.length > 1, logSeq: selected?.seq ?? project.nextRoundSeq ?? 1,
    completed: WORKSPACE_STAGES.filter(stage => done[stage]),
    action, next: actionStages[action.kind],
  };
}

const actionStages = {
  logs: 'logs', returnToOpen: 'logs', validate: 'validate', queued: 'validate', running: 'validate',
  restart: 'validate', review: 'review', gate: 'review', send: 'send',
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
  const pending = !!open.vfSnapshot?.pendingCount;
  const gateBlocked = workspace.project.gateAvailability?.allowed === false;
  if (pending && (rights.canReview || !rights.canGate || gateBlocked)) {
    return { kind: 'review', reason: rights.canReview ? null : 'reviewPermission' } as const;
  }
  if (!rights.canGate) return { kind: 'gate', reason: 'gatePermission' } as const;
  return { kind: 'gate', reason: gateBlocked ? 'gateUnavailable' : null } as const;
}

export function workspaceNext(workspace: RoundWorkspace, rights: { canRound: boolean; canGate: boolean; canReview?: boolean }) {
  return workspaceStages(workspace, undefined, { ...rights, canReview: rights.canReview === true }).action;
}
