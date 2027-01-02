import { type VocListItem, vocListItemSchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TriageQueueTable } from '../TriageQueueTable';

const BASE_VOC: VocListItem = {
  id: '00000000-0000-4000-8000-000000000001',
  display_id: 'VOC-001',
  title: 'Test VOC title',
  primary_managed_system_id: '00000000-0000-4000-8000-000000000002',
  analytics_area_id: null,
  reporter_id: '00000000-0000-4000-8000-000000000003',
  owner_user_id: null,
  owner_team_id: null,
  severity: 'high',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
};
const OWNER = '00000000-0000-4000-8000-000000000004';
const AREA = '00000000-0000-4000-8000-000000000005';
const POSTPONED = '2026-10-09T00:00:00.000Z';

function renderRow(overrides: Partial<VocListItem> = {}, props: Partial<React.ComponentProps<typeof TriageQueueTable>> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TriageQueueTable vocs={[{ ...BASE_VOC, ...overrides }]} selectedId={null} showPostponed onSelect={vi.fn()} {...props} />
    </QueryClientProvider>,
  );
}
const row = () => screen.getByRole('row', { name: /^Test VOC title/ });

describe('TriageQueueTable', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ actors: [{ id: OWNER, display_name: 'Sample Owner' }] }))));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('names the row by its title, severity, status and the facts that apply', () => {
    renderRow({ review_postponed_at: POSTPONED });
    expect(within(row()).getByRole('button')).toHaveAccessibleName(/^Test VOC title 심각도 높음 상태 접수됨 .+ 분석 영역 미지정 보류$/);
  });

  it.each([
    [null, '심각도 미지정'],
    ['medium', '심각도 중간'],
  ] as const)('announces %s without inventing low', (severity, label) => {
    renderRow(vocListItemSchema.parse({ ...BASE_VOC, severity }));
    expect(row()).toHaveAccessibleName(expect.stringContaining(label));
    expect(row()).not.toHaveAccessibleName(expect.stringContaining('낮음'));
  });

  it('says nothing about a severity the reader may not see', () => {
    const { severity: _hidden, ...hidden } = BASE_VOC;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TriageQueueTable vocs={[hidden as VocListItem]} selectedId={null} showPostponed onSelect={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(row()).not.toHaveAccessibleName(expect.stringContaining('심각도'));
  });

  it('shows the area only while it is missing, and no VOC ID or similar count', () => {
    const view = renderRow({ similar_count: 3 });
    expect(within(row()).getByText('분석 영역 미지정')).toBeVisible();
    expect(within(row()).queryByText('VOC-001')).toBeNull();
    expect(within(row()).queryByText(/3건/)).toBeNull();
    view.unmount();
    renderRow({ analytics_area_id: AREA });
    expect(within(row()).queryByText('분석 영역 미지정')).toBeNull();
  });

  it('shows the owner only when there is one', async () => {
    const view = renderRow({ owner_user_id: OWNER });
    expect(await within(row()).findByText('Sample Owner')).toBeVisible();
    view.unmount();
    renderRow();
    expect(within(row()).queryByText(/담당자/)).toBeNull();
  });

  it('marks a postponed VOC, but not in the tab where every VOC is postponed', () => {
    const view = renderRow({ review_postponed_at: POSTPONED });
    expect(within(row()).getByText('보류')).toBeVisible();
    view.unmount();
    renderRow({ review_postponed_at: POSTPONED }, { showPostponed: false });
    expect(within(row()).queryByText('보류')).toBeNull();
  });

  it.each([true, false])('tells whether the row is the selected one (%s)', (selected) => {
    renderRow({}, { selectedId: selected ? BASE_VOC.id : null });
    expect(row().getAttribute('aria-selected')).toBe(String(selected));
    expect(screen.queryByTestId('triage-row-selected-bar') !== null).toBe(selected);
  });

  it('keeps a team name it knows while the teams of a changed queue are read', async () => {
    const [teamA, teamB] = ['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b'];
    vi.stubGlobal('fetch', vi.fn((url: RequestInfo | URL) => new URL(String(url), 'http://localhost').searchParams.get('team_ids') === `${teamA},${teamB}`
      ? new Promise<Response>(() => undefined)
      : Promise.resolve(new Response(JSON.stringify({ actors: [], teams: [{ id: teamA, name: '가 팀' }] })))));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = { ...BASE_VOC, owner_team_id: teamA }, second = { ...BASE_VOC, id: AREA, title: 'Second', owner_team_id: teamB };
    const tree = (vocs: VocListItem[]) => <QueryClientProvider client={client}><TriageQueueTable vocs={vocs} selectedId={null} showPostponed onSelect={vi.fn()} /></QueryClientProvider>;
    const view = render(tree([first]));
    expect(await within(row()).findByText(/가 팀$/)).toBeVisible();
    view.rerender(tree([first, second]));
    expect(within(row()).getByText(/가 팀$/)).toBeVisible();
    expect(within(screen.getByRole('row', { name: /^Second/ })).queryByText(/가 팀$/)).toBeNull();
  });

  it('opens the VOC of the pressed row', () => {
    const onSelect = vi.fn();
    renderRow({}, { onSelect });
    fireEvent.click(within(row()).getByRole('button'));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(BASE_VOC.id);
  });
});
