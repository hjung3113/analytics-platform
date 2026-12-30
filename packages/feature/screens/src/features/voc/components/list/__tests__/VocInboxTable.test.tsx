import * as actorApi from '../../../../../lib/api/actors';
import * as workspaceActors from '../../../../../lib/cross-system/useWorkspaceActors';
import type { VocListItem } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VocList, type VocListProps } from '../VocList';

vi.mock('../../../../../lib/api/registry-reads', async (importOriginal) => {
  const system = (id: string, name: string, archived_at: string | null) => ({
    id, workspace_id: 'ws-1', slug: id, name, external_key: null, default_owner_actor_id: null, default_owner_team_id: null,
    archived_at, archived_by_actor_id: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  });
  return {
    ...(await importOriginal<typeof import('../../../../../lib/api/registry-reads')>()),
    fetchManagedSystems: vi.fn().mockResolvedValue({
      items: [system('ms-live', 'Tableau', null), system('ms-old', '이전 자료실', '2026-02-01T00:00:00Z')],
      total: 2,
    }),
    fetchAnalyticsAreas: vi.fn().mockResolvedValue({
      items: [{ ...system('area-1', '추세 비교', null), managed_system_id: 'ms-live', owner_team_id: null }],
      total: 1,
    }),
  };
});

const VOC: VocListItem = {
  id: 'id-1', display_id: 'VOC-001', title: '범례가 겹칩니다', primary_managed_system_id: 'ms-live', analytics_area_id: null,
  reporter_id: 'reporter', owner_user_id: 'owner', owner_team_id: null, severity: 'high', reporter_facing_status: 'received',
  triage_state: 'untriaged', source_context: 'direct_use', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  similar_count: 0, attachment_count: 0, review_postponed_at: null,
};
const PEOPLE = [
  { id: 'owner', display_name: '박담당', email: '', role_level: 'developer', actor_type: 'internal_member' },
  { id: 'reporter', display_name: '김서연', email: '', role_level: 'user', actor_type: 'internal_member' },
];
const onSelect = vi.fn();
let actors: ReturnType<typeof vi.spyOn>;

function directory(value: { actors: typeof PEOPLE | undefined; isPending: boolean }) {
  actors = vi.spyOn(workspaceActors, 'useWorkspaceActors').mockReturnValue(value as workspaceActors.UseWorkspaceActorsResult);
}
function renderInbox(items: Partial<VocListItem>[], props: Partial<VocListProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <VocList items={items.map((item, index) => ({ ...VOC, id: `id-${index + 1}`, ...item }))} loading={false} error={null}
        onSelect={onSelect} view="inbox" {...props} />
    </QueryClientProvider>,
  );
}
const dataRow = () => screen.getByRole('row', { name: /VOC-001/ });
const cell = (index: number) => within(dataRow()).getAllByRole('cell')[index] as HTMLElement;
/** The row's own painted fill: a tint, or the unassigned badge's fixed class. */
const filled = (text: string) => /(^| )bg-/.test(screen.getByText(text).className);

beforeEach(() => {
  onSelect.mockClear();
  directory({ actors: PEOPLE, isPending: false });
});
afterEach(() => {
  cleanup();
  actors.mockRestore();
});

describe('VOC inbox list (#4765)', () => {
  it('names the open button by the number when the saved title is blank', () => {
    renderInbox([{ title: '   ' }]);
    expect(within(dataRow()).getByRole('button', { name: /\bVOC-001\b/ })).toBeDefined();
  });

  it.each([
    ['received', '접수됨', false], ['reviewing', '검토 중', false], ['assigned', '담당자 배정됨', false], ['progress', '처리 중', false],
    ['prep', '해결 준비 중', false], ['resolved', '해결됨', false], ['reopened', '다시 처리 중', true], ['closed', '종료됨', false],
  ] as const)('fills a status badge only for work that came back (%s)', (status, label, expected) => {
    renderInbox([{ reporter_facing_status: status }]);
    expect(filled(label)).toBe(expected);
    expect(screen.getByText(label).querySelector(`.bg-status-reporter-${status}`)).not.toBeNull();
  });

  it('draws severity as its mark and word without a fill', () => {
    renderInbox([{ severity: 'critical' }]);
    expect(filled('심각')).toBe(false);
    expect(dataRow().querySelector('[data-severity="critical"]')).not.toBeNull();
  });

  it('names the area only when the VOC has one, and never says it has none', async () => {
    renderInbox([{}, { display_id: 'VOC-002', analytics_area_id: 'area-1' }]);
    expect(await screen.findByText('추세 비교')).toBeInTheDocument();
    expect(dataRow()).not.toHaveTextContent(/분석 영역|추세 비교/);
  });

  it('puts the number, system, time, reporter and attachments on the lower line as text', async () => {
    renderInbox([{ attachment_count: 2 }]);
    await screen.findByText('Tableau');
    const facts = cell(3);
    expect(facts).toHaveTextContent(/^VOC-001 Tableau \S+ 신고 김서연 첨부 2개2$/);
    expect(facts.textContent).not.toContain('·');
  });

  it('says in words that a system is archived', async () => {
    renderInbox([{ primary_managed_system_id: 'ms-old' }]);
    expect(await screen.findByText('이전 자료실 (보관됨)')).toBeInTheDocument();
  });

  it('keeps the whole title available when it is cut', () => {
    const title = '아주긴낱말'.repeat(40);
    renderInbox([{ title }]);
    expect(screen.getByTitle(title)).toHaveTextContent(title);
  });

  it('is one table whose rows match its column names', () => {
    renderInbox([{}, { display_id: 'VOC-002', severity: null }]);
    const table = screen.getByRole('table', { name: 'VOC 목록' });
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map((header) => header.textContent)).toEqual(['제목', '심각도', '상태', '등록 정보', '담당자']);
    for (const row of [dataRow(), screen.getByRole('row', { name: /VOC-002/ })]) {
      expect(within(row).getAllByRole('cell')).toHaveLength(headers.length);
    }
  });

  it('reads the focused row with the severity, status, assignee and reporter each named', () => {
    renderInbox([{}]);
    expect(dataRow()).toHaveAccessibleName(/^범례가 겹칩니다 심각도 높음 상태 접수됨 담당자 박담당 VOC-001 \S+ 신고 김서연$/);
  });

  describe('assignee', () => {
    const owner = () => cell(4);

    it('shows a person by name', () => {
      renderInbox([{}]);
      expect(owner()).toHaveTextContent(/^박담당$/);
    });
    it.each([[[{ id: 'team', name: '운영팀' }], '팀 · 운영팀'], [[], '팀 · 팀 00000000']])('shows a team as a team (resolved: %j)', async (teams, label) => {
      const id = '00000000-0000-4000-8000-000000000050';
      const resolve = vi.spyOn(actorApi, 'resolveActors').mockResolvedValue({ actors: [], teams: teams.map((team) => ({ ...team, id })) });
      renderInbox([{ owner_user_id: null, owner_team_id: id }]);
      expect(await screen.findByTitle(label)).toHaveTextContent(label);
      expect(owner()).not.toHaveTextContent('담당자 없음');
      resolve.mockRestore();
    });
    it.each([[true, '…'], [false, '이름 확인 불가']])('tells a name being looked up from one not available (pending=%s)', (isPending, text) => {
      actors.mockRestore();
      directory({ actors: undefined, isPending });
      renderInbox([{}]);
      expect(owner()).toHaveTextContent(text);
      expect(owner()).not.toHaveTextContent('담당자 없음');
    });
    it.each([[undefined, 'bg-accent-danger/10'], ['neutral', 'bg-surface-canvas']] as const)('fills the badge for nobody (tone %s)', (tone, fill) => {
      renderInbox([{ owner_user_id: null }], tone ? { unassignedBadgeTone: tone } : {});
      expect(screen.getByText('담당자 없음')).toHaveClass(fill);
      expect(dataRow()).toHaveAccessibleName(/ 담당자 없음 VOC-001 /);
    });
    it('says nothing when the server withheld the owner', () => {
      const { owner_user_id: _user, owner_team_id: _team, ...withheld } = VOC;
      const client = new QueryClient();
      render(
        <QueryClientProvider client={client}>
          <VocList items={[withheld]} loading={false} error={null} onSelect={onSelect} view="inbox" />
        </QueryClientProvider>,
      );
      expect(owner()).toBeEmptyDOMElement();
    });
  });

  it.each(['{Enter}', ' '])('selects the focused row with key %j', async (key) => {
    renderInbox([{}]);
    const opener = screen.getByRole('button', { name: (name) => name.startsWith(VOC.title) });
    opener.focus();
    expect(opener).toHaveFocus();
    await userEvent.setup().keyboard(key);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('id-1');
  });

  it('tabs through exactly one title button per row and hands focus to the frame when that row leaves', async () => {
    const user = userEvent.setup();
    const client = new QueryClient();
    const secondVoc = { ...VOC, id: 'id-2', display_id: 'VOC-002', title: '축 이름이 잘립니다' };
    const tree = (items: VocListItem[]) => (
      <QueryClientProvider client={client}>
        <section aria-label="목록" tabIndex={-1}>
          <VocList items={items} loading={false} error={null} onSelect={onSelect} view="inbox" />
        </section>
        <button type="button">Next</button>
      </QueryClientProvider>
    );
    const view = render(tree([VOC, secondVoc]));
    const first = screen.getByRole('button', { name: (name) => name.startsWith(VOC.title) });
    const second = screen.getByRole('button', { name: (name) => name.startsWith(secondVoc.title) });
    await user.tab();
    expect(first).toHaveFocus();
    await user.tab();
    expect(second).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();
    second.focus();
    view.rerender(tree([VOC]));
    expect(screen.getByRole('region', { name: 'VOC 목록' })).toHaveFocus();
  });

  it('selects on click and marks only the selected row', () => {
    renderInbox([{}, { display_id: 'VOC-002' }], { selectedId: 'id-2' });
    const other = screen.getByRole('row', { name: /VOC-002/ });
    expect(dataRow()).toHaveAttribute('aria-selected', 'false');
    expect(dataRow()).toHaveAttribute('data-list-row');
    expect(dataRow()).not.toHaveAttribute('data-selected');
    expect(other).toHaveAttribute('aria-selected', 'true');
    expect(other).toHaveAttribute('data-selected');
    expect(within(other).getByTestId('voc-row-left-bar')).toBeInTheDocument();
    fireEvent.click(dataRow());
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('id-1');
  });

  it('keeps the table and its columns while loading', () => {
    renderInbox([], { loading: true });
    const loading = screen.getByRole('rowgroup', { name: 'VOC 목록 로딩 중' });
    const rows = within(loading).getAllByRole('row');
    expect(rows).toHaveLength(10);
    expect(rows[0]).toHaveAttribute('aria-busy', 'true');
    expect(within(rows[0] as HTMLElement).getAllByRole('cell')).toHaveLength(screen.getAllByRole('columnheader').length);
  });

  it('leaves the other views without columns, with their badges and area cue', () => {
    renderInbox([{ analytics_area_id: null }], { view: 'my' });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader')).not.toBeInTheDocument();
    expect(filled('접수됨')).toBe(true);
    expect(filled('높음')).toBe(true);
    expect(screen.getByText('분석 영역 없음')).toHaveClass('text-text-warning-label');
  });
});
