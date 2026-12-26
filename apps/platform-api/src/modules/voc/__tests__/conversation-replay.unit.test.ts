import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../db/client.js';
import type { Tx } from '../../../db/tx.js';
import { HttpError } from '../../../lib/errors.js';
import type { AuditService } from '../../core/audit/audit-service.js';
import type {
  IdempotencyService,
  RecordOptions,
} from '../../core/idempotency/idempotency-service.js';
import type { CheckService } from '../../permissions/check-service.js';
import type { VocAuditEvent } from '../audit-events.js';
import { createConversationService, type ConversationActor } from '../conversation-service.js';
import type { VocReadService } from '../read-service.js';

const { selectVocByIdForReadMock } = vi.hoisted(() => ({
  selectVocByIdForReadMock: vi.fn(),
}));

vi.mock('../repo-read.js', () => ({
  selectVocByIdForRead: selectVocByIdForReadMock,
}));

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';
const VOC_ID = '00000000-0000-4000-8000-000000000002';
const MS_ID = '00000000-0000-4000-8000-000000000003';
const REPORTER_ID = '00000000-0000-4000-8000-000000000004';
const OPERATOR_ID = '00000000-0000-4000-8000-000000000005';
const IDEM_KEY = '00000000-0000-4000-8000-000000000099';

function makeVocRow(overrides?: Partial<{ reporterId: string; reporterFacingStatus: string }>) {
  return {
    id: VOC_ID,
    displayId: 'VOC-1',
    title: 'Sensitive VOC title',
    workspaceId: WORKSPACE_ID,
    primaryManagedSystemId: MS_ID,
    analyticsAreaId: null,
    reporterId: overrides?.reporterId ?? REPORTER_ID,
    ownerUserId: null,
    ownerTeamId: null,
    severity: 'high',
    reporterFacingStatus: overrides?.reporterFacingStatus ?? 'received',
    triageState: 'untriaged',
    triageStateReviewPostponedAt: null,
    sourceContext: 'manual',
    traceId: null,
    descriptionRichContent: { type: 'doc', content: [] },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function makeFullVocEnvelope(withOperatorFields = true) {
  return {
    id: VOC_ID,
    display_id: 'VOC-1',
    title: 'Sensitive VOC title',
    primary_managed_system_id: MS_ID,
    reporter_id: REPORTER_ID,
    ...(withOperatorFields ? { severity: 'high', similar_count: 2 } : {}),
    reporter_facing_status: 'received',
    triage_state: 'untriaged',
    source_context: 'manual',
    trace_id: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    attachment_count: 0,
    description_rich_content: { type: 'doc', content: [] },
    next_actions: [],
    next_reporter_states: { allowed: [], forbidden: {} },
    linked_execution: null,
    links: [],
    conversation_timeline: [],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachments: [],
  };
}

function makeSummaryEnvelope() {
  return {
    id: VOC_ID,
    display_id: 'VOC-1',
    primary_managed_system_id: MS_ID,
    reporter_facing_status: 'received',
    created_at: '2026-01-01T00:00:00.000Z',
    permission_decisions: { _self: { state: 'request_access' } },
  };
}

function createHarness(storedBody: unknown) {
  const tx = { execute: vi.fn(async () => ({ rows: [] })) } as unknown as Tx;
  const db = {
    transaction: async <T>(fn: (t: Tx) => Promise<T>): Promise<T> => fn(tx),
  } as unknown as Db;

  const lookup = vi.fn(async () => ({
    kind: 'match' as const,
    status: 201,
    body: storedBody,
  }));
  const record = vi.fn(
    async (
      _tx: Tx,
      _actorId: string,
      _key: string,
      _hash: string,
      _status: number,
      _body: unknown,
      _opts?: RecordOptions,
    ) => {},
  );
  const checkCapability = vi.fn(async () => ({ allow: true as const }));
  const resolveWriteResponseAccess = vi.fn(async () => ({
    kind: 'full' as const,
    isReporterArm: false,
  }));
  const composeDetailEnvelope = vi.fn(async () => makeFullVocEnvelope(false));

  const service = createConversationService({
    db,
    auditService: { record: vi.fn() } as unknown as AuditService<VocAuditEvent>,
    checkService: { checkCapability } as unknown as CheckService,
    idempotencyService: {
      lookup,
      record,
      runIdempotent: vi.fn(),
    } as unknown as IdempotencyService,
    notify: vi.fn(async () => {}),
    vocReadService: {
      resolveWriteResponseAccess,
      composeDetailEnvelope,
    } as unknown as VocReadService,
  });

  return {
    service,
    lookup,
    record,
    checkCapability,
    resolveWriteResponseAccess,
    composeDetailEnvelope,
  };
}

describe('conversation commands replay access check', () => {
  beforeEach(() => {
    selectVocByIdForReadMock.mockReset();
    selectVocByIdForReadMock.mockResolvedValue(makeVocRow());
  });

  it('postPublicUpdateCommand refuses replay when voc.triage was revoked', async () => {
    const stored = {
      public_update: { id: 'pu-1', voc_id: VOC_ID },
      voc: makeFullVocEnvelope(),
    };
    const { service, checkCapability } = createHarness(stored);
    checkCapability.mockResolvedValueOnce({ allow: false, reason: 'grant_revoked' } as never);

    const actor: ConversationActor = {
      actor_id: OPERATOR_ID,
      workspace_id: WORKSPACE_ID,
      role_level: 'developer',
    };

    await expect(
      service.postPublicUpdateCommand({
        actor,
        vocId: VOC_ID,
        input: {
          skip_public_update: false,
          body_rich_content: { type: 'doc', content: [] },
          next_reporter_facing_status: 'received',
        },
        idempotencyKey: IDEM_KEY,
        requestHash: 'hash-1',
      }),
    ).rejects.toMatchObject({ code: 'permission.scope_required' });
  });

  it('postInternalCommentCommand refuses replay when voc.triage was revoked', async () => {
    const stored = {
      internal_comment: { id: 'ic-1', voc_id: VOC_ID },
      voc: makeFullVocEnvelope(),
    };
    const { service, checkCapability } = createHarness(stored);
    checkCapability.mockResolvedValueOnce({ allow: false, reason: 'explicit_deny' } as never);

    const actor: ConversationActor = {
      actor_id: OPERATOR_ID,
      workspace_id: WORKSPACE_ID,
      role_level: 'developer',
    };

    await expect(
      service.postInternalCommentCommand({
        actor,
        vocId: VOC_ID,
        input: { body_rich_content: { type: 'doc', content: [] }, mentions: [] },
        idempotencyKey: IDEM_KEY,
        requestHash: 'hash-1',
      }),
    ).rejects.toMatchObject({ code: 'permission.denied' });
  });

  it('postReporterReplyCommand refuses replay when actor is no longer the reporter', async () => {
    const stored = {
      reporter_reply: { id: 'rr-1', voc_id: VOC_ID },
      voc: makeFullVocEnvelope(false),
    };
    const { service } = createHarness(stored);
    selectVocByIdForReadMock.mockResolvedValueOnce(makeVocRow({ reporterId: OPERATOR_ID }));

    const actor: ConversationActor = {
      actor_id: REPORTER_ID,
      workspace_id: WORKSPACE_ID,
      role_level: 'user',
    };

    await expect(
      service.postReporterReplyCommand({
        actor,
        vocId: VOC_ID,
        input: { body_rich_content: { type: 'doc', content: [] } },
        idempotencyKey: IDEM_KEY,
        requestHash: 'hash-1',
      }),
    ).rejects.toMatchObject({ code: 'permission.denied' });
  });

  it('downgrades stored full detail to summary when voc.read was revoked while voc.triage remains', async () => {
    const stored = {
      public_update: { id: 'pu-1', voc_id: VOC_ID },
      voc: makeFullVocEnvelope(),
    };
    const summary = makeSummaryEnvelope();
    const { service, resolveWriteResponseAccess } = createHarness(stored);
    resolveWriteResponseAccess.mockResolvedValueOnce({
      kind: 'summary',
      envelope: summary,
    } as never);

    const actor: ConversationActor = {
      actor_id: OPERATOR_ID,
      workspace_id: WORKSPACE_ID,
      role_level: 'developer',
    };

    const res = await service.postPublicUpdateCommand({
      actor,
      vocId: VOC_ID,
      input: {
        skip_public_update: false,
        body_rich_content: { type: 'doc', content: [] },
        next_reporter_facing_status: 'received',
      },
      idempotencyKey: IDEM_KEY,
      requestHash: 'hash-1',
    });

    expect(res.status).toBe(201);
    expect(res.body.voc).toEqual(summary);
    expect('title' in res.body.voc).toBe(false);
  });

  it('re-composes reporter reply detail when reporter lost operator scope (isReporterArm)', async () => {
    const stored = {
      reporter_reply: { id: 'rr-1', voc_id: VOC_ID },
      voc: makeFullVocEnvelope(true),
    };
    const reporterSafe = makeFullVocEnvelope(false);
    const { service, resolveWriteResponseAccess, composeDetailEnvelope } = createHarness(stored);
    resolveWriteResponseAccess.mockResolvedValueOnce({
      kind: 'full',
      isReporterArm: true,
    } as never);
    composeDetailEnvelope.mockResolvedValueOnce(reporterSafe as never);

    const actor: ConversationActor = {
      actor_id: REPORTER_ID,
      workspace_id: WORKSPACE_ID,
      role_level: 'user',
    };

    const res = await service.postReporterReplyCommand({
      actor,
      vocId: VOC_ID,
      input: { body_rich_content: { type: 'doc', content: [] } },
      idempotencyKey: IDEM_KEY,
      requestHash: 'hash-1',
    });

    expect(res.status).toBe(201);
    expect(composeDetailEnvelope).toHaveBeenCalledTimes(1);
    expect(res.body.voc).toEqual(reporterSafe);
    expect('severity' in res.body.voc).toBe(false);
  });

  it('refuses replay with not_found.record when the VOC was archived since the first run', async () => {
    const stored = {
      internal_comment: { id: 'ic-1', voc_id: VOC_ID },
      voc: makeFullVocEnvelope(),
    };
    const { service } = createHarness(stored);
    selectVocByIdForReadMock.mockResolvedValueOnce(null);

    const actor: ConversationActor = {
      actor_id: OPERATOR_ID,
      workspace_id: WORKSPACE_ID,
      role_level: 'admin',
    };

    await expect(
      service.postInternalCommentCommand({
        actor,
        vocId: VOC_ID,
        input: { body_rich_content: { type: 'doc', content: [] }, mentions: [] },
        idempotencyKey: IDEM_KEY,
        requestHash: 'hash-1',
      }),
    ).rejects.toBeInstanceOf(HttpError);
  });

  it('still replays the stored response after a mere VOC status change', async () => {
    const stored = {
      public_update: { id: 'pu-1', voc_id: VOC_ID },
      voc: makeFullVocEnvelope(),
    };
    const { service } = createHarness(stored);
    selectVocByIdForReadMock.mockResolvedValueOnce(
      makeVocRow({ reporterFacingStatus: 'resolved' }),
    );

    const actor: ConversationActor = {
      actor_id: OPERATOR_ID,
      workspace_id: WORKSPACE_ID,
      role_level: 'admin',
    };

    const res = await service.postPublicUpdateCommand({
      actor,
      vocId: VOC_ID,
      input: {
        skip_public_update: false,
        body_rich_content: { type: 'doc', content: [] },
        next_reporter_facing_status: 'reviewing',
      },
      idempotencyKey: IDEM_KEY,
      requestHash: 'hash-1',
    });

    expect(res).toEqual({ status: 201, body: stored });
  });
});
