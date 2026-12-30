import * as barrel from '../../../../lib/api';
import { useMe } from '../../../../lib/auth/useMe';
import { registerDefaultHost } from '../../../../lib/host/host-seam';
import { tanstackHost } from '../../../../test/host-adapters/lib/host/tanstack-host';
import { TaskRequestsRoute } from '../../../../test/screen-host/features/tasks/routes/TaskRequestsRoute';
import { taskRequestPage } from '../../../../test/task-request-pages';
import type { ListTaskRequestsQuery, TaskRequestDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  approveTaskRequest: vi.fn(),
  fetchMe: vi.fn(),
  fetchPermissionCheck: vi.fn(),
  fetchTaskRequests: vi.fn(),
  getTaskRequest: vi.fn(),
  resolveActors: vi.fn(),
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
const router = vi.hoisted(() => ({ navigate: vi.fn() }));

const base: TaskRequestDto = {
  id: '',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: '',
  source_type: 'finding',
  source_id: '40000000-0000-0000-0000-000000000004',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  evidence_summary: 'Evidence summary',
  requested_outcome: '',
  requester_actor_id: '20000000-0000-0000-0000-000000000002',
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
const make = (n: number, status: TaskRequestDto['status']): TaskRequestDto => ({
  ...base,
  id: `10000000-0000-0000-0000-00000000000${n}`,
  display_id: `REQ-100${n}`,
  requested_outcome: `outcome ${n}`,
  status,
});
const approvedA = make(4, 'approved');
const approvedB = make(5, 'approved');
const pending = make(1, 'pending_review');
const nextPending = make(7, 'pending_review');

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

vi.mock('sonner', () => ({
  Toaster: () => null,
  toast,
}));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => router.navigate,
}));
vi.mock('@ap/ui', async () => {
  const actual = await vi.importActual<typeof import('@ap/ui')>('@ap/ui');
  return {
    ...actual,
    ListShell: ({
      list,
      detailPanel,
    }: { list: React.ReactNode; detailPanel?: React.ReactNode }) => (
      <div>
        <main>{list}</main>
        <aside>
          {detailPanel}
          <SlotContent />
        </aside>
      </div>
    ),
  };
});
vi.mock('../../../../ui/index', async () => {
  const actual = await vi.importActual<typeof import('../../../../ui/index')>('../../../../ui/index');
  return {
    ...actual,
    useDetailPanelSlot: (node: import('react').ReactNode) => {
      useLayoutEffect(() => {
        slot.set(node);
        return () => slot.set(undefined);
      }, [node]);
    },
  };
});
vi.mock('../../../findings/public', () => ({ useFindingDetail: () => ({ data: null }) }));
vi.mock('../../../findings/hooks/useFindingDetail', () => ({
  useFindingDetail: () => ({ data: null }),
}));
vi.mock('../../../../lib/api/entity-links', () => ({
  fetchTaskRequestEntityLinks: vi.fn(async () => ({ items: [] })),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [] })),
  fetchManagedSystems: vi.fn(async () => ({ items: [] })),
}));
vi.mock('../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api')>()),
  approveTaskRequest: api.approveTaskRequest,
  fetchMe: api.fetchMe,
  fetchPermissionCheck: api.fetchPermissionCheck,
  fetchTaskRequests: async (options: ListTaskRequestsQuery) =>
    taskRequestPage(await api.fetchTaskRequests(options), options),
  getTaskRequest: api.getTaskRequest,
  listTasks: vi.fn(async () => ({ items: [] })),
  resolveActors: api.resolveActors,
}));
// The hooks import the module paths; forward at call time so the barrel fakes above still apply.
vi.mock('../../../../lib/api/task-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/task-requests')>()),
  fetchTaskRequests: (...args: Parameters<typeof barrel.fetchTaskRequests>) =>
    barrel.fetchTaskRequests(...args),
  getTaskRequest: (...args: Parameters<typeof barrel.getTaskRequest>) =>
    barrel.getTaskRequest(...args),
  approveTaskRequest: (...args: Parameters<typeof barrel.approveTaskRequest>) =>
    barrel.approveTaskRequest(...args),
}));
vi.mock('../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/tasks')>()),
  listTasks: (...args: Parameters<typeof barrel.listTasks>) => barrel.listTasks(...args),
}));
vi.mock('../../../../lib/api/actors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/actors')>()),
  resolveActors: (...args: Parameters<typeof barrel.resolveActors>) =>
    barrel.resolveActors(...args),
}));
vi.mock('../../../../lib/api/permission-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-reads')>()),
  fetchPermissionCheckViaClient: (...args: Parameters<typeof barrel.fetchPermissionCheck>) =>
    barrel.fetchPermissionCheck(...args),
}));
vi.mock('../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/me')>()),
  useMeBridge: () => {
    const me = useMe();
    return { ...me, confirmed: me.isSuccess ? me.data : undefined };
  },
}));

// Mirrors the router: the URL `param` is the single source of the selection.
function Harness({ client }: { client: QueryClient }) {
  const [param, setParam] = React.useState<string | undefined>(pending.id);
  router.navigate.mockImplementation((options: { search: { param?: string } }) =>
    setParam(options.search.param),
  );
  return (
    <QueryClientProvider client={client}>
      <TaskRequestsRoute
        selectedParam={param}
        onSelectionChange={(id) => setParam(id ?? undefined)}
      />
    </QueryClientProvider>
  );
}

/** The text of this file's detail slot (the mocked `ListShell`'s `<aside>`): the selected request's panel frame registers there. */
const detailSlotText = () => document.querySelector('aside')?.textContent ?? '';

describe('TaskRequestsRoute approve toast action (#1293)', () => {
  // The seam's navigation is the router's, not `useNavigate`: route it to the file's navigate mock.
  beforeAll(() => {
    registerDefaultHost({
      ...tanstackHost,
      useNavigate: () => (to, options) => {
        const url = new URL(to, 'http://x');
        router.navigate({
          to: url.pathname,
          search: Object.fromEntries(url.searchParams),
          ...(options?.replace ? { replace: true } : {}),
        });
      },
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    let pendingRows = [pending, nextPending];
    let approvedRows = [approvedA, approvedB];
    api.getTaskRequest.mockImplementation(async (id: string) =>
      [...pendingRows, ...approvedRows].find((item) => item.id === id),
    );
    api.fetchTaskRequests.mockImplementation(async (options: ListTaskRequestsQuery) =>
      options.status === 'approved'
        ? approvedRows
        : options.status === 'pending_review'
          ? pendingRows
          : [...pendingRows, ...approvedRows],
    );
    api.getTaskRequest.mockImplementation(async (id: string) => {
      const record = [...pendingRows, ...approvedRows].find((item) => item.id === id);
      if (!record) throw new Error('Unexpected Task Request ID');
      return record;
    });
    api.approveTaskRequest.mockImplementation(async () => {
      pendingRows = [nextPending];
      approvedRows = [{ ...pending, status: 'approved' }, approvedA, approvedB];
      return { ...pending, status: 'approved' };
    });
    api.fetchMe.mockResolvedValue({
      actor: {
        id: '60000000-0000-0000-0000-000000000006',
        external_id: 'mock-admin',
        email: 'admin@platform.local',
        display_name: 'Mock Admin',
        role_level: 'admin',
      },
      workspace_id: base.workspace_id,
    });
    api.fetchPermissionCheck.mockResolvedValue({ state: 'approved' });
    api.resolveActors.mockResolvedValue({ actors: [], teams: [] });
  });

  it('keeps the approved request open and the toast action reopens it after Next request', async () => {
    render(<Harness client={new QueryClient({ defaultOptions: { queries: { retry: false } } })} />);
    await screen.findByRole('heading', { name: '검토 결정' });
    fireEvent.click(screen.getByRole('button', { name: '승인' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '승인' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));

    // Approval retains the request so conversion remains the primary action.
    await waitFor(() => expect(detailSlotText()).toContain('REQ-1001'));
    expect(await screen.findByRole('button', { name: 'Task로 전환' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음 요청' }));
    await waitFor(() => expect(detailSlotText()).toContain('REQ-1007'));

    act(() => toast.success.mock.calls[0]?.[1].action.onClick());

    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /^승인됨/ })).toHaveAttribute('aria-selected', 'true'),
    );
    await waitFor(() => expect(detailSlotText()).toContain('REQ-1001'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(detailSlotText()).toContain('REQ-1001');
    expect(detailSlotText()).not.toContain('REQ-1004');
    expect(screen.getByRole('button', { name: 'Task로 전환' })).toBeInTheDocument();
  });
});
