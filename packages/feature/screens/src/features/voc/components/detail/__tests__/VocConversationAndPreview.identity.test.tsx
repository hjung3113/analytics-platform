import type { ConversationEntry, VocDetailEnvelope } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  actorsState: {
    isPending: false,
    isError: false,
    actors: [] as Array<{
      id: string;
      display_name: string;
      email: string;
      role_level: 'admin' | 'developer' | 'user';
      actor_type: 'internal_member' | 'system';
    }>,
  },
  vocDetail: { data: undefined as VocDetailEnvelope | undefined, isLoading: false, isError: false, error: null },
  signedIn: { data: undefined as { id: string; display_name: string } | undefined, isLoading: false, isError: false },
  meBridge: { data: undefined as { actor: { id: string; display_name: string; email: string; role_level: 'admin' | 'developer' | 'user' } } | undefined },
}));

vi.mock('../../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => mocks.actorsState,
}));
vi.mock('../../../../../lib/cross-system/useVocDetail', () => ({
  useVocDetail: () => mocks.vocDetail,
}));
vi.mock('../../../../../lib/cross-system/useSignedInActor', () => ({
  useSignedInActor: () => mocks.signedIn,
}));
vi.mock('../../../../../lib/cross-system/useMentionLabelResolver', () => ({
  useMentionLabelResolver: () => () => null,
}));
vi.mock('../../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/me')>()),
  useMeBridge: () => mocks.meBridge,
}));
vi.mock('../../../hooks/useVocConversation', () => ({
  useVocConversation: () => ({
    data: undefined,
    hasNextPage: false,
    isFetchingNextPage: false,
    isError: false,
    isFetchNextPageError: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
}));
vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichContentRenderer: () => <div data-testid="rce" />,
  };
});

import { ComposerPublicPreview } from '../ComposerPublicPreview';
import { ComposerReplyPreview } from '../ComposerReplyPreview';
import { NoFollowUpSection } from '../NoFollowUpSection';
import { ReporterStatusChangeBlock } from '../ReporterStatusChangeBlock';
import { TimelineEntry } from '../TimelineEntry';
import { ReporterVocDetail } from '../../reporter/ReporterVocDetail';

const ACTOR_A = '11111111-1111-4111-8111-111111111111';
const ACTOR_B = '22222222-2222-4222-8222-222222222222';
const VOC_ID = '33333333-3333-4333-8333-333333333333';
const BARE_UUID = '99999999-9999-4999-8999-999999999999';

const INVALID_NAMES = [
  ['blank', ''],
  ['whitespace-only', '   '],
  ['own ID', ACTOR_A],
  ['bare UUID', BARE_UUID],
] as const;

const BASE_ENTRY: ConversationEntry = {
  id: 'entry-1',
  actor_id: ACTOR_A,
  kind: 'public_update',
  visibility: 'public',
  body_rich_content: {},
  created_at: '2026-05-01T00:00:00Z',
  attachments: [],
};

const BASE_VOC = {
  id: VOC_ID,
  display_id: 'VOC-0100',
  title: '테스트 VOC',
  reporter_id: ACTOR_A,
  reporter_facing_status: 'received',
  created_at: '2026-05-01T00:00:00Z',
  updated_at: '2026-05-01T00:00:00Z',
  description_rich_content: { type: 'doc', content: [] },
  attachments: [],
  conversation_timeline: [
    { ...BASE_ENTRY, id: 'e-other', actor_id: ACTOR_B },
  ],
  conversation_page: { has_more: false },
  linked_execution: { trails: [] },
  links: [],
} as unknown as VocDetailEnvelope;

function withClient(node: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { client, element: <QueryClientProvider client={client}>{node}</QueryClientProvider> };
}

describe('VOC row 24 — NoFollowUpSection, TimelineEntry, ReporterVocDetail, and preview identity (#4085)', () => {
  beforeEach(() => {
    mocks.actorsState.isPending = false;
    mocks.actorsState.isError = false;
    mocks.actorsState.actors = [];
  });

  describe('NoFollowUpSection', () => {
    const decisionState = {
      decision: {
        decision: 'no_follow_up' as const,
        actor_id: ACTOR_A,
        reason: '이미 조치됨',
        decided_at: '2026-10-16T00:00:00.000Z',
      },
      can_record: false,
      can_withdraw: false,
    };

    it('shows «…» while pending and updates on late response to name, login ID, or «이름 확인 불가» without raw UUID', () => {
      const { client, element } = withClient(
        <NoFollowUpSection
          vocId={VOC_ID}
          state={decisionState}
          canTriage={false}
          actorNames={new Map()}
          actorsById={new Map()}
          actorDirectoryState="pending"
        />,
      );
      const view = render(element);
      expect(screen.getByText('…')).toBeInTheDocument();
      expect(view.container.textContent).not.toContain(ACTOR_A);

      view.rerender(
        <QueryClientProvider client={client}>
          <NoFollowUpSection
            vocId={VOC_ID}
            state={decisionState}
            canTriage={false}
            actorNames={new Map([[ACTOR_A, '   ']])}
            actorsById={new Map([[ACTOR_A, { display_name: '   ', email: 'decider.login@example.test' }]])}
            actorDirectoryState="ready"
          />
        </QueryClientProvider>,
      );
      expect(screen.getByText('decider.login')).toBeInTheDocument();
      expect(view.container.textContent).not.toContain('decider.login@example.test');
      expect(view.container.textContent).not.toContain(ACTOR_A);
    });

    it.each(INVALID_NAMES)('replaces %s actor name with «이름 확인 불가» and never shows raw UUID', (_kind, rawName) => {
      const { element } = withClient(
        <NoFollowUpSection
          vocId={VOC_ID}
          state={decisionState}
          canTriage={false}
          actorNames={new Map([[ACTOR_A, rawName]])}
          actorsById={new Map([[ACTOR_A, { display_name: rawName, email: '' }]])}
          actorDirectoryState="ready"
        />,
      );
      const { container } = render(element);
      expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
      expect(container.textContent).not.toContain(ACTOR_A);
      expect(container.textContent).not.toContain(BARE_UUID);
    });
  });

  describe('TimelineEntry', () => {
    it('draws empty dashed circle with «…» while pending and updates on late response', () => {
      const view = render(
        <TimelineEntry entry={BASE_ENTRY} actorDirectoryState="pending" />,
      );
      expect(screen.getByText('…')).toBeInTheDocument();
      expect(view.container.querySelector('.border-dashed')).not.toBeNull();
      expect(screen.queryByText('이름 확인 불가')).not.toBeInTheDocument();

      view.rerender(
        <TimelineEntry
          entry={BASE_ENTRY}
          actor={{ display_name: '김답변', email: 'reply.kim@example.test' }}
          actorDirectoryState="ready"
        />,
      );
      expect(screen.getByText('김답변')).toBeInTheDocument();
      expect(view.container.querySelector('.border-dashed')).toBeNull();
    });

    it.each(INVALID_NAMES)('falls back to login ID or empty dashed circle «이름 확인 불가» when display_name is %s', (_kind, rawName) => {
      const view = render(
        <TimelineEntry
          entry={BASE_ENTRY}
          actorDisplayName={rawName}
          actor={{ display_name: rawName, email: 'author.login@example.test' }}
          actorDirectoryState="ready"
        />,
      );
      expect(screen.getByText('author.login')).toBeInTheDocument();
      expect(view.container.textContent).not.toContain('author.login@example.test');
      expect(view.container.textContent).not.toContain(BARE_UUID);

      view.rerender(
        <TimelineEntry
          entry={BASE_ENTRY}
          actorDisplayName={rawName}
          actor={{ display_name: rawName, email: '' }}
          actorDirectoryState="ready"
        />,
      );
      expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
      expect(view.container.querySelector('.border-dashed')).not.toBeNull();
      expect(screen.queryByText('이')).not.toBeInTheDocument();
    });
  });

  describe('ReporterVocDetail', () => {
    it('passes pending state and email fallback into ConversationTimeline and updates on late response', () => {
      mocks.vocDetail = { data: BASE_VOC, isLoading: false, isError: false, error: null };
      mocks.signedIn = { data: { id: ACTOR_A, display_name: '신고자본인' }, isLoading: false, isError: false };
      mocks.meBridge = {
        data: { actor: { id: ACTOR_A, display_name: '신고자본인', email: 'reporter@example.test', role_level: 'user' } },
      };
      mocks.actorsState.isPending = true;
      mocks.actorsState.actors = [];

      const { client, element } = withClient(<ReporterVocDetail vocId={VOC_ID} />);
      const view = render(element);
      expect(screen.getByText('…')).toBeInTheDocument();
      expect(view.container.querySelector('.border-dashed')).not.toBeNull();

      mocks.actorsState.isPending = false;
      mocks.actorsState.actors = [
        { id: ACTOR_B, display_name: BARE_UUID, email: 'operator.login@example.test', role_level: 'developer', actor_type: 'internal_member' },
      ];
      view.rerender(
        <QueryClientProvider client={client}>
          <ReporterVocDetail vocId={VOC_ID} />
        </QueryClientProvider>,
      );

      expect(screen.getByText('operator.login')).toBeInTheDocument();
      expect(view.container.textContent).not.toContain(BARE_UUID);
      expect(view.container.textContent).not.toContain('operator.login@example.test');
    });
  });

  describe('Preview components (ReporterStatusChangeBlock, ComposerPublicPreview, ComposerReplyPreview)', () => {
    it.each(INVALID_NAMES)('shows empty dashed circle + «이름 확인 불가» (not «—» or initial «이») when owner display_name is %s', (_kind, rawName) => {
      const publicView = render(
        <ComposerPublicPreview
          voc={BASE_VOC}
          owner={{ id: ACTOR_A, display_name: rawName }}
          nextStatus="received"
          draftDoc={null}
        />,
      );
      expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
      expect(publicView.container.querySelector('.border-dashed')).not.toBeNull();
      expect(screen.queryByText('이')).not.toBeInTheDocument();
      expect(publicView.container.textContent).not.toContain(BARE_UUID);
      publicView.unmount();

      const replyView = render(
        <ComposerReplyPreview
          voc={BASE_VOC}
          owner={{ id: ACTOR_A, display_name: rawName }}
          reporter={{ id: ACTOR_B, display_name: '신고자' }}
          draftDoc={null}
        />,
      );
      expect(replyView.container.textContent).toContain('이름 확인 불가 · 방금');
      expect(replyView.container.querySelector('.border-dashed')).not.toBeNull();
      expect(replyView.container.textContent).not.toContain(BARE_UUID);
      replyView.unmount();

      const statusView = render(
        <ReporterStatusChangeBlock
          voc={BASE_VOC}
          owner={{ id: ACTOR_A, display_name: rawName }}
          nextStatus="received"
          onChangeStatus={() => undefined}
          draftDoc={null}
        />,
      );
      expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
      expect(statusView.container.querySelector('.border-dashed')).not.toBeNull();
      expect(screen.queryByText('이')).not.toBeInTheDocument();
      expect(statusView.container.textContent).not.toContain(BARE_UUID);
    });

    it('falls back to login ID in previews when display_name is unusable and email is present', () => {
      const { container } = render(
        <ComposerPublicPreview
          voc={BASE_VOC}
          owner={{ id: ACTOR_A, display_name: '   ', email: 'preview.owner@example.test' }}
          nextStatus="received"
          draftDoc={null}
        />,
      );
      expect(screen.getByText('preview.owner')).toBeInTheDocument();
      expect(container.textContent).not.toContain('preview.owner@example.test');
    });
  });
});
