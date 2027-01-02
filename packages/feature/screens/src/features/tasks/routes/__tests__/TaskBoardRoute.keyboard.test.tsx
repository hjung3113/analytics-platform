import { TASK_BOARD_COPY } from '../../../../lib/copy/task-board';
import { getTask, listTasks, updateTaskStatus } from '../../../../lib/api/tasks';
import { ME_QUERY_KEY, meBridgeQueryOptions } from '../../../../lib/api/me';
import { ApiError } from '../../../../lib/api/types';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { retireRefusedAnswers } from '../../../../lib/query/read-retention';
import { TaskBoardRoute } from '../../../../test/screen-host/features/tasks/routes/TaskBoardRoute';
import type { TaskDetailDto, TaskStatus } from '@ap/feature-shared';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TASK_BOARD_STATUS_COLUMNS, taskBoardColumnKey } from '../../hooks/useTaskBoardData';
import { boardList, listBoardTasks } from '../taskBoardTestServer';

const task = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'TASK-1000',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  title: 'Keyboard draggable Task',
  status: 'backlog' as const,
  priority: 'high' as const,
  assignee_actor_id: null,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: null,
  created_by: '20000000-0000-0000-0000-000000000002',
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
};

const navigate = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => navigate,
  useRouter: () => ({ navigate }),
}));
vi.mock('../../../../lib/api/tasks', () => ({
  listTasks: vi.fn(),
  updateTaskStatus: vi.fn(),
  getTask: vi.fn(),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: vi.fn(async () => ({ items: [] })),
}));
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [] }),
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

// A kept column shares the board's one notice, which stands outside every column (#5016).
const KEPT = '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.';
function boardNotice() {
  const notice = screen.getByText(KEPT).closest<HTMLElement>('[role="alert"]');
  expect(notice?.closest('[aria-label$=" 열"]')).toBeFalsy();
  return within(notice as HTMLElement);
}

function boardRect(left: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: 0,
    top: 0,
    left,
    right: left + width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

type BoardTask = Omit<typeof task, 'status'> & { status: TaskStatus };

// Every board list read waits here; one release answers all of them from the given server state.
function holdLists() {
  const waiting: Array<{ options: Record<string, unknown>; resolve: (value: never) => void }> = [];
  vi.mocked(listTasks).mockImplementation(
    (options) =>
      new Promise((resolve) => {
        waiting.push({ options: options as Record<string, unknown>, resolve: resolve as never });
      }),
  );
  return {
    release(tasks: BoardTask[]) {
      for (const read of waiting.splice(0)) {
        read.resolve(listBoardTasks(tasks, read.options) as never);
      }
    },
  };
}

// Writes the board's per-column caches as a later server state would.
function setBoardData(client: QueryClient, tasks: BoardTask[]) {
  for (const status of TASK_BOARD_STATUS_COLUMNS) {
    client.setQueryData(
      taskBoardColumnKey(
        { managedSystem: undefined, q: undefined, publicUpdate: undefined },
        {},
        status,
      ),
      { pages: [listBoardTasks(tasks, { status, limit: 50 })], pageParams: [undefined] },
    );
  }
}

function columnKey(status: TaskStatus) {
  return taskBoardColumnKey(
    { managedSystem: undefined, q: undefined, publicUpdate: undefined }, {}, status,
  );
}

function renderWithReadRetention() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  retireRefusedAnswers(client);
  render(<QueryClientProvider client={client}><TaskBoardRoute /></QueryClientProvider>);
  return client;
}

async function startKeyboardDrag(card: HTMLElement) {
  card.focus();
  fireEvent.keyDown(card, { key: ' ', code: 'Space' });
  // dnd-kit attaches the keyboard sensor's document listener on the next turn.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  await waitFor(() => expect(card).toHaveAttribute('aria-pressed', 'true'));
}

async function aimRight(displayId: string, destination: string) {
  fireEvent.keyDown(document, { key: 'ArrowRight', code: 'ArrowRight' });
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(
    `${displayId} Task가 ${destination} 열 위에 있습니다.`,
  ));
}

function dropCard() {
  fireEvent.keyDown(document, { key: ' ', code: 'Space' });
}

async function failColumn(client: QueryClient, status: TaskStatus) {
  const list = boardList([task]);
  vi.mocked(listTasks).mockImplementation((options) =>
    options?.status === status
      ? Promise.reject(new ApiError(503, { code: 'internal.unexpected', message: 'Unavailable' }))
      : list(options),
  );
  await act(async () => { await client.refetchQueries({ queryKey: columnKey(status), exact: true }); });
}

describe('TaskBoardRoute keyboard dragging', () => {
  beforeEach(() => {
    vi.mocked(listTasks).mockImplementation(boardList([task]));
    vi.mocked(updateTaskStatus).mockImplementation(() => new Promise(() => {}));
    navigate.mockReset();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const label = this.getAttribute('aria-label');
      const index = [
        '대기',
        '할 일',
        '진행 중',
        '검토',
        '완료',
        '배포됨',
        '다시 열림',
      ].findIndex((status) => label === `${status} 열`);
      if (index >= 0) return boardRect(index * 300, 288, 600);
      if (
        label?.startsWith('TASK-1000:') ||
        (this.getAttribute('aria-hidden') === 'true' && this.textContent?.includes(task.title))
      )
        return boardRect(16, 256, 72);
      return boardRect(0, 0, 0);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it.each(['another card', 'the same card'] as const)(
    'lets %s move, or wait in place, while the first save runs',
    async (scenario) => {
      const other = { ...task, id: '10000000-0000-0000-0000-000000000002', display_id: 'TASK-1001' };
      vi.mocked(listTasks).mockImplementation(boardList([task, other]));
      let acceptFirst!: (result: TaskDetailDto) => void;
      vi.mocked(updateTaskStatus).mockImplementationOnce(() => new Promise((resolve) => { acceptFirst = resolve; }));
      const client = renderWithReadRetention();

      async function move(displayId: string, from: string, to: string) {
        const card = await within(await screen.findByLabelText(`${from} 열`)).findByRole(
          'button', { name: new RegExp(`${displayId}:`) },
        );
        const left = screen.getByLabelText(`${from} 열`).getBoundingClientRect().left;
        Object.defineProperty(card, 'getBoundingClientRect', {
          value: () => boardRect(left + 16, 256, 72),
        });
        await startKeyboardDrag(card);
        await aimRight(displayId, to);
        dropCard();
      }

      await move(task.display_id, '대기', '할 일');
      await waitFor(() => expect(updateTaskStatus).toHaveBeenCalledWith(
        task.id, 'todo', expect.objectContaining({ ifMatch: task.updated_at }),
      ));
      expect(client.isMutating()).toBe(1);

      if (scenario === 'another card') {
        await move(other.display_id, '대기', '할 일');
        await waitFor(() => expect(updateTaskStatus).toHaveBeenNthCalledWith(
          2, other.id, 'todo', expect.objectContaining({ ifMatch: other.updated_at }),
        ), { timeout: 1000 });
        return;
      }
      const card = await within(screen.getByLabelText('할 일 열')).findByRole('button', { name: /TASK-1000:/ });
      await waitFor(() => expect(card).toHaveFocus());
      expect(card).toHaveAttribute('aria-busy', 'true');
      expect(card).toHaveAttribute('aria-disabled', 'true');
      // Neither pickup key starts a drag, or clicks the card open.
      for (const [key, code] of [[' ', 'Space'], ['Enter', 'Enter']] as const) {
        expect(fireEvent.keyDown(card, { key, code })).toBe(false);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(card).not.toHaveAttribute('aria-pressed', 'true');
      }
      expect(card).toHaveFocus();
      expect(updateTaskStatus).toHaveBeenCalledTimes(1);

      const receipt = { ...task, status: 'todo', source: null, updated_at: '2026-07-11T00:00:00.000Z' } as const;
      vi.mocked(listTasks).mockImplementation(boardList([receipt, other]));
      await act(async () => acceptFirst(receipt));
      expect(card).not.toHaveAttribute('aria-busy');
      expect(card).toHaveAttribute('aria-disabled', 'false');
      expect(updateTaskStatus).toHaveBeenCalledTimes(1);
      await move(task.display_id, '할 일', '진행 중');
      await waitFor(() => expect(updateTaskStatus).toHaveBeenNthCalledWith(
        2, task.id, 'doing', expect.objectContaining({ ifMatch: receipt.updated_at }),
      ), { timeout: 1000 });
    },
  );

  it('opens a retained card after the source column read fails', async () => {
    const client = renderWithReadRetention();
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    await failColumn(client, 'backlog');
    vi.mocked(getTask).mockResolvedValue({ ...task, source: null });
    fireEvent.click(card);
    expect(navigate).toHaveBeenCalledWith({
      to: '/tasks', search: { view: 'board', param: task.id },
    });
    expect(updateTaskStatus).not.toHaveBeenCalled();
  });

  it('sends a move after retrying the failed column read', async () => {
    const client = renderWithReadRetention();
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    await failColumn(client, 'backlog');
    await screen.findByText(KEPT);
    expect(screen.queryByText('이 열을 불러오지 못했습니다.')).not.toBeInTheDocument();
    vi.mocked(listTasks).mockImplementation(boardList([task]));
    const retry = boardNotice().getByRole('button', { name: '다시 시도' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText(KEPT)).not.toBeInTheDocument());
    expect(document.activeElement?.contains(card)).toBe(true);
    expect(document.body).not.toHaveFocus();
    await startKeyboardDrag(card);
    await aimRight(task.display_id, '할 일');
    dropCard();
    await waitFor(() => expect(updateTaskStatus).toHaveBeenCalledWith(
      task.id, 'todo', expect.objectContaining({ ifMatch: task.updated_at }),
    ));
  });

  it('sends the retained card version after a failed reread and rolls back a rejected move', async () => {
    const notify = vi.spyOn(toast, 'error').mockImplementation(() => '');
    let rejectMove!: (error: Error) => void;
    vi.mocked(updateTaskStatus).mockReturnValueOnce(new Promise((_resolve, reject) => {
      rejectMove = reject;
    }));
    const client = renderWithReadRetention();
    const origin = within(await screen.findByLabelText('대기 열'));
    const card = await origin.findByRole('button', { name: /TASK-1000:/ });
    await failColumn(client, 'backlog');
    await screen.findByText(KEPT);
    expect(boardNotice().getByRole('button', { name: '다시 시도' })).toBeVisible();

    await startKeyboardDrag(card);
    await aimRight(task.display_id, '할 일');
    dropCard();
    await waitFor(() => expect(updateTaskStatus).toHaveBeenCalledWith(
      task.id, 'todo', expect.objectContaining({ ifMatch: task.updated_at }),
    ));
    const destination = within(screen.getByLabelText('할 일 열'));
    expect(await destination.findByRole('button', { name: /TASK-1000:/ })).toBeVisible();
    expect(boardNotice().getByRole('button', { name: '다시 시도' })).toBeVisible();

    const refetch = holdLists();
    await act(async () => {
      rejectMove(new ApiError(409, { code: 'conflict.stale_write', message: 'Stale move' }));
    });
    expect(await origin.findByRole('button', { name: /TASK-1000:/ })).toBeVisible();
    expect(destination.queryByRole('button', { name: /TASK-1000:/ })).not.toBeInTheDocument();
    expect(notify).toHaveBeenCalledWith('다른 사용자가 먼저 변경했습니다. 최신 내용을 불러올까요?');
    expect(boardNotice().getByRole('button', { name: '다시 시도' })).toBeVisible();
    await act(async () => { refetch.release([task]); });
  });

  it.each(['failed before the move', 'failed before rollback'] as const)(
    'preserves the read failure and retry when the destination column %s',
    async (destination) => {
      let rejectMove!: (error: Error) => void;
      vi.mocked(updateTaskStatus).mockReturnValueOnce(new Promise((_resolve, reject) => {
        rejectMove = reject;
      }));
      const client = renderWithReadRetention();
      const key = columnKey('todo');
      const card = await screen.findByRole('button', { name: /TASK-1000:/ });
      await waitFor(() => expect(client.getQueryState(key)?.status).toBe('success'));
      if (destination === 'failed before the move') await failColumn(client, 'todo');

      await startKeyboardDrag(card);
      await aimRight(task.display_id, '할 일');
      dropCard();
      const column = within(screen.getByLabelText('할 일 열'));
      expect(await column.findByRole('button', { name: /TASK-1000:/ })).toBeVisible();
      await waitFor(() => expect(updateTaskStatus).toHaveBeenCalledTimes(1));
      if (destination === 'failed before rollback') await failColumn(client, 'todo');
      await screen.findByText(KEPT);
      expect(boardNotice().getByRole('button', { name: '다시 시도' })).toBeVisible();

      const refetch = holdLists();
      await act(async () => { rejectMove(new Error('Move rejected')); });
      const restored = await within(screen.getByLabelText('대기 열')).findByRole('button', { name: /TASK-1000:/ });
      expect(restored).toHaveAttribute('aria-roledescription', '끌 수 있는 Task');
      expect(client.getQueryState(key)?.status).toBe('error');
      expect(boardNotice().getByRole('button', { name: '다시 시도' })).toBeVisible();
      await act(async () => { refetch.release([task]); });
    },
  );

  it.each(['click', 'Enter'] as const)(
    'exposes a plain priority-group button and opens detail with %s activation',
    async (activation) => {
      vi.mocked(getTask).mockReturnValue(new Promise(() => {}));
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <TaskBoardRoute />
        </QueryClientProvider>,
      );
      const statusCard = await screen.findByRole('button', { name: /TASK-1000:/ });
      expect(statusCard).toHaveAttribute('aria-disabled', 'false');
      expect(statusCard).toHaveAttribute('aria-roledescription', '끌 수 있는 Task');
      expect(statusCard).toHaveAttribute('aria-describedby');
      fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
      fireEvent.click(await screen.findByRole('radio', { name: '우선순위' }));
      const card = await screen.findByRole('button', { name: /TASK-1000:/ });
      expect(card).not.toHaveAttribute('aria-disabled');
      expect(card).not.toHaveAttribute('aria-roledescription');
      expect(card).toHaveAccessibleDescription('상태 그룹화일 때만 드래그로 상태가 변경됩니다.');
      expect(card).toHaveTextContent('상태 그룹화일 때만 드래그로 상태가 변경됩니다.');
      card.focus();
      if (activation === 'Enter') {
        fireEvent.keyDown(card, { key: 'Enter', code: 'Enter' });
        // jsdom does not synthesize the native button click for Enter.
        card.click();
      } else fireEvent.click(card);
      expect(navigate).toHaveBeenCalledWith({
        to: '/tasks',
        search: { view: 'board', param: task.id },
      });
      expect(await screen.findByLabelText('Task 상세 불러오는 중')).toBeInTheDocument();
      expect(updateTaskStatus).not.toHaveBeenCalled();
    },
  );

  it('releases native arrows when the board unmounts and restores prevention for a fresh keyboard drag', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <button type="button">Outside board</button>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    card.focus();
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('TASK-1000 Task를 집었습니다.'),
    );
    // A refetch that empties the board removes the DnD subtree mid-drag (a failed background
    // refetch keeps it: the loaded columns stay available).
    vi.mocked(listTasks).mockImplementation(boardList([]));
    await act(async () => {
      await client.refetchQueries({ queryKey: ['tasks'] });
    });
    await waitFor(() => expect(screen.queryByLabelText('대기 열')).not.toBeInTheDocument());
    const outside = screen.getByRole('button', { name: 'Outside board' });
    outside.focus();
    const afterTeardown = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      code: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    });
    fireEvent(outside, afterTeardown);
    expect(afterTeardown.defaultPrevented).toBe(false);

    vi.mocked(listTasks).mockImplementation(boardList([task]));
    await act(async () => {
      await client.refetchQueries({ queryKey: ['tasks'] });
    });
    const recovered = await screen.findByRole('button', { name: /TASK-1000:/ });
    const afterRecovery = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      code: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    });
    fireEvent(outside, afterRecovery);
    expect(afterRecovery.defaultPrevented).toBe(false);
    recovered.focus();
    fireEvent.keyDown(recovered, { key: ' ', code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('TASK-1000 Task를 집었습니다.'),
    );
    for (const code of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      const duringDrag = new KeyboardEvent('keydown', {
        key: code,
        code,
        bubbles: true,
        cancelable: true,
      });
      fireEvent(outside, duringDrag);
      expect(duringDrag.defaultPrevented).toBe(true);
    }
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    const afterCancel = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      code: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    });
    fireEvent(outside, afterCancel);
    expect(afterCancel.defaultPrevented).toBe(false);
  });

  it('moves a rendered Task from 대기 to 진행 중 with the keyboard sensor', async () => {
    const liveMessages: string[] = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <React.Profiler
          id="keyboard-announcements"
          onRender={() => {
            const liveRegion = document.querySelector('[role="status"]');
            if (liveRegion) liveMessages.push(liveRegion.textContent ?? '');
          }}
        >
          <TaskBoardRoute />
        </React.Profiler>
      </QueryClientProvider>,
    );

    const backlog = await screen.findByLabelText('대기 열');
    const card = within(backlog).getByRole('button', {
      name: 'TASK-1000: Keyboard draggable Task',
    });
    card.focus();
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await waitFor(() =>
      expect(liveMessages).toContain('TASK-1000 Task를 집었습니다. 현재 열: 대기.'),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      screen.getByText(task.title, { selector: '[aria-hidden="true"] *' }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        'TASK-1000 Task를 집었습니다. 현재 열: 대기.',
      ),
    );

    fireEvent.keyDown(document, { key: 'ArrowRight', code: 'ArrowRight' });
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        'TASK-1000 Task가 할 일 열 위에 있습니다.',
      ),
    );
    fireEvent.keyDown(document, { key: 'ArrowRight', code: 'ArrowRight' });
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        'TASK-1000 Task가 진행 중 열 위에 있습니다.',
      ),
    );
    fireEvent.keyDown(document, { key: ' ', code: 'Space' });

    await waitFor(() =>
      expect(updateTaskStatus).toHaveBeenCalledWith(
        task.id,
        'doing',
        expect.objectContaining({ ifMatch: task.updated_at, idempotencyKey: expect.any(String) }),
      ),
    );
    expect(screen.getByLabelText('진행 중 열')).toHaveTextContent(task.display_id);
    expect(
      within(screen.getByLabelText('진행 중 열')).getByRole('button', {
        name: 'TASK-1000: Keyboard draggable Task',
      }),
    ).toHaveFocus();
    expect(
      screen.queryByText(task.title, { selector: '[aria-hidden="true"] *' }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        'TASK-1000 Task를 진행 중 열에 놓았습니다.',
      ),
    );
  });

  it('reaches every column in one press on an overflowing board and prevents native arrows only during drag', async () => {
    const rectSpy = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
    const ordinaryRect = rectSpy.getMockImplementation();
    if (!ordinaryRect) throw new Error('Missing board rect fixture');
    let board: HTMLElement | null = null;
    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this === board) return boardRect(292, 1147, 600);
      const rect = ordinaryRect.call(this);
      if (this.hasAttribute('data-task-board-column')) {
        return boardRect(292 + rect.left - (board?.scrollLeft ?? 0), rect.width, rect.height);
      }
      if (
        this.getAttribute('aria-label')?.startsWith('TASK-1000:') ||
        (this.getAttribute('aria-hidden') === 'true' && this.textContent?.includes(task.title))
      ) {
        return boardRect(308, 256, 72);
      }
      return rect;
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    board = screen.getByLabelText('대기 열').parentElement;
    if (!board) throw new Error('Missing board scroller');
    const scroller = board;
    Object.assign(board.style, { overflowX: 'auto' });
    Object.defineProperties(board, {
      clientWidth: { value: 1147 },
      scrollWidth: { value: 2100 },
      clientHeight: { value: 600 },
      scrollHeight: { value: 600 },
    });
    const scrollTo = vi.fn((optionsOrX?: ScrollToOptions | number, y?: number) => {
      const options =
        typeof optionsOrX === 'number' ? { left: optionsOrX, top: y ?? 0 } : optionsOrX;
      // Smooth scrolling remains pending; instant scrolling updates live column bounds immediately.
      if (options?.behavior === 'auto') {
        scroller.scrollLeft = options.left ?? scroller.scrollLeft;
        fireEvent.scroll(scroller);
      }
    });
    scroller.scrollTo = scrollTo;
    scroller.scrollBy = (optionsOrX?: ScrollToOptions | number, y?: number) => {
      const options =
        typeof optionsOrX === 'number' ? { left: optionsOrX, top: y ?? 0 } : optionsOrX;
      scrollTo({ ...options, left: scroller.scrollLeft + (options?.left ?? 0) });
    };
    const normalArrow = new KeyboardEvent('keydown', {
      code: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    });
    fireEvent(card, normalArrow);
    expect(normalArrow.defaultPrevented).toBe(false);
    card.focus();
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    for (const code of ['ArrowUp', 'ArrowDown', 'ArrowLeft']) {
      const arrow = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true });
      fireEvent(document, arrow);
      expect(arrow.defaultPrevented).toBe(true);
    }
    for (const status of ['할 일', '진행 중', '검토', '완료', '배포됨', '다시 열림']) {
      const arrow = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        code: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      });
      fireEvent(document, arrow);
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          `TASK-1000 Task가 ${status} 열 위에 있습니다.`,
        ),
      );
      expect(arrow.defaultPrevented).toBe(true);
    }
    expect(scrollTo).toHaveBeenCalled();
    for (const [options] of scrollTo.mock.calls)
      expect(options).toEqual(expect.objectContaining({ behavior: 'auto' }));
    fireEvent.keyDown(document, { key: ' ', code: 'Space' });
    await waitFor(() =>
      expect(updateTaskStatus).toHaveBeenCalledWith(task.id, 'reopened', expect.anything()),
    );
    const afterDrop = new KeyboardEvent('keydown', {
      code: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    });
    fireEvent(document, afterDrop);
    expect(afterDrop.defaultPrevented).toBe(false);
  });

  it('walks right one column per press, clamps at the last column, and walks back without skipping', async () => {
    const rectSpy = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
    const ordinaryRect = rectSpy.getMockImplementation();
    if (!ordinaryRect) throw new Error('Missing board rect fixture');
    let board: HTMLElement | null = null;
    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this === board) return boardRect(292, 1147, 600);
      const rect = ordinaryRect.call(this);
      // Columns overflow the 1147px scroller and move with its scroll offset.
      if (this.hasAttribute('data-task-board-column')) {
        return boardRect(292 + rect.left - (board?.scrollLeft ?? 0), rect.width, rect.height);
      }
      if (
        this.getAttribute('aria-label')?.startsWith('TASK-1000:') ||
        (this.getAttribute('aria-hidden') === 'true' && this.textContent?.includes(task.title))
      ) {
        return boardRect(308, 256, 72);
      }
      return rect;
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    board = screen.getByLabelText('대기 열').parentElement;
    if (!board) throw new Error('Missing board scroller');
    const scroller = board;
    Object.defineProperties(board, {
      clientWidth: { value: 1147 },
      scrollWidth: { value: 2100 },
      clientHeight: { value: 600 },
      scrollHeight: { value: 600 },
    });
    Object.assign(board.style, { overflowX: 'auto' });
    const scrollTo = (optionsOrX?: ScrollToOptions | number, y?: number) => {
      const options =
        typeof optionsOrX === 'number' ? { left: optionsOrX, top: y ?? 0 } : optionsOrX;
      scroller.scrollLeft = options?.left ?? scroller.scrollLeft;
      fireEvent.scroll(scroller);
    };
    scroller.scrollTo = scrollTo;
    scroller.scrollBy = (optionsOrX?: ScrollToOptions | number, y?: number) => {
      const options =
        typeof optionsOrX === 'number' ? { left: optionsOrX, top: y ?? 0 } : optionsOrX;
      scrollTo({ ...options, left: scroller.scrollLeft + (options?.left ?? 0) });
    };
    card.focus();
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const press = async (code: 'ArrowRight' | 'ArrowLeft', expected: string) => {
      fireEvent.keyDown(document, { key: code, code });
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          `TASK-1000 Task가 ${expected} 열 위에 있습니다.`,
        ),
      );
    };
    for (const status of ['할 일', '진행 중', '검토', '완료', '배포됨', '다시 열림'])
      await press('ArrowRight', status);
    // Past the last column nothing moves: the announcement and the target stay on 다시 열림.
    for (let extra = 0; extra < 2; extra += 1) {
      fireEvent.keyDown(document, { key: 'ArrowRight', code: 'ArrowRight' });
      await act(async () => {
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('다시 열림 열 위에'));
    }
    for (const status of ['배포됨', '완료', '검토', '진행 중', '할 일', '대기'])
      await press('ArrowLeft', status);
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    expect(updateTaskStatus).not.toHaveBeenCalled();
  });

  async function keyboardMove(card: HTMLElement, presses: number) {
    card.focus();
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    for (let step = 0; step < presses; step += 1) {
      fireEvent.keyDown(document, { key: 'ArrowRight', code: 'ArrowRight' });
    }
    fireEvent.keyDown(document, { key: ' ', code: 'Space' });
  }
  const columnCount = (status: string) =>
    screen.getByLabelText(`${status} 열`).querySelector('header span:last-child');

  it('moves the card across columns with the keyboard, updates both column totals and keeps it mounted and focused', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    await waitFor(() => expect(columnCount('대기')).toHaveTextContent('1'));
    expect(columnCount('진행 중')).toHaveTextContent('0');
    await keyboardMove(card, 2);
    const destination = await within(screen.getByLabelText('진행 중 열')).findByRole('button', {
      name: /TASK-1000:/,
    });
    await waitFor(() => expect(destination).toHaveFocus());
    expect(columnCount('대기')).toHaveTextContent('0');
    expect(columnCount('진행 중')).toHaveTextContent('1');
  });

  it.each(['answers', 'fails'] as const)('moves the card at once into a destination that is still loading and then %s', async (outcome) => {
    let releaseDoing!: () => void;
    const doingGate = new Promise<void>((resolve) => { releaseDoing = resolve; });
    let failing = outcome === 'fails';
    const list = boardList([task]);
    vi.mocked(listTasks).mockImplementation(async (options) => {
      if (options?.status === 'doing' && options.limit !== 1) {
        await doingGate;
        if (failing) throw new ApiError(503, { code: 'internal.unexpected', message: 'Unavailable' });
      }
      return list(options as Record<string, unknown>);
    });
    renderWithReadRetention();
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    expect(columnCount('진행 중')).toHaveTextContent('—');
    vi.mocked(updateTaskStatus).mockClear();
    await keyboardMove(card, 2);
    await waitFor(() => expect(updateTaskStatus).toHaveBeenCalledOnce());
    const doing = within(screen.getByLabelText('진행 중 열'));
    const moved = await doing.findByRole('button', { name: /TASK-1000:/ });
    expect(moved).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => expect(moved).toHaveFocus());
    expect(doing.getByText(TASK_BOARD_COPY.columnLoading)).toBeInTheDocument();
    expect(columnCount('진행 중')).toHaveTextContent('—');
    expect(columnCount('대기')).toHaveTextContent('0');
    await act(async () => { releaseDoing(); });
    if (outcome === 'fails') {
      const retry = await doing.findByRole('button', { name: '다시 시도' });
      expect(moved).toBeInTheDocument();
      expect(moved).toHaveFocus();
      expect(columnCount('진행 중')).toHaveTextContent('—');
      failing = false;
      fireEvent.click(retry);
    }
    await waitFor(() => expect(columnCount('진행 중')).toHaveTextContent('1'));
    expect(moved).toBeInTheDocument();
    expect(moved).toHaveFocus();
  });

  it('C11 leaves focus on another card when the held destination loads', async () => {
    const otherTask = { ...task, id: '10000000-0000-0000-0000-000000000002', display_id: 'TASK-1001' };
    let releaseDoing!: () => void;
    const doingGate = new Promise<void>((resolve) => { releaseDoing = resolve; });
    const list = boardList([task, otherTask]);
    vi.mocked(listTasks).mockImplementation(async (options) => {
      if (options?.status === 'doing') await doingGate;
      return list(options);
    });
    renderWithReadRetention();
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    const otherCard = screen.getByRole('button', { name: /TASK-1001:/ });
    await keyboardMove(card, 2);
    await waitFor(() => expect(updateTaskStatus).toHaveBeenCalledOnce());
    otherCard.focus();
    expect(otherCard).toHaveFocus();
    await act(async () => { releaseDoing(); });
    await within(screen.getByLabelText('진행 중 열')).findByRole('button', { name: /TASK-1000:/ });
    expect(otherCard).toHaveFocus();
  });

  it('does not pull focus when later data returns the card after its move settled', async () => {
    const otherTask = {
      ...task,
      id: '10000000-0000-0000-0000-000000000002',
      display_id: 'TASK-1001',
      title: 'Other Task',
    };
    let server: BoardTask[] = [task, otherTask];
    vi.mocked(listTasks).mockImplementation(
      async (options) => listBoardTasks(server, options as Record<string, unknown>) as never,
    );
    let resolveUpdate!: (value: unknown) => void;
    vi.mocked(updateTaskStatus).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveUpdate = resolve;
      }) as never,
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    retireRefusedAnswers(client);
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    await keyboardMove(card, 2);
    const destination = await within(screen.getByLabelText('진행 중 열')).findByRole('button', {
      name: /TASK-1000:/,
    });
    await waitFor(() => expect(destination).toHaveFocus());
    (document.activeElement as HTMLElement).blur();
    // The server settles with the card in no column of this board's reads.
    server = [otherTask];
    // Only the read of the Task itself can say that it is gone.
    vi.mocked(getTask).mockRejectedValue(new ApiError(404, { code: 'not_found.record', message: 'missing' }));
    await act(async () => {
      resolveUpdate({ ...task, status: 'doing' });
    });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await waitFor(() => expect(client.isFetching({ queryKey: ['tasks'] })).toBe(0));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /TASK-1000:/ })).not.toBeInTheDocument(),
    );
    // A later read that brings the card back in the destination must not pull focus.
    server = [{ ...task, status: 'doing' }, otherTask];
    await act(async () => { await client.refetchQueries({ queryKey: ['tasks', 'board'] }); });
    await within(screen.getByLabelText('진행 중 열')).findByRole('button', { name: /TASK-1000:/ });
    expect(document.body).toHaveFocus();
  });

  it('keeps pickup live until leaving the origin and announces returning to it', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    card.focus();
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'TASK-1000 Task를 집었습니다. 현재 열: 대기.',
      ),
    );
    fireEvent.keyDown(document, { key: 'ArrowRight', code: 'ArrowRight' });
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'TASK-1000 Task가 할 일 열 위에 있습니다.',
      ),
    );
    fireEvent.keyDown(document, { key: 'ArrowLeft', code: 'ArrowLeft' });
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'TASK-1000 Task가 대기 열 위에 있습니다.',
      ),
    );
  });

  it('cancels keyboard dragging with Escape, clears the copy, and announces cancellation', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const backlog = await screen.findByLabelText('대기 열');
    const card = within(backlog).getByRole('button', {
      name: 'TASK-1000: Keyboard draggable Task',
    });
    card.focus();
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      screen.getByText(task.title, { selector: '[aria-hidden="true"] *' }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(updateTaskStatus).not.toHaveBeenCalled();
    expect(
      within(backlog).getByRole('button', { name: 'TASK-1000: Keyboard draggable Task' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(task.title, { selector: '[aria-hidden="true"] *' }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('TASK-1000 Task 이동을 취소했습니다.'),
    );
    expect(card).toHaveFocus();
  });

  it.each(['body', 'board', 'outside'] as const)(
    'waits for the optimistic destination render and respects focus on %s',
    async (focusLocation) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <button type="button">Outside board</button>
          <TaskBoardRoute />
        </QueryClientProvider>,
      );
      const card = await screen.findByRole('button', {
        name: 'TASK-1000: Keyboard draggable Task',
      });
      card.focus();
      fireEvent.keyDown(card, { key: ' ', code: 'Space' });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      for (let step = 0; step < 2; step += 1) {
        fireEvent.keyDown(document, { key: 'ArrowRight', code: 'ArrowRight' });
      }
      const outside = screen.getByRole('button', { name: 'Outside board' });
      if (focusLocation === 'outside') outside.focus();
      fireEvent.keyDown(document, { key: ' ', code: 'Space' });
      if (focusLocation === 'body') card.blur();
      const destination = await within(screen.getByLabelText('진행 중 열')).findByRole('button', {
        name: 'TASK-1000: Keyboard draggable Task',
      });
      await waitFor(() => expect(updateTaskStatus).toHaveBeenCalled());
      if (focusLocation === 'outside') expect(outside).toHaveFocus();
      else expect(destination).toHaveFocus();
    },
  );

  it.each(['ordinary rejection', 'rollback committed before rejection', 'outside focus'] as const)(
    'returns focus after a rejected committed move: %s',
    async (order) => {
      let rejectUpdate!: (error: Error) => void;
      let releaseSettled!: () => void;
      const settled = new Promise<void>((resolve) => {
        releaseSettled = resolve;
      });
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
        mutationCache: new MutationCache({
          onSettled: () => (order === 'rollback committed before rejection' ? settled : undefined),
        }),
      });
      vi.mocked(updateTaskStatus).mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          rejectUpdate = reject;
        }),
      );
      render(
        <QueryClientProvider client={client}>
          <button type="button">Outside board</button>
          <TaskBoardRoute />
        </QueryClientProvider>,
      );
      const card = await screen.findByRole('button', { name: /TASK-1000:/ });
      card.focus();
      fireEvent.keyDown(card, { key: ' ', code: 'Space' });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      fireEvent.keyDown(document, { key: 'ArrowRight', code: 'ArrowRight' });
      fireEvent.keyDown(document, { key: 'ArrowRight', code: 'ArrowRight' });
      fireEvent.keyDown(document, { key: ' ', code: 'Space' });
      const destination = await within(screen.getByLabelText('진행 중 열')).findByRole('button', {
        name: /TASK-1000:/,
      });
      await waitFor(() => expect(destination).toHaveFocus());
      const outside = screen.getByRole('button', { name: 'Outside board' });
      if (order === 'outside focus') outside.focus();
      await act(async () => {
        rejectUpdate(new Error('Move rejected'));
      });
      const origin = await within(screen.getByLabelText('대기 열')).findByRole('button', {
        name: /TASK-1000:/,
      });
      if (order === 'rollback committed before rejection') {
        expect(client.isMutating()).toBe(1);
        expect(document.body).toHaveFocus();
        await act(async () => {
          releaseSettled();
        });
      }
      await waitFor(() => expect(client.isMutating()).toBe(0));
      if (order === 'outside focus') expect(outside).toHaveFocus();
      else await waitFor(() => expect(origin).toHaveFocus());
    },
  );

  it('follows a rejected Task through rollback and a third-status refetch', async () => {
    let rejectUpdate!: (error: Error) => void;
    vi.mocked(updateTaskStatus).mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectUpdate = reject;
      }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    card.focus();
    fireEvent.keyDown(card, { code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.keyDown(document, { code: 'ArrowRight' });
    fireEvent.keyDown(document, { code: 'ArrowRight' });
    fireEvent.keyDown(document, { code: 'Space' });
    const destination = await within(screen.getByLabelText('진행 중 열')).findByRole('button', {
      name: /TASK-1000:/,
    });
    await waitFor(() => expect(destination).toHaveFocus());
    const refetch = holdLists();
    await act(async () => {
      rejectUpdate(new ApiError(409, { code: 'conflict.stale_write', message: 'Stale move' }));
    });
    const rollback = await within(screen.getByLabelText('대기 열')).findByRole('button', {
      name: /TASK-1000:/,
    });
    await waitFor(() => expect(rollback).toHaveFocus());
    await act(async () => {
      refetch.release([{ ...task, status: 'review' }]);
    });
    const serverCard = await within(screen.getByLabelText('검토 열')).findByRole('button', {
      name: /TASK-1000:/,
    });
    await waitFor(() => expect(serverCard).toHaveFocus());
    expect(client.isFetching({ queryKey: ['tasks'] })).toBe(0);
  });

  it('retains rejected keyboard recovery until a deferred reconciliation settles', async () => {
    const other = {
      ...task,
      id: '10000000-0000-0000-0000-000000000002',
      display_id: 'TASK-1001',
      title: 'Other Task',
    };
    vi.mocked(listTasks).mockImplementation(boardList([task, other]));
    let releaseOther!: (value: never) => void;
    let rejectTask!: (error: Error) => void;
    vi.mocked(updateTaskStatus)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          releaseOther = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          rejectTask = reject;
        }),
      );
    vi.mocked(getTask).mockResolvedValue({ ...other, source: null });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(ME_QUERY_KEY, { actor: { role_level: 'admin' } });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute selectedParam={other.id} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: '다음 상태로 이동' }));
    await waitFor(() => expect(updateTaskStatus).toHaveBeenCalledTimes(1));
    const card = screen.getByRole('button', { name: /TASK-1000:/ });
    card.focus();
    fireEvent.keyDown(card, { code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.keyDown(document, { code: 'ArrowRight' });
    fireEvent.keyDown(document, { code: 'Space' });
    await waitFor(() => expect(updateTaskStatus).toHaveBeenCalledTimes(2));
    const refetch = holdLists();
    await act(async () => {
      rejectTask(new ApiError(409, { code: 'conflict.stale_write', message: 'Stale move' }));
    });
    await waitFor(() => expect(client.isMutating()).toBe(1));
    const rollback = within(screen.getByLabelText('대기 열')).getByRole('button', {
      name: /TASK-1000:/,
    });
    await waitFor(() => expect(rollback).toHaveFocus());
    expect(client.isFetching({ queryKey: ['tasks'] })).toBe(0);
    await act(async () => {
      releaseOther({ ...other, status: 'todo' } as never);
    });
    await waitFor(() => expect(client.isFetching({ queryKey: ['tasks'] })).toBeGreaterThan(0));
    await act(async () => {
      refetch.release([
        { ...task, status: 'review' },
        { ...other, status: 'todo' },
      ]);
    });
    const serverCard = await within(screen.getByLabelText('검토 열')).findByRole('button', {
      name: /TASK-1000:/,
    });
    await waitFor(() => expect(serverCard).toHaveFocus());
    await waitFor(() => expect(client.isFetching({ queryKey: ['tasks'] })).toBe(0));
    serverCard.blur();
    act(() =>
      setBoardData(client, [
        { ...task, status: 'doing' },
        { ...other, status: 'todo' },
      ]),
    );
    await within(screen.getByLabelText('진행 중 열')).findByRole('button', { name: /TASK-1000:/ });
    expect(document.body).toHaveFocus();
  });

  it('keeps Next and the status Select waiting in place while a drag saves, then moves on from its result', async () => {
    const review: TaskDetailDto = { ...task, status: 'review', source: null, updated_at: '2026-07-12T00:00:00.000Z' };
    const doing: TaskDetailDto = { ...task, status: 'doing', source: null, updated_at: '2026-07-11T00:00:00.000Z' };
    let acceptDrag!: (result: TaskDetailDto) => void;
    let resolveNext!: (result: TaskDetailDto) => void;
    vi.mocked(updateTaskStatus)
      .mockClear()
      .mockReturnValueOnce(new Promise((resolve) => { acceptDrag = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveNext = resolve; }));
    vi.mocked(getTask).mockClear().mockResolvedValue({ ...task, source: null });
    const client = createFeatureQueryClient();
    await client.fetchQuery({
      ...meBridgeQueryOptions(),
      queryFn: async () => ({
        actor: {
          id: task.created_by,
          external_id: 'board-admin',
          email: 'board@example.test',
          display_name: 'Board Admin',
          role_level: 'admin',
        },
        workspace_id: task.workspace_id,
      }),
    });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute selectedParam={task.id} />
      </QueryClientProvider>,
    );
    const next = await screen.findByRole('button', { name: '다음 상태로 이동' });
    expect(getTask).toHaveBeenCalledWith(task.id, expect.any(AbortSignal));
    await startKeyboardDrag(await screen.findByRole('button', { name: /TASK-1000:/ }));
    await aimRight(task.display_id, '할 일');
    await aimRight(task.display_id, '진행 중');
    dropCard();
    await waitFor(() => expect(updateTaskStatus).toHaveBeenNthCalledWith(
      1, task.id, 'doing', expect.objectContaining({ ifMatch: task.updated_at }),
    ));
    await within(screen.getByLabelText('진행 중 열')).findByRole('button', { name: /TASK-1000:/ });
    const select = screen.getByRole('combobox', { name: '상태' });
    for (const control of [next, select]) {
      expect(control).toBeEnabled();
      expect(control).toHaveAttribute('aria-disabled', 'true');
      control.focus();
      fireEvent.pointerDown(control, { button: 0, ctrlKey: false, pointerType: 'mouse' });
      fireEvent.click(control);
      // The typed letter would pick «검토» on a closed Select.
      for (const key of ['Enter', ' ', 'ArrowDown', '검']) fireEvent.keyDown(control, { key });
      expect(control).toHaveFocus();
    }
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(client.isMutating()).toBe(1);
    expect(updateTaskStatus).toHaveBeenCalledTimes(1);
    expect(within(screen.getByLabelText('진행 중 열')).getByRole('button', { name: /TASK-1000:/ })).toBeInTheDocument();
    expect(select).toHaveTextContent('진행 중');

    vi.mocked(listTasks).mockImplementation(boardList([doing]));
    vi.mocked(getTask).mockResolvedValue(doing);
    await act(async () => acceptDrag(doing));
    expect(select).toHaveFocus();
    expect(next).not.toHaveAttribute('aria-disabled');
    expect(select).not.toHaveAttribute('aria-disabled');
    expect(updateTaskStatus).toHaveBeenCalledTimes(1);
    fireEvent.click(next);
    await waitFor(() => expect(updateTaskStatus).toHaveBeenNthCalledWith(
      2, task.id, review.status, expect.objectContaining({ ifMatch: doing.updated_at }),
    ));

    vi.mocked(listTasks).mockImplementation(boardList([review]));
    vi.mocked(getTask).mockResolvedValue(review);
    await act(async () => resolveNext(review));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await waitFor(() => expect(client.isFetching({ queryKey: ['tasks'] })).toBe(0));
    expect(within(screen.getByLabelText('검토 열')).getByRole('button', { name: /TASK-1000:/ }))
      .toBeInTheDocument();
  });

  it('does not redirect focus after a keyboard move is rejected, with Next pressed during its save', async () => {
    let rejectUpdate!: (error: Error) => void;
    const otherTask = {
      ...task,
      id: '10000000-0000-0000-0000-000000000002',
      display_id: 'TASK-1001',
      title: 'Other Task',
    };
    vi.mocked(listTasks).mockImplementation(boardList([task, otherTask]));
    vi.mocked(getTask).mockResolvedValue({ ...task, source: null });
    vi.mocked(updateTaskStatus).mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectUpdate = reject;
      }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    retireRefusedAnswers(client);
    client.setQueryData(ME_QUERY_KEY, { actor: { role_level: 'admin' } });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute selectedParam={task.id} />
      </QueryClientProvider>,
    );
    const next = await screen.findByRole('button', { name: '다음 상태로 이동' });
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    card.focus();
    fireEvent.keyDown(card, { code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.keyDown(document, { code: 'ArrowRight' });
    fireEvent.keyDown(document, { code: 'ArrowRight' });
    fireEvent.keyDown(document, { code: 'Space' });
    const destination = await within(screen.getByLabelText('진행 중 열')).findByRole('button', {
      name: /TASK-1000:/,
    });
    await waitFor(() => expect(destination).toHaveFocus());
    fireEvent.click(next);
    expect(updateTaskStatus).toHaveBeenCalledTimes(1);
    const other = screen.getByRole('button', { name: /TASK-1001:/ });
    other.focus();
    await act(async () => {
      rejectUpdate(new ApiError(409, { code: 'conflict.stale_write', message: 'Older move rejected' }));
    });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(updateTaskStatus).toHaveBeenCalledTimes(1);
    expect(other).toHaveFocus();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['tasks'] });
    });
    await within(screen.getByLabelText('대기 열')).findByRole('button', { name: /TASK-1000:/ });
    expect(other).toHaveFocus();
  });

  it('retires rejection recovery after refetch so later data cannot steal another card focus', async () => {
    let rejectUpdate!: (error: Error) => void;
    const otherTask = {
      ...task,
      id: '10000000-0000-0000-0000-000000000002',
      display_id: 'TASK-1001',
      title: 'Other Task',
    };
    vi.mocked(listTasks).mockImplementation(boardList([task, otherTask]));
    vi.mocked(updateTaskStatus).mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectUpdate = reject;
      }),
    );
    let releaseSettled!: () => void;
    const settled = new Promise<void>((resolve) => {
      releaseSettled = resolve;
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
      mutationCache: new MutationCache({ onSettled: () => settled }),
    });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('button', { name: /TASK-1000:/ });
    card.focus();
    fireEvent.keyDown(card, { code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.keyDown(document, { code: 'ArrowRight' });
    fireEvent.keyDown(document, { code: 'ArrowRight' });
    fireEvent.keyDown(document, { code: 'Space' });
    const destination = await within(screen.getByLabelText('진행 중 열')).findByRole('button', {
      name: /TASK-1000:/,
    });
    await waitFor(() => expect(destination).toHaveFocus());
    const refetch = holdLists();
    await act(async () => {
      rejectUpdate(new ApiError(409, { code: 'conflict.stale_write', message: 'Stale move' }));
    });
    await waitFor(() => expect(client.isFetching({ queryKey: ['tasks'] })).toBeGreaterThan(0));
    const other = screen.getByRole('button', { name: /TASK-1001:/ });
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    await act(async () => {
      refetch.release([{ ...task, status: 'review' }, otherTask]);
    });
    await within(screen.getByLabelText('검토 열')).findByRole('button', { name: /TASK-1000:/ });
    await waitFor(() => expect(client.isFetching({ queryKey: ['tasks'] })).toBe(0));
    vi.mocked(listTasks).mockImplementation(boardList([{ ...task, status: 'review' }, otherTask]));
    await act(async () => {
      releaseSettled();
    });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await waitFor(() => expect(client.isFetching({ queryKey: ['tasks'] })).toBe(0));
    expect(outside).toHaveFocus();
    other.focus();
    outside.remove();
    await act(async () => {
      setBoardData(client, [task, otherTask]);
    });
    await within(screen.getByLabelText('대기 열')).findByRole('button', { name: /TASK-1000:/ });
    expect(other).toHaveFocus();
  });

  it('abandons destination focus after rejection while the destination has no answer', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let rejectDestination!: (error: Error) => void;
    let rejectWrite!: (error: ApiError) => void;
    vi.mocked(updateTaskStatus).mockImplementationOnce(() =>
      new Promise((_resolve, reject) => { rejectWrite = reject; }));
    const pending = new Promise<never>((_resolve, reject) => { rejectDestination = reject; });
    const read = boardList([task]);
    vi.mocked(listTasks).mockImplementation((options) =>
      options?.status === 'doing' && options.limit === 50 ? pending : read(options));
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('button', {
      name: 'TASK-1000: Keyboard draggable Task',
    });
    card.focus();
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    for (let step = 0; step < 2; step += 1) {
      fireEvent.keyDown(document, { key: 'ArrowRight', code: 'ArrowRight' });
    }
    fireEvent.keyDown(document, { key: ' ', code: 'Space' });
    const destinationColumn = within(screen.getByLabelText('진행 중 열'));
    expect(await destinationColumn.findByRole('button', { name: /TASK-1000:/ })).toBeInTheDocument();
    await waitFor(() => expect(updateTaskStatus).toHaveBeenCalledOnce());
    await act(async () => rejectDestination(new Error('Destination read rejected')));
    await destinationColumn.findByRole('alert');
    await act(async () => rejectWrite(new ApiError(409, { code: 'conflict.stale_write', message: 'rejected' })));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await waitFor(() => expect(client.isFetching({ queryKey: ['tasks'] })).toBe(0));
    const returned = await within(screen.getByLabelText('대기 열')).findByRole('button', {
      name: 'TASK-1000: Keyboard draggable Task',
    });
    returned.blur();
    expect(document.body).toHaveFocus();

    vi.mocked(listTasks).mockImplementation(boardList([{ ...task, status: 'doing' }]));
    await act(async () => {
      await client.refetchQueries({ queryKey: ['tasks'] });
    });
    const destination = await within(screen.getByLabelText('진행 중 열')).findByRole('button', {
      name: 'TASK-1000: Keyboard draggable Task',
    });
    expect(destination).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });

  it('keeps focus on the card after a same-column keyboard drop', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('button', {
      name: 'TASK-1000: Keyboard draggable Task',
    });
    card.focus();
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.keyDown(document, { key: ' ', code: 'Space' });
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        'TASK-1000 Task를 대기 열에 놓았습니다.',
      ),
    );
    expect(updateTaskStatus).not.toHaveBeenCalled();
    expect(card).toHaveFocus();
  });

  it('clamps keyboard movement at the first column', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TaskBoardRoute />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('button', {
      name: 'TASK-1000: Keyboard draggable Task',
    });
    expect(document.getElementById(card.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Task를 집으려면 스페이스나 엔터를 누르세요. 화살표 키로 열을 옮기고, 스페이스나 엔터로 놓거나 Escape로 취소합니다.',
    );
    card.focus();
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.keyDown(document, { key: 'ArrowLeft', code: 'ArrowLeft' });
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        'TASK-1000 Task를 집었습니다. 현재 열: 대기.',
      ),
    );
    fireEvent.keyDown(document, { key: ' ', code: 'Space' });
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        'TASK-1000 Task를 대기 열에 놓았습니다.',
      ),
    );
    expect(updateTaskStatus).not.toHaveBeenCalled();
    expect(card).toHaveFocus();
  });
});
