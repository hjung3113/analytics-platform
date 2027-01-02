// D1–D3 — the bridge-safe dashboard body and its refresh. fetch is mocked directly (house style) with the bridge's `/api/features` base path.

import { configureApiClient } from '../../../lib/api/client';
import { ME_QUERY_KEY } from '../../../lib/api/me';
import { COVERAGE_METRIC_IDS } from '../../../lib/copy/coverage';
import { HOME_COPY, HOME_QUEUE_COPY } from '../../../lib/copy/home';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import { type HostLinkProps, type HostSeam, HostSeamProvider } from '../../../lib/host/host-seam';
import { dashboardSummarySchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

function mount(canLink: HostSeam['canLink'] = () => true, managedSystemId?: string, lang: 'ko' | 'en' = 'ko') {
  const seam = {
    lang,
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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={seam}>
        <DashboardScreen {...(managedSystemId !== undefined ? { managedSystemId } : {})} />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

/** Every read has answered, in whatever order the answers came; one answer can start the next read. */
async function settle(client: QueryClient) {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(client.isFetching()).toBe(0));
  }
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
  it('uses English labels for the queue and its description', async () => {
    mount(undefined, undefined, 'en');
    const queue = within(await screen.findByRole('region', { name: 'Items to review' }));
    expect(queue.getByRole('link', { name: /Findings without an execution plan/ })).toBeTruthy();
    expect(queue.getByRole('button', { name: 'About Findings without an execution plan' }))
      .toHaveAccessibleDescription('Active Findings without a linked Task request or Task.');
  });

  it('puts the queue count and name in one link with separate keyboard details', async () => {
    mount();
    const row = await screen.findByTestId('home-queue-actionable-finding-no-execution');
    const copy = HOME_QUEUE_COPY['actionable-finding-no-execution'];
    const link = within(row).getByRole('link', { name: new RegExp(copy.title) });
    expect(within(link).getByTestId('home-queue-count-actionable-finding-no-execution')).toBeTruthy();
    const details = within(row).getByRole('button', { name: `${copy.title} 집계 기준` });
    expect(link.contains(details)).toBe(false);
    expect(details).toHaveAccessibleDescription(copy.detail);
    const user = userEvent.setup();
    link.focus();
    await user.tab();
    expect(details).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('tooltip')).toHaveTextContent(copy.detail);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(details).toHaveFocus();
  });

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
    expect(queue).not.toHaveClass('hover:bg-surface-row-hover');
    expect(
      within(queue).getByText(HOME_QUEUE_COPY['actionable-finding-no-execution'].title),
    ).toBeTruthy();
    expect(
      within(await screen.findByTestId('home-queue-unassigned-voc'))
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
    const { client } = mount();
    await waitFor(() => {
      expect(within(screen.getByTestId('home-my-work')).getByRole('link', { name: /TR-1/ })).toBeTruthy();
    }, { timeout: 5000 });
    await settle(client);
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
    let resolveTasks: ((value: Response) => void) | undefined;
    let resolveOpen: ((value: Response) => void) | undefined;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/tasks') return new Promise<Response>((resolve) => { resolveTasks = resolve; });
      if (path === '/api/features/permission-requests/mine') return new Promise<Response>((resolve) => { resolveOpen = resolve; });
      const body: Record<string, unknown> = {
        '/api/features/me': me,
        '/api/features/dashboard/summary': summary,
        '/api/features/task-requests': { items: [], page: { has_more: false } },
        '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
      };
      return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
    }) as typeof fetch;
    mount();
    await screen.findByTestId('home-action-queues');
    await waitFor(() => expect([resolveTasks, resolveOpen]).not.toContain(undefined));
    const expectWorkPending = () => {
      const panel = screen.getByTestId('home-my-work');
      expect(panel.getAttribute('aria-busy')).toBe('true');
      expect(within(panel).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();
    };
    expectWorkPending();
    expect(screen.queryByText(HOME_COPY.noOpenRequests)).toBeNull();

    resolveOpen?.(new Response('boom', { status: 500 }));
    expect(await screen.findByText(HOME_COPY.openRequestsLoadError)).toBeTruthy();
    expectWorkPending();
    expect(screen.queryByText(HOME_COPY.noOpenRequests)).toBeNull();

    resolveTasks?.(json({ items: [], page: { has_more: false } }));
    expect(await within(screen.getByTestId('home-my-work')).findByText('현재 내게 배정된 작업이 없습니다.')).toBeTruthy();
  });

  it('does not say that nothing is assigned while an empty answer is read again (#4694 C2)', async () => {
    const served = globalThis.fetch;
    const { client } = mount();
    await settle(client);
    const none = '현재 내게 배정된 작업이 없습니다.';
    expect(within(screen.getByTestId('home-my-work')).getByText(none)).toBeTruthy();
    let answer: ((value: Response) => void) | undefined;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      new URL(String(input), 'http://x').pathname === '/api/features/tasks'
        ? new Promise<Response>((resolve) => { answer = resolve; })
        : served(input, init)) as typeof fetch;
    act(() => { void client.refetchQueries({ queryKey: ['home-my-tasks'] }); });
    await waitFor(() => expect(answer).toBeDefined());
    await waitFor(() => expect(within(screen.getByTestId('home-my-work')).queryByText(none)).toBeNull());
    answer?.(json({ items: [], page: { has_more: false } }));
    expect(await within(screen.getByTestId('home-my-work')).findByText(none)).toBeTruthy();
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
    let resolveCheck: ((value: Response) => void) | undefined;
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
    await screen.findByTestId('home-action-queues');
    await waitFor(() => expect(resolveCheck).toBeDefined());
    const myWork = screen.getByTestId('home-my-work');
    expect(myWork.getAttribute('aria-busy')).toBe('true');
    expect(within(myWork).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();

    resolveCheck?.(json({ state: 'request_access', decision: { allow: false } }));
    expect(await within(myWork).findByText(PERMISSION_BLOCKED_REASONS.taskList)).toBeTruthy();
    expect(within(myWork).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();
    first.unmount();

    checkMode = 'error';
    const second = mount(() => true, MS_UUID);
    await settle(second.client);
    const myWorkErr = screen.getByTestId('home-my-work');
    expect(await within(myWorkErr).findByRole('alert')).toBeTruthy();
    expect(within(myWorkErr).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();
    second.unmount();

    checkMode = 'allowed';
    const third = mount(() => true, MS_UUID);
    await settle(third.client);
    const myWorkAllowed = screen.getByTestId('home-my-work');
    expect(await within(myWorkAllowed).findByText('현재 내게 배정된 작업이 없습니다.')).toBeTruthy();

    // Asked again, the earlier approval no longer vouches for «nothing» (C2).
    checkMode = 'pending';
    act(() => { void third.client.refetchQueries(); });
    await waitFor(() => expect(third.client.isFetching()).toBe(1));
    expect(myWorkAllowed.getAttribute('aria-busy')).toBe('true');
    expect(within(myWorkAllowed).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();
    resolveCheck?.(json({ state: 'request_access', decision: { allow: false } }));
    expect(await within(myWorkAllowed).findByText(PERMISSION_BLOCKED_REASONS.taskList)).toBeTruthy();
  });

  it('waits for the second refusal before switching to reporter layout when one own-work source returns 403 first (#4694 C7)', async () => {
    let resolveRequests: ((value: Response) => void) | undefined;
    const roleDenied = () =>
      json({ code: 'permission.denied', message: 'role required', detail: { reason: 'role_required' } }, 403);
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/tasks') return roleDenied();
      if (path === '/api/features/task-requests') {
        return new Promise<Response>((resolve) => { resolveRequests = resolve; });
      }
      const body: Record<string, unknown> = {
        '/api/features/me': { ...me, actor: { ...me.actor, role_level: 'user' } },
        '/api/features/dashboard/summary': summary,
        '/api/features/permission-requests/mine': { requests: [] },
        '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
      };
      return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
    }) as typeof fetch;

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seam: HostSeam = {
      canLink: () => true,
      Link: ({ to, children, className }: HostLinkProps) => <a href={to} className={className}>{children}</a>,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          <DashboardScreen />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await screen.findByTestId('home-action-queues');
    await waitFor(() => {
      expect(client.getQueryState(['home-my-tasks', me.actor.id, undefined])?.status).toBe('error');
      expect(resolveRequests).toBeDefined();
    });
    const myWork = screen.getByTestId('home-my-work');
    expect(myWork.getAttribute('aria-busy')).toBe('true');
    expect(within(myWork).queryByText(PERMISSION_BLOCKED_REASONS.taskList)).toBeNull();
    expect(within(myWork).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();
    expect(screen.queryByTestId('home-reporter-layout')).toBeNull();

    resolveRequests?.(roleDenied());
    expect(await screen.findByTestId('home-reporter-layout')).toBeTruthy();
    expect(screen.queryByTestId('home-my-work')).toBeNull();
  });

  it.each([
    [500, HOME_COPY.assignedWorkLoadError],
    [429, '요청이 너무 많습니다. 6초 후 다시 시도해 주세요.'],
  ] as const)(
    'keeps a working retry beside a single source 403 when the sibling returns %s (#4694 C7)',
    async (status, expectedMessage) => {
      let requestsFail = true;
      let taskCalls = 0;
      let requestCalls = 0;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), 'http://x').pathname;
        if (path === '/api/features/tasks') {
          taskCalls += 1;
          return json({ code: 'permission.denied', message: 'role required', detail: { reason: 'role_required' } }, 403);
        }
        if (path === '/api/features/task-requests') {
          requestCalls += 1;
          if (requestsFail) {
            return status === 429
              ? json({ code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 6 } }, 429)
              : new Response('boom', { status: 500 });
          }
          return json({
            items: [{
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000020',
              display_id: 'TR-1',
              requested_outcome: 'Recovered request',
              status: 'pending_review',
            }],
            page: { has_more: false },
          });
        }
        const body: Record<string, unknown> = {
          '/api/features/me': me,
          '/api/features/dashboard/summary': summary,
          '/api/features/permission-requests/mine': { requests: [] },
          '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
        };
        return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
      }) as typeof fetch;

      const { client } = mount();
      await settle(client);
      const myWork = screen.getByTestId('home-my-work');
      expect(await within(myWork).findByRole('alert')).toHaveTextContent(expectedMessage);
      expect(within(myWork).queryByText(PERMISSION_BLOCKED_REASONS.taskList)).toBeNull();
      expect(within(myWork).queryByText('현재 내게 배정된 작업이 없습니다.')).toBeNull();
      expect(screen.queryByTestId('home-reporter-layout')).toBeNull();

      const tasksBeforeRetry = taskCalls;
      const requestsBeforeRetry = requestCalls;
      requestsFail = false;
      fireEvent.click(within(myWork).getByRole('button', { name: '다시 시도' }));
      expect(await screen.findByRole('link', { name: /TR-1/ })).toBeTruthy();
      expect(requestCalls).toBe(requestsBeforeRetry + 1);
      expect(taskCalls).toBe(tasksBeforeRetry);
    },
  );

  it('keeps answered rows from one source when the sibling source is refused before session confirmation (#4694 C7)', async () => {
    let refuseRequests = false;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/tasks') {
        return json({
          items: [{ id: 't1', display_id: 'T-1', title: '담당 작업', status: 'in_progress' }],
          page: { has_more: false },
        });
      }
      if (path === '/api/features/task-requests') {
        if (refuseRequests) {
          return json({ code: 'permission.denied', message: 'role required', detail: { reason: 'role_required' } }, 403);
        }
        return json({
          items: [{
            id: 'tr1',
            display_id: 'TR-1',
            requested_outcome: '검토 요청',
            status: 'pending_review',
          }],
          page: { has_more: false },
        });
      }
      const body: Record<string, unknown> = {
        '/api/features/me': me,
        '/api/features/dashboard/summary': summary,
        '/api/features/permission-requests/mine': { requests: [] },
        '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
      };
      return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
    }) as typeof fetch;

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seam: HostSeam = {
      canLink: () => true,
      Link: ({ to, children, className }: HostLinkProps) => <a href={to} className={className}>{children}</a>,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          <DashboardScreen />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('link', { name: /T-1/ })).toBeTruthy();
    expect(await screen.findByRole('link', { name: /TR-1/ })).toBeTruthy();

    refuseRequests = true;
    await client.refetchQueries({ queryKey: ['home-pending-task-requests'] });

    await waitFor(() => {
      const myWork = screen.getByTestId('home-my-work');
      expect(within(myWork).getByRole('link', { name: /T-1/ })).toBeTruthy();
      expect(within(myWork).queryByRole('link', { name: /TR-1/ })).toBeNull();
      expect(within(myWork).queryByText(PERMISSION_BLOCKED_REASONS.taskList)).toBeNull();
      expect(within(myWork).queryByRole('alert')).toBeNull();
      expect(screen.queryByTestId('home-reporter-layout')).toBeNull();
    });
  });

  it('retries /me once without aborting when both /me and a child read failed (#4694 C9)', async () => {
    let failMe = false;
    let failRequests = false;
    let meCalls = 0;
    let requestCalls = 0;
    let taskCalls = 0;
    const meSignals: Array<AbortSignal | null | undefined> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/me') {
        meCalls += 1;
        meSignals.push(init?.signal);
        return failMe ? new Response('boom', { status: 500 }) : json(me);
      }
      if (path === '/api/features/tasks') {
        taskCalls += 1;
        return json({
          items: [{ id: 't1', display_id: 'T-1', title: '담당 작업', status: 'in_progress' }],
          page: { has_more: false },
        });
      }
      if (path === '/api/features/task-requests') {
        requestCalls += 1;
        return failRequests
          ? new Response('boom', { status: 500 })
          : json({
              items: [{
                id: 'tr1',
                display_id: 'TR-1',
                requested_outcome: '검토 요청',
                status: 'pending_review',
              }],
              page: { has_more: false },
            });
      }
      const body: Record<string, unknown> = {
        '/api/features/dashboard/summary': summary,
        '/api/features/permission-requests/mine': { requests: [] },
        '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
      };
      return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
    }) as typeof fetch;

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seam: HostSeam = {
      canLink: () => true,
      Link: ({ to, children, className }: HostLinkProps) => <a href={to} className={className}>{children}</a>,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          <DashboardScreen />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('link', { name: /T-1/ })).toBeTruthy();
    expect(await screen.findByRole('link', { name: /TR-1/ })).toBeTruthy();

    failMe = true;
    failRequests = true;
    await Promise.all([
      client.refetchQueries({ queryKey: ME_QUERY_KEY }),
      client.refetchQueries({ queryKey: ['home-pending-task-requests'] }),
    ]);

    const myWork = screen.getByTestId('home-my-work');
    expect(await within(myWork).findByRole('alert')).toBeTruthy();

    const meBefore = meCalls;
    const reqBefore = requestCalls;
    const taskBefore = taskCalls;
    const signalsBefore = meSignals.length;

    failMe = false;
    failRequests = false;
    fireEvent.click(within(myWork).getByRole('button', { name: '다시 시도' }));

    await waitFor(() => {
      expect(within(myWork).queryByRole('alert')).toBeNull();
    });
    expect(meCalls).toBe(meBefore + 1);
    expect(requestCalls).toBe(reqBefore + 1);
    expect(taskCalls).toBe(taskBefore);
    expect(meSignals.slice(signalsBefore).some((signal) => signal?.aborted === true)).toBe(false);
  });

  it('shows both distinct messages in one alert when a 500 and a 429 fail together (#4694 C12)', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/task-requests') {
        return new Response('boom', { status: 500 });
      }
      if (path === '/api/features/tasks') {
        return json({ code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 8 } }, 429);
      }
      const body: Record<string, unknown> = {
        '/api/features/me': me,
        '/api/features/dashboard/summary': summary,
        '/api/features/permission-requests/mine': { requests: [] },
        '/api/features/me/answerable-surveys': { items: [], page: { has_more: false } },
      };
      return path in body ? json(body[path]) : new Response('not mocked', { status: 500 });
    }) as typeof fetch;

    const { client } = mount();
    await settle(client);
    const myWork = screen.getByTestId('home-my-work');
    const alert = await within(myWork).findByRole('alert');
    expect(alert).toHaveTextContent(HOME_COPY.assignedWorkLoadError);
    expect(alert).toHaveTextContent('요청이 너무 많습니다. 8초 후 다시 시도해 주세요.');
    expect(within(myWork).getAllByRole('button', { name: '다시 시도' })).toHaveLength(1);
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

describe('DashboardScreen queue row geometry and copy (#4694 C5, C7)', () => {
  it('keeps the queue title font weight constant across zero and positive counts (#4694 C5)', async () => {
    mount();
    const zeroLink = within(await screen.findByTestId('home-queue-unassigned-voc')).getByRole('link');
    const positiveLink = within(screen.getByTestId('home-queue-actionable-finding-no-execution')).getByRole('link');
    expect(zeroLink.classList.contains('font-medium')).toBe(true);
    expect(positiveLink.classList.contains('font-medium')).toBe(true);
    expect(zeroLink.classList.contains('row-meta')).toBe(true);
    expect(positiveLink.classList.contains('text-text-primary')).toBe(true);
  });

  it('keeps secondaryAction only for queues whose server response can emit one (#4694 C7)', () => {
    expect(HOME_QUEUE_COPY['unassigned-voc'].secondaryAction).toBeTruthy();
    for (const id of [
      'high-severity-unlinked',
      'actionable-finding-no-execution',
      'released-task-unresolved-voc',
      'bad-outcome-no-followup',
    ] as const) {
      expect(HOME_QUEUE_COPY[id].secondaryAction).toBeUndefined();
    }
  });
});
