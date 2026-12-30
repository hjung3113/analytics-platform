import { TaskBoardCardPreview } from '../../components/task-board/TaskBoardCard';
import { ME_QUERY_KEY } from '../../../../lib/api/me';
import { ApiError } from '../../../../lib/api/types';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { TASK_PRIORITY_LABELS } from '../../../../lib/copy/enum-labels';
import { TaskBoardRoute } from '../../../../test/screen-host/features/tasks/routes/TaskBoardRoute';
import { TasksRouteView, tasksSearchSchema } from '../../../../test/screen-host/routes/_authed/tasks';
import { taskPrioritySchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type * as React from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boardList } from '../taskBoardTestServer';
import { TASK_STATUS_LABELS } from '../../../../lib/copy/enum-labels';

const task = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'TASK-1000',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  title: '매출 리포트 쿼리 플랜 개선',
  status: 'backlog' as const,
  priority: 'high' as const,
  assignee_actor_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: null,
  created_by: '20000000-0000-0000-0000-000000000002',
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
};

const api = vi.hoisted(() => ({ getTask: vi.fn(), listTasks: vi.fn(), updateTaskStatus: vi.fn() }));
const draggableOptions = vi.hoisted(() => [] as Array<{ id?: string; disabled?: boolean }>);
const sensorOptions = vi.hoisted(() => [] as Array<{ Sensor: unknown; options?: unknown }>);
const navigate = vi.hoisted(() => vi.fn());
const overlayProps = vi.hoisted(() => ({
  dropAnimation: undefined as unknown,
  transition: undefined as unknown,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search: { view: string; managedSystem?: string };
    children: React.ReactNode;
  }) => {
    const params = new URLSearchParams({
      view: search.view,
      ...(search.managedSystem !== undefined ? { managedSystem: search.managedSystem } : {}),
    });
    return <a href={`${to}?${params.toString()}`}>{children}</a>;
  },
  useNavigate: () => navigate,
  useRouter: () => ({ navigate }),
  createFileRoute: () => () => ({ useSearch: () => ({}) }),
}));
vi.mock('@dnd-kit/core', async () => ({
  DndContext: ({
    children,
    onDragStart,
    onDragEnd,
    onDragCancel,
  }: {
    children: React.ReactNode;
    onDragStart: (event: unknown) => void;
    onDragEnd: (event: unknown) => void;
    onDragCancel: () => void;
  }) => {
    const active = { id: task.id, data: { current: { task } } };
    return (
      <>
        <button
          type="button"
          onClick={() =>
            onDragStart({
              active,
              activatorEvent: new MouseEvent('pointerdown', { clientX: 600, clientY: 400 }),
            })
          }
        >
          simulate drag start
        </button>
        {['doing', 'backlog', 'none'].map((target) => (
          <button
            key={target}
            type="button"
            onClick={() => onDragEnd({ active, over: target === 'none' ? null : { id: target } })}
          >
            simulate drag to {target}
          </button>
        ))}
        <button type="button" onClick={onDragCancel}>
          simulate drag cancel
        </button>
        {children}
      </>
    );
  },
  DragOverlay: ({
    children,
    dropAnimation,
    transition,
  }: {
    children: React.ReactNode;
    dropAnimation: unknown;
    transition: unknown;
  }) => {
    overlayProps.dropAnimation = dropAnimation;
    overlayProps.transition = transition;
    return <div data-testid="drag-overlay">{children}</div>;
  },
  KeyboardSensor: class {},
  PointerSensor: class {},
  useDraggable: (options: { id?: string; disabled?: boolean }) => {
    draggableOptions.push(options);
    return { setNodeRef: vi.fn(), listeners: {}, attributes: {}, isDragging: false };
  },
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
  useSensor: (Sensor: unknown, options?: unknown) => {
    sensorOptions.push({ Sensor, options });
    return {};
  },
  useSensors: () => [],
}));
// The Task detail now registers through `useDetailPanelSlot` instead of `WorkbenchShell.detailPanel`; the mocked shell
// renders what was published, so the detail lands in the same <aside> as before.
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
const readActors = vi.hoisted(() => vi.fn<() => {
  actors: { id: string; display_name: string }[];
  error?: Error;
  isPending?: boolean;
}>(() => ({ actors: [] })));
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: readActors,
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: vi.fn(async () => ({
    items: [{ id: task.primary_managed_system_id, name: 'Billing Ops', archived_at: null }],
  })),
}));
vi.mock('../../../../lib/api/tasks', () => api);
vi.mock('../../../../test/screen-host/features/tasks/routes/TaskListRoute', async () => {
  const actual = await vi.importActual<
    typeof import('../../../../test/screen-host/features/tasks/routes/TaskListRoute')
  >('../../../../test/screen-host/features/tasks/routes/TaskListRoute');
  return { ...actual, TaskListRoute: () => <div>task list unchanged</div> };
});
vi.mock('../../../../test/screen-host/features/tasks/routes/TaskRequestsRoute', () => ({
  TaskRequestsRoute: () => <div>task requests unchanged</div>,
}));
vi.mock('sonner', () => ({
  Toaster: () => null,
  toast: { error: vi.fn(), warning: vi.fn() },
}));

function renderBoard(selectedParam?: string, managedSystem?: string, admin = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (admin) client.setQueryData(ME_QUERY_KEY, { actor: { role_level: 'admin' } });
  const route = (
    <TaskBoardRoute
      {...(selectedParam !== undefined ? { selectedParam } : {})}
      {...(managedSystem !== undefined ? { managedSystem } : {})}
    />
  );
  return { client, ...render(<QueryClientProvider client={client}>{route}</QueryClientProvider>) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('TaskBoardRoute', () => {
  beforeEach(() => {
    api.getTask.mockReset();
    api.listTasks.mockReset();
    api.updateTaskStatus.mockReset();
    draggableOptions.length = 0;
    sensorOptions.length = 0;
    navigate.mockReset();
    vi.mocked(toast.error).mockReset();
    vi.mocked(toast.warning).mockReset();
  });

  afterEach(() => {
    for (const token of ['duration-slow', 'duration-fast', 'ease-enter', 'ease-standard']) {
      document.documentElement.style.removeProperty(`--motion-${token}`);
    }
    vi.unstubAllGlobals();
  });

  it.each([
    ['doing', false, false],
    ['backlog', false, false],
    ['none', false, false],
    ['doing', true, false],
    ['doing', false, true],
    ['backlog', false, true],
    ['none', false, true],
    ['doing', true, true],
  ] as const)(
    'uses per-drop motion for target %s, non-status %s, reduced motion %s',
    async (target, nonStatus, reduced) => {
      document.documentElement.style.setProperty('--motion-duration-slow', '0.321s');
      document.documentElement.style.setProperty('--motion-duration-fast', '123ms');
      document.documentElement.style.setProperty('--motion-ease-enter', 'ease-in');
      document.documentElement.style.setProperty('--motion-ease-standard', 'ease-out');
      vi.stubGlobal(
        'matchMedia',
        vi.fn(() => ({ matches: reduced })),
      );
      api.listTasks.mockImplementation(boardList([task]));
      api.updateTaskStatus.mockImplementation(() => new Promise(() => {}));
      renderBoard();
      await screen.findByText('TASK-1000');
      if (nonStatus) {
        fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
        fireEvent.click(await screen.findByRole('radio', { name: '우선순위' }));
        await screen.findByLabelText('높음 열');
      }
      fireEvent.click(screen.getByRole('button', { name: 'simulate drag start' }));
      const overlay = screen.getByTestId('drag-overlay');
      expect(overlay).toHaveTextContent(task.title);
      expect(overlay.firstElementChild).toHaveAttribute('aria-hidden', 'true');
      expect(overlay.querySelector('button, [tabindex]')).toBeNull();
      expect(overlayProps.transition).toBe('transform var(--motion-duration-fast) var(--motion-ease-standard)');
      fireEvent.click(screen.getByRole('button', { name: `simulate drag to ${target}` }));
      const moves = target === 'doing' && !nonStatus;
      expect(overlayProps.dropAnimation).toEqual(
        moves || reduced ? null : { duration: 321, easing: 'ease-in', sideEffects: expect.any(Function) },
      );
      expect(overlay).toBeEmptyDOMElement();
      await act(async () => {
        await Promise.resolve();
      });
      if (moves) {
        await waitFor(() =>
          expect(api.updateTaskStatus).toHaveBeenCalledWith(task.id, 'doing', expect.any(Object)),
        );
      } else {
        expect(api.updateTaskStatus).not.toHaveBeenCalled();
      }
    },
  );

  it('renders the drag overlay at the document body, outside the shell board-window area (#1366)', async () => {
    // The overlay is `position: fixed`. The shell's board-window area uses `contain: paint`, which
    // becomes the containing block of every fixed descendant and shifts the preview away from the pointer.
    api.listTasks.mockImplementation(boardList([task]));
    const { container } = renderBoard();
    await screen.findByText('TASK-1000');
    const overlay = screen.getByTestId('drag-overlay');
    expect(overlay.parentElement).toBe(document.body);
    expect(container.contains(overlay)).toBe(false);
  });

  it('clears the presentation copy on drag cancel without a PATCH', async () => {
    api.listTasks.mockImplementation(boardList([task]));
    renderBoard();
    await screen.findByText('TASK-1000');
    fireEvent.click(screen.getByRole('button', { name: 'simulate drag start' }));
    expect(screen.getByTestId('drag-overlay')).toHaveTextContent(task.title);
    fireEvent.click(screen.getByRole('button', { name: 'simulate drag cancel' }));
    expect(screen.getByTestId('drag-overlay')).toBeEmptyDOMElement();
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.updateTaskStatus).not.toHaveBeenCalled();
  });

  it.each(['doing', 'backlog'] as const)(
    'refreshes cancel motion after a previous %s drop in the same route',
    async (target) => {
      document.documentElement.style.setProperty('--motion-duration-slow', '321ms');
      document.documentElement.style.setProperty('--motion-ease-enter', 'ease-in');
      let reduced = false;
      vi.stubGlobal(
        'matchMedia',
        vi.fn(() => ({ matches: reduced })),
      );
      api.listTasks.mockImplementation(boardList([task]));
      api.updateTaskStatus.mockImplementation(() => new Promise(() => {}));
      renderBoard();
      await screen.findByText('TASK-1000');
      fireEvent.click(screen.getByRole('button', { name: 'simulate drag start' }));
      fireEvent.click(screen.getByRole('button', { name: `simulate drag to ${target}` }));
      if (target === 'doing') {
        await waitFor(() => expect(api.updateTaskStatus).toHaveBeenCalled());
      } else {
        reduced = true;
      }
      const requestsBeforeCancel = api.updateTaskStatus.mock.calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'simulate drag start' }));
      fireEvent.click(screen.getByRole('button', { name: 'simulate drag cancel' }));
      expect(overlayProps.dropAnimation).toEqual(
        reduced ? null : { duration: 321, easing: 'ease-in', sideEffects: expect.any(Function) },
      );
      expect(screen.getByTestId('drag-overlay')).toBeEmptyDOMElement();
      await act(async () => {
        await Promise.resolve();
      });
      expect(api.updateTaskStatus.mock.calls.length).toBe(requestsBeforeCancel);
    },
  );

  it('renders all seven status columns and an empty placeholder', async () => {
    api.listTasks.mockImplementation(boardList([task]));
    renderBoard();
    await screen.findByText('TASK-1000');
    for (const status of ['backlog', 'todo', 'doing', 'review', 'done', 'released', 'reopened']) {
      expect(
        screen.getByLabelText(`${TASK_STATUS_LABELS[status as keyof typeof TASK_STATUS_LABELS]} 열`),
      ).toBeInTheDocument();
    }
    expect(screen.getAllByText('비어있음').length).toBe(6);
    expect(screen.getByText('Task는 Task 요청에서 전환됩니다.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Task 요청 검토' })).toHaveAttribute(
      'href',
      '/tasks?view=requests',
    );
    expect(screen.queryByRole('button', { name: 'Task 생성' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Task 추가/ })).not.toBeInTheDocument();
  });

  it('shows the conversion guidance in the empty board and preserves 시스템 in its link', async () => {
    const managedSystem = 'all';
    api.listTasks.mockImplementation(boardList([]));
    renderBoard(undefined, managedSystem);

    const emptyBoard = await screen.findByRole('status');
    expect(emptyBoard).toHaveTextContent('Task는 Task 요청에서 전환됩니다.');
    const links = screen.getAllByRole('link', { name: 'Task 요청 검토' });
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toHaveAttribute('href', '/tasks?view=requests&managedSystem=all');
    }
    expect(screen.getByText('0건')).toBeInTheDocument();
    expect(screen.queryByText('비어있음')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Task 생성' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Task 추가/ })).not.toBeInTheDocument();
  });

  it('renders localized task count labels in board stats', async () => {
    api.listTasks.mockImplementation(boardList([task]));
    renderBoard();

    await screen.findByText('TASK-1000');
    expect(screen.getByText('전체 Task')).toBeInTheDocument();
    const card = screen.getByRole('button', { name: 'TASK-1000: 매출 리포트 쿼리 플랜 개선' });
    expect(within(card).getByText('담당자 없음')).toBeInTheDocument();
    expect(screen.getAllByText('미배정').length).toBeGreaterThan(0);
    expect(screen.getAllByText('진행 중')).toHaveLength(2);
    expect(screen.queryByText('Total tasks')).not.toBeInTheDocument();
    expect(screen.queryByText('In progress')).not.toBeInTheDocument();
  });

  it.each(taskPrioritySchema.options)(
    'shows a display label for priority %s in filters',
    async (priority) => {
      api.listTasks.mockImplementation(boardList([task]));
      renderBoard();
      await screen.findByText('TASK-1000');
      fireEvent.click(screen.getByRole('button', { name: '필터' }));

      expect(screen.getByText('우선순위')).toBeInTheDocument();
      expect(screen.getAllByText(TASK_PRIORITY_LABELS[priority]).length).toBeGreaterThan(0);
      expect(screen.queryByText(priority, { exact: true })).not.toBeInTheDocument();
    },
  );

  it.each(taskPrioritySchema.options)(
    'renders priority %s with its Task label on the board card',
    async (priority) => {
      api.listTasks.mockImplementation(boardList([{ ...task, priority }]));
      renderBoard();

      const card = await screen.findByRole('button', {
        name: `${task.display_id}: ${task.title}`,
      });
      expect(card).toHaveTextContent(TASK_PRIORITY_LABELS[priority]);
      expect(card).not.toHaveTextContent(priority);
    },
  );

  it('blocks an empty scoped board when finding.manage is denied', async () => {
    const managedSystem = '30000000-0000-4000-8000-000000000003';
    api.listTasks.mockImplementation(boardList([]));
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      const matches = url.pathname === '/me/permissions/check'
        && url.searchParams.get('capability') === 'finding.manage'
        && url.searchParams.get('managed_system_id') === managedSystem;
      return new Response(JSON.stringify(matches
        ? { state: 'blocked_non_requestable', decision: { allow: false } }
        : { items: [] }), { headers: { 'content-type': 'application/json' } });
    }));

    renderBoard(undefined, managedSystem);

    expect(await screen.findByRole('heading', { name: 'Task 보드' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '그룹화' })).not.toBeInTheDocument();
  });

  const jsonReply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  function stubScopedBoardFetch(managedSystem: string, milestones: unknown[] = []) {
    const gate = deferred<{ status: number; body: unknown }>();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (
        url.pathname === '/me/permissions/check' &&
        url.searchParams.get('capability') === 'finding.manage' &&
        url.searchParams.get('managed_system_id') === managedSystem
      ) {
        const { status, body } = await gate.promise;
        return jsonReply(body, status);
      }
      return jsonReply({ items: url.pathname === '/milestones' ? milestones : [] });
    }));
    return async (outcome: boolean | 'error') => {
      const reply = outcome === 'error'
        ? { status: 500, body: { code: 'internal.unexpected', message: 'fail' } }
        : { status: 200, body: { state: outcome ? 'approved' : 'blocked_non_requestable', decision: { allow: outcome } } };
      await act(async () => { gate.resolve(reply); await Promise.resolve(); });
    };
  }

  it.each([false, true, 'error', 'q-pending', 'q-error'] as const)(
    'checks finding.manage when a scoped summary total returns empty while board rows exist (allow=%s)',
    async (allow) => {
      const managedSystem = task.primary_managed_system_id;
      const scopedMilestone = {
        id: '50000000-0000-0000-0000-000000000001', workspace_id: task.workspace_id, display_id: 'MLS-1',
        primary_managed_system_id: managedSystem, analytics_area_id: null, title: 'Launch', why: 'why',
        status: 'planning', owner_actor_id: task.created_by, created_by: task.created_by, start_date: '2026-10-01',
        target_date: '2026-12-31', created_at: '2026-07-10T00:00:00.000Z', updated_at: '2026-07-10T00:00:00.000Z',
        progress: { released_done: 0, in_flight: 0, queued: 0, total: 0, percent: 0 },
      };
      let nextReads: ReturnType<typeof deferred<undefined>> | null = null;
      api.listTasks.mockImplementation(async (options: Record<string, unknown> = {}) => {
        if (options.q === 'next' && nextReads) {
          await nextReads.promise;
          return boardList([{ ...task, title: 'next' }])(options);
        }
        return boardList([task])(options);
      });
      const settlePermission = stubScopedBoardFetch(managedSystem, allow === 'error' ? [] : [scopedMilestone]);
      const { client, rerender } = renderBoard(undefined, managedSystem);
      await screen.findByText('TASK-1000');
      const inProgressStat = () =>
        screen.getAllByText('진행 중').find((el) => !el.closest('header'))?.nextElementSibling;
      await waitFor(() => expect(inProgressStat()).toHaveTextContent('—'));
      const expectCheckError = () =>
        waitFor(() => expect(client.getQueryState(['permission-check', 'finding.manage', managedSystem])?.status).toBe('error'));

      if (allow === 'q-pending' || allow === 'q-error') {
        if (allow === 'q-error') { await settlePermission('error'); await expectCheckError(); }
        const gate = deferred<undefined>();
        nextReads = gate;
        rerender(<QueryClientProvider client={client}><TaskBoardRoute managedSystem={managedSystem} q="next" /></QueryClientProvider>);
        await waitFor(() => expect(api.listTasks).toHaveBeenCalledWith(expect.objectContaining({ q: 'next' })));
        expect(screen.getByText('TASK-1000')).toBeInTheDocument();
        expect(inProgressStat()).toHaveTextContent('—');
        await act(async () => { gate.resolve(undefined); await Promise.resolve(); });
        if (allow === 'q-pending') {
          expect(inProgressStat()).toHaveTextContent('—');
          await settlePermission(true);
          await waitFor(() => expect(inProgressStat()).toHaveTextContent('0'));
        } else {
          await waitFor(() => expect(inProgressStat()).toHaveTextContent('—'));
        }
        return;
      }

      await settlePermission(allow);
      if (allow === true) {
        await waitFor(() => expect(inProgressStat()).toHaveTextContent('0'));
        expect(screen.getByText('TASK-1000')).toBeInTheDocument();
      } else if (allow === 'error') {
        await expectCheckError();
        expect(inProgressStat()).toHaveTextContent('—');
        expect(screen.queryByText('Task 보드를 불러오지 못했습니다.')).not.toBeInTheDocument();
        expect(screen.getByText(task.title)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: '필터' }));
        expect(screen.queryByRole('checkbox', { name: /^(?:Milestone|마일스톤) 없음$/ })).not.toBeInTheDocument();
      } else {
        expect(await screen.findByText(PERMISSION_BLOCKED_REASONS.taskList)).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Task 보드' })).toBeInTheDocument();
        expect(screen.queryByText('0')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '그룹화' })).not.toBeInTheDocument();
      }
    },
  );

  it.each([false, true])(
    'checks finding.manage when scoped Milestone filter options return empty while board rows exist (allow=%s)',
    async (allow) => {
      const managedSystem = task.primary_managed_system_id;
      api.listTasks.mockImplementation(boardList([{ ...task, status: 'doing' as const }]));
      const settlePermission = stubScopedBoardFetch(managedSystem);
      renderBoard(undefined, managedSystem);

      await screen.findByText('TASK-1000');
      fireEvent.click(screen.getByRole('button', { name: '필터' }));
      await waitFor(() => {
        expect(screen.getByText('마일스톤')).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: /^(?:Milestone|마일스톤) 없음$/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: /^(?:Milestone|마일스톤) 있음$/ })).not.toBeInTheDocument();
      });

      await settlePermission(allow);
      if (allow) {
        expect(await screen.findByRole('checkbox', { name: '마일스톤 있음' })).toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: '마일스톤 없음' })).toBeInTheDocument();
        expect(screen.getByText('TASK-1000')).toBeInTheDocument();
      } else {
        expect(await screen.findByText(PERMISSION_BLOCKED_REASONS.taskList)).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Task 보드' })).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: /^(?:Milestone|마일스톤) 없음$/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '그룹화' })).not.toBeInTheDocument();
      }
    },
  );

  it('renders permission denied instead of the board unavailable copy for a 403', async () => {
    api.listTasks.mockRejectedValue(
      new ApiError(403, {
        code: 'permission.denied',
        message: 'finding.manage capability required',
      }),
    );
    renderBoard();

    const title = await screen.findByText('Task 보드');
    const panel = title.closest<HTMLElement>('[data-state]');
    if (!panel) throw new Error('Missing Task board denial card');
    expect(panel).toHaveAttribute('data-state', 'denied');
    expect(
      screen.getByText(
        'Task 목록을 볼 권한이 없습니다.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('finding.manage capability required')).not.toBeInTheDocument();
    expect(
      screen.queryByText('일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('제목 또는 ID')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '그룹화' })).not.toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: '내 VOC' })).toHaveAttribute('href', '/vocs?view=my');
  });

  it('keeps a non-permission board failure unavailable', async () => {
    api.listTasks.mockRejectedValue(
      new ApiError(500, { code: 'internal.unexpected', message: 'server failed' }),
    );
    renderBoard();

    expect(
      await screen.findByText('일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'),
    ).toBeInTheDocument();
    expect(document.querySelector('[data-state="denied"]')).not.toBeInTheDocument();
  });

  it('announces a failed task read, hides its unknown count, and retries into the known count', async () => {
    // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- the response/value type is intentionally void here (the former Biome rule allowed void call-site type arguments)
    const firstRead = deferred<void>();
    let failing = true;
    api.listTasks.mockImplementation(async (options: Record<string, unknown>) => {
      await firstRead.promise;
      if (failing)
        throw new ApiError(500, { code: 'internal.unexpected', message: 'server failed' });
      return boardList([task])(options);
    });
    renderBoard();

    const loading = await screen.findByText('Task 불러오는 중...');
    const liveRegion = loading.closest('[aria-live="polite"]');
    expect(liveRegion).not.toBeNull();
    expect(screen.queryByText('0건')).not.toBeInTheDocument();

    await act(async () => {
      firstRead.resolve();
      await firstRead.promise;
    });

    expect(
      await screen.findByText('일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'),
    ).toBeInTheDocument();
    const error = screen.getByText('Task 보드를 불러오지 못했습니다.');
    expect(error.closest('[aria-live="polite"]')).toBe(liveRegion);
    expect(liveRegion).toContainElement(error);
    expect(screen.queryByText('0건')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '그룹화' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Task 요청 검토' })).toBeInTheDocument();

    const retry = screen.getByRole('button', { name: '다시 시도' });
    expect(liveRegion).toContainElement(retry);
    failing = false;
    fireEvent.click(retry);

    expect(
      await screen.findByRole('button', { name: `${task.display_id}: ${task.title}` }),
    ).toBeInTheDocument();
    expect(screen.getByText('1건')).toBeInTheDocument();
    expect(screen.queryByText('0건')).not.toBeInTheDocument();
  });

  it('closes group options with Escape and returns focus to the trigger', async () => {
    api.listTasks.mockImplementation(boardList([task]));
    renderBoard();

    const trigger = await screen.findByRole('button', { name: '그룹화' });
    trigger.focus();
    fireEvent.click(trigger);
    const option = await screen.findByRole('radio', { name: '우선순위' });

    fireEvent.keyDown(option, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByRole('radio', { name: '우선순위' })).not.toBeInTheDocument(),
    );
    expect(trigger).toHaveFocus();
  });

  it('keeps a pointer click on a status-board card available for selection', async () => {
    api.listTasks.mockImplementation(boardList([task]));
    api.getTask.mockResolvedValue({ ...task, source: null });
    renderBoard();
    const card = await screen.findByRole('button', { name: `${task.display_id}: ${task.title}` });

    fireEvent.pointerDown(card, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(card, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.click(card);

    expect(sensorOptions).toContainEqual({
      Sensor: expect.anything(),
      options: { activationConstraint: { distance: 5 } },
    });
    await screen.findByText('단독 Task');
    expect(navigate).toHaveBeenCalledWith({
      to: '/tasks',
      search: { view: 'board', param: task.id },
    });
  });

  it('moves a card optimistically and sends concurrency and idempotency arguments', async () => {
    const update = deferred<never>();
    api.listTasks.mockImplementation(boardList([task]));
    api.updateTaskStatus.mockReturnValue(update.promise);
    renderBoard();
    await screen.findByText('TASK-1000');
    fireEvent.click(screen.getByRole('button', { name: 'simulate drag to doing' }));
    await waitFor(() =>
      expect(api.updateTaskStatus).toHaveBeenCalledWith(
        task.id,
        'doing',
        expect.objectContaining({ ifMatch: task.updated_at, idempotencyKey: expect.any(String) }),
      ),
    );
    expect(screen.getByLabelText('진행 중 열')).toHaveTextContent('TASK-1000');
  });

  it('rolls back a failed mutation', async () => {
    const update = deferred<never>();
    api.listTasks.mockImplementation(boardList([task]));
    api.updateTaskStatus.mockReturnValue(update.promise);
    renderBoard();
    await screen.findByText('TASK-1000');
    fireEvent.click(screen.getByRole('button', { name: 'simulate drag to doing' }));
    await waitFor(() => expect(screen.getByLabelText('진행 중 열')).toHaveTextContent('TASK-1000'));
    update.reject(new Error('update failed'));
    await waitFor(() => expect(screen.getByLabelText('대기 열')).toHaveTextContent('TASK-1000'));
  });

  it('does not allow an older failed mutation to clobber a newer optimistic move', async () => {
    const first = deferred<never>();
    const second = deferred<never>();
    api.listTasks.mockImplementation(boardList([task]));
    api.updateTaskStatus.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    renderBoard();
    await screen.findByText('TASK-1000');
    fireEvent.click(screen.getByRole('button', { name: 'simulate drag to doing' }));
    await waitFor(() => expect(screen.getByLabelText('진행 중 열')).toHaveTextContent('TASK-1000'));
    fireEvent.click(screen.getByRole('button', { name: 'simulate drag to doing' }));
    first.reject(new Error('first failed'));
    await waitFor(() => expect(screen.getByLabelText('진행 중 열')).toHaveTextContent('TASK-1000'));
  });

  it('rolls back and refetches after a stale-write conflict', async () => {
    const update = deferred<never>();
    api.listTasks.mockImplementation(boardList([task]));
    api.updateTaskStatus.mockReturnValue(update.promise);
    renderBoard();
    await screen.findByText('TASK-1000');
    fireEvent.click(screen.getByRole('button', { name: 'simulate drag to doing' }));
    await waitFor(() => expect(screen.getByLabelText('진행 중 열')).toHaveTextContent('TASK-1000'));
    update.reject(new ApiError(409, { code: 'conflict.stale_write', message: 'stale' }));
    await waitFor(() => expect(screen.getByLabelText('대기 열')).toHaveTextContent('TASK-1000'));
    await waitFor(() => expect(api.listTasks.mock.calls.length).toBeGreaterThan(1));
    expect(toast.error).toHaveBeenCalledWith(
      '다른 사용자가 먼저 변경했습니다. 최신 내용을 불러올까요?',
    );
  });

  it('filters rendered board items for public_update=missing and still drags only when grouped by status', async () => {
    const gap = {
      ...task,
      id: '10000000-0000-0000-0000-000000000002',
      display_id: 'TASK-1001',
      title: 'Missing public update',
      status: 'released' as const,
    };
    const updated = {
      ...task,
      id: '10000000-0000-0000-0000-000000000003',
      display_id: 'TASK-1002',
      title: 'Has public update',
      status: 'released' as const,
    };
    expect(
      tasksSearchSchema.parse({
        view: 'board',
        public_update: 'missing',
        managedSystem: 'all',
        param: task.id,
      }),
    ).toEqual({
      view: 'board',
      public_update: 'missing',
      managedSystem: 'all',
      param: task.id,
    });
    api.listTasks.mockImplementation(
      boardList(
        [task, gap, updated],
        (candidate, query) => query.public_update !== 'missing' || candidate.id === gap.id,
      ),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TasksRouteView search={{ view: 'board', public_update: 'missing' }} />
      </QueryClientProvider>,
    );
    await screen.findByText('TASK-1001');
    expect(screen.queryByText('TASK-1000')).not.toBeInTheDocument();
    expect(screen.queryByText('TASK-1002')).not.toBeInTheDocument();
    expect(api.listTasks).toHaveBeenCalledWith(
      expect.objectContaining({ public_update: 'missing' }),
    );
    expect(draggableOptions).toContainEqual(
      expect.objectContaining({ id: gap.id, disabled: false }),
    );
    draggableOptions.length = 0;
    fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
    fireEvent.click(screen.getByRole('radio', { name: '우선순위' }));
    // #1178: other groupings load the open set only, and released Tasks are not open, so the
    // public-update gap (released Tasks) is empty there; drag-disabled outside status grouping is
    // pinned by the next test.
    await waitFor(() =>
      expect(api.listTasks).toHaveBeenCalledWith(
        expect.objectContaining({ status_group: 'open', public_update: 'missing' }),
      ),
    );
    expect(
      await screen.findByText('완료·배포된 Task는 제외됩니다. 상태별 보기에서 확인하세요.'),
    ).toBeInTheDocument();

    cleanup();
    draggableOptions.length = 0;
    api.listTasks.mockClear();
    renderBoard();
    await screen.findByText('TASK-1000');
    expect(screen.getByText('TASK-1001')).toBeInTheDocument();
    expect(screen.getByText('TASK-1002')).toBeInTheDocument();
    expect(api.listTasks).toHaveBeenCalled();
    expect(api.listTasks.mock.calls.some((call) => call[0]?.public_update === 'missing')).toBe(
      false,
    );
  });

  it('disables status drag outside status grouping without a PATCH or toast', async () => {
    api.listTasks.mockImplementation(boardList([task]));
    renderBoard();
    await screen.findByText('TASK-1000');
    expect(draggableOptions).toContainEqual(
      expect.objectContaining({ id: task.id, disabled: false }),
    );
    draggableOptions.length = 0;
    fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
    fireEvent.click(screen.getByRole('radio', { name: '우선순위' }));
    await waitFor(() => expect(screen.getByLabelText('높음 열')).toBeInTheDocument());
    await waitFor(() =>
      expect(draggableOptions).toContainEqual(
        expect.objectContaining({ id: task.id, disabled: true }),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'simulate drag to doing' }));
    expect(api.updateTaskStatus).not.toHaveBeenCalled();
    await act(async () => {
      await Promise.resolve();
    });
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('restores the board selected detail from the URL parameter', async () => {
    api.listTasks.mockImplementation(boardList([task]));
    api.getTask.mockResolvedValue({ ...task, source: null });
    renderBoard(task.id);
    // The card is also on the board, so wait for the detail panel's own content.
    await screen.findByText('단독 Task');
    expect(screen.getAllByText(task.title).length).toBeGreaterThan(1);
  });

  it('shows task detail skeleton chrome while the detail query is pending', async () => {
    api.listTasks.mockImplementation(boardList([task]));
    api.getTask.mockReturnValue(new Promise(() => {}));
    renderBoard(task.id);

    const skeleton = await screen.findByLabelText('Task 상세 불러오는 중');
    expect(skeleton).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: '패널 닫기' })).toBeInTheDocument();
    const placeholders = skeleton.querySelectorAll('[aria-live="polite"] > [aria-hidden="true"]');
    expect(placeholders).toHaveLength(2);
    expect(placeholders[0]?.children).toHaveLength(5);
  });

  it('does not reserve an action footer for a released task skeleton', async () => {
    const releasedTask = { ...task, status: 'released' as const };
    api.listTasks.mockImplementation(boardList([releasedTask]));
    api.getTask.mockReturnValue(new Promise(() => {}));
    renderBoard(task.id);

    const skeleton = await screen.findByLabelText('Task 상세 불러오는 중');
    const placeholders = skeleton.querySelectorAll('[aria-live="polite"] > [aria-hidden="true"]');
    expect(placeholders).toHaveLength(1);
    expect(placeholders[0]?.children).toHaveLength(5);
  });

  it('shows task detail read errors with a retry that refetches the task', async () => {
    api.listTasks.mockImplementation(boardList([task]));
    api.getTask.mockRejectedValue(new Error('detail failed'));
    renderBoard();

    fireEvent.click(
      await screen.findByRole('button', { name: `${task.display_id}: ${task.title}` }),
    );
    const error = await screen.findByText('Task 상세를 불러오지 못했습니다.');
    expect(error.closest('[aria-live="polite"]')).toContainElement(error);
    expect(api.getTask).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    await waitFor(() => expect(api.getTask).toHaveBeenCalledTimes(4));
    expect(await screen.findByText('Task 상세를 불러오지 못했습니다.')).toBeInTheDocument();
  });

  it('refreshes the selected detail after moving a task from done to released', async () => {
    const doneTask = { ...task, status: 'done' as const };
    const releasedTask = { ...doneTask, status: 'released' as const };
    api.listTasks.mockImplementation(boardList([doneTask]));
    api.getTask
      .mockResolvedValueOnce({ ...doneTask, source: null })
      .mockResolvedValueOnce({ ...releasedTask, source: null });
    api.updateTaskStatus.mockResolvedValue(releasedTask);

    renderBoard(doneTask.id, undefined, true);
    const footerAction = await screen.findByRole('button', { name: '다음 상태로 이동' });
    expect(screen.getAllByText('완료').length).toBeGreaterThan(0);

    fireEvent.click(footerAction);

    await waitFor(() => expect(api.getTask).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '다음 상태로 이동' })).not.toBeInTheDocument(),
    );
    expect(screen.getAllByText('배포됨').length).toBeGreaterThan(0);
  });

  // #290: FO ADR-0030 allows every status to reach every other status, but the
  // board excluded backlog from the next-status button, leaving drag as the
  // only way out — and drag is closed to keyboard users. Two defects, not one:
  // the render guard hid the button, and the nextStatus map had no backlog
  // entry, so removing the guard alone would render a button that does nothing.
  it('#290 moves a backlog task to todo through the next-status button', async () => {
    const backlogTask = { ...task, status: 'backlog' as const };
    const todoTask = { ...backlogTask, status: 'todo' as const };
    api.listTasks.mockImplementation(boardList([backlogTask]));
    api.getTask
      .mockResolvedValueOnce({ ...backlogTask, source: null })
      .mockResolvedValueOnce({ ...todoTask, source: null });
    api.updateTaskStatus.mockResolvedValue(todoTask);

    renderBoard(backlogTask.id, undefined, true);
    const footerAction = await screen.findByRole('button', { name: '다음 상태로 이동' });

    fireEvent.click(footerAction);

    await waitFor(() => expect(api.updateTaskStatus).toHaveBeenCalledTimes(1));
    expect(api.updateTaskStatus.mock.calls[0]?.[0]).toBe(backlogTask.id);
    expect(api.updateTaskStatus.mock.calls[0]?.[1]).toBe('todo');
    await waitFor(() => expect(screen.getAllByText('할 일').length).toBeGreaterThan(0));
  });

  it.each(['backlog', 'my', 'inbox'] as const)('keeps the %s view on TaskListRoute', (view) => {
    render(<TasksRouteView search={{ view }} />);
    expect(screen.getByText('task list unchanged')).toBeInTheDocument();
  });

  it('keeps the requests view on TaskRequestsRoute', () => {
    render(<TasksRouteView search={{ view: 'requests' }} />);
    expect(screen.getByText('task requests unchanged')).toBeInTheDocument();
  });
});


it.each([
  ['known', '합성 담당자'],
  ['missing', '이름 확인 불가'],
] as const)('describes the pending assignee once, then the %s lookup result', async (result, label) => {
  const actorId = '00000000-0000-4000-8000-000000000051';
  api.listTasks.mockImplementation(boardList([{ ...task, assignee_actor_id: actorId }, {
    ...task, id: 'unassigned', display_id: 'TASK-UNASSIGNED', assignee_actor_id: null,
  }, {
    ...task, id: 'team-assigned', display_id: 'TASK-TEAM', assignee_team_id: '00000000-0000-4000-8000-000000000052',
  }]));
  readActors.mockReturnValue({ actors: [], isPending: true });
  try {
    const view = renderBoard();
    const card = await screen.findByRole('button', { name: `${task.display_id}: ${task.title}` });
    expect(within(card).getByText('…')).toBeInTheDocument();
    expect(card).toHaveAccessibleDescription(/…/);
    expect(card).not.toHaveAccessibleDescription(/이름 확인 불가/);
    expect(within(card).queryByRole('img', { name: '이름 확인 불가' })).not.toBeInTheDocument();
    readActors.mockReturnValue({
      actors: result === 'known' ? [{ id: actorId, display_name: label }] : [],
    });
    view.rerender(<QueryClientProvider client={view.client}><TaskBoardRoute /></QueryClientProvider>);
    expect(card).toHaveAccessibleDescription(new RegExp(label));
    const descriptionIds = card.getAttribute('aria-describedby')?.split(' ') ?? [];
    const description = descriptionIds.map(id => document.getElementById(id)?.textContent).join(' ');
    expect(description.split(label)).toHaveLength(2);
    expect(within(card).queryByRole('img', { name: '이름 확인 불가' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: /^TASK-UNASSIGNED:/ })).getByText('담당자 없음')).toBeInTheDocument();
    const team = screen.getByRole('button', { name: /^TASK-TEAM:/ });
    expect(team).toHaveTextContent(/팀 ·/);
    expect(team).not.toHaveAccessibleDescription(/이름 확인 불가|…|합성 담당자/);
  } finally {
    readActors.mockReturnValue({ actors: [] });
  }
});

it('keeps an unresolved assigned actor distinct from unassigned on the board', async () => {
  const actorId = '00000000-0000-4000-8000-000000000051';
  api.listTasks.mockImplementation(boardList([{ ...task, assignee_actor_id: actorId }]));
  renderBoard();
  const card = await screen.findByRole('button', { name: `${task.display_id}: ${task.title}` });
  expect(within(card).getByText('이름 확인 불가')).toBeInTheDocument();
  expect(within(card).queryByText('담당자 없음')).not.toBeInTheDocument();
});

it('shows the rate-limit wait in place of an unresolved assignee on the board', async () => {
  const actorId = '00000000-0000-4000-8000-000000000051';
  api.listTasks.mockImplementation(boardList([{ ...task, assignee_actor_id: actorId }]));
  readActors.mockReturnValue({ actors: [], error: new ApiError(429, {
    code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 7 },
  }) });
  try {
    renderBoard();
    const card = await screen.findByRole('button', { name: `${task.display_id}: ${task.title}` });
    expect(card).toHaveTextContent('요청이 너무 많습니다. 7초 후 다시 시도해 주세요.');
    expect(card).toHaveAccessibleDescription(/요청이 너무 많습니다\. 7초 후 다시 시도해 주세요\./);
    fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
    fireEvent.click(screen.getByRole('radio', { name: '담당자' }));
    expect(await screen.findByLabelText('요청이 너무 많습니다. 7초 후 다시 시도해 주세요. 열')).toBeInTheDocument();
  } finally {
    readActors.mockReturnValue({ actors: [] });
  }
});

it('uses the unknown-user group title instead of the unresolved actor UUID', async () => {
  const actorId = '00000000-0000-4000-8000-000000000051';
  api.listTasks.mockImplementation(boardList([{ ...task, assignee_actor_id: actorId }]));
  renderBoard();
  await screen.findByRole('button', { name: `${task.display_id}: ${task.title}` });
  fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
  fireEvent.click(screen.getByRole('radio', { name: '담당자' }));
  expect(await screen.findByLabelText(`이름 확인 불가 열`)).toBeInTheDocument();
  expect(screen.queryByText(actorId)).not.toBeInTheDocument();
});

it('uses the unknown-user label in the drag preview for an unresolved assignee', () => {
  render(
    <TaskBoardCardPreview
      task={{ ...task, assignee_actor_id: '00000000-0000-4000-8000-000000000051', assignee_team_id: null }}
      selected={false}
      managedSystemName="운영 시스템"
    />,
  );
  expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
  expect(screen.queryByText('담당자 없음')).not.toBeInTheDocument();
});
