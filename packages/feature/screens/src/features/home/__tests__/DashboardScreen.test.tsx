// D1–D3 — the bridge-safe dashboard body and its refresh. fetch is mocked directly (house style) with the bridge's `/api/features` base path.

import { configureApiClient } from '../../../lib/api/client';
import { ME_QUERY_KEY } from '../../../lib/api/me';
import { COVERAGE_METRIC_IDS } from '../../../lib/copy/coverage';
import { HOME_COPY, HOME_QUEUE_COPY } from '../../../lib/copy/home';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import { type HostLinkProps, type HostSeam, HostSeamProvider } from '../../../lib/host/host-seam';
import { dashboardSummarySchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardScreen, HOME_COVERAGE_HREF, refreshDashboard } from '../DashboardScreen';

const summary = dashboardSummarySchema.parse({
  computed_at: '2026-10-24T00:00:00.000Z',
  kpis: { open_voc: 1 },
  action_queues: [
    {
      id: 'actionable-finding-no-execution',
      severity: 'warn',
      count: 2,
      next_action: { label: 'Request', route: '/findings', intent: 'request' },
      secondary_action: null,
    },
    {
      id: 'unassigned-voc',
      severity: 'urgent',
      count: 0,
      next_action: { label: 'Review', route: '/vocs?view=triage', intent: 'review' },
      secondary_action: null,
    },
  ],
  coverage: [{ id: COVERAGE_METRIC_IDS[0], value: 1, total: 4, percent: 25, status: 'bad' }],
  by_managed_system: [],
});
const me = {
  actor: {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
    external_id: 'e1',
    email: 'a@b.c',
    display_name: '지원',
    role_level: 'developer',
  },
  workspace_id: 'ws',
};
const MS_UUID = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function installFetch(overrides: Record<string, unknown> = {}) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://x').pathname;
    const body: Record<string, unknown> = {
      '/api/features/me': me,
      '/api/features/dashboard/summary': summary,
      '/api/features/tasks': { items: [], page: { has_more: false } },
      '/api/features/task-requests': { items: [], page: { has_more: false } },
      '/api/features/permission-requests/mine': { requests: [] },
      '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
      ...overrides,
    };
    return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
  }) as typeof fetch;
}

function mount(canLink: HostSeam['canLink'] = () => true, managedSystemId?: string) {
  const seam = {
    canLink,
    Link: ({ to, children, className }: HostLinkProps) =>
      canLink(to) ? (
        <a href={to} className={className}>
          {children}
        </a>
      ) : (
        <span className={className}>{children}</span>
      ),
    notifyError: vi.fn(),
    notifySuccess: vi.fn(),
  } satisfies HostSeam;
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <HostSeamProvider value={seam}>
        <DashboardScreen {...(managedSystemId !== undefined ? { managedSystemId } : {})} />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
}

const originalFetch = globalThis.fetch;
beforeEach(() => {
  configureApiClient({ basePath: '/api/features' });
  installFetch();
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('DashboardScreen', () => {
  it('D1 renders the queue, work, coverage and open-request sections without the standalone head, tabs or recovery queue', async () => {
    mount();
    expect(await screen.findByTestId('home-action-queues')).toBeTruthy();
    expect(await screen.findByTestId('home-coverage')).toBeTruthy();
    expect(screen.getByTestId('home-my-work')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '내게 배정됨' })).toBeTruthy();
    expect(screen.getByTestId('home-queue-actionable-finding-no-execution')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('button', { name: HOME_COPY.refresh })).toBeNull();
    expect(screen.queryByRole('link', { name: HOME_COPY.newVoc })).toBeNull();
    expect(screen.queryByTestId('recovery-queue')).toBeNull();
  });

  it('D3 renders operator links through the seam: linked where canLink, plain text where not', async () => {
    installFetch({
      '/api/features/tasks': {
        items: [{ id: 't1', display_id: 'T-1', title: '복구', status: 'in_progress' }],
        page: { has_more: false },
      },
    });
    const view = mount(
      (to) => !to.startsWith('/findings') && !to.startsWith('/tasks') && to !== HOME_COVERAGE_HREF,
    );
    const queue = await screen.findByTestId('home-queue-actionable-finding-no-execution');
    expect(within(queue).queryByRole('link')).toBeNull();
    // UX-3: an inert row or heading action carries no arrow.
    const row = await screen.findByText(/T-1/);
    expect(row.closest('[class*="min-h-row-default"]')?.querySelector('svg')).toBeNull();
    expect(screen.getByText(HOME_COPY.viewCoverage).querySelector('svg')).toBeNull();
    // F3: an unavailable destination is inert text, not a primary-button-shaped span with hover.
    expect(queue.querySelector('[class*="bg-accent-primary"], [class*="hover:"]')).toBeNull();
    expect(
      within(queue).getByText(HOME_QUEUE_COPY['actionable-finding-no-execution'].primaryAction),
    ).toBeTruthy();
    expect(
      within(await screen.findByTestId('home-zero-queues'))
        .getByRole('link')
        .getAttribute('href'),
    ).toBe('/vocs?view=triage');
    view.unmount();
    mount();
    const linked = await screen.findByTestId('home-queue-actionable-finding-no-execution');
    expect(
      within(linked)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toContain('/findings');
  });
});

describe('DashboardScreen assigned work (#2052 FEA-25)', () => {
  it('requests only open tasks for the signed-in assignee', async () => {
    mount();
    await waitFor(() => {
      const taskCall = vi.mocked(globalThis.fetch).mock.calls.find(([input]) =>
        new URL(String(input), 'http://x').pathname === '/api/features/tasks',
      );
      expect(taskCall).toBeDefined();
      const params = new URL(String(taskCall?.[0]), 'http://x').searchParams;
      expect(params.get('status_group')).toBe('open');
      expect(params.get('assignee')).toBe(me.actor.id);
    });
  });

  it('keeps a pending review visible when four tasks are assigned', async () => {
    installFetch({
      '/api/features/tasks': {
        items: Array.from({ length: 4 }, (_, index) => ({
          id: `aaaaaaaa-aaaa-4aaa-8aaa-00000000001${index}`,
          display_id: `T-${index + 1}`,
          title: `Assigned task ${index + 1}`,
          status: 'todo',
        })),
        page: { has_more: false },
      },
      '/api/features/task-requests': {
        items: [{
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000020',
          display_id: 'TR-1',
          requested_outcome: 'Review synthetic request',
          status: 'pending_review',
        }],
        page: { has_more: false },
      },
    });
    mount();
    await waitFor(() => {
      expect(within(screen.getByTestId('home-my-work')).getByRole('link', { name: /TR-1/ })).toBeTruthy();
    }, { timeout: 5000 });
    const panel = screen.getByTestId('home-my-work');
    expect(within(panel).getAllByRole('link')).toHaveLength(4);
    expect(within(panel).getAllByRole('link')[0]?.textContent).toContain('TR-1');
    expect(within(panel).getByRole('link', { name: /T-1/ })).toBeTruthy();
  });

  it('shows failure instead of empty when an assigned-work read fails (500) (#4694 C7)', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/tasks') return new Response('boom', { status: 500 });
      const body: Record<string, unknown> = {
        '/api/features/me': me,
        '/api/features/dashboard/summary': summary,
        '/api/features/task-requests': { items: [], page: { has_more: false } },
        '/api/features/permission-requests/mine': { requests: [] },
        '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
      };
      return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
    }) as typeof fetch;
    mount();
    const panel = await screen.findByTestId('home-my-work');
    expect(await within(panel).findByRole('alert')).toBeTruthy();
    expect(within(panel).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();
    expect(within(panel).getByRole('button', { name: '다시 시도' })).toBeTruthy();
  });

  it('keeps arrived rows alongside a rate-limit failure on the sibling read (#4694 C7)', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/tasks') {
        return json({ code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 9 } }, 429);
      }
      const body: Record<string, unknown> = {
        '/api/features/me': me,
        '/api/features/dashboard/summary': summary,
        '/api/features/task-requests': {
          items: [{
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000020',
            display_id: 'TR-1',
            requested_outcome: 'Review synthetic request',
            status: 'pending_review',
          }],
          page: { has_more: false },
        },
        '/api/features/permission-requests/mine': { requests: [] },
        '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
      };
      return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
    }) as typeof fetch;
    mount();
    expect(await screen.findByRole('link', { name: /TR-1/ })).toBeTruthy();
    const panel = screen.getByTestId('home-my-work');
    expect(await within(panel).findByText('요청이 너무 많습니다. 9초 후 다시 시도해 주세요.')).toBeTruthy();
    expect(within(panel).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();
  });

  it('keeps the panel place while assigned work or open requests are pending and shows open-request failure (#4694 C7)', async () => {
    let resolveTasks!: (value: Response) => void;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/tasks') return new Promise<Response>((resolve) => { resolveTasks = resolve; });
      if (path === '/api/features/permission-requests/mine') return new Response('boom', { status: 500 });
      const body: Record<string, unknown> = {
        '/api/features/me': me,
        '/api/features/dashboard/summary': summary,
        '/api/features/task-requests': { items: [], page: { has_more: false } },
        '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
      };
      return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
    }) as typeof fetch;
    mount();
    const myWork = await screen.findByTestId('home-my-work');
    expect(myWork.getAttribute('aria-busy')).toBe('true');
    expect(within(myWork).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();
    expect(await screen.findByText(HOME_COPY.openRequestsLoadError)).toBeTruthy();
    expect(screen.queryByText(HOME_COPY.noOpenRequests)).toBeNull();

    resolveTasks(json({ items: [], page: { has_more: false } }));
    expect(await within(myWork).findByText('현재 내게 배정된 작업이 없습니다.')).toBeTruthy();
  });

  it('shows failure with retry instead of spinning forever when /me fails, and retry loads assigned work (#4694 C7)', async () => {
    let meShouldFail = true;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/me') {
        return meShouldFail ? new Response('boom', { status: 500 }) : json(me);
      }
      const body: Record<string, unknown> = {
        '/api/features/dashboard/summary': summary,
        '/api/features/tasks': {
          items: [{ id: 't1', display_id: 'T-1', title: '복구 작업', status: 'in_progress' }],
          page: { has_more: false },
        },
        '/api/features/task-requests': { items: [], page: { has_more: false } },
        '/api/features/permission-requests/mine': { requests: [] },
        '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
      };
      return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
    }) as typeof fetch;

    mount();
    const myWork = await screen.findByTestId('home-my-work');
    expect(await within(myWork).findByRole('alert')).toBeTruthy();
    expect(myWork.getAttribute('aria-busy')).toBeNull();
    expect(within(myWork).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();

    meShouldFail = false;
    fireEvent.click(within(myWork).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('link', { name: /T-1/ })).toBeTruthy();
  });

  it('does not show empty on a scoped dashboard until finding.manage is allowed, and shows the Task list denial card when blocked (#4694 C7)', async () => {
    let resolveCheck!: (value: Response) => void;
    let checkMode: 'pending' | 'denied' | 'error' | 'allowed' = 'pending';
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/me/permissions/check') {
        if (checkMode === 'pending') return new Promise<Response>((resolve) => { resolveCheck = resolve; });
        if (checkMode === 'denied') return json({ state: 'request_access', decision: { allow: false } });
        if (checkMode === 'error') return new Response('boom', { status: 500 });
        return json({ state: 'approved', decision: { allow: true } });
      }
      const body: Record<string, unknown> = {
        '/api/features/me': me,
        '/api/features/dashboard/summary': summary,
        '/api/features/tasks': { items: [], page: { has_more: false } },
        '/api/features/task-requests': { items: [], page: { has_more: false } },
        '/api/features/permission-requests/mine': { requests: [] },
        '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
      };
      return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
    }) as typeof fetch;

    const first = mount(() => true, MS_UUID);
    const myWork = await screen.findByTestId('home-my-work');
    await waitFor(() => {
      expect(
        vi.mocked(globalThis.fetch).mock.calls.some(([input]) =>
          new URL(String(input), 'http://x').pathname === '/api/features/me/permissions/check',
        ),
      ).toBe(true);
    });
    expect(myWork.getAttribute('aria-busy')).toBe('true');
    expect(within(myWork).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();

    resolveCheck(json({ state: 'request_access', decision: { allow: false } }));
    expect(await within(myWork).findByText(PERMISSION_BLOCKED_REASONS.taskList)).toBeTruthy();
    expect(within(myWork).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();
    first.unmount();

    checkMode = 'error';
    const second = mount(() => true, MS_UUID);
    const myWorkErr = await screen.findByTestId('home-my-work');
    expect(await within(myWorkErr).findByRole('alert')).toBeTruthy();
    expect(within(myWorkErr).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();
    second.unmount();

    checkMode = 'allowed';
    mount(() => true, MS_UUID);
    const myWorkAllowed = await screen.findByTestId('home-my-work');
    expect(await within(myWorkAllowed).findByText('현재 내게 배정된 작업이 없습니다.')).toBeTruthy();
  });
});

describe('DashboardScreen scope status', () => {
  const empty = { ...summary, action_queues: [], coverage: [] };

  it('D4 says why the queue and coverage are hidden when only personal work shows', async () => {
    installFetch({ '/api/features/dashboard/summary': empty });
    mount();
    expect((await screen.findByTestId('home-scope-status')).textContent).toBe(
      HOME_COPY.subtitle([], []),
    );
    expect(screen.getByTestId('home-scope-status').textContent).toContain(
      '시스템 담당 범위',
    );
  });

  it('D4 stays silent when there is a queue or coverage', async () => {
    mount();
    await screen.findByTestId('home-action-queues');
    expect(screen.queryByTestId('home-scope-status')).toBeNull();
  });

  it.each([
    [undefined, null],
    [MS_UUID, MS_UUID],
  ])('carries the scope on my tasks (scope %s)', async (scope, expected) => {
    mount(() => true, scope);
    await waitFor(() => {
      const calls = vi.mocked(globalThis.fetch).mock.calls;
      expect(
        calls.some(
          ([input]) => new URL(String(input), 'http://x').pathname === '/api/features/tasks',
        ),
      ).toBe(true);
    });
    const url = new URL(
      String(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.map(([input]) => String(input))
          .find((input) => new URL(input, 'http://x').pathname === '/api/features/tasks'),
      ),
      'http://x',
    );
    expect(url.searchParams.get('managed_system_id')).toBe(expected);
    expect(url.searchParams.get('assignee')).toBe(me.actor.id);
  });
});

describe('refreshDashboard', () => {
  it.each([[undefined], ['ms-1']])(
    'D2 invalidates only the dashboard summary key (scope %s)',
    (id) => {
      const client = new QueryClient();
      const spy = vi.spyOn(client, 'invalidateQueries');
      refreshDashboard(client, id);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith({ queryKey: ['dashboard-summary', id] });
    },
  );

  it('also invalidates /me when /me is in error (#4694 C7)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await client.fetchQuery({
      queryKey: ME_QUERY_KEY,
      queryFn: () => Promise.reject(new Error('me failed')),
    }).catch(() => undefined);
    const spy = vi.spyOn(client, 'invalidateQueries');
    refreshDashboard(client, 'ms-1');
    expect(spy).toHaveBeenCalledWith({ queryKey: ['dashboard-summary', 'ms-1'] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ME_QUERY_KEY });
  });
});
