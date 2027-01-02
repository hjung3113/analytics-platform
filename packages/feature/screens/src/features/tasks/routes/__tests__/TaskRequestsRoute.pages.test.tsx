import { ApiError } from '../../../../lib/api/types';
import { useMe } from '../../../../lib/auth/useMe';
import { TaskRequestsRoute } from '../../../../test/screen-host/features/tasks/routes/TaskRequestsRoute';
import { type TaskRequestDto, listTaskRequestsQuerySchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const slot = vi.hoisted(() => {
  let node: unknown;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get: () => node,
    set: (next: unknown) => {
      node = next;
      for (const listener of listeners) listener();
    },
  };
});
function SlotContent() {
  return useSyncExternalStore(slot.subscribe, slot.get, slot.get) as import('react').ReactNode;
}

vi.mock('@ap/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ap/ui')>()),
  ListShell: ({ notice, list, detailPanel }: { notice?: ReactNode; list: ReactNode; detailPanel?: ReactNode }) => (
    <main>
      {notice}{list}
      <aside>
        {detailPanel}
        <SlotContent />
      </aside>
    </main>
  ),
}));
vi.mock('../../../../ui/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../ui/index')>()),
  useDetailPanelSlot: (node: import('react').ReactNode) => {
    useLayoutEffect(() => {
      slot.set(node);
      return () => slot.set(undefined);
    }, [node]);
  },
}));
vi.mock('../../../../lib/auth/useMe', () => ({
  useMe: () => ({
    data: { actor: { id: '60000000-0000-0000-0000-000000000006', role_level: 'admin' } },
  }),
}));
vi.mock('../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/me')>()),
  useMeBridge: () => useMe(),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: async () => ({ items: [] }),
}));
vi.mock('../task-requests/TaskRequestPanelParts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../task-requests/TaskRequestPanelParts')>();
  const TaskRequestPanelBody = ({
    item,
    onDecisionComplete,
  }: { item: TaskRequestDto; onDecisionComplete?: (item: TaskRequestDto) => void }) => (
    <section data-testid="selected-request">
      {item.display_id}
      <button type="button" onClick={() => onDecisionComplete?.({ ...item, status: 'approved' })}>
        Approve selected
      </button>
    </section>
  );
  return {
    ...actual,
    TaskRequestPanelBody,
    TaskRequestPanelFrame: ({ parts }: { parts: { body: ReactNode } }) => parts.body,
    // The real builder names its own Body, so the stub is swapped in on the parts it returns.
    buildTaskRequestPanelParts: (
      props: Parameters<typeof actual.buildTaskRequestPanelParts>[0],
    ) => ({
      ...actual.buildTaskRequestPanelParts(props),
      body: <TaskRequestPanelBody key={props.item.id} {...props} />,
    }),
  };
});

const ms = '30000000-0000-0000-0000-000000000003';
const first: TaskRequestDto = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'REQ-1',
  source_type: 'finding',
  source_id: '40000000-0000-0000-0000-000000000004',
  primary_managed_system_id: ms,
  evidence_summary: 'Evidence',
  requested_outcome: 'First request',
  requester_actor_id: '20000000-0000-0000-0000-000000000002',
  status: 'pending_review',
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
};
const second = {
  ...first,
  id: '10000000-0000-0000-0000-000000000002',
  display_id: 'REQ-2',
  requested_outcome: 'Second request',
};
const counts = {
  pending_review: 51,
  approved: 18,
  rejected: 0,
  needs_more_evidence: 0,
  converted: 0,
};
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function mount(selectedParam?: string, managedSystem?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TaskRequestsRoute
        {...(selectedParam === undefined ? {} : { selectedParam })}
        {...(managedSystem === undefined ? {} : { managedSystem })}
      />
    </QueryClientProvider>,
  );
  return client;
}

describe('Task Request cursor screens', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('accepts fresh current-tab data after an auto-selected decision overlay expires', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname.includes('/actors')) return response({ actors: [], teams: [] });
        const query = listTaskRequestsQuerySchema.parse(Object.fromEntries(url.searchParams));
        return response({
          items: query.status === 'approved' ? [] : [first],
          page: {
            total: query.status === 'approved' ? 0 : 1,
            has_more: false,
            ...(query.limit === 1 ? { status_counts: counts } : {}),
          },
        });
      }),
    );
    const client = mount();
    expect(await screen.findByTestId('selected-request')).toHaveTextContent('REQ-1');
    fireEvent.click(screen.getByRole('button', { name: 'Approve selected' }));
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /^검토 중/ })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('selected-request')).toHaveTextContent('REQ-1');
  });

  it.each(['empty', 'populated'] as const)(
    'follows the approved tab after a pending auto-selection (%s)',
    async (state) => {
      const approved = { ...second, status: 'approved' as const };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = new URL(String(input), 'http://localhost');
          if (url.pathname === `/task-requests/${first.id}`) return response(first);
          if (url.pathname.includes('/actors')) return response({ actors: [], teams: [] });
          const query = listTaskRequestsQuerySchema.parse(Object.fromEntries(url.searchParams));
          const items =
            query.status === 'approved' ? (state === 'populated' ? [approved] : []) : [first];
          return response({
            items,
            page: {
              total: items.length,
              has_more: false,
              ...(query.limit === 1
                ? {
                    status_counts: {
                      ...counts,
                      pending_review: 1,
                      approved: state === 'populated' ? 1 : 0,
                    },
                  }
                : {}),
            },
          });
        }),
      );
      const client = mount();
      expect(await screen.findByTestId('selected-request')).toHaveTextContent('REQ-1');
      fireEvent.mouseDown(screen.getByRole('tab', { name: /^승인됨/ }), { button: 0 });
      await waitFor(() => {
        const page = client.getQueryState(['task-requests', undefined, 'pages', 'approved']);
        expect(page?.status).toBe('success');
        expect(page?.fetchStatus).toBe('idle');
      });
      await waitFor(() => expect(client.isFetching()).toBe(0));
      await act(async () => {
        await Promise.resolve();
      });
      await waitFor(() => {
        if (state === 'populated') {
          expect(screen.getByTestId('selected-request')).toHaveTextContent('REQ-2');
        } else {
          expect(screen.queryByTestId('selected-request')).not.toBeInTheDocument();
        }
      });
      expect(screen.getByRole('tab', { name: /^승인됨/ })).toHaveAttribute('aria-selected', 'true');
      expect(screen.queryByTestId('tasks-link-missing')).not.toBeInTheDocument();
    },
  );

  it('AC-981 sends a server status and 50-row limit, appends cursor rows, and reads exact summary badges', async () => {
    const queries: Array<ReturnType<typeof listTaskRequestsQuerySchema.parse>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname === '/task-requests') {
          const query = listTaskRequestsQuerySchema.parse(Object.fromEntries(url.searchParams));
          queries.push(query);
          if (query.limit === 1) {
            expect(query.status).toBeUndefined();
            expect(query.cursor).toBeUndefined();
            return response({
              items: [first],
              page: { total: 69, status_counts: counts, has_more: true, cursor: 'summary-next' },
            });
          }
          expect(query.limit).toBe(50);
          if (query.status === 'approved')
            return response({
              items: [{ ...first, status: 'approved' }],
              page: { total: 18, has_more: false },
            });
          expect(query.status).toBe('pending_review');
          return response(
            query.cursor === undefined
              ? { items: [first], page: { total: 51, has_more: true, cursor: 'next' } }
              : { items: [second], page: { has_more: false } },
          );
        }
        if (url.pathname === `/task-requests/${second.id}`) return response(second);
        if (url.pathname.includes('/actors')) return response({ actors: [], teams: [] });
        return response({ code: 'not_found.record' }, 404);
      }),
    );
    mount(second.id);
    expect(await screen.findByRole('tab', { name: '검토 중 , 51' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '승인됨 , 18' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '전체 , 69' })).toBeInTheDocument();
    expect(await screen.findByTestId('selected-request')).toHaveTextContent('REQ-2');
    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    expect(await screen.findByRole('button', { name: /REQ-2/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /REQ-1/ })).toBeInTheDocument();
    expect(queries.at(-1)?.cursor).toBe('next');
    expect(screen.getByRole('tab', { name: '전체 , 69' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve selected' }));
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /^검토 중/ })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
    expect(screen.getByTestId('selected-request')).toHaveTextContent('REQ-2');
    expect(screen.getByRole('tab', { name: '검토 중 , 51' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('AC-981 zero pending with approved rows shows summary badges and the filtered-empty copy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        const query = listTaskRequestsQuerySchema.parse(Object.fromEntries(url.searchParams));
        if (query.limit === 1)
          return response({
            items: [{ ...first, status: 'approved' }],
            page: {
              total: 18,
              status_counts: { ...counts, pending_review: 0 },
              has_more: true,
              cursor: 'next',
            },
          });
        expect(query.status).toBe('pending_review');
        return response({ items: [], page: { total: 0, has_more: false } });
      }),
    );
    mount();
    expect(await screen.findByText('검토 중인 Task 요청이 없습니다')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '검토 중 , 0' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '승인됨 , 18' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '전체 , 18' })).toBeInTheDocument();
    expect(screen.queryByText('Task 요청이 없습니다.')).not.toBeInTheDocument();
  });

  it.each(['missing', 'filtered'] as const)(
    'AC-981 reconciles an explicit %s selection through detail',
    async (state) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = new URL(String(input), 'http://localhost');
          if (url.pathname === `/task-requests/${second.id}`)
            return state === 'missing'
              ? response({ code: 'not_found.record', message: 'task request not found' }, 404)
              : response({
                  ...second,
                  primary_managed_system_id: '30000000-0000-0000-0000-000000000099',
                });
          if (url.pathname.includes('/actors')) return response({ actors: [], teams: [] });
          const query = listTaskRequestsQuerySchema.parse(Object.fromEntries(url.searchParams));
          return response({
            items: query.limit === 1 ? [first] : [],
            page: {
              total: 1,
              has_more: false,
              ...(query.limit === 1
                ? { status_counts: { ...counts, pending_review: 1, approved: 0 } }
                : {}),
            },
          });
        }),
      );
      const client = mount(second.id, ms);
      // A never-fetched (disabled) query is also idle; require the settled status so the
      // absence below follows the detail response under test.
      await waitFor(() => {
        const detail = client.getQueryState(['task-request', second.id]);
        expect(detail?.status).toBe(state === 'missing' ? 'error' : 'success');
        expect(detail?.fetchStatus).toBe('idle');
      });
      if (state === 'missing')
        expect(client.getQueryState(['task-request', second.id])?.error).toBeInstanceOf(ApiError);
      await waitFor(() => expect(screen.queryByTestId('selected-request')).not.toBeInTheDocument());
    },
  );
});
