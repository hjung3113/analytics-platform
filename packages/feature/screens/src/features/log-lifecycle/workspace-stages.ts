import type { RoundWorkspace } from './contracts';

export const WORKSPACE_STAGES = ['materials', 'logs', 'validate', 'review', 'send'] as const;
export type WorkspaceStage = typeof WORKSPACE_STAGES[number];

export function isWorkspaceStage(value: string): value is WorkspaceStage {
  return WORKSPACE_STAGES.some(stage => stage === value);
}

export function workspaceStages(workspace: RoundWorkspace) {
  const { project, rounds, materials } = workspace;
  const latest = rounds[0];
  const open = rounds.find(round => round.id === project.openRound?.id);
  const snapshot = open?.vfSnapshot;
  const done: Record<WorkspaceStage, boolean> = {
    materials: materials.rows.length > 0,
    logs: open?.roundLogFiles.rows.some(row => !row.deleted) === true,
    validate: open?.latestAttempt?.outcome === 'succeeded',
    review: (!snapshot || snapshot.pendingCount === 0) && !!open?.gateDecision,
    send: !!open?.resultSent,
  };
  const bothEmpty = !done.materials && !project.openRound && rounds.length === 0;
  return {
    open, latest, showRounds: rounds.length > 1, logSeq: latest?.seq ?? 1,
    completed: WORKSPACE_STAGES.filter(stage => done[stage]),
    next: bothEmpty ? 'logs' : (WORKSPACE_STAGES.find(stage => !done[stage]) ?? 'send'),
  };
}

export function workspaceNext(workspace: RoundWorkspace, rights: { canRound: boolean; canGate: boolean; canReview?: boolean }) {
  const { next, open } = workspaceStages(workspace);
  const state = open?.validation;
  const finalized = ['completed', 'cancelled'].includes(workspace.project.stage);
  const roundPermission = rights.canRound ? null : 'roundPermission' as const;
  switch (next) {
    case 'materials': return { kind: next, reason: roundPermission } as const;
    case 'logs': return { kind: open ? 'closeRound' : next, reason: finalized ? 'projectClosed' : roundPermission } as const;
    case 'validate':
      if (state === 'queued') return { kind: 'queued', reason: 'queued' } as const;
      if (state === 'claimed') return { kind: 'running', reason: 'running' } as const;
      return { kind: open?.latestRequestCreatedAt ? 'restart' : next, reason: roundPermission } as const;
    case 'review':
      if (open?.vfSnapshot?.pendingCount) return { kind: next, reason: rights.canReview ? null : 'reviewPermission' } as const;
      if (!rights.canGate) return { kind: 'gate', reason: 'gatePermission' } as const;
      if (workspace.project.gateAvailability?.allowed === false) return { kind: 'gate', reason: 'gateUnavailable' } as const;
      return { kind: 'gate', reason: null } as const;
    case 'send': return { kind: next, reason: open?.resultSent ? null : roundPermission } as const;
  }
}
