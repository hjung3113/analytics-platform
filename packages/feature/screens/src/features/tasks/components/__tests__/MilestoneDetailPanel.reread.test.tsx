import { getMilestone, updateMilestone } from '../../../../lib/api/milestones';
import { listTasks } from '../../../../lib/api/tasks';
import { ApiError } from '../../../../lib/api/types';
import { MilestoneDetailPanel } from '../../../../test/host-adapters/features/tasks/components/MilestoneDetailPanel';
import type { MilestoneDetailDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../lib/api/milestones', () => ({
  getMilestone: vi.fn(),
  updateMilestone: vi.fn(),
}));

vi.mock('../../../../lib/api/tasks', () => ({
  listTasks: vi.fn(),
}));

const MANAGED_SYSTEM_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc00c1';
const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002';
const MILESTONE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1021';

const detail: MilestoneDetailDto = {
  id: MILESTONE_ID,
  workspace_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001',
  display_id: 'MLS-1021',
  primary_managed_system_id: MANAGED_SYSTEM_ID,
  title: 'SSO Stabilization',
  why: 'SSO 세션 만료 후 재인증 흐름이 없습니다.',
  status: 'in_progress',
  owner_actor_id: OWNER_ID,
  analytics_area_id: null,
  start_date: '2026-05-10',
  target_date: '2026-06-15',
  created_by: OWNER_ID,
  created_at: '2026-07-21T01:00:00.000Z',
  updated_at: '2026-07-21T08:30:00.000Z',
  progress: { released_done: 0, in_flight: 1, queued: 0, total: 1, percent: 0 },
  source_finding: null,
};

beforeEach(() => {
  vi.mocked(getMilestone).mockReset();
  vi.mocked(updateMilestone).mockReset();
  vi.mocked(listTasks).mockReset();
  vi.mocked(listTasks).mockResolvedValue({ items: [] });
});

describe('MilestoneDetailPanel transient re-read (#5010)', () => {
  it('keeps the held title, in-progress title draft, and focus across a transient 503 re-read failure', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.mocked(getMilestone).mockResolvedValueOnce(detail);

    render(
      <QueryClientProvider client={queryClient}>
        <MilestoneDetailPanel
          milestoneId={MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={new Map([[OWNER_ID, '박서연']])}
          managedSystemNamesById={new Map([[MANAGED_SYSTEM_ID, 'Power BI']])}
          analyticsAreaNamesById={new Map()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '제목 편집' }));
    const input = screen.getByRole('textbox', { name: '제목' });
    await user.clear(input);
    await user.type(input, 'Draft title kept');
    expect(input).toHaveValue('Draft title kept');
    expect(input).toHaveFocus();

    // Transient server error on background re-read: held milestone and draft must stay mounted.
    vi.mocked(getMilestone).mockRejectedValueOnce(
      new ApiError(503, { code: 'internal.unexpected', message: 'temporarily unavailable' }),
    );
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['milestone', MILESTONE_ID], exact: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(queryClient.getQueryState(['milestone', MILESTONE_ID])?.status).toBe('error');

    expect(screen.getByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '제목' })).toBe(input);
    expect(input).toHaveValue('Draft title kept');
    expect(input).toHaveFocus();
    // Save stays disabled while the re-read is failed (not confirmed).
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
  });

  it('hands the focus of Retry to the named detail container when the read answers', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.mocked(getMilestone).mockResolvedValueOnce(detail);
    render(
      <QueryClientProvider client={queryClient}>
        <MilestoneDetailPanel
          milestoneId={MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={new Map([[OWNER_ID, '박서연']])}
          managedSystemNamesById={new Map([[MANAGED_SYSTEM_ID, 'Power BI']])}
          analyticsAreaNamesById={new Map()}
        />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    vi.mocked(getMilestone).mockRejectedValueOnce(
      new ApiError(503, { code: 'internal.unexpected', message: 'temporarily unavailable' }),
    );
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['milestone', MILESTONE_ID], exact: true });
    });
    vi.mocked(getMilestone).mockResolvedValueOnce(detail);
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
    expect(screen.getByRole('region', { name: 'SSO Stabilization' })).toHaveFocus();
  });
});
