import { ME_QUERY_KEY } from '../../../../lib/auth/useMe';
import { permissionCheckQueryKey } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { TriageRoute } from '../../../../test/screen-host/features/voc/routes/TriageRoute';
import type { VocListItem } from '@ap/feature-shared';
import { Toaster, toast } from 'sonner';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { installListMotionEnvironment } from '../../components/triage/__tests__/list-motion-environment';

const rows: VocListItem[] = [1, 2, 3, 4].map((n) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  display_id: `VOC-${n}`,
  title: `Queue item ${n}`,
  primary_managed_system_id: 'bbbbbbbb-0000-4000-8000-00000000000a',
  analytics_area_id: null,
  reporter_id: 'cccccccc-0000-4000-8000-00000000000c',
  owner_user_id: null,
  owner_team_id: null,
  severity: 'high',
  reporter_facing_status: 'reviewing',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
}));

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}
let environment: ReturnType<typeof installListMotionEnvironment>;
let client: QueryClient;
afterEach(() => {
  toast.dismiss();
  cleanup();
  client.clear();
  environment.restore();
});

function mount({ pin, initialItems = rows, partial, patch }: {
  pin?: () => Response | Promise<Response>; initialItems?: VocListItem[]; partial?: boolean; patch?: Promise<Response>;
} = {}) {
  environment = installListMotionEnvironment();
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>((done) => {
    resolve = done;
  });
  const processed = new Set<string>();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/me/permissions/check')
        return json({ state: 'approved', decision: { allow: true } });
      if (url.pathname === '/me/permissions/scope') return json({ scope: { kind: 'all' } });
      if (init?.method === 'PATCH') {
        const id = url.pathname.split('/')[2] as string;
        if (JSON.parse(String(init.body)).triage_state === 'untriaged') processed.delete(id);
        else processed.add(id);
        return patch ?? json({ updated_at: '2026-01-02T00:00:00.000Z' });
      }
      if (url.pathname === '/vocs') {
        if (url.searchParams.has('pin_voc_id')) return pin?.() ?? json({ items: [] });
        if (
          url.searchParams.get('tab') === 'high' || url.searchParams.has('filter.analytics_area') ||
          url.searchParams.get('managed_system_id') === 'bbbbbbbb-0000-4000-8000-00000000000b'
        )
          return pending;
        return json({
          items: initialItems.filter((row) => !processed.has(row.id)),
          ...(partial ? { page: { has_more: true, cursor: 'next' } } : {}),
        });
      }
      if (url.pathname === '/nav/counts') return json({ counts: { 'voc.triage': rows.length } });
      const detailRow = rows.find((row) => url.pathname === `/vocs/${row.id}`);
      if (detailRow) {
        return json({
          ...detailRow,
          description_rich_content: { type: 'doc', content: [] },
          next_actions: [],
          next_reporter_states: { allowed: ['reviewing'], forbidden: {} },
          linked_execution: { findingRef: null, taskRef: null },
          conversation_timeline: [],
          conversation_page: { has_more: false },
          permission_decisions: {},
          attachments: [],
        });
      }
      return json({ items: [], actors: [], available: false, reason: 'provider_disabled' });
    }),
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(ME_QUERY_KEY, {
    actor: { id: 'admin', role_level: 'admin' },
    workspace_id: 'ws',
  });
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: '/vocs',
    validateSearch: (search: Record<string, unknown>) => search,
    component: TriageRoute,
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({
      initialEntries: [`/vocs?view=triage&tab=untriaged&selected=${rows[1]?.id}`],
    }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, resolve };
}

/** The box of the queue that scrolls: it has to stay the same element while rows leave it. */
const queueScroller = () => {
  const box = screen.getByRole('region', { name: '분류 대기열' }).querySelector<HTMLElement>('.overflow-y-auto');
  if (!box) throw new Error('missing scroller');
  return box;
};

it.each(['tab', 'scope'] as const)(
  'does not animate a %s switch or its deferred rows',
  async (context) => {
    const { router, resolve } = mount();
    await screen.findByRole('button', { name: /Queue item 1/ });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    environment.animate.mockClear();
    if (context === 'tab') fireEvent.mouseDown(screen.getByRole('tab', { name: /높음/ }));
    else
      await act(async () => {
        await router.navigate({
          to: '/vocs',
          search: (prev: Record<string, unknown>) => ({ ...prev, managedSystem: 'bbbbbbbb-0000-4000-8000-00000000000b' }),
        });
      });
    await screen.findByText('불러오는 중…');
    await act(async () => {});
    expect(environment.animate).not.toHaveBeenCalled();
    await act(async () => {
      resolve(json({ items: rows.slice(2) }));
    });
    await screen.findByRole('button', { name: /Queue item 3/ });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => {});
    expect(environment.animate).not.toHaveBeenCalled();
  },
);

it('animates same-context optimistic removal while retaining queue scroll and selection advance', async () => {
  mount();
  await screen.findByRole('heading', { name: 'Queue item 2' });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const container = queueScroller();
  container.scrollTop = 123;
  environment.animate.mockClear();
  fireEvent.click(screen.getByRole('button', { name: '낮음' }));
  fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
  await waitFor(() => expect(environment.animate).toHaveBeenCalled());
  await screen.findByRole('heading', { name: 'Queue item 3' });
  expect(container.contains(screen.getByRole('button', { name: /Queue item 3/ }))).toBe(true);
  expect(container.scrollTop).toBe(123);
});

it('puts the empty text in the place of the last row at once, and the row back on Undo', async () => {
  mount({ initialItems: rows.slice(1, 2) });
  render(<Toaster />);
  await screen.findByRole('heading', { name: 'Queue item 2' });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const container = queueScroller();
  fireEvent.click(screen.getByRole('button', { name: '낮음' }));
  fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
  await screen.findByText('이 탭에 해당하는 VOC가 없습니다');
  expect(container.querySelector('[data-list-row]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '실행 취소' }));
  expect(await screen.findAllByRole('button', { name: /^Queue item 2/ })).toHaveLength(1);
  expect(screen.queryByText('이 탭에 해당하는 VOC가 없습니다')).toBeNull();
});

it('reads a tab that answered empty again in place: one line, no placeholder rows, the same width', async () => {
  mount({ initialItems: [] });
  await screen.findByText('이 탭에 해당하는 VOC가 없습니다');
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const column = () => screen.getByRole('tabpanel').className;
  const before = column();
  const fetch = globalThis.fetch;
  let answer!: () => void;
  const held = new Promise<undefined>((done) => { answer = () => done(undefined); });
  vi.stubGlobal('fetch', vi.fn(async (...args: Parameters<typeof fetch>) => { await held; return fetch(...args); }));
  act(() => { void client.invalidateQueries({ queryKey: ['vocs', 'triage'] }); });
  expect(await screen.findByText('불러오는 중…')).toBeVisible();
  expect(screen.queryByText('이 탭에 해당하는 VOC가 없습니다')).toBeNull();
  expect(screen.queryAllByRole('row')).toHaveLength(0);
  expect(queueScroller().querySelector('table')).toBeNull();
  expect(column()).toBe(before);
  answer();
  await screen.findByText('이 탭에 해당하는 VOC가 없습니다');
});

it('skips stale cached tab refresh motion, then preserves motion and scroll for settled-context removal', async () => {
  const { resolve } = mount();
  const fetch = globalThis.fetch;
  let cachedTabRequested = false;
  const processed = new Set<string>();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (init?.method === 'PATCH') processed.add(url.pathname.split('/')[2] as string);
    if (url.pathname === '/vocs' && url.searchParams.get('tab') === 'high') {
      if (cachedTabRequested) {
        return json({ items: rows.slice(1).filter((row) => !processed.has(row.id)) });
      }
      cachedTabRequested = true;
    }
    return fetch(input, init);
  });
  await screen.findByRole('heading', { name: 'Queue item 2' });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  client.setQueryData(
    ['vocs', 'triage', 'pages', { managedSystemId: undefined, tab: 'high', filters: undefined }],
    { pages: [{ items: rows, page: { has_more: false } }], pageParams: [undefined] },
    { updatedAt: Date.now() - 60_000 },
  );
  environment.animate.mockClear();
  fireEvent.mouseDown(screen.getByRole('tab', { name: /높음/ }));
  await waitFor(() => {
    expect(screen.getByRole('tab', { name: /높음/ })).toHaveAttribute('aria-selected', 'true');
    expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBeGreaterThan(0);
  });
  expect(screen.getByRole('button', { name: /Queue item 1/ })).toBeInTheDocument();
  await act(async () => {});
  expect(environment.animate).not.toHaveBeenCalled();
  await act(async () => {
    resolve(json({ items: rows.slice(1) }));
  });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await act(async () => {});
  expect(environment.animate).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /Queue item 1/ })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Queue item 2/ }));
  await screen.findByRole('heading', { name: 'Queue item 2' });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const container = queueScroller();
  container.scrollTop = 123;
  fireEvent.click(screen.getByRole('button', { name: '낮음' }));
  fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
  await waitFor(() => expect(environment.animate).toHaveBeenCalled());
  await screen.findByRole('heading', { name: 'Queue item 3' });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(container.contains(screen.getByRole('button', { name: /Queue item 3/ }))).toBe(true);
  expect(container.scrollTop).toBe(123);
});

it.each([true, false])('keeps the focused base row when the cold selected read settles (present: %s)', async (present) => {
  const pin = deferred();
  mount({ pin: () => pin.promise, initialItems: rows.filter((row) => row.id !== rows[1]?.id) });
  const base = await screen.findByRole('button', { name: /Queue item 1/ });
  await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage', 'selected'] })).toBe(1));
  const scroller = queueScroller();
  base.focus();
  scroller.scrollTop = 123;
  await act(async () => { pin.resolve(json({ items: present ? rows.slice(1, 2) : [] })); });
  await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage'] })).toBe(0));
  if (present) await screen.findByRole('heading', { name: 'Queue item 2' });
  else await screen.findByTestId('triage-deeplink-missing');
  expect(screen.getByRole('button', { name: /Queue item 1/ }) === base).toBe(true);
  expect(scroller.contains(base)).toBe(true);
  expect(base).toHaveFocus();
  expect(scroller.scrollTop).toBe(123);
});

it.each(['area', 'system'] as const)('keeps the explicit panel identity through a %s change', async (scope) => {
  const pin = deferred();
  const { router, resolve } = mount({ pin: () => pin.promise });
  await screen.findByRole('heading', { name: 'Queue item 2' });
  if (scope === 'system') {
    client.setQueryData(permissionCheckQueryKey({
      capability: 'voc.triage', managedSystemId: 'bbbbbbbb-0000-4000-8000-00000000000b',
    }), { state: 'approved', decision: { allow: true } });
  }
  await act(async () => {
    await router.navigate({
      to: '/vocs',
      search: (prev: Record<string, unknown>) => ({
        ...prev,
        ...(scope === 'area'
          ? { 'filter.analytics_area': 'aaaaaaaa-0000-4000-8000-00000000000a' }
          : { managedSystem: 'bbbbbbbb-0000-4000-8000-00000000000b' }),
      }),
    });
  });
  await act(async () => { resolve(json({ items: rows.slice(2) })); });
  await screen.findByRole('button', { name: /Queue item 3/ });
  await waitFor(() => expect(client.isFetching({ queryKey: ['vocs', 'triage', 'selected'] })).toBe(1));
  expect(screen.queryByRole('button', { name: /분류 확정/ }) === null).toBe(true);
  expect(screen.queryByRole('heading', { name: 'Queue item 3' }) === null).toBe(true);
  await act(async () => { pin.resolve(json({ items: scope === 'area' ? rows.slice(1, 2) : [] })); });
  if (scope === 'area') await screen.findByRole('heading', { name: 'Queue item 2' });
  else {
    await screen.findByTestId('triage-deeplink-missing');
    expect(screen.queryByRole('button', { name: /분류 확정/ }) === null).toBe(true);
  }
});

it('counts the visible rows in the partial footer after a pending action hides one', async () => {
  const patch = deferred();
  mount({ partial: true, patch: patch.promise });
  await screen.findByRole('heading', { name: 'Queue item 2' });
  expect(screen.getByText('4건 표시 중 · 더 있습니다.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '낮음' }));
  fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
  await screen.findByRole('heading', { name: 'Queue item 3' });
  expect(screen.getByText('3건 표시 중 · 더 있습니다.')).toBeInTheDocument();
  await act(async () => { patch.resolve(json({ updated_at: '2026-01-02T00:00:00.000Z' })); });
});

it.each([true, false])('retries only the selection after HTTP 503 (found: %s)', async (found) => {
  const recovery = deferred();
  let recover = false;
  mount({
    initialItems: rows.filter((row) => row.id !== rows[1]?.id),
    pin: () => recover ? recovery.promise : json({ code: 'service.unavailable', message: 'failed' }, 503),
  });
  const row = await screen.findByRole('button', { name: /Queue item 1/ });
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  const frame = retry.closest('[tabindex="-1"]');
  expect(screen.queryByRole('button', { name: /분류 확정/ }) === null).toBe(true);
  const listRequests = () => vi.mocked(globalThis.fetch).mock.calls.map(([input]) =>
    new URL(String(input), 'http://localhost')).filter((url) => url.pathname === '/vocs');
  const before = listRequests().length;
  recover = true;
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(listRequests()).toHaveLength(before + 1));
  expect(listRequests().at(-1)?.searchParams.get('pin_voc_id')).toBe(rows[1]?.id);
  expect(listRequests().filter((url) => !url.searchParams.has('pin_voc_id'))).toHaveLength(1);
  expect(screen.getByRole('button', { name: /Queue item 1/ }) === row).toBe(true);
  expect(retry).toHaveFocus();
  await act(async () => { recovery.resolve(json({ items: found ? rows.slice(1, 2) : [] })); });
  if (found) await screen.findByRole('heading', { name: 'Queue item 2' });
  else await screen.findByTestId('triage-deeplink-missing');
  expect(document.activeElement === frame).toBe(true);
});
