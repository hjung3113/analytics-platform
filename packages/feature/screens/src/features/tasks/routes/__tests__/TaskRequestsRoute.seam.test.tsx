import { ApiError } from '../../../../lib/api/types';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import type { HostSearch } from '../../../../lib/host/search';
import { taskRequestPage } from '../../../../test/task-request-pages';
import type { TaskRequestDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskRequestsScreen } from '../TaskRequestsScreen';
import type { TaskRequestPanelParts } from '../task-requests/TaskRequestPanelParts';

// TaskRequestsScreen under a bare HostSeamProvider, with no router mocked or mounted: the bridge's situation (#763 q2).
const api = vi.hoisted(() => ({ fetchTaskRequests: vi.fn(), getTaskRequest: vi.fn() }));

vi.mock('../../../../lib/api/task-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/task-requests')>()),
  fetchTaskRequests: api.fetchTaskRequests,
  getTaskRequest: api.getTaskRequest,
}));
vi.mock('../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/me')>()),
  useMeBridge: () => ({ data: { actor: { id: 'actor', role_level: 'admin' } } }),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: vi.fn(async () => ({ items: [] })),
}));
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [] }),
}));
vi.mock('../task-requests/TaskRequestPanelParts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../task-requests/TaskRequestPanelParts')>();
  const TaskRequestPanelBody = ({
    item,
    onDecisionComplete,
    recentlyApproved,
    onNextRequest,
  }: {
    item: TaskRequestDto;
    onDecisionComplete?: (item: TaskRequestDto) => void;
    recentlyApproved?: boolean;
    onNextRequest?: () => void;
  }) => (
    <div>
      <output data-testid="selected-request-status">{item.status}</output>
      <button type="button" onClick={() => onDecisionComplete?.({ ...item, status: 'approved' })}>
        Approve selected
      </button>
      {recentlyApproved && (
        <button type="button" onClick={onNextRequest}>
          다음 요청
        </button>
      )}
    </div>
  );
  return {
    ...actual,
    TaskRequestPanelBody,
    // The real builder names its own Body, so the stub is swapped in on the parts it returns.
    buildTaskRequestPanelParts: (
      props: Parameters<typeof actual.buildTaskRequestPanelParts>[0],
    ) => ({
      ...actual.buildTaskRequestPanelParts(props),
      body: <TaskRequestPanelBody key={props.item.id} {...props} />,
    }),
  };
});

const MS = '30000000-0000-0000-0000-000000000003';
const TEAM = '20000000-0000-0000-0000-000000000002';
const first: TaskRequestDto = {
  id: 'a1',
  workspace_id: 'workspace',
  display_id: 'REQ-A',
  source_type: 'finding',
  source_id: 'finding',
  primary_managed_system_id: MS,
  evidence_summary: 'Evidence',
  requested_outcome: 'Request A',
  requester_actor_id: 'actor',
  status: 'pending_review',
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
};
const second = { ...first, id: 'b1', display_id: 'REQ-B', requested_outcome: 'Request B' };

type Recorded = { href: string; record: Record<string, string>; options?: { replace?: boolean } };
const navigated: Recorded[] = [];
let parts: TaskRequestPanelParts | null = null;
let absoluteHref: HostSeam['absoluteHref'];

const record = (href: string) =>
  Object.fromEntries(new URL(href, 'http://platform.local').searchParams);

function renderDetail(next: TaskRequestPanelParts) {
  parts = next;
  return (
    <section data-testid="detail">
      <div>{next.title}</div>
      <div>{next.headerActions}</div>
      <div>{next.body}</div>
    </section>
  );
}

function Harness({ search, autoSelect = true }: { search: HostSearch; autoSelect?: boolean }) {
  const seam: HostSeam = {
    canLink: () => true,
    Link: ({ to, children }) => <a href={to}>{children}</a>,
    notifyError: vi.fn(),
    notifySuccess: vi.fn(),
    useNavigate: () => (href, options) => {
      navigated.push({ href, record: record(href), ...(options ? { options } : {}) });
    },
    useSearch: () => search,
    useTitle: () => {},
    ...(absoluteHref !== undefined ? { absoluteHref } : {}),
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <HostSeamProvider value={seam}>
        <TaskRequestsScreen autoSelect={autoSelect} renderDetail={renderDetail} />
      </HostSeamProvider>
    </QueryClientProvider>
  );
}

const BASE = { view: 'requests', managedSystem: MS };

beforeEach(() => {
  navigated.length = 0;
  parts = null;
  absoluteHref = undefined;
  api.fetchTaskRequests.mockReset();
  api.getTaskRequest.mockReset();
  api.fetchTaskRequests.mockImplementation(async (query) =>
    taskRequestPage([first, second], query),
  );
  api.getTaskRequest.mockImplementation(async (id: string) => (id === 'a1' ? first : second));
});

describe('TaskRequestsScreen over a bare host seam', () => {
  it('pushes the reviewer pick with managedSystem only, dropping param and the other reviewer key', async () => {
    render(<Harness search={{ ...BASE, param: 'a1', reviewerTeam: TEAM }} />);
    fireEvent.click(await screen.findByRole('combobox', { name: '검토자 필터' }));
    fireEvent.click(await screen.findByRole('option', { name: '내 검토 요청' }));
    expect(navigated).toHaveLength(1);
    expect(navigated[0]?.record).toEqual({ view: 'requests', managedSystem: MS, reviewer: 'me' });
    expect(navigated[0]?.options).toBeUndefined();
  });

  it('pushes a row click with param, and replaces without param when the host closes the panel', async () => {
    render(<Harness search={BASE} autoSelect={false} />);
    fireEvent.click(await screen.findByRole('button', { name: /REQ-B/ }));
    expect(navigated.at(-1)?.record).toEqual({ ...BASE, param: 'b1' });
    expect(navigated.at(-1)?.options).toBeUndefined();

    navigated.length = 0;
    render(<Harness search={{ ...BASE, param: 'a1' }} autoSelect={false} />);
    await screen.findAllByTestId('detail');
    parts?.requestClose();
    expect(navigated.at(-1)?.record).toEqual(BASE);
  });

  it('keeps the approved request selected through refresh, then advances on the next-request action', async () => {
    render(<Harness search={{ ...BASE, param: 'a1' }} autoSelect={false} />);
    const approved = { ...first, status: 'approved' as const };
    api.fetchTaskRequests.mockImplementation(async (query) => taskRequestPage([approved, second], query));
    api.getTaskRequest.mockImplementation(async (id: string) => (id === 'a1' ? approved : second));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve selected' }));
    await waitFor(() => expect(screen.getByTestId('selected-request-status')).toHaveTextContent('approved'));
    expect(navigated).toEqual([]);
    expect(api.fetchTaskRequests).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '다음 요청' }));
    await waitFor(() => expect(navigated.length).toBeGreaterThan(0));
    expect(navigated.at(-1)?.record).toEqual({ ...BASE, param: 'b1' });
    expect(navigated.at(-1)?.options).toBeUndefined();
  });

  it('selects the first row without a navigate only when autoSelect is on', async () => {
    const off = render(<Harness search={BASE} autoSelect={false} />);
    await screen.findByRole('button', { name: /REQ-A/ });
    await waitFor(() => expect(api.fetchTaskRequests).toHaveBeenCalled());
    expect(parts).toBeNull();
    expect(navigated).toEqual([]);
    off.rerender(<Harness search={{ ...BASE, param: 'b1' }} autoSelect={false} />);
    await screen.findByTestId('detail');
    expect(parts?.displayId).toBe('REQ-B');
    off.unmount();

    render(<Harness search={BASE} />);
    await screen.findByTestId('detail');
    expect(parts?.displayId).toBe('REQ-A');
    expect(navigated).toEqual([]);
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
      const platformUrl = 'https://platform.test/operations/task-requests?focus=a1';
      const spy = vi.fn((_to: string) => platformUrl);
      absoluteHref = spy;
      const { unmount } = render(<Harness search={{ ...BASE, param: 'a1' }} autoSelect={false} />);
      await user.click(await screen.findByRole('button', { name: '링크 복사' }));
      expect(record(spy.mock.calls[0]?.[0] ?? '')).toEqual({ view: 'requests', param: 'a1' });
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(platformUrl));
      unmount();

      absoluteHref = () => null;
      render(<Harness search={{ ...BASE, param: 'a1' }} autoSelect={false} />);
      await screen.findByTestId('detail');
      expect(screen.queryByRole('button', { name: '링크 복사' })).not.toBeInTheDocument();
    } finally {
      // eslint-disable-next-line no-restricted-syntax -- removing the shadow restores the real descriptor
      delete (navigator as { clipboard?: unknown }).clipboard;
      // eslint-disable-next-line no-restricted-syntax -- same, for the secure-context shim
      delete (window as { isSecureContext?: unknown }).isSecureContext;
      if (original) Object.defineProperty(navigator, 'clipboard', original);
    }
  });

  it('shows only the denial card without toolbar, tabs, or reviewer filter on 403', async () => {
    api.fetchTaskRequests.mockRejectedValue(
      new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
    );
    render(<Harness search={BASE} />);
    const reason = await screen.findByText(PERMISSION_BLOCKED_REASONS.taskRequestQueue);
    expect(reason.closest('[data-state="denied"]')).toBeInTheDocument();
    expect(document.querySelector('[data-list-toolbar]')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.queryByRole('combobox', { name: '검토자 필터' })).not.toBeInTheDocument();
  });

  it('keeps the toolbar and tabs on a 500 list error', async () => {
    api.fetchTaskRequests.mockRejectedValue(
      new ApiError(500, { code: 'internal.unexpected', message: 'server failed' }),
    );
    render(<Harness search={BASE} />);
    expect(await screen.findByText('Task 요청 목록을 불러오지 못했습니다')).toBeInTheDocument();
    expect(document.querySelector('[data-list-toolbar]')).toBeInTheDocument();
    expect(screen.getAllByRole('tab').length).toBeGreaterThan(0);
  });

  it.each(['list control', 'outside control'])('handles focus on a %s when a list read becomes denied', async (target) => {
    render(<><button type="button">Outside queue</button><Harness search={BASE} autoSelect={false} /></>);
    await screen.findByRole('button', { name: /REQ-A/ });
    const tab = screen.getByRole('tab', { name: /^전체/ });
    const outside = screen.getByRole('button', { name: 'Outside queue' });
    const filter = screen.getByRole('combobox', { name: '검토자 필터' });
    const focused = target === 'list control' ? filter : outside;
    focused.focus();
    expect(focused).toHaveFocus();
    api.fetchTaskRequests.mockRejectedValue(
      new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
    );
    fireEvent.mouseDown(tab, { button: 0, ctrlKey: false });
    await screen.findByText(PERMISSION_BLOCKED_REASONS.taskRequestQueue);
    expect(filter).not.toBeInTheDocument();
    const destination = target === 'list control'
      ? screen.getByRole('heading', { name: 'Task 요청 목록' }).closest('[data-state="denied"]')?.parentElement
      : outside;
    expect(destination).toHaveFocus();
  });

  it('preserves existing focus on a first-entry list denial', async () => {
    render(<button type="button">Outside queue</button>);
    const outside = screen.getByRole('button', { name: 'Outside queue' });
    outside.focus();
    api.fetchTaskRequests.mockRejectedValue(
      new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
    );
    render(<Harness search={BASE} />);
    await screen.findByText(PERMISSION_BLOCKED_REASONS.taskRequestQueue);
    expect(outside).toHaveFocus();
  });

  it('holds isInList while the decision dialog is open after the row leaves the pending_review list', async () => {
    let lastIsInList: boolean | undefined;
    let notifyDialogOpen: ((open: boolean) => void) | undefined;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seam: HostSeam = {
      canLink: () => true,
      Link: ({ to, children }) => <a href={to}>{children}</a>,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
      useNavigate: () => () => {},
      useSearch: () => ({ ...BASE, param: 'a1' }),
      useTitle: () => {},
    };
    render(
      <QueryClientProvider client={queryClient}>
        <HostSeamProvider value={seam}>
          <TaskRequestsScreen
            autoSelect={false}
            queueLabel="Task 요청 목록"
            renderDetail={(next, list) => {
              lastIsInList = list.isInList;
              notifyDialogOpen = (next.body as React.ReactElement<{ onDecisionDialogOpenChange?: (open: boolean) => void }>).props.onDecisionDialogOpenChange;
              return <section data-testid="detail">{next.body}</section>;
            }}
          />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    await screen.findByTestId('selected-request-status');
    await waitFor(() => expect(lastIsInList).toBe(true));

    // Open decision dialog, then refetch drops a1 from pending_review and returns approved detail.
    await waitFor(() => expect(notifyDialogOpen).toBeTypeOf('function'));
    notifyDialogOpen?.(true);
    const decidedFirst: TaskRequestDto = { ...first, status: 'approved' };
    api.fetchTaskRequests.mockImplementation(async (query) => taskRequestPage([second], query));
    api.getTaskRequest.mockResolvedValue(decidedFirst);
    await queryClient.invalidateQueries({ queryKey: ['task-requests'] });
    await queryClient.invalidateQueries({ queryKey: ['task-request'] });

    await waitFor(() =>
      expect(screen.getByTestId('selected-request-status')).toHaveTextContent('approved'),
    );
    // Drawer must not auto-close (isInList stays undefined, not false) while dialog is open.
    expect(lastIsInList).toBeUndefined();

    // Once the decision dialog closes, settled exclusion reports isInList = false.
    notifyDialogOpen?.(false);
    await waitFor(() => expect(lastIsInList).toBe(false));
  });
});
