import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../db/client.js';
import type { Tx } from '../../../db/tx.js';
import type { AuditService } from '../../core/audit/audit-service.js';
import type {
  IdempotencyService,
  RecordOptions,
} from '../../core/idempotency/idempotency-service.js';
import type { CheckService } from '../../permissions/check-service.js';
import type { VocAuditEvent } from '../audit-events.js';
import { createConversationService, type ConversationActor } from '../conversation-service.js';
import type { VocReadService } from '../read-service.js';

const { selectVocForUpdateMock, lockManagedSystemMock, lockRecoveryCommandMock } = vi.hoisted(() => ({
  selectVocForUpdateMock: vi.fn(),
  lockManagedSystemMock: vi.fn(),
  lockRecoveryCommandMock: vi.fn(),
}));

vi.mock('../../../db/recovery-command-lock.js', () => ({
  lockRecoveryCommand: lockRecoveryCommandMock,
}));

vi.mock('../repo.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../repo.js')>();
  return {
    ...actual,
    selectVocForUpdate: selectVocForUpdateMock,
  };
});

vi.mock('../../managed-systems/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../managed-systems/index.js')>();
  return {
    ...actual,
    lockManagedSystem: lockManagedSystemMock,
  };
});

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';
const VOC_ID = '00000000-0000-4000-8000-000000000002';
const MS_ID = '00000000-0000-4000-8000-000000000003';
const REPORTER_ID = '00000000-0000-4000-8000-000000000004';
const OPERATOR_ID = '00000000-0000-4000-8000-000000000005';
const IDEM_KEY = '00000000-0000-4000-8000-000000000099';

function makeVocRow(
  overrides?: Partial<{ reporterId: string; reporterFacingStatus: string; archivedAt: Date | null }>,
) {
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
    archivedAt: overrides?.archivedAt ?? null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function makeManagedSystemRow(overrides?: Partial<{ archived_at: Date | null }>) {
  return {
    id: MS_ID,
    workspace_id: WORKSPACE_ID,
    archived_at: overrides?.archived_at ?? null,
    default_survey_operator_actor_id: null,
    default_owner_actor_id: null,
    default_owner_team_id: null,
    default_reviewer_actor_id: null,
    default_reviewer_team_id: null,
    external_key: null,
    voc_create_mode: 'direct',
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
  const lockOrder: string[] = [];
  lockRecoveryCommandMock.mockImplementation(async (_tx: Tx, workspaceId: string) => {
    lockOrder.push(`recovery:${workspaceId}`);
  });
  const tx = {
    execute: vi.fn(async () => {
      lockOrder.push('key-lock');
      return { rows: [] };
    }),
  } as unknown as Tx;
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
      composeDetailEnvelope,
    } as unknown as VocReadService,
  });

  return {
    service,
    lookup,
    record,
    checkCapability,
    composeDetailEnvelope,
    lockOrder,
  };
}

describe('conversation commands replay access check', () => {
  beforeEach(() => {
    selectVocForUpdateMock.mockReset();
    selectVocForUpdateMock.mockResolvedValue(makeVocRow());
    lockManagedSystemMock.mockReset();
    lockManagedSystemMock.mockResolvedValue(makeManagedSystemRow());
    lockRecoveryCommandMock.mockReset();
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
    };
    const { service } = createHarness(stored);
    selectVocForUpdateMock.mockResolvedValueOnce(makeVocRow({ reporterId: OPERATOR_ID }));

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

  it('projects summary when voc.read was revoked while voc.triage remains and keeps own receipt entry', async () => {
    const stored = {
      public_update: { id: 'pu-1', voc_id: VOC_ID },
    };
    const summary = makeSummaryEnvelope();
    const { service, composeDetailEnvelope } = createHarness(stored);
    composeDetailEnvelope.mockResolvedValueOnce(summary as never);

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
    expect(res.body.public_update.id).toBe('pu-1');
    expect(res.body.voc).toEqual(summary);
    expect('title' in res.body.voc).toBe(false);
  });

  it('re-composes reporter reply detail when reporter lost operator scope (isReporterArm)', async () => {
    const stored = {
      reporter_reply: { id: 'rr-1', voc_id: VOC_ID },
    };
    const reporterSafe = makeFullVocEnvelope(false);
    const { service, composeDetailEnvelope } = createHarness(stored);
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

  it('refuses replay with conflict.record_archived (409) when the VOC was archived since the first run', async () => {
    const stored = {
      internal_comment: { id: 'ic-1', voc_id: VOC_ID },
    };
    const { service } = createHarness(stored);
    selectVocForUpdateMock.mockResolvedValueOnce(makeVocRow({ archivedAt: new Date('2026-01-02T00:00:00Z') }));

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
    ).rejects.toMatchObject({ code: 'conflict.record_archived' });
  });

  it('refuses replay with conflict.parent_archived (409) when the parent Managed System was archived', async () => {
    const stored = {
      reporter_reply: { id: 'rr-1', voc_id: VOC_ID },
    };
    const { service } = createHarness(stored);
    lockManagedSystemMock.mockResolvedValueOnce(
      makeManagedSystemRow({ archived_at: new Date('2026-01-02T00:00:00Z') }),
    );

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
    ).rejects.toMatchObject({ code: 'conflict.parent_archived' });
  });

  it('rebuilds reporter reply detail after voc.triage is withdrawn while voc.read stays: omits internal comment, mention, attachment data and skip reason while keeping own entry id', async () => {
    const storedWithInternal = {
      reporter_reply: { id: 'rr-own-1', voc_id: VOC_ID },
      voc: {
        ...makeFullVocEnvelope(true),
        conversation_timeline: [
          {
            id: 'ic-secret-1',
            kind: 'internal_comment',
            body_rich_content: {
              type: 'doc',
              content: [{ type: 'mention', attrs: { actor_id: OPERATOR_ID } }],
            },
            attachments: [{ id: 'att-secret-1', filename: 'secret.png' }],
          },
          {
            id: 'pu-skip-1',
            kind: 'public_update',
            skip_public_update: true,
            skip_reason: 'internal-only skip reason',
          },
        ],
      },
    };
    const freshWithoutTriage = {
      ...makeFullVocEnvelope(true),
      conversation_timeline: [
        {
          id: 'pu-skip-1',
          kind: 'public_update',
          skip_public_update: true,
          skip_reason: null,
        },
      ],
    };
    const { service, composeDetailEnvelope } = createHarness(storedWithInternal);
    composeDetailEnvelope.mockResolvedValueOnce(freshWithoutTriage as never);

    const actor: ConversationActor = {
      actor_id: REPORTER_ID,
      workspace_id: WORKSPACE_ID,
      role_level: 'developer',
    };

    const res = await service.postReporterReplyCommand({
      actor,
      vocId: VOC_ID,
      input: { body_rich_content: { type: 'doc', content: [] } },
      idempotencyKey: IDEM_KEY,
      requestHash: 'hash-1',
    });

    expect(res.status).toBe(201);
    expect(res.body.reporter_reply.id).toBe('rr-own-1');
    const serialized = JSON.stringify(res.body.voc);
    expect(serialized).not.toContain('ic-secret-1');
    expect(serialized).not.toContain(OPERATOR_ID);
    expect(serialized).not.toContain('att-secret-1');
    expect(serialized).not.toContain('internal-only skip reason');
    expect(res.body.voc).toEqual(freshWithoutTriage);
  });

  it('omits linked targets that are no longer readable on replay', async () => {
    const storedWithLink = {
      public_update: { id: 'pu-1', voc_id: VOC_ID },
      voc: {
        ...makeFullVocEnvelope(true),
        links: [
          {
            id: 'link-1',
            target_type: 'finding',
            target_id: 'finding-secret-1',
            target_summary: { display_id: 'F-99', title: 'Private Finding' },
          },
        ],
        linked_execution: { findingRef: { id: 'finding-secret-1' }, taskRef: null },
      },
    };
    const freshWithoutLink = {
      ...makeFullVocEnvelope(true),
      links: [],
      linked_execution: { findingRef: null, taskRef: null },
    };
    const { service, composeDetailEnvelope } = createHarness(storedWithLink);
    composeDetailEnvelope.mockResolvedValueOnce(freshWithoutLink as never);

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
    expect(res.body.public_update.id).toBe('pu-1');
    expect(JSON.stringify(res.body.voc)).not.toContain('finding-secret-1');
    expect(JSON.stringify(res.body.voc)).not.toContain('Private Finding');
    expect(res.body.voc).toEqual(freshWithoutLink);
  });

  it('ignores voc stored by a previous version row and returns freshly composed voc', async () => {
    const legacyStored = {
      internal_comment: { id: 'ic-legacy-1', voc_id: VOC_ID },
      voc: {
        ...makeFullVocEnvelope(true),
        title: 'STALE PREVIOUS VERSION VOC',
      },
    };
    const freshVoc = {
      ...makeFullVocEnvelope(true),
      title: 'Fresh current VOC',
    };
    const { service, composeDetailEnvelope } = createHarness(legacyStored);
    composeDetailEnvelope.mockResolvedValueOnce(freshVoc as never);

    const actor: ConversationActor = {
      actor_id: OPERATOR_ID,
      workspace_id: WORKSPACE_ID,
      role_level: 'admin',
    };

    const res = await service.postInternalCommentCommand({
      actor,
      vocId: VOC_ID,
      input: { body_rich_content: { type: 'doc', content: [] }, mentions: [] },
      idempotencyKey: IDEM_KEY,
      requestHash: 'hash-1',
    });

    expect(res.status).toBe(201);
    expect(res.body.internal_comment.id).toBe('ic-legacy-1');
    expect(res.body.voc).toEqual(freshVoc);
    expect(JSON.stringify(res.body)).not.toContain('STALE PREVIOUS VERSION VOC');
  });

  it('still replays after a mere VOC status change', async () => {
    const stored = {
      public_update: { id: 'pu-1', voc_id: VOC_ID },
    };
    const freshVoc = {
      ...makeFullVocEnvelope(true),
      reporter_facing_status: 'resolved',
    };
    const { service, composeDetailEnvelope } = createHarness(stored);
    selectVocForUpdateMock.mockResolvedValueOnce(
      makeVocRow({ reporterFacingStatus: 'resolved' }),
    );
    composeDetailEnvelope.mockResolvedValueOnce(freshVoc as never);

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

    expect(res).toEqual({
      status: 201,
      body: { public_update: stored.public_update, voc: freshVoc },
    });
  });

  it.each([
    {
      name: 'postPublicUpdateCommand',
      stored: { public_update: { id: 'pu-1', voc_id: VOC_ID } },
      run: (service: ReturnType<typeof createConversationService>) =>
        service.postPublicUpdateCommand({
          actor: { actor_id: OPERATOR_ID, workspace_id: WORKSPACE_ID, role_level: 'admin' },
          vocId: VOC_ID,
          input: {
            skip_public_update: false,
            body_rich_content: { type: 'doc', content: [] },
            next_reporter_facing_status: 'received',
          },
          idempotencyKey: IDEM_KEY,
          requestHash: 'hash-1',
        }),
    },
    {
      name: 'postReporterReplyCommand',
      stored: { reporter_reply: { id: 'rr-1', voc_id: VOC_ID } },
      run: (service: ReturnType<typeof createConversationService>) =>
        service.postReporterReplyCommand({
          actor: { actor_id: REPORTER_ID, workspace_id: WORKSPACE_ID, role_level: 'user' },
          vocId: VOC_ID,
          input: { body_rich_content: { type: 'doc', content: [] } },
          idempotencyKey: IDEM_KEY,
          requestHash: 'hash-1',
        }),
    },
    {
      name: 'postInternalCommentCommand',
      stored: { internal_comment: { id: 'ic-1', voc_id: VOC_ID } },
      run: (service: ReturnType<typeof createConversationService>) =>
        service.postInternalCommentCommand({
          actor: { actor_id: OPERATOR_ID, workspace_id: WORKSPACE_ID, role_level: 'admin' },
          vocId: VOC_ID,
          input: { body_rich_content: { type: 'doc', content: [] }, mentions: [] },
          idempotencyKey: IDEM_KEY,
          requestHash: 'hash-1',
        }),
    },
  ])('$name acquires workspace recovery command lock before the idempotency key lock', async ({ stored, run }) => {
    const { service, lockOrder } = createHarness(stored);

    const res = await run(service);

    expect(res.status).toBe(201);
    expect(lockOrder.slice(0, 2)).toEqual([`recovery:${WORKSPACE_ID}`, 'key-lock']);
  });
});
