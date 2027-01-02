import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import type { HostSearch } from '../../../../lib/host/search';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import type { TaskRequestDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DashboardScreen } from '../../../../operator-screens/dashboard';
import { TaskRequestsScreen } from '../TaskRequestsScreen';
import { TaskRequestPanelFrame } from '../task-requests/TaskRequestPanelParts';

const REQUEST_1 = '10000000-0000-4000-8000-000000000001';
const REQUEST_2 = '10000000-0000-4000-8000-000000000002';
const REQUESTER_ID = '20000000-0000-4000-8000-000000000002';
const REVIEWER_ID = '60000000-0000-4000-8000-000000000006';
const WORKSPACE_ID = '90000000-0000-4000-8000-000000000009';
const SYSTEM_ID = '30000000-0000-4000-8000-000000000003';
const FINDING_ID = '40000000-0000-4000-8000-000000000004';

const taskRequest: TaskRequestDto = {
  id: REQUEST_1,
  workspace_id: WORKSPACE_ID,
  display_id: 'REQ-4823',
  source_type: 'finding',
  source_id: FINDING_ID,
  primary_managed_system_id: SYSTEM_ID,
  evidence_summary: 'Evidence summary',
  requested_outcome: 'Review the candidate task',
  requester_actor_id: REQUESTER_ID,
  status: 'pending_review',
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: undefined,
};

const otherTaskRequest: TaskRequestDto = {
  ...taskRequest,
  id: REQUEST_2,
  display_id: 'REQ-4824',
  requested_outcome: 'Review the other candidate task',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeServer() {
  let listResponse: (url: URL) => Response | Promise<Response> = () =>
    json({ items: [taskRequest, otherTaskRequest], page: { has_more: false, total: 2 } });
  let detailResponse: (id: string) => Response | Promise<Response> = (id) =>
    json(id === REQUEST_2 ? otherTaskRequest : taskRequest);
  let rejectResponse: () => Response | Promise<Response> = () => json(taskRequest);
  let detailCalls = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.pathname === '/me') {
        return json({
          actor: {
            id: REVIEWER_ID,
            external_id: 'mock-admin',
            email: 'admin@platform.local',
            display_name: 'Mock Admin',
            role_level: 'admin',
          },
          workspace_id: WORKSPACE_ID,
        });
      }
      if (url.pathname === '/me/permissions/check') {
        return json({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
      }
      if (url.pathname === '/managed-systems') {
        return json({ items: [{ id: SYSTEM_ID, name: 'Billing Ops' }] });
      }
      if (url.pathname === '/actors/resolve') {
        return json({ actors: [], teams: [] });
      }
      if (url.pathname === '/task-requests' && method === 'GET') {
        return listResponse(url);
      }
      if (url.pathname.startsWith('/task-requests/') && url.pathname.endsWith('/reject') && method === 'POST') {
        return rejectResponse();
      }
      if (url.pathname.startsWith('/task-requests/') && method === 'GET') {
        const id = url.pathname.slice('/task-requests/'.length);
        detailCalls += 1;
        return detailResponse(id);
      }
      return json({ items: [] });
    }),
  );

  return {
    setListResponse(fn: (url: URL) => Response | Promise<Response>) {
      listResponse = fn;
    },
    setDetailResponse(fn: (id: string) => Response | Promise<Response>) {
      detailResponse = fn;
    },
    setRejectResponse(fn: () => Response | Promise<Response>) {
      rejectResponse = fn;
    },
    get detailCalls() {
      return detailCalls;
    },
  };
}

const INVALID_TRANSITION_422 = () =>
  json(
    {
      code: 'validation.failed',
      message: 'invalid transition',
      detail: { fields: [{ path: ['status'], code: 'invalid_transition' }] },
    },
    422,
  );

function ListViewHost({ selectedParam, dashboard = false }: { selectedParam: string; dashboard?: boolean }) {
  const search = React.useMemo<HostSearch>(() => ({
    view: 'requests', param: selectedParam, ...(dashboard ? { reviewer: REVIEWER_ID } : {}),
  }), [dashboard, selectedParam]);
  const seam = React.useMemo<HostSeam>(
    () => ({
      canLink: () => true,
      Link: ({ to, children }) => <a href={to}>{children}</a>,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
      notify: () => 'notice',
      dismiss: vi.fn(),
      useHere: () => `/tasks?view=requests&param=${selectedParam}`,
      useSearch: () => search,
      useNavigate: () => vi.fn(),
      useTitle: () => {},
    }),
    [search, selectedParam],
  );
  return (
    <HostSeamProvider value={seam}>
      <TaskRequestsScreen
        autoSelect
        renderDetail={(parts) => <TaskRequestPanelFrame parts={parts} />}
      />
      {dashboard && <DashboardScreen />}
    </HostSeamProvider>
  );
}

function FullPageHost({ selectedParam }: { selectedParam: string }) {
  const search = React.useMemo<HostSearch>(() => ({ view: 'requests', param: selectedParam }), [selectedParam]);
  const seam = React.useMemo<HostSeam>(
    () => ({
      canLink: () => true,
      Link: ({ to, children }) => <a href={to}>{children}</a>,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
      notify: () => 'notice',
      dismiss: vi.fn(),
      useHere: () => `/tasks?view=requests&param=${selectedParam}`,
      useSearch: () => search,
      useNavigate: () => vi.fn(),
      useTitle: () => {},
    }),
    [search, selectedParam],
  );
  return (
    <HostSeamProvider value={seam}>
      <TaskRequestsScreen
        autoSelect={false}
        detailOnly
        renderDetail={(parts) => (
          <article data-testid="full-page-detail">
            <h2>{parts.displayId}</h2>
            {parts.body}
          </article>
        )}
        renderDetailError={(retry) => (
          <div data-testid="full-page-detail-error">
            <p>요청을 불러오지 못했습니다</p>
            <button type="button" onClick={retry}>다시 시도</button>
          </div>
        )}
        renderMissingDetail={(id, close) => (
          <div data-testid="full-page-missing">
            <span>{id}</span>
            <button type="button" onClick={close}>선택 해제</button>
          </div>
        )}
      />
    </HostSeamProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TaskRequestsScreen temporary vs refused re-read while decision dialog is open (C26)', () => {
  it('keeps the queue rows and totals withdrawn through an outage and remount after a refusal', async () => {
    const server = makeServer();
    const client = createFeatureQueryClient();
    client.setDefaultOptions({ queries: { retry: false } });
    const queue = <QueryClientProvider client={client}><ListViewHost selectedParam={REQUEST_1} /></QueryClientProvider>;
    const view = render(queue);
    await screen.findByText('Review the other candidate task');
    for (const status of [403, 503]) {
      server.setListResponse(() => json({ code: status === 403 ? 'permission.denied' : 'internal.unexpected' }, status));
      await act(() => client.refetchQueries({ queryKey: ['task-requests'] }));
    }
    view.unmount();
    render(queue);
    await waitFor(() => expect(client.isFetching({ queryKey: ['task-requests'] })).toBe(0));
    expect(screen.queryByText('Review the other candidate task')).toBeNull();
    expect(client.getQueriesData({ queryKey: ['task-requests'] }).every(([, data]) => data === undefined)).toBe(true);
  });
  it('withdraws the refused summary and retains an independent Dashboard answer while the role stays the same', async () => {
    const server = makeServer();
    const client = createFeatureQueryClient();
    client.setDefaultOptions({ queries: { retry: false } });
    const starts = new Map<string, number>();
    let summaryRefused = false;
    server.setListResponse((url) => {
      const size = url.searchParams.get('limit');
      const reviewer = url.searchParams.get('reviewer');
      const reader = size === '1' ? reviewer === null ? 'summary' : 'filtered' : size === '4' ? 'dashboard' : 'pages';
      starts.set(reader, (starts.get(reader) ?? 0) + 1);
      if (summaryRefused) {
        if (reader === 'summary') {
          return json({ code: 'permission.denied', message: 'Role required', detail: { reason: 'role_required' } }, 403);
        }
        if (reader === 'filtered') return json({ items: [], page: { has_more: false, total: 0 } });
        return json({ code: 'internal.unexpected', message: 'Unavailable' }, 503);
      }
      const items = reader === 'dashboard'
        ? [{ ...otherTaskRequest, requested_outcome: 'Visible dashboard request' }]
        : [taskRequest, otherTaskRequest];
      return json({ items, page: { has_more: false, total: 2 } });
    });

    render(<QueryClientProvider client={client}>
      <ListViewHost selectedParam={REQUEST_1} dashboard />
    </QueryClientProvider>);
    await screen.findByText('Review the other candidate task');
    await screen.findByText(/Visible dashboard request/);
    await waitFor(() => expect([...starts.keys()].sort()).toEqual(['dashboard', 'filtered', 'pages', 'summary']));

    const summaryKey = ['task-requests', undefined, 'summary'] as const;
    summaryRefused = true;
    await act(() => client.refetchQueries({ queryKey: summaryKey, exact: true }));
    expect(client.getQueryState(summaryKey)?.status).toBe('error');
    expect(client.getQueryData(summaryKey)).toBeUndefined();
    expect(screen.getByText(/Visible dashboard request/)).toBeVisible();
    // What is on the screen is asked again once, in place.
    await waitFor(() => expect(['filtered', 'pages', 'dashboard'].map((reader) => starts.get(reader))).toEqual([2, 2, 2]));

    await act(() => client.refetchQueries({ queryKey: ['task-requests'] }));
    await act(() => client.refetchQueries({ queryKey: ['home-pending-task-requests'] }));
    expect(client.getQueriesData({ queryKey: ['task-requests', undefined, 'filtered-summary'] })[0]?.[1])
      .toMatchObject({ page: { total: 0 } });
    expect(starts.get('pages')).toBe(3);
    expect(starts.get('dashboard')).toBe(3);
    expect(screen.getByText(/Visible dashboard request/)).toBeVisible();
  });

  it('closes reviewer assignment after a temporary queue reread failure and reopens it after recovery', async () => {
    const server = makeServer();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><ListViewHost selectedParam={REQUEST_1} /></QueryClientProvider>);
    const opener = await screen.findByRole('button', { name: '배정 수정' });
    server.setListResponse(() => json({ code: 'internal.unexpected' }, 503));
    await act(() => client.invalidateQueries({ queryKey: ['task-requests'] }));
    await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.');
    expect(opener.isConnected && !opener.hasAttribute('disabled')).toBe(false);
    server.setListResponse(() => json({ items: [taskRequest, otherTaskRequest], page: { has_more: false, total: 2 } }));
    await act(() => client.invalidateQueries({ queryKey: ['task-requests'] }));
    expect(await screen.findByRole('button', { name: '배정 수정' })).toBeEnabled();
  });
  it.each([
    ['422 invalid_transition', INVALID_TRANSITION_422, '이미 처리된 요청이라 이 결정은 저장되지 않았습니다.'],
    ['409 conflict', () => json({ code: 'conflict.stale_write', message: 'conflict' }, 409), '다른 사용자가 먼저 변경했습니다.'],
    ['404 not found', () => json({ code: 'not_found.record', message: 'not found' }, 404), '존재하지 않거나 접근할 수 없는 항목입니다'],
  ] as const)(
    'list view keeps the open dialog, reason, and notice mounted on a 503 re-read after write %s, while keeping list retry reachable',
    async (_label, writeError, expectedNotice) => {
      const server = makeServer();
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <ListViewHost selectedParam={REQUEST_1} />
        </QueryClientProvider>,
      );
      await screen.findByRole('heading', { name: '검토 결정' });

      fireEvent.click(screen.getByRole('button', { name: '반려' }));
      const dialog = await screen.findByRole('dialog', { name: 'Task 요청 반려' });
      const textbox = within(dialog).getByRole('textbox', { name: '반려 사유' });
      fireEvent.change(textbox, { target: { value: '보존할 반려 사유' } });

      server.setRejectResponse(writeError);
      server.setListResponse(() => json({ code: 'internal.unavailable', message: 'service unavailable' }, 503));

      fireEvent.click(within(dialog).getByRole('button', { name: '반려' }));

      await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(expectedNotice));
      await waitFor(() =>
        expect(screen.getByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toBeInTheDocument(),
      );
      expect(screen.getByRole('dialog', { name: 'Task 요청 반려' })).toBe(dialog);
      expect(within(dialog).getByRole('textbox', { name: '반려 사유' })).toBe(textbox);
      expect(textbox).toHaveValue('보존할 반려 사유');
      expect(screen.getByRole('button', { name: '다시 시도', hidden: true })).toBeInTheDocument();

      // Closing the dialog leaves the read-only request and the list retry.
      fireEvent.click(within(dialog).getByTestId('task-request-decision-cancel'));
      fireEvent.click(await screen.findByRole('button', { name: '버리기' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.getByRole('heading', { name: '검토 결정' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '반려' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeVisible();
    },
  );

  it.each([
    ['422 invalid_transition', INVALID_TRANSITION_422, '이미 처리된 요청이라 이 결정은 저장되지 않았습니다.'],
    ['409 conflict', () => json({ code: 'conflict.stale_write', message: 'conflict' }, 409), '다른 사용자가 먼저 변경했습니다.'],
    ['404 not found', () => json({ code: 'not_found.record', message: 'not found' }, 404), '존재하지 않거나 접근할 수 없는 항목입니다'],
  ] as const)(
    'full page keeps the detail body, dialog, reason, and notice mounted on a 503 detail re-read after write %s',
    async (_label, writeError, expectedNotice) => {
      const server = makeServer();
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <FullPageHost selectedParam={REQUEST_1} />
        </QueryClientProvider>,
      );
      await screen.findByRole('heading', { name: '검토 결정' });

      fireEvent.click(screen.getByRole('button', { name: '반려' }));
      const dialog = await screen.findByRole('dialog', { name: 'Task 요청 반려' });
      const textbox = within(dialog).getByRole('textbox', { name: '반려 사유' });
      fireEvent.change(textbox, { target: { value: '전체 페이지 사유' } });

      server.setRejectResponse(writeError);
      server.setDetailResponse(() => json({ code: 'internal.unavailable', message: 'service unavailable' }, 503));

      fireEvent.click(within(dialog).getByRole('button', { name: '반려' }));

      await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(expectedNotice));
      await waitFor(() => expect(server.detailCalls).toBeGreaterThanOrEqual(2));

      expect(screen.getByTestId('full-page-detail')).toBeInTheDocument();
      expect(screen.queryByTestId('full-page-detail-error')).not.toBeInTheDocument();
      expect(screen.getByRole('dialog', { name: 'Task 요청 반려' })).toBe(dialog);
      expect(within(dialog).getByRole('textbox', { name: '반려 사유' })).toBe(textbox);
      expect(textbox).toHaveValue('전체 페이지 사유');

      // Closing the dialog leaves the retained full-page detail and its retry.
      fireEvent.click(within(dialog).getByTestId('task-request-decision-cancel'));
      fireEvent.click(await screen.findByRole('button', { name: '버리기' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.getByTestId('full-page-detail')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeVisible();
      expect(screen.queryByRole('button', { name: '반려' })).not.toBeInTheDocument();
    },
  );

  it('recovers smoothly when a 503 list re-read is followed by a successful read', async () => {
    const server = makeServer();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <ListViewHost selectedParam={REQUEST_1} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: '검토 결정' });

    fireEvent.click(screen.getByRole('button', { name: '반려' }));
    const dialog = await screen.findByRole('dialog', { name: 'Task 요청 반려' });
    const textbox = within(dialog).getByRole('textbox', { name: '반려 사유' });
    fireEvent.change(textbox, { target: { value: '재시도 후 유지 사유' } });

    server.setRejectResponse(INVALID_TRANSITION_422);
    server.setListResponse(() => json({ code: 'internal.unavailable', message: 'service unavailable' }, 503));
    fireEvent.click(within(dialog).getByRole('button', { name: '반려' }));

    await waitFor(() =>
      expect(screen.getByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toBeInTheDocument(),
    );
    expect(within(dialog).getByRole('textbox', { name: '반려 사유' })).toHaveValue('재시도 후 유지 사유');

    server.setListResponse(() =>
      json({ items: [{ ...taskRequest, status: 'rejected' }, otherTaskRequest], page: { has_more: false, total: 2 } }),
    );
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['task-requests'] });
    });

    await waitFor(() =>
      expect(screen.queryByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('dialog', { name: 'Task 요청 반려' })).toBe(dialog);
    expect(within(dialog).getByRole('textbox', { name: '반려 사유' })).toBe(textbox);
    expect(textbox).toHaveValue('재시도 후 유지 사유');
  });

  it.each([
    [403, 'permission.denied'],
    [404, 'not_found.record'],
  ] as const)('withdraws the open dialog and reason on a refused %i list re-read', async (status, code) => {
    const server = makeServer();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <ListViewHost selectedParam={REQUEST_1} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: '검토 결정' });

    fireEvent.click(screen.getByRole('button', { name: '반려' }));
    const dialog = await screen.findByRole('dialog', { name: 'Task 요청 반려' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '반려 사유' }), {
      target: { value: '거절 시 철수할 사유' },
    });

    server.setRejectResponse(INVALID_TRANSITION_422);
    server.setListResponse(() => json({ code, message: 'refused' }, status));
    fireEvent.click(within(dialog).getByRole('button', { name: '반려' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByDisplayValue('거절 시 철수할 사유')).not.toBeInTheDocument();
  });

  it.each([
    [403, 'permission.denied'],
    [404, 'not_found.record'],
  ] as const)('withdraws the open dialog and reason on a refused %i full-page detail re-read', async (status, code) => {
    const server = makeServer();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <FullPageHost selectedParam={REQUEST_1} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: '검토 결정' });

    fireEvent.click(screen.getByRole('button', { name: '반려' }));
    const dialog = await screen.findByRole('dialog', { name: 'Task 요청 반려' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '반려 사유' }), {
      target: { value: '전체 페이지 철수 사유' },
    });

    server.setRejectResponse(INVALID_TRANSITION_422);
    server.setDetailResponse(() => json({ code, message: 'refused' }, status));
    fireEvent.click(within(dialog).getByRole('button', { name: '반려' }));

    await waitFor(() => expect(screen.getByTestId('full-page-missing')).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('전체 페이지 철수 사유')).not.toBeInTheDocument();
  });

  it('does not carry the open dialog or reason to another request when selection changes during a 503', async () => {
    const server = makeServer();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (id: string) => (
      <QueryClientProvider client={queryClient}>
        <ListViewHost selectedParam={id} />
      </QueryClientProvider>
    );
    const { rerender } = render(view(REQUEST_1));
    await screen.findByRole('heading', { name: '검토 결정' });

    fireEvent.click(screen.getByRole('button', { name: '반려' }));
    const dialog = await screen.findByRole('dialog', { name: 'Task 요청 반려' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '반려 사유' }), {
      target: { value: '요청 1 전용 사유' },
    });

    server.setRejectResponse(INVALID_TRANSITION_422);
    server.setListResponse(() => json({ code: 'internal.unavailable', message: 'service unavailable' }, 503));
    fireEvent.click(within(dialog).getByRole('button', { name: '반려' }));
    await waitFor(() =>
      expect(screen.getByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toBeInTheDocument(),
    );

    rerender(view(REQUEST_2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByDisplayValue('요청 1 전용 사유')).not.toBeInTheDocument();
  });

  it('keeps the request readable and closes decision actions on 503 with no open dialog', async () => {
    const server = makeServer();
    const listClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={listClient}>
        <ListViewHost selectedParam={REQUEST_1} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: '검토 결정' });
    server.setListResponse(() => json({ code: 'internal.unavailable', message: 'service unavailable' }, 503));
    await act(async () => {
      await listClient.refetchQueries({ queryKey: ['task-requests'] });
    });
    await waitFor(() =>
      expect(screen.getByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toBeInTheDocument(),
    );
    expect(screen.getByRole('heading', { name: '검토 결정' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '반려' })).not.toBeInTheDocument();
    unmount();

    const fullClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    server.setListResponse(() => json({ items: [taskRequest], page: { has_more: false, total: 1 } }));
    render(
      <QueryClientProvider client={fullClient}>
        <FullPageHost selectedParam={REQUEST_1} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: '검토 결정' });
    server.setDetailResponse(() => json({ code: 'internal.unavailable', message: 'service unavailable' }, 503));
    await act(async () => {
      await fullClient.refetchQueries({ queryKey: ['task-request'] });
    });
    await screen.findByText('Task 요청을 불러오지 못했습니다.');
    expect(screen.getByTestId('full-page-detail')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '반려' })).not.toBeInTheDocument();
  });
});
