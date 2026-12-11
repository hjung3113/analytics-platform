import { ROUND_RESULT_SEND_ID, ROUND_WORKSPACE_ID, type RoundResultSendInput, type RoundResultSendReceipt } from '@ap/contracts';
import { roundResultSendInputSchema, roundResultSendReceiptSchema, roundWorkspaceSchema } from '@ap/contract-schemas/source';
import { expect, expectTypeOf, it } from 'vitest';

import { ACTION_OK, ENVELOPE, json, ready } from './test-support.js';

it('carries the Round result action and workspace send through the generic HTTP port', async () => {
  const projectId = '8d619fa9-39f6-4088-89b6-d8ba44851228';
  const roundId = '8d619fa9-39f6-4088-89b6-d8ba44851229';
  const eventId = '8d619fa9-39f6-4088-89b6-d8ba44851230';
  const at = '2026-12-09T00:00:00.000Z';
  const recipient = 'Equipment team';
  const input = { roundId, recipient };
  const request = { action: ROUND_RESULT_SEND_ID, context: {}, input, idempotencyKey: projectId };
  const receipt = { ...ACTION_OK, data: { roundId, eventId }, version: null };
  const body = { ...ENVELOPE, outcome: 'ok', data: {
    project: {
      id: projectId, modelId: projectId, model: null, softwareId: null, softwareLabel: null, kind: 'new',
      stage: 'registered', owner: { id: projectId, displayName: 'Synthetic owner' }, targetDate: null,
      version: '1', openRound: { id: roundId, seq: 1 },
    },
    materials: { rows: [] },
    rounds: [{
      id: roundId, seq: 1, status: 'open', stage: 'registered', sampleCount: 0, validation: null, gateDecision: null,
      latestRequestCreatedAt: null, latestAttempt: null, latestOpinions: [], vfSnapshot: null, failureCount: 0, ruleChanges: null,
      roundLogFiles: { roundId, seq: 1, rows: [] }, resultSent: { at, recipient, actorId: projectId },
    }],
  } };
  expectTypeOf(roundResultSendInputSchema.parse(input)).toEqualTypeOf<RoundResultSendInput>();
  expectTypeOf(roundResultSendReceiptSchema.parse(receipt.data)).toEqualTypeOf<RoundResultSendReceipt>();
  expect(roundResultSendInputSchema.parse(input)).toEqual(input);
  expect(roundResultSendReceiptSchema.parse(receipt.data)).toEqual(receipt.data);
  expect(roundWorkspaceSchema.parse(body.data)).toEqual(body.data);
  const { adapter, sent } = await ready(call => json(call.path.endsWith('/menu-action') ? receipt : body));
  expect(await adapter.menuAction(request)).toEqual(receipt);
  expect(sent()).toMatchObject([{ method: 'POST', path: '/api/v1/menu-action', body: request }]);
  expect(await adapter.menuQuery({ endpoint: ROUND_WORKSPACE_ID, context: {}, params: { projectId } })).toEqual(body);
});
