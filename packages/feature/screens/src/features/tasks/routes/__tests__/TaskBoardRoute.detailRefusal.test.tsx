import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { retireRefusedAnswers } from '../../../../lib/query/refused-read';
import { TaskBoardRoute } from '../../../../test/screen-host/features/tasks/routes/TaskBoardRoute';
import type { TaskDetailDto, TaskDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const MS = '30000000-0000-0000-0000-000000000003';
const ACTOR = '20000000-0000-0000-0000-000000000002';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => navigate,
  useRouter: () => ({ navigate }),
}));
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: React.ReactNode }) => children,
  DragOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  KeyboardSensor: class {},
  PointerSensor: class {},
  useDraggable: () => ({ setNodeRef: vi.fn(), listeners: {}, attributes: {}, isDragging: false }),
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
  useSensor: () => ({}),
  useSensors: () => [],
}));

const detailSlot = vi.hoisted(() => {
  let node: unknown;
  const listeners = new Set<() => void>();
  return {
    publish(next: unknown) {
      node = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => node,
  };
});

vi.mock('@ap/ui', async () => {
  const actual = await vi.importActual<typeof import('@ap/ui')>('@ap/ui');
  const react = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    WorkbenchShell: ({
      toolbar,
      children,
      detailPanel,
    }: {
      toolbar: { title: React.ReactNode; actions: React.ReactNode };
      children: React.ReactNode;
      detailPanel?: React.ReactNode;
    }) => (
      <div>
        <header>
          {toolbar.title}
          {toolbar.actions}
        </header>
        {children}
        <aside>
          {detailPanel}
          {react.useSyncExternalStore(detailSlot.subscribe, detailSlot.snapshot) as React.ReactNode}
        </aside>
      </div>
    ),
  };
});

vi.mock('../../../../ui/index', async () => {
  const actual = await vi.importActual<typeof import('../../../../ui/index')>('../../../../ui/index');
  const react = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useDetailPanelSlot: (node: unknown) => {
      react.useLayoutEffect(() => {
        detailSlot.publish(node);
      });
      react.useLayoutEffect(() => () => detailSlot.publish(undefined), []);
    },
  };
});

vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [{ id: ACTOR, display_name: '김담당' }] }),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: vi.fn(async () => ({
    items: [{ id: MS, name: 'Billing Ops', archived_at: null }],
  })),
}));
vi.mock('sonner', () => ({
  Toaster: () => null,
  toast: { error: vi.fn(), warning: vi.fn() },
}));

const LOADED_TASK: TaskDto = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'TASK-1',
  primary_managed_system_id: MS,
  title: '보드에 보이는 Task',
  status: 'backlog',
  priority: 'medium',
  assignee_actor_id: null,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: null,
  created_by: ACTOR,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
};

const UNLOADED_TASK: TaskDetailDto = {
  id: '10000000-0000-0000-0000-000000000099',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'TASK-99',
  primary_managed_system_id: MS,
  title: '불러오지 않은 페이지의 Task',
  status: 'todo',
  priority: 'high',
  assignee_actor_id: null,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: null,
  created_by: ACTOR,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: null,
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('TaskBoardRoute unloaded detail refusal recovery', () => {
  beforeEach(() => {
    navigate.mockReset();
    detailSlot.publish(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('keeps one denial on 403 and preserves retry and close on a following 503 for an unloaded Task', async () => {
    let detailCalls = 0;
    let nextDetailResponse: () => Response = () => json(UNLOADED_TASK);

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname === `/tasks/${UNLOADED_TASK.id}`) {
          detailCalls += 1;
          return nextDetailResponse();
        }
        if (url.pathname === '/tasks') {
          const status = url.searchParams.get('status');
          const items = !status || status === 'backlog' ? [LOADED_TASK] : [];
          return json({ items, page: { has_more: false, total: items.length } });
        }
        if (url.pathname === '/milestones') return json({ items: [] });
        if (url.pathname === '/me') {
          return json({
            actor: { id: ACTOR, role_level: 'admin', display_name: '김담당', email: 'a@b.c' },
          });
        }
        if (url.pathname === '/permissions/check') return json({ state: 'approved' });
        return json({ items: [] });
      }),
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    retireRefusedAnswers(queryClient);

    render(
      <QueryClientProvider client={queryClient}>
        <TaskBoardRoute selectedParam={UNLOADED_TASK.id} managedSystem={MS} />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByRole('heading', { name: '불러오지 않은 페이지의 Task' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다음 상태로 이동' })).toBeInTheDocument();

    nextDetailResponse = () =>
      json({ code: 'permission.denied', message: 'refused' }, 403);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['task', UNLOADED_TASK.id] });
    });

    await waitFor(() =>
      expect(screen.getAllByText(PERMISSION_BLOCKED_REASONS.taskDetail)).toHaveLength(1),
    );
    expect(screen.queryByText('불러오지 않은 페이지의 Task')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다음 상태로 이동' })).not.toBeInTheDocument();

    nextDetailResponse = () =>
      json({ code: 'service.unavailable', message: 'down' }, 503);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['task', UNLOADED_TASK.id] });
    });

    const retryButton = await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.queryByText('불러오지 않은 페이지의 Task')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다음 상태로 이동' })).not.toBeInTheDocument();

    const callsBeforeRetry = detailCalls;
    nextDetailResponse = () => json(UNLOADED_TASK);
    fireEvent.click(retryButton);

    expect(
      await screen.findByRole('heading', { name: '불러오지 않은 페이지의 Task' }),
    ).toBeInTheDocument();
    expect(detailCalls).toBeGreaterThan(callsBeforeRetry);

    // Return to 403 then 503 and confirm close still works from the error view.
    nextDetailResponse = () =>
      json({ code: 'permission.denied', message: 'refused' }, 403);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['task', UNLOADED_TASK.id] });
    });
    await waitFor(() =>
      expect(screen.getAllByText(PERMISSION_BLOCKED_REASONS.taskDetail)).toHaveLength(1),
    );

    nextDetailResponse = () =>
      json({ code: 'service.unavailable', message: 'down' }, 503);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['task', UNLOADED_TASK.id] });
    });
    await screen.findByRole('button', { name: '다시 시도' });

    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    const closeCall = navigate.mock.calls.at(-1)?.[0];
    expect(closeCall?.replace).toBe(true);
    expect(closeCall?.search({ view: 'board', managedSystem: MS, param: UNLOADED_TASK.id })).toEqual({
      view: 'board',
      managedSystem: MS,
    });
  });
});
