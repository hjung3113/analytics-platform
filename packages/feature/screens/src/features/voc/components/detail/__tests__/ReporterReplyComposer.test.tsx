// ReporterReplyComposer.test.tsx — TDD RED
// Tests:
//   1. reply submission: renders and gives the draft and read version to the mutation
//   2. reporter visibility: only reporter sees this composer per useComposerVisibility
//
// C5.3 of slice3 #21.
// Prototype ref: docs/design/history/feedbackops-prototype/screen-voc.jsx:415-468
//   Reply variant is the same shell minus ReporterStatusChangeBlock.

import { fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Module mocks ─────────────────────────────────────────────────────────────

const mockMutate = vi.fn();

vi.mock('../../../hooks/useVocReporterReplyMutation', () => ({
  useVocReporterReplyMutation: vi.fn(({ onSuccess }: { onSuccess?: (data: unknown, vars: object) => void } = {}) => ({
    mutate: mockMutate.mockImplementation((_vars: unknown) => {
      onSuccess?.(undefined, {});
    }),
    isPending: false,
    isError: false,
    error: null,
  })),
}));

// Mock RichEditor to avoid TipTap JSDOM issues.
vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichEditor: ({
      onChange,
      'data-testid': testId,
    }: {
      onChange?: (doc: import('@ap/ui').TipTapDoc) => void;
      'data-testid'?: string;
    }) =>
      React.createElement('div', {
        'data-testid': testId ?? 'rich-editor',
        role: 'textbox',
        onClick: () =>
          onChange?.({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
          }),
      }),
  };
});

import type { MeResponse } from '../../../../../lib/auth/useMe';
import type { VocDetailEnvelope } from '@ap/feature-shared';
import { ReporterReplyComposer } from '../ReporterReplyComposer';
import { makeQueryWrapper } from '../../../../../test/query-wrapper';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const REPORTER_ID = '00000000-0000-0000-0000-000000000001';
const ADMIN_ID = '00000000-0000-0000-0000-000000000002';

const BASE_VOC: VocDetailEnvelope = {
  id: 'voc-uuid-2222',
  display_id: 'VOC-0002',
  title: '테스트 VOC 리플라이',
  primary_managed_system_id: 'ms-uuid-1111',
  analytics_area_id: null,
  reporter_id: REPORTER_ID,
  owner_user_id: ADMIN_ID,
  owner_team_id: null,
  severity: 'medium',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-05-01T00:00:00Z',
  updated_at: '2026-05-01T00:00:00Z',
  similar_count: 0,
  description_rich_content: { type: 'doc', content: [] },
  next_actions: [],
  next_reporter_states: { allowed: [], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null },
  conversation_timeline: [],
  conversation_page: { has_more: false },
  permission_decisions: {},
} as unknown as VocDetailEnvelope;

const ME_REPORTER: MeResponse = {
  actor: {
    id: REPORTER_ID,
    external_id: 'reporter-1',
    email: 'reporter@platform.local',
    display_name: '리포터',
    role_level: 'user',
  },
  workspace_id: 'ws-1111',
};

const ME_ADMIN: MeResponse = {
  actor: {
    id: ADMIN_ID,
    external_id: 'admin-1',
    email: 'admin@platform.local',
    display_name: '관리자',
    role_level: 'admin',
  },
  workspace_id: 'ws-1111',
};

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('<ReporterReplyComposer>', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('signals public after a successful Reporter Reply', () => {
    const onPosted = vi.fn();
    render(<ReporterReplyComposer voc={BASE_VOC} me={ME_REPORTER} onPosted={onPosted} />, {
      wrapper: makeQueryWrapper(),
    });
    expect(onPosted).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('textbox'));
    fireEvent.click(screen.getByRole('button', { name: '답글 보내기' }));

    expect(onPosted).toHaveBeenCalledWith('public');
  });

  it('uses 신고자 as the fallback identity in the reply preview', async () => {
    render(<ReporterReplyComposer voc={BASE_VOC} me={ME_REPORTER} />, { wrapper: makeQueryWrapper() });

    fireEvent.click(screen.getByRole('button', { name: '미리보기' }));

    expect(await screen.findByText(/신고자 ·/)).toBeInTheDocument();
  });

  it('submits the reply draft with the version from the VOC read', () => {
    render(<ReporterReplyComposer voc={BASE_VOC} me={ME_REPORTER} />, { wrapper: makeQueryWrapper() });
    expect(screen.getByTestId('reporter-reply-composer')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('textbox'));
    fireEvent.click(screen.getByRole('button', { name: '답글 보내기' }));

    expect(mockMutate).toHaveBeenCalledWith(expect.objectContaining({
      vocId: BASE_VOC.id,
      ifMatch: BASE_VOC.updated_at,
      body: {
        body_rich_content: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
        },
        attachment_ids: [],
      },
    }));
  });

  it('renders for any actor it is given — the Reporter-only gate is owned by <ComposerSection>', () => {
    // This presentational composer is unguarded. Only the VOC's Reporter is offered the Reply
    // tab (useComposerVisibility: actor.id === voc.reporter_id, any role), so an Admin on
    // someone else's VOC never reaches it in the app.
    render(<ReporterReplyComposer voc={BASE_VOC} me={ME_REPORTER} />, { wrapper: makeQueryWrapper() });
    expect(screen.getByTestId('reporter-reply-composer')).toBeInTheDocument();

    render(<ReporterReplyComposer voc={BASE_VOC} me={ME_ADMIN} />, { wrapper: makeQueryWrapper() });
    expect(screen.getAllByTestId('reporter-reply-composer')).toHaveLength(2);
  });

  it('disables Send reply for a whitespace-only draft without calling the mutation', () => {
    render(
      <ReporterReplyComposer
        voc={BASE_VOC}
        me={ME_REPORTER}
        draftDoc={{
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '   ' }] }],
        }}
      />,
      { wrapper: makeQueryWrapper() },
    );

    expect(screen.getByTestId('reporter-reply-composer')).toBeInTheDocument();
    const send = screen.getByRole('button', { name: /답글 보내기/ });
    expect(send).toBeDisabled();
    fireEvent.click(send);
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it('enables Send reply for a text draft', () => {
    render(
      <ReporterReplyComposer
        voc={BASE_VOC}
        me={ME_REPORTER}
        draftDoc={{
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'reply' }] }],
        }}
      />,
      { wrapper: makeQueryWrapper() },
    );

    expect(screen.getByTestId('reporter-reply-composer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /답글 보내기/ })).not.toBeDisabled();
  });
});
