import { fetchAnalyticsAreas } from '../../../../lib/api/analytics-areas';
import { GENERIC_ERROR_MESSAGE, errorMapper } from '../../../../lib/api/errorMapper';
import { fetchManagedSystems } from '../../../../lib/api/managed-systems';
import {
  createMilestone,
  getMilestone,
  listMilestones,
  updateMilestone,
} from '../../../../lib/api/milestones';
import { ApiError } from '../../../../lib/api/types';
import { registerDefaultHost } from '../../../../lib/host/host-seam';
import { MilestonesRoute } from '../../../../test/screen-host/features/tasks/routes/MilestonesRoute';
import type { MilestoneDetailDto, MilestoneDto } from '@ap/feature-shared';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// #514 B2e — create and edit. Create is the same property block in a create
// state, opened by the New milestone toolbar control; the body carries the
// chosen Managed System as primary_managed_system_id. Edit is a title-only
// PATCH with If-Match; a 409 conflict.stale_write refetches the milestone and
// shows the server title. B2e-status (FO ADR-0050) adds the Properties Status
// control: a four-value select whose change PATCHes { status } with If-Match.

// Shared across renders so tests can assert where selection sends the actor.
const navigateMock = vi.hoisted(() => vi.fn());
const titleMock = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}));

// The detail content renders at the slot provider, outside the route's seam: it navigates through the default host,
// which these router-less tests route to `navigateMock` as the call objects the route wrote.
beforeAll(async () => {
  const { tanstackHost } = await import('../../../../test/host-adapters/lib/host/tanstack-host');
  registerDefaultHost({
    ...tanstackHost,
    useTitle: titleMock,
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
      { id: IDS.ownerU1, display_name: '김지원', kind: 'user', role_level: 'admin' },
      { id: IDS.ownerU2, display_name: '박서연', kind: 'user', role_level: 'user' },
    ],
  }),
}));

vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [PRODUCT_USAGE], total: 1 })),
  fetchManagedSystems: vi.fn(async () => ({ items: [POWER_BI], total: 1 })),
}));

vi.mock('../../../../lib/api/milestones', () => ({
  listMilestones: vi.fn(async () => ({ items: MILESTONES })),
  getMilestone: vi.fn(),
  createMilestone: vi.fn(),
  updateMilestone: vi.fn(),
}));

const IDS = {
  workspace: 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001',
  msPowerBi: 'cccccccc-cccc-4ccc-8ccc-cccccccc00c1',
  areaProduct: 'dddddddd-dddd-4ddd-8ddd-dddddddd00a1',
  ownerU1: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001',
  ownerU2: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002',
  sso: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1021',
  rowB: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1022',
  created: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1099',
};

const LOOKUP_TIMESTAMP = '2026-07-01T00:00:00.000Z';

const POWER_BI = {
  id: IDS.msPowerBi,
  workspace_id: IDS.workspace,
  slug: 'powerbi',
  name: 'Power BI',
  external_key: null,
  default_owner_actor_id: null,
  default_owner_team_id: null,
  default_reviewer_actor_id: null,
  default_reviewer_team_id: null,
  archived_at: null,
  archived_by_actor_id: null,
  created_at: LOOKUP_TIMESTAMP,
  updated_at: LOOKUP_TIMESTAMP,
};

const PRODUCT_USAGE = {
  id: IDS.areaProduct,
  workspace_id: IDS.workspace,
  managed_system_id: IDS.msPowerBi,
  slug: 'product-usage',
  name: 'Product Usage',
  owner_team_id: null,
  archived_at: null,
  archived_by_actor_id: null,
  created_at: LOOKUP_TIMESTAMP,
  updated_at: LOOKUP_TIMESTAMP,
};

// Astra finding 4 — create options must carry the ownership/archive metadata
// the API validates on create: archived systems get 409 conflict.parent_archived,
// areas of another system get 422 out_of_scope, archived areas get 409
// parent_archived (docs/architecture/platform-api/api/milestones.md).
const IDS_F4 = {
  msErp: 'cccccccc-cccc-4ccc-8ccc-cccccccc00c2',
  msArchived: 'cccccccc-cccc-4ccc-8ccc-cccccccc00c3',
  areaErp: 'dddddddd-dddd-4ddd-8ddd-dddddddd00a2',
  areaArchived: 'dddddddd-dddd-4ddd-8ddd-dddddddd00a3',
};

const ERP = {
  ...POWER_BI,
  id: IDS_F4.msErp,
  slug: 'erp',
  name: 'ERP',
};

const ARCHIVED_MS = {
  ...POWER_BI,
  id: IDS_F4.msArchived,
  slug: 'legacy-warehouse',
  name: 'Legacy Warehouse',
  archived_at: '2026-07-02T00:00:00.000Z',
  archived_by_actor_id: IDS.ownerU1,
};

const ERP_USAGE = {
  ...PRODUCT_USAGE,
  id: IDS_F4.areaErp,
  managed_system_id: IDS_F4.msErp,
  slug: 'erp-usage',
  name: 'ERP Usage',
};

const ARCHIVED_AREA = {
  ...PRODUCT_USAGE,
  id: IDS_F4.areaArchived,
  slug: 'legacy-funnel',
  name: 'Legacy Funnel',
  archived_at: '2026-07-03T00:00:00.000Z',
  archived_by_actor_id: IDS.ownerU1,
};

function mockLookupsForF4(): void {
  vi.mocked(fetchManagedSystems).mockImplementation(async () => ({
    items: [POWER_BI, ERP, ARCHIVED_MS],
    total: 3,
  }));
  vi.mocked(fetchAnalyticsAreas).mockImplementation(async () => ({
    items: [PRODUCT_USAGE, ERP_USAGE, ARCHIVED_AREA],
    total: 3,
  }));
}

const UPDATED_AT = '2026-07-21T08:30:00.000Z';

const SSO_ROW: MilestoneDto = {
  id: IDS.sso,
  workspace_id: IDS.workspace,
  display_id: 'MLS-1021',
  primary_managed_system_id: IDS.msPowerBi,
  title: 'SSO Stabilization',
  why: 'SSO 세션 만료 후 재인증 흐름이 없습니다.',
  status: 'in_progress',
  owner_actor_id: IDS.ownerU2,
  analytics_area_id: IDS.areaProduct,
  start_date: '2026-05-10',
  target_date: '2026-06-15',
  created_by: IDS.ownerU2,
  created_at: '2026-07-21T01:00:00.000Z',
  updated_at: UPDATED_AT,
  progress: { released_done: 0, in_flight: 1, queued: 0, total: 1, percent: 0 },
};

const MILESTONES: MilestoneDto[] = [SSO_ROW];

function detailFor(row: MilestoneDto, title: string): MilestoneDetailDto {
  return { ...row, title, source_finding: null };
}

function createdRow(): MilestoneDto {
  return {
    ...SSO_ROW,
    id: IDS.created,
    display_id: 'MLS-1099',
    title: 'Launch review hardening',
    status: 'planning',
    analytics_area_id: null,
    owner_actor_id: IDS.ownerU1,
    created_by: IDS.ownerU1,
    progress: { released_done: 0, in_flight: 0, queued: 0, total: 0, percent: 0 },
  };
}

// The route forwards its detail slot to AppFrame; tests mirror AppFrame's
// host by rendering whatever the shell registers (permission-request-detail
// test pattern) so the panel content is assertable without the full frame.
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

function renderWithClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <DetailPanelHost>{ui}</DetailPanelHost>
    </QueryClientProvider>,
  );
  return { view, queryClient };
}

// The backend accepts RFC4122 v4 keys; the exact set is enforced by
// src/lib/api/__tests__/idempotency.node.test.ts.
const UUID_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function chooseOption(label: string, optionName: string): Promise<void> {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(await screen.findByRole('option', { name: optionName }));
}

async function readOptionNames(label: string): Promise<string[]> {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  const options = await screen.findAllByRole('option');
  const names = options.map((option) => option.textContent?.trim() ?? '');
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  return names;
}

async function fillCreateForm(managedSystemId: string): Promise<void> {
  await chooseOption('시스템', managedSystemId === IDS_F4.msErp ? 'ERP' : 'Power BI');
  fireEvent.change(screen.getByLabelText('제목'), {
    target: { value: 'Launch review hardening' },
  });
  fireEvent.change(screen.getByLabelText('이 마일스톤의 목적'), {
    target: { value: '출시 리뷰 전 필수 정리 항목입니다.' },
  });
  fireEvent.change(screen.getByLabelText('시작일'), { target: { value: '2026-08-01' } });
  fireEvent.change(screen.getByLabelText('목표일'), { target: { value: '2026-09-01' } });
}

beforeEach(() => {
  vi.mocked(listMilestones).mockReset();
  vi.mocked(listMilestones).mockImplementation(async () => ({ items: MILESTONES }));
  vi.mocked(fetchManagedSystems).mockReset();
  vi.mocked(fetchManagedSystems).mockImplementation(async () => ({
    items: [POWER_BI],
    total: 1,
  }));
  vi.mocked(fetchAnalyticsAreas).mockReset();
  vi.mocked(fetchAnalyticsAreas).mockImplementation(async () => ({
    items: [PRODUCT_USAGE],
    total: 1,
  }));
  vi.mocked(getMilestone).mockReset();
  vi.mocked(createMilestone).mockReset();
  vi.mocked(updateMilestone).mockReset();
  navigateMock.mockReset();
});

describe('MilestonesRoute create (#514 B2e)', () => {
  it('submits the chosen 시스템 as primary_managed_system_id, no managed_system_id, no status, with an idempotency key', async () => {
    vi.mocked(createMilestone).mockResolvedValue(createdRow());
    vi.mocked(getMilestone).mockResolvedValue(detailFor(createdRow(), 'Launch review hardening'));
    renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();
    await fillCreateForm(IDS.msPowerBi);
    fireEvent.click(screen.getByRole('button', { name: '생성' }));

    await waitFor(() => expect(vi.mocked(createMilestone)).toHaveBeenCalledTimes(1));
    const createCall = vi.mocked(createMilestone).mock.calls[0];
    if (!createCall) throw new Error('createMilestone call missing');
    const [body, idempotencyKey] = createCall;
    // Exact body — proves managed_system_id and status never ride along and
    // that the optional owner/Analytics Area fields stay off when unset.
    expect(body).toEqual({
      title: 'Launch review hardening',
      why: '출시 리뷰 전 필수 정리 항목입니다.',
      primary_managed_system_id: IDS.msPowerBi,
      start_date: '2026-08-01',
      target_date: '2026-09-01',
    });
    expect(idempotencyKey).toMatch(UUID_KEY);
  });

  it('keeps an expanded panel expanded when a successful create becomes the detail', async () => {
    vi.mocked(createMilestone).mockResolvedValue(createdRow());
    vi.mocked(getMilestone).mockResolvedValue(detailFor(createdRow(), 'Launch review hardening'));
    renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }));
    expect(screen.getByRole('button', { name: '원래 크기로' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await fillCreateForm(IDS.msPowerBi);
    fireEvent.click(screen.getByRole('button', { name: '생성' }));

    // The slot resets expansion when its registrant changes; one registrant spans create and detail.
    expect(await screen.findByRole('heading', { name: 'Launch review hardening' })).toBeVisible();
    expect(screen.queryByTestId('milestone-create-panel')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '원래 크기로' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('selects the created id via param and preserves the 시스템 scope', async () => {
    vi.mocked(createMilestone).mockResolvedValue(createdRow());
    vi.mocked(getMilestone).mockResolvedValue(detailFor(createdRow(), 'Launch review hardening'));
    renderWithClient(<MilestonesRoute managedSystem={IDS.msPowerBi} />);
    await screen.findByText('MLS-1021');

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();
    await fillCreateForm(IDS.msPowerBi);
    fireEvent.click(screen.getByRole('button', { name: '생성' }));

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          to: '/tasks',
          search: { view: 'milestones', param: IDS.created, managedSystem: IDS.msPowerBi },
        }),
      );
    });
    // The create block hands over to the detail panel for the new id.
    expect(
      await screen.findByRole('heading', { name: 'Launch review hardening' }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-create-panel')).not.toBeInTheDocument();
  });
});

describe('MilestonesRoute edit title (#514 B2e)', () => {
  it('keeps 시스템 read-only while editing and PATCHes the title only with If-Match and an idempotency key', async () => {
    vi.mocked(getMilestone)
      .mockResolvedValueOnce(detailFor(SSO_ROW, 'SSO Stabilization'))
      .mockResolvedValue(detailFor(SSO_ROW, 'SSO Stabilization v2'));
    vi.mocked(updateMilestone).mockResolvedValue({ ...SSO_ROW, title: 'SSO Stabilization v2' });
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    // Read view: the B2e-status control is the only combobox; Managed System
    // stays stored text.
    expect(screen.queryByRole('combobox', { name: '시스템' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));

    // Edit state: the title becomes an input — still no Managed System control.
    const titleInput = screen.getByRole('textbox', { name: '제목' });
    expect(screen.queryByRole('combobox', { name: '시스템' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Power BI').length).toBeGreaterThan(0);

    fireEvent.change(titleInput, { target: { value: 'SSO Stabilization v2' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1));
    const patchCall = vi.mocked(updateMilestone).mock.calls[0];
    if (!patchCall) throw new Error('updateMilestone call missing');
    const [id, body, options] = patchCall;
    expect(id).toBe(IDS.sso);
    // Title only — never primary_managed_system_id, never status.
    expect(body).toEqual({ title: 'SSO Stabilization v2' });
    expect(options.ifMatch).toBe(UPDATED_AT);
    expect(options.idempotencyKey).toMatch(UUID_KEY);

    // The stored title returns through the refetched detail read.
    expect(
      await screen.findByRole('heading', { name: 'SSO Stabilization v2' }),
    ).toBeInTheDocument();
  });

  it('refetches the milestone and shows the server title on 409 conflict.stale_write', async () => {
    vi.mocked(getMilestone)
      .mockResolvedValueOnce(detailFor(SSO_ROW, 'SSO Stabilization'))
      .mockResolvedValue(detailFor(SSO_ROW, 'Renamed on another device'));
    vi.mocked(updateMilestone).mockRejectedValue(
      new ApiError(409, {
        code: 'conflict.stale_write',
        message: 'Milestone was modified by another actor.',
      }),
    );
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'My local rename' },
    });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    // The stale write drops the typed title, refetches, and shows the server row.
    await waitFor(() => expect(vi.mocked(getMilestone)).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByRole('heading', { name: 'Renamed on another device' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '제목' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'SSO Stabilization' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'My local rename' })).not.toBeInTheDocument();
  });
});

// #514 B2e fixup — create mode must not mask selection, and dirty forms must
// confirm before the header close discards them (ui-design-system dirty-form
// rule). All other B2e create/edit behavior is covered above.
describe('MilestonesRoute fixup (#514 B2e)', () => {
  it('replaces create state with the selected record and keeps the 시스템 scope', async () => {
    vi.mocked(getMilestone).mockResolvedValue(detailFor(SSO_ROW, 'SSO Stabilization'));
    renderWithClient(<MilestonesRoute managedSystem={IDS.msPowerBi} />);
    await screen.findByText('MLS-1021');

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();

    // Selecting an existing row while create is open hands the slot over.
    fireEvent.click(screen.getByText('SSO Stabilization'));

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          to: '/tasks',
          search: { view: 'milestones', param: IDS.sso, managedSystem: IDS.msPowerBi },
        }),
      );
    });
    expect(await screen.findByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-create-panel')).not.toBeInTheDocument();
  });

  it('confirms before discarding dirty create and title-edit drafts on header close', async () => {
    // Dirty create form: decline keeps the panel and draft, confirm discards.
    renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');
    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: 'Draft to discard' } });

    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    expect(await screen.findByText('작성 중인 내용을 버릴까요?')).toBeInTheDocument();
    expect(screen.getByTestId('milestone-create-panel')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    expect(screen.getByTestId('milestone-create-panel')).toBeInTheDocument();
    expect(screen.getByLabelText('제목')).toHaveValue('Draft to discard');

    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    fireEvent.click(await screen.findByRole('button', { name: '버리기' }));
    await waitFor(() => {
      expect(screen.queryByTestId('milestone-create-panel')).not.toBeInTheDocument();
    });

    cleanup();

    // Dirty title edit: same confirm flow on the detail panel header close.
    vi.mocked(getMilestone).mockResolvedValue(detailFor(SSO_ROW, 'SSO Stabilization'));
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'Draft rename' },
    });

    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('Draft rename');

    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    fireEvent.click(await screen.findByRole('button', { name: '이동' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'SSO Stabilization' })).not.toBeInTheDocument();
    });
  });
});

// #514 B2e-status (FO ADR-0050) — the Properties Status control offers exactly
// the persisted set planning | in_progress | blocked | released and PATCH is
// free among them, so no transition here is forbidden. A change PATCHes
// { status } with If-Match (the row's updated_at) and a fresh idempotency key
// and never carries primary_managed_system_id. An error keeps the prior
// status locally; a stale write refetches and shows the server row.
describe('MilestonesRoute status (#514 B2e-status)', () => {
  const statusSelect = () => screen.getByRole('combobox', { name: '상태' });

  it('offers exactly the FO ADR-0050 set with the prototype labels', async () => {
    vi.mocked(getMilestone).mockResolvedValue(detailFor(SSO_ROW, 'SSO Stabilization'));
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    expect(await readOptionNames('상태')).toEqual(['계획 중', '진행 중', '차단', '릴리스됨']);
    expect(statusSelect()).toHaveValue('in_progress');
  });

  it('PATCHes { status } only, with If-Match and an idempotency key, and refetches the stored row', async () => {
    vi.mocked(getMilestone)
      .mockResolvedValueOnce(detailFor(SSO_ROW, 'SSO Stabilization'))
      .mockResolvedValue(detailFor({ ...SSO_ROW, status: 'released' }, 'SSO Stabilization'));
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    await chooseOption('상태', '릴리스됨');

    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1));
    const patchCall = vi.mocked(updateMilestone).mock.calls[0];
    if (!patchCall) throw new Error('status updateMilestone call missing');
    const [id, body, options] = patchCall;
    expect(id).toBe(IDS.sso);
    expect(body).toEqual({ status: 'released' });
    expect(options.ifMatch).toBe(UPDATED_AT);
    expect(options.idempotencyKey).toMatch(UUID_KEY);
    expect(body).not.toHaveProperty('primary_managed_system_id');

    await waitFor(() => expect(vi.mocked(getMilestone)).toHaveBeenCalledTimes(2));
    expect(statusSelect()).toHaveValue('released');
    expect(screen.queryByText(GENERIC_ERROR_MESSAGE)).not.toBeInTheDocument();
  });

  it('shows the error and keeps the prior status when the PATCH fails', async () => {
    vi.mocked(getMilestone).mockResolvedValue(detailFor(SSO_ROW, 'SSO Stabilization'));
    vi.mocked(updateMilestone).mockRejectedValue(
      new ApiError(500, { code: 'internal.unexpected', message: 'Status update failed.' }),
    );
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    await chooseOption('상태', '차단');

    expect(await screen.findByText(GENERIC_ERROR_MESSAGE)).toBeInTheDocument();
    // The old status is not overwritten locally: the select stays on it and
    // no refetch masks the failure.
    expect(statusSelect()).toHaveValue('in_progress');
    expect(vi.mocked(getMilestone)).toHaveBeenCalledTimes(1);
  });

  it('refetches the milestone and shows the server status on 409 conflict.stale_write', async () => {
    vi.mocked(getMilestone)
      .mockResolvedValueOnce(detailFor(SSO_ROW, 'SSO Stabilization'))
      .mockResolvedValue(detailFor({ ...SSO_ROW, status: 'released' }, 'SSO Stabilization'));
    vi.mocked(updateMilestone).mockRejectedValue(
      new ApiError(409, {
        code: 'conflict.stale_write',
        message: 'Milestone was modified by another actor.',
      }),
    );
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    await chooseOption('상태', '차단');

    await waitFor(() => expect(vi.mocked(getMilestone)).toHaveBeenCalledTimes(2));
    expect(statusSelect()).toHaveValue('released');
    // No surfaced error and no local overwrite: the server row wins.
    expect(
      screen.queryByText(errorMapper({ code: 'conflict.stale_write', message: '' }).message),
    ).not.toBeInTheDocument();
  });

  // B2e-status fixup (midreview P2) — the status stale-write refetch brings a
  // new concurrency token; an open title draft composed against the old row
  // must not silently rebase onto it (the server could no longer reject the
  // stale draft). The stale-title reconciliation (discard editor and draft)
  // runs before the refetch, like the title-409 path.
  it('discards an open title draft when the status change conflicts and the server row moved', async () => {
    const REMOTE_UPDATED_AT = '2026-07-21T09:15:00.000Z';
    vi.mocked(getMilestone)
      .mockResolvedValueOnce(detailFor(SSO_ROW, 'SSO Stabilization'))
      .mockResolvedValue(
        detailFor(
          { ...SSO_ROW, title: 'Remote title', status: 'blocked', updated_at: REMOTE_UPDATED_AT },
          'Remote title',
        ),
      );
    vi.mocked(updateMilestone).mockRejectedValue(
      new ApiError(409, {
        code: 'conflict.stale_write',
        message: 'Milestone was modified by another actor.',
      }),
    );
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    // The draft is composed against V1 while the editor is open.
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'Local draft' },
    });

    // The status PATCH carries V1 and loses the race against V2.
    await chooseOption('상태', '차단');

    // The refetched V2 row wins; the editor and its stale draft are gone, so
    // the draft can never be saved against V2's concurrency token.
    await waitFor(() => expect(vi.mocked(getMilestone)).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('heading', { name: 'Remote title' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '제목' })).not.toBeInTheDocument();
    expect(screen.queryByText('Local draft')).not.toBeInTheDocument();
    expect(statusSelect()).toHaveValue('blocked');
    // Only the status PATCH happened: the stale draft was never re-sent.
    expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1);

    // No draft remains, so the header close no longer needs confirmation.
    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    expect(screen.queryByText('변경사항이 저장되지 않았습니다')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Remote title' })).not.toBeInTheDocument();
    });
  });

  // The reconciliation is specific to the stale-write branch: a generic
  // status failure surfaces its error and leaves the open editor and draft
  // (and the dirty-close confirmation behind them) untouched.
  it('keeps an open title draft when the status change fails generically', async () => {
    vi.mocked(getMilestone).mockResolvedValue(detailFor(SSO_ROW, 'SSO Stabilization'));
    vi.mocked(updateMilestone).mockRejectedValue(
      new ApiError(500, { code: 'internal.unexpected', message: 'Status update failed.' }),
    );
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'Local draft' },
    });
    await chooseOption('상태', '차단');

    expect(await screen.findByText(GENERIC_ERROR_MESSAGE)).toBeInTheDocument();
    expect(statusSelect()).toHaveValue('in_progress');
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('Local draft');
    expect(vi.mocked(getMilestone)).toHaveBeenCalledTimes(1);
  });
});

// Astra finding 3 — an uncertain create (server committed the row but the
// response was lost) leaves the form open with an error. Retrying the same
// logical payload must reuse the Idempotency-Key so the server replays the
// stored response (docs/architecture/platform-api/api/milestones.md: a matching replay
// returns the stored response, reuse with a different body is 409) instead of
// creating a second Milestone; a changed payload rotates the key.
describe('MilestonesRoute create retry (Astra finding 3)', () => {
  function openCreateForm(): Promise<void> {
    return (async () => {
      fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
      await screen.findByTestId('milestone-create-panel');
      await fillCreateForm(IDS.msPowerBi);
    })();
  }

  it('retries a lost-response create under the same idempotency key and body', async () => {
    vi.mocked(createMilestone)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(createdRow());
    vi.mocked(getMilestone).mockResolvedValue(detailFor(createdRow(), 'Launch review hardening'));
    renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');
    await openCreateForm();

    fireEvent.click(screen.getByRole('button', { name: '생성' }));
    expect(await screen.findByText(GENERIC_ERROR_MESSAGE)).toBeInTheDocument();

    // Same logical payload, resubmitted by the user after the lost response.
    fireEvent.click(screen.getByRole('button', { name: '생성' }));

    await waitFor(() => expect(vi.mocked(createMilestone)).toHaveBeenCalledTimes(2));
    const firstCall = vi.mocked(createMilestone).mock.calls[0];
    const secondCall = vi.mocked(createMilestone).mock.calls[1];
    if (!firstCall || !secondCall) throw new Error('createMilestone calls missing');
    expect(secondCall[1]).toBe(firstCall[1]);
    expect(secondCall[1]).toMatch(UUID_KEY);
    expect(secondCall[0]).toEqual(firstCall[0]);

    // The replay resolves and hands over to the detail panel.
    expect(
      await screen.findByRole('heading', { name: 'Launch review hardening' }),
    ).toBeInTheDocument();
  });

  it('rotates the idempotency key when the resubmitted payload changes', async () => {
    vi.mocked(createMilestone)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(createdRow());
    vi.mocked(getMilestone).mockResolvedValue(detailFor(createdRow(), 'Launch review hardening'));
    renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');
    await openCreateForm();

    fireEvent.click(screen.getByRole('button', { name: '생성' }));
    expect(await screen.findByText(GENERIC_ERROR_MESSAGE)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('제목'), {
      target: { value: 'Launch review hardening v2' },
    });
    fireEvent.click(screen.getByRole('button', { name: '생성' }));

    await waitFor(() => expect(vi.mocked(createMilestone)).toHaveBeenCalledTimes(2));
    const firstCall = vi.mocked(createMilestone).mock.calls[0];
    const secondCall = vi.mocked(createMilestone).mock.calls[1];
    if (!firstCall || !secondCall) throw new Error('createMilestone calls missing');
    // A different logical creation is a new key: reuse would be 409
    // conflict.idempotency_key_reuse.
    expect(secondCall[1]).not.toBe(firstCall[1]);
    expect(secondCall[0]).not.toEqual(firstCall[0]);
  });
});

// Astra finding 4 — create options mirror the API's create checks: only
// active Managed Systems are offered (archived → 409 parent_archived), and
// only active areas of the selected system (foreign → 422 out_of_scope,
// archived → 409 parent_archived). Selecting an incompatible system clears
// the area selection. Archived entries stay in the display lookups for rows
// that reference them.
describe('MilestonesRoute create options (Astra finding 4)', () => {
  it('offers only active systems and only active areas of the selected system', async () => {
    mockLookupsForF4();
    renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();

    expect(await readOptionNames('시스템')).toEqual(['선택…', 'Power BI', 'ERP']);

    // With no system selected, no area can be valid yet.
    expect(await readOptionNames('분석 영역')).toEqual(['—']);

    await chooseOption('시스템', 'Power BI');
    expect(await readOptionNames('분석 영역')).toEqual(['—', 'Product Usage']);

    await chooseOption('시스템', 'ERP');
    expect(await readOptionNames('분석 영역')).toEqual(['—', 'ERP Usage']);
  });

  it('clears the area selection when the system changes and the area no longer belongs', async () => {
    mockLookupsForF4();
    renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();

    const areaSelect = screen.getByRole('combobox', { name: '분석 영역' });
    await chooseOption('시스템', 'Power BI');
    await chooseOption('분석 영역', 'Product Usage');
    expect(areaSelect).toHaveValue(IDS.areaProduct);

    await chooseOption('시스템', 'ERP');

    // The stale selection cannot ride along: it would be a 422 out_of_scope
    // create, and the user re-picks deliberately for the new system.
    expect(areaSelect).toHaveValue('');
  });
});

// Opus P3-2 (owner half) — the create contract accepts only an Admin or
// Developer as owner_actor_id (a User owner is 422 validation.failed with
// out_of_scope, docs/architecture/platform-api/api/milestones.md), so the Owner options
// carry eligible actors only. Display lookups keep every actor so rows and
// panels still resolve names for User-role owners.
describe('MilestonesRoute create owner options (Opus P3-2)', () => {
  it('offers only Admin/Developer owners and keeps User actors in display lookups', async () => {
    renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');

    // The existing row is owned by 박서연 (role_level 'user'): the display
    // lookup resolves her avatar initial even though she is not selectable.
    expect(screen.getByText('박')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();

    expect(await readOptionNames('담당자')).toEqual(['—', '김지원']);
  });
});

// Opus P3-3 — prevParamRef advances before the pending decision, so after
// declining the dirty-create switch the effect never fires again. Cancelling
// the create must then sync the panel with the actual URL param instead of
// leaving the stale pre-switch selection.
describe('MilestonesRoute create cancel sync (Opus P3-3)', () => {
  it('selects the URL param when the create is cancelled after a declined switch', async () => {
    vi.mocked(getMilestone).mockResolvedValue(detailFor(SSO_ROW, 'SSO Stabilization'));
    const { view, queryClient } = renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: 'Draft to keep' } });

    // External URL change (Back/Forward) while the dirty create is open: the
    // discard confirmation opens and declining keeps the draft.
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <DetailPanelHost>
          <MilestonesRoute selectedParam={IDS.sso} />
        </DetailPanelHost>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('작성 중인 내용을 버릴까요?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    expect(screen.getByTestId('milestone-create-panel')).toBeInTheDocument();

    // Giving up on the draft closes the create; the panel must now show what
    // the URL says (param=MLS-1021), not the stale empty selection.
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    fireEvent.click(await screen.findByRole('button', { name: '버리기' }));

    expect(screen.queryByTestId('milestone-create-panel')).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
  });
});

// F4 followup — the route passes the URL's Managed System scope as
// defaultManagedSystemId, and a scoped deep link can name an archived system.
// The create options list only active systems, so the select holds a hidden
// id; submitting it would be a guaranteed 409 conflict.parent_archived. The
// submit must treat a selection that is not among the offered active options
// as missing, while an active scoped default still submits untouched.
describe('MilestonesRoute create archived deep-link default (F4 followup)', () => {
  it('does not submit the archived scoped default and keeps the form open', async () => {
    mockLookupsForF4();
    vi.mocked(createMilestone).mockResolvedValue(createdRow());
    renderWithClient(<MilestonesRoute managedSystem={IDS_F4.msArchived} />);
    await screen.findByText('MLS-1021');

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();

    // Every other field is filled; the hidden archived default stays untouched.
    fireEvent.change(screen.getByLabelText('제목'), {
      target: { value: 'Launch review hardening' },
    });
    fireEvent.change(screen.getByLabelText('이 마일스톤의 목적'), {
      target: { value: '출시 리뷰 전 필수 정리 항목입니다.' },
    });
    fireEvent.change(screen.getByLabelText('시작일'), { target: { value: '2026-08-01' } });
    fireEvent.change(screen.getByLabelText('목표일'), { target: { value: '2026-09-01' } });
    fireEvent.click(screen.getByRole('button', { name: '생성' }));

    // The 409-bound body is never sent; the user must pick an active system.
    expect(vi.mocked(createMilestone)).not.toHaveBeenCalled();
    expect(screen.getByTestId('milestone-create-panel')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '생성' })).toBeEnabled();
    const systemError = screen.getByText('선택한 시스템을 사용할 수 없습니다. 다시 선택해 주세요.', { selector: 'p' });
    expect(systemError).toBeVisible();
    const systemSelect = screen.getByRole('combobox', { name: '시스템' });
    await waitFor(() => expect(systemSelect).toHaveFocus());
    expect(systemSelect).toHaveAttribute('aria-invalid', 'true');
    expect(systemSelect).toHaveAttribute('aria-describedby', systemError.getAttribute('id'));
  });

  it('still submits an active scoped default the user left untouched', async () => {
    vi.mocked(createMilestone).mockResolvedValue(createdRow());
    vi.mocked(getMilestone).mockResolvedValue(detailFor(createdRow(), 'Launch review hardening'));
    renderWithClient(<MilestonesRoute managedSystem={IDS.msPowerBi} />);
    await screen.findByText('MLS-1021');

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('제목'), {
      target: { value: 'Launch review hardening' },
    });
    fireEvent.change(screen.getByLabelText('이 마일스톤의 목적'), {
      target: { value: '출시 리뷰 전 필수 정리 항목입니다.' },
    });
    fireEvent.change(screen.getByLabelText('시작일'), { target: { value: '2026-08-01' } });
    fireEvent.change(screen.getByLabelText('목표일'), { target: { value: '2026-09-01' } });
    fireEvent.click(screen.getByRole('button', { name: '생성' }));

    await waitFor(() => expect(vi.mocked(createMilestone)).toHaveBeenCalledTimes(1));
    const createCall = vi.mocked(createMilestone).mock.calls[0];
    if (!createCall) throw new Error('createMilestone call missing');
    const [body] = createCall;
    // The preselected active scope rides as the primary system without the
    // user touching the select.
    expect(body).toEqual(expect.objectContaining({ primary_managed_system_id: IDS.msPowerBi }));
  });
});

// R2 (Astra P2-2 / Opus P2) — a successful own status change must not
// stale-stamp an open title draft. When the status PATCH started from the
// same version the draft was composed against, the draft's captured token
// advances to the returned one, so the next title save succeeds instead of
// 409-discarding the user's own work. A status PATCH sent from an externally
// newer version (a background refetch raced in) must not rebase the older
// draft onto the newest token — the draft stays bound to its own version and
// still loses the race as a 409, preserving the external title change.
describe('MilestonesRoute status-title coordination (R2)', () => {
  const statusSelect = () => screen.getByRole('combobox', { name: '상태' }) as HTMLSelectElement;
  const OWN_V2 = '2026-07-21T09:00:00.000Z';
  const EXTERNAL_V2 = '2026-07-21T09:45:00.000Z';
  const OWN_V3 = '2026-07-21T10:00:00.000Z';

  it('advances the open title draft after its own successful status change', async () => {
    vi.mocked(getMilestone)
      .mockResolvedValueOnce(detailFor(SSO_ROW, 'SSO Stabilization'))
      .mockResolvedValue(
        detailFor({ ...SSO_ROW, status: 'released', updated_at: OWN_V2 }, 'SSO Stabilization'),
      );
    vi.mocked(updateMilestone)
      .mockResolvedValueOnce({ ...SSO_ROW, status: 'released', updated_at: OWN_V2 })
      .mockResolvedValueOnce({
        ...SSO_ROW,
        status: 'released',
        updated_at: OWN_V2,
        title: 'SSO Stabilization v2',
      });
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'SSO Stabilization v2' },
    });

    // The user's own status change succeeds from the same version V1.
    await chooseOption('상태', '릴리스됨');
    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(statusSelect()).toHaveValue('released'));

    // The draft survives, and saving it must use the status response's new
    // token — not the stale V1 it was composed against.
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('SSO Stabilization v2');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(2));
    const titleCall = vi.mocked(updateMilestone).mock.calls[1];
    if (!titleCall) throw new Error('title updateMilestone call missing');
    const [, body, options] = titleCall;
    expect(body).toEqual({ title: 'SSO Stabilization v2' });
    expect(options.ifMatch).toBe(OWN_V2);
  });

  it('does not rebase a draft composed against an older version onto the newest token', async () => {
    const POST_STATUS_ROW: MilestoneDto = {
      ...SSO_ROW,
      title: 'Renamed elsewhere',
      status: 'released',
      updated_at: OWN_V3,
    };
    vi.mocked(getMilestone)
      .mockResolvedValueOnce(detailFor(SSO_ROW, 'SSO Stabilization'))
      .mockResolvedValueOnce(
        detailFor(
          { ...SSO_ROW, title: 'Renamed elsewhere', updated_at: EXTERNAL_V2 },
          'Renamed elsewhere',
        ),
      )
      .mockResolvedValue(detailFor(POST_STATUS_ROW, 'Renamed elsewhere'));
    vi.mocked(updateMilestone)
      .mockResolvedValueOnce({ ...POST_STATUS_ROW })
      .mockResolvedValue({ ...POST_STATUS_ROW, title: 'Renamed elsewhere' });
    const { queryClient } = renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'My local draft' },
    });

    // An external change lands through a background refetch while the draft
    // is open: the draft stays bound to V1 (Astra finding 2 contract).
    await queryClient.refetchQueries({ queryKey: ['milestone', IDS.sso], exact: true });
    await screen.findByRole('heading', { name: 'Renamed elsewhere' });

    // The status change the user makes now is sent from the externally newer
    // version and succeeds — but it must not lift the stale draft to V3.
    await chooseOption('상태', '릴리스됨');
    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(statusSelect()).toHaveValue('released'));

    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(2));
    const titleCall = vi.mocked(updateMilestone).mock.calls[1];
    if (!titleCall) throw new Error('title updateMilestone call missing');
    const [, , options] = titleCall;
    // V1 — the draft's own token. The server rejects it and the existing
    // 409 reconciliation shows the server title; the external change wins.
    expect(options.ifMatch).toBe(UPDATED_AT);
    expect(options.ifMatch).not.toBe(OWN_V3);
    expect(options.ifMatch).not.toBe(EXTERNAL_V2);
  });
});

// R3 (Astra P2-1) — concurrent own submissions can discard the draft: two
// same-version requests race, and whichever title request lands after a
// committed status change is 409-cleared. Serialization: a pending status
// change forbids title submission (button + handler, Enter included), a
// pending title save forbids status changes. Deferred responses prove the
// window; the same-version coordination from the earlier repair is retained
// after the pending request settles.
describe('MilestonesRoute title/status serialization (R3)', () => {
  const statusSelect = () => screen.getByRole('combobox', { name: '상태' }) as HTMLSelectElement;
  const OWN_V2 = '2026-07-21T09:00:00.000Z';

  it('blocks title submission while a status change is pending, then coordinates', async () => {
    let resolveStatus!: (value: MilestoneDto) => void;
    vi.mocked(getMilestone)
      .mockResolvedValueOnce(detailFor(SSO_ROW, 'SSO Stabilization'))
      .mockResolvedValue(
        detailFor({ ...SSO_ROW, status: 'released', updated_at: OWN_V2 }, 'SSO Stabilization'),
      );
    vi.mocked(updateMilestone)
      .mockImplementationOnce(
        () =>
          new Promise<MilestoneDto>((resolve) => {
            resolveStatus = resolve;
          }),
      )
      .mockResolvedValue({
        ...SSO_ROW,
        status: 'released',
        updated_at: OWN_V2,
        title: 'SSO Stabilization v2',
      });
    const { queryClient } = renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'SSO Stabilization v2' },
    });

    // The status change is sent and never resolves: the in-flight window.
    await chooseOption('상태', '릴리스됨');
    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1));

    // Save is disabled and the Enter-driven submit is guarded: no second
    // request can race the pending one.
    const save = screen.getByRole('button', { name: '저장' });
    expect(save).toBeDisabled();
    fireEvent.submit(save.closest('form') as HTMLFormElement);
    expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1);

    vi.mocked(listMilestones).mockRejectedValueOnce(
      new ApiError(403, { code: 'permission.denied', message: 'list denied' }),
    );
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['milestones', 'list'] });
    });
    await screen.findByText('이 마일스톤을 볼 권한이 없습니다.');
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['milestones', 'list'] });
    });
    const recoveredSave = await screen.findByRole('button', { name: '저장' });
    expect(recoveredSave).toBeDisabled();
    fireEvent.submit(recoveredSave.closest('form') as HTMLFormElement);
    expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1);

    // The status request settles; Save re-enables and the same-version
    // coordination still applies — the title goes out with the new token.
    resolveStatus({ ...SSO_ROW, status: 'released', updated_at: OWN_V2 });
    await waitFor(() => expect(statusSelect()).toHaveValue('released'));
    expect(recoveredSave).toBeEnabled();
    fireEvent.click(recoveredSave);

    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(2));
    const titleCall = vi.mocked(updateMilestone).mock.calls[1];
    if (!titleCall) throw new Error('title updateMilestone call missing');
    const [, body, options] = titleCall;
    expect(body).toEqual({ title: 'SSO Stabilization v2' });
    expect(options.ifMatch).toBe(OWN_V2);
  });

  it('blocks status changes while a title save is pending', async () => {
    let resolveTitle!: (value: MilestoneDto) => void;
    vi.mocked(getMilestone)
      .mockResolvedValueOnce(detailFor(SSO_ROW, 'SSO Stabilization'))
      .mockResolvedValue(
        detailFor(
          { ...SSO_ROW, title: 'SSO Stabilization v2', updated_at: OWN_V2 },
          'SSO Stabilization v2',
        ),
      );
    vi.mocked(updateMilestone)
      .mockImplementationOnce(
        () =>
          new Promise<MilestoneDto>((resolve) => {
            resolveTitle = resolve;
          }),
      )
      .mockResolvedValue({ ...SSO_ROW, title: 'SSO Stabilization v2', updated_at: OWN_V2 });
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'SSO Stabilization v2' },
    });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1));

    // The status select is disabled and its handler ignores the event while
    // the title save is in flight.
    expect(statusSelect()).toBeDisabled();
    fireEvent.click(statusSelect());
    expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1);

    resolveTitle({ ...SSO_ROW, title: 'SSO Stabilization v2', updated_at: OWN_V2 });
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'SSO Stabilization v2' })).toBeInTheDocument(),
    );
    expect(statusSelect()).toBeEnabled();
    await chooseOption('상태', '릴리스됨');

    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(2));
    const statusCall = vi.mocked(updateMilestone).mock.calls[1];
    if (!statusCall) throw new Error('status updateMilestone call missing');
    const [, body] = statusCall;
    expect(body).toEqual({ status: 'released' });
  });
});

// R3 (Astra P2-2) — the dirty-create guard did not cover an edited unsaved
// title: selecting another record, opening New milestone, or an external URL
// param change unmounted the editor and destroyed the draft silently. The
// route now receives title dirtiness and runs the same discard confirmation;
// declining preserves the draft and the record, confirming discards, and a
// completed save/cancel clears the guard.
describe('MilestonesRoute title-dirty guard (R3)', () => {
  const ROW_B: MilestoneDto = {
    ...SSO_ROW,
    id: IDS.rowB,
    display_id: 'MLS-1022',
    title: 'Beta milestone',
  };

  function mockTwoRecords(): void {
    vi.mocked(listMilestones).mockImplementation(async () => ({ items: [SSO_ROW, ROW_B] }));
    vi.mocked(getMilestone).mockImplementation((id) =>
      Promise.resolve(
        detailFor(
          id === IDS.sso ? SSO_ROW : ROW_B,
          id === IDS.sso ? 'SSO Stabilization' : 'Beta milestone',
        ),
      ),
    );
  }

  async function openDirtyTitleEditor(): Promise<void> {
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'SSO draft' },
    });
  }

  it('allows editing another Milestone while the discarded title save is pending', async () => {
    mockTwoRecords();
    vi.mocked(updateMilestone).mockImplementationOnce(() => new Promise(() => {}));
    await openDirtyTitleEditor();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(updateMilestone).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByText(ROW_B.title));
    fireEvent.click(await screen.findByRole('button', { name: '이동' }));
    await screen.findByRole('heading', { name: ROW_B.title });
    expect(screen.getByRole('button', { name: '제목 편집' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: '상태' })).toBeEnabled();
  });

  it('keeps a new draft after returning to a Milestone whose previous status write conflicts', async () => {
    mockTwoRecords();
    let rejectStatus!: (error: Error) => void;
    vi.mocked(updateMilestone).mockImplementationOnce(() => new Promise((_, reject) => {
      rejectStatus = reject;
    }));
    await openDirtyTitleEditor();
    await chooseOption('상태', '릴리스됨');
    await waitFor(() => expect(updateMilestone).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByText(ROW_B.title));
    fireEvent.click(await screen.findByRole('button', { name: '이동' }));
    await screen.findByRole('heading', { name: ROW_B.title });
    fireEvent.click(screen.getByText(SSO_ROW.title));
    await screen.findByRole('heading', { name: SSO_ROW.title });
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), { target: { value: 'New draft' } });

    vi.mocked(getMilestone).mockClear();
    await act(async () => rejectStatus(new ApiError(409, {
      code: 'conflict.stale_write', message: 'status version changed',
    })));
    await waitFor(() => expect(getMilestone).toHaveBeenCalledWith(IDS.sso, expect.anything()));
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('New draft');
  });

  it('confirms before another record replaces the draft; decline preserves, cancel clears the guard', async () => {
    mockTwoRecords();
    await openDirtyTitleEditor();

    fireEvent.click(screen.getByText('Beta milestone'));
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();

    // Decline keeps the record, the editor, and the draft.
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    expect(screen.getByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('SSO draft');

    // Cancelling the edit clears the dirty guard: the next switch is direct.
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    fireEvent.click(screen.getByText('Beta milestone'));
    expect(await screen.findByRole('heading', { name: 'Beta milestone' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '제목' })).not.toBeInTheDocument();
  });

  it('confirms before New milestone replaces the draft; confirming opens the create block', async () => {
    mockTwoRecords();
    await openDirtyTitleEditor();

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    expect(screen.getByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('SSO draft');

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    fireEvent.click(await screen.findByRole('button', { name: '이동' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();
    // The detail editor is replaced by a fresh create form: the discarded
    // draft is not inherited (the create form owns its own empty Title).
    expect(screen.queryByRole('heading', { name: 'SSO Stabilization' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('');
  });

  it('confirms before a URL param change replaces the draft; declining preserves it', async () => {
    mockTwoRecords();
    const { view, queryClient } = renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'SSO draft' },
    });

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <DetailPanelHost>
          <MilestonesRoute selectedParam={IDS.rowB} />
        </DetailPanelHost>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    expect(screen.getByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('SSO draft');
  });

  it('needs no confirmation for a record switch after a successful title save', async () => {
    mockTwoRecords();
    vi.mocked(updateMilestone).mockResolvedValue({
      ...SSO_ROW,
      title: 'SSO Stabilization v2',
    });
    await openDirtyTitleEditor();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1));
    await screen.findByRole('heading', { name: 'SSO Stabilization' });

    fireEvent.click(screen.getByText('Beta milestone'));
    expect(await screen.findByRole('heading', { name: 'Beta milestone' })).toBeInTheDocument();
    expect(screen.queryByText('변경사항이 저장되지 않았습니다')).not.toBeInTheDocument();
  });

  // R3 followup (midreview P2) — re-selecting the row that is already shown
  // must be a no-op BEFORE the discard confirmation: confirming it cleared
  // the route's derived dirty flag while the editor still held the draft, so
  // the next B/New switch silently discarded the visible unsaved title.
  // Re-selecting the prior row while the create block is open is exempt: it
  // intentionally exits create and stays guarded.
  it('treats same-record selection as a no-op and keeps B/New protected', async () => {
    mockTwoRecords();
    await openDirtyTitleEditor();

    // The selected row's own title text also renders as the panel heading;
    // the list row is the first match (list renders before the panel).
    fireEvent.click(screen.getAllByText('SSO Stabilization')[0] as HTMLElement);
    expect(screen.queryByText('변경사항이 저장되지 않았습니다')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('SSO draft');

    // B is still protected, and confirming it discards the draft.
    fireEvent.click(screen.getByText('Beta milestone'));
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '이동' }));
    expect(await screen.findByRole('heading', { name: 'Beta milestone' })).toBeInTheDocument();

    // A fresh draft on B: New milestone is still protected as well.
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'B draft' },
    });
    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('B draft');
  });

  // R3 followup (midreview P3) — a declined URL-driven switch restores the
  // URL to the retained selection through the existing navigate mechanism
  // (view and Managed System scope preserved), reconciles the previous-param
  // ref so the restoration does not open a second dialog, and keeps the
  // draft intact. The prior report's claim that save/cancel alone resolves
  // the mismatch was wrong; the URL is restored here instead.
  it('restores the URL to the retained selection when a URL switch is declined', async () => {
    mockTwoRecords();
    const { view, queryClient } = renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
      target: { value: 'SSO draft' },
    });

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <DetailPanelHost>
          <MilestonesRoute selectedParam={IDS.rowB} />
        </DetailPanelHost>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));

    // The URL is restored to the retained record, not left at B.
    expect(navigateMock).toHaveBeenLastCalledWith({
      to: '/tasks',
      search: { view: 'milestones', param: IDS.sso },
    });

    // The completed restoration rerenders param A: no second dialog, and the
    // draft survives.
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <DetailPanelHost>
          <MilestonesRoute selectedParam={IDS.sso} />
        </DetailPanelHost>
      </QueryClientProvider>,
    );
    expect(screen.queryByText('변경사항이 저장되지 않았습니다')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('SSO draft');
  });
});

// R5 (Astra P2-1) — a delayed create response owned the UI unconditionally:
// the still-enabled fields invited edits that success would silently drop,
// and a cancelled form's hook-level success still fired the route callback,
// closing a newer create session and selecting the abandoned record. Create
// controls lock while pending, and a dismissed/superseded session's
// completion is ignored (invalidation semantics aside, no stale UI
// ownership); same-payload uncertain-retry idempotency is unchanged.
describe('MilestonesRoute create session (R5)', () => {
  it.each(['click', 'shortcut'])('disables the create controls while a %s submission is pending', async method => {
    let resolveCreate!: (value: MilestoneDto) => void;
    vi.mocked(createMilestone).mockImplementationOnce(
      () =>
        new Promise<MilestoneDto>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');

    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveFocus();
    await fillCreateForm(IDS.msPowerBi);
    if (method === 'shortcut') {
      fireEvent.keyDown(screen.getByLabelText('이 마일스톤의 목적'), { key: 'Enter', ctrlKey: true });
    } else fireEvent.click(screen.getByRole('button', { name: '생성' }));
    await waitFor(() => expect(vi.mocked(createMilestone)).toHaveBeenCalledTimes(1));

    for (const label of [
      '제목',
      '이 마일스톤의 목적',
      '시스템',
      '분석 영역',
      '담당자',
      '시작일',
      '목표일',
    ]) {
      expect(screen.getByLabelText(label)).toBeDisabled();
    }
    // Cancel stays available: dismissal is a UI decision, not a server one.
    expect(screen.getByRole('button', { name: '취소' })).toBeEnabled();

    resolveCreate(createdRow());
  });

  it('ignores a dismissed session completion so it cannot close a newer create or select the old record', async () => {
    let resolveCreate!: (value: MilestoneDto) => void;
    vi.mocked(createMilestone).mockImplementationOnce(
      () =>
        new Promise<MilestoneDto>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    vi.mocked(getMilestone).mockResolvedValue(detailFor(createdRow(), 'Launch review hardening'));
    const { queryClient } = renderWithClient(<MilestonesRoute />);
    await screen.findByText('MLS-1021');

    // Session A: fill and submit; the response stays pending.
    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();
    await fillCreateForm(IDS.msPowerBi);
    fireEvent.click(screen.getByRole('button', { name: '생성' }));
    await waitFor(() => expect(vi.mocked(createMilestone)).toHaveBeenCalledTimes(1));

    // Dismiss A (the Cancel action is an explicit UI decision), then open B.
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    fireEvent.click(await screen.findByRole('button', { name: '버리기' }));
    await waitFor(() =>
      expect(screen.queryByTestId('milestone-create-panel')).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
    expect(await screen.findByTestId('milestone-create-panel')).toBeInTheDocument();

    // A completes: flush the resolution through React and require ACTUAL
    // completion — the mutation must reach 'success' in the client's cache,
    // not merely pass a couple of microtask ticks (which previously masked
    // whether hook-level callbacks still fire after unmount).
    await act(async () => {
      resolveCreate(createdRow());
    });
    await waitFor(() => {
      const statuses = queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state.status);
      expect(statuses).toContain('success');
    });

    // The stale session must neither close B nor select the abandoned row.
    expect(screen.getByTestId('milestone-create-panel')).toBeInTheDocument();
    expect(vi.mocked(navigateMock)).not.toHaveBeenCalledWith(
      expect.objectContaining({
        to: '/tasks',
        search: expect.objectContaining({ param: IDS.created }),
      }),
    );
    expect(
      screen.queryByRole('heading', { name: 'Launch review hardening' }),
    ).not.toBeInTheDocument();
  });
});

// R6 (Astra P2) — the top-level `listQuery.isLoading` return replaced the
// whole shell (list AND detail slot) whenever an uncached status tab entered
// loading: a New milestone draft or an open title editor was destroyed
// without confirmation. Loading/denied/error presentation now lives in the
// list slot, so the shell and the detail panel keep their lifetime across
// tab refetches and drafts survive — including when the tab refetch itself
// is denied (retained rows stay hidden).
describe('MilestonesRoute tab switch draft preservation (R6)', () => {
  const PLANNING_ROW: MilestoneDto = {
    ...SSO_ROW,
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1023',
    display_id: 'MLS-1023',
    title: 'Planning Milestone',
    status: 'planning',
  };

  let resolveTab!: (value: { items: MilestoneDto[] }) => void;
  let rejectTab!: (reason: unknown) => void;

  function mockDeferredTab(tabResponse: 'success' | 'denied'): void {
    vi.mocked(listMilestones)
      .mockResolvedValueOnce({ items: MILESTONES }) // list 'all'
      .mockResolvedValueOnce({ items: MILESTONES }) // counts
      .mockImplementationOnce(
        () =>
          new Promise<{ items: MilestoneDto[] }>((resolve, reject) => {
            resolveTab = resolve;
            rejectTab = reject;
          }),
      );
    if (tabResponse === 'denied') {
      // The deferred promise rejects once the test triggers it.
      void Promise.resolve().then(() => {
        /* rejection is driven by rejectTab below */
      });
    }
  }

  async function openDirtyDraft(viaCreate: boolean): Promise<void> {
    if (viaCreate) {
      fireEvent.click(screen.getByRole('button', { name: '마일스톤 생성' }));
      await screen.findByTestId('milestone-create-panel');
      fireEvent.change(screen.getByLabelText('제목'), {
        target: { value: 'Draft while switching' },
      });
    } else {
      await screen.findByRole('heading', { name: 'SSO Stabilization' });
      fireEvent.click(screen.getByRole('button', { name: '제목 편집' }));
      fireEvent.change(screen.getByRole('textbox', { name: '제목' }), {
        target: { value: 'SSO draft' },
      });
    }
  }

  function expectDraftIntact(viaCreate: boolean): void {
    if (viaCreate) {
      expect(screen.getByTestId('milestone-create-panel')).toBeInTheDocument();
      expect(screen.getByLabelText('제목')).toHaveValue('Draft while switching');
    } else {
      expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('SSO draft');
    }
  }

  it.each([403, 500] as const)('keeps the selected title draft when list %i arrives before empty counts', async (status) => {
    let resolveCounts!: (value: { items: MilestoneDto[] }) => void;
    vi.mocked(listMilestones)
      .mockResolvedValueOnce({ items: MILESTONES })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveCounts = resolve; }))
      .mockRejectedValueOnce(new ApiError(status, {
        code: status === 403 ? 'permission.denied' : 'internal.unexpected', message: 'list failed',
      }));
    vi.mocked(getMilestone).mockResolvedValue(detailFor(SSO_ROW, SSO_ROW.title));
    const { queryClient } = renderWithClient(
      <MilestonesRoute selectedParam={IDS.sso} managedSystem={IDS.msPowerBi} />,
    );
    const permissionKey = ['permission-check', 'finding.manage', IDS.msPowerBi];
    queryClient.setQueryData(permissionKey, {
      state: 'blocked_non_requestable', decision: { allow: false },
    });
    await openDirtyDraft(false);
    await userEvent.click(await screen.findByRole('tab', { name: /^계획 중/ }));
    await screen.findByText(status === 403
      ? '마일스톤 목록을 볼 권한이 없습니다.'
      : '마일스톤 목록을 불러오지 못했습니다');
    await act(async () => resolveCounts({ items: [] }));
    await waitFor(() => expect(queryClient.getQueryCache().find({ queryKey: permissionKey })?.isActive()).toBe(true));
    await screen.findByText('마일스톤 목록을 볼 권한이 없습니다.');
    expect(screen.queryByTestId('milestone-detail-scroll')).not.toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();

    const detailDenied = new ApiError(403, { code: 'permission.denied', message: 'detail denied' });
    vi.mocked(getMilestone).mockRejectedValueOnce(detailDenied);
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['milestone', IDS.sso] });
    });
    expect(queryClient.getQueryState(['milestone', IDS.sso])?.error).toBe(detailDenied);
    await screen.findByText('이 마일스톤을 볼 권한이 없습니다.');
    expect(navigateMock).not.toHaveBeenCalled();

    const refreshed = { ...SSO_ROW, updated_at: '2026-07-22T08:30:00.000Z' };
    vi.mocked(getMilestone).mockResolvedValue(detailFor(refreshed, refreshed.title));
    vi.mocked(listMilestones).mockResolvedValue({ items: [refreshed] });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['milestones'] });
    });
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['milestone', IDS.sso] });
    });
    expect(await screen.findByRole('textbox', { name: '제목' })).toHaveValue('SSO draft');
    vi.mocked(updateMilestone).mockResolvedValue({ ...refreshed, title: 'SSO draft' });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(updateMilestone).toHaveBeenCalledWith(
      IDS.sso, { title: 'SSO draft' }, expect.objectContaining({ ifMatch: UPDATED_AT }),
    ));
  });

  it.each([
    { label: 'create form', viaCreate: true },
    { label: 'title editor', viaCreate: false },
  ])(
    'keeps the $label draft while an uncached tab loads and after it resolves',
    async ({ viaCreate }) => {
      const user = userEvent.setup();
      mockDeferredTab('success');
      vi.mocked(getMilestone).mockResolvedValue(detailFor(SSO_ROW, 'SSO Stabilization'));
      if (viaCreate) {
        renderWithClient(<MilestonesRoute />);
        await screen.findByText('MLS-1021');
      } else {
        renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
        await screen.findByRole('heading', { name: 'SSO Stabilization' });
      }
      await openDirtyDraft(viaCreate);

      // Tabs need a real user click (user-event), not fireEvent.
      await user.click(screen.getByRole('tab', { name: /^계획 중/ }));

      // During the tab refetch the shell and the draft are intact.
      expect(await screen.findByText('마일스톤 불러오는 중…')).toBeInTheDocument();
      expectDraftIntact(viaCreate);

      resolveTab({ items: [PLANNING_ROW] });
      expect(await screen.findByText('Planning Milestone')).toBeInTheDocument();
      expectDraftIntact(viaCreate);
    },
  );

  it('closes a clean selected Milestone and clears its URL key on a list 403', async () => {
    mockDeferredTab('denied');
    vi.mocked(getMilestone).mockResolvedValue(detailFor(SSO_ROW, SSO_ROW.title));
    renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
    const heading = await screen.findByRole('heading', { name: SSO_ROW.title });
    await userEvent.click(await screen.findByRole('tab', { name: /^계획 중/ }));
    await screen.findByText('마일스톤 불러오는 중…');
    rejectTab(new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }));
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith({
      to: '/tasks', search: { view: 'milestones' },
    }));
    expect(heading).not.toBeInTheDocument();
  });

  it.each([
    { label: 'create form', viaCreate: true },
    { label: 'title editor', viaCreate: false },
  ])('keeps the $label draft when an uncached tab refetch is denied', async ({ viaCreate }) => {
    const user = userEvent.setup();
    mockDeferredTab('denied');
    vi.mocked(getMilestone).mockResolvedValue(detailFor(SSO_ROW, 'SSO Stabilization'));
    if (viaCreate) {
      renderWithClient(<MilestonesRoute />);
      await screen.findByText('MLS-1021');
    } else {
      renderWithClient(<MilestonesRoute selectedParam={IDS.sso} />);
      await screen.findByRole('heading', { name: 'SSO Stabilization' });
    }
    await openDirtyDraft(viaCreate);

    await user.click(screen.getByRole('tab', { name: /^계획 중/ }));
    await screen.findByText('마일스톤 불러오는 중…');
    expectDraftIntact(viaCreate);

    rejectTab(new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }));

    // The denial presents in the list slot; retained rows stay hidden while
    // the shell (and the draft) survive.
    // #564: the panel shows domain-safe copy, not the raw server message.
    expect(
      await screen.findByText(
        '마일스톤 목록을 볼 권한이 없습니다.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /SSO Stabilization/ })).not.toBeInTheDocument();
    if (viaCreate) {
      expectDraftIntact(true);
    } else {
      expect(screen.queryByRole('heading', { name: SSO_ROW.title })).not.toBeInTheDocument();
      expect(screen.queryByTestId('milestone-detail-scroll')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '링크 복사' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();
      expect(screen.getByText('이 마일스톤을 볼 권한이 없습니다.')).toBeInTheDocument();
      expect(titleMock).toHaveBeenLastCalledWith(null);
      expect(navigateMock).not.toHaveBeenCalled();
    }
  });
});
