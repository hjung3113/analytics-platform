import {
  type ListEntityLinksResponse,
  type TaskDto,
  type TaskRequestDto,
} from '@ap/feature-shared';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retireRefusedAnswers } from '../../../../../lib/query/refused-read';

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

const mutationTask: TaskDto = {
  id: taskId,
  workspace_id: request.workspace_id,
  display_id: 'TASK-901',
  primary_managed_system_id: request.primary_managed_system_id,
  title: '로그인 오류 수정',
  status: 'backlog',
  priority: 'medium',
  assignee_actor_id: null,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: request.id,
  created_by: request.requester_actor_id,
  created_at: request.created_at,
  updated_at: request.updated_at,
};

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
      <TaskRequestPanel readReady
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

function mockHandOver(source: 'conversion' | 'link', result: typeof mutationTask | null) {
  if (source === 'conversion') {
    useConversion.mockReturnValue({
      analyticsAreaSelection: { kind: 'none' },
      analyticsAreaUnresolvedReason: null,
      open: false,
      canConvert: false,
      result,
      setOpen: vi.fn(),
    });
    return;
  }
  useLink.mockReturnValue({
    open: false,
    canLinkExisting: false,
    setOpen: vi.fn(),
    isTasksLoading: false,
    inScopeTasks: [],
    result,
    resultTaskRequestId: result ? request.id : null,
    link: vi.fn(),
  });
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
      retireRefusedAnswers(queryClient);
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

  it.each([
    { source: 'conversion' as const, status: 403, code: 'permission.denied' },
    { source: 'conversion' as const, status: 404, code: 'not_found.record' },
    { source: 'link' as const, status: 403, code: 'permission.denied' },
    { source: 'link' as const, status: 404, code: 'not_found.record' },
  ])(
    'retires the $source mutation result on $status refusal through a later 503 and remount',
    async ({ source, status, code }) => {
      mockHandOver(source, mutationTask);

      let entityLinkCalls = 0;
      let nextResponse: () => Response = () =>
        new Response(JSON.stringify({ code, message: 'refused' }), {
          status,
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

      await waitFor(() =>
        expect(queryClient.getQueryState(entityLinkKey)?.status).toBe('error'),
      );
      expect(entityLinkCalls).toBe(1);
      expect(screen.queryByRole('link', { name: /TASK-901/ })).not.toBeInTheDocument();
      expect(screen.queryByText('로그인 오류 수정')).not.toBeInTheDocument();
      expect(screen.queryByText('연결된 Task')).not.toBeInTheDocument();

      nextResponse = () =>
        new Response(JSON.stringify({ code: 'service.unavailable', message: 'down' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: entityLinkKey });
      });

      await waitFor(() => expect(entityLinkCalls).toBeGreaterThanOrEqual(2));
      await waitFor(() =>
        expect(queryClient.getQueryState(entityLinkKey)?.fetchStatus).toBe('idle'),
      );
      expect(screen.queryByRole('link', { name: /TASK-901/ })).not.toBeInTheDocument();
      expect(screen.queryByText('로그인 오류 수정')).not.toBeInTheDocument();
      expect(screen.queryByText('연결된 Task')).not.toBeInTheDocument();

      // The mutation result lives in the panel, so a new mount starts without one.
      firstMount.unmount();
      mockHandOver(source, null);
      const callsBeforeRemount = entityLinkCalls;
      mountPanel(queryClient);

      await waitFor(() => expect(entityLinkCalls).toBeGreaterThan(callsBeforeRemount));
      await waitFor(() =>
        expect(queryClient.getQueryState(entityLinkKey)?.fetchStatus).toBe('idle'),
      );
      expect(screen.queryByRole('link', { name: /TASK-901/ })).not.toBeInTheDocument();
      expect(screen.queryByText('로그인 오류 수정')).not.toBeInTheDocument();
      expect(screen.queryByText('연결된 Task')).not.toBeInTheDocument();
    },
  );

  it.each(['conversion', 'link'] as const)(
    'waits for a read to show the %s result when the first read fails in passing',
    async (source) => {
      mockHandOver(source, mutationTask);
      let entityLinkCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async (input) => {
          const linked = new URL(String(input), 'http://localhost').pathname === '/entity-links';
          if (linked) entityLinkCalls += 1;
          return new Response(JSON.stringify(linked ? { code: 'service.unavailable', message: 'down' } : { items: [] }), {
            status: linked ? 503 : 200,
            headers: { 'content-type': 'application/json' },
          });
        }),
      );
      const queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
      mountPanel(queryClient);

      await waitFor(() => expect(queryClient.getQueryState(entityLinkKey)?.status).toBe('error'));
      expect(entityLinkCalls).toBe(2);
      expect(screen.queryByRole('link', { name: /TASK-901/ })).not.toBeInTheDocument();
    },
  );

  it.each(['conversion', 'link'] as const)(
    'withdraws a read-backed %s result when a refusal and a passing failure settle without a render between them',
    async (source) => {
      mockHandOver(source, mutationTask);
      const answers: ((response: Response) => void)[] = [];
      const answer = (index: number, status: number, code: string) =>
        answers[index]?.(new Response(JSON.stringify({ code, message: 'x' }), { status, headers: { 'content-type': 'application/json' } }));
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>((input) =>
          new URL(String(input), 'http://localhost').pathname === '/entity-links'
            ? new Promise<Response>((resolve) => answers.push(resolve))
            : Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } })),
        ),
      );
      // The next read starts in the step in which the refusal settles, before React hears of either.
      let refusals = 0;
      const queryClient: QueryClient = new QueryClient({
        queryCache: new QueryCache({
          onError: (_error, query) => {
            if (query.queryKey[0] !== 'entity-links' || refusals > 0) return;
            refusals += 1;
            void queryClient.invalidateQueries({ queryKey: entityLinkKey });
          },
        }),
        defaultOptions: { queries: { retryDelay: 0 } },
      });
      retireRefusedAnswers(queryClient);
      mountPanel(queryClient);
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      await act(async () => answers[0]?.(new Response(JSON.stringify(allowedPayload), {
        headers: { 'content-type': 'application/json' },
      })));
      expect(await screen.findByRole('link', { name: /TASK-901/ })).toBeInTheDocument();
      act(() => { void queryClient.invalidateQueries({ queryKey: entityLinkKey }); });
      await vi.waitFor(() => expect(answers).toHaveLength(2));

      await act(async () => {
        answer(1, 403, 'permission.denied');
        await vi.waitFor(() => expect(answers).toHaveLength(3));
        answer(2, 503, 'service.unavailable');
        await vi.waitFor(() => expect(answers).toHaveLength(4));
        answer(3, 503, 'service.unavailable');
      });
      expect(refusals).toBe(1);

      await waitFor(() => expect(queryClient.getQueryState(entityLinkKey)?.fetchStatus).toBe('idle'));
      expect(screen.queryByRole('link', { name: /TASK-901/ })).not.toBeInTheDocument();
    },
  );
});
