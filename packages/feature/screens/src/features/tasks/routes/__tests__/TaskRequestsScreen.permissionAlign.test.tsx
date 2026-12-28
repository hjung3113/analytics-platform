import type { ListTaskRequestsQuery, TaskRequestDto } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as barrel from '../../../../lib/api';
import { useMe } from '../../../../lib/auth/useMe';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { TaskRequestsRoute } from '../../../../test/screen-host/features/tasks/routes/TaskRequestsRoute';
import { taskRequestPage } from '../../../../test/task-request-pages';

const api = vi.hoisted(() => ({
  approveTaskRequest: vi.fn(),
  fetchMe: vi.fn(),
  fetchPermissionCheck: vi.fn(),
  fetchTaskRequests: vi.fn(),
  rejectTaskRequest: vi.fn(),
  requestMoreEvidenceForTaskRequest: vi.fn(),
  resolveActors: vi.fn(),
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));

const requesterId = '20000000-0000-0000-0000-000000000002';
const reviewerId = '60000000-0000-0000-0000-000000000006';
const taskRequest: TaskRequestDto = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'REQ-1071',
  source_type: 'finding',
  source_id: '40000000-0000-0000-0000-000000000004',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  evidence_summary: 'Evidence summary',
  requested_outcome: 'Review the candidate task',
  requester_actor_id: requesterId,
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
  id: '10000000-0000-0000-0000-000000000002',
  display_id: 'REQ-1072',
  requested_outcome: 'Review the other candidate task',
};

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
  return useSyncExternalStore(slot.subscribe, slot.get, slot.get) as React.ReactNode;
}

vi.mock('sonner', () => ({
  Toaster: () => null,
  toast,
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
    useDetailPanelSlot: (node: React.ReactNode) => {
      useLayoutEffect(() => {
        slot.set(node);
        return () => slot.set(undefined);
      }, [node]);
    },
  };
});
vi.mock('../../../findings/public', () => ({
  useFindingDetail: () => ({ data: null }),
}));
vi.mock('../../../findings/hooks/useFindingDetail', () => ({
  useFindingDetail: () => ({ data: null }),
}));
vi.mock('../../../../lib/api/entity-links', () => ({
  fetchTaskRequestEntityLinks: vi.fn(async () => ({ items: [] })),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [] })),
  fetchManagedSystems: vi.fn(async () => ({
    items: [{ id: taskRequest.primary_managed_system_id, name: 'Billing Ops' }],
  })),
}));
vi.mock('../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api')>()),
  approveTaskRequest: api.approveTaskRequest,
  convertTaskRequest: vi.fn(),
  fetchMe: api.fetchMe,
  fetchPermissionCheck: api.fetchPermissionCheck,
  fetchTaskRequests: async (options: ListTaskRequestsQuery) => {
    const result = await api.fetchTaskRequests(options);
    return result.page ? result : taskRequestPage(result.items, options);
  },
  getTaskRequest: vi.fn(async () => taskRequest),
  linkExistingTask: vi.fn(),
  listTasks: vi.fn(async () => ({ items: [] })),
  rejectTaskRequest: api.rejectTaskRequest,
  requestMoreEvidenceForTaskRequest: api.requestMoreEvidenceForTaskRequest,
  resolveActors: api.resolveActors,
}));
vi.mock('../../../../lib/api/task-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/task-requests')>()),
  fetchTaskRequests: (...args: Parameters<typeof barrel.fetchTaskRequests>) =>
    barrel.fetchTaskRequests(...args),
  getTaskRequest: (...args: Parameters<typeof barrel.getTaskRequest>) =>
    barrel.getTaskRequest(...args),
  approveTaskRequest: (...args: Parameters<typeof barrel.approveTaskRequest>) =>
    barrel.approveTaskRequest(...args),
  rejectTaskRequest: (...args: Parameters<typeof barrel.rejectTaskRequest>) =>
    barrel.rejectTaskRequest(...args),
  requestMoreEvidenceForTaskRequest: (
    ...args: Parameters<typeof barrel.requestMoreEvidenceForTaskRequest>
  ) => barrel.requestMoreEvidenceForTaskRequest(...args),
}));
vi.mock('../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/tasks')>()),
  convertTaskRequest: (...args: Parameters<typeof barrel.convertTaskRequest>) =>
    barrel.convertTaskRequest(...args),
  linkExistingTask: (...args: Parameters<typeof barrel.linkExistingTask>) =>
    barrel.linkExistingTask(...args),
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
vi.mock('../../../../lib/api/me', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../lib/api/me')>();
  return {
    ...actual,
    meBridgeQueryOptions: () => ({ ...actual.meBridgeQueryOptions(), queryFn: () => barrel.fetchMe() }),
    useMeBridge: () => useMe(),
  };
});

function setActor(id: string) {
  api.fetchMe.mockResolvedValue({
    actor: {
      id,
      external_id: 'mock-admin',
      email: 'admin@platform.local',
      display_name: 'Mock Admin',
      role_level: 'admin',
    },
    workspace_id: taskRequest.workspace_id,
  });
}

function renderRoute() {
  const queryClient = createFeatureQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <TaskRequestsRoute selectedParam={taskRequest.id} />
    </QueryClientProvider>,
  );
  return queryClient;
}

describe('TaskRequestsScreen permission alignment', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    api.approveTaskRequest.mockReset();
    api.fetchMe.mockReset();
    api.fetchPermissionCheck.mockReset();
    api.fetchTaskRequests.mockReset();
    api.rejectTaskRequest.mockReset();
    api.requestMoreEvidenceForTaskRequest.mockReset();
    api.resolveActors.mockReset();
    api.fetchTaskRequests.mockResolvedValue({ items: [taskRequest] });
    api.fetchPermissionCheck.mockResolvedValue({ state: 'approved' });
    api.resolveActors.mockResolvedValue({ actors: [], teams: [] });
    api.approveTaskRequest.mockResolvedValue(taskRequest);
    api.rejectTaskRequest.mockResolvedValue(taskRequest);
    api.requestMoreEvidenceForTaskRequest.mockResolvedValue(taskRequest);
    setActor(reviewerId);
    toast.mockReset();
    toast.error.mockReset();
    toast.success.mockReset();
  });

  afterEach(() => vi.restoreAllMocks());

  it('selects the next request from the loaded page when a permission answer changes during Next Request', async () => {
    let decided = false;
    const held: Array<() => void> = [];
    api.fetchTaskRequests.mockImplementation((options: ListTaskRequestsQuery) => {
      if (options.limit === 1) {
        return Promise.resolve(taskRequestPage([taskRequest, otherTaskRequest]));
      }
      if (options.cursor) {
        return new Promise((resolve) => {
          held.push(() =>
            resolve({ items: [otherTaskRequest], page: { has_more: false, cursor: null } }),
          );
        });
      }
      return Promise.resolve({
        items: decided ? [] : [taskRequest],
        page: { has_more: true, cursor: 'pending-next' },
      });
    });
    api.approveTaskRequest.mockImplementation(async () => {
      decided = true;
      return { ...taskRequest, status: 'approved' };
    });

    const client = renderRoute();
    await screen.findByRole('heading', { name: '검토 결정' });

    const point = ['permission-check', 'unrelated', 'x'];
    client.setQueryData(point, { state: 'approved', decision: { allow: true } });

    fireEvent.click(screen.getByRole('button', { name: '승인' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '승인' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '다음 요청' }));
    await waitFor(() => expect(held.length).toBe(1));

    act(() => {
      client.setQueryData(point, { state: 'request_access', decision: { allow: false } });
    });

    for (let n = 0; n < 6; n += 1) {
      await act(async () => {
        for (const go of held) go();
        await new Promise((r) => setTimeout(r, 20));
      });
    }

    await waitFor(
      () =>
        expect(
          screen
            .getByRole('button', { name: /REQ-1072/ })
            .querySelector('[data-testid="object-row-selected-bar"]'),
        ).toBeInTheDocument(),
      { timeout: 2000 },
    );
  });
});
