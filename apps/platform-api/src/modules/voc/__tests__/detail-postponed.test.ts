import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  selectVocByIdForRead: vi.fn(),
  selectConversationPage: vi.fn(),
  selectVocAttachments: vi.fn(),
  selectAttachmentsForComments: vi.fn(),
  selectSimilarVocCount: vi.fn(),
  selectSimilarVocItems: vi.fn(),
  selectPermissionDecisionsSeed: vi.fn(),
  actorReadScope: vi.fn(),
  actorEffectiveScope: vi.fn(),
  actorTriageScope: vi.fn(),
  readVocFollowUpState: vi.fn(),
  nextReporterStates: vi.fn(),
  readClientErrorIdentity: vi.fn(),
}));

vi.mock('../repo-read.js', () => ({
  selectVocByIdForRead: mocks.selectVocByIdForRead,
  selectConversationPage: mocks.selectConversationPage,
  selectVocAttachments: mocks.selectVocAttachments,
  selectAttachmentsForComments: mocks.selectAttachmentsForComments,
  selectSimilarVocCount: mocks.selectSimilarVocCount,
  selectSimilarVocItems: mocks.selectSimilarVocItems,
  selectPermissionDecisionsSeed: mocks.selectPermissionDecisionsSeed,
}));

vi.mock('../authorization.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../authorization.js')>();
  return {
    ...actual,
    actorReadScope: mocks.actorReadScope,
    actorEffectiveScope: mocks.actorEffectiveScope,
    actorTriageScope: mocks.actorTriageScope,
  };
});

vi.mock('../no-follow-up-repository.js', () => ({
  readVocFollowUpState: mocks.readVocFollowUpState,
}));

vi.mock('../transitions.js', () => ({
  nextReporterStates: mocks.nextReporterStates,
}));

vi.mock('../../platform-port/read-projections.js', () => ({
  readClientErrorIdentity: mocks.readClientErrorIdentity,
}));

import { createVocDetailReaders } from '../read/detail.js';

const WS = '10000000-0000-4000-8000-000000000001';
const MS = '10000000-0000-4000-8000-000000000002';
const VOC_ID = '10000000-0000-4000-8000-000000000003';
const REPORTER = '10000000-0000-4000-8000-000000000004';
const OPERATOR = '10000000-0000-4000-8000-000000000005';
const CREATED = new Date('2026-11-20T00:00:00.000Z');
const UPDATED = new Date('2026-11-20T00:05:00.000Z');
const POSTPONED = new Date('2026-11-20T00:03:00.000Z');

function makeRow(postponedAt: Date | null) {
  return {
    id: VOC_ID,
    workspaceId: WS,
    displayId: 'VOC-001',
    title: 'Sample VOC',
    primaryManagedSystemId: MS,
    analyticsAreaId: null,
    reporterId: REPORTER,
    ownerUserId: null,
    ownerTeamId: null,
    severity: null,
    reporterFacingStatus: 'received' as const,
    triageState: 'untriaged' as const,
    triageStateReviewPostponedAt: postponedAt,
    sourceContext: 'direct_use' as const,
    traceId: null,
    descriptionRichContent: { type: 'doc', content: [] },
    createdAt: CREATED,
    updatedAt: UPDATED,
  };
}

function makeReaders() {
  return createVocDetailReaders({
    db: {} as never,
    checkService: {
      checkCapability: vi.fn().mockResolvedValue({ allow: false, reason: 'no_grant' }),
    } as never,
    entityLinksService: {
      listLinks: vi.fn().mockResolvedValue([]),
      readVocFollowUp: vi.fn().mockResolvedValue({ findingRef: null, taskRef: null }),
    } as never,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.selectConversationPage.mockResolvedValue({ entries: [], hasMore: false, nextCursor: null });
  mocks.selectVocAttachments.mockResolvedValue([]);
  mocks.selectAttachmentsForComments.mockResolvedValue(new Map());
  mocks.selectSimilarVocCount.mockResolvedValue(0);
  mocks.selectSimilarVocItems.mockResolvedValue([]);
  mocks.selectPermissionDecisionsSeed.mockResolvedValue(null);
  mocks.readVocFollowUpState.mockResolvedValue(undefined);
  mocks.nextReporterStates.mockResolvedValue({ allowed: ['reviewing'], forbidden: {} });
  mocks.readClientErrorIdentity.mockResolvedValue(null);
});

describe('detail review_postponed_at projection (#4888)', () => {
  it('getVocDetail includes review_postponed_at timestamp and null for a reader with voc.read ∩ voc.triage', async () => {
    mocks.actorReadScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS] });
    mocks.actorEffectiveScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS] });
    mocks.actorTriageScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS] });
    const readers = makeReaders();
    const actor = { actor_id: OPERATOR, workspace_id: WS, role_level: 'developer' as const };

    mocks.selectVocByIdForRead.mockResolvedValue(makeRow(POSTPONED));
    const postponedEnvelope = (await readers.getVocDetail({ actor, vocId: VOC_ID })).envelope;
    expect(postponedEnvelope).toHaveProperty('review_postponed_at', POSTPONED.toISOString());

    mocks.selectVocByIdForRead.mockResolvedValue(makeRow(null));
    const notPostponedEnvelope = (await readers.getVocDetail({ actor, vocId: VOC_ID })).envelope;
    expect(notPostponedEnvelope).toHaveProperty('review_postponed_at', null);
  });

  it('composeDetailEnvelope omits review_postponed_at even for a reader with voc.read ∩ voc.triage', async () => {
    mocks.actorReadScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS] });
    mocks.actorEffectiveScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS] });
    mocks.actorTriageScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: [MS] });
    const readers = makeReaders();
    const actor = { actor_id: OPERATOR, workspace_id: WS, role_level: 'developer' as const };

    mocks.selectVocByIdForRead.mockResolvedValue(makeRow(POSTPONED));
    const postponedEnvelope = await readers.composeDetailEnvelope({
      tx: {} as never,
      actor,
      vocId: VOC_ID,
    });
    expect(postponedEnvelope).not.toHaveProperty('review_postponed_at');

    mocks.selectVocByIdForRead.mockResolvedValue(makeRow(null));
    const notPostponedEnvelope = await readers.composeDetailEnvelope({
      tx: {} as never,
      actor,
      vocId: VOC_ID,
    });
    expect(notPostponedEnvelope).not.toHaveProperty('review_postponed_at');
  });

  it.each([
    {
      label: 'reporter arm (no read, no triage)',
      actorId: REPORTER,
      read: [],
      effective: [],
      triage: [],
    },
    {
      label: 'reader with voc.read without voc.triage',
      actorId: OPERATOR,
      read: [MS],
      effective: [MS],
      triage: [],
    },
    {
      label: 'reporter with voc.triage without voc.read',
      actorId: REPORTER,
      read: [],
      effective: [MS],
      triage: [MS],
    },
    {
      label: 'summary (voc.triage without voc.read, not reporter)',
      actorId: OPERATOR,
      read: [],
      effective: [MS],
      triage: [MS],
    },
  ])(
    'omits review_postponed_at key (not null) for $label on both read and post-write paths',
    async ({ actorId, read, effective, triage }) => {
      mocks.selectVocByIdForRead.mockResolvedValue(makeRow(POSTPONED));
      mocks.actorReadScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: read });
      mocks.actorEffectiveScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: effective });
      mocks.actorTriageScope.mockResolvedValue({ kind: 'scoped', managedSystemIds: triage });
      const readers = makeReaders();
      const actor = { actor_id: actorId, workspace_id: WS, role_level: 'developer' as const };

      const readRes = await readers.getVocDetail({ actor, vocId: VOC_ID });
      expect(readRes.envelope).not.toHaveProperty('review_postponed_at');

      const writeRes = await readers.composeDetailEnvelope({ tx: {} as never, actor, vocId: VOC_ID });
      expect(writeRes).not.toHaveProperty('review_postponed_at');
    },
  );
});
