import type { FindingDto, TaskDetailDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FullFindingDetail } from '../../../findings/components/FindingDetail/FullFindingDetail';
import { getTask } from '../../../../lib/api/tasks';
import { shortId } from '../../../../lib/identity';
import { shouldRetryQuery } from '../../../../lib/query/query-client';
import { withdrawOnRefusal } from '../../../../lib/query/refused-read';
import { useTaskStatusTransition } from '../useTaskStatusTransition';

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

vi.mock('../../../findings/hooks/useEvidenceHighlights', () => ({
  useEvidenceHighlights: () => ({ data: [], isLoading: false, isError: false }),
}));

vi.mock('../../../../lib/auth/useMe', () => ({
  useMe: () => ({ data: { actor: { role_level: 'admin' } } }),
}));
vi.mock('../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/me')>()),
  useMeBridge: () => ({ data: { actor: { role_level: 'admin' } } }),
}));

const TASK_ID = '20000000-0000-4000-8000-000000000012';
const DETAIL_KEY = ['task', TASK_ID] as const;

const TASK_DETAIL: TaskDetailDto = {
  id: TASK_ID,
  workspace_id: '90000000-0000-4000-8000-000000000009',
  display_id: 'TASK-912',
  primary_managed_system_id: '30000000-0000-4000-8000-000000000003',
  title: '정산 배치 오류 수정',
  status: 'todo',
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
  id: '10000000-0000-0000-0000-000000000012',
  workspace_id: '90000000-0000-4000-8000-000000000009',
  display_id: 'FIN-182',
  primary_managed_system_id: '30000000-0000-4000-8000-000000000003',
  title: '정산 지연 확인',
  summary: '배치 로그 점검 필요',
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
  created_by: '40000000-0000-4000-8000-000000000004',
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: null,
};

function TransitionHarness({
  onReady,
}: {
  onReady: (transition: ReturnType<typeof useTaskStatusTransition>) => void;
}) {
  const transition = useTaskStatusTransition({ mode: 'detail', detailKey: DETAIL_KEY });
  onReady(transition);
  return <FullFindingDetail finding={FINDING} />;
}

function UnreadDetailOpener({ taskId }: { taskId: string }) {
  const query = useQuery({
    queryKey: ['task', taskId] as const,
    queryFn: ({ signal }) => getTask(taskId, signal),
    behavior: withdrawOnRefusal<TaskDetailDto>(),
  });
  return <div>{query.data ? `${query.data.title}:${query.data.status}` : 'loading'}</div>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useTaskStatusTransition detail cache refusal handling', () => {
  it('does not repopulate a withdrawn Task detail cache when a held write finishes before a 503 reconcile', async () => {
    let getCalls = 0;
    let nextGetResponse: () => Response = () =>
      new Response(JSON.stringify(TASK_DETAIL), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    let resolvePatch!: (response: Response) => void;
    let patchStarted = false;

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.pathname === `/tasks/${TASK_ID}` && method === 'PATCH') {
          patchStarted = true;
          return new Promise<Response>((resolve) => {
            resolvePatch = resolve;
          });
        }
        if (url.pathname === `/tasks/${TASK_ID}` && method === 'GET') {
          getCalls += 1;
          return nextGetResponse();
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } },
    });
    let transition!: ReturnType<typeof useTaskStatusTransition>;
    render(
      <QueryClientProvider client={queryClient}>
        <TransitionHarness onReady={(value) => { transition = value; }} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('정산 배치 오류 수정')).toBeInTheDocument();
    expect(queryClient.getQueryData(DETAIL_KEY)).toBeDefined();
    expect(getCalls).toBe(1);

    let pendingWrite!: Promise<unknown>;
    act(() => {
      pendingWrite = transition.mutateAsync({ task: TASK_DETAIL, status: 'doing' });
    });
    await waitFor(() => expect(patchStarted).toBe(true));

    nextGetResponse = () =>
      new Response(JSON.stringify({ code: 'permission.denied', message: 'refused' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: DETAIL_KEY });
    });
    await waitFor(() => expect(queryClient.getQueryState(DETAIL_KEY)?.status).toBe('error'));
    expect(queryClient.getQueryData(DETAIL_KEY)).toBeUndefined();
    expect(screen.queryByText('정산 배치 오류 수정')).not.toBeInTheDocument();

    const callsBeforeReconcile = getCalls;
    nextGetResponse = () =>
      new Response(JSON.stringify({ code: 'service.unavailable', message: 'down' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    await act(async () => {
      resolvePatch(
        new Response(JSON.stringify({ ...TASK_DETAIL, status: 'doing' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
      await pendingWrite;
    });

    await waitFor(() => expect(getCalls).toBeGreaterThan(callsBeforeReconcile));
    await waitFor(() => expect(queryClient.getQueryState(DETAIL_KEY)?.fetchStatus).toBe('idle'));
    expect(queryClient.getQueryData(DETAIL_KEY)).toBeUndefined();
    expect(screen.queryByText('정산 배치 오류 수정')).not.toBeInTheDocument();
    expect(screen.getByText(shortId(TASK_ID))).toBeInTheDocument();
  });

  it('loads fresh server state when a detail that was never cached opens after a status write', async () => {
    let serverStatus: TaskDetailDto['status'] = 'todo';
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input), 'http://localhost');
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.pathname === `/tasks/${TASK_ID}` && method === 'PATCH') {
          serverStatus = 'doing';
          return new Response(JSON.stringify({ ...TASK_DETAIL, status: serverStatus }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.pathname === `/tasks/${TASK_ID}` && method === 'GET') {
          return new Response(JSON.stringify({ ...TASK_DETAIL, status: serverStatus }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let transition!: ReturnType<typeof useTaskStatusTransition>;
    function WriteOnly() {
      transition = useTaskStatusTransition({ mode: 'detail', detailKey: DETAIL_KEY });
      return null;
    }

    const view = render(
      <QueryClientProvider client={queryClient}>
        <WriteOnly />
      </QueryClientProvider>,
    );

    expect(queryClient.getQueryData(DETAIL_KEY)).toBeUndefined();
    await act(async () => {
      await transition.mutateAsync({ task: TASK_DETAIL, status: 'doing' });
    });
    expect(queryClient.getQueryData(DETAIL_KEY)).toBeUndefined();

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <UnreadDetailOpener taskId={TASK_ID} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('정산 배치 오류 수정:doing')).toBeInTheDocument();
  });

  it.each([
    ['a later version', '2026-07-10T00:00:09.000Z'],
    ['the same version', '2026-07-10T00:00:05.000Z'],
  ])('keeps a detail that was read after the write, in %s, when the answer of the write comes late', async (_name, readVersion) => {
    const newer: TaskDetailDto = { ...TASK_DETAIL, title: '다시 읽은 제목', status: 'doing', updated_at: readVersion };
    let resolvePatch!: (response: Response) => void;
    let read: () => Response = () => json(TASK_DETAIL);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input, init) => {
        const own = new URL(String(input), 'http://localhost').pathname === `/tasks/${TASK_ID}`;
        if (own && (init?.method ?? 'GET').toUpperCase() === 'PATCH') return new Promise((resolve) => { resolvePatch = resolve; });
        return Promise.resolve(own ? read() : json({ items: [] }));
      }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } } });
    let transition!: ReturnType<typeof useTaskStatusTransition>;
    render(
      <QueryClientProvider client={queryClient}>
        <TransitionHarness onReady={(value) => { transition = value; }} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(TASK_DETAIL.title)).toBeInTheDocument();
    let write!: Promise<unknown>;
    act(() => { write = transition.mutateAsync({ task: TASK_DETAIL, status: 'doing' }); });
    await waitFor(() => expect(resolvePatch).toBeDefined());

    read = () => json(newer);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: DETAIL_KEY }); });
    expect(await screen.findByText(newer.title)).toBeInTheDocument();
    read = () => json({ code: 'service.unavailable', message: 'down' }, 503);
    await act(async () => {
      resolvePatch(json({ ...TASK_DETAIL, status: 'doing', updated_at: '2026-07-10T00:00:05.000Z' }));
      await write;
    });

    expect(queryClient.getQueryData<TaskDetailDto>(DETAIL_KEY)?.title).toBe(newer.title);
    expect(screen.getByText(newer.title)).toBeInTheDocument();
  });
});
