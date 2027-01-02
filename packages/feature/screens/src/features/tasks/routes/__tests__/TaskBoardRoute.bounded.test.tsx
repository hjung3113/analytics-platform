import { TASK_LINK_MISSING_MESSAGE } from '../../../../lib/copy/tasks';
import { HOME_INBOX_COPY } from '../../../../lib/copy/home';
import { TASK_BOARD_COPY } from '../../../../lib/copy/task-board';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { TaskBoardRoute } from '../../../../test/screen-host/features/tasks/routes/TaskBoardRoute';
import type { ListTasksQuery, TaskDto, TaskStatus } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import fc from 'fast-check';
import type * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listBoardTasks, parseBoardQuery } from '../taskBoardTestServer';
import { TASK_STATUS_LABELS } from '../../../../lib/copy/enum-labels';

// #1178: the board loads one bounded page per status column, groups the open set for the other
// groupings, keeps operational totals in a three-request strip, and resolves unloaded deep links.

const MS = '30000000-0000-0000-0000-000000000003';
const OTHER_MS = '30000000-0000-0000-0000-000000000004';
const ACTOR = '20000000-0000-0000-0000-000000000002';
const STATUSES: TaskStatus[] = [
  'backlog',
  'todo',
  'doing',
  'review',
  'done',
  'released',
  'reopened',
];

const navigate = vi.hoisted(() => vi.fn());
const dnd = vi.hoisted(() => ({
  cardRendered: vi.fn(),
  onDragStart: null as null | ((event: unknown) => void),
  onDragEnd: null as null | ((event: unknown) => void),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => navigate,
  useRouter: () => ({ navigate }),
}));
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({
    children,
    onDragStart,
    onDragEnd,
  }: {
    children: React.ReactNode;
    onDragStart: (event: unknown) => void;
    onDragEnd: (event: unknown) => void;
  }) => {
    dnd.onDragStart = onDragStart;
    dnd.onDragEnd = onDragEnd;
    return children;
  },
  DragOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  KeyboardSensor: class {},
  PointerSensor: class {},
  useDraggable: () => {
    dnd.cardRendered();
    return { setNodeRef: vi.fn(), listeners: {}, attributes: {}, isDragging: false };
  },
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
  useSensor: () => ({}),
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
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [{ id: ACTOR, display_name: '김담당' }] }),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: vi.fn(async () => ({
    items: [
      { id: MS, name: 'Billing Ops', archived_at: null },
      { id: OTHER_MS, name: 'Other Ops', archived_at: null },
    ],
  })),
}));
vi.mock('sonner', () => ({
  Toaster: () => null,
  toast: { error: vi.fn(), warning: vi.fn() },
}));

const MILESTONE_ID = '50000000-0000-0000-0000-000000000001';
const MILESTONES = [
  {
    id: MILESTONE_ID,
    workspace_id: '90000000-0000-0000-0000-000000000009',
    display_id: 'MLS-1',
    primary_managed_system_id: MS,
    title: 'Launch',
    why: 'why',
    status: 'planning',
    owner_actor_id: ACTOR,
    analytics_area_id: null,
    start_date: '2026-10-01',
    target_date: '2026-12-31',
    created_by: ACTOR,
    created_at: '2026-07-10T00:00:00.000Z',
    updated_at: '2026-07-10T00:00:00.000Z',
    progress: { released_done: 0, in_flight: 0, queued: 0, total: 0, percent: 0 },
  },
];

let seq = 0;
function makeTask(status: TaskStatus, over: Partial<TaskDto> = {}): TaskDto {
  seq += 1;
  const id = `10000000-0000-0000-0000-${String(seq).padStart(12, '0')}`;
  return {
    id,
    workspace_id: '90000000-0000-0000-0000-000000000009',
    display_id: `TASK-${seq}`,
    primary_managed_system_id: MS,
    title: `Task ${seq}`,
    status,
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
    ...over,
  };
}
const many = (status: TaskStatus, count: number, over: Partial<TaskDto> = {}) =>
  Array.from({ length: count }, () => makeTask(status, over));

type Server = ReturnType<typeof startServer>;
function startServer(initial: TaskDto[], { checkVersions = false } = {}) {
  const tasks = [...initial];
  const lists: ListTasksQuery[] = [];
  const patches: Array<{ id: string; body: unknown }> = [];
  const detailReads: string[] = [];
  const versions: Array<string | null> = [];
  const grants = new Set([MS, OTHER_MS]);
  let version = 0;
  const holds = {
    lists: false,
    doingSummary: undefined as Promise<void> | undefined,
    patch: new Map<string, { gate: Promise<void>; fail: boolean }>(),
    release: new Map<string, (fail: boolean) => void>(),
    read: new Map<TaskStatus, Promise<void>>(),
    /** Like `read`, but the server looks at its Tasks only after it. */
    observe: new Map<TaskStatus, Promise<void>>(),
    /** The write is done and its answer is on the way. */
    reply: undefined as Promise<void> | undefined,
    detail: undefined as Promise<void> | undefined,
    failDetail: false,
    /** The permission check waits for it, then fails. */
    check: undefined as Promise<void> | undefined,
    refusal: 404,
    failColumn: new Set<TaskStatus>(),
    failPage: false,
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const method = init?.method ?? 'GET';
      if (url.pathname === '/me') {
        return json({
          actor: {
            id: ACTOR, external_id: 'board-admin', email: 'board@example.test',
            display_name: 'Board Admin', role_level: 'admin',
          },
          workspace_id: '90000000-0000-0000-0000-000000000009',
        });
      }
      if (url.pathname === '/tasks') {
        const query = parseBoardQuery(Object.fromEntries(url.searchParams));
        lists.push(query);
        if (query.status && query.limit !== 1) await holds.observe.get(query.status);
        const body = listBoardTasks(tasks, Object.fromEntries(url.searchParams), (task, filters) =>
          grants.has(task.primary_managed_system_id) && (!filters.public_update || task.status === 'released'));
        if (holds.failPage && query.cursor) return json({ code: 'validation.invalid_input', message: 'invalid cursor' }, 400);
        if (query.status && query.limit !== 1) await holds.read.get(query.status);
        if (query.status && query.limit !== 1 && holds.failColumn.has(query.status)) {
          return json({ code: 'internal.unexpected', message: 'column failed' }, 500);
        }
        if (holds.doingSummary && query.limit === 1 && query.status === 'doing') await holds.doingSummary;
        if (holds.lists) await new Promise(() => {});
        return json(body);
      }
      const detail = /^\/tasks\/([^/]+)$/.exec(url.pathname);
      if (detail) {
        const id = detail[1] as string;
        const found = tasks.find((task) => task.id === id && grants.has(task.primary_managed_system_id));
        if (method === 'PATCH') {
          const body = JSON.parse(String(init?.body));
          patches.push({ id, body });
          const ifMatch = new Headers(init?.headers).get('If-Match');
          versions.push(ifMatch);
          const hold = holds.patch.get(id);
          if (hold) {
            await hold.gate;
            if (hold.fail) return json({ code: 'internal.unexpected', message: 'failed' }, 500);
          }
          if (!found || !grants.has(found.primary_managed_system_id)) {
            return json({ code: 'permission.denied', message: 'missing grant' }, 403);
          }
          if (checkVersions && ifMatch !== found.updated_at) {
            return json({ code: 'conflict.stale_write', message: 'stale version' }, 409);
          }
          found.status = body.status;
          if (checkVersions) found.updated_at = new Date(Date.UTC(2026, 7, 1, 0, 0, ++version)).toISOString();
          const receipt = { ...found, source: null };
          await holds.reply;
          return json(receipt);
        }
        detailReads.push(id);
        if (holds.failDetail) return json({ code: 'internal.unexpected', message: 'detail failed' }, 500);
        if (holds.detail) await holds.detail;
        return found
          ? json({ ...found, source: null })
          : json({ code: holds.refusal === 404 ? 'not_found.record' : 'permission.denied', message: 'missing' }, holds.refusal);
      }
      if (url.pathname === '/milestones') return json({ items: MILESTONES });
      if (url.pathname === '/me/permissions/check' && holds.check) {
        await holds.check;
        return json({ code: 'internal.unexpected', message: 'check failed' }, 503);
      }
      return json({ code: 'not_found.record', message: 'unstubbed' }, 404);
    }),
  );
  return {
    tasks,
    lists,
    patches,
    detailReads,
    grants,
    versions,
    holds,
    boardLists: () => lists.filter((q) => q.limit !== 1),
    hold(id: string) {
      let release!: (fail: boolean) => void;
      const entry = { fail: false, gate: Promise.resolve() };
      entry.gate = new Promise<void>((resolve) => {
        release = (fail) => {
          entry.fail = fail;
          resolve();
        };
      });
      holds.patch.set(id, entry);
      holds.release.set(id, release);
    },
  };
}

function mount(
  props: React.ComponentProps<typeof TaskBoardRoute> = {},
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const view = (next: React.ComponentProps<typeof TaskBoardRoute>) => (
    <QueryClientProvider client={client}>
      <TaskBoardRoute {...next} />
    </QueryClientProvider>
  );
  const utils = render(view(props));
  return { client, ...utils, rerenderBoard: (next: typeof props) => utils.rerender(view(next)) };
}

const column = (status: string) =>
  screen.getByLabelText(`${TASK_STATUS_LABELS[status as keyof typeof TASK_STATUS_LABELS]} 열`);
const headerCount = (status: string) => column(status).querySelector('header span:last-child');
const stat = (label: string) =>
  screen.getAllByText(label).find((el) => !el.closest('header'))?.nextElementSibling;
const cardsIn = (status: string) =>
  within(column(status)).queryAllByRole('button', { name: /^TASK-\d+:/ });

async function drag(task: TaskDto, over: string) {
  const active = { id: task.id, data: { current: { task } } };
  await act(async () => {
    dnd.onDragStart?.({ active, activatorEvent: new MouseEvent('pointerdown') });
    dnd.onDragEnd?.({ active, over: { id: over }, activatorEvent: new MouseEvent('pointerup') });
    await Promise.resolve();
  });
}

describe('bounded Task board (#1178)', () => {
  let server: Server;
  let backlog: TaskDto[];
  let done: TaskDto[];

  it('drops a pending move when exact detail refuses first and rereads the columns', async () => {
    const moving = makeTask('backlog');
    const stays = makeTask('backlog', { primary_managed_system_id: OTHER_MS });
    const model = startServer([moving, stays]);
    const { client } = mount({ selectedParam: moving.id }, createFeatureQueryClient());
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(2));
    model.hold(moving.id);
    await drag(moving, 'todo');
    expect(cardsIn('todo')).toHaveLength(1);
    model.grants.delete(MS);
    let release!: () => void;
    model.holds.read.set('backlog', new Promise<void>((resolve) => { release = resolve; }));
    const before = model.boardLists().length;
    await act(async () => { await client.refetchQueries({ queryKey: ['task', moving.id] }); });
    await waitFor(() => expect(cardsIn('todo')).toHaveLength(0));
    // The cached page still holds the refused Task; the board does not draw or count it.
    expect(cardsIn('backlog').map((card) => card.textContent)).toEqual([expect.stringContaining(stays.title)]);
    expect(headerCount('backlog')).toHaveTextContent(/^1$/);
    await waitFor(() => expect(model.boardLists().length).toBeGreaterThan(before));
    await act(async () => release());
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(1));
    expect(cardsIn('backlog')[0]).toHaveTextContent(stays.title);
    await act(async () => model.holds.release.get(moving.id)?.(false));
  });

  it('uses a detail answer after acknowledgement in the board and Next', async () => {
    const moving = makeTask('backlog');
    const model = startServer([moving]);
    const { client } = mount({ selectedParam: moving.id }, createFeatureQueryClient());
    const next = await screen.findByRole('button', { name: '다음 상태로 이동' });
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(1));
    model.hold(moving.id);
    await drag(moving, 'todo');
    model.holds.lists = true;
    await act(async () => model.holds.release.get(moving.id)?.(false));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    moving.status = 'doing';
    await act(async () => { await client.refetchQueries({ queryKey: ['task', moving.id] }); });
    await waitFor(() => expect(cardsIn('doing')).toHaveLength(1));
    expect(cardsIn('todo')).toHaveLength(0);
    fireEvent.click(next);
    await waitFor(() => expect(model.patches.at(-1)?.body).toEqual({ status: 'review' }));
  });

  it('sends a move before a first destination read fails, and the next one after the save', async () => {
    const moving = makeTask('backlog');
    const model = startServer([moving]);
    let release!: () => void;
    model.holds.read.set('todo', new Promise<void>((resolve) => { release = resolve; }));
    model.holds.failColumn.add('todo');
    const client = createFeatureQueryClient();
    client.setDefaultOptions({ queries: { retry: false } });
    mount({ selectedParam: moving.id }, client);
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(1));
    model.hold(moving.id);
    await drag(moving, 'todo');
    const standsInTodo = () => {
      expect([cardsIn('backlog').length, cardsIn('todo').length]).toEqual([0, 1]);
      expect(headerCount('backlog')).toHaveTextContent(/^0$/);
      expect(headerCount('todo')).toHaveTextContent(/^—$/);
    };
    standsInTodo();
    expect(within(column('todo')).getByText(TASK_BOARD_COPY.columnLoading)).toBeInTheDocument();
    await act(async () => release());
    await within(column('todo')).findByRole('button', { name: HOME_INBOX_COPY.retry });
    standsInTodo();
    expect(model.patches.map(({ body }) => body)).toEqual([{ status: 'todo' }]);
    await drag(moving, 'doing');
    expect(model.patches).toHaveLength(1);
    await act(async () => model.holds.release.get(moving.id)?.(false));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(model.patches).toHaveLength(1);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    standsInTodo();
    model.holds.failColumn.clear();
    fireEvent.click(within(column('todo')).getByRole('button', { name: HOME_INBOX_COPY.retry }));
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent(/^1$/));
    expect(cardsIn('todo')).toHaveLength(1);
    expect(within(column('todo')).queryByRole('button', { name: HOME_INBOX_COPY.retry })).not.toBeInTheDocument();
    await drag({ ...moving, status: 'todo' }, 'doing');
    await waitFor(() => expect(model.patches.map(({ body }) => body)).toEqual([
      { status: 'todo' }, { status: 'doing' },
    ]));
  });

  it('keeps one card when the new search source answers before the destination', async () => {
    const moving = makeTask('backlog', { title: 'Matching task' });
    const model = startServer([moving]);
    const { rerenderBoard, client } = mount({}, createFeatureQueryClient());
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent(/^0$/));
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(1));
    model.hold(moving.id);
    await drag(moving, 'todo');
    expect(cardsIn('todo')).toHaveLength(1);
    let release!: () => void;
    model.holds.read.set('todo', new Promise<void>((resolve) => { release = resolve; }));
    rerenderBoard({ q: 'Matching' });
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['tasks', 'board'] }).some(
      (query) => (query.queryKey[2] as { q?: string; status: string }).q === 'Matching' &&
        (query.queryKey[2] as { status: string }).status === 'backlog' && query.state.status === 'success',
    )).toBe(true));
    expect(cardsIn('backlog')).toHaveLength(0);
    expect(cardsIn('todo')).toHaveLength(1);
    expect(headerCount('todo')).toHaveTextContent(/^1$/);
    await act(async () => release());
    await waitFor(() => expect(client.isFetching({ queryKey: ['tasks', 'board'] })).toBe(0));
    expect(cardsIn('todo')).toHaveLength(1);
    expect(headerCount('todo')).toHaveTextContent(/^1$/);
    expect(cardsIn('backlog')).toHaveLength(0);
    await act(async () => model.holds.release.get(moving.id)?.(false));
  });

  it('C24 draws a pressed card while every column of its own system loads, and after all of them failed', async () => {
    const moving = makeTask('backlog');
    const model = startServer([moving]);
    const { rerenderBoard } = mount();
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(1));
    model.hold(moving.id);
    await drag(moving, 'todo');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    for (const status of STATUSES) { model.holds.read.set(status, gate); model.holds.failColumn.add(status); }
    rerenderBoard({ managedSystem: MS });
    expect(cardsIn('todo')).toHaveLength(1);
    expect(headerCount('todo')).toHaveTextContent(/^—$/);
    await act(async () => release());
    for (const status of STATUSES) await within(column(status)).findByRole('button', { name: HOME_INBOX_COPY.retry });
    expect(cardsIn('todo')).toHaveLength(1);
    model.holds.failColumn.clear();
    // The end of the save reads the lists again.
    await act(async () => model.holds.release.get(moving.id)?.(false));
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent(/^1$/));
    expect(cardsIn('todo')).toHaveLength(1);
  });

  it('C26 draws no pressed card of a system that answers empty until its permission check says so', async () => {
    const moving = makeTask('backlog');
    const model = startServer([moving]);
    const { rerenderBoard } = mount();
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(1));
    model.hold(moving.id);
    await drag(moving, 'todo');
    expect(cardsIn('todo')).toHaveLength(1);
    model.grants.delete(MS);
    model.holds.detail = new Promise<void>(() => {});
    let release!: () => void;
    model.holds.check = new Promise<void>((resolve) => { release = resolve; });
    rerenderBoard({ managedSystem: MS });
    const pressed = () => screen.queryByRole('button', { name: new RegExp(`^${moving.display_id}:`) });
    await waitFor(() => expect(pressed()).toBeNull());
    await act(async () => release());
    expect(await screen.findByRole('button', { name: HOME_INBOX_COPY.retry })).toBeInTheDocument();
    expect(pressed()).toBeNull();
  });

  it('C25 does not add a moved card to an earlier search that already counts it in an unread page', async () => {
    const moving = makeTask('backlog', { title: 'Matching moved' });
    const model = startServer([moving]);
    const { rerenderBoard, client } = mount({}, createFeatureQueryClient());
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(1));
    await drag(moving, 'todo');
    await waitFor(() => expect(model.patches).toHaveLength(1));
    model.tasks.unshift(...many('todo', 50, { title: 'Matching other', updated_at: '2026-09-01T00:00:00.000Z' }));
    await act(() => client.invalidateQueries({ queryKey: ['tasks', 'board'] }));
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent(/^51$/));
    let release!: () => void;
    model.holds.read.set('todo', new Promise<void>((resolve) => { release = resolve; }));
    rerenderBoard({ q: 'Matching' });
    await waitFor(() => expect(client.isFetching({ queryKey: ['tasks', 'board'] })).toBe(1));
    expect(headerCount('todo')).toHaveTextContent(/^51$/);
    await act(async () => release());
    await waitFor(() => expect(client.isFetching({ queryKey: ['tasks', 'board'] })).toBe(0));
    expect(headerCount('todo')).toHaveTextContent(/^51$/);
  });

  it('drops a Released card and its source count when its wanted status leaves the public-update filter', async () => {
    const moving = makeTask('released');
    const stays = makeTask('released');
    server = startServer([moving, stays]);
    mount({ publicUpdate: 'missing' });
    await waitFor(() => expect(headerCount('released')).toHaveTextContent('2'));
    server.hold(moving.id);
    await drag(moving, 'todo');
    expect(cardsIn('todo')).toHaveLength(0);
    expect(headerCount('todo')).toHaveTextContent('0');
    expect(cardsIn('released')).toHaveLength(1);
    expect(headerCount('released')).toHaveTextContent('1');
  });

  it('projects real board gestures, filters, pages and grant changes across either answer order', async () => {
    await fc.assert(fc.asyncProperty(fc.boolean(), async (sourceFirst) => {
      const moving = makeTask('backlog', { title: 'Move candidate' });
      const others = many('backlog', 50, { primary_managed_system_id: OTHER_MS, title: 'Other task' });
      const initialVersion = moving.updated_at;
      const model = startServer([moving, ...others], { checkVersions: true });
      const queryClient = createFeatureQueryClient();
      queryClient.setDefaultOptions({ queries: { retry: false } });
      const { client, container, rerenderBoard, unmount } = mount({ selectedParam: moving.id }, queryClient);
      const user = userEvent.setup();
      const firstPage = others.slice(0, 49);
      const check = async (expected: Partial<Record<TaskStatus, { cards: TaskDto[]; total: number }>>) => {
        await waitFor(() => {
          for (const status of STATUSES) {
            const { cards, total } = expected[status] ?? { cards: [], total: 0 };
            const ids = [...column(status).querySelectorAll<HTMLElement>('[data-task-board-card-id]')]
              .map((card) => card.dataset.taskBoardCardId).sort();
            expect(ids).toEqual(cards.map((task) => task.id).sort());
            expect(headerCount(status)).toHaveTextContent(new RegExp(`^${total}$`));
          }
        });
      };
      const changeView = async (name: string) => {
        fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
        fireEvent.click(await screen.findByRole('radio', { name }));
      };
      try {
        await check({ backlog: { cards: [moving, ...firstPage], total: 51 } });
        const next = await screen.findByRole('button', { name: '다음 상태로 이동' });
        model.hold(moving.id);
        await drag(moving, 'todo');
        const beforePage = { backlog: { cards: firstPage, total: 50 }, todo: { cards: [moving], total: 1 } };
        await check(beforePage);
        const more = within(column('backlog')).getByRole('button', { name: HOME_INBOX_COPY.loadMore });
        model.holds.failPage = true;
        fireEvent.click(more);
        await within(column('backlog')).findByRole('button', { name: HOME_INBOX_COPY.retry });
        await check(beforePage);
        model.holds.failPage = false;
        fireEvent.click(within(column('backlog')).getByRole('button', { name: HOME_INBOX_COPY.retry }));
        await check({ backlog: { cards: others, total: 50 }, todo: { cards: [moving], total: 1 } });
        fireEvent.click(next);
        const select = screen.getByRole('combobox', { name: '상태' });
        expect(select).toHaveTextContent(TASK_STATUS_LABELS.todo);
        select.focus();
        await user.keyboard('{Enter}{ArrowDown}{Enter}');
        await check({ backlog: { cards: others, total: 50 }, todo: { cards: [moving], total: 1 } });
        expect(model.patches).toEqual([{ id: moving.id, body: { status: 'todo' } }]);

        rerenderBoard({ q: 'Other' });
        await check({ backlog: { cards: others.slice(0, 50), total: 50 } });
        await changeView('우선순위');
        await waitFor(() => {
          const group = screen.getByLabelText('높음 열');
          expect(group.querySelector('header span:last-child')).toHaveTextContent(/^50$/);
          expect([...container.querySelectorAll<HTMLElement>('[data-task-board-card-id]')]
            .map((card) => card.dataset.taskBoardCardId).sort()).toEqual(others.map(({ id }) => id).sort());
        });
        await changeView('상태 (기본)');
        rerenderBoard({});
        await check({ backlog: { cards: others, total: 50 }, todo: { cards: [moving], total: 1 } });

        await act(async () => model.holds.release.get(moving.id)?.(false));
        await waitFor(() => expect(client.isMutating()).toBe(0));
        await check({ backlog: { cards: others, total: 50 }, todo: { cards: [moving], total: 1 } });
        await waitFor(() => expect(client.isFetching({ queryKey: ['tasks'] })).toBe(0));
        const savedVersion = moving.updated_at;
        model.holds.patch.delete(moving.id);
        await drag(moving, 'review');
        await waitFor(() => expect(model.patches.at(-1)).toEqual({ id: moving.id, body: { status: 'review' } }));
        expect(model.versions).toEqual([initialVersion, savedVersion]);
        await check({ backlog: { cards: others, total: 50 }, review: { cards: [moving], total: 1 } });
        await waitFor(() => expect(client.isFetching({ queryKey: ['tasks'] })).toBe(0));

        // Keep the role and the other system's grant while another write is pending.
        model.hold(moving.id);
        await drag(moving, 'done');
        await check({ backlog: { cards: others, total: 50 }, done: { cards: [moving], total: 1 } });
        model.grants.delete(MS);
        const order: TaskStatus[] = sourceFirst ? ['review', 'done'] : ['done', 'review'];
        const release = new Map<TaskStatus, () => void>();
        for (const status of order) model.holds.read.set(status, new Promise((resolve) => release.set(status, resolve)));
        const refresh = client.refetchQueries({ queryKey: ['tasks', 'board'], type: 'active' });
        for (const status of order) {
          await act(async () => release.get(status)?.());
          // Once the source leaves the Task out too, its exact read says at once that it is gone.
          const hasMoving = status === order[0] && !sourceFirst;
          await check({ backlog: { cards: others, total: 50 }, done: { cards: hasMoving ? [moving] : [], total: hasMoving ? 1 : 0 } });
        }
        await refresh;
        await act(async () => model.holds.release.get(moving.id)?.(false));
        await waitFor(() => expect(client.isMutating()).toBe(0));
        await check({ backlog: { cards: others, total: 50 } });
      } finally {
        unmount();
        await client.cancelQueries();
        client.clear();
      }
    }), { seed: 5005, numRuns: 4, examples: [[true], [false]] });
  }, 30_000);

  describe('a moved card that no list holds', () => {
    const gate = () => {
      let open!: () => void;
      const wait = new Promise<void>((resolve) => { open = resolve; });
      return { wait, open: () => act(async () => open()) };
    };
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    async function start(tasks: TaskDto[], props: React.ComponentProps<typeof TaskBoardRoute> = {}, held?: Promise<void>,
      heldColumns: TaskStatus[] = ['todo']) {
      const model = startServer(tasks, { checkVersions: true });
      if (held) for (const status of heldColumns) model.holds.read.set(status, held);
      const { client } = mount(props, createFeatureQueryClient());
      await waitFor(() => expect(cardsIn((tasks[0] as TaskDto).status)).not.toHaveLength(0));
      await settle();
      return {
        model, client,
        read: (status: TaskStatus | 'open') => act(async () => {
          void client.refetchQueries({ queryKey: ['tasks', 'board'], type: 'active',
            predicate: ({ queryKey }) => (queryKey[2] as { status: string }).status === status });
        }),
        readExact: (id: string) => act(async () => { await client.refetchQueries({ queryKey: ['task', id] }); }),
        /** Drags the Task; the server does the write, and its reply waits for the returned gate. */
        async commit(task: TaskDto, target: TaskStatus) {
          const reply = gate();
          model.holds.reply = reply.wait;
          await drag(task, target);
          await settle();
          expect(task.status).toBe(target);
          return reply;
        },
      };
    }
    const expectBoard = (expected: Partial<Record<TaskStatus, number>>, unanswered: TaskStatus[] = []) => {
      for (const status of STATUSES) {
        expect([status, cardsIn(status).length, headerCount(status)?.textContent])
          .toEqual([status, expected[status] ?? 0, unanswered.includes(status) ? '—' : String(expected[status] ?? 0)]);
      }
    };

    const groupBy = async (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
      fireEvent.click(await screen.findByRole('radio', { name }));
      await settle();
    };

    it.each(['상태 (기본)', '우선순위', '시스템', '담당자'].flatMap((grouping) =>
      [403, 404].flatMap((refusal) => [true, false].map((pressed) => ({ grouping, refusal, pressed })))))(
      'C21 hides a refused Task before any list answers: $grouping, $refusal, pressed $pressed',
      async ({ grouping, refusal, pressed }) => {
        const moving = makeTask('backlog');
        const stays = makeTask('backlog', { primary_managed_system_id: OTHER_MS });
        const { model, readExact } = await start([moving, stays], { selectedParam: moving.id });
        if (grouping !== '상태 (기본)') await groupBy(grouping);
        const ids = () => [...document.querySelectorAll<HTMLElement>('[data-task-board-card-id]')]
          .map((card) => card.dataset.taskBoardCardId).sort();
        const total = () => screen.getAllByLabelText(/ 열$/)
          .reduce((sum, { children: [header] }) => sum + Number(header?.querySelector('span:last-child')?.textContent), 0);
        await waitFor(() => expect(ids()).toEqual([moving.id, stays.id].sort()));
        expect(total()).toBe(2);
        model.hold(moving.id);
        if (pressed) fireEvent.click(await screen.findByRole('button', { name: '다음 상태로 이동' }));
        await settle();
        model.grants.delete(MS);
        model.holds.refusal = refusal;
        model.holds.lists = true;
        await readExact(moving.id);
        await settle();
        expect(ids()).toEqual([stays.id]);
        expect(total()).toBe(1);
        if (grouping === '상태 (기본)') expectBoard({ backlog: 1 });
        await act(async () => model.holds.release.get(moving.id)?.(false));
        await settle();
        expect(ids()).toEqual([stays.id]);
        // A newer answer that holds the Task brings it back.
        model.grants.add(MS);
        await readExact(moving.id);
        await settle();
        expect(ids()).toEqual([moving.id, stays.id].sort());
        expect(total()).toBe(2);
      },
    );

    it('C17 keeps the card when another grouping lists the Task and the status lists have not answered yet', async () => {
      const moving = makeTask('backlog');
      const { model, read, commit } = await start([moving]);
      const reply = await commit(moving, 'todo');
      const destination = gate();
      model.holds.read.set('todo', destination.wait);
      await read('backlog');
      await settle();
      expectBoard({ todo: 1 });
      await groupBy('우선순위');
      await reply.open();
      await read('open');
      await settle();
      expect(document.querySelectorAll('[data-task-board-card-id]')).toHaveLength(1);
      await groupBy('상태 (기본)');
      expectBoard({ todo: 1 });
      await destination.open();
      await settle();
      expectBoard({ todo: 1 });
    });

    it.each(['drag', 'Next'])('C17 keeps the card through a second press while neither column has answered: %s', async (surface) => {
      const moving = makeTask('backlog');
      const stays = makeTask('backlog');
      const destinations = gate();
      const { model, read, commit } = await start([moving, stays], { selectedParam: moving.id }, destinations.wait, ['todo', 'doing']);
      const reply = await commit(moving, 'todo');
      await read('backlog');
      await reply.open();
      await settle();
      expectBoard({ backlog: 1, todo: 1 }, ['todo', 'doing']);
      const saved = moving.updated_at;
      model.hold(moving.id);
      if (surface === 'drag') await drag(moving, 'doing');
      else fireEvent.click(screen.getByRole('button', { name: '다음 상태로 이동' }));
      await settle();
      expect(model.patches.at(-1)).toEqual({ id: moving.id, body: { status: 'doing' } });
      expect(model.versions.at(-1)).toBe(saved);
      expectBoard({ backlog: 1, doing: 1 }, ['todo', 'doing']);
      await act(async () => model.holds.release.get(moving.id)?.(false));
      await settle();
      expectBoard({ backlog: 1, doing: 1 }, ['todo', 'doing']);
      model.holds.read.clear();
      await destinations.open();
      await settle();
      expectBoard({ backlog: 1, doing: 1 });
    });

    it.each([['moved by a colleague', 1], ['withdrawn', 0]] as const)(
      'asks once for a Task that was listed after its save and then leaves every list: %s', async (_change, cards) => {
        const moving = makeTask('backlog');
        const { model, read, commit } = await start([moving, makeTask('review', { primary_managed_system_id: OTHER_MS })]);
        await (await commit(moving, 'todo')).open();
        await settle();
        await read('todo');
        await settle();
        expectBoard({ todo: 1, review: 1 });
        const before = model.detailReads.length;
        if (cards) {
          moving.status = 'doing';
          moving.updated_at = '2026-09-01T00:00:00.000Z';
        } else model.grants.delete(MS);
        await read('todo');
        await settle();
        expect(model.detailReads.slice(before)).toEqual([moving.id]);
        expectBoard({ doing: cards, review: 1 });
      },
    );

    const ORDERS: TaskStatus[][] = [['backlog', 'todo'], ['todo', 'backlog']];
    it.each(ORDERS.flatMap((starts) => ORDERS.map((observed) => ({ starts, observed }))))(
      'C20 takes a card away after a lost grant: reads start $starts, the server sees them $observed',
      async ({ starts, observed }) => {
        const moving = makeTask('todo');
        const { model, read } = await start([moving, makeTask('backlog', { primary_managed_system_id: OTHER_MS })]);
        model.hold(moving.id);
        await drag(moving, 'backlog');
        expectBoard({ backlog: 2 });
        model.grants.delete(MS);
        const gates = new Map(starts.map((status) => [status, gate()]));
        for (const [status, { wait }] of gates) model.holds.observe.set(status, wait);
        for (const status of starts) await read(status);
        for (const status of observed) await gates.get(status)?.open();
        await settle();
        expectBoard({ backlog: 1 });
        await act(async () => model.holds.release.get(moving.id)?.(false));
      },
    );

    it('C20 keeps one card when the source read starts first and is seen after the commit', async () => {
      const moving = makeTask('backlog');
      const { model, read } = await start([moving]);
      model.hold(moving.id);
      const reply = gate();
      model.holds.reply = reply.wait;
      await drag(moving, 'todo');
      const source = gate();
      model.holds.observe.set('backlog', source.wait);
      await read('backlog');
      await read('todo');
      await settle();
      await act(async () => model.holds.release.get(moving.id)?.(false));
      await source.open();
      await settle();
      expectBoard({ todo: 1 });
      await reply.open();
      await settle();
      expectBoard({ todo: 1 });
    });

    it('C17 keeps one card when an exact answer confirms the save before its destination list', async () => {
      const moving = makeTask('backlog');
      const { model, read, readExact, commit } = await start([moving], { selectedParam: moving.id });
      const reply = await commit(moving, 'todo');
      const destination = gate();
      model.holds.read.set('todo', destination.wait);
      await read('backlog');
      await readExact(moving.id);
      await settle();
      expectBoard({ todo: 1 });
      await reply.open();
      await settle();
      expectBoard({ todo: 1 });
      await readExact(moving.id);
      await settle();
      expectBoard({ todo: 1 });
      await destination.open();
      await settle();
      expectBoard({ todo: 1 });
    });

    it('C17 keeps the card in its destination while that column has no first answer', async () => {
      const moving = makeTask('backlog');
      const destination = gate();
      const { model, read, commit } = await start([moving], {}, destination.wait);
      const reply = await commit(moving, 'todo');
      await read('backlog');
      await settle();
      expectBoard({ todo: 1 }, ['todo']);
      model.holds.read.delete('todo');
      await destination.open();
      await reply.open();
      await settle();
      expectBoard({ todo: 1 });
    });

    it('C20 takes the card away in the open grouping when its grant is lost', async () => {
      const moving = makeTask('todo');
      const { model, read } = await start([moving, makeTask('doing', { primary_managed_system_id: OTHER_MS })]);
      model.hold(moving.id);
      await drag(moving, 'doing');
      fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
      fireEvent.click(await screen.findByRole('radio', { name: '우선순위' }));
      const cards = () => within(screen.getByLabelText('높음 열')).queryAllByRole('button', { name: /^TASK-\d+:/ });
      await waitFor(() => expect(cards()).toHaveLength(2));
      model.grants.delete(MS);
      await read('open');
      await settle();
      expect(cards()).toHaveLength(1);
      await act(async () => model.holds.release.get(moving.id)?.(false));
    });

    it('C15 keeps Next and its focus when an exact answer says Released before the save ends', async () => {
      const moving = makeTask('done');
      const { model, readExact } = await start([moving], { selectedParam: moving.id });
      const next = await screen.findByRole('button', { name: '다음 상태로 이동' });
      const reply = gate();
      model.holds.reply = reply.wait;
      next.focus();
      fireEvent.click(next);
      await settle();
      expect(moving.status).toBe('released');
      await readExact(moving.id);
      await settle();
      expect(next).toBeInTheDocument();
      expect(next).toHaveFocus();
      expect(next).toHaveAttribute('aria-disabled', 'true');
      await reply.open();
      await waitFor(() => expect(next).not.toBeInTheDocument());
    });

    it('asks for the Task only when a list leaves it out, one request at a time', async () => {
      const moving = makeTask('backlog');
      const { model, read } = await start([moving]);
      model.hold(moving.id);
      const reply = gate();
      model.holds.reply = reply.wait;
      await drag(moving, 'todo');
      for (const status of ['backlog', 'todo', 'doing'] as const) await read(status);
      await settle();
      expect(model.detailReads).toHaveLength(0);
      // The server has done the write, and the save still waits for its answer.
      await act(async () => model.holds.release.get(moving.id)?.(false));
      const exact = gate();
      model.holds.detail = exact.wait;
      model.holds.read.set('todo', gate().wait);
      for (let answer = 0; answer < 3; answer += 1) {
        await read('backlog');
        await settle();
        expect(model.detailReads).toHaveLength(1);
        expectBoard({ todo: 1 });
      }
      await exact.open();
      await settle();
      // The answers that came while it ran share one more read.
      expect(model.detailReads).toHaveLength(2);
      // A column the Task is not in says nothing about it, and after the save neither does the one it came from.
      await read('doing');
      await settle();
      expect(model.detailReads).toHaveLength(2);
      await reply.open();
      await read('backlog');
      await settle();
      expect(model.detailReads).toHaveLength(2);
      expectBoard({ todo: 1 });
    });

    it('C22 follows a colleague into a column without an answer, and its omission asks once', async () => {
      const moving = makeTask('backlog');
      const doing = gate();
      const { model, read, commit } = await start(
        [moving, makeTask('review', { primary_managed_system_id: OTHER_MS })], {}, doing.wait, ['doing']);
      const reply = await commit(moving, 'todo');
      expectBoard({ todo: 1, review: 1 }, ['doing']);
      model.holds.read.set('todo', gate().wait);
      moving.status = 'doing';
      moving.updated_at = '2026-09-01T00:00:00.000Z';
      await read('backlog');
      await settle();
      // During the save the card stands in its target; then its exact answer is the newest.
      expect(model.detailReads).toEqual([moving.id]);
      expectBoard({ todo: 1, review: 1 }, ['doing']);
      await reply.open();
      await settle();
      expectBoard({ doing: 1, review: 1 }, ['doing']);
      model.grants.delete(MS);
      await read('backlog');
      await settle();
      expect(model.detailReads).toEqual([moving.id]);
      expectBoard({ doing: 1, review: 1 }, ['doing']);
      // The first read of Doing started before the move, so it leaves the Task out.
      await doing.open();
      await settle();
      expect(model.detailReads).toEqual([moving.id, moving.id]);
      expectBoard({ review: 1 });
    });

    it('C22 keeps a card that the drawer Select moves from a column without an answer, when the save fails', async () => {
      const moving = makeTask('doing');
      const todo = gate();
      const { model, read, readExact } = await start(
        [moving, makeTask('backlog', { primary_managed_system_id: OTHER_MS })], { selectedParam: moving.id }, todo.wait);
      moving.status = 'todo';
      moving.updated_at = '2026-09-01T00:00:00.000Z';
      await readExact(moving.id);
      await settle();
      expectBoard({ todo: 1, backlog: 1 }, ['todo']);
      model.hold(moving.id);
      const select = screen.getByRole('combobox', { name: '상태' });
      expect(select).toHaveTextContent(TASK_STATUS_LABELS.todo);
      select.focus();
      await userEvent.setup().keyboard('{Enter}{ArrowUp}{Enter}');
      await settle();
      expect(model.patches).toEqual([{ id: moving.id, body: { status: 'backlog' } }]);
      expect(model.versions).toEqual([moving.updated_at]);
      expectBoard({ backlog: 2 }, ['todo']);
      await read('doing');
      await settle();
      expectBoard({ backlog: 2 }, ['todo']);
      await act(async () => model.holds.release.get(moving.id)?.(true));
      await settle();
      expectBoard({ todo: 1, backlog: 1 }, ['todo']);
      model.holds.read.delete('todo');
      await todo.open();
      await settle();
      expectBoard({ todo: 1, backlog: 1 });
      const before = model.detailReads.length;
      model.grants.delete(MS);
      await read('todo');
      await settle();
      expect(model.detailReads.slice(before)).toEqual([moving.id]);
      expectBoard({ backlog: 1 });
    });

    it('keeps the card when the exact read fails without an answer, and asks no more than its retry', async () => {
      const moving = makeTask('backlog');
      const { model, read, commit } = await start([moving]);
      await commit(moving, 'todo');
      model.holds.failDetail = true;
      model.holds.read.set('todo', gate().wait);
      await read('backlog');
      await waitFor(() => expect(model.detailReads).toHaveLength(2), { timeout: 5_000 });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
      expect(model.detailReads).toHaveLength(2);
      expectBoard({ todo: 1 });
    }, 10_000);

    it.each([['title', 1], ['priority', 0]] as const)('draws the exact answer, and only inside the filters: %s', async (field, cards) => {
      const moving = makeTask('backlog');
      const { model, read, commit } = await start([moving]);
      fireEvent.click(screen.getByRole('button', { name: '필터' }));
      fireEvent.click(await screen.findByRole('checkbox', { name: '높음' }));
      await settle();
      await commit(moving, 'todo');
      if (field === 'title') moving.title = 'Renamed';
      else moving.priority = 'low';
      model.holds.read.set('todo', gate().wait);
      await read('backlog');
      await settle();
      expect(cardsIn('todo')).toHaveLength(cards);
      expect(headerCount('todo')).toHaveTextContent(new RegExp(`^${cards}$`));
      if (cards) expect(cardsIn('todo')[0]).toHaveTextContent('Renamed');
    });
  });

  it('renders only the moving card during a held move on a 200-card board', async () => {
    const moving = makeTask('backlog');
    server = startServer([moving, ...many('backlog', 49), ...many('todo', 50), ...many('doing', 50), ...many('review', 50)]);
    const { container } = mount();
    await waitFor(() => expect(container.querySelectorAll('[data-task-board-card-id]')).toHaveLength(200));
    server.hold(moving.id);
    dnd.cardRendered.mockClear();
    await drag(moving, 'todo');
    expect(container.querySelector('[data-task-board-card-id="' + moving.id + '"]')?.closest('section'))
      .toBe(column('todo'));
    console.info('Card renders for a single held move with 200 cards =', dnd.cardRendered.mock.calls.length);
    expect(dnd.cardRendered.mock.calls.length).toBeLessThanOrEqual(2);
  });

  beforeEach(() => {
    seq = 0;
    navigate.mockReset();
    backlog = [
      ...many('backlog', 10, { priority: 'low' }),
      ...many('backlog', 50, { priority: 'high' }),
    ];
    done = many('done', 120);
    server = startServer([
      ...backlog,
      ...many('todo', 2),
      makeTask('doing', { assignee_actor_id: ACTOR }),
      ...done,
      ...many('released', 3),
      makeTask('reopened'),
    ]);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('sends one bounded request per status column and shows each column total in its header', async () => {
    mount();
    await screen.findByLabelText('대기 열');
    await waitFor(() => expect(headerCount('done')).toHaveTextContent('120'));
    const board = server.boardLists();
    expect(board.map((query) => query.status).sort()).toEqual([...STATUSES].sort());
    for (const query of board) {
      expect(query.limit).toBe(50);
      expect(query.cursor).toBeUndefined();
    }
    expect(headerCount('backlog')).toHaveTextContent('60');
    expect(cardsIn('backlog')).toHaveLength(50);
    expect(cardsIn('done')).toHaveLength(50);
    expect(headerCount('review')).toHaveTextContent('0');
  });

  it('loads the next page of one column with only that column cursor', async () => {
    mount();
    await screen.findByLabelText('대기 열');
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(50));
    const before = server.lists.length;
    fireEvent.click(within(column('backlog')).getByRole('button', { name: '더 불러오기' }));
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(60));
    const added = server.lists.slice(before);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ status: 'backlog', limit: 50, cursor: '50' });
    expect(headerCount('backlog')).toHaveTextContent('60');
  });

  it('shows summary strip totals from three limit=1 requests and a title badge equal to the column totals', async () => {
    mount();
    await screen.findByLabelText('대기 열');
    await waitFor(() => expect(stat('전체 Task')).toHaveTextContent('187'));
    expect(stat('미배정')).toHaveTextContent('186');
    expect(stat('진행 중')).toHaveTextContent('1');
    const summaries = server.lists.filter((query) => query.limit === 1);
    expect(summaries.map((q) => [q.status, q.assignee])).toEqual(
      expect.arrayContaining([
        [undefined, undefined],
        [undefined, 'unassigned'],
        ['doing', undefined],
      ]),
    );
    expect(summaries).toHaveLength(3);
    expect(screen.getByText('187건')).toBeInTheDocument();
  });

  it('sends a personal filter to every board request, resets cursors, and leaves the strip alone', async () => {
    mount();
    await screen.findByLabelText('대기 열');
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(50));
    fireEvent.click(within(column('backlog')).getByRole('button', { name: '더 불러오기' }));
    await waitFor(() => expect(cardsIn('backlog')).toHaveLength(60));
    const before = server.lists.length;
    fireEvent.click(screen.getByRole('button', { name: '필터' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: '높음' }));
    await waitFor(() => expect(headerCount('backlog')).toHaveTextContent('50'));
    const after = server.lists.slice(before);
    const boardAfter = after.filter((query) => query.limit !== 1);
    expect(boardAfter.map((query) => query.status).sort()).toEqual([...STATUSES].sort());
    for (const query of boardAfter) {
      expect(query).toMatchObject({ priority: 'high', limit: 50 });
      expect(query.cursor).toBeUndefined();
    }
    expect(after.filter((query) => query.limit === 1)).toEqual([]);
    expect(stat('전체 Task')).toHaveTextContent('187');
  });

  it.each([
    ['actor only', ['김담당'], 'assignee', ACTOR],
    ['actor and unassigned', ['김담당', '미배정'], 'assignee', `${ACTOR},unassigned`],
    ['unassigned only', ['미배정'], 'assignee', 'unassigned'],
    ['exact Milestone', ['MLS-1 Launch'], 'milestone_id', MILESTONE_ID],
    ['presence', ['마일스톤 있음'], 'milestone_id', 'any'],
    ['absence', ['마일스톤 없음'], 'milestone_id', 'none'],
    [
      'exact Milestone with absence',
      ['MLS-1 Launch', '마일스톤 없음'],
      'milestone_id',
      `${MILESTONE_ID},none`,
    ],
  ] as const)(
    'sends %s choices as one token list on every board request',
    async (_name, labels, key, token) => {
      mount();
      await screen.findByLabelText('대기 열');
      const before = server.lists.length;
      fireEvent.click(screen.getByRole('button', { name: '필터' }));
      for (const label of labels)
        fireEvent.click(await screen.findByRole('checkbox', { name: label }));
      await waitFor(() => {
        const board = server.lists.slice(before).filter((query) => query.limit === 50);
        expect(board.filter((query) => query[key] === token)).toHaveLength(STATUSES.length);
      });
      expect(server.lists.slice(before).filter((query) => query.limit === 1)).toEqual([]);
    },
  );

  it('groups only the open set, fetched at the page cap, and says closed Tasks are excluded', async () => {
    mount();
    await screen.findByLabelText('대기 열');
    const before = server.lists.length;
    fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
    fireEvent.click(await screen.findByRole('radio', { name: '우선순위' }));
    expect(
      await screen.findByText('완료·배포된 Task는 제외됩니다. 상태별 보기에서 확인하세요.'),
    ).toBeInTheDocument();
    const added = server.lists.slice(before).filter((query) => query.limit !== 1);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ status_group: 'open' });
    expect(added[0]?.limit).toBe(100);
    expect(added[0]?.cursor).toBeUndefined();
    expect(added[0]?.status).toBeUndefined();
    await waitFor(() => expect(screen.getByLabelText('높음 열')).toBeInTheDocument());
    expect(
      screen.getByText('완료·배포된 Task는 제외됩니다. 상태별 보기에서 확인하세요.'),
    ).toBeInTheDocument();
    expect(screen.queryByText((done[0] as TaskDto).display_id)).not.toBeInTheDocument();
  });

  it.each(['priority grouping', 'Managed System'])('reconciles a held move after switching %s', async (context) => {
    const moved = makeTask('doing');
    server = startServer([moved, makeTask('doing')]);
    const { rerenderBoard } = mount();
    const card = { name: new RegExp(`${moved.display_id}:`) };
    await screen.findByRole('button', card);
    server.hold(moved.id);
    await drag(moved, 'done');
    await waitFor(() => expect(server.patches).toHaveLength(1));
    const grouped = context === 'priority grouping';
    if (grouped) {
      fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
      fireEvent.click(await screen.findByRole('radio', { name: '우선순위' }));
    } else {
      rerenderBoard({ managedSystem: MS });
    }
    const before = await screen.findByLabelText(grouped ? '높음 열' : '진행 중 열');
    await waitFor(() => expect(within(before).queryByRole('button', card)).not.toBeInTheDocument());
    if (!grouped) expect(await within(column('done')).findByRole('button', card)).toBeInTheDocument();
    expect(stat('진행 중')).toHaveTextContent('2');
    await act(async () => server.holds.release.get(moved.id)?.(false));
    await waitFor(() => {
      const current = grouped ? screen.getByLabelText('높음 열') : column('doing');
      expect(within(current).queryByRole('button', card)).not.toBeInTheDocument();
      expect(stat('진행 중')).toHaveTextContent('1');
    });
    if (!grouped) expect(await within(column('done')).findByRole('button', card)).toBeInTheDocument();
  });

  it('restarts a held first Doing summary after a move settles', async () => {
    let releaseFirst!: () => void;
    server.holds.doingSummary = new Promise((resolve) => (releaseFirst = resolve));
    mount();
    const moved = backlog[0] as TaskDto;
    await screen.findByRole('button', { name: new RegExp(`${moved.display_id}:`) });
    const doingReads = () => server.lists.filter((query) => query.limit === 1 && query.status === 'doing');
    expect(doingReads()).toHaveLength(1);
    server.holds.doingSummary = undefined;
    try {
      await drag(moved, 'doing');
      await waitFor(() => expect(doingReads()).toHaveLength(2));
      await waitFor(() => expect(stat('진행 중')).toHaveTextContent('2'));
    } finally {
      await act(async () => releaseFirst());
    }
    expect(stat('진행 중')).toHaveTextContent('2');
  });

  it('follows the cursor so a grouped open set past one page is not truncated', async () => {
    server = startServer(many('backlog', 130));
    mount();
    await screen.findByLabelText('대기 열');
    const before = server.lists.length;
    fireEvent.click(screen.getByRole('button', { name: '그룹화' }));
    fireEvent.click(await screen.findByRole('radio', { name: '우선순위' }));
    await waitFor(() =>
      expect(
        within(screen.getByLabelText('높음 열')).queryAllByRole('button', {
          name: /^TASK-\d+:/,
        }),
      ).toHaveLength(130),
    );
    const open = server.lists
      .slice(before)
      .filter((query) => query.status_group === 'open')
      .map((query) => [query.limit, query.cursor]);
    expect(open).toEqual([
      [100, undefined],
      [100, '100'],
    ]);
  });

  it('moves a card across columns, adjusts both totals, and restores both when the write fails', async () => {
    mount();
    await screen.findByLabelText('대기 열');
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent('2'));
    const moved = backlog[0] as TaskDto;
    server.hold(moved.id);
    await drag(moved, 'todo');
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent('3'));
    expect(headerCount('backlog')).toHaveTextContent('59');
    expect(
      within(column('todo')).getByRole('button', { name: new RegExp(`${moved.display_id}:`) }),
    ).toBeInTheDocument();
    server.holds.lists = true;
    await act(async () => {
      server.holds.release.get(moved.id)?.(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent('2'));
    expect(headerCount('backlog')).toHaveTextContent('60');
  });

  it('restores a rejected move while the Backlog page read is being restarted', async () => {
    mount();
    const moved = backlog[0] as TaskDto;
    const card = { name: new RegExp(`${moved.display_id}:`) };
    await within(await screen.findByLabelText('대기 열')).findByRole('button', card);
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent('2'));
    server.hold(moved.id);
    await drag(moved, 'todo');
    await within(column('todo')).findByRole('button', card);
    expect(headerCount('backlog')).toHaveTextContent('59');
    expect(headerCount('todo')).toHaveTextContent('3');

    server.holds.lists = true;
    const beforeLoadMore = server.lists.length;
    fireEvent.click(within(column('backlog')).getByRole('button', { name: '더 불러오기' }));
    await waitFor(() =>
      expect(server.lists.slice(beforeLoadMore)).toContainEqual(
        expect.objectContaining({ status: 'backlog', cursor: '50' }),
      ),
    );

    const beforeRejection = server.lists.length;
    await act(async () => server.holds.release.get(moved.id)?.(true));
    await waitFor(() =>
      expect(server.lists.slice(beforeRejection).find(
        (query) => query.status === 'backlog' && query.cursor === undefined,
      )).toBeDefined(),
    );
    await waitFor(() => {
      expect(headerCount('backlog')).toHaveTextContent('60');
      expect(headerCount('todo')).toHaveTextContent('2');
      expect(within(column('backlog')).getByRole('button', card)).toBeInTheDocument();
      expect(within(column('todo')).queryByRole('button', card)).not.toBeInTheDocument();
    });
  });

  it('keeps a later move when an earlier move between the same columns is rejected', async () => {
    mount();
    await screen.findByLabelText('대기 열');
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent('2'));
    const a = backlog[0] as TaskDto;
    const b = backlog[1] as TaskDto;
    server.hold(a.id);
    server.hold(b.id);
    await drag(a, 'todo');
    await drag(b, 'todo');
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent('4'));
    expect(headerCount('backlog')).toHaveTextContent('58');
    server.holds.lists = true;
    await act(async () => {
      server.holds.release.get(a.id)?.(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent('3'));
    expect(headerCount('backlog')).toHaveTextContent('59');
    expect(
      within(column('todo')).getByRole('button', { name: new RegExp(`${b.display_id}:`) }),
    ).toBeInTheDocument();
    expect(
      within(column('todo')).queryByRole('button', { name: new RegExp(`${a.display_id}:`) }),
    ).toBeNull();
    expect(
      within(column('backlog')).getByRole('button', { name: new RegExp(`${a.display_id}:`) }),
    ).toBeInTheDocument();
  });

  it.each(['success first', 'rejection first'] as const)(
    'preserves overlapping move membership and totals across settlement reads: %s',
    async (order) => {
      const { client } = mount();
      await waitFor(() => expect(headerCount('todo')).toHaveTextContent('2'));
      const a = backlog[0] as TaskDto;
      const b = backlog[1] as TaskDto;
      server.hold(a.id);
      server.hold(b.id);
      await drag(a, 'todo');
      await drag(b, 'todo');
      await waitFor(() => expect(headerCount('todo')).toHaveTextContent('4'));
      await act(async () => {
        server.holds.release.get(order === 'success first' ? b.id : a.id)?.(
          order === 'rejection first',
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      await waitFor(() => expect(client.isMutating()).toBe(1));
      // Allow the first settlement's reads to finish before the other write settles.
      await waitFor(() => expect(client.isFetching()).toBe(0));
      if (order === 'rejection first') {
        expect(headerCount('backlog')).toHaveTextContent('59');
        expect(headerCount('todo')).toHaveTextContent('3');
        expect(
          within(column('todo')).getByRole('button', { name: new RegExp(`${b.display_id}:`) }),
        ).toBeInTheDocument();
      }
      // The last refresh stays pending: rollback itself must leave server-truth counts.
      const beforeRefresh = server.boardLists().length;
      server.holds.lists = true;
      await act(async () => {
        server.holds.release.get(order === 'success first' ? a.id : b.id)?.(
          order === 'success first',
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      await waitFor(() => expect(client.isMutating()).toBe(0));
      await waitFor(() => expect(server.boardLists().length).toBeGreaterThan(beforeRefresh));
      expect(headerCount('backlog')).toHaveTextContent('59');
      expect(headerCount('todo')).toHaveTextContent('3');
      for (const [task, status, absent] of [
        [a, 'backlog', 'todo'],
        [b, 'todo', 'backlog'],
      ] as const) {
        expect(
          within(column(status)).getByRole('button', { name: new RegExp(`${task.display_id}:`) }),
        ).toBeInTheDocument();
        expect(
          within(column(absent)).queryByRole('button', { name: new RegExp(`${task.display_id}:`) }),
        ).toBeNull();
      }
    },
  );

  it('refetches lists and summaries within 1500 ms during continuous overlapping moves', async () => {
    const { client } = mount();
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent('2'));
    vi.useFakeTimers();
    try {
      const moving = backlog.slice(0, 5);
      for (const task of moving) server.hold(task.id);
      await drag(moving[0] as TaskDto, 'doing');
      await drag(moving[1] as TaskDto, 'doing');
      const before = server.lists.length;
      for (let index = 0; index < 3; index += 1) {
        await act(async () => {
          server.holds.release.get((moving[index] as TaskDto).id)?.(false);
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(client.isMutating()).toBe(1);
        await drag(moving[index + 2] as TaskDto, 'doing');
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500);
        });
      }
      const refreshed = server.lists.slice(before);
      expect(refreshed.filter((query) => query.limit !== 1)).not.toHaveLength(0);
      expect(refreshed.filter((query) => query.limit === 1)).toHaveLength(3);
      expect(client.isMutating()).toBe(2);
      expect(stat('진행 중')).toHaveTextContent('4');
      expect(headerCount('doing')).toHaveTextContent('6');
      await act(async () => {
        server.holds.release.get((moving[3] as TaskDto).id)?.(true);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(headerCount('doing')).toHaveTextContent('5');
      expect(
        within(column('doing')).getByRole('button', {
          name: new RegExp(`${moving[4]?.display_id}:`),
        }),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushes a deferred settlement immediately on unmount', async () => {
    const { client, unmount } = mount();
    await waitFor(() => expect(headerCount('todo')).toHaveTextContent('2'));
    const { QueryObserver } = await import('@tanstack/react-query');
    const observer = new QueryObserver(client, {
      queryKey: ['tasks', 'elsewhere'],
      queryFn: async () => (await fetch('/tasks?limit=1')).json(),
      staleTime: Number.POSITIVE_INFINITY,
    });
    const unsubscribe = observer.subscribe(() => {});
    const [a, b] = backlog as [TaskDto, TaskDto, ...TaskDto[]];
    server.hold(a.id);
    server.hold(b.id);
    await drag(a, 'todo');
    await drag(b, 'todo');
    await act(async () => {
      server.holds.release.get(a.id)?.(false);
    });
    await waitFor(() => expect(client.isMutating()).toBe(1));
    // #2809: the flush marks every Task list stale but re-reads only the touched columns and summaries (none are mounted after
    // unmount), so the immediate flush shows as its invalidation call, not as a request from an unrelated list.
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    try {
      unmount();
      // Synchronous: the unmount itself flushes, not a later settlement or the deadline timer.
      expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ['tasks'] }));
      expect(client.isMutating()).toBe(1);
    } finally {
      invalidate.mockRestore();
      unsubscribe();
    }
  });

  it.each([
    ['excluded', 0, '50', '2'],
    ['matching but unloaded', 59, '51', '3'],
  ] as const)(
    'moves the %s detail fallback without inventing filtered membership',
    async (_label, index, sourceTotal, targetTotal) => {
      const task = index === 0 ? (backlog[0] as TaskDto) : makeTask('backlog');
      if (index !== 0) server.tasks.push(task);
      mount({ selectedParam: task.id });
      await screen.findByRole('button', { name: '다음 상태로 이동' });
      fireEvent.click(screen.getByRole('button', { name: '필터' }));
      fireEvent.click(await screen.findByRole('checkbox', { name: '높음' }));
      await waitFor(() =>
        expect(headerCount('backlog')).toHaveTextContent(index === 0 ? '50' : '51'),
      );
      expect(
        within(column('backlog')).queryByRole('button', {
          name: new RegExp(`${task.display_id}:`),
        }),
      ).toBeNull();
      const before = STATUSES.map((status) => ({
        status,
        cards: cardsIn(status).map((card) => card.textContent),
        total: headerCount(status)?.textContent,
      }));
      server.hold(task.id);
      fireEvent.click(screen.getByRole('button', { name: '다음 상태로 이동' }));
      await waitFor(() =>
        expect(server.patches).toEqual([{ id: task.id, body: { status: 'todo' } }]),
      );
      expect(headerCount('backlog')).toHaveTextContent(sourceTotal);
      expect(headerCount('todo')).toHaveTextContent(targetTotal);
      if (index === 0) {
        for (const { status, cards, total } of before) {
          expect(cardsIn(status).map((card) => card.textContent)).toEqual(cards);
          expect(headerCount(status)?.textContent).toBe(total);
        }
      } else {
        expect(
          within(column('todo')).getByRole('button', { name: new RegExp(`${task.display_id}:`) }),
        ).toBeInTheDocument();
      }
      server.holds.lists = true;
      await act(async () => {
        server.holds.release.get(task.id)?.(false);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      await waitFor(() =>
        expect(server.detailReads.filter((id) => id === task.id)).toHaveLength(2),
      );
      expect(headerCount('backlog')).toHaveTextContent(sourceTotal);
      expect(headerCount('todo')).toHaveTextContent(targetTotal);
      const detail = document.querySelector('aside') as HTMLElement;
      await waitFor(() => expect(within(detail).getAllByText('할 일').length).toBeGreaterThan(0));
    },
  );

  it('opens a deep-linked Task that no loaded page contains and moves it with the footer action', async () => {
    const unloaded = backlog[59] as TaskDto;
    mount({ selectedParam: unloaded.id });
    const next = await screen.findByRole('button', { name: '다음 상태로 이동' });
    expect(cardsIn('backlog').some((card) => card.textContent?.includes(unloaded.display_id))).toBe(
      false,
    );
    server.detailReads.length = 0;
    const before = server.lists.length;
    fireEvent.click(next);
    await waitFor(() =>
      expect(server.patches).toEqual([{ id: unloaded.id, body: { status: 'todo' } }]),
    );
    await waitFor(() => {
      const refreshed = server.lists.slice(before).filter((query) => query.limit !== 1);
      expect(refreshed.map((query) => query.status)).toEqual(
        expect.arrayContaining(['backlog', 'todo']),
      );
    });
    await waitFor(() => expect(server.detailReads.length).toBeGreaterThan(0));
  });

  it('shows the not-found notice and no card for a deep link that 404s, then opens a valid link', async () => {
    const { rerenderBoard } = mount({ selectedParam: '10000000-0000-0000-0000-00000000ffff' });
    expect(await screen.findByTestId('tasks-link-missing')).toHaveTextContent(
      TASK_LINK_MISSING_MESSAGE,
    );
    expect(screen.queryByRole('button', { name: '다음 상태로 이동' })).toBeNull();
    expect(navigate).toHaveBeenCalledWith({
      to: '/tasks',
      replace: true,
      search: expect.any(Function),
    });
    const valid = backlog[1] as TaskDto;
    rerenderBoard({ selectedParam: valid.id });
    expect(await screen.findByRole('button', { name: '다음 상태로 이동' })).toBeInTheDocument();
    expect(screen.queryByTestId('tasks-link-missing')).toBeNull();
  });

  it('treats an in-scope Task of another 시스템 as missing under an explicit scope', async () => {
    const foreign = makeTask('backlog', { primary_managed_system_id: OTHER_MS });
    server.tasks.push(foreign);
    mount({ selectedParam: foreign.id, managedSystem: MS });
    expect(await screen.findByTestId('tasks-link-missing')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다음 상태로 이동' })).toBeNull();
  });

  it('keeps the 시스템 scope in the URL when a card is selected and the panel closes', async () => {
    mount({ managedSystem: 'all' });
    await waitFor(() => expect(cardsIn('backlog').length).toBeGreaterThan(0));
    fireEvent.click(cardsIn('backlog')[0] as HTMLElement);
    expect(navigate).toHaveBeenCalledWith({
      to: '/tasks',
      search: { view: 'board', managedSystem: 'all', param: expect.any(String) },
    });
    fireEvent.click(await screen.findByRole('button', { name: '패널 닫기' }));
    const close = navigate.mock.calls.at(-1)?.[0];
    expect(close.replace).toBe(true);
    expect(close.search({ view: 'board', managedSystem: 'all', param: 'x' })).toEqual({
      view: 'board',
      managedSystem: 'all',
    });
  });

  it('writes a literal search text as the string it is, even when the previous search had no q (763b review F1)', async () => {
    mount({ managedSystem: MS });
    await screen.findByLabelText('대기 열');
    const box = screen.getByRole('searchbox');
    fireEvent.change(box, { target: { value: 'undefined' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    const call = navigate.mock.calls.at(-1)?.[0];
    expect(call.replace).toBe(true);
    expect(call.search({ view: 'board', managedSystem: MS })).toEqual({
      view: 'board',
      managedSystem: MS,
      q: 'undefined',
    });
  });

  it('shows the public-update chip with q, removes it by dropping the param, and clears it', async () => {
    mount({ publicUpdate: 'missing', q: 'Task' });
    await screen.findByLabelText('대기 열');
    const bar = screen.getByRole('group', { name: '적용된 필터' });
    expect(within(bar).getByText('담당자 답변 없음')).toBeInTheDocument();
    const added = server.boardLists();
    expect(added.every((query) => query.public_update === 'missing' && query.q === 'Task')).toBe(
      true,
    );
    fireEvent.click(within(bar).getByRole('button', { name: '담당자 답변 없음 필터 제거' }));
    const call = navigate.mock.calls.at(-1)?.[0];
    expect(call.to).toBe('/tasks');
    expect(
      call.search({ view: 'board', public_update: 'missing', q: 'Task', managedSystem: MS }),
    ).toEqual({
      view: 'board',
      q: 'Task',
      managedSystem: MS,
    });
    fireEvent.click(within(bar).getByRole('button', { name: '필터 초기화' }));
    const clear = navigate.mock.calls.at(-1)?.[0];
    expect(clear.search({ view: 'board', public_update: 'missing', managedSystem: MS })).toEqual({
      view: 'board',
      managedSystem: MS,
    });
  });
});
