import { getMilestone, listMilestones } from '../../../../lib/api/milestones';
import { ApiError } from '../../../../lib/api/types';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import type { HostSearch } from '../../../../lib/host/search';
import type { MilestoneDetailDto, MilestoneDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MilestonePanelParts } from '../MilestonesScreen';
import { MilestonesScreen } from '../MilestonesScreen';

// MilestonesScreen under a bare HostSeamProvider, with no router mocked or mounted: the bridge's situation (#763 m).
const IDS = {
  workspace: 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001',
  ms: 'cccccccc-cccc-4ccc-8ccc-cccccccc00c1',
  owner: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002',
  sso: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1021',
  notif: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1022',
  finding: 'ffffffff-ffff-4fff-8fff-ffffffff0181',
};

vi.mock('../../../../lib/api/milestones', () => ({
  listMilestones: vi.fn(),
  getMilestone: vi.fn(),
  createMilestone: vi.fn(),
  updateMilestone: vi.fn(),
}));
vi.mock('../../../../lib/api/tasks', () => ({ listTasks: vi.fn(async () => ({ items: [] })) }));
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({
    actors: [{ id: IDS.owner, display_name: '박서연', kind: 'user', role_level: 'admin' }],
  }),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [], total: 0 })),
  fetchManagedSystems: vi.fn(async () => ({
    items: [{ id: IDS.ms, name: 'Power BI', archived_at: null }],
    total: 1,
  })),
}));

function milestone(id: string, displayId: string, title: string): MilestoneDto {
  return {
    id,
    workspace_id: IDS.workspace,
    display_id: displayId,
    primary_managed_system_id: IDS.ms,
    analytics_area_id: null,
    title,
    why: `${title} why`,
    status: 'in_progress',
    owner_actor_id: IDS.owner,
    created_by: IDS.owner,
    start_date: '2026-05-10',
    target_date: '2026-06-15',
    created_at: '2026-07-21T01:00:00.000Z',
    updated_at: '2026-07-21T08:30:00.000Z',
    progress: { released_done: 0, in_flight: 1, queued: 0, total: 1, percent: 0 },
  };
}
const SSO = milestone(IDS.sso, 'MLS-1021', 'SSO Stabilization');
const NOTIF = milestone(IDS.notif, 'MLS-1022', 'Notification Reliability');
const detailOf = (row: MilestoneDto, linked: boolean): MilestoneDetailDto => ({
  ...row,
  source_finding: linked
    ? {
        id: IDS.finding,
        display_id: 'FIN-181',
        title: 'SSO finding',
        summary: 'summary',
        evidence_count: 1,
      }
    : null,
});

const navigate = vi.fn();
let parts: MilestonePanelParts | null = null;
let canLinkFinding = true;
let absoluteHref: HostSeam['absoluteHref'];

function renderDetail(next: MilestonePanelParts) {
  parts = next;
  return (
    <section data-testid="detail">
      <div>{next.title}</div>
      <div>{next.headerActions}</div>
      <div>{next.body}</div>
    </section>
  );
}

function Harness({ search }: { search: HostSearch }) {
  const seam: HostSeam = {
    canLink: (to) => (to.startsWith('/findings') ? canLinkFinding : true),
    Link: ({ to, children }) => <a href={to}>{children}</a>,
    notifyError: vi.fn(),
    notifySuccess: vi.fn(),
    useNavigate: () => navigate,
    useSearch: () => search,
    useTitle: () => {},
    ...(absoluteHref !== undefined ? { absoluteHref } : {}),
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <HostSeamProvider value={seam}>
        <MilestonesScreen renderDetail={renderDetail} />
      </HostSeamProvider>
    </QueryClientProvider>
  );
}

const BASE = { view: 'milestones', managedSystem: IDS.ms };
const withParam = (id: string): HostSearch => ({ ...BASE, param: id });

beforeEach(() => {
  navigate.mockReset();
  parts = null;
  canLinkFinding = true;
  absoluteHref = (to) => `https://fo.test${to}`;
  vi.mocked(listMilestones)
    .mockReset()
    .mockResolvedValue({ items: [SSO, NOTIF] });
  vi.mocked(getMilestone)
    .mockReset()
    .mockImplementation(async (id) => detailOf(id === IDS.sso ? SSO : NOTIF, true));
});

describe('MilestonesScreen under a host seam (#763 m)', () => {
  it('writes the selected row and the close as seam hrefs, keeping the scope', async () => {
    const { rerender } = render(<Harness search={BASE} />);
    fireEvent.click(
      (await screen.findByText('MLS-1021')).closest('[role="button"]') as HTMLElement,
    );
    expect(navigate).toHaveBeenLastCalledWith(
      `/tasks?view=milestones&param=${IDS.sso}&managedSystem=${IDS.ms}`,
    );
    rerender(<Harness search={withParam(IDS.sso)} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    act(() => parts?.requestClose());
    expect(navigate).toHaveBeenLastCalledWith(`/tasks?view=milestones&managedSystem=${IDS.ms}`);
  });

  it('holds a dirty title against a seam param change until confirmed, and a decline restores the retained param', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness search={withParam(IDS.sso)} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    await user.click(screen.getByRole('button', { name: '제목 편집' }));
    await user.type(screen.getByRole('textbox', { name: '제목' }), ' edited');
    rerender(<Harness search={withParam(IDS.notif)} />);
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
    expect(parts?.kind === 'detail' && parts.view.kind === 'ready' && parts.view.milestone.id).toBe(
      IDS.sso,
    );
    await user.click(screen.getByRole('button', { name: '계속 작성' }));
    expect(navigate).toHaveBeenCalledWith(
      `/tasks?view=milestones&param=${IDS.sso}&managedSystem=${IDS.ms}`,
    );
  });

  it('opens create parts and blocks a row switch while the create form is dirty', async () => {
    const user = userEvent.setup();
    render(<Harness search={BASE} />);
    await screen.findByText('MLS-1021');
    await user.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    await waitFor(() => expect(parts?.kind).toBe('create'));
    await user.type(await screen.findByRole('textbox', { name: '제목' }), 'Draft');
    fireEvent.click(screen.getByText('MLS-1021').closest('[role="button"]') as HTMLElement);
    expect(await screen.findByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
    expect(parts?.kind).toBe('create');
  });

  it('shows the source Finding action only when the host links it, and navigates through the host', async () => {
    const user = userEvent.setup();
    canLinkFinding = false;
    const { unmount } = render(<Harness search={withParam(IDS.sso)} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    expect(screen.queryByRole('button', { name: 'Finding 열기' })).not.toBeInTheDocument();
    unmount();

    canLinkFinding = true;
    render(<Harness search={withParam(IDS.sso)} />);
    await user.click(await screen.findByRole('button', { name: 'Finding 열기' }));
    expect(navigate).toHaveBeenCalledWith(`/findings/${IDS.finding}`);
  });

  it('copies the host address, and offers no copy action when the host has none', async () => {
    // userEvent.setup() installs its own clipboard stub, so it runs before ours.
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      configurable: true,
      writable: true,
    });
    try {
      const platformUrl = `https://platform.test/operations/milestones?focus=${IDS.sso}`;
      const spy = vi.fn((_to: string) => platformUrl);
      absoluteHref = spy;
      const { unmount } = render(<Harness search={withParam(IDS.sso)} />);
      await user.click(await screen.findByRole('button', { name: '링크 복사' }));
      expect(spy).toHaveBeenCalledWith(`/tasks?view=milestones&param=${IDS.sso}`);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(platformUrl));
      unmount();

      absoluteHref = () => null;
      render(<Harness search={withParam(IDS.sso)} />);
      await screen.findByRole('heading', { name: 'SSO Stabilization' });
      expect(screen.queryByRole('button', { name: '링크 복사' })).not.toBeInTheDocument();
    } finally {
      // eslint-disable-next-line no-restricted-syntax -- removing the shadow restores the real descriptor
      delete (navigator as { clipboard?: unknown }).clipboard;
      // eslint-disable-next-line no-restricted-syntax -- same, for the secure-context shim
      delete (window as { isSecureContext?: unknown }).isSecureContext;
      if (original) Object.defineProperty(navigator, 'clipboard', original);
    }
  });

  it('shows only the denial card without toolbar, tabs, search, or summary strip on 403', async () => {
    vi.mocked(listMilestones).mockRejectedValue(
      new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
    );
    render(<Harness search={BASE} />);
    const reason = await screen.findByText(PERMISSION_BLOCKED_REASONS.milestoneList);
    expect(reason.closest('[data-state="denied"]')).toBeInTheDocument();
    expect(document.querySelector('[data-list-toolbar]')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('마일스톤 검색…')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: '필터' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(?:Milestone|마일스톤) 생성$/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('milestones-summary')).not.toBeInTheDocument();
  });

  it('keeps the toolbar and summary strip on a 500 list error', async () => {
    vi.mocked(listMilestones).mockRejectedValue(
      new ApiError(500, { code: 'internal.unexpected', message: 'server failed' }),
    );
    render(<Harness search={BASE} />);
    expect(await screen.findByText('마일스톤 목록을 불러오지 못했습니다')).toBeInTheDocument();
    expect(document.querySelector('[data-list-toolbar]')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('마일스톤 검색…')).toBeInTheDocument();
    expect(screen.getByTestId('milestones-summary')).toBeInTheDocument();
  });
});
