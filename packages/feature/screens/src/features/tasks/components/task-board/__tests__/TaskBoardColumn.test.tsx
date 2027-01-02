import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskDto } from '@ap/feature-shared';
import { TaskBoardColumn } from '../TaskBoardColumn';

const droppableNodes = vi.hoisted(() => new Map<string, HTMLElement>());

vi.mock('@dnd-kit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dnd-kit/core')>()),
  useDroppable: ({ id }: { id: string }) => ({
    setNodeRef: (node: HTMLElement | null) => {
      if (node) droppableNodes.set(id, node);
    },
    isOver: false,
  }),
}));

afterEach(() => {
  cleanup();
  droppableNodes.clear();
});

describe('TaskBoardColumn', () => {
  it('registers its droppable inside the column scroller so both scroll axes stay reachable', async () => {
    const { getScrollableAncestors } =
      await vi.importActual<typeof import('@dnd-kit/core')>('@dnd-kit/core');
    render(
      <div data-testid="board">
        <TaskBoardColumn
          id="backlog"
          label="Backlog"
          tasks={[]}
          groupBy="status"
          selectedId={null}
          selectTask={() => {}}
          names={{ systems: new Map(), actors: new Map() }}
          enabled
        />
      </div>,
    );
    const board = screen.getByTestId('board');
    const column = screen.getByLabelText('Backlog 열');
    const columnScroller = column.querySelector('.overflow-y-auto') as HTMLElement;
    expect(columnScroller).toHaveClass('overflow-x-hidden');
    // jsdom applies no Tailwind CSS; mirror the scroll styles the classes give in the browser.
    columnScroller.style.overflowY = 'auto';
    board.style.overflowX = 'auto';
    expect(getScrollableAncestors(droppableNodes.get('backlog') ?? null)).toEqual([
      columnScroller,
      board,
    ]);
  });

  it('shares the board width with a readable 288px minimum', () => {
    render(
      <TaskBoardColumn
        id="backlog"
        label="Backlog"
        tasks={[]}
        groupBy="status"
        selectedId={null}
        selectTask={() => {}}
        names={{ systems: new Map(), actors: new Map() }}
        enabled
      />,
    );
    const column = screen.getByLabelText('Backlog 열');
    expect(column).toHaveAttribute('data-task-board-column');
    expect(column).toHaveClass('flex-1', 'basis-0', 'min-w-72');
    expect(column).not.toHaveClass('w-72');
    expect(column).not.toHaveClass('shrink-0');
  });
  it('keeps the identifier and the priority badge on one unbroken line; only the title wraps', () => {
    const task = {
      id: '50000000-0000-4000-8000-000000000001',
      workspace_id: '50000000-0000-4000-8000-0000000000aa',
      display_id: 'TASK-1000',
      title: '아주 긴 제목이 좁은 열에서 여러 줄로 감싸져도 식별자는 그대로여야 한다',
      primary_managed_system_id: '50000000-0000-4000-8000-0000000000bb',
      status: 'backlog',
      priority: 'medium',
      assignee_actor_id: null,
      assignee_team_id: null,
      due_date: null,
      analytics_area_id: null,
      milestone_id: null,
      source_task_request_id: null,
      created_by: '50000000-0000-4000-8000-0000000000cc',
      created_at: '2026-10-13T00:00:00.000Z',
      updated_at: '2026-10-13T00:00:00.000Z',
    } as unknown as TaskDto;
    render(
      <TaskBoardColumn
        id="backlog"
        label="Backlog"
        tasks={[task]}
        groupBy="status"
        selectedId={null}
        selectTask={() => {}}
        names={{ systems: new Map(), actors: new Map() }}
        enabled
      />,
    );
    const identifier = screen.getByText('TASK-1000');
    expect(identifier).toHaveClass('shrink-0', 'whitespace-nowrap');
    const badge = screen.getByLabelText(/^우선순위 /);
    expect(badge).toHaveClass('shrink-0', 'whitespace-nowrap');
    const title = screen.getByText(task.title);
    expect(title).toHaveClass('wrap-anywhere');
    expect(title).not.toHaveClass('whitespace-nowrap');
    expect(title).not.toHaveClass('truncate');
  });
});

// #5131: a column's cards carry no list-row marker, so after the last page only the paging control itself can hold focus.
describe('TaskBoardColumn paging control (#5131)', () => {
  const column = {
    id: 'backlog',
    label: 'Backlog',
    tasks: [{
      id: '50000000-0000-4000-8000-000000000002',
      workspace_id: '50000000-0000-4000-8000-0000000000aa',
      display_id: 'TASK-1001',
      title: '보드 카드',
      primary_managed_system_id: '50000000-0000-4000-8000-0000000000bb',
      status: 'backlog',
      priority: 'medium',
      assignee_actor_id: null,
      assignee_team_id: null,
      due_date: null,
      analytics_area_id: null,
      milestone_id: null,
      source_task_request_id: null,
      created_by: '50000000-0000-4000-8000-0000000000cc',
      created_at: '2026-10-13T00:00:00.000Z',
      updated_at: '2026-10-13T00:00:00.000Z',
    }] as unknown as TaskDto[],
    groupBy: 'status' as const,
    selectedId: null,
    selectTask: () => {},
    names: { systems: new Map(), actors: new Map() },
    enabled: true,
  };

  it.each([
    ['status', true],
    ['priority', false],
  ] as const)('leaves Enter to the card button while it saves unless the key picks the card up (%s)', (groupBy, enabled) => {
    render(<TaskBoardColumn {...column} groupBy={groupBy} enabled={enabled} isSaving={() => true} />);
    const card = screen.getByRole('button', { name: /TASK-1001/ });
    const press = createEvent.keyDown(card, { key: 'Enter', code: 'Enter' });
    fireEvent(card, press);
    expect(press.defaultPrevented).toBe(enabled);
  });

  it.each([
    ['with', true],
    ['without', false],
  ])('keeps the paging control after the last page only while it has focus (%s focus)', (_label, focused) => {
    const paging = { hasMore: true, loadingMore: false, failed: false, onLoadMore: () => {} };
    const { rerender } = render(<TaskBoardColumn {...column} paging={paging} />);
    const more = screen.getByRole('button', { name: '더 불러오기' });
    if (focused) more.focus();

    rerender(<TaskBoardColumn {...column} paging={{ ...paging, hasMore: false }} />);

    const done = screen.queryByRole('button', { name: '더 불러오기' });
    if (focused) {
      expect(done === more).toBe(true);
      expect(done).toHaveAttribute('aria-disabled', 'true');
      expect(document.activeElement === done).toBe(true);
      act(() => { more.blur(); });
      expect(more.isConnected).toBe(false);
    } else {
      expect(done === null).toBe(true);
      expect(more.isConnected).toBe(false);
    }
  });
});
