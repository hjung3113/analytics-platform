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
  return { ...actual, insertVoc: repoMocks.insertVoc };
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

import { createVocCreateCommands } from '../commands/create.js';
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
});
