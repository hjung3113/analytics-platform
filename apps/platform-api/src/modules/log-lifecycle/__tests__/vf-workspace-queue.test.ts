import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runAsToken } from '../../../lib/auth-context.js';
import { defined } from '../../../test-support/defined.js';
import { createCheckService } from '../../permissions/check-service.js';
import { vfQueueReconfirmation } from '../domain/vf-workspace-queue.js';
import type {
  WorkspaceVfDecisionRow, WorkspaceVfItemClassification, WorkspaceVfTip,
} from '../repositories/vf-review-read.js';
import { VfQueueInvariantError, vfWorkspaceQueueEndpoints } from '../vf-workspace-queue-endpoints.js';

const { readWorkspaceVfQueueMock } = vi.hoisted(() => ({
  readWorkspaceVfQueueMock: vi.fn(),
}));

vi.mock('../repositories/vf-review-read.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../repositories/vf-review-read.js')>();
  return { ...actual, readWorkspaceVfQueue: readWorkspaceVfQueueMock };
});

describe('VF queue reconfirmation', () => {
  const previousDecision = { choice: 'confirm' };
  it.each([
    { roundStatus: 'open', roundClosed: false },
    { roundStatus: 'closed', roundClosed: true },
  ] as const)('includes a stale defect confirmation in a $roundStatus Round', ({ roundStatus, roundClosed }) => {
    expect(vfQueueReconfirmation({ staleReconfirmEligible: true, previousDecision }, roundStatus))
      .toEqual({ decision: previousDecision, roundClosed });
  });

  it('excludes an ineligible prior decision', () => {
    expect(vfQueueReconfirmation({ staleReconfirmEligible: false, previousDecision }, 'open')).toBeNull();
  });
});

describe('VF personal queue authorization', () => {
  it('refuses a workspace.read token before checking any capability', async () => {
    const unused = {} as never;
    const checkService = createCheckService({ db: unused });
    const checkCapability = vi.spyOn(checkService, 'checkCapability').mockResolvedValue({ allow: true, via: 'role' });
    const endpoint = defined(vfWorkspaceQueueEndpoints({
      db: unused, checkService, knowledgeLookup: unused, entityLinks: unused, ruleCoverage: unused,
    }).find(({ spec }) => spec.id === 'logLifecycle.vfMyQueue'), 'vfMyQueue declaration');
    const actor = {
      workspace_id: '00000000-0000-4000-8000-000000000001',
      actor_id: '00000000-0000-4000-8000-000000000002',
      role_level: 'user' as const,
    };

    expect(await runAsToken('synthetic-token', ['workspace.read'], () => endpoint.authorize(actor))).toBe(false);
    expect(checkCapability).toHaveBeenCalledTimes(0);
  });
});

describe('VF queue SQL/TS predicate invariant (#3725)', () => {
  const workspaceId = '00000000-0000-4000-8000-000000000001';
  const actorId = '00000000-0000-4000-8000-000000000002';
  const requestId = '00000000-0000-4000-8000-000000000010';
  const foreignRequestId = '00000000-0000-4000-8000-000000000099';
  const digestA = 'a'.repeat(64);
  const digestB = 'b'.repeat(64);
  const recordedAt = new Date('2026-11-05T00:00:00.000Z');

  const tip: WorkspaceVfTip = {
    requestId,
    verdictRevision: 'rev-1',
    snapshotDigest: digestA,
    recordedAt,
    attemptId: '00000000-0000-4000-8000-000000000011',
    roundId: '00000000-0000-4000-8000-000000000012',
    roundStatus: 'open',
    roundSeq: 1,
    projectId: '00000000-0000-4000-8000-000000000013',
    modelId: '00000000-0000-4000-8000-000000000014',
    modelCode: 'M-1',
    softwareId: null,
    softwareLabel: null,
  };

  const baseItem: WorkspaceVfItemClassification = {
    requestId,
    itemId: 'bad-item',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    claimDigest: digestA,
    membershipDigest: digestA,
    evidenceDigest: digestA,
    ruleDigest: digestA,
    verdictRevision: 'rev-1',
  };

  const baseDecision: WorkspaceVfDecisionRow = {
    decisionId: '00000000-0000-4000-8000-000000000020',
    decisionVersion: 1,
    decisionDigest: digestA,
    verdictRevision: 'rev-1',
    itemId: 'bad-item',
    choice: 'confirm',
    reason: 'synthetic',
    actorId,
    recordedAt,
    snapshotDigest: digestA,
    claimDigest: digestA,
    membershipDigest: digestA,
    evidenceDigest: digestA,
    ruleDigest: digestA,
  };

  const fakeDb = {
    transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn({}),
  } as never;
  const unused = {} as never;
  const endpoints = vfWorkspaceQueueEndpoints({
    db: fakeDb, checkService: createCheckService({ db: unused }),
    knowledgeLookup: unused, entityLinks: unused, ruleCoverage: unused,
  });
  const defectsEndpoint = defined(endpoints.find(({ spec }) => spec.id === 'logLifecycle.vfDefects'));
  const myQueueEndpoint = defined(endpoints.find(({ spec }) => spec.id === 'logLifecycle.vfMyQueue'));
  const handleArgs = {
    actor: { workspace_id: workspaceId, actor_id: actorId, role_level: 'user' as const },
    scopes: [], context: {}, params: {}, correlationId: 'test-invariant',
    sessionVersion: async () => 'v',
  };

  beforeEach(() => {
    readWorkspaceVfQueueMock.mockReset();
  });

  it.each([
    {
      name: 'confirmed row fails TS confirmedDefect check',
      expectedItemId: 'bad-confirmed',
      expectedRequestId: requestId,
      confirmed: [{ item: { ...baseItem, itemId: 'bad-confirmed' }, decision: { ...baseDecision, itemId: 'bad-confirmed', choice: 'reject' as const }, displayName: 'Reviewer' }],
      reconfirm: [],
    },
    {
      name: 'confirmed row references a requestId missing from visible tips',
      expectedItemId: 'orphan-confirmed',
      expectedRequestId: foreignRequestId,
      confirmed: [{ item: { ...baseItem, requestId: foreignRequestId, itemId: 'orphan-confirmed' }, decision: { ...baseDecision, itemId: 'orphan-confirmed' }, displayName: 'Reviewer' }],
      reconfirm: [],
    },
    {
      name: 'reconfirm row fails TS reconfirmation check',
      expectedItemId: 'bad-reconfirm',
      expectedRequestId: requestId,
      confirmed: [],
      reconfirm: [{ item: { ...baseItem, itemId: 'bad-reconfirm' }, decision: { ...baseDecision, itemId: 'bad-reconfirm' }, displayName: 'Reviewer' }],
    },
    {
      name: 'reconfirm row references a requestId missing from visible tips',
      expectedItemId: 'orphan-reconfirm',
      expectedRequestId: foreignRequestId,
      confirmed: [],
      reconfirm: [{ item: { ...baseItem, requestId: foreignRequestId, itemId: 'orphan-reconfirm', ruleDigest: digestB }, decision: { ...baseDecision, itemId: 'orphan-reconfirm' }, displayName: 'Reviewer' }],
    },
  ])('vfDefects throws VfQueueInvariantError naming the item when $name', async ({ expectedRequestId, expectedItemId, confirmed, reconfirm }) => {
    readWorkspaceVfQueueMock.mockResolvedValue({
      tips: [tip],
      defectsPage: async () => ({ confirmed, reconfirm, modelCounts: [], reconfirmTotal: reconfirm.length, closedTotal: 0 }),
      lastApplies: async () => [],
      pendingPage: async () => ({ rows: [], requestCounts: [] }),
    });

    await expect(defectsEndpoint.handle(handleArgs)).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(VfQueueInvariantError);
      expect((error as VfQueueInvariantError).requestId).toBe(expectedRequestId);
      expect((error as VfQueueInvariantError).itemId).toBe(expectedItemId);
      expect((error as Error).message).toContain(expectedItemId);
      return true;
    });
  });

  it.each([
    {
      name: 'pending row fails TS waitingReason check (hold item)',
      expectedRequestId: requestId,
      expectedItemId: 'bad-pending-hold',
      rows: [{ item: { ...baseItem, itemId: 'bad-pending-hold', reviewState: 'hold' as const }, waitingSince: recordedAt, decision: null }],
      requestCounts: [{ requestId, pendingCount: 1 }],
    },
    {
      name: 'pending row fails TS waitingReason check (already decided with matching binding)',
      expectedRequestId: requestId,
      expectedItemId: 'bad-pending-decided',
      rows: [{ item: { ...baseItem, itemId: 'bad-pending-decided' }, waitingSince: recordedAt, decision: { ...baseDecision, itemId: 'bad-pending-decided' } }],
      requestCounts: [{ requestId, pendingCount: 1 }],
    },
    {
      name: 'pending row references a requestId missing from visible tips',
      expectedRequestId: foreignRequestId,
      expectedItemId: 'orphan-pending',
      rows: [{ item: { ...baseItem, requestId: foreignRequestId, itemId: 'orphan-pending' }, waitingSince: recordedAt, decision: null }],
      requestCounts: [{ requestId, pendingCount: 1 }],
    },
    {
      name: 'a visible pending row has no matching Round count',
      expectedRequestId: requestId,
      expectedItemId: 'uncounted-pending',
      rows: [{ item: { ...baseItem, itemId: 'uncounted-pending' }, waitingSince: recordedAt, decision: null }],
      requestCounts: [],
    },
    {
      name: 'pending requestCounts references a requestId missing from visible tips',
      expectedRequestId: foreignRequestId,
      expectedItemId: '*',
      rows: [],
      requestCounts: [{ requestId: foreignRequestId, pendingCount: 1 }],
    },
  ])('vfMyQueue throws VfQueueInvariantError naming the item when $name', async ({ expectedRequestId, expectedItemId, rows, requestCounts }) => {
    readWorkspaceVfQueueMock.mockResolvedValue({
      tips: [tip],
      pendingPage: async () => ({ rows, requestCounts }),
      defectsPage: async () => ({ confirmed: [], reconfirm: [], modelCounts: [], reconfirmTotal: 0, closedTotal: 0 }),
      lastApplies: async () => [],
    });

    await expect(myQueueEndpoint.handle(handleArgs)).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(VfQueueInvariantError);
      expect((error as VfQueueInvariantError).requestId).toBe(expectedRequestId);
      expect((error as VfQueueInvariantError).itemId).toBe(expectedItemId);
      expect((error as Error).message).toContain(expectedItemId);
      return true;
    });
  });
});
