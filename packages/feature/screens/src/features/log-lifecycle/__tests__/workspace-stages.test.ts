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
    ['materials', { ...complete, materials: { rows: [] } }],
    ['logs', { ...complete, project: { ...complete.project, openRound: null } }],
    ['logs', { ...complete, rounds: [{ ...completeRound, roundLogFiles: { ...completeRound.roundLogFiles, rows: [] } }] }],
    ['logs', { ...complete, rounds: [{ ...completeRound, roundLogFiles: { ...completeRound.roundLogFiles,
      rows: completeRound.roundLogFiles.rows.map(row => ({ ...row, deleted: true })) } }] }],
    ['validate', { ...complete, rounds: [{ ...completeRound, latestAttempt: null }] }],
    // §15: a recorded Gate completes review when there is no VF snapshot.
    ['send', { ...complete, rounds: [{ ...completeRound, vfSnapshot: null }] }],
    ['review', { ...complete, rounds: [{ ...completeRound, vfSnapshot: { ...vfSnapshot, pendingCount: 1 } }] }],
    ['review', { ...complete, rounds: [{ ...completeRound, gateDecision: null }] }],
    ['send', complete],
  ] satisfies [string, RoundWorkspace][])('takes the first incomplete stage (%s)', (expected, data) => {
    expect(workspaceStages(data).next).toBe(expected);
  });

  it('uses the latest Round number and hides the Round list for a single Round', () => {
    expect(workspaceStages(complete)).toMatchObject({ logSeq: 3, showRounds: false });
    expect(workspaceStages({ ...complete, rounds: [...complete.rounds, { ...completeRound, seq: 2, id: 'older' }] }).showRounds).toBe(true);
  });

  it('explains why a next action is disabled for a viewer', () => {
    const data = { ...complete, materials: { rows: [] } };
    expect(workspaceNext(data, { canRound: false, canGate: false })).toMatchObject({ kind: 'materials', reason: 'roundPermission' });
    expect(workspaceNext(data, { canRound: true, canGate: false })).toMatchObject({ kind: 'materials', reason: null });
  });

  it('checks the permissions for both review actions', () => {
    const data = { ...complete, rounds: [{ ...completeRound, vfSnapshot: { ...vfSnapshot, pendingCount: 1 } }] };
    const viewer = { canRound: false, canGate: false, canReview: false };
    expect(workspaceNext(data, viewer)).toMatchObject({ kind: 'review', reason: 'reviewPermission' });
    expect(workspaceNext(data, { ...viewer, canReview: true })).toMatchObject({ kind: 'review', reason: null });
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
    const data = { ...complete, rounds: [{ ...completeRound, validation, latestAttempt: attempt }] };
    expect(workspaceNext(data, { canRound: true, canGate: true }).kind).toBe(kind);
  });
});

it('completes send only when the open Round has a send record', () => {
  const sent = { at, recipient: '합성 검증팀', actorId: id };
  const other = { ...completeRound, id: 'older', resultSent: sent };
  expect(workspaceStages({ ...complete, rounds: [completeRound, other] }).completed).not.toContain('send');
  expect(workspaceStages({ ...complete, rounds: [{ ...completeRound, resultSent: sent }, other] })).toMatchObject({
    completed: ['materials', 'logs', 'validate', 'review', 'send'], next: 'send',
  });
});
