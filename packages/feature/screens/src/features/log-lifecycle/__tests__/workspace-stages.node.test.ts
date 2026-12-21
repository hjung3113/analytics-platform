import { describe, expect, it } from 'vitest';
import type { RoundWorkspace } from '@ap/contracts';
import { workspaceStages, workspaceNext } from '../workspace-stages';

const id = '14470000-0000-4000-8000-000000000393';
const at = '2026-11-03T00:00:00Z';
const latestAttempt = { id, outcome: 'succeeded', verdict: 'pass', startedAt: at, endedAt: at,
  workerKind: null, workerName: null, executorVersion: null };
const vfSnapshot = { requestId: id, attemptId: id, verdictRevision: '1', itemCount: 1, pendingCount: 0, recordedAt: at };
const completeRound: RoundWorkspace['rounds'][number] = {
  id, seq: 3, status: 'open', stage: 'alpha', sampleCount: 1, validation: 'pass', gateDecision: 'approved',
  latestRequestCreatedAt: at, latestAttempt, vfSnapshot,
  roundLogFiles: { roundId: id, seq: 3, rows: [{ seq: 1, fileRef: 'synthetic', entryName: 'log-2026-11-03T00.gz',
    attachmentId: id, contentSha256: 'a'.repeat(64), lineCount: 1, byteCount: 1, result: 'pass', deleted: false, change: null, firstFailure: null }] },
  latestOpinions: [], failureCount: 0, ruleChanges: null,
};
const complete: RoundWorkspace = {
  project: { id, modelId: id, model: null, softwareId: null, softwareLabel: null, kind: 'new', stage: 'alpha',
    owner: { id, displayName: '합성 담당자' }, targetDate: null, version: '1', openRound: { id, seq: 3 } },
  materials: { rows: [{ id, name: '합성 명세서.pdf', sizeBytes: 1, mimeType: 'application/pdf', linkedAt: at, uploadedByActorId: id }] },
  rounds: [completeRound],
};

describe('development workspace progress', () => {
  it.each([
    ['logs', { ...complete, project: { ...complete.project, openRound: null }, rounds: [] }],
    ['validate', { ...complete, rounds: [{ ...completeRound, gateDecision: null, latestAttempt: null, latestRequestCreatedAt: null, validation: 'none' }] }],
    ['send', { ...complete, rounds: [{ ...completeRound, gateDecision: 'exception', latestAttempt: null, latestRequestCreatedAt: null, validation: 'none', vfSnapshot: null }] }],
    ['send', { ...complete, rounds: [{ ...completeRound, vfSnapshot: null }] }],
    ['review', { ...complete, materials: { rows: [] }, rounds: [{ ...completeRound, validation: 'fail',
      latestAttempt: { ...latestAttempt, verdict: 'fail' }, gateDecision: null, vfSnapshot: { ...vfSnapshot, pendingCount: 1 },
      roundLogFiles: { ...completeRound.roundLogFiles, rows: [] } }] }],
    ['gate', { ...complete, rounds: [{ ...completeRound, gateDecision: null }] }],
    ['send', { ...complete, rounds: [{ ...completeRound, vfSnapshot: { ...vfSnapshot, pendingCount: 1 } }] }],
  ] satisfies [string, RoundWorkspace][])('offers the next available action (%s)', (expected, data) => {
    expect(workspaceNext(data, { canRound: true, canGate: true, canReview: true }).kind).toBe(expected);
  });

  it('uses the open Round unless a visible Round is explicitly selected', () => {
    const older = { ...completeRound, seq: 2, id: 'older', status: 'closed' };
    const workspace = { ...complete, rounds: [older, completeRound] };
    expect(workspaceStages(workspace).selected?.seq).toBe(3);
    expect(workspaceStages(workspace, older.id).selected?.seq).toBe(2);
  });

  it('explains why a next action is disabled for a viewer', () => {
    const data = { ...complete, project: { ...complete.project, openRound: null }, rounds: [] };
    expect(workspaceNext(data, { canRound: false, canGate: false })).toMatchObject({ kind: 'logs', reason: 'roundPermission' });
    expect(workspaceNext(data, { canRound: true, canGate: false })).toMatchObject({ kind: 'logs', reason: null });
  });

  it('offers no send action on a cancelled project with an open round and recorded Gate', () => {
    const data = { ...complete, project: { ...complete.project, stage: 'cancelled' } };
    expect(workspaceNext(data, { canRound: true, canGate: true })).toEqual({ kind: 'logs', reason: 'projectClosed' });
  });

  it('checks the permissions for both review actions', () => {
    const data = { ...complete, rounds: [{ ...completeRound, gateDecision: null, vfSnapshot: { ...vfSnapshot, pendingCount: 1 } }] };
    const viewer = { canRound: false, canGate: false, canReview: false };
    expect(workspaceNext(data, viewer)).toMatchObject({ kind: 'review', reason: 'reviewPermission' });
    expect(workspaceNext(data, { ...viewer, canReview: true })).toMatchObject({ kind: 'review', reason: null });
    expect(workspaceNext(data, { ...viewer, canGate: true })).toMatchObject({ kind: 'gate', reason: null });
    const noSnapshot = { ...complete, rounds: [{ ...completeRound, vfSnapshot: null, gateDecision: null }] };
    expect(workspaceNext(noSnapshot, viewer)).toMatchObject({ kind: 'gate', reason: 'gatePermission' });
    expect(workspaceNext(noSnapshot, { ...viewer, canGate: true })).toMatchObject({ kind: 'gate', reason: null });
  });

  it('blocks Gate on the authoritative reason when a successful Round has no VF snapshot', () => {
    const data = { ...complete, project: { ...complete.project, gateAvailability: { allowed: false, reasons: ['round_stage_mismatch'] } },
      rounds: [{ ...completeRound, vfSnapshot: null, gateDecision: null }] };
    expect(workspaceNext(data, { canRound: true, canGate: true })).toMatchObject({ kind: 'gate', reason: 'gateUnavailable' });
  });

  it.each([
    ['queued', 'queued', null],
    ['running', 'claimed', { ...latestAttempt, outcome: 'running', endedAt: null }],
    ['restart', 'none', { ...latestAttempt, outcome: 'failed' }],
    ['restart', 'none', { ...latestAttempt, outcome: 'lease_expired' }],
  ] as const)('derives the automatic validation action (%s)', (kind, validation, attempt) => {
    const data = { ...complete, materials: { rows: [] }, rounds: [{ ...completeRound, gateDecision: kind === 'restart' ? null : 'exception', validation, latestAttempt: attempt,
      roundLogFiles: { ...completeRound.roundLogFiles, rows: [] } }] };
    expect(workspaceNext(data, { canRound: true, canGate: true }).kind).toBe(kind);
  });
});

it('completes send only when the open Round has a send record', () => {
  const sent = { at, recipient: '합성 검증팀', actorId: id };
  const other = { ...completeRound, id: 'older', resultSent: sent };
  expect(workspaceStages({ ...complete, rounds: [completeRound, other] }).completed).not.toContain('send');
  expect(workspaceStages({ ...complete, rounds: [{ ...completeRound, resultSent: sent }, other] })).toMatchObject({
    completed: ['logs', 'validate', 'review', 'gate', 'send'], next: 'send',
  });
});
