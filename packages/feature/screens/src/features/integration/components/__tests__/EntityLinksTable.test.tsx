import { ENTITY_LINK_RELATION_LABELS } from '../../../../lib/copy/enum-labels';
import { type EntityLinkDto, entityLinkRelationTypeSchema } from '@ap/feature-shared';
import { ListFilterButton } from '@ap/ui';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { EntityLinksInventoryTable, type EntityLinksInventoryTableProps } from '../EntityLinksInventoryTable';

const SYSTEM = '40000000-0000-0000-0000-000000000004';
const ACTOR = '50000000-0000-0000-0000-000000000005';
const FINDING_SUMMARY = {
  type: 'finding',
  id: '20000000-0000-0000-0000-000000000002',
  display_id: 'FIN-12',
  title: '매출 리포트 지연',
  summary: '응답 시간이 늘어남',
  severity: 'high',
  confidence: null,
  status: 'active',
  primary_managed_system_id: SYSTEM,
  evidence_count: 1,
};
const LINK = {
  id: '10000000-0000-0000-0000-000000000001',
  source_type: 'finding',
  source_id: '20000000-0000-0000-0000-000000000002',
  target_type: 'task',
  target_id: '30000000-0000-0000-0000-000000000003',
  target_summary: {
    type: 'task',
    id: '30000000-0000-0000-0000-000000000003',
    display_id: 'TASK-1000',
    title: '매출 리포트 쿼리 플랜 개선',
    status: 'backlog',
    priority: 'high',
    primary_managed_system_id: SYSTEM,
    assignee_actor_id: null,
    due_date: null,
  },
  relation_type: 'requested_task',
  visibility: 'internal_only',
  status: 'active',
  managed_system_id: SYSTEM,
  created_by: ACTOR,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  visibility_state: 'allowed',
} as unknown as EntityLinkDto;

const HEADINGS = ['출발', '관계', '도착', '상태', '시스템', '생성자', '업데이트', 'ID'];

function renderTable(link: object = {}, props: Partial<EntityLinksInventoryTableProps> = {}) {
  return render(
    <EntityLinksInventoryTable
      items={[{ ...LINK, ...link } as EntityLinkDto]}
      managedSystemsById={{ [SYSTEM]: { name: 'Power BI', archived: false } }}
      actorsById={{ [ACTOR]: { display_name: '김운영' } }}
      {...props}
    />,
  );
}
const dataRow = () => within(screen.getByRole('rowgroup', { name: '연결 관계 목록' })).getByRole('row');
const cells = () => within(dataRow()).getAllByRole('cell');
const cell = (heading: string) => cells()[HEADINGS.indexOf(heading)] as HTMLElement;

describe('entity links table (#4765)', () => {
  it('is one table with one kind of value per column', () => {
    renderTable();
    const table = screen.getByRole('table', { name: '연결 관계 목록' });
    expect(within(table).getAllByRole('columnheader').map((heading) => heading.textContent)).toEqual(HEADINGS);
    expect(cells()).toHaveLength(HEADINGS.length);
    expect(cell('출발')).toHaveTextContent(/^FFinding 20000000$/);
    expect(cell('관계')).toHaveTextContent(/^요청한 Task$/);
    expect(cell('도착')).toHaveTextContent(/^TTASK-1000$/);
    expect(cell('상태')).toHaveTextContent(/^활성$/);
    expect(cell('시스템')).toHaveTextContent(/^Power BI$/);
    expect(cell('ID')).toHaveTextContent(/^10000000$/);
  });

  it('reads each cell with its column name', () => {
    renderTable();
    expect(dataRow()).toHaveAccessibleName(
      /^출발 Finding 20000000 관계 요청한 Task 도착 TASK-1000 상태 활성 시스템 Power BI 생성자 김운영 업데이트 \S+ ID 10000000$/,
    );
  });

  it('keeps the reading order of the lower line and names its creator and time there', () => {
    renderTable();
    const lower = cell('시스템').parentElement as HTMLElement;
    expect(lower).toHaveTextContent(/^Power BI 생성자 김운영 업데이트 \S+ 10000000$/);
    expect(lower).not.toContainElement(cell('상태'));
    expect(lower.textContent).not.toContain('·');
  });

  it('keeps the relation and the target in sight when the ends stack', () => {
    renderTable();
    for (const heading of ['출발', '관계', '도착', '상태']) expect(cell(heading)).not.toHaveClass('sr-only');
  });

  it.each([
    ['active', '활성', false], ['detached', '분리됨', false], ['stale', '오래됨', true], ['revoked', '취소됨', true],
  ] as const)('fills the status only when it needs attention (%s)', (status, label, filled) => {
    renderTable({ status });
    expect(/(^| )bg-/.test(screen.getByText(label).className)).toBe(filled);
  });

  it('says in words that a system is archived', () => {
    renderTable({}, { managedSystemsById: { [SYSTEM]: { name: '이전 자료실', archived: true } } });
    expect(cell('시스템')).toHaveTextContent(/^이전 자료실 \(보관됨\)$/);
  });

  it('names an unknown system by its short id, and reads the word once', () => {
    renderTable({}, { managedSystemsById: {} });
    expect(cell('시스템')).toHaveTextContent(/^시스템 40000000$/);
    expect(dataRow()).toHaveAccessibleName(/ 상태 활성 시스템 40000000 생성자 /);
  });

  it('gives both cut names a native title and opens their keyboard name tags on Tab', async () => {
    const user = userEvent.setup();
    const box = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(200);
    try {
      renderTable();
      for (const [heading, text] of [['시스템', 'Power BI'], ['생성자', '김운영']] as const) {
        const cut = within(cell(heading)).getByText(text);
        expect(cut).toHaveAttribute('tabindex', '0');
        await user.tab();
        expect(cut).toHaveFocus();
        expect(await screen.findByRole('tooltip')).toHaveTextContent(text);
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
        expect(cut).toHaveFocus();
        expect(cut).toHaveAttribute('title', text);
        // Return to this name by keyboard to exercise blur with the name tag open.
        await user.tab({ shift: true });
        await user.tab();
        expect(await screen.findByRole('tooltip')).toHaveTextContent(text);
      }
      await user.tab();
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    } finally {
      box.mockRestore();
    }
  });

  it('closes the filter on the first Escape while the pointer is over a cut name', () => {
    vi.useFakeTimers();
    const box = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(200);
    try {
      render(<ListFilterButton categories={[]} values={{}} onChange={vi.fn()} />);
      renderTable();
      const filter = screen.getByRole('button', { name: '필터' });
      fireEvent.click(filter);
      const popover = screen.getByRole('dialog');
      expect(popover).toContainElement(document.activeElement as HTMLElement);

      const cut = screen.getByText('김운영');
      fireEvent.pointerMove(cut, { pointerType: 'mouse' });
      act(() => vi.advanceTimersByTime(1000));
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
      expect(popover).not.toBeInTheDocument();
      expect(cut).toHaveAttribute('title', '김운영');
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    } finally {
      box.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps the name tag closed when code returns focus to the cut name', async () => {
    const user = userEvent.setup();
    const box = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
      .mockImplementation(function (this: HTMLElement) { return this.textContent === '김운영' ? 200 : 0; });
    try {
      renderTable();
      const cut = screen.getByText('김운영');
      await user.tab();
      expect(cut).toHaveFocus();
      expect(await screen.findByRole('tooltip')).toHaveTextContent('김운영');
      act(() => cut.blur());
      await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
      await user.keyboard('{Escape}');
      act(() => cut.focus());
      expect(cut).toHaveFocus();
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    } finally {
      box.mockRestore();
    }
  });

  it('keeps the whole name shown for the keyboard while the pointer rests on a cell that fits', async () => {
    const user = userEvent.setup();
    const box = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
      .mockImplementation(function (this: HTMLElement) { return this.textContent === '김운영' ? 200 : 0; });
    try {
      renderTable();
      const cut = screen.getByText('김운영');
      await user.tab();
      expect(cut).toHaveFocus();
      expect(await screen.findByRole('tooltip')).toHaveTextContent('김운영');
      const fits = screen.getByText('Power BI');
      fireEvent.pointerMove(fits, { pointerType: 'mouse' });
      await act(() => new Promise((resolve) => { setTimeout(resolve, 900); }));
      expect(screen.getByRole('tooltip')).toHaveTextContent('김운영');
      expect(fits).not.toHaveAttribute('aria-describedby');
    } finally {
      box.mockRestore();
    }
  });

  it('removes the name tag when the column widens and brings it back when the column narrows', async () => {
    const user = userEvent.setup();
    const observations = new Set<(entries: ResizeObserverEntry[]) => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly notify: (entries: ResizeObserverEntry[]) => void) {}
      observe() {
        observations.add(this.notify);
      }
      disconnect() {
        observations.delete(this.notify);
      }
    });
    const box = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
      .mockImplementation(function (this: HTMLElement) { return this.textContent === '김운영' ? 200 : 0; });
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
    try {
      renderTable();
      const creator = within(cell('생성자'));
      const name = () => creator.getByText('김운영', { selector: 'span' });
      const resize = (nextWidth: number) => {
        width.mockReturnValue(nextWidth);
        act(() => {
          for (const notify of [...observations]) notify([]);
        });
      };
      await user.tab();
      expect(name()).toHaveFocus();
      expect(await screen.findByRole('tooltip')).toHaveTextContent('김운영');

      resize(250);
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
      const fits = name();
      expect(fits).not.toHaveAttribute('aria-describedby');
      expect(fits).not.toHaveAttribute('title');
      expect(fits).not.toHaveAttribute('tabindex');

      resize(100);
      const cut = name();
      expect(cut).toHaveAttribute('tabindex', '0');
      expect(cut).toHaveAttribute('title', '김운영');
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    } finally {
      width.mockRestore();
      box.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('adds no Tab stop for a system and a creator that fit', () => {
    renderTable();
    for (const text of ['Power BI', '김운영']) expect(screen.getByText(text)).not.toHaveAttribute('tabindex');
  });

  it('is not pressable', () => {
    renderTable();
    const row = dataRow();
    expect(row).toHaveAttribute('tabindex', '-1');
    expect(row).not.toHaveAttribute('aria-selected');
    expect(row).not.toHaveClass('cursor-pointer');
    fireEvent.click(row);
    expect(row).not.toHaveAttribute('data-selected');
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    expect(within(row).queryByRole('link')).not.toBeInTheDocument();
  });

  it('keeps the table and its columns while loading', () => {
    renderTable({}, { items: [], loading: true });
    const loading = screen.getByRole('rowgroup', { name: '연결 관계를 불러오는 중…' });
    const rows = within(loading).getAllByRole('row');
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) {
      expect(row).toHaveAttribute('aria-busy', 'true');
      expect(within(row).getAllByRole('cell')).toHaveLength(HEADINGS.length);
    }
  });

  it('puts the loading cells where a link has them at every width', () => {
    const places = (row: HTMLElement) => within(row).getAllByRole('cell').map((cell) => [cell.className, cell.parentElement?.className]);
    const { unmount } = renderTable();
    const loaded = places(dataRow());
    unmount();
    renderTable({}, { items: [], loading: true });
    const loading = screen.getByRole('rowgroup', { name: '연결 관계를 불러오는 중…' });
    const cells = places(within(loading).getAllByRole('row')[0] as HTMLElement);
    expect(cells.map(([cell]) => cell)).toEqual(loaded.map(([cell]) => cell));
    expect(cells.slice(4)).toEqual(loaded.slice(4));
  });

  it('shows an error with its retry and no table', () => {
    renderTable({}, { items: [], error: new Error('failed'), onRetry: () => {} });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });
});

describe('entity link ends', () => {
  it.each(entityLinkRelationTypeSchema.options)(
    'renders a display label for relation type %s',
    (relation_type) => {
      renderTable({ relation_type });

      expect(screen.getByText(ENTITY_LINK_RELATION_LABELS[relation_type])).toBeInTheDocument();
      expect(screen.queryByText(relation_type, { exact: true })).not.toBeInTheDocument();
    },
  );

  it('renders the target summary display_id for allowed entity link chips', () => {
    renderTable();

    expect(screen.getByText('TASK-1000')).toBeInTheDocument();
    expect(screen.queryByText('30000000')).not.toBeInTheDocument();
  });

  it('uses the entity type as a safe source label when no source summary is available', () => {
    renderTable();

    expect(screen.getByText('Finding')).toBeInTheDocument();
    expect(screen.getByText('20000000')).toBeInTheDocument();
  });

  it('leads with source and target display ids for allowed links', () => {
    renderTable({ source_summary: FINDING_SUMMARY });

    expect(screen.getByText('FIN-12')).toBeInTheDocument();
    expect(screen.getByText('TASK-1000')).toBeInTheDocument();
    expect(screen.queryByText('20000000')).not.toBeInTheDocument();
  });

  it.each(['hidden', 'denied'] as const)(
    'uses a safe label and omits endpoint identities for %s links with adversarial summaries',
    (visibility_state) => {
      renderTable({ source_summary: FINDING_SUMMARY, visibility_state });

      expect(cell('출발')).toHaveTextContent(/^권한 제한$/);
      expect(screen.getByText('권한 제한')).toHaveClass('bg-surface-blocked');
      expect(cell('도착')).toHaveTextContent(/^접근할 수 없는 항목$/);
      expect(dataRow()).toHaveAccessibleName(/^출발 권한 제한 관계 요청한 Task 도착 접근할 수 없는 항목 상태 활성 /);
      expect(dataRow().querySelector('[data-entity-type]')).toBeNull();
      expect(dataRow().outerHTML).not.toMatch(/매출 리포트|FIN-12|TASK-1000|20000000|30000000|Finding/);
      expect(screen.getByText('접근할 수 없는 항목')).toBeInTheDocument();
      expect(screen.queryByText('매출 리포트 지연')).not.toBeInTheDocument();
      expect(screen.queryByText('매출 리포트 쿼리 플랜 개선')).not.toBeInTheDocument();
      expect(screen.queryByText('FIN-12')).not.toBeInTheDocument();
      expect(screen.queryByText('TASK-1000')).not.toBeInTheDocument();
      expect(screen.queryByText('20000000')).not.toBeInTheDocument();
      expect(screen.queryByText('30000000')).not.toBeInTheDocument();
    },
  );
});
