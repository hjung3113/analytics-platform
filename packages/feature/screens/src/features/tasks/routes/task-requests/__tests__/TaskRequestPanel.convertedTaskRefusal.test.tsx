import {
  type ListEntityLinksResponse,
  type TaskRequestDto,
} from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { useDecision, useConversion, useLink } = vi.hoisted(() => ({
  useDecision: vi.fn(),
  useConversion: vi.fn(),
  useLink: vi.fn(),
}));

vi.mock('../../../../findings/public', () => ({
  useFindingDetail: () => ({ data: null }),
}));
vi.mock('../../../../findings/hooks/useFindingDetail', () => ({
  useFindingDetail: () => ({ data: null }),
}));
vi.mock('../useTaskRequestDecision', () => ({ useTaskRequestDecision: useDecision }));
vi.mock('../useTaskRequestConversion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../useTaskRequestConversion')>()),
  useTaskRequestConversion: useConversion,
}));
vi.mock('../useTaskRequestLink', () => ({ useTaskRequestLink: useLink }));

import { TaskRequestPanel } from '../../../../../test/host-adapters/features/tasks/routes/task-requests/TaskRequestPanel';

const request: TaskRequestDto = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'REQ-42',
  source_type: 'voc',
  source_id: '40000000-0000-0000-0000-000000000004',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  evidence_summary: '로그인 흐름에서 오류가 발생합니다.',
  requested_outcome: '로그인 오류를 수정합니다.',
  requester_actor_id: '20000000-0000-0000-0000-000000000002',
  status: 'converted',
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
};

const taskId = '10000000-0000-0000-0000-000000000099';
const entityLinkKey = ['entity-links', 'task-request', request.id, 'converted_to'] as const;

const allowedPayload: ListEntityLinksResponse = {
  items: [
    {
      id: '50000000-0000-0000-0000-000000000001',
      source_type: 'task_request',
      source_id: request.id,
      target_type: 'task',
      target_id: taskId,
      relation_type: 'converted_to',
      visibility: 'internal_only',
      status: 'active',
      managed_system_id: request.primary_managed_system_id,
      created_by: request.requester_actor_id,
      created_at: request.created_at,
      updated_at: null,
      visibility_state: 'allowed',
      target_summary: {
        type: 'task',
        id: taskId,
        display_id: 'TASK-901',
        title: '로그인 오류 수정',
        status: 'backlog',
        priority: 'medium',
        primary_managed_system_id: request.primary_managed_system_id,
        assignee_actor_id: null,
        due_date: null,
      },
    },
  ],
};

function mountPanel(queryClient: QueryClient) {
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: '/tasks',
    component: () => (
      <TaskRequestPanel
        item={request}
        names={{ actorsById: {}, managedSystemsById: {} }}
        currentActorId={request.requester_actor_id}
        currentRole="developer"
        onClose={vi.fn()}
      />
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ['/tasks'] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useDecision.mockReturnValue({
    dialog: null,
    isSubmitting: false,
    isPending: false,
    isSelfApproval: false,
    canApprove: false,
    canReject: false,
    canRequestEvidence: false,
    approve: vi.fn(),
    reject: vi.fn(),
    requestEvidence: vi.fn(),
    submitDecision: vi.fn(),
    changeValue: vi.fn(),
    close: vi.fn(),
  });
  useConversion.mockReturnValue({
    analyticsAreaSelection: { kind: 'none' },
    analyticsAreaUnresolvedReason: null,
    open: false,
    canConvert: false,
    result: null,
    setOpen: vi.fn(),
  });
  useLink.mockReturnValue({
    open: false,
    canLinkExisting: false,
    setOpen: vi.fn(),
    isTasksLoading: false,
    inScopeTasks: [],
    result: null,
    resultTaskRequestId: null,
    link: vi.fn(),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TaskRequestPanel converted Task link refusal (#4855)', () => {
  it.each([
    { status: 403, code: 'permission.denied' },
    { status: 404, code: 'not_found.record' },
  ])(
    'withdraws the converted Task summary on $status refusal and keeps it gone across remount',
    async ({ status, code }) => {
      let entityLinkCalls = 0;
      let nextResponse: () => Response = () =>
        new Response(JSON.stringify(allowedPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async (input) => {
          const url = new URL(String(input), 'http://localhost');
          if (url.pathname === '/entity-links') {
            entityLinkCalls += 1;
            return nextResponse();
          }
          return new Response(JSON.stringify({ items: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }),
      );

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retryDelay: 0 } },
      });
      const firstMount = mountPanel(queryClient);

      const taskLink = await screen.findByRole('link', { name: /TASK-901/ });
      expect(taskLink).toHaveTextContent('로그인 오류 수정');
      expect(screen.getByText('연결된 Task')).toBeInTheDocument();
      expect(entityLinkCalls).toBe(1);

      nextResponse = () =>
        new Response(JSON.stringify({ code, message: 'refused' }), {
          status,
          headers: { 'content-type': 'application/json' },
        });

      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: entityLinkKey });
      });

      await waitFor(() =>
        expect(queryClient.getQueryState(entityLinkKey)?.status).toBe('error'),
      );
      expect(entityLinkCalls).toBeGreaterThanOrEqual(2);
      expect(screen.queryByRole('link', { name: /TASK-901/ })).not.toBeInTheDocument();
      expect(screen.queryByText('로그인 오류 수정')).not.toBeInTheDocument();
      expect(screen.queryByText('연결된 Task')).not.toBeInTheDocument();
      expect(entityLinkCalls).toBe(2);

      // Remount within staleTime (30s): even if a subsequent read hits a transient 503,
      // the withdrawn Task summary must not come back from cache.
      firstMount.unmount();
      nextResponse = () =>
        new Response(JSON.stringify({ code: 'service.unavailable', message: 'down' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      mountPanel(queryClient);

      await waitFor(() => expect(entityLinkCalls).toBeGreaterThanOrEqual(3));
      expect(screen.queryByRole('link', { name: /TASK-901/ })).not.toBeInTheDocument();
      expect(screen.queryByText('로그인 오류 수정')).not.toBeInTheDocument();
      expect(screen.queryByText('연결된 Task')).not.toBeInTheDocument();
    },
  );

  it('keeps the converted Task summary when the re-read fails with 503', async () => {
    let entityLinkCalls = 0;
    let nextResponse: () => Response = () =>
      new Response(JSON.stringify(allowedPayload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname === '/entity-links') {
          entityLinkCalls += 1;
          return nextResponse();
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retryDelay: 0 } },
    });
    mountPanel(queryClient);

    const taskLink = await screen.findByRole('link', { name: /TASK-901/ });
    expect(taskLink).toHaveTextContent('로그인 오류 수정');
    expect(entityLinkCalls).toBe(1);

    nextResponse = () =>
      new Response(JSON.stringify({ code: 'service.unavailable', message: 'down' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: entityLinkKey });
    });

    await waitFor(() =>
      expect(queryClient.getQueryState(entityLinkKey)?.status).toBe('error'),
    );
    expect(entityLinkCalls).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('link', { name: /TASK-901/ })).toHaveTextContent('로그인 오류 수정');
    expect(screen.getByText('연결된 Task')).toBeInTheDocument();
  });
});
