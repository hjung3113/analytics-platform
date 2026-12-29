// PublicUpdateComposer.test.tsx — TDD RED
// Tests:
//   1. body+status path: when nextStatus !== currentStatus, renders ReporterStatusChangeBlock
//   2. body-only path: when nextStatus === currentStatus, ReporterStatusChangeBlock still renders
//      (it's always shown in public update — user controls the status picker)
//   3. Publish disabled when gate blocks the staged next status
//
// C5.2 of slice3 #21.
// Prototype ref: docs/design/history/feedbackops-prototype/screen-voc.jsx:415-468

import type { PublicUpdateSuccess } from '../../../hooks/useVocPublicUpdateMutation';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Module mocks ─────────────────────────────────────────────────────────────

const mutationMock = vi.hoisted(() => ({
  mutate: vi.fn(),
  onSuccess: undefined as ((data: PublicUpdateSuccess) => void) | undefined,
}));

vi.mock('../../../hooks/useVocPublicUpdateMutation', () => ({
  useVocPublicUpdateMutation: vi.fn((args: { onSuccess?: (data: PublicUpdateSuccess, vars: { vocId: string }) => void }) => {
    // The mutation hook always hands the sent variables back.
    mutationMock.onSuccess = (data) => args.onSuccess?.(data, { vocId: data.voc.id });
    return {
      mutate: mutationMock.mutate,
      isPending: false,
      isError: false,
      error: null,
    };
  }),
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
import { type VocDetailEnvelope, vocSummaryEnvelopeSchema } from '@ap/feature-shared';
import { PublicUpdateComposer } from '../PublicUpdateComposer';
import { makeQueryWrapper } from '../../../../../test/query-wrapper';

async function chooseReporterStatus(label: string): Promise<void> {
  fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
  fireEvent.click(await screen.findByRole('option', { name: label }));
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

const REPORTER_ID = '00000000-0000-0000-0000-000000000001';
const ADMIN_ID = '00000000-0000-0000-0000-000000000002';

const BASE_VOC: VocDetailEnvelope = {
  id: '00000000-0000-0000-0000-000000000111',
  display_id: 'VOC-0001',
  title: '테스트 VOC 제목',
  primary_managed_system_id: '00000000-0000-0000-0000-000000000222',
  analytics_area_id: null,
  reporter_id: REPORTER_ID,
  owner_user_id: ADMIN_ID,
  owner_team_id: null,
  severity: 'high',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-05-01T00:00:00Z',
  updated_at: '2026-05-01T00:00:00Z',
  similar_count: 0,
  similar: { items: [] },
  attachments: [],
  attachment_count: 0,
  description_rich_content: { type: 'doc', content: [] },
  next_actions: [],
  next_reporter_states: { allowed: ['reviewing'], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null },
  conversation_timeline: [],
  conversation_page: { has_more: false },
  permission_decisions: {},
};

const UPDATED_VOC: VocDetailEnvelope = {
  ...BASE_VOC,
  reporter_facing_status: 'reviewing',
  updated_at: '2026-05-01T00:01:00Z',
  next_reporter_states: { allowed: ['assigned'], forbidden: {} },
};

const SUMMARY_VOC = vocSummaryEnvelopeSchema.parse({
  id: BASE_VOC.id,
  display_id: BASE_VOC.display_id,
  primary_managed_system_id: BASE_VOC.primary_managed_system_id,
  reporter_facing_status: 'reviewing',
  created_at: BASE_VOC.created_at,
  permission_decisions: {
    _self: {
      state: 'request_access',
      requestable_permission: {
        permission: 'voc.read',
        managed_system_id: BASE_VOC.primary_managed_system_id,
        reason_required: true,
      },
    },
  },
});

const PUBLIC_UPDATE_ENVELOPE: PublicUpdateSuccess = {
  public_update: {
    id: '00000000-0000-0000-0000-000000000333',
    voc_id: BASE_VOC.id,
    body_rich_content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    },
    reporter_facing_status_before: 'received',
    reporter_facing_status_after: 'reviewing',
    skip_public_update: false,
    skip_reason: null,
    created_at: '2026-05-01T00:01:00Z',
  },
  voc: UPDATED_VOC,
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

function present<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('expected a value, got none');
  return value;
}

describe('<PublicUpdateComposer>', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mutationMock.onSuccess = undefined;
  });

  it('signals public only after a successful Public Update', () => {
    const onPosted = vi.fn();
    render(<PublicUpdateComposer voc={BASE_VOC} me={ME_ADMIN} onPosted={onPosted} />, {
      wrapper: makeQueryWrapper(),
    });
    fireEvent.click(screen.getByRole('textbox'));
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    expect(onPosted).not.toHaveBeenCalled();

    act(() => mutationMock.onSuccess?.(PUBLIC_UPDATE_ENVELOPE));

    expect(onPosted).toHaveBeenCalledWith('public');
  });

  it('renders ReporterStatusChangeBlock for body+status path (status change)', () => {
    render(<PublicUpdateComposer voc={BASE_VOC} me={ME_ADMIN} />, { wrapper: makeQueryWrapper() });
    // ReporterStatusChangeBlock should always be visible in the public composer.
    expect(screen.getByTestId('reporter-status-change-block')).toBeInTheDocument();
  });

  it('renders ReporterStatusChangeBlock for body-only path (status unchanged)', () => {
    // VOC with no allowed transitions — status picker stays at current value.
    const vocNoTransitions = {
      ...BASE_VOC,
      next_reporter_states: { allowed: [], forbidden: {} },
    } as unknown as VocDetailEnvelope;

    render(<PublicUpdateComposer voc={vocNoTransitions} me={ME_ADMIN} />, {
      wrapper: makeQueryWrapper(),
    });
    expect(screen.getByTestId('reporter-status-change-block')).toBeInTheDocument();
  });

  it('disables Publish when reporter_status_gate.blocking_for includes nextStatus', () => {
    const vocGated = {
      ...BASE_VOC,
      reporter_status_gate: {
        blocking_for: ['received'], // blocks the current/default status
        reason: 'Task is still in review',
      },
    } as unknown as VocDetailEnvelope;

    render(<PublicUpdateComposer voc={vocGated} me={ME_ADMIN} />, { wrapper: makeQueryWrapper() });

    // The Publish button must be disabled when gate blocks the staged next status.
    const publishBtn = screen.getByRole('button', { name: /답변 공개/ });
    expect(publishBtn).toBeDisabled();
  });

  it('disables Publish for a whitespace-only draft without calling the mutation', () => {
    render(
      <PublicUpdateComposer
        voc={BASE_VOC}
        me={ME_ADMIN}
        draftDoc={{
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '   ' }] }],
        }}
      />,
      { wrapper: makeQueryWrapper() },
    );

    expect(screen.getByTestId('public-update-composer')).toBeInTheDocument();
    const publish = screen.getByRole('button', { name: /^답변 공개$/ });
    expect(publish).toBeDisabled();
    publish.click();
    expect(mutationMock.mutate).not.toHaveBeenCalled();
  });

  it('enables Publish for a text draft', () => {
    render(
      <PublicUpdateComposer
        voc={BASE_VOC}
        me={ME_ADMIN}
        draftDoc={{
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'update' }] }],
        }}
      />,
      { wrapper: makeQueryWrapper() },
    );

    expect(screen.getByTestId('public-update-composer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^답변 공개$/ })).not.toBeDisabled();
  });

  it('shows the new current status once the detail re-read resolves, not from the POST response', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    let resolveDetailRefetch: (voc: VocDetailEnvelope) => void = vi.fn();
    const delayedDetailRefetch = vi.fn(
      () =>
        new Promise<VocDetailEnvelope>((resolve) => {
          resolveDetailRefetch = resolve;
        }),
    );

    function CachedComposer() {
      const { data: voc } = useQuery({
        queryKey: ['voc', BASE_VOC.id],
        queryFn: delayedDetailRefetch,
        initialData: BASE_VOC,
        staleTime: Number.POSITIVE_INFINITY,
      });
      return <PublicUpdateComposer voc={voc} me={ME_ADMIN} />;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <CachedComposer />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('textbox'));
    await chooseReporterStatus('검토 중');
    fireEvent.click(screen.getByRole('button', { name: /^답변 공개$/ }));

    expect(mutationMock.mutate).toHaveBeenCalledTimes(1);
    await React.act(async () => {
      // The mocked hook stands in for useVocPublicUpdateMutation, which invalidates
      // ['voc', id] before it calls the composer's onSuccess.
      void queryClient.invalidateQueries({ queryKey: ['voc', BASE_VOC.id] });
      mutationMock.onSuccess?.(PUBLIC_UPDATE_ENVELOPE);
    });

    await waitFor(() => {
      expect(delayedDetailRefetch).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue(
        'reviewing',
      );
    });
    // Until the re-read resolves, the current status is still the detail's, not the POST's.
    expect(queryClient.getQueryData(['voc', BASE_VOC.id])).toEqual(BASE_VOC);
    expect(screen.queryByText('공개 상태는 그대로 유지됩니다.')).not.toBeInTheDocument();

    await React.act(async () => {
      resolveDetailRefetch(UPDATED_VOC);
    });

    await waitFor(() => {
      expect(screen.getByText('공개 상태는 그대로 유지됩니다.')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    await waitFor(() => {
      // The "(현재)" marker tracks the re-read detail, and that option is the one
      // selected — nextStatus came from data.voc and the marker from the GET.
      const currentOption = screen.getByRole('option', {
        name: '검토 중 (현재)',
      });
      expect(currentOption).toHaveAttribute('aria-selected', 'true');
    });
    expect(queryClient.getQueryData(['voc', BASE_VOC.id])).toEqual(UPDATED_VOC);
  });

  it('handles a summary success response without crashing or writing it to the detail cache', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    render(<PublicUpdateComposer voc={BASE_VOC} me={ME_ADMIN} />, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    });

    fireEvent.click(screen.getByRole('textbox'));
    await chooseReporterStatus('검토 중');
    fireEvent.click(screen.getByRole('button', { name: /^답변 공개$/ }));

    expect(mutationMock.mutate).toHaveBeenCalledTimes(1);
    await React.act(async () => {
      mutationMock.onSuccess?.({ ...PUBLIC_UPDATE_ENVELOPE, voc: SUMMARY_VOC });
    });

    expect(queryClient.getQueryData(['voc', BASE_VOC.id])).toBeUndefined();
    expect(screen.getByTestId('public-update-composer')).toBeInTheDocument();
  });

  // ── #356: staged status goes stale when another actor moves the VOC ──────────
  //
  // Reproduced before the fix: nextStatus stayed 'reviewing', the child rendered
  // its red Callout, Publish stayed enabled, and the click sent
  // next_reporter_facing_status: 'reviewing' — a pair absent from the transition
  // matrix, so the server answered `validation.failed` and the user saw an opaque
  // toast. Per the #356 verdict the staged value is NOT resynced; submit is
  // blocked instead.

  const STALE_DRAFT = {
    type: 'doc' as const,
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'update' }] }],
  };

  // Another actor moved the VOC to 'progress'. Same voc.id, so the prevVocIdRef
  // resync does not fire. (progress → reviewing is absent from the seed matrix.)
  const MOVED_VOC = {
    ...BASE_VOC,
    reporter_facing_status: 'progress',
    updated_at: '2026-05-01T00:05:00Z',
    next_reporter_states: {
      allowed: ['prep', 'resolved', 'closed'],
      forbidden: { received: '다시 접수 상태로 돌릴 수 없습니다.' },
    },
  } as unknown as VocDetailEnvelope;

  async function renderThenMoveVoc() {
    const { rerender } = render(
      <PublicUpdateComposer voc={BASE_VOC} me={ME_ADMIN} draftDoc={STALE_DRAFT} />,
      { wrapper: makeQueryWrapper() },
    );
    await chooseReporterStatus('검토 중');
    rerender(<PublicUpdateComposer voc={MOVED_VOC} me={ME_ADMIN} draftDoc={STALE_DRAFT} />);
  }

  it('keeps the staged status instead of silently resyncing it to the moved VOC', async () => {
    await renderThenMoveVoc();

    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('reviewing');
    // The choice is still presented as pending, not quietly dropped: the footer
    // hint would read "그대로 유지됩니다" if nextStatus had been resynced.
    expect(screen.getByText('로 함께 공개')).toBeInTheDocument();
    expect(screen.queryByText('공개 상태는 그대로 유지됩니다.')).not.toBeInTheDocument();
  });

  it('blocks Publish when the staged status is no longer an allowed transition', async () => {
    await renderThenMoveVoc();

    const publish = screen.getByRole('button', { name: /^답변 공개$/ });
    expect(publish).toBeDisabled();

    fireEvent.click(publish);
    expect(mutationMock.mutate).not.toHaveBeenCalled();
  });

  it('blocks the PreviewModal Publish for a stale staged status too', async () => {
    await renderThenMoveVoc();

    fireEvent.click(screen.getByRole('button', { name: /^미리보기/ }));
    const modalPublish = screen
      .getAllByRole('button', { name: /^답변 공개$/ })
      .find((btn) => btn.closest('[role="dialog"]') != null);
    expect(modalPublish).toBeDefined();
    expect(modalPublish).toBeDisabled();

    fireEvent.click(present(modalPublish));
    expect(mutationMock.mutate).not.toHaveBeenCalled();
  });

  it('tells the user the current status changed rather than blaming their choice', async () => {
    await renderThenMoveVoc();

    expect(screen.getByText('선택한 상태로는 더 이상 전환할 수 없습니다')).toBeInTheDocument();
    // The copy must name both statuses — which one it moved to, and which one is
    // now unreachable — or the user cannot tell what to pick instead.
    const reason = screen.getByTestId('reporter-status-forbidden-reason').textContent ?? '';
    expect(reason).toContain('처리 중');
    expect(reason).toContain('검토 중');
    expect(reason).toContain('다시 선택');
  });

  it('re-enables Publish once the user picks an allowed transition', async () => {
    await renderThenMoveVoc();

    await chooseReporterStatus('해결됨');

    expect(
      screen.queryByText('선택한 상태로는 더 이상 전환할 수 없습니다'),
    ).not.toBeInTheDocument();
    const publish = screen.getByRole('button', { name: /^답변 공개$/ });
    expect(publish).not.toBeDisabled();

    fireEvent.click(publish);
    expect(mutationMock.mutate).toHaveBeenCalledTimes(1);
    expect(mutationMock.mutate.mock.calls[0]?.[0]).toMatchObject({
      ifMatch: MOVED_VOC.updated_at,
      body: { next_reporter_facing_status: 'resolved' },
    });
  });

  // ── #4801: stagedStatus keeps main rule; moves only on own publish ───────

  it('keeps staged status, shows the notice, and blocks publish when another person moves the VOC with nothing picked, before and after an own success', async () => {
    const REVIEWING_FORBID_RECEIVED = {
      ...BASE_VOC,
      reporter_facing_status: 'reviewing',
      updated_at: '2026-05-01T00:01:00Z',
      next_reporter_states: {
        allowed: ['progress'],
        forbidden: { received: '접수됨으로 되돌릴 수 없습니다.' },
      },
    } as unknown as VocDetailEnvelope;
    const PROGRESS_VOC = {
      ...BASE_VOC,
      reporter_facing_status: 'progress',
      updated_at: '2026-05-01T00:02:00Z',
      next_reporter_states: { allowed: ['prep', 'resolved'], forbidden: {} },
    } as unknown as VocDetailEnvelope;
    const RESOLVED_FORBID_PROGRESS = {
      ...BASE_VOC,
      reporter_facing_status: 'resolved',
      updated_at: '2026-05-01T00:03:00Z',
      next_reporter_states: {
        allowed: ['closed'],
        forbidden: { progress: '해결됨에서 처리 중으로 되돌릴 수 없습니다.' },
      },
    } as unknown as VocDetailEnvelope;

    const { rerender } = render(<PublicUpdateComposer voc={BASE_VOC} me={ME_ADMIN} />, {
      wrapper: makeQueryWrapper(),
    });
    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('received');

    // Another person moves VOC with nothing picked -> staged status stays, notice shows, Publish blocked.
    rerender(<PublicUpdateComposer voc={REVIEWING_FORBID_RECEIVED} me={ME_ADMIN} />);
    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('received');
    expect(screen.getByText('선택한 상태로는 더 이상 전환할 수 없습니다')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('textbox'));
    expect(screen.getByRole('button', { name: /^답변 공개$/ })).toBeDisabled();

    // Person picks an allowed status ('progress') and publishes; own publish moves stagedStatus.
    await chooseReporterStatus('처리 중');
    const publish = screen.getByRole('button', { name: /^답변 공개$/ });
    expect(publish).not.toBeDisabled();
    fireEvent.click(publish);
    act(() => {
      mutationMock.onSuccess?.({ ...PUBLIC_UPDATE_ENVELOPE, voc: PROGRESS_VOC });
    });
    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('progress');
    rerender(<PublicUpdateComposer voc={PROGRESS_VOC} me={ME_ADMIN} />);
    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('progress');
    expect(
      screen.queryByText('선택한 상태로는 더 이상 전환할 수 없습니다'),
    ).not.toBeInTheDocument();

    // Another person moves VOC again with nothing picked -> staged status ('progress') stays, notice shows, Publish blocked.
    rerender(<PublicUpdateComposer voc={RESOLVED_FORBID_PROGRESS} me={ME_ADMIN} />);
    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('progress');
    expect(screen.getByText('선택한 상태로는 더 이상 전환할 수 없습니다')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('textbox'));
    expect(screen.getByRole('button', { name: /^답변 공개$/ })).toBeDisabled();
  });

  it.each(['answer-first', 'reread-first-own', 'reread-first-newer'] as const)(
    'ends on the right status across answer and re-read orders after an own publish (%s)',
    async (order) => {
      const PROGRESS_VOC = {
        ...BASE_VOC,
        reporter_facing_status: 'progress',
        updated_at: '2026-05-01T00:05:00Z',
        next_reporter_states: { allowed: ['prep', 'resolved'], forbidden: {} },
      } as unknown as VocDetailEnvelope;
      const PREP_VOC = {
        ...BASE_VOC,
        reporter_facing_status: 'prep',
        updated_at: '2026-05-01T00:06:00Z',
        next_reporter_states: { allowed: ['resolved'], forbidden: {} },
      } as unknown as VocDetailEnvelope;

      const { rerender } = render(<PublicUpdateComposer voc={BASE_VOC} me={ME_ADMIN} />, {
        wrapper: makeQueryWrapper(),
      });
      fireEvent.click(screen.getByRole('textbox'));
      await chooseReporterStatus('검토 중');
      fireEvent.click(screen.getByRole('button', { name: /^답변 공개$/ }));

      if (order === 'answer-first') {
        act(() => {
          mutationMock.onSuccess?.(PUBLIC_UPDATE_ENVELOPE);
        });
        expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('reviewing');
        rerender(<PublicUpdateComposer voc={UPDATED_VOC} me={ME_ADMIN} />);
        expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('reviewing');
        // A later re-read from another actor does not move stagedStatus.
        rerender(<PublicUpdateComposer voc={PROGRESS_VOC} me={ME_ADMIN} />);
        expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('reviewing');
      } else if (order === 'reread-first-own') {
        rerender(<PublicUpdateComposer voc={UPDATED_VOC} me={ME_ADMIN} />);
        act(() => {
          mutationMock.onSuccess?.(PUBLIC_UPDATE_ENVELOPE);
        });
        expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('reviewing');
        // A later re-read from another actor does not move stagedStatus.
        rerender(<PublicUpdateComposer voc={PROGRESS_VOC} me={ME_ADMIN} />);
        expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('reviewing');
      } else {
        // Newer detail re-read already arrived before own publish response.
        rerender(<PublicUpdateComposer voc={PROGRESS_VOC} me={ME_ADMIN} />);
        act(() => {
          mutationMock.onSuccess?.(PUBLIC_UPDATE_ENVELOPE);
        });
        expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('progress');
        // A later re-read alone does not move stagedStatus.
        rerender(<PublicUpdateComposer voc={PREP_VOC} me={ME_ADMIN} />);
        expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('progress');
      }
    },
  );

  // ── #4801: published status against a detail read before the answer ──

  it.each([
    {
      name: 'older-reread-before-answer',
      rereadStatus: 'prep' as const,
      rereadUpdatedAt: '2026-05-01T00:00:30Z',
      answerVoc: {
        ...BASE_VOC,
        reporter_facing_status: 'resolved' as const,
        updated_at: '2026-05-01T00:01:00Z',
        next_reporter_states: {
          allowed: ['closed', 'reopened'],
          forbidden: { prep: '해결됨에서 해결 준비 중으로 되돌릴 수 없습니다.' },
        },
      } as unknown as VocDetailEnvelope,
      expectedStatus: 'resolved' as const,
    },
    {
      name: 'later-reread-before-answer',
      rereadStatus: 'closed' as const,
      rereadUpdatedAt: '2026-05-01T00:02:00Z',
      answerVoc: {
        ...BASE_VOC,
        reporter_facing_status: 'resolved' as const,
        updated_at: '2026-05-01T00:01:00Z',
        next_reporter_states: { allowed: ['closed', 'reopened'], forbidden: {} },
      } as unknown as VocDetailEnvelope,
      expectedStatus: 'closed' as const,
    },
    {
      name: 'equal-version-different-offset',
      rereadStatus: 'prep' as const,
      // Same instant as 2026-05-01T00:01:00Z, but lexicographically greater as a string.
      rereadUpdatedAt: '2026-05-01T09:01:00+09:00',
      answerVoc: {
        ...BASE_VOC,
        reporter_facing_status: 'resolved' as const,
        updated_at: '2026-05-01T00:01:00Z',
        next_reporter_states: { allowed: ['closed', 'reopened'], forbidden: {} },
      } as unknown as VocDetailEnvelope,
      expectedStatus: 'resolved' as const,
    },
    {
      name: 'summary-answer-without-updated-at',
      rereadStatus: 'prep' as const,
      rereadUpdatedAt: '2026-05-01T00:00:30Z',
      answerVoc: vocSummaryEnvelopeSchema.parse({
        ...SUMMARY_VOC,
        reporter_facing_status: 'resolved',
      }),
      expectedStatus: 'resolved' as const,
    },
  ])(
    'C5j: published status wins unless detail updated_at is later as an instant ($name)',
    async ({ rereadStatus, rereadUpdatedAt, answerVoc, expectedStatus }) => {
      const START_VOC = {
        ...BASE_VOC,
        reporter_facing_status: 'progress',
        updated_at: '2026-05-01T00:00:00Z',
        next_reporter_states: { allowed: ['prep', 'resolved'], forbidden: {} },
      } as unknown as VocDetailEnvelope;
      const REREAD_VOC = {
        ...START_VOC,
        reporter_facing_status: rereadStatus,
        updated_at: rereadUpdatedAt,
        next_reporter_states: { allowed: ['resolved', 'closed'], forbidden: {} },
      } as unknown as VocDetailEnvelope;

      const { rerender } = render(<PublicUpdateComposer voc={START_VOC} me={ME_ADMIN} />, {
        wrapper: makeQueryWrapper(),
      });
      fireEvent.click(screen.getByRole('textbox'));
      await chooseReporterStatus('해결됨');
      fireEvent.click(screen.getByRole('button', { name: /^답변 공개$/ }));

      // Detail re-read arrives before the publish answer.
      rerender(<PublicUpdateComposer voc={REREAD_VOC} me={ME_ADMIN} />);
      act(() => {
        mutationMock.onSuccess?.({
          ...PUBLIC_UPDATE_ENVELOPE,
          public_update: {
            ...PUBLIC_UPDATE_ENVELOPE.public_update,
            reporter_facing_status_after: 'resolved',
          },
          voc: answerVoc,
        });
      });

      expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue(
        expectedStatus,
      );
    },
  );
});
