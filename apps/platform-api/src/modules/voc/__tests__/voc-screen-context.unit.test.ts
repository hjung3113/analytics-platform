// #4694 — unit tests for VOC screen_context across detail paths, boundaries,
// create audit/envelope, embedding hash stability, and legacy row handling.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const repoReadMocks = vi.hoisted(() => ({
  selectVocByIdForRead: vi.fn(),
  selectConversationPage: vi.fn(),
  selectVocAttachments: vi.fn(),
  selectAttachmentsForComments: vi.fn(),
  selectSimilarVocCount: vi.fn(),
  selectSimilarVocItems: vi.fn(),
  selectPermissionDecisionsSeed: vi.fn(),
}));

const authzMocks = vi.hoisted(() => ({
  actorReadScope: vi.fn(),
  actorEffectiveScope: vi.fn(),
  actorTriageScope: vi.fn(),
}));

const repoMocks = vi.hoisted(() => ({
  insertVoc: vi.fn(),
  selectVocForUpdate: vi.fn(),
  selectVocScreenContext: vi.fn(),
}));

const managedSystemMocks = vi.hoisted(() => ({
  lockManagedSystem: vi.fn(),
}));

const policyMocks = vi.hoisted(() => ({
  canCreateVoc: vi.fn(),
}));

const responsibilityMocks = vi.hoisted(() => ({
  resolveOwner: vi.fn(),
}));

const transitionsMocks = vi.hoisted(() => ({
  nextReporterStates: vi.fn(),
}));

const noFollowUpMocks = vi.hoisted(() => ({
  readVocFollowUpState: vi.fn(),
  recordVocNoFollowUp: vi.fn(),
  withdrawVocNoFollowUp: vi.fn(),
}));

const authListMocks = vi.hoisted(() => ({
  listWorkspaceInternalActorContexts: vi.fn(),
}));

vi.mock('../repo-read.js', () => repoReadMocks);
vi.mock('../authorization.js', async () => {
  const actual = await vi.importActual<typeof import('../authorization.js')>('../authorization.js');
  return {
    ...actual,
    actorReadScope: authzMocks.actorReadScope,
    actorEffectiveScope: authzMocks.actorEffectiveScope,
    actorTriageScope: authzMocks.actorTriageScope,
  };
});
vi.mock('../repo.js', async () => {
  const actual = await vi.importActual<typeof import('../repo.js')>('../repo.js');
  return {
    ...actual,
    insertVoc: repoMocks.insertVoc,
    selectVocForUpdate: repoMocks.selectVocForUpdate,
    selectVocScreenContext: repoMocks.selectVocScreenContext,
  };
});
vi.mock('../../managed-systems/index.js', () => managedSystemMocks);
vi.mock('../../permissions/voc-create-policy.js', () => ({
  canCreateVoc: policyMocks.canCreateVoc,
  listVocCreateTargets: vi.fn(),
}));
vi.mock('../responsibility.js', () => responsibilityMocks);
vi.mock('../transitions.js', () => transitionsMocks);
vi.mock('../no-follow-up-repository.js', () => noFollowUpMocks);
vi.mock('../../auth/index.js', () => authListMocks);

import { PgDialect } from 'drizzle-orm/pg-core';
import { createIdempotencyService } from '../../core/idempotency/idempotency-service.js';
import { pairVocs } from '../cluster-suggestions/repo.js';
import { createVocCreateCommands } from '../commands/create.js';
import { createVocNoFollowUpCommands } from '../commands/no-follow-up.js';
import { deriveVocEmbeddingInput } from '../embedding/text.js';
import { createVocDetailReaders } from '../read/detail.js';
import { mapRowToListItem, mapSimilarItems } from '../read/mappers.js';
import { mapVocRow, type RawVocReadRow, type VocReadRow } from '../read/repository-shared.js';

const WS_ID = '01919b8c-0000-7000-8000-000000000001';
const MS_ID = '01919b8c-0000-7000-8000-000000000002';
const VOC_ID = '01919b8c-0000-7000-8000-000000000003';
const REPORTER_ID = '01919b8c-0000-7000-8000-000000000004';
const STAFF_ID = '01919b8c-0000-7000-8000-000000000005';
const SUMMARY_ACTOR_ID = '01919b8c-0000-7000-8000-000000000006';

const SCREEN_SENTINEL = 'MARS · SecretScreenSentinel';
const LABEL_SENTINEL = 'SecretLabelSentinel';
const VALUE_SENTINEL = 'LOT-999-SecretValueSentinel';
const PATH_SENTINEL = '/mars/secret-path-sentinel?lot=LOT-999';

const SAMPLE_SCREEN_CONTEXT = {
  screen: SCREEN_SENTINEL,
  items: [{ label: LABEL_SENTINEL, value: VALUE_SENTINEL }],
  path: PATH_SENTINEL,
};

const LEGACY_BLOCK_DOC = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Original author text' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '화면 정보', marks: [{ type: 'bold' }] }] },
    {
      type: 'bulletList',
      content: [
        {
          type: 'listItem',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '화면: MARS · 개요' }] }],
        },
      ],
    },
  ],
};

function makeVocRow(overrides: Partial<VocReadRow> = {}): VocReadRow {
  return {
    id: VOC_ID,
    displayId: 'VOC-0042',
    title: 'Sample VOC',
    workspaceId: WS_ID,
    primaryManagedSystemId: MS_ID,
    analyticsAreaId: null,
    reporterId: REPORTER_ID,
    ownerUserId: null,
    ownerTeamId: null,
    severity: null,
    reporterFacingStatus: 'received',
    triageState: 'untriaged',
    triageStateReviewPostponedAt: null,
    sourceContext: 'direct_use',
    traceId: null,
    screenContext: SAMPLE_SCREEN_CONTEXT,
    descriptionRichContent: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body text' }] }],
    },
    createdAt: new Date('2026-10-20T09:00:00.000Z'),
    updatedAt: new Date('2026-10-20T09:00:00.000Z'),
    ...overrides,
  };
}

function assertNoScreenContextContent(payload: unknown) {
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain('"screen_context"');
  expect(serialized).not.toContain(SCREEN_SENTINEL);
  expect(serialized).not.toContain(LABEL_SENTINEL);
  expect(serialized).not.toContain(VALUE_SENTINEL);
  expect(serialized).not.toContain(PATH_SENTINEL);
}

function assertNoScreenContextLeak(payload: unknown) {
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain('screen_context');
  assertNoScreenContextContent(payload);
}

describe('VOC screen_context server unit contract (#4694)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoReadMocks.selectConversationPage.mockResolvedValue({ entries: [], hasMore: false });
    repoReadMocks.selectVocAttachments.mockResolvedValue([]);
    repoReadMocks.selectAttachmentsForComments.mockResolvedValue(new Map());
    repoReadMocks.selectSimilarVocCount.mockResolvedValue(0);
    repoReadMocks.selectSimilarVocItems.mockResolvedValue([]);
    repoReadMocks.selectPermissionDecisionsSeed.mockResolvedValue(null);
    transitionsMocks.nextReporterStates.mockResolvedValue({ allowed: [], forbidden: {} });
    noFollowUpMocks.readVocFollowUpState.mockResolvedValue(undefined);
    authListMocks.listWorkspaceInternalActorContexts.mockResolvedValue([]);
  });

  function makeReaders() {
    return createVocDetailReaders({
      db: {} as never,
      checkService: {
        checkCapability: vi.fn(async () => ({ allow: false, reason: 'missing_grant' })),
      } as never,
      entityLinksService: {
        listLinks: vi.fn(async () => []),
        readVocFollowUp: vi.fn(async () => ({ findingRef: null, taskRef: null })),
      } as never,
    });
  }

  it('returns screen_context to the reporter on both getVocDetail and composeDetailEnvelope', async () => {
    repoReadMocks.selectVocByIdForRead.mockResolvedValue(makeVocRow());
    authzMocks.actorReadScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [] });
    authzMocks.actorEffectiveScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [] });
    authzMocks.actorTriageScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [] });

    const readers = makeReaders();
    const actor = { actor_id: REPORTER_ID, workspace_id: WS_ID, role_level: 'user' as const };

    const detail = await readers.getVocDetail({ actor, vocId: VOC_ID });
    expect(detail.kind).toBe('full');
    if (detail.kind === 'full') {
      expect(detail.envelope.screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);
    }

    const txEnvelope = await readers.composeDetailEnvelope({ tx: {} as never, actor, vocId: VOC_ID });
    expect('screen_context' in txEnvelope && txEnvelope.screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);
  });

  it('returns screen_context to staff with voc.read on both getVocDetail and composeDetailEnvelope', async () => {
    repoReadMocks.selectVocByIdForRead.mockResolvedValue(makeVocRow());
    authzMocks.actorReadScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS_ID] });
    authzMocks.actorEffectiveScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS_ID] });
    authzMocks.actorTriageScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS_ID] });

    const readers = makeReaders();
    const actor = { actor_id: STAFF_ID, workspace_id: WS_ID, role_level: 'user' as const };

    const detail = await readers.getVocDetail({ actor, vocId: VOC_ID });
    expect(detail.kind).toBe('full');
    if (detail.kind === 'full') {
      expect(detail.envelope.screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);
    }

    const txEnvelope = await readers.composeDetailEnvelope({ tx: {} as never, actor, vocId: VOC_ID });
    expect('screen_context' in txEnvelope && txEnvelope.screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);
  });

  it('never leaks screen_context in summary responses on either detail path', async () => {
    repoReadMocks.selectVocByIdForRead.mockResolvedValue(makeVocRow());
    authzMocks.actorReadScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [] });
    authzMocks.actorEffectiveScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS_ID] });
    authzMocks.actorTriageScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [] });

    const readers = makeReaders();
    const actor = { actor_id: SUMMARY_ACTOR_ID, workspace_id: WS_ID, role_level: 'user' as const };

    const detail = await readers.getVocDetail({ actor, vocId: VOC_ID });
    expect(detail.kind).toBe('summary');
    assertNoScreenContextLeak(detail.envelope);

    const txEnvelope = await readers.composeDetailEnvelope({ tx: {} as never, actor, vocId: VOC_ID });
    assertNoScreenContextLeak(txEnvelope);
  });

  it('returns an old row (NULL screen_context, block in text) exactly as stored', async () => {
    repoReadMocks.selectVocByIdForRead.mockResolvedValue(
      makeVocRow({ screenContext: null, descriptionRichContent: LEGACY_BLOCK_DOC }),
    );
    authzMocks.actorReadScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS_ID] });
    authzMocks.actorEffectiveScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS_ID] });
    authzMocks.actorTriageScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [] });

    const readers = makeReaders();
    const actor = { actor_id: STAFF_ID, workspace_id: WS_ID, role_level: 'user' as const };

    const detail = await readers.getVocDetail({ actor, vocId: VOC_ID });
    expect(detail.kind).toBe('full');
    if (detail.kind === 'full') {
      expect(detail.envelope.screen_context).toBeNull();
      expect(detail.envelope.description_rich_content).toEqual(LEGACY_BLOCK_DOC);
    }
  });

  it('excludes screen_context from list rows and similar VOC items', () => {
    const row = makeVocRow();
    const listItem = mapRowToListItem(row, 0, 0, 'inbox', false);
    assertNoScreenContextLeak(listItem);

    const similar = mapSimilarItems([
      {
        id: VOC_ID,
        displayId: 'VOC-0042',
        title: 'Sample VOC',
        reporterFacingStatus: 'received',
        severity: null,
      },
    ]);
    assertNoScreenContextLeak(similar);
  });

  it('mapVocRow preserves screen_context when selected and defaults to null when omitted', () => {
    const baseRaw: RawVocReadRow = {
      id: VOC_ID,
      display_id: 'VOC-0042',
      title: 'Sample VOC',
      workspace_id: WS_ID,
      primary_managed_system_id: MS_ID,
      analytics_area_id: null,
      reporter_id: REPORTER_ID,
      owner_user_id: null,
      owner_team_id: null,
      severity: null,
      reporter_facing_status: 'received',
      triage_state: 'untriaged',
      triage_state_review_postponed_at: null,
      source_context: 'direct_use',
      trace_id: null,
      created_at: '2026-10-20T09:00:00.000Z',
      updated_at: '2026-10-20T09:00:00.000Z',
    };
    expect(mapVocRow({ ...baseRaw, screen_context: SAMPLE_SCREEN_CONTEXT }).screenContext).toEqual(
      SAMPLE_SCREEN_CONTEXT,
    );
    expect(mapVocRow(baseRaw).screenContext).toBeNull();
  });

  it('createVoc persists screen_context, returns it, and records only presence in audit', async () => {
    managedSystemMocks.lockManagedSystem.mockResolvedValue({
      id: MS_ID,
      workspace_id: WS_ID,
      archived_at: null,
    });
    policyMocks.canCreateVoc.mockResolvedValue(true);
    responsibilityMocks.resolveOwner.mockResolvedValue({
      owner_user_id: null,
      owner_team_id: null,
      default_resolved: false,
      source_rule: 'workspace_fallback_queue',
      managed_system_id: MS_ID,
    });
    authzMocks.actorEffectiveScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [] });

    const auditRecord = vi.fn<
      (_tx: unknown, payload: { detail: Record<string, unknown> }) => Promise<void>
    >(async () => undefined);
    const commands = createVocCreateCommands({
      db: {} as never,
      auditService: { record: auditRecord } as never,
      checkService: {
        loadCapabilitySnapshot: vi.fn(async () => ({
          scope: vi.fn(async () => ({ kind: 'scoped', managed_system_ids: [] })),
        })),
      } as never,
      idempotencyService: {} as never,
      notify: vi.fn(async () => undefined),
      vocReadService: {} as never,
    });

    const baseRow = {
      id: VOC_ID,
      displayId: 'VOC-0042',
      workspaceId: WS_ID,
      primaryManagedSystemId: MS_ID,
      analyticsAreaId: null,
      reporterId: REPORTER_ID,
      title: 'With screen context',
      descriptionRichContent: {
        type: 'doc' as const,
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }],
      },
      sourceContext: 'direct_use' as const,
      traceId: null,
      ownerUserId: null,
      ownerTeamId: null,
      reporterFacingStatus: 'received' as const,
      triageState: 'untriaged' as const,
      createdAt: new Date('2026-10-20T09:00:00.000Z'),
      updatedAt: new Date('2026-10-20T09:00:00.000Z'),
    };

    repoMocks.insertVoc.mockResolvedValueOnce({ ...baseRow, screenContext: SAMPLE_SCREEN_CONTEXT });
    const withCtx = await commands.createVoc({
      tx: {} as never,
      actor: { actor_id: REPORTER_ID, workspace_id: WS_ID, role_level: 'user' },
      input: {
        primary_managed_system_id: MS_ID,
        title: 'With screen context',
        description_rich_content: baseRow.descriptionRichContent,
        source_context: 'direct_use',
        screen_context: SAMPLE_SCREEN_CONTEXT,
      },
    });
    expect(repoMocks.insertVoc).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ screenContext: SAMPLE_SCREEN_CONTEXT }),
    );
    expect(withCtx.screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);
    expect(auditRecord).toHaveBeenCalledTimes(1);
    const auditPayload = auditRecord.mock.calls[0]?.[1];
    expect(auditPayload).toBeDefined();
    expect(auditPayload?.detail.has_screen_context).toBe(true);
    assertNoScreenContextContent(auditPayload);

    repoMocks.insertVoc.mockResolvedValueOnce({ ...baseRow, screenContext: null });
    const withoutCtx = await commands.createVoc({
      tx: {} as never,
      actor: { actor_id: REPORTER_ID, workspace_id: WS_ID, role_level: 'user' },
      input: {
        primary_managed_system_id: MS_ID,
        title: 'Without screen context',
        description_rich_content: baseRow.descriptionRichContent,
        source_context: 'direct_use',
      },
    });
    expect(repoMocks.insertVoc).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ screenContext: null }),
    );
    expect(withoutCtx.screen_context).toBeNull();
    const secondAudit = auditRecord.mock.calls[1]?.[1];
    expect(secondAudit?.detail.has_screen_context).toBe(false);
  });

  it('produces equal embedding hash for identical title and description regardless of screen_context', () => {
    const doc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Same description' }] }],
    };
    const a = deriveVocEmbeddingInput({
      title: 'Same title',
      descriptionRichContent: doc,
      screenContext: SAMPLE_SCREEN_CONTEXT,
    } as Parameters<typeof deriveVocEmbeddingInput>[0]);
    const b = deriveVocEmbeddingInput({
      title: 'Same title',
      descriptionRichContent: doc,
      screenContext: { screen: 'BRAVO · 지표', items: [], path: '/bravo/metrics' },
    } as Parameters<typeof deriveVocEmbeddingInput>[0]);
    const c = deriveVocEmbeddingInput({
      title: 'Same title',
      descriptionRichContent: doc,
    });
    expect(a.sourceHash).toBe(b.sourceHash);
    expect(a.sourceHash).toBe(c.sourceHash);
  });

  describe('C1 — no-follow-up replay stores the receipt without screen_context and rechecks access', () => {
    function makeInMemoryIdempotencyTx() {
      const store = new Map<
        string,
        { requestHash: string; responseStatus: number; responseBody: unknown }
      >();
      const tx = {
        execute: vi.fn(async () => ({ rows: [] })),
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => {
                const hit = store.get('k');
                return hit ? [hit] : [];
              },
            }),
          }),
        }),
        insert: () => ({
          values: (row: { requestHash: string; responseStatus: number; responseBody: unknown }) => ({
            onConflictDoNothing: async () => {
              if (!store.has('k')) store.set('k', row);
            },
          }),
        }),
      };
      const db = {
        transaction: async <T>(fn: (t: unknown) => Promise<T>) => fn(tx),
      };
      return { db, tx, store };
    }

    it.each([
      ['POST (record)', { reason: 'done' }],
      ['DELETE (withdraw)', null],
    ] as const)(
      '%s stores the previous release\'s response shape and rebuilds detail under current read scope on replay',
      async (_label, input) => {
        const { db, store } = makeInMemoryIdempotencyTx();
        const fullDetail = {
          id: VOC_ID,
          display_id: 'VOC-0042',
          screen_context: SAMPLE_SCREEN_CONTEXT,
        };
        const summaryDetail = {
          id: VOC_ID,
          display_id: 'VOC-0042',
          permission_decisions: { _self: { state: 'request_access' } },
        };
        const composeDetailEnvelope = vi
          .fn()
          .mockResolvedValueOnce(fullDetail)
          .mockResolvedValueOnce(summaryDetail);
        const checkCapability = vi.fn(async () => ({ allow: true as const }));
        const auditRecord = vi.fn(async () => undefined);

        repoMocks.selectVocForUpdate.mockResolvedValue({
          id: VOC_ID,
          primaryManagedSystemId: MS_ID,
          archivedAt: null,
        });
        managedSystemMocks.lockManagedSystem.mockResolvedValue({
          id: MS_ID,
          workspace_id: WS_ID,
          archived_at: null,
        });
        noFollowUpMocks.readVocFollowUpState.mockResolvedValue({
          can_record: true,
          can_withdraw: true,
        });
        noFollowUpMocks.recordVocNoFollowUp.mockResolvedValue(undefined);
        noFollowUpMocks.withdrawVocNoFollowUp.mockResolvedValue(undefined);

        const commands = createVocNoFollowUpCommands({
          db: db as never,
          auditService: { record: auditRecord } as never,
          checkService: { checkCapability } as never,
          idempotencyService: createIdempotencyService(),
          notify: vi.fn(async () => undefined),
          vocReadService: { composeDetailEnvelope } as never,
        });

        const actor = { actor_id: STAFF_ID, workspace_id: WS_ID, role_level: 'developer' as const };
        const first = await commands.noFollowUpCommand({
          actor,
          vocId: VOC_ID,
          input,
          idempotencyKey: 'idem-nfu',
          requestHash: 'hash-nfu',
        });
        expect(first.status).toBe(200);
        expect(first.body).toEqual(fullDetail);

        // Stored receipt must not contain screen_context.
        const stored = store.get('k');
        expect(stored?.requestHash).toBe('hash-nfu');
        assertNoScreenContextLeak(stored?.responseBody);
        // A server of the previous release replays this body as it is.
        expect(stored?.responseBody).toEqual({ id: VOC_ID, display_id: 'VOC-0042' });

        // Replay after voc.read revoked (voc.triage kept) rebuilds summary with no second write.
        const replay = await commands.noFollowUpCommand({
          actor,
          vocId: VOC_ID,
          input,
          idempotencyKey: 'idem-nfu',
          requestHash: 'hash-nfu',
        });
        expect(replay.status).toBe(200);
        expect(replay.body).toEqual(summaryDetail);
        assertNoScreenContextLeak(replay.body);
        expect(auditRecord).toHaveBeenCalledTimes(1);
        expect(
          input ? noFollowUpMocks.recordVocNoFollowUp : noFollowUpMocks.withdrawVocNoFollowUp,
        ).toHaveBeenCalledTimes(1);
        expect(checkCapability).toHaveBeenCalledTimes(2);
      },
    );

    it('rebuilds detail even when a legacy full receipt with screen_context is stored', async () => {
      const { db, store } = makeInMemoryIdempotencyTx();
      store.set('k', {
        requestHash: 'hash-legacy',
        responseStatus: 200,
        responseBody: {
          id: VOC_ID,
          screen_context: SAMPLE_SCREEN_CONTEXT,
        },
      });
      const summaryDetail = { id: VOC_ID, display_id: 'VOC-0042' };
      const composeDetailEnvelope = vi.fn(async () => summaryDetail);
      const checkCapability = vi.fn(async () => ({ allow: true as const }));

      repoMocks.selectVocForUpdate.mockResolvedValue({
        id: VOC_ID,
        primaryManagedSystemId: MS_ID,
        archivedAt: null,
      });
      managedSystemMocks.lockManagedSystem.mockResolvedValue({
        id: MS_ID,
        workspace_id: WS_ID,
        archived_at: null,
      });

      const commands = createVocNoFollowUpCommands({
        db: db as never,
        auditService: { record: vi.fn() } as never,
        checkService: { checkCapability } as never,
        idempotencyService: createIdempotencyService(),
        notify: vi.fn(async () => undefined),
        vocReadService: { composeDetailEnvelope } as never,
      });

      const replay = await commands.noFollowUpCommand({
        actor: { actor_id: STAFF_ID, workspace_id: WS_ID, role_level: 'developer' },
        vocId: VOC_ID,
        input: { reason: 'done' },
        idempotencyKey: 'idem-legacy',
        requestHash: 'hash-legacy',
      });
      expect(replay.body).toEqual(summaryDetail);
      assertNoScreenContextLeak(replay.body);
      expect(composeDetailEnvelope).toHaveBeenCalledTimes(1);
    });

    it('refuses replay when voc.triage was revoked', async () => {
      const { db, store } = makeInMemoryIdempotencyTx();
      store.set('k', {
        requestHash: 'hash-revoked',
        responseStatus: 200,
        responseBody: { id: VOC_ID },
      });
      const composeDetailEnvelope = vi.fn();
      const checkCapability = vi.fn(async () => ({ allow: false as const, reason: 'grant_revoked' }));

      repoMocks.selectVocForUpdate.mockResolvedValue({
        id: VOC_ID,
        primaryManagedSystemId: MS_ID,
        archivedAt: null,
      });

      const commands = createVocNoFollowUpCommands({
        db: db as never,
        auditService: { record: vi.fn() } as never,
        checkService: { checkCapability } as never,
        idempotencyService: createIdempotencyService(),
        notify: vi.fn(async () => undefined),
        vocReadService: { composeDetailEnvelope } as never,
      });

      await expect(
        commands.noFollowUpCommand({
          actor: { actor_id: STAFF_ID, workspace_id: WS_ID, role_level: 'developer' },
          vocId: VOC_ID,
          input: { reason: 'done' },
          idempotencyKey: 'idem-revoked',
          requestHash: 'hash-revoked',
        }),
      ).rejects.toMatchObject({ code: 'permission.scope_required' });
      expect(composeDetailEnvelope).not.toHaveBeenCalled();
    });
  });

  describe('C2 — createVocCommand replays screen_context over 16 KiB without 409', () => {
    it('strips screen_context from stored receipt and restores it from voc.vocs on replay', async () => {
      const store = new Map<
        string,
        { requestHash: string; responseStatus: number; responseBody: unknown }
      >();
      const tx = {
        execute: vi.fn(async () => ({ rows: [] })),
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => {
                const hit = store.get('k');
                return hit ? [hit] : [];
              },
            }),
          }),
        }),
        insert: () => ({
          values: (row: { requestHash: string; responseStatus: number; responseBody: unknown }) => ({
            onConflictDoNothing: async () => {
              if (!store.has('k')) store.set('k', row);
            },
          }),
        }),
      };
      const db = {
        transaction: async <T>(fn: (t: unknown) => Promise<T>) => fn(tx),
      };

      const largeContext = {
        screen: SCREEN_SENTINEL,
        items: [{ label: 'filter', value: 'v'.repeat(18 * 1024) }],
        path: `/mars?q=${'p'.repeat(4 * 1024)}`,
      };
      const bodyDoc = {
        type: 'doc' as const,
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }],
      };

      managedSystemMocks.lockManagedSystem.mockResolvedValue({
        id: MS_ID,
        workspace_id: WS_ID,
        archived_at: null,
      });
      policyMocks.canCreateVoc.mockResolvedValue(true);
      responsibilityMocks.resolveOwner.mockResolvedValue({
        owner_user_id: null,
        owner_team_id: null,
        default_resolved: false,
        source_rule: 'workspace_fallback_queue',
        managed_system_id: MS_ID,
      });
      authzMocks.actorEffectiveScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [] });
      repoMocks.insertVoc.mockResolvedValueOnce({
        id: VOC_ID,
        displayId: 'VOC-0042',
        workspaceId: WS_ID,
        primaryManagedSystemId: MS_ID,
        analyticsAreaId: null,
        reporterId: REPORTER_ID,
        title: 'Large context VOC',
        descriptionRichContent: bodyDoc,
        sourceContext: 'direct_use' as const,
        traceId: null,
        screenContext: largeContext,
        ownerUserId: null,
        ownerTeamId: null,
        reporterFacingStatus: 'received' as const,
        triageState: 'untriaged' as const,
        createdAt: new Date('2026-10-20T09:00:00.000Z'),
        updatedAt: new Date('2026-10-20T09:00:00.000Z'),
      });
      repoMocks.selectVocScreenContext.mockResolvedValue(largeContext);

      const commands = createVocCreateCommands({
        db: db as never,
        auditService: { record: vi.fn(async () => undefined) } as never,
        checkService: {
          loadCapabilitySnapshot: vi.fn(async () => ({
            scope: vi.fn(async () => ({ kind: 'scoped', managed_system_ids: [] })),
          })),
        } as never,
        idempotencyService: createIdempotencyService(),
        notify: vi.fn(async () => undefined),
        vocReadService: {} as never,
      });

      const args = {
        actor: { actor_id: REPORTER_ID, workspace_id: WS_ID, role_level: 'user' as const },
        input: {
          primary_managed_system_id: MS_ID,
          title: 'Large context VOC',
          description_rich_content: bodyDoc,
          source_context: 'direct_use' as const,
          screen_context: largeContext,
        },
        idempotencyKey: 'idem-large-ctx',
        requestHash: 'hash-large-ctx',
      };

      const first = await commands.createVocCommand(args);
      expect(first.status).toBe(201);
      expect(first.body.screen_context).toEqual(largeContext);
      expect(store.get('k')?.requestHash).toBe('hash-large-ctx');
      expect(JSON.stringify(store.get('k')?.responseBody)).not.toContain('screen_context');

      const replay = await commands.createVocCommand(args);
      expect(replay.status).toBe(201);
      expect(replay.body).toEqual(first.body);
      expect(repoMocks.insertVoc).toHaveBeenCalledTimes(1);
    });

    it('replays a pre-change receipt (without screen_context key) for both reporter and staff arms', async () => {
      const preChangeReceipt = {
        id: VOC_ID,
        display_id: 'VOC-0042',
        workspace_id: WS_ID,
        primary_managed_system_id: MS_ID,
        reporter_id: REPORTER_ID,
        title: 'Old receipt VOC',
        description_rich_content: { type: 'doc', content: [] },
        reporter_facing_status: 'received',
        triage_state: 'untriaged',
        source_context: 'direct_use',
        trace_id: null,
        created_at: '2026-10-20T09:00:00.000Z',
        updated_at: '2026-10-20T09:00:00.000Z',
        next_actions: [],
        next_reporter_states: { allowed: [], forbidden: {} },
        permission_decisions: {},
      };
      const tx = {
        execute: vi.fn(async () => ({ rows: [] })),
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                { requestHash: 'hash-old', responseStatus: 201, responseBody: preChangeReceipt },
              ],
            }),
          }),
        }),
      };
      const db = { transaction: async <T>(fn: (t: unknown) => Promise<T>) => fn(tx) };
      repoMocks.selectVocScreenContext.mockResolvedValue(null);

      const commands = createVocCreateCommands({
        db: db as never,
        auditService: { record: vi.fn() } as never,
        checkService: {} as never,
        idempotencyService: createIdempotencyService(),
        notify: vi.fn(),
        vocReadService: {} as never,
      });

      // Reporter arm
      authzMocks.actorEffectiveScope.mockResolvedValueOnce({ kind: 'scoped', managedSystemIds: [] });
      const reporterReplay = await commands.createVocCommand({
        actor: { actor_id: REPORTER_ID, workspace_id: WS_ID, role_level: 'user' },
        input: {
          primary_managed_system_id: MS_ID,
          title: 'Old receipt VOC',
          description_rich_content: { type: 'doc', content: [] },
          source_context: 'direct_use',
        },
        idempotencyKey: 'idem-old',
        requestHash: 'hash-old',
      });
      expect(reporterReplay.status).toBe(201);
      expect(reporterReplay.body.screen_context).toBeNull();

      // Staff arm (with screen_context stored in DB)
      repoMocks.selectVocScreenContext.mockResolvedValueOnce(SAMPLE_SCREEN_CONTEXT);
      authzMocks.actorEffectiveScope.mockResolvedValueOnce({
        kind: 'scoped',
        managedSystemIds: [MS_ID],
      });
      const staffReplay = await commands.createVocCommand({
        actor: { actor_id: STAFF_ID, workspace_id: WS_ID, role_level: 'developer' },
        input: {
          primary_managed_system_id: MS_ID,
          title: 'Old receipt VOC',
          description_rich_content: { type: 'doc', content: [] },
          source_context: 'direct_use',
        },
        idempotencyKey: 'idem-old',
        requestHash: 'hash-old',
      });
      expect(staffReplay.status).toBe(201);
      expect(staffReplay.body.screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);
    });
  });

  describe('C6 — cluster suggestion pairVocs projects only used columns', () => {
    it('does not select * or screen_context', async () => {
      const dialect = new PgDialect();
      let capturedSql = '';
      const tx = {
        execute: vi.fn(async (query: Parameters<PgDialect['sqlToQuery']>[0]) => {
          capturedSql = dialect.sqlToQuery(query).sql;
          return { rows: [] };
        }),
      };

      await pairVocs(tx as never, {
        workspace_id: WS_ID,
        voc_a_id: VOC_ID,
        voc_b_id: STAFF_ID,
      });

      expect(capturedSql).not.toMatch(/SELECT\s+\*/i);
      expect(capturedSql).not.toContain('screen_context');
      expect(capturedSql).toContain('description_rich_content');
    });
  });
});
