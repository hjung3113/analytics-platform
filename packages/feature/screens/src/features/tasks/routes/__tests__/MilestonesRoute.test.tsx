import { fetchAnalyticsAreas } from '../../../../lib/api/analytics-areas';
import { listMilestones } from '../../../../lib/api/milestones';
import { ApiError } from '../../../../lib/api/types';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { registerDefaultHost } from '../../../../lib/host/host-seam';
import { MilestonesRoute } from '../../../../test/screen-host/features/tasks/routes/MilestonesRoute';
import type { MilestoneDto } from '@ap/feature-shared';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Shared across renders so a test can assert where selection sends the actor.
const navigateMock = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}));

// The detail content renders at the slot provider, outside the route's seam: it navigates through the default host,
// which these router-less tests route to `navigateMock` as the call objects the route wrote.
beforeAll(async () => {
  const { tanstackHost } = await import('../../../../test/host-adapters/lib/host/tanstack-host');
  registerDefaultHost({
    ...tanstackHost,
    Link: ({ to, children }) => <a href={to}>{children}</a>,
    useNavigate: () => (to, options) => {
      const location = new URL(to, 'http://platform.local');
      navigateMock({
        to: location.pathname,
        search: Object.fromEntries(location.searchParams),
        ...(options?.replace === true ? { replace: true } : {}),
      });
    },
  });
});

vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({
    actors: [
      { id: IDS.ownerU1, display_name: '김지원', kind: 'user' },
      { id: IDS.ownerU2, display_name: '박서연', kind: 'user' },
      { id: IDS.ownerU3, display_name: '이도윤', kind: 'user' },
    ],
  }),
}));

vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({
    items: [{ id: IDS.areaProduct, name: 'Product Usage' }],
    total: 1,
  })),
  fetchManagedSystems: vi.fn(async () => ({
    items: [{ id: IDS.msPowerBi, name: 'Power BI', archived_at: null }],
    total: 1,
  })),
}));

vi.mock('../../../../lib/api/milestones', () => ({
  listMilestones: vi.fn(async () => ({ items: MILESTONES })),
  getMilestone: vi.fn(async () => ({ ...MILESTONES[0], source_finding: null })),
}));

const IDS = {
  workspace: 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001',
  msPowerBi: 'cccccccc-cccc-4ccc-8ccc-cccccccc00c1',
  areaProduct: 'dddddddd-dddd-4ddd-8ddd-dddddddd00a1',
  areaRevenue: 'dddddddd-dddd-4ddd-8ddd-dddddddd00a2',
  ownerU1: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001',
  ownerU2: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002',
  ownerU3: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0003',
  sso: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1021',
  notif: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1022',
  ux: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1018',
};

const MILESTONE_BASE = {
  workspace_id: IDS.workspace,
  primary_managed_system_id: IDS.msPowerBi,
  analytics_area_id: IDS.areaProduct as string | null,
  start_date: '2026-05-10',
  target_date: '2026-06-15',
  created_at: '2026-07-21T01:00:00.000Z',
  updated_at: '2026-07-21T08:30:00.000Z',
};

// Same three statuses the tabs filter on; display ids use the MLS- prefix.
const MILESTONES: MilestoneDto[] = [
  {
    ...MILESTONE_BASE,
    id: IDS.sso,
    display_id: 'MLS-1021',
    title: 'SSO Stabilization',
    why: 'Power BI 임베디드 보고서 SSO 세션 만료 후 재인증 흐름이 없습니다.',
    status: 'in_progress',
    owner_actor_id: IDS.ownerU2,
    created_by: IDS.ownerU2,
    progress: { released_done: 0, in_flight: 1, queued: 0, total: 1, percent: 0 },
  },
  {
    ...MILESTONE_BASE,
    id: IDS.notif,
    display_id: 'MLS-1022',
    title: 'Notification Reliability',
    why: 'Looker 알림 워커가 토큰 만료 시 조용히 종료됩니다.',
    status: 'planning',
    owner_actor_id: IDS.ownerU1,
    created_by: IDS.ownerU1,
    progress: { released_done: 0, in_flight: 0, queued: 2, total: 2, percent: 0 },
  },
  {
    ...MILESTONE_BASE,
    id: IDS.ux,
    display_id: 'MLS-1018',
    title: 'Q1 UX Polish',
    why: '모바일/iPad 시야 UX 잔여 이슈를 정리합니다.',
    status: 'released',
    owner_actor_id: IDS.ownerU3,
    created_by: IDS.ownerU3,
    analytics_area_id: null,
    progress: { released_done: 2, in_flight: 0, queued: 0, total: 2, percent: 100 },
  },
];

function renderWithClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

async function renderMilestones(): Promise<void> {
  renderWithClient(<MilestonesRoute />);
  await screen.findByText('MLS-1021');
}

function ssoRow(): HTMLElement {
  return screen.getByText('MLS-1021').closest('[role="button"]') as HTMLElement;
}

describe('MilestonesRoute list (#514 B2c)', () => {
  beforeEach(() => {
    vi.mocked(listMilestones).mockReset();
    vi.mocked(listMilestones).mockImplementation(async () => ({ items: MILESTONES }));
    vi.mocked(fetchAnalyticsAreas).mockReset();
    vi.mocked(fetchAnalyticsAreas).mockImplementation(async () => ({
      items: [
        {
          id: IDS.areaProduct,
          workspace_id: IDS.workspace,
          managed_system_id: IDS.msPowerBi,
          slug: 'product-usage',
          name: 'Product Usage',
          owner_team_id: null,
          archived_at: null,
          archived_by_actor_id: null,
          created_at: '2026-07-01T00:00:00.000Z',
          updated_at: '2026-07-01T00:00:00.000Z',
        },
      ],
      total: 1,
    }));
  });

  it('renders All/In progress/계획 중/Released tabs, no Blocked, counts from the unfiltered list', async () => {
    await renderMilestones();

    expect(screen.getByRole('tab', { name: /^전체/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^진행 중/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^계획 중/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^릴리스됨/ })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /차단/ })).not.toBeInTheDocument();

    // Counts come from the real unfiltered response, never hard-coded.
    expect(screen.getByRole('tab', { name: /^전체/ })).toHaveTextContent('3');
    expect(screen.getByRole('tab', { name: /^진행 중/ })).toHaveTextContent('1');
    expect(screen.getByRole('tab', { name: /^계획 중/ })).toHaveTextContent('1');
    expect(screen.getByRole('tab', { name: /^릴리스됨/ })).toHaveTextContent('1');
  });

  it('choosing In progress requests status=in_progress', async () => {
    await renderMilestones();
    vi.mocked(listMilestones).mockClear();

    await userEvent.click(screen.getByRole('tab', { name: /^진행 중/ }));

    await waitFor(() => {
      expect(vi.mocked(listMilestones)).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'in_progress' }),
      );
    });
  });

  it('search filters already-fetched rows locally and sends no q param', async () => {
    await renderMilestones();
    vi.mocked(listMilestones).mockClear();
    navigateMock.mockClear();

    const search = screen.getByRole('textbox', { name: '마일스톤 검색' });
    expect(search).toHaveAttribute('data-size', 'toolbar');
    await userEvent.type(search, 'SSO');

    await waitFor(() => {
      expect(screen.queryByText('Notification Reliability')).not.toBeInTheDocument();
    });
    expect(screen.getByText('SSO Stabilization')).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();
    for (const call of vi.mocked(listMilestones).mock.calls) {
      expect(call[0]).not.toHaveProperty('q');
    }
  });

  it('Filter is present but opens no menu', async () => {
    await renderMilestones();

    await userEvent.click(screen.getByRole('button', { name: '필터' }));

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('blocks an empty scoped Milestone list when finding.manage is denied', async () => {
    vi.mocked(listMilestones).mockResolvedValue({ items: [] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['permission-check', 'finding.manage', IDS.msPowerBi], {
      state: 'blocked_non_requestable',
      decision: { allow: false },
    });
    render(
      <QueryClientProvider client={client}>
        <MilestonesRoute managedSystem={IDS.msPowerBi} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(PERMISSION_BLOCKED_REASONS.milestoneList)).toHaveAttribute('role', 'status');
    expect(screen.queryByTestId('milestone-summary-in-flight')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
  });

  it.each([false, true, 'error'] as const)(
    'checks finding.manage when scoped Milestone counts return empty while rows exist (allow=%s)',
    async (allow) => {
      let resolvePermission!: (reply: { status: number; body: unknown }) => void;
      const permissionGate = new Promise<{ status: number; body: unknown }>((resolve) => {
        resolvePermission = resolve;
      });
      vi.mocked(listMilestones)
        .mockResolvedValueOnce({ items: [MILESTONES[0] as MilestoneDto] })
        .mockResolvedValue({ items: [] });
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = new URL(String(input), 'http://localhost');
          if (
            url.pathname === '/me/permissions/check' &&
            url.searchParams.get('capability') === 'finding.manage' &&
            url.searchParams.get('managed_system_id') === IDS.msPowerBi
          ) {
            const { status, body } = await permissionGate;
            return new Response(JSON.stringify(body), {
              status,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ items: [] }), {
            headers: { 'content-type': 'application/json' },
          });
        }),
      );

      try {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
          <QueryClientProvider client={client}>
            <MilestonesRoute managedSystem={IDS.msPowerBi} />
          </QueryClientProvider>,
        );

        await screen.findByText('MLS-1021');
        expect(screen.getByTestId('milestone-summary-in-flight')).toHaveTextContent(/^—$/);
        expect(screen.getByRole('tab', { name: '전체' })).toBeInTheDocument();
        expect(screen.queryByRole('tab', { name: /^전체\s*,\s*0$/ })).not.toBeInTheDocument();

        const reply =
          allow === 'error'
            ? { status: 500, body: { code: 'internal.unexpected', message: 'fail' } }
            : {
                status: 200,
                body: {
                  state: allow ? 'approved' : 'blocked_non_requestable',
                  decision: { allow },
                },
              };
        await act(async () => {
          resolvePermission(reply);
          await Promise.resolve();
        });

        if (allow === true) {
          expect(await screen.findByTestId('milestone-summary-in-flight')).toHaveTextContent(/^0$/);
          expect(screen.getByRole('tab', { name: /^전체\s*,\s*0$/ })).toBeInTheDocument();
          expect(screen.getByRole('tab', { name: /^진행 중\s*,\s*0$/ })).toBeInTheDocument();
          expect(screen.getByText('MLS-1021')).toBeInTheDocument();
        } else if (allow === 'error') {
          await waitFor(() =>
            expect(
              client.getQueryState(['permission-check', 'finding.manage', IDS.msPowerBi])?.status,
            ).toBe('error'),
          );
          expect(screen.getByTestId('milestone-summary-in-flight')).toHaveTextContent(/^—$/);
          expect(screen.queryByText(/^(?:Milestone|마일스톤) 목록을 불러오지 못했습니다$/)).not.toBeInTheDocument();
          expect(screen.getByRole('tab', { name: '전체' })).toBeInTheDocument();
          expect(screen.queryByRole('tab', { name: /^전체\s*,\s*0$/ })).not.toBeInTheDocument();
          expect(screen.getByText('MLS-1021')).toBeInTheDocument();
        } else {
          expect(await screen.findByText(PERMISSION_BLOCKED_REASONS.milestoneList)).toHaveAttribute(
            'role',
            'status',
          );
          expect(screen.queryByTestId('milestone-summary-in-flight')).not.toBeInTheDocument();
          expect(screen.queryAllByRole('tab')).toHaveLength(0);
        }
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([
    ['denied System with counts first', false, 'counts'],
    ['authorized empty System with counts first', true, 'counts'],
    ['authorized empty System with list first', true, 'list'],
  ] as const)('waits for both reads before showing counts (%s)', async (_case, allowed, first) => {
    let resolveList!: (value: { items: MilestoneDto[] }) => void;
    const list = new Promise<Parameters<typeof resolveList>[0]>((resolve) => {
      resolveList = resolve;
    });
    let resolveCounts!: typeof resolveList;
    const counts = new Promise<Parameters<typeof resolveCounts>[0]>((resolve) => {
      resolveCounts = resolve;
    });
    vi.mocked(listMilestones).mockReturnValueOnce(list).mockReturnValueOnce(counts);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['permission-check', 'finding.manage', IDS.msPowerBi], {
      state: allowed ? 'approved' : 'blocked_non_requestable',
      decision: { allow: allowed },
    });
    render(
      <QueryClientProvider client={client}>
        <MilestonesRoute managedSystem={IDS.msPowerBi} />
      </QueryClientProvider>,
    );

    const summary = () => screen.getByTestId('milestone-summary-in-flight');
    const expectUnavailable = () => {
      expect(summary()).toHaveTextContent(/^—$/);
      expect(screen.getByRole('tab', { name: '전체' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: '릴리스됨' })).toBeInTheDocument();
    };

    expectUnavailable();
    const firstKey = first === 'counts'
      ? ['milestones', 'counts', IDS.msPowerBi]
      : ['milestones', 'list', IDS.msPowerBi, 'all'];
    await act(async () => (first === 'counts' ? resolveCounts : resolveList)({ items: [] }));
    await waitFor(() => expect(client.getQueryState(firstKey)?.status).toBe('success'));
    if (first === 'list') await screen.findByText('표시할 마일스톤이 없습니다.');
    expectUnavailable();

    await act(async () => (first === 'counts' ? resolveList : resolveCounts)({ items: [] }));
    if (allowed) {
      expect(await screen.findByText('표시할 마일스톤이 없습니다.')).toBeInTheDocument();
      expect(await screen.findByRole('tab', { name: /^전체\s*,\s*0$/ })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /^릴리스됨\s*,\s*0$/ })).toBeInTheDocument();
      expect(summary()).toHaveTextContent(/^0$/);
    } else {
      expect(await screen.findByText(PERMISSION_BLOCKED_REASONS.milestoneList)).toHaveAttribute('role', 'status');
      expect(screen.queryByTestId('milestone-summary-in-flight')).not.toBeInTheDocument();
      expect(screen.queryAllByRole('tab')).toHaveLength(0);
    }
  });

  it('renders the empty copy for an empty payload', async () => {
    vi.mocked(listMilestones).mockResolvedValue({ items: [] });

    renderWithClient(<MilestonesRoute />);

    expect(await screen.findByText('표시할 마일스톤이 없습니다.')).toBeInTheDocument();
  });

  it('renders display id, title, In progress label, and why excerpt without raw UUIDs', async () => {
    await renderMilestones();

    const row = ssoRow();
    expect(within(row).getByText('SSO Stabilization')).toBeInTheDocument();
    expect(within(row).getByText('진행 중')).toBeInTheDocument();
    expect(within(row).getByText(/SSO 세션 만료/)).toBeInTheDocument();
    expect(within(row).getByText('Power BI')).toBeInTheDocument();
    expect(within(row).getByText('Product Usage')).toBeInTheDocument();
    expect(screen.queryByText(/cccccccc/)).not.toBeInTheDocument();
  });

  it('keeps only summary values that status tabs do not already show', async () => {
    await renderMilestones();

    const summary = screen.getByTestId('milestones-summary');
    expect(within(summary).getByText('진행 중 Task')).toBeInTheDocument();
    expect(within(summary).queryByText('Evidence 연결')).not.toBeInTheDocument();
    expect(within(summary).queryByText(/^(?:Milestones|마일스톤)$/)).not.toBeInTheDocument();
    expect(within(summary).queryByText('릴리스됨')).not.toBeInTheDocument();
    expect(within(summary).queryByTestId('milestone-summary-total')).not.toBeInTheDocument();
    expect(within(summary).queryByTestId('milestone-summary-released')).not.toBeInTheDocument();
    expect(
      within(summary).queryByText('Schedule risk · mini-timeline 우측 표시'),
    ).not.toBeInTheDocument();
    // Sum of progress.in_flight across the unfiltered list (1 + 0 + 0).
    expect(within(summary).getByTestId('milestone-summary-in-flight')).toHaveTextContent('1');
    expect(screen.getByRole('tab', { name: /^전체\s*,\s*3$/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^릴리스됨\s*,\s*1$/ })).toBeInTheDocument();
  });

  it('renders no mini-timeline or Gantt test id', async () => {
    await renderMilestones();

    const testIds = Array.from(document.querySelectorAll('[data-testid]')).map((el) =>
      el.getAttribute('data-testid'),
    );
    expect(testIds.filter((id) => id && /gantt|timeline/i.test(id))).toEqual([]);
  });

  it('selects a row via param and keeps it in the list', async () => {
    await renderMilestones();
    navigateMock.mockClear();

    await userEvent.click(screen.getByText('SSO Stabilization'));

    expect(navigateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '/tasks',
        search: { view: 'milestones', param: IDS.sso },
      }),
    );
    expect(screen.getByText('SSO Stabilization')).toBeInTheDocument();
  });

  it('keeps managedSystem on selection navigation and list requests (F1)', async () => {
    renderWithClient(<MilestonesRoute managedSystem={IDS.msPowerBi} />);
    await screen.findByText('MLS-1021');
    for (const call of vi.mocked(listMilestones).mock.calls) {
      expect(call[0]).toMatchObject({ managed_system_id: IDS.msPowerBi });
    }
    navigateMock.mockClear();

    await userEvent.click(screen.getByText('SSO Stabilization'));

    expect(navigateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '/tasks',
        search: { view: 'milestones', param: IDS.sso, managedSystem: IDS.msPowerBi },
      }),
    );
    expect(screen.getByText('SSO Stabilization')).toBeInTheDocument();
  });

  it('clears the stale highlight when selectedParam is removed (F2)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <MilestonesRoute selectedParam={IDS.sso} />
      </QueryClientProvider>,
    );
    const row = (await screen.findByText('MLS-1021')).closest('[role="button"]') as HTMLElement;
    expect(row.querySelector('[data-testid="object-row-selected-bar"]')).not.toBeNull();

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <MilestonesRoute />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByTestId('object-row-selected-bar')).toBeNull();
    });
    expect(screen.getByText('SSO Stabilization')).toBeInTheDocument();
  });

  it('keeps the prototype three-line row hierarchy (F3)', async () => {
    await renderMilestones();

    const titleLine = screen.getByText('MLS-1021').parentElement as HTMLElement;
    const body = titleLine.parentElement as HTMLElement;
    expect(titleLine.textContent).toContain('SSO Stabilization');
    expect(titleLine.textContent).toContain('진행 중');
    expect(titleLine.textContent).toContain('Power BI');
    expect(titleLine.textContent).toContain('Product Usage');
    expect(body.childElementCount).toBe(3);

    const whyLine = body.children[1] as HTMLElement;
    expect(whyLine.textContent).toContain('SSO 세션 만료');
    expect(whyLine.textContent).not.toContain('released');

    const metricsLine = body.children[2] as HTMLElement;
    expect(metricsLine.textContent).toContain('배포됨 0/1');
    expect(metricsLine.textContent).toContain('2026-06-15');
    expect(within(metricsLine).queryByText('1', { exact: true })).not.toBeInTheDocument();
    expect(metricsLine.textContent).not.toContain('SSO 세션');
  });

  it('resolves archived Areas on later pages and omits null-area badges (F4)', async () => {
    vi.mocked(fetchAnalyticsAreas).mockReset();
    vi.mocked(fetchAnalyticsAreas)
      .mockResolvedValueOnce({
        items: [
          {
            id: IDS.areaRevenue,
            workspace_id: IDS.workspace,
            managed_system_id: IDS.msPowerBi,
            slug: 'revenue',
            name: 'Revenue',
            owner_team_id: null,
            archived_at: '2026-07-10T00:00:00.000Z',
            archived_by_actor_id: IDS.ownerU1,
            created_at: '2026-07-01T00:00:00.000Z',
            updated_at: '2026-07-10T00:00:00.000Z',
          },
        ],
        total: 2,
      })
      .mockResolvedValueOnce({
        items: [
          {
            id: IDS.areaProduct,
            workspace_id: IDS.workspace,
            managed_system_id: IDS.msPowerBi,
            slug: 'product-usage',
            name: 'Product Usage',
            owner_team_id: null,
            archived_at: '2026-07-10T00:00:00.000Z',
            archived_by_actor_id: IDS.ownerU1,
            created_at: '2026-07-01T00:00:00.000Z',
            updated_at: '2026-07-01T00:00:00.000Z',
          },
        ],
        total: 2,
      });

    renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');

    const row = screen.getByText('MLS-1021').closest('[role="button"]') as HTMLElement;
    expect(within(row).getByText('Product Usage')).toBeInTheDocument();

    const nullAreaRow = screen.getByText('MLS-1018').closest('[role="button"]') as HTMLElement;
    expect(within(nullAreaRow).queryByText(/Product Usage|Revenue/)).toBeNull();

    expect(vi.mocked(fetchAnalyticsAreas)).toHaveBeenCalledWith(
      expect.objectContaining({ includeArchived: true, limit: 500, offset: 0 }),
    );
    expect(vi.mocked(fetchAnalyticsAreas)).toHaveBeenCalledWith(
      expect.objectContaining({ includeArchived: true, limit: 500, offset: 1 }),
    );
  });
});

// R5 (Astra P2-2) — the summary strip and tab badges read the separately
// keyed counts query. A settled terminal error on that read must suppress its
// retained response (same terminal-error contract as the detail panels):
// totals render as unavailable ('—'), tab badges disappear, the filtered list
// itself stays successful, and a genuine empty success still shows zeros.
describe('MilestonesRoute counts suppression (R5)', () => {
  function renderMilestonesWithClient(): QueryClient {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MilestonesRoute />
      </QueryClientProvider>,
    );
    return queryClient;
  }

  // Mirrors AppFrame's detail-slot host (same pattern as the edit tests) so
  // the selected record's independently keyed detail read is observable.
  function DetailPanelSlotHost() {
    const { ref } = useDetailPanelSlotHost();
    return <div ref={ref} />;
  }
  function DetailPanelHost({ children }: { children: React.ReactNode }) {
    return (
      <DetailPanelSlotProvider>
        {children}
        <DetailPanelSlotHost />
      </DetailPanelSlotProvider>
    );
  }

  function renderMilestonesWithDetailHost(): QueryClient {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <DetailPanelHost>
          <MilestonesRoute />
        </DetailPanelHost>
      </QueryClientProvider>,
    );
    return queryClient;
  }

  it('suppresses retained summary and tab counts when the counts refetch is denied', async () => {
    vi.mocked(listMilestones)
      .mockResolvedValueOnce({ items: MILESTONES })
      .mockResolvedValueOnce({ items: MILESTONES })
      .mockRejectedValueOnce(
        new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
      );
    const queryClient = renderMilestonesWithClient();
    await screen.findByText('MLS-1021');
    expect(screen.getByRole('tab', { name: /^전체\s*,\s*3$/ })).toBeInTheDocument();

    await queryClient.invalidateQueries({ queryKey: ['milestones', 'counts', null] });

    // The filtered list itself stays successful; rows remain rendered.
    expect(screen.getByText('MLS-1021')).toBeInTheDocument();
    // Retained totals are unavailable, not zero.
    await waitFor(() =>
      expect(screen.getByTestId('milestone-summary-in-flight')).toHaveTextContent('—'),
    );
    // Tab badges disappear instead of showing retained distributions.
    expect(screen.getByRole('tab', { name: /^전체/ })).not.toHaveTextContent('3');
    expect(screen.getByRole('tab', { name: /^진행 중/ })).not.toHaveTextContent('1');
  });

  it('keeps genuine zeros when a successful counts read returns an empty list', async () => {
    vi.mocked(listMilestones).mockResolvedValue({ items: [] });
    renderMilestonesWithClient();

    expect(await screen.findByTestId('milestone-summary-in-flight')).toHaveTextContent('0');
    // A genuine zero is rendered as a bare count; unavailable counts stay absent.
    expect(screen.getByRole('tab', { name: /^전체\s*,\s*0$/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^릴리스됨\s*,\s*0$/ })).toBeInTheDocument();
  });

  // A permission 403 hides list totals and badges even when counts still have data.
  it('hides totals and badges when the list read itself is denied while counts stay cached', async () => {
    const user = userEvent.setup();
    vi.mocked(listMilestones)
      .mockResolvedValueOnce({ items: MILESTONES }) // list initial
      .mockResolvedValueOnce({ items: MILESTONES }) // counts initial
      .mockRejectedValueOnce(
        new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
      ); // list refetch only; counts stay cached-successful
    const queryClient = renderMilestonesWithDetailHost();
    await screen.findByText('MLS-1021');

    // Select the record first: its detail read is independently keyed.
    await user.click(screen.getByText('SSO Stabilization'));
    expect(await screen.findByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^전체\s*,\s*3$/ })).toBeInTheDocument();

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['milestones', 'list', null, 'all'] });
    });

    // The denial replaces the list, and the clean detail closes.
    expect(
      await screen.findByText(
        '마일스톤 목록을 볼 권한이 없습니다.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('finding.manage required')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /SSO Stabilization/ })).not.toBeInTheDocument();
    // …and the summary strip and status tabs are hidden too.
    expect(screen.queryByTestId('milestone-summary-in-flight')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'SSO Stabilization' })).not.toBeInTheDocument(),
    );
  });
});

describe('MilestonesRoute list states (#609)', () => {
  beforeEach(() => {
    vi.mocked(listMilestones).mockReset();
    vi.mocked(listMilestones).mockImplementation(async () => ({ items: MILESTONES }));
    vi.mocked(fetchAnalyticsAreas).mockReset();
    vi.mocked(fetchAnalyticsAreas).mockImplementation(async () => ({
      items: [
        {
          id: IDS.areaProduct,
          workspace_id: IDS.workspace,
          managed_system_id: IDS.msPowerBi,
          slug: 'product-usage',
          name: 'Product Usage',
          owner_team_id: null,
          archived_at: null,
          archived_by_actor_id: null,
          created_at: '2026-07-01T00:00:00.000Z',
          updated_at: '2026-07-01T00:00:00.000Z',
        },
      ],
      total: 1,
    }));
  });

  it.each(['empty', 'filtered', 'error', 'counts-failed'] as const)(
    'shows the %s state and recovers from retryable or filtered reads',
    async (state) => {
      let shouldFailReleasedRead = state === 'error';
      const releasedMilestone = MILESTONES.find((milestone) => milestone.status === 'released');
      vi.mocked(listMilestones).mockImplementation(async (options) => {
        if (options?.status === 'released') {
          if (shouldFailReleasedRead) {
            shouldFailReleasedRead = false;
            throw new Error('temporary read failure');
          }
          return {
            items:
              state === 'filtered' || state === 'counts-failed'
                ? []
                : releasedMilestone
                  ? [releasedMilestone]
                  : [],
          };
        }
        if (state === 'counts-failed') throw new Error('temporary counts read failure');
        return { items: state === 'empty' ? [] : MILESTONES };
      });

      const user = userEvent.setup();
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData(['permission-check', 'finding.manage', IDS.msPowerBi], {
        state: 'approved',
        decision: { allow: true },
      });
      if (state === 'counts-failed') {
        queryClient.setQueryData(['milestones', 'list', IDS.msPowerBi, 'all'], {
          items: MILESTONES,
        });
      }
      render(
        <QueryClientProvider client={queryClient}>
          <MilestonesRoute managedSystem={IDS.msPowerBi} />
        </QueryClientProvider>,
      );

      if (state === 'empty') {
        expect(await screen.findByTestId('list-state-message')).toHaveAttribute(
          'data-variant',
          'empty',
        );
        expect(screen.getByText('표시할 마일스톤이 없습니다.')).toBeInTheDocument();
        return;
      }

      await screen.findByText('MLS-1021');
      if (state === 'counts-failed') {
        await waitFor(() => {
          expect(screen.getByRole('tab', { name: /^전체/ })).not.toHaveTextContent('3');
        });
      }
      await user.click(screen.getByRole('tab', { name: /^릴리스됨/ }));
      expect(await screen.findByTestId('list-state-message')).toHaveAttribute(
        'data-variant',
        state === 'counts-failed' ? 'filtered' : state,
      );

      if (state === 'filtered' || state === 'counts-failed') {
        expect(screen.getByText('현재 조건에 맞는 마일스톤이 없습니다')).toBeInTheDocument();
        await user.type(screen.getByRole('textbox', { name: '마일스톤 검색' }), 'SSO');
        expect(screen.getByText('선택한 조건: 릴리스됨 · 검색: SSO')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: '필터 초기화' }));
        await screen.findByText('MLS-1021');
        expect(screen.getByRole('textbox', { name: '마일스톤 검색' })).toHaveValue('');
        expect(
          vi
            .mocked(listMilestones)
            .mock.calls.every(([query]) => query?.managed_system_id === IDS.msPowerBi),
        ).toBe(true);
      } else {
        await user.click(screen.getByRole('button', { name: '다시 시도' }));
        expect(await screen.findByText('MLS-1018')).toBeInTheDocument();
      }
    },
  );

  it('moves focus to the search input when pressing 필터 초기화 (#4819)', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['permission-check', 'finding.manage', IDS.msPowerBi], {
      state: 'approved',
      decision: { allow: true },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MilestonesRoute managedSystem={IDS.msPowerBi} />
      </QueryClientProvider>,
    );
    await screen.findByText('MLS-1021');
    const search = screen.getByRole('textbox', { name: '마일스톤 검색' });
    await user.type(search, '없는마일스톤');
    const reset = await screen.findByRole('button', { name: '필터 초기화' });
    reset.focus();
    await user.keyboard('{Enter}');
    await screen.findByText('MLS-1021');
    expect(document.activeElement).toBe(search);
  });
});
