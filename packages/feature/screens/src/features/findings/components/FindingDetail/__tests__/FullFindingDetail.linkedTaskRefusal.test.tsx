import { retireRefusedAnswers } from '../../../../../lib/query/refused-read';
import type { FindingDto, TaskDetailDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shortId } from '../../../../../lib/identity';
import { shouldRetryQuery } from '../../../../../lib/query/query-client';
import { FullFindingDetail } from '../FullFindingDetail';

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    className,
  }: {
    children: React.ReactNode;
    to: string;
    className?: string;
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
  useRouter: () => undefined,
  useNavigate: () => vi.fn(),
}));

vi.mock('../../../hooks/useEvidenceHighlights', () => ({
  useEvidenceHighlights: () => ({ data: [], isLoading: false, isError: false }),
}));

vi.mock('../../../../../lib/auth/useMe', () => ({
  useMe: () => ({ data: { actor: { role_level: 'admin' } } }),
}));
vi.mock('../../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/me')>()),
  useMeBridge: () => ({ data: { actor: { role_level: 'admin' } }, confirmed: { actor: { role_level: 'admin' } } }),
}));

const TASK_ID = '20000000-0000-4000-8000-000000000002';

const TASK_DETAIL: TaskDetailDto = {
  id: TASK_ID,
  workspace_id: '90000000-0000-4000-8000-000000000009',
  display_id: 'TASK-901',
  primary_managed_system_id: '30000000-0000-4000-8000-000000000003',
  title: '결제 오류 수정',
  status: 'doing',
  priority: 'high',
  assignee_actor_id: null,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: null,
  created_by: '40000000-0000-4000-8000-000000000004',
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: null,
};

const FINDING: FindingDto = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'FIN-179',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  title: '리포트 속도 저하',
  summary: '쿼리 플랜 개선 필요',
  source_type: 'manual',
  source_id: null,
  owner_actor_id: null,
  owner_team_id: null,
  evidence_count: 0,
  severity: 'medium',
  confidence: 'medium',
  status: 'active',
  analytics_area_id: null,
  linked_task_id: TASK_ID,
  linked_milestone_id: null,
  created_by: '40000000-0000-0000-0000-000000000004',
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: null,
};

const ORIGINAL_FETCH = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  vi.restoreAllMocks();
});

describe('FullFindingDetail linked Task refusal (#4855)', () => {
  it.each([
    { status: 403, code: 'permission.denied' },
    { status: 404, code: 'not_found.record' },
  ])(
    'withdraws the linked Task title and display id on $status refusal and keeps fallback across remount',
    async ({ status, code }) => {
      let taskCalls = 0;
      let nextTaskResponse: () => Response = () =>
        new Response(JSON.stringify(TASK_DETAIL), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), 'http://localhost').pathname;
        if (path === `/tasks/${TASK_ID}`) {
          taskCalls += 1;
          return nextTaskResponse();
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof globalThis.fetch;

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } },
      });
      retireRefusedAnswers(queryClient);
      const firstMount = render(
        <QueryClientProvider client={queryClient}>
          <FullFindingDetail finding={FINDING} />
        </QueryClientProvider>,
      );

      expect(await screen.findByText('결제 오류 수정')).toBeInTheDocument();
      expect(screen.getByText('TASK-901')).toBeInTheDocument();
      expect(taskCalls).toBe(1);

      nextTaskResponse = () =>
        new Response(JSON.stringify({ code, message: 'refused' }), {
          status,
          headers: { 'content-type': 'application/json' },
        });

      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ['task', TASK_ID] });
      });

      await waitFor(() =>
        expect(queryClient.getQueryState(['task', TASK_ID])?.status).toBe('error'),
      );
      expect(taskCalls).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText('결제 오류 수정')).not.toBeInTheDocument();
      expect(screen.queryByText('TASK-901')).not.toBeInTheDocument();
      expect(screen.getByText(shortId(TASK_ID))).toBeInTheDocument();
      expect(screen.getByText(shortId(TASK_ID)).closest('a')).toBeNull();
      expect(taskCalls).toBe(2);

      // Remount within staleTime (30s): a transient 503 after refusal must not bring back the withdrawn title.
      firstMount.unmount();
      nextTaskResponse = () =>
        new Response(JSON.stringify({ code: 'service.unavailable', message: 'down' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      render(
        <QueryClientProvider client={queryClient}>
          <FullFindingDetail finding={FINDING} />
        </QueryClientProvider>,
      );

      await waitFor(() => expect(taskCalls).toBeGreaterThanOrEqual(3));
      expect(screen.queryByText('결제 오류 수정')).not.toBeInTheDocument();
      expect(screen.queryByText('TASK-901')).not.toBeInTheDocument();
      expect(screen.getByText(shortId(TASK_ID))).toBeInTheDocument();
    },
  );

  it('keeps the linked Task title and display id when the re-read fails with 503', async () => {
    let taskCalls = 0;
    let nextTaskResponse: () => Response = () =>
      new Response(JSON.stringify(TASK_DETAIL), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/tasks/${TASK_ID}`) {
        taskCalls += 1;
        return nextTaskResponse();
      }
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof globalThis.fetch;

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <FullFindingDetail finding={FINDING} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('결제 오류 수정')).toBeInTheDocument();
    expect(screen.getByText('TASK-901')).toBeInTheDocument();
    expect(taskCalls).toBe(1);

    nextTaskResponse = () =>
      new Response(JSON.stringify({ code: 'service.unavailable', message: 'down' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['task', TASK_ID] });
    });

    await waitFor(() =>
      expect(queryClient.getQueryState(['task', TASK_ID])?.status).toBe('error'),
    );
    expect(taskCalls).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('결제 오류 수정')).toBeInTheDocument();
    expect(screen.getByText('TASK-901')).toBeInTheDocument();
  });
});
