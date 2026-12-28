// ProgressNotesSection.test.tsx — #377 section contracts:
//   1. Korean empty-state copy and unresolved actor fallback on both surfaces
//   2. composer renders only when canCompose is true (manage gate hint)
//   3. status_change rows render kind badge + consumer-supplied from → to badges
//   4. a 403 read maps to a permission-blocked panel, not a blank failure

import { ApiError } from '../../../../lib/api/types';
import type { FindingStatus } from '@ap/feature-shared';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Module mocks ─────────────────────────────────────────────────────────────

vi.mock('../../../../lib/api/findings-comments', () => ({
  listFindingComments: vi.fn(),
  createFindingComment: vi.fn(),
}));
vi.mock('../../../../lib/api/tasks-comments', () => ({
  listTaskComments: vi.fn(),
  createTaskComment: vi.fn(),
}));
// The composer is editor-heavy and covered through the real composer's own
// dependencies; the section's contract here is only WHEN it renders.
vi.mock('../ProgressNotesComposer', () => ({
  ProgressNotesComposer: () => <div data-testid="progress-notes-composer" />,
}));

import { listFindingComments } from '../../../../lib/api/findings-comments';
import { listTaskComments } from '../../../../lib/api/tasks-comments';
import { ProgressNotesSection } from '../ProgressNotesSection';
import { makeQueryWrapper } from '../../../../test/query-wrapper';

// Untyped items: assignable to either surface's list response.
function emptyPage() {
  return { items: [], page: { has_more: false } };
}

beforeEach(() => {
  vi.mocked(listFindingComments).mockReset();
  vi.mocked(listTaskComments).mockReset();
});

describe('<ProgressNotesSection>', () => {
  it('renders the Korean empty state and hides the composer without manage permission (finding)', async () => {
    vi.mocked(listFindingComments).mockResolvedValue(emptyPage());
    render(<ProgressNotesSection resource={{ kind: 'finding', id: 'f1' }} canCompose={false} />, {
      wrapper: makeQueryWrapper(),
    });

    expect(await screen.findByText('아직 진행 메모가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('progress-notes-composer')).not.toBeInTheDocument();
  });

  it('shows the composer when canCompose is true (task, Korean copy)', async () => {
    vi.mocked(listTaskComments).mockResolvedValue(emptyPage());
    render(<ProgressNotesSection resource={{ kind: 'task', id: 't1' }} canCompose={true} />, {
      wrapper: makeQueryWrapper(),
    });

    expect(await screen.findByText('아직 진행 메모가 없습니다.')).toBeInTheDocument();
    expect(screen.getByTestId('progress-notes-composer')).toBeInTheDocument();
  });

  it.each(['finding', 'task'] as const)(
    'uses the glossary unknown-user label for an unresolved %s note actor',
    async (kind) => {
      const id = kind === 'finding' ? 'f1' : 't1';
      const baseComment = {
        id: 'c-unresolved',
        actor_id: 'unresolved-actor',
        kind: 'note' as const,
        from_status: null,
        to_status: null,
        body_rich_content: null,
        created_at: '2026-09-01T10:00:00Z',
      };
      if (kind === 'finding') {
        vi.mocked(listFindingComments).mockResolvedValue({
          items: [{ ...baseComment, finding_id: id }],
          page: { has_more: false },
        });
      } else {
        vi.mocked(listTaskComments).mockResolvedValue({
          items: [{ ...baseComment, task_id: id }],
          page: { has_more: false },
        });
      }

      const section =
        kind === 'finding' ? (
          <ProgressNotesSection
            resource={{ kind: 'finding', id }}
            canCompose={false}
            actorNamesById={new Map<string, string>()}
          />
        ) : (
          <ProgressNotesSection
            resource={{ kind: 'task', id }}
            canCompose={false}
            actorNamesById={new Map<string, string>()}
          />
        );

      render(section, { wrapper: makeQueryWrapper() });

      expect(await screen.findByText('이름 확인 불가')).toBeInTheDocument();
    },
  );

  it('loaded values follow the current permission', async () => {
    const resource = { kind: 'task', id: 't1' } as const;
    vi.mocked(listTaskComments).mockResolvedValue({
      items: [{
        id: 'comment',
        actor_id: 'actor',
        task_id: resource.id,
        kind: 'note',
        from_status: null,
        to_status: null,
        body_rich_content: null,
        created_at: '2026-09-01T10:00:00Z',
      }],
      page: { has_more: true, cursor: 'cursor' },
    });
    const { rerender } = render(<ProgressNotesSection resource={resource} canCompose={false} />, {
      wrapper: makeQueryWrapper(),
    });
    expect(await screen.findByRole('button', { name: '이전 항목 더보기' })).toBeInTheDocument();
    rerender(<ProgressNotesSection resource={resource} canCompose={false} readDenied />);
    expect(screen.queryByRole('button', { name: '이전 항목 더보기' })).not.toBeInTheDocument();
  });

  it('renders a status_change row with the kind badge and consumer status badges', async () => {
    vi.mocked(listFindingComments).mockResolvedValue({
      items: [
        {
          id: 'c1',
          finding_id: 'f1',
          actor_id: 'a1',
          kind: 'status_change',
          from_status: 'draft',
          to_status: 'active',
          body_rich_content: null,
          created_at: '2026-09-01T10:00:00Z',
        },
      ],
      page: { has_more: false },
    });
    render(
      <ProgressNotesSection
        resource={{ kind: 'finding', id: 'f1' }}
        canCompose={false}
        renderStatusBadge={(status: FindingStatus) => <span data-testid={`badge-${status}`} />}
      />,
      { wrapper: makeQueryWrapper() },
    );

    expect(await screen.findByText('상태 변경')).toBeInTheDocument();
    expect(screen.getByTestId('badge-draft')).toBeInTheDocument();
    expect(screen.getByTestId('badge-active')).toBeInTheDocument();
    expect(screen.getByText('→')).toBeInTheDocument();
  });

  it('maps a 403 read to a permission-blocked panel (Task reads require manage on the backend)', async () => {
    vi.mocked(listTaskComments).mockRejectedValue(
      new ApiError(403, {
        code: 'permission.denied',
        message: 'finding.manage capability required',
      }),
    );
    render(<ProgressNotesSection resource={{ kind: 'task', id: 't1' }} canCompose={false} />, {
      wrapper: makeQueryWrapper(),
    });

    expect(await screen.findByText('진행 메모')).toBeInTheDocument();
    expect(screen.queryByTestId('progress-notes-composer')).not.toBeInTheDocument();
  });
});
