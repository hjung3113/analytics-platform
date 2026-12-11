import { ROUND_WORKSPACE_ID } from '@ap/contracts';
import { roundWorkspaceSchema } from '@ap/contract-schemas/source';
import { expect, it } from 'vitest';

import { ENVELOPE, json, ready } from './test-support.js';

it.each(['ok', 'error'] as const)('carries a workspace %s answer through menu-query', async outcome => {
  const params = { projectId: '8d619fa9-39f6-4088-89b6-d8ba44851228' };
  const body = { ...ENVELOPE, outcome, data: null, ...(outcome === 'error' ? { message: 'projectId must be UUID' } : {}) };
  const query = { endpoint: ROUND_WORKSPACE_ID, context: {}, params };
  const { adapter, sent } = await ready(() => json(body));
  expect(await adapter.menuQuery(query)).toEqual(body);
  expect(sent()).toMatchObject([{ method: 'POST', path: '/api/v1/menu-query', body: query }]);
});

it('passes through the populated workspace fields used by the stage panels and file preview', async () => {
  const projectId = '8d619fa9-39f6-4088-89b6-d8ba44851228';
  const roundId = '8d619fa9-39f6-4088-89b6-d8ba44851229';
  const attachmentId = '8d619fa9-39f6-4088-89b6-d8ba44851230';
  const at = '2026-12-09T00:00:00.000Z';
  const body = { ...ENVELOPE, outcome: 'ok', data: {
    project: {
      id: projectId, modelId: projectId, model: null, softwareId: null, softwareLabel: null, kind: 'new',
      stage: 'registered', owner: { id: projectId, displayName: 'Synthetic owner' }, targetDate: null,
      version: '1', openRound: { id: roundId, seq: 1 },
    },
    materials: { rows: [] },
    rounds: [{
      id: roundId, seq: 1, status: 'open', stage: 'registered', sampleCount: 1, validation: 'fail', gateDecision: null,
      latestRequestCreatedAt: at,
      latestAttempt: { id: roundId, outcome: 'succeeded', verdict: 'fail', workerKind: null, workerName: null,
        executorVersion: null, startedAt: at, endedAt: at },
      latestOpinions: [], vfSnapshot: { requestId: roundId, attemptId: roundId, verdictRevision: 'r1',
        itemCount: 1, pendingCount: 1, recordedAt: at },
      failureCount: 1, ruleChanges: null,
      roundLogFiles: { roundId, seq: 1, rows: [{
        seq: 1, attachmentId, fileRef: `${attachmentId}#received.gz`, entryName: 'received.gz',
        contentSha256: 'a'.repeat(64), lineCount: 8, byteCount: 80, result: 'fail', deleted: false, change: null,
        firstFailure: { line: 2, ruleId: 'SEQ-001' },
      }] },
    }],
  } };
  expect(roundWorkspaceSchema.parse(body.data)).toEqual(body.data);
  const { adapter } = await ready(() => json(body));
  expect(await adapter.menuQuery({ endpoint: ROUND_WORKSPACE_ID, context: {}, params: { projectId } })).toEqual(body);
});
