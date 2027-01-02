import { useAccessRequestState } from '../../../../test-support/access-request-host';
import { EvidenceScreen } from '../EvidenceScreen';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { managedSystemNamesQueryKey } from '../../../../lib/cross-system/useManagedSystemNames';
import { type HostLinkProps, HostSeamProvider, useHostSeam } from '../../../../lib/host/host-seam';
import { EvidenceRoute } from '../../../../test/screen-host/features/integration/routes/EvidenceRoute';
import { validateEvidenceSearch } from '../../../../test/screen-host/routes/_authed/integration/evidence';
import {
  getEvidenceInventoryResponseSchema,
  listEvidenceInventoryResponseSchema,
} from '@ap/feature-shared';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useLayoutEffect, useSyncExternalStore } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

const slot = vi.hoisted(() => {
  let node: unknown;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get: () => node,
    set: (next: unknown) => {
      node = next;
      for (const listener of listeners) listener();
    },
  };
});
function SlotContent() {
  return useSyncExternalStore(slot.subscribe, slot.get, slot.get) as ReactNode;
}
vi.mock('@ap/ui', async (original) => ({
  ...(await original<typeof import('@ap/ui')>()),
  ListShell: ({ list, notice, detailPanel }: { list: ReactNode; notice?: ReactNode; detailPanel?: ReactNode }) => (
    <div>
      {notice}
      {list}
      {detailPanel}
      <SlotContent />
    </div>
  ),
}));
vi.mock('../../../../ui/index', async (original) => ({
  ...(await original<typeof import('../../../../ui/index')>()),
  useDetailPanelSlot: (node: ReactNode) => {
    useLayoutEffect(() => {
      slot.set(node);
      return () => slot.set(undefined);
    }, [node]);
  },
}));
const ID = '11111111-1111-4111-8111-111111111111';
const PARENT = '22222222-2222-4222-8222-222222222222';
const MS = '33333333-3333-4333-8333-333333333333';
const item = getEvidenceInventoryResponseSchema.parse({
  id: ID,
  finding_id: PARENT,
  primary_managed_system_id: MS,
  analytics_area_id: null,
  sentiment: 'negative',
  importance: 'high',
  created_at: '2026-07-01T00:00:00.000Z',
  finding: { id: PARENT, display_id: 'FIN-42', title: '다운로드 실패' },
  source_type: 'note',
  content_state: 'available',
  quote_or_summary: '월간 다운로드가 느려졌습니다.',
});
function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}
function AnchorLink({ to, children, className }: HostLinkProps) {
  return <a href={to} className={className}>{children}</a>;
}
function installFetch(
  list: (url: URL) => Response | Promise<Response> = () =>
    response(
      listEvidenceInventoryResponseSchema.parse({ items: [item], page: { has_more: false } }),
    ),
  detail: () => Response | Promise<Response> = () => response(item),
  me?: () => Response | undefined,
) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const url = new URL(input, 'http://localhost');
      if (url.pathname === '/me')
        return Promise.resolve(
          me?.() ?? response({
            actor: {
              id: 'actor',
              external_id: 'external',
              email: 'actor@example.com',
              display_name: 'Actor',
              role_level: 'admin',
            },
            workspace_id: 'workspace',
          }),
        );
      if (url.pathname === '/evidence-highlights') return Promise.resolve(list(url));
      if (url.pathname === `/evidence-highlights/${ID}`) return Promise.resolve(detail());
      if (url.pathname === '/me/permissions/check') {
        return Promise.resolve(response({ state: 'approved', decision: { allow: true } }));
      }
      throw new Error(`Unexpected request ${url}`);
    }),
  );
}
async function mount(
  url = '/integration/evidence',
  client = createFeatureQueryClient(),
) {
  const root = createRootRoute({ component: Outlet });
  const evidence = createRoute({
    getParentRoute: () => root,
    path: '/integration/evidence',
    validateSearch: validateEvidenceSearch,
    component: EvidenceRoute,
  });
  const findings = createRoute({
    getParentRoute: () => root,
    path: '/findings',
    validateSearch: (raw) => raw,
    component: () => <div>부모 Finding</div>,
  });
  const history = createMemoryHistory({ initialEntries: [url] });
  const router = createRouter({ routeTree: root.addChildren([evidence, findings]), history });
  await act(async () => {
    await router.load();
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, history, client, ...view };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('finds a known fragment and restores parent jump, Back, Forward and saved selection', async () => {
  installFetch();
  const { router, history, unmount } = await mount(
    `/integration/evidence?managedSystem=${MS}&source=note&q=다운로드`,
  );
  const row = await screen.findByRole('button', { name: /월간 다운로드/ });
  fireEvent.click(row);
  const link = await screen.findByRole('link', { name: 'Finding 보기' });
  expect(link.getAttribute('href')).toContain(`selected=${PARENT}`);
  const saved = router.state.location.href;
  fireEvent.click(link);
  await screen.findByText('부모 Finding');
  await act(async () => history.back());
  await screen.findByRole('link', { name: 'Finding 보기' });
  expect(router.state.location.href).toBe(saved);
  await act(async () => history.forward());
  await screen.findByText('부모 Finding');
  unmount();
  await mount(saved);
  await screen.findByRole('link', { name: 'Finding 보기' });
  expect(screen.getByRole('searchbox').getAttribute('value')).toBe('다운로드');
});

it('resolves a later-page selection independently, saves cursor, and restores it after filter history', async () => {
  const first = {
    ...item,
    id: '44444444-4444-4444-8444-444444444444',
    quote_or_summary: '첫 페이지 메모',
  };
  installFetch((url) =>
    response(
      listEvidenceInventoryResponseSchema.parse(
        url.searchParams.has('cursor')
          ? { items: [item], page: { has_more: false } }
          : { items: [first], page: { has_more: true, cursor: 'opaque-page-two' } },
      ),
    ),
  );
  const { router, history, unmount } = await mount(
    `/integration/evidence?selected=${ID}&source=note`,
  );
  await screen.findByRole('link', { name: 'Finding 보기' });
  expect(screen.queryByRole('button', { name: /월간 다운로드/ })).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
  await screen.findByRole('button', { name: /월간 다운로드/ });
  const saved = router.state.location.href;
  await act(async () =>
    router.navigate({ to: '/integration/evidence', search: { source: 'voc', selected: ID } }),
  );
  await screen.findByText('선택한 근거가 현재 조건에 맞지 않습니다.');
  await act(async () => history.back());
  await screen.findByRole('link', { name: 'Finding 보기' });
  expect(router.state.location.href).toBe(saved);
  unmount();
  const reloaded = await mount(saved);
  await screen.findByRole('button', { name: /월간 다운로드/ });
  await screen.findByRole('link', { name: 'Finding 보기' });
  reloaded.unmount();
  const beforeReload = await mount('/integration/evidence?source=note');
  fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
  fireEvent.click(await screen.findByRole('button', { name: /월간 다운로드/ }));
  await screen.findByRole('link', { name: 'Finding 보기' });
  beforeReload.unmount();
  const reloadClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={reloadClient}>
      <RouterProvider router={beforeReload.router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: /월간 다운로드/ });
  await screen.findByRole('link', { name: 'Finding 보기' });
  await act(async () => beforeReload.history.back());
  await waitFor(() => expect(screen.queryByTestId('evidence-panel')).toBeNull());
  await act(async () => beforeReload.history.back());
  await screen.findByRole('button', { name: /첫 페이지 메모/ });
  expect(screen.queryByRole('button', { name: /월간 다운로드/ })).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
  await screen.findByRole('button', { name: /월간 다운로드/ });
  expect(
    screen
      .getAllByRole('button', { name: /첫 페이지 메모|월간 다운로드/ })
      .map((row) => (row.textContent?.includes('첫 페이지 메모') ? 'first' : 'second')),
  ).toEqual(['first', 'second']);
  expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull();
});
it('offers a fresh later-page URL a first-page action that pushes and keeps filters and selection', async () => {
  const first = { ...item, id: PARENT, quote_or_summary: '첫 페이지 다운로드 메모' };
  installFetch((url) =>
    response(
      url.searchParams.has('cursor')
        ? { items: [item], page: { has_more: false } }
        : { items: [first], page: { has_more: true, cursor: 'next' } },
    ),
  );
  const { router, history } = await mount(
    `/integration/evidence?managedSystem=${MS}&source=note&q=다운로드&cursor=next&selected=${ID}`,
  );
  await screen.findByRole('button', { name: /월간 다운로드/ });
  await screen.findByRole('link', { name: 'Finding 보기' });
  const start = screen.getByRole('button', { name: '처음부터 보기' });
  expect(
    start.compareDocumentPosition(screen.getByRole('button', { name: /월간 다운로드/ })) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(start);
  await screen.findByRole('button', { name: /첫 페이지 다운로드 메모/ });
  expect(router.state.location.search).toEqual({
    managedSystem: MS,
    source: 'note',
    q: '다운로드',
    selected: ID,
  });
  expect(screen.queryByRole('button', { name: '처음부터 보기' })).toBeNull();
  await screen.findByRole('link', { name: 'Finding 보기' });
  await act(async () => history.back());
  await screen.findByRole('button', { name: /월간 다운로드/ });
  expect(router.state.location.search.cursor).toBe('next');
  expect(screen.getByRole('button', { name: '처음부터 보기' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /첫 페이지 다운로드 메모/ })).toBeNull();
});
it.each(['success', 'failure'] as const)(
  'keeps a fresh page-two chain while loading page three (%s)',
  async (outcome) => {
    const third = {
      ...item,
      id: '44444444-4444-4444-8444-444444444444',
      quote_or_summary: '세 번째 페이지 메모',
    };
    let settle!: (value: Response) => void;
    installFetch((url) =>
      url.searchParams.get('cursor') === 'page-two'
        ? response({ items: [item], page: { has_more: true, cursor: 'page-three' } })
        : new Promise<Response>((resolve) => {
            settle = resolve;
          }),
    );
    const { router } = await mount('/integration/evidence?cursor=page-two');
    await screen.findByRole('button', { name: /월간 다운로드/ });
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(settle).toBeTypeOf('function'));
    expect(router.state.location.search.cursor).toBe('page-three');
    expect(screen.getByRole('button', { name: /월간 다운로드/ })).toBeVisible();
    expect(screen.getByRole('button', { name: '더 보기' })).toHaveAttribute('aria-disabled', 'true');
    await act(async () => {
      settle(
        outcome === 'failure'
          ? response({ code: 'internal.unexpected' }, 500)
          : response({ items: [third], page: { has_more: false } }),
      );
    });
    if (outcome === 'failure') {
      await screen.findByText('다음 근거를 불러오지 못했습니다.');
      expect(screen.getByRole('button', { name: /월간 다운로드/ })).toBeVisible();
      expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull();
      const failedRequest = settle;
      fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      await waitFor(() => expect(settle).not.toBe(failedRequest));
      expect(router.state.location.search.cursor).toBe('page-three');
      expect(screen.getByRole('button', { name: /월간 다운로드/ })).toBeVisible();
      await act(async () => {
        settle(response({ items: [third], page: { has_more: false } }));
      });
    }
    await screen.findByRole('button', { name: /세 번째 페이지 메모/ });
    expect(screen.getAllByRole('button', { name: /월간 다운로드|세 번째 페이지 메모/ })).toEqual([
      screen.getByRole('button', { name: /월간 다운로드/ }),
      screen.getByRole('button', { name: /세 번째 페이지 메모/ }),
    ]);
    expect(screen.queryByText('다음 근거를 불러오지 못했습니다.')).toBeNull();
    expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull();
  },
);
it.each([500, 422])('keeps first-page rows on page-two %s and retries the failed cursor', async (status) => {
  let fail = true;
  const second = {
    ...item,
    id: '44444444-4444-4444-8444-444444444444',
    quote_or_summary: '다음 페이지 메모',
  };
  installFetch((url) =>
    url.searchParams.has('cursor')
      ? fail
        ? response({ code: status === 422 ? 'validation.failed' : 'internal.unexpected' }, status)
        : response({ items: [second], page: { has_more: false } })
      : response({ items: [item], page: { has_more: true, cursor: 'next' } }),
  );
  await mount();
  fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
  await screen.findByText('다음 근거를 불러오지 못했습니다.');
  expect(screen.getByRole('button', { name: /월간 다운로드/ })).toBeVisible();
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await screen.findByRole('button', { name: /다음 페이지 메모/ });
  expect(screen.getByRole('button', { name: /월간 다운로드/ })).toBeVisible();
});
it.each([404, 403])('shows explicit selected %s without opening a substitute', async (status) => {
  installFetch(undefined, () =>
    response({ code: status === 404 ? 'not_found.record' : 'permission.denied' }, status),
  );
  await mount(`/integration/evidence?selected=${ID}`);
  await waitFor(() =>
    expect(
      screen
        .getByTestId('evidence-panel')
        .querySelector(status === 404 ? '[data-variant="error"]' : '[data-state="denied"]'),
    ).not.toBeNull(),
  );
  expect(screen.queryByRole('link', { name: 'Finding 보기' })).toBeNull();
});
it('closes with replace, preserves filters and cursor, and returns keyboard focus to the originating row', async () => {
  installFetch();
  const { router, history } = await mount(
    `/integration/evidence?managedSystem=${MS}&source=note&q=다운로드&cursor=saved`,
  );
  const user = userEvent.setup();
  const row = await screen.findByRole('button', { name: /월간 다운로드/ });
  row.focus();
  await user.keyboard('{Enter}');
  await screen.findByRole('link', { name: 'Finding 보기' });
  await user.click(screen.getByRole('button', { name: '패널 닫기' }));
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(router.state.location.search).toMatchObject({
    managedSystem: MS,
    source: 'note',
    q: '다운로드',
    cursor: 'saved',
  });
  expect(router.state.location.search.selected).toBeUndefined();
  await act(async () => history.back());
  expect(router.state.location.search.selected).toBeUndefined();
});
it('closes a direct selection with no originating row and focuses search once', async () => {
  installFetch(() => response({ items: [], page: { has_more: false } }));
  await mount(`/integration/evidence?selected=${ID}`);
  await screen.findByRole('link', { name: 'Finding 보기' });
  fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('searchbox')));
});
it('drops invalid URL keys independently and trims a valid query', async () => {
  installFetch();
  const { router } = await mount(
    '/integration/evidence?source=invalid&managedSystem=invalid&selected=invalid&q=%20다운로드%20&cursor=saved&unknown=value',
  );
  await screen.findByRole('button', { name: /월간 다운로드/ });
  expect(router.state.location.search).toMatchObject({ q: '다운로드', cursor: 'saved' });
  expect(router.state.location.search.selected).toBeUndefined();
  expect(router.state.location.search.source).toBeUndefined();
});

it.each(['source', 'q', 'scope'] as const)(
  'clears cursor and reconciles safe detail on %s changes',
  async (filter) => {
    installFetch();
    const { router } = await mount(
      `/integration/evidence?selected=${ID}&source=note&cursor=saved&managedSystem=${MS}`,
    );
    await screen.findByRole('link', { name: 'Finding 보기' });
    if (filter === 'source')
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'VOC' }), { button: 0 });
    else if (filter === 'q') {
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: '없는 검색어' } });
      fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });
    } else
      await act(async () =>
        router.navigate({
          to: '/integration/evidence',
          search: { selected: ID, managedSystem: PARENT },
        }),
      );
    await screen.findByText('선택한 근거가 현재 조건에 맞지 않습니다.');
    expect(router.state.location.search.cursor).toBeUndefined();
    expect(screen.queryByRole('link', { name: 'Finding 보기' })).toBeNull();
  },
);
it('never redisplays a deferred old-scope quote/source after new scope denial', async () => {
  let settleList!: (value: Response) => void;
  let settleDetail!: (value: Response) => void;
  const pendingList = new Promise<Response>((resolve) => {
    settleList = resolve;
  });
  const pendingDetail = new Promise<Response>((resolve) => {
    settleDetail = resolve;
  });
  const old = getEvidenceInventoryResponseSchema.parse({
    ...item,
    source_type: 'voc',
    source: {
      id: PARENT,
      display_id: 'VOC-77',
      title: '이전 범위 원본',
      route: `/vocs?selected=${PARENT}`,
    },
  });
  installFetch(
    (url) =>
      url.searchParams.get('managed_system_id') === MS
        ? pendingList
        : response({ code: 'permission.denied' }, 403),
    () => pendingDetail,
  );
  const { router } = await mount(`/integration/evidence?managedSystem=${MS}&selected=${ID}`);
  await waitFor(() =>
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([url]) => String(url).includes(`/evidence-highlights/${ID}`)),
    ).toBe(true),
  );
  const oldSignals = vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).startsWith('/evidence-highlights'))
    .map(([, init]) => init?.signal);
  await act(async () =>
    router.navigate({ to: '/integration/evidence', search: { managedSystem: PARENT } }),
  );
  await waitFor(() => expect(document.querySelector('[data-state="denied"]')).not.toBeNull());
  expect(oldSignals.every((signal) => signal?.aborted)).toBe(true);
  await act(async () => {
    settleList(
      response(
        listEvidenceInventoryResponseSchema.parse({ items: [old], page: { has_more: false } }),
      ),
    );
    settleDetail(response(old));
    await Promise.all([pendingList, pendingDetail]);
  });
  expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
  expect(screen.queryByText(/이전 범위 원본/)).toBeNull();
});
it.each(['withheld', 'missing', 'denied'] as const)(
  'clears previously displayed quote/source after source becomes %s',
  async (state) => {
    let revoked = false;
    const voc = getEvidenceInventoryResponseSchema.parse({
      ...item,
      source_type: 'voc',
      source: {
        id: PARENT,
        display_id: 'VOC-77',
        title: '비공개 원본 제목',
        route: `/vocs?selected=${PARENT}`,
      },
    });
    if (voc.source_type !== 'voc') throw new Error('Expected VOC fixture');
    const { quote_or_summary: _quote, source: _source, ...metadata } = voc;
    const safe = getEvidenceInventoryResponseSchema.parse({
      ...metadata,
      content_state: 'withheld',
    });
    const other = { ...item, id: PARENT, quote_or_summary: '다른 근거 메모' };
    installFetch(
      () => response({ items: [revoked ? safe : voc, other], page: { has_more: false } }),
      () =>
        revoked && state !== 'withheld'
          ? response(
              { code: state === 'missing' ? 'not_found.record' : 'permission.denied' },
              state === 'missing' ? 404 : 403,
            )
          : response(revoked ? safe : voc),
    );
    const originalFetch = fetch;
    vi.stubGlobal('fetch', (input: string) =>
      input === `/evidence-highlights/${PARENT}`
        ? Promise.resolve(response(other))
        : originalFetch(input),
    );
    const { client } = await mount(`/integration/evidence?selected=${ID}`);
    await screen.findByRole('link', { name: 'Finding 보기' });
    expect(screen.getAllByText(/비공개 원본 제목/).length).toBeGreaterThan(0);
    revoked = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['evidence-inventory'] });
    });
    if (state === 'denied') {
      await waitFor(() => expect(document.querySelector('[data-state="denied"]')).not.toBeNull());
    } else
      await screen.findAllByText(
        state === 'missing'
          ? '선택한 근거를 찾을 수 없습니다.'
          : '원본 접근 권한 또는 승인 상태가 변경되어 내용을 표시할 수 없습니다.',
      );
    expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
    expect(screen.queryByText(/비공개 원본 제목/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    await waitFor(() => expect(screen.queryByTestId('evidence-panel')).toBeNull());
    expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
    expect(screen.queryByText(/비공개 원본 제목/)).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /다른 근거 메모/ }));
    await screen.findByRole('link', { name: 'Finding 보기' });
    expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
    expect(screen.queryByText(/비공개 원본 제목/)).toBeNull();
  },
);
it('re-checks source permission on every tab return, in the list and the detail', async () => {
  let revoked = false;
  const voc = getEvidenceInventoryResponseSchema.parse({
    ...item,
    source_type: 'voc',
    source: { id: PARENT, display_id: 'VOC-77', title: '비공개 원본 제목', route: `/vocs?selected=${PARENT}` },
  });
  if (voc.source_type !== 'voc') throw new Error('Expected VOC fixture');
  const { quote_or_summary: _quote, source: _source, ...metadata } = voc;
  const safe = getEvidenceInventoryResponseSchema.parse({ ...metadata, content_state: 'withheld' });
  // A second, unselected row: only the list query can hide its text, so the list and the detail are checked separately.
  const other = getEvidenceInventoryResponseSchema.parse({ ...voc, id: PARENT, quote_or_summary: '선택 안 한 비공개 메모' });
  const otherSafe = getEvidenceInventoryResponseSchema.parse({ ...safe, id: PARENT });
  installFetch(
    () => response({ items: revoked ? [safe, otherSafe] : [voc, other], page: { has_more: false } }),
    () => response(revoked ? safe : voc),
  );
  // The app's shared feature client: its default must keep reading on every tab return, so a withdrawn source disappears.
  await mount(`/integration/evidence?selected=${ID}`, createFeatureQueryClient());
  await screen.findByRole('link', { name: 'Finding 보기' });
  expect(screen.getAllByText(/비공개 원본 제목/).length).toBeGreaterThan(0);
  expect(screen.getByText(/선택 안 한 비공개 메모/)).toBeVisible();
  revoked = true;
  try {
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(screen.queryByText(/비공개 원본 제목/)).toBeNull());
    await waitFor(() => expect(screen.queryByText(/선택 안 한 비공개 메모/)).toBeNull());
    expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
  } finally {
    focusManager.setFocused(undefined);
  }
});
it('keeps a focused Evidence search draft and selection through a session reread failure', async () => {
  let outage = false;
  installFetch(undefined, undefined, () => outage ? response({ code: 'internal.unexpected' }, 503) : undefined);
  const { client } = await mount();
  fireEvent.click(await screen.findByRole('button', { name: /월간 다운로드/ }));
  await screen.findByRole('link', { name: 'Finding 보기' });
  const search = screen.getByRole('searchbox');
  search.focus();
  fireEvent.change(search, { target: { value: '미완성 검색' } });
  outage = true;
  await act(() => client.refetchQueries({ queryKey: ['me'], exact: true }));
  expect(search).toBeVisible();
  expect(search).toHaveValue('미완성 검색');
  expect(search).toHaveFocus();
  expect(screen.getByRole('link', { name: 'Finding 보기' })).toBeVisible();
  outage = false;
  await act(() => client.refetchQueries({ queryKey: ['me'], exact: true }));
  expect(search).toBeVisible();
  expect(search).toHaveValue('미완성 검색');
  expect(search).toHaveFocus();
});

it('resets draft, selection focus lifetime and old caches when the session changes', async () => {
  let block = false;
  installFetch(() =>
    block
      ? response({ code: 'permission.denied' }, 403)
      : response({ items: [item], page: { has_more: false } }),
  );
  const { client } = await mount();
  const row = await screen.findByRole('button', { name: /월간 다운로드/ });
  fireEvent.click(row);
  await screen.findByRole('link', { name: 'Finding 보기' });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '미완성 비공개 검색' } });
  block = true;
  await act(async () => {
    client.setQueryData(['me'], {
      actor: { id: 'other', role_level: 'user' },
      workspace_id: 'other',
    });
  });
  await waitFor(() => expect(document.querySelector('[data-state="denied"]')).not.toBeNull());
  // A denied list read hides the search (#2677); the draft must not return with it.
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
  block = false;
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['evidence-inventory'] });
  });
  expect(await screen.findByRole('searchbox')).toHaveValue('');
  await waitFor(() =>
    expect(
      client
        .getQueryCache()
        .findAll({ queryKey: ['evidence-inventory'] })
        .some((query) =>
          query.queryKey.some(
            (value) => typeof value === 'string' && value.startsWith('workspace:actor:admin:'),
          ),
        ),
    ).toBe(false),
  );
});
it.each([false, true])('shows true-empty versus filtered-empty (filtered=%s)', async (filtered) => {
  installFetch(() => response({ items: [], page: { has_more: false } }));
  await mount(filtered ? '/integration/evidence?q=없음' : '/integration/evidence');
  await screen.findByText(
    filtered ? '조건에 맞는 근거가 없습니다.' : '표시할 근거가 없습니다.',
  );
  expect(screen.queryByText('0')).toBeNull();
});
it.each(['q-only', 'source-only'] as const)(
  'offers no all-source search without both a source and a query (%s)',
  async (state) => {
    installFetch(() => response({ items: [], page: { has_more: false } }));
    await mount(
      state === 'q-only' ? '/integration/evidence?q=없음' : '/integration/evidence?source=voc',
    );
    await screen.findByText('조건에 맞는 근거가 없습니다.');
    expect(screen.queryByRole('button', { name: '전체에서 검색' })).toBeNull();
    expect(screen.getByRole('button', { name: '조건 초기화' })).toBeVisible();
  },
);
it('widens a source-scoped empty result to all sources and keeps the query and scope', async () => {
  const requests: URL[] = [];
  installFetch((url) => {
    requests.push(url);
    return url.searchParams.has('source_type')
      ? response({ items: [], page: { has_more: false } })
      : response(
          listEvidenceInventoryResponseSchema.parse({ items: [item], page: { has_more: false } }),
        );
  });
  const { router } = await mount(`/integration/evidence?managedSystem=${MS}&source=voc&q=다운로드`);
  fireEvent.click(await screen.findByRole('button', { name: '전체에서 검색' }));
  await screen.findByRole('button', { name: /월간 다운로드/ });
  expect(router.state.location.search).toEqual({ managedSystem: MS, q: '다운로드' });
  const wide = requests.at(-1);
  expect(wide?.searchParams.get('q')).toBe('다운로드');
  expect(wide?.searchParams.get('managed_system_id')).toBe(MS);
  expect(wide?.searchParams.has('source_type')).toBe(false);
  expect(wide?.searchParams.has('cursor')).toBe(false);
  expect(screen.queryByRole('button', { name: '전체에서 검색' })).toBeNull();
  expect(screen.queryByRole('button', { name: '조건 초기화' })).toBeNull();
});
it('restores the scoped empty result when going Back after the all-source search', async () => {
  installFetch((url) =>
    url.searchParams.has('source_type')
      ? response({ items: [], page: { has_more: false } })
      : response(
          listEvidenceInventoryResponseSchema.parse({ items: [item], page: { has_more: false } }),
        ),
  );
  const { router, history } = await mount('/integration/evidence?source=voc&q=다운로드');
  fireEvent.click(await screen.findByRole('button', { name: '전체에서 검색' }));
  await screen.findByRole('button', { name: /월간 다운로드/ });
  expect(router.state.location.search).toEqual({ q: '다운로드' });
  await act(async () => history.back());
  expect(router.state.location.search).toEqual({ source: 'voc', q: '다운로드' });
  await screen.findByText('조건에 맞는 근거가 없습니다.');
  expect(screen.getByRole('button', { name: '전체에서 검색' })).toBeVisible();
});
it('retries first-page failure into a real successful inventory', async () => {
  let fail = true;
  installFetch(() =>
    fail
      ? response({ code: 'internal.unexpected' }, 500)
      : response({ items: [item], page: { has_more: false } }),
  );
  await mount();
  await screen.findByText('근거를 불러오지 못했습니다.');
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await screen.findByRole('button', { name: /월간 다운로드/ });
});
it('clears old quotes and local draft on permission invalidation, including a failed reauthorization', async () => {
  let fail = false;
  installFetch(() =>
    fail
      ? response({ code: 'permission.denied' }, 403)
      : response({ items: [item], page: { has_more: false } }),
  );
  const { client } = await mount();
  await screen.findByRole('button', { name: /월간 다운로드/ });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '미완성 검색' } });
  fail = true;
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['evidence-inventory'] });
  });
  await waitFor(() => expect(document.querySelector('[data-state="denied"]')).not.toBeNull());
  // A denied list read hides the search (#2677); the draft must not return with it.
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
  fail = false;
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['evidence-inventory'] });
  });
  expect(await screen.findByRole('searchbox')).toHaveValue('');
});
it('keeps only pages through the restored cursor when going Back from page two', async () => {
  const second = { ...item, id: PARENT, quote_or_summary: '뒤 페이지 전용 메모' };
  installFetch((url) =>
    response(
      url.searchParams.has('cursor')
        ? { items: [second], page: { has_more: false } }
        : { items: [item], page: { has_more: true, cursor: 'next' } },
    ),
  );
  const { history } = await mount();
  fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
  await screen.findByRole('button', { name: /뒤 페이지 전용 메모/ });
  await act(async () => history.back());
  await screen.findByRole('button', { name: '더 보기' });
  expect(screen.queryByRole('button', { name: /뒤 페이지 전용 메모/ })).toBeNull();
});
it.each(
  (['withheld', 'missing', 'denied'] as const).flatMap((state) =>
    (['close', 'select'] as const).flatMap((transition) =>
      (['closed-refetch', 'other-refetch', 'history'] as const).map((restore) => ({
        state,
        transition,
        restore,
      })),
    ),
  ),
)(
  'keeps direct $state withdrawal after $transition through $restore before the list catches up',
  async ({ state, transition, restore }) => {
    let revoke = false;
    let settleList: (() => void) | undefined;
    let deferList = false;
    const voc = getEvidenceInventoryResponseSchema.parse({
      ...item,
      source_type: 'voc',
      source: {
        id: PARENT,
        display_id: 'VOC-77',
        title: '철회된 원본 제목',
        route: `/vocs?selected=${PARENT}`,
      },
    });
    if (voc.source_type !== 'voc') throw new Error('Expected VOC fixture');
    const { quote_or_summary: _quote, source: _source, ...metadata } = voc;
    const safe = getEvidenceInventoryResponseSchema.parse({
      ...metadata,
      content_state: 'withheld',
    });
    const other = { ...item, id: PARENT, quote_or_summary: '다른 근거 메모' };
    installFetch(
      () => {
        const result = response({ items: [voc, other], page: { has_more: false } });
        return deferList
          ? new Promise<Response>((resolve) => {
              settleList = () => resolve(result);
            })
          : result;
      },
      () =>
        revoke && state !== 'withheld'
          ? response(
              { code: state === 'missing' ? 'not_found.record' : 'permission.denied' },
              state === 'missing' ? 404 : 403,
            )
          : response(revoke ? safe : voc),
    );
    const originalFetch = fetch;
    vi.stubGlobal('fetch', (input: string) =>
      input === `/evidence-highlights/${PARENT}`
        ? Promise.resolve(response(other))
        : originalFetch(input),
    );
    const { client, router, history } = await mount(`/integration/evidence?selected=${ID}`);
    await screen.findByRole('link', { name: 'Finding 보기' });
    revoke = true;
    await act(async () => {
      await client.invalidateQueries({ predicate: (query) => query.queryKey.includes('detail') });
    });
    if (state === 'denied') {
      await waitFor(() => expect(document.querySelector('[data-state="denied"]')).not.toBeNull());
    } else {
      await screen.findAllByText(
        state === 'missing'
          ? '선택한 근거를 찾을 수 없습니다.'
          : '원본 접근 권한 또는 승인 상태가 변경되어 내용을 표시할 수 없습니다.',
      );
    }
    expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
    expect(screen.queryByText(/철회된 원본 제목/)).toBeNull();
    if (transition === 'close') {
      fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
      await waitFor(() => expect(screen.queryByTestId('evidence-panel')).toBeNull());
      expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
      expect(screen.queryByText(/철회된 원본 제목/)).toBeNull();
      fireEvent.click(await screen.findByRole('button', { name: /다른 근거 메모/ }));
    } else {
      await act(async () =>
        router.navigate({ to: '/integration/evidence', search: { selected: PARENT } }),
      );
    }
    await screen.findByRole('link', { name: 'Finding 보기' });
    expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
    expect(screen.queryByText(/철회된 원본 제목/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    await waitFor(() => expect(screen.queryByTestId('evidence-panel')).toBeNull());
    expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
    expect(screen.queryByText(/철회된 원본 제목/)).toBeNull();
    if (restore === 'other-refetch') {
      fireEvent.click(await screen.findByRole('button', { name: /다른 근거 메모/ }));
      await screen.findByRole('link', { name: 'Finding 보기' });
    }
    if (restore === 'history') {
      await act(async () =>
        router.navigate({ to: '/integration/evidence', search: { cursor: 'stale-page' } }),
      );
      await screen.findByRole('button', { name: /다른 근거 메모/ });
      await act(async () => history.back());
      await waitFor(() => expect(router.state.location.search.cursor).toBeUndefined());
      await screen.findByRole('button', { name: /다른 근거 메모/ });
      expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
      expect(screen.queryByText(/철회된 원본 제목/)).toBeNull();
      await act(async () => history.forward());
      await waitFor(() => expect(router.state.location.search.cursor).toBe('stale-page'));
    } else {
      deferList = true;
      let refetch!: Promise<void>;
      await act(async () => {
        refetch = client.invalidateQueries({
          predicate: (query) => query.queryKey.includes('list'),
        });
      });
      await waitFor(() => expect(settleList).toBeTypeOf('function'));
      expect(screen.getByRole('button', { name: /다른 근거 메모/ })).toBeVisible();
      await act(async () => {
        settleList?.();
        await refetch;
      });
    }
    await screen.findByRole('button', { name: /다른 근거 메모/ });
    await waitFor(() => expect(client.isFetching({ queryKey: ['evidence-inventory'] })).toBe(0));
    expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
    expect(screen.queryByText(/철회된 원본 제목/)).toBeNull();
    const withheldRow = screen.queryByRole('button', {
      name: /원본 접근 권한 또는 승인 상태가 변경되어 내용을 표시할 수 없습니다/,
    });
    // A list that came after the item's own answer still names it, so its row stays without the text, also where that answer was 403 or 404.
    expect(withheldRow).toBeVisible();

    deferList = false;
    if (restore === 'other-refetch') {
      // The mark belongs to the item, so another filter does not bring the text back either.
      await act(async () =>
        router.navigate({ to: '/integration/evidence', search: { q: '다운로드' } }),
      );
      await screen.findByRole('button', { name: /다른 근거 메모/ });
      await waitFor(() => expect(client.isFetching({ queryKey: ['evidence-inventory'] })).toBe(0));
      expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
      expect(screen.queryByText(/철회된 원본 제목/)).toBeNull();
    }
    if (restore !== 'history') {
      revoke = false;
      await act(async () =>
        router.navigate({
          to: '/integration/evidence',
          search: (previous: Record<string, unknown>) => ({ ...previous, selected: ID }),
        }),
      );
      await screen.findByRole('link', { name: 'Finding 보기' });
      fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
      await waitFor(() => expect(screen.queryByTestId('evidence-panel')).toBeNull());
    } else {
      await act(async () => {
        client.setQueryData(['me'], {
          actor: { id: 'other', role_level: 'admin' },
          workspace_id: 'workspace',
        });
      });
    }
    await screen.findByRole('button', { name: /월간 다운로드가 느려졌습니다/ });
    expect(screen.getByText(/철회된 원본 제목/)).toBeVisible();
  },
);
it('keeps initial pending reads distinct from empty and error', async () => {
  let settle!: (value: Response) => void;
  installFetch(
    () =>
      new Promise<Response>((resolve) => {
        settle = resolve;
      }),
  );
  await mount();
  await waitFor(() => expect(settle).toBeTypeOf('function'));
  await screen.findByRole('status', { name: '근거 확인 중…' });
  expect(screen.queryByText('표시할 근거가 없습니다.')).toBeNull();
  await act(async () => {
    settle(response({ items: [], page: { has_more: false } }));
  });
  await screen.findByText('표시할 근거가 없습니다.');
});
it('rejects a malformed inventory payload instead of rendering unparsed content', async () => {
  installFetch(() =>
    response({
      items: [{ ...item, response_id: 'private', quote_or_summary: '숨겨진 서버 오류 텍스트' }],
      page: { has_more: false },
    }),
  );
  await mount();
  await screen.findByText('근거를 불러오지 못했습니다.');
  expect(screen.queryByText('숨겨진 서버 오류 텍스트')).toBeNull();
});

it('replaces a rejected first-page cursor with the first page and retains filters', async () => {
  installFetch((url) =>
    url.searchParams.has('cursor')
      ? response(
          {
            code: 'validation.failed',
            detail: {
              fields: [{ path: ['cursor'], code: 'invalid_cursor' }],
            },
          },
          422,
        )
      : response({ items: [item], page: { has_more: false } }),
  );
  const { router, history } = await mount(
    `/integration/evidence?cursor=rejected&source=note&q=다운로드&managedSystem=${MS}&selected=${ID}`,
  );
  await screen.findByRole('button', { name: /월간 다운로드/ });
  expect(router.state.location.search).toMatchObject({
    source: 'note',
    q: '다운로드',
    managedSystem: MS,
    selected: ID,
  });
  expect(router.state.location.search.cursor).toBeUndefined();
  await act(async () => history.back());
  expect(router.state.location.search.cursor).toBeUndefined();
  expect(screen.queryByText('근거를 불러오지 못했습니다.')).toBeNull();
});

it('shows only the denial card on a list permission denial (#2677)', async () => {
  installFetch(() => response({ code: 'permission.denied' }, 403));
  await mount();
  await screen.findByText(
    '근거 목록을 볼 권한이 없습니다.',
  );
  // Source tabs, search, refresh and the description row cannot act on a denied list read.
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.queryByRole('button', { name: '새로고침' })).toBeNull();
  expect(screen.queryByText('Finding에 저장된 근거를 찾습니다.')).toBeNull();
});
it('moves focus from the removed search to the denial card (#2677)', async () => {
  let fail = false;
  installFetch(() =>
    fail ? response({ code: 'permission.denied' }, 403) : response({ items: [item], page: { has_more: false } }),
  );
  const { client } = await mount();
  await screen.findByRole('button', { name: /월간 다운로드/ });
  screen.getByRole('searchbox').focus();
  fail = true;
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['evidence-inventory'] });
  });
  const message = await screen.findByText('근거 목록을 볼 권한이 없습니다.');
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  expect(document.activeElement?.contains(message) || message.closest('[tabindex="-1"]')?.contains(document.activeElement)).toBe(true);
});
it('keeps the list controls when only the selected detail is denied (#2677)', async () => {
  installFetch(undefined, () => response({ code: 'permission.denied' }, 403));
  await mount(`/integration/evidence?selected=${ID}`);
  await waitFor(() =>
    expect(screen.getByTestId('evidence-panel').querySelector('[data-state="denied"]')).not.toBeNull(),
  );
  expect(screen.getByRole('tablist')).toBeInTheDocument();
  expect(screen.getByRole('searchbox')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '새로고침' })).toBeInTheDocument();
});

it('shows a retryable error, not a permission denial, when the selected detail answers 401 (#4342)', async () => {
  let refused = true;
  installFetch(undefined, () => refused ? response({ code: 'auth.session_invalid' }, 401) : response(item));
  await mount(`/integration/evidence?selected=${ID}`);
  const panel = await screen.findByTestId('evidence-panel');
  const retry = await within(panel).findByRole('button', { name: '다시 시도' });
  expect(document.querySelector('[data-state="denied"]')).toBeNull();
  expect(screen.getByRole('button', { name: '새로고침' })).toBeEnabled();
  refused = false; // the same user had already signed in again
  fireEvent.click(retry);
  expect(await within(panel).findByRole('link', { name: 'Finding 보기' })).toBeInTheDocument();
});

it('reads a failed catalog again when a selected-detail denial mounts and names the archive (#2768)', async () => {
  installFetch(undefined, () => response({ code: 'permission.denied' }, 403));
  const baseFetch = fetch;
  const catalogRead = vi.fn(() =>
    Promise.resolve(response({ items: [{ id: MS, name: '보관 시스템', archived_at: '2026-01-01T00:00:00Z' }], total: 1 })),
  );
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname === '/managed-systems') return catalogRead();
    return baseFetch(input, init);
  });
  const { router, client } = await mount(`/integration/evidence?managedSystem=${MS}`);
  await screen.findByRole('button', { name: /월간 다운로드/ });
  await client.prefetchQuery({ queryKey: managedSystemNamesQueryKey, queryFn: () => Promise.reject(new Error('catalog down')) });
  expect(catalogRead).not.toHaveBeenCalled();

  await act(async () => router.navigate({ to: '/integration/evidence', search: { managedSystem: MS, selected: ID } }));

  expect(await screen.findByText(PERMISSION_BLOCKED_REASONS.archivedSystem)).toBeInTheDocument();
  expect(catalogRead).toHaveBeenCalledTimes(1);
});

it.each([403, 200])('closes open Evidence when the list scope is confirmed blocked (%s)', async (status) => {
  let resolvePermission!: (value: Response) => void;
  const permission = new Promise<Response>((resolve) => { resolvePermission = resolve; });
  installFetch((url) => {
    if (url.searchParams.get('managed_system_id') !== PARENT) {
      return response({ items: [item], page: { has_more: false } });
    }
    return status === 403
      ? response({ code: 'permission.denied' }, 403)
      : response({ items: [], page: { has_more: false } });
  });
  const baseFetch = fetch;
  const permissionRead = vi.fn(() => permission);
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname === '/me/permissions/check') return permissionRead();
    if (pathname === '/managed-systems') return Promise.resolve(response({ items: [] }));
    return baseFetch(input, init);
  });
  const { router } = await mount(`/integration/evidence?managedSystem=${MS}&source=note&selected=${ID}`);
  await screen.findByRole('link', { name: 'Finding 보기' });
  await act(async () => router.navigate({
    to: '/integration/evidence',
    search: { managedSystem: PARENT, source: 'note', selected: ID },
  }));
  if (status === 200) {
    await waitFor(() => expect(permissionRead).toHaveBeenCalledOnce());
    expect(router.state.location.search.selected).toBe(ID);
    expect(screen.getByTestId('evidence-panel')).toBeInTheDocument();
    resolvePermission(response({ state: 'blocked_non_requestable', decision: { allow: false } }));
  }
  await screen.findByText('근거 목록을 볼 권한이 없습니다.');
  await waitFor(() => expect(router.state.location.search.selected).toBeUndefined());
  expect(screen.queryByTestId('evidence-panel')).toBeNull();
  expect(router.state.location.search).toMatchObject({ managedSystem: PARENT, source: 'note' });
  // The rows and the disabled search cannot hold focus: it lands on the denial card, not the body.
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
});

it('keeps the open Evidence selection when the list read loses the session (401)', async () => {
  let parentReads = 0;
  installFetch((url) => {
    if (url.searchParams.get('managed_system_id') !== PARENT) {
      return response({ items: [item], page: { has_more: false } });
    }
    parentReads += 1;
    return response({ code: 'auth.unauthenticated' }, 401);
  });
  const baseFetch = fetch;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname === '/managed-systems') return Promise.resolve(response({ items: [] }));
    return baseFetch(input, init);
  });
  const { router } = await mount(`/integration/evidence?managedSystem=${MS}&source=note&selected=${ID}`);
  await screen.findByRole('link', { name: 'Finding 보기' });
  await act(async () => router.navigate({
    to: '/integration/evidence',
    search: { managedSystem: PARENT, source: 'note', selected: ID },
  }));
  await waitFor(() => expect(parentReads).toBeGreaterThan(0));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(router.state.location.search.selected).toBe(ID);
});

it('offers the permitted host Home when the Evidence list is denied', async () => {
  installFetch(() => response({ code: 'permission.denied' }, 403));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Host() {
    const seam = useHostSeam();
    return <HostSeamProvider value={{
      ...seam, Link: AnchorLink, useSearch: () => ({}), useNavigate: () => () => undefined,
      useAccessRequestState,
      usePermissionLinks: () => ({ permissionHomeHref: '/company/' }),
    }}><EvidenceScreen renderDetail={() => null} /></HostSeamProvider>;
  }
  render(<QueryClientProvider client={client}><Host /></QueryClientProvider>);
  const home = await screen.findByRole('link', { name: '홈으로' });
  expect(home).toHaveAttribute('href', '/company/');
  expect(home).toHaveClass('bg-surface-raised');
  expect(Array.from(home.parentElement?.children ?? [])).toEqual([home, screen.getByRole('link', { name: '내 VOC' })]);
});

// #2639: the same 403 answer gives the same choice as the Finding list.
it.each([
  ['requestable_permission', { code: 'permission.denied', requestable_permission: { permission: 'finding.read', managed_system_id: MS } }],
  ['role_required', { code: 'permission.denied', detail: { reason: 'role_required', minimum_role: 'developer' } }],
] as const)('reads the Evidence list 403 %s like the Finding list', async (kind, body) => {
  installFetch(() => response(body, 403));
  const originalFetch = fetch;
  vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    if (url.pathname === '/permission-requests/mine') return Promise.resolve(response({ requests: [] }));
    if (url.pathname === '/managed-systems') return Promise.resolve(response({ items: [] }));
    return originalFetch(input, init);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const permissionRequestHref = vi.fn(() => '/company/permission-requests');
  function Host() {
    const seam = useHostSeam();
    return <HostSeamProvider value={{
      ...seam, Link: AnchorLink, useSearch: () => ({ managedSystem: MS }), useNavigate: () => () => undefined,
      useAccessRequestState,
      usePermissionLinks: () => ({ permissionRequestHref, permissionHomeHref: '/company/' }),
    }}><EvidenceScreen renderDetail={() => null} /></HostSeamProvider>;
  }
  render(<QueryClientProvider client={client}><Host /></QueryClientProvider>);
  if (kind === 'requestable_permission') {
    expect(await screen.findByRole('link', { name: '권한 요청' })).toHaveAttribute('href', '/company/permission-requests');
    expect(permissionRequestHref).toHaveBeenCalledWith({ capability: 'finding.read', managedSystemId: MS });
  } else {
    expect(await screen.findByText('Developer 이상 역할이 필요합니다.')).toBeInTheDocument();
    expect(screen.getByText('근거 목록을 볼 권한이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '권한 요청' })).toBeNull();
    expect(screen.getByRole('link', { name: '홈으로' })).toHaveAttribute('href', '/company/');
  }
});

it.each(['request_access', 'approved', 'pending_request'] as const)('uses the %s permission for a scoped 200-empty Evidence list', async (state) => {
  installFetch(() => response({ items: [], page: { has_more: false } }));
  const originalFetch = fetch;
  const fetchMock = vi.fn((input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    if (url.pathname === '/me/permissions/check') {
      return Promise.resolve(response({ state, decision: { allow: state === 'approved' } }));
    }
    if (url.pathname === '/permission-requests/mine') return Promise.resolve(response({ requests: [] }));
    if (url.pathname === '/managed-systems') return Promise.resolve(response({ items: [] }));
    return originalFetch(input, init);
  });
  vi.stubGlobal('fetch', fetchMock);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const permissionRequestHref = vi.fn(() => '/company/permission-requests');
  function Host() {
    const seam = useHostSeam();
    return <HostSeamProvider value={{
      ...seam, Link: AnchorLink, useSearch: () => ({ managedSystem: MS }), useNavigate: () => () => undefined,
      useAccessRequestState,
      usePermissionLinks: () => ({ permissionRequestHref, permissionHomeHref: '/company/' }),
    }}><EvidenceScreen renderDetail={() => null} /></HostSeamProvider>;
  }
  render(<QueryClientProvider client={client}><Host /></QueryClientProvider>);

  if (state === 'approved') {
    expect(await screen.findByText('표시할 근거가 없습니다.')).toBeInTheDocument();
    expect(permissionRequestHref).not.toHaveBeenCalled();
  } else if (state === 'pending_request') {
    const status = await screen.findByRole('link', { name: '내 권한 요청 보기' });
    const home = screen.getByRole('link', { name: '홈으로' });
    expect(status).toHaveAttribute('href', '/company/permission-requests');
    expect(status).toHaveClass('bg-surface-raised');
    expect(home).toHaveClass('bg-surface-raised');
    expect(Array.from(status.parentElement?.children ?? [])).toEqual([status, home, screen.getByRole('link', { name: '내 VOC' })]);
    expect(screen.queryByText(/검토 중/)).not.toBeInTheDocument();
    expect(screen.getByText('보낸 권한 요청을 검토하고 있습니다.')).toBeInTheDocument();
    expect(screen.getByText('근거 목록을 볼 권한이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/권한 요청이 필요합니다/)).not.toBeInTheDocument();
    expect(permissionRequestHref).toHaveBeenCalledWith({});
  } else {
    const request = await screen.findByRole('link', { name: '권한 요청' });
    const home = screen.getByRole('link', { name: '홈으로' });
    expect(request).toHaveAttribute('href', '/company/permission-requests');
    expect(request).toHaveClass('bg-accent-primary');
    expect(home).toHaveClass('bg-surface-raised');
    expect(Array.from(request.parentElement?.children ?? [])).toEqual([request, home, screen.getByRole('link', { name: '내 VOC' })]);
    expect(permissionRequestHref).toHaveBeenCalledWith({ capability: 'finding.read', managedSystemId: MS });
    expect(screen.queryByText('표시할 근거가 없습니다.')).not.toBeInTheDocument();
  }
  expect(fetchMock.mock.calls.filter(([input]) => input.startsWith('/me/permissions/check'))).toEqual([
    [`/me/permissions/check?capability=finding.read&managed_system_id=${MS}`, expect.any(Object)],
  ]);
});

it.each([false, true])('restores focus on refreshed Evidence denial only if the request owned it (blurred: %s)', async blurred => {
  installFetch(() => response({ items: [], page: { has_more: false } }));
  const originalFetch = fetch;
  let requestable = true;
  let resolveHistory!: (value: Response) => void;
  const history = new Promise<Response>(resolve => { resolveHistory = resolve; });
  vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => {
    const { pathname } = new URL(input, 'http://localhost');
    if (pathname === '/me/permissions/check') {
      return Promise.resolve(response({
        state: requestable ? 'request_access' : 'blocked_non_requestable', decision: { allow: false },
      }));
    }
    if (pathname === '/permission-requests/mine') return history;
    return originalFetch(input, init);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Host() {
    const seam = useHostSeam();
    return <HostSeamProvider value={{
      ...seam, Link: AnchorLink, useSearch: () => ({ managedSystem: MS }), useNavigate: () => () => undefined,
      useAccessRequestState,
      usePermissionLinks: () => ({ permissionRequestHref: () => '/permission-requests', permissionHomeHref: '/company/' }),
    }}><EvidenceScreen renderDetail={() => null} /></HostSeamProvider>;
  }
  render(<QueryClientProvider client={client}><Host /></QueryClientProvider>);
  const busy = await screen.findByRole('button', { name: '권한 요청' });
  expect(busy).toHaveAttribute('aria-busy', 'true');
  busy.focus();
  if (blurred) busy.blur();
  requestable = false;
  await act(async () => client.refetchQueries({ queryKey: ['permission-check', 'finding.read', MS] }));
  await waitFor(() => expect(busy).not.toBeInTheDocument());
  expect(blurred ? document.body : screen.getByRole('link', { name: '홈으로' })).toHaveFocus();
  resolveHistory(response({ requests: [] }));
});

it('names an archived System instead of a missing permission on a scoped empty Evidence list', async () => {
  installFetch(() => response({ items: [], page: { has_more: false } }));
  const originalFetch = fetch;
  vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    if (url.pathname === '/me/permissions/check') {
      return Promise.resolve(response({ state: 'blocked_non_requestable', decision: { allow: false } }));
    }
    if (url.pathname === '/managed-systems') {
      return Promise.resolve(response({ items: [{ id: MS, name: '보관 시스템', archived_at: '2026-01-01T00:00:00Z' }] }));
    }
    return originalFetch(input, init);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Host() {
    const seam = useHostSeam();
    return <HostSeamProvider value={{
      ...seam, Link: AnchorLink, useSearch: () => ({ managedSystem: MS }), useNavigate: () => () => undefined,
      useAccessRequestState,
      usePermissionLinks: () => ({ permissionHomeHref: '/company/' }),
    }}><EvidenceScreen renderDetail={() => null} /></HostSeamProvider>;
  }
  render(<QueryClientProvider client={client}><Host /></QueryClientProvider>);
  expect(await screen.findByText('보관된 시스템이라 볼 수 없습니다.')).toBeInTheDocument();
  const home = screen.getByRole('link', { name: '홈으로' });
  expect(Array.from(home.parentElement?.children ?? [])).toEqual([home, screen.getByRole('link', { name: '내 VOC' })]);
  expect(screen.queryByText('근거 목록을 볼 권한이 없습니다.')).not.toBeInTheDocument();
  expect(screen.queryByText('필요한 권한')).not.toBeInTheDocument();
});

it.each(['voc', 'note', 'withheld'] as const)(
  'offers a source jump only for readable VOC (%s)',
  async (source) => {
    const { quote_or_summary: _quote, ...metadata } = item;
    const evidence = getEvidenceInventoryResponseSchema.parse(
      source === 'voc'
        ? {
            ...item,
            source_type: 'voc',
            source: {
              id: PARENT,
              display_id: 'VOC-77',
              title: '원본 VOC',
              route: `/vocs?selected=${PARENT}`,
            },
          }
        : source === 'withheld'
          ? { ...metadata, source_type: 'voc', content_state: 'withheld' }
          : item,
    );
    installFetch(
      () => response({ items: [evidence], page: { has_more: false } }),
      () => response(evidence),
    );
    await mount(`/integration/evidence?selected=${ID}`);
    await screen.findByRole('link', { name: 'Finding 보기' });
    const link = screen.queryByRole('link', { name: 'VOC-77 · 원본 VOC' });
    if (source === 'voc') expect(link).toHaveAttribute('href', `/vocs?selected=${PARENT}`);
    else expect(link).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(source === 'voc' ? 2 : 1);
  },
);

it.each([false, true])(
  'keeps rows during manual refresh and reconciles withdrawn content (selected=%s)',
  async (selected) => {
    let refreshing = false;
    let settleList!: (value: Response) => void;
    let settleDetail!: (value: Response) => void;
    const { quote_or_summary: _quote, ...metadata } = item;
    const safe = getEvidenceInventoryResponseSchema.parse({
      ...metadata,
      content_state: 'withheld',
    });
    installFetch(
      () =>
        refreshing
          ? new Promise<Response>((resolve) => {
              settleList = resolve;
            })
          : response({ items: [item], page: { has_more: false } }),
      () =>
        refreshing
          ? new Promise<Response>((resolve) => {
              settleDetail = resolve;
            })
          : response(item),
    );
    await mount(selected ? `/integration/evidence?selected=${ID}` : '/integration/evidence');
    await screen.findByRole('button', { name: /월간 다운로드/ });
    if (selected) await screen.findByRole('link', { name: 'Finding 보기' });
    refreshing = true;
    fireEvent.click(screen.getByRole('button', { name: '새로고침' }));
    await waitFor(() => expect(settleList).toBeTypeOf('function'));
    expect(screen.getByRole('button', { name: /월간 다운로드/ })).toBeVisible();
    await act(async () => {
      settleList(response({ items: [safe], page: { has_more: false } }));
      if (selected) settleDetail(response(safe));
    });
    await screen.findByRole('button', { name: /원본 접근 권한 또는 승인 상태가 변경/ });
    expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
  },
);

it('keeps the selected Evidence and its Finding link when manual refresh fails on the detail', async () => {
  let failDetail = false;
  installFetch(
    () => response({ items: [item], page: { has_more: false } }),
    () => failDetail ? response({ code: 'internal.unexpected' }, 503) : response(item),
  );
  await mount(`/integration/evidence?selected=${ID}`);
  const parentLink = await screen.findByRole('link', { name: 'Finding 보기' });

  failDetail = true;
  fireEvent.click(screen.getByRole('button', { name: '새로고침' }));
  await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.');
  expect(screen.getByRole('link', { name: 'Finding 보기' })).toBe(parentLink);
  expect(parentLink).toBeVisible();
});

it.each([false, true])('refuses Evidence for a different id (reread: %s)', async (reread) => {
  let wrong = !reread;
  installFetch(
    () => response({ items: [], page: { has_more: false } }),
    () => response(wrong ? { ...item, id: PARENT, quote_or_summary: 'Another evidence record' } : item),
  );
  const { client } = await mount(`/integration/evidence?selected=${ID}`);
  if (reread) {
    await screen.findByRole('link', { name: 'Finding 보기' });
    wrong = true;
    await act(() => client.invalidateQueries({ predicate: (query) => query.queryKey.includes('detail') }));
  }
  await screen.findByText(reread ? '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.' : '근거를 불러오지 못했습니다.');
  expect(screen.queryByText('Another evidence record')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Finding 보기' }) !== null).toBe(reread);
});

it('keeps the focused Evidence row when an automatic list refresh fails', async () => {
  let status = 200;
  installFetch(() => status === 200
    ? response({ items: [item], page: { has_more: false } })
    : response({ code: 'internal.unexpected' }, status));
  const { client } = await mount();
  const row = await screen.findByRole('button', { name: /월간 다운로드/ });
  row.focus();
  status = 503;
  await act(() => client.invalidateQueries({ queryKey: ['evidence-inventory'] }));
  await screen.findByRole('button', { name: '다시 시도' });
  expect(row).toBeVisible();
  expect(row).toHaveFocus();
  status = 403;
  await act(() => client.invalidateQueries({ queryKey: ['evidence-inventory'] }));
  await screen.findByText('근거 목록을 볼 권한이 없습니다.');
  status = 503;
  await act(() => client.invalidateQueries({ queryKey: ['evidence-inventory'] }));
  await screen.findByRole('button', { name: '다시 시도' });
  expect(screen.queryByRole('button', { name: /월간 다운로드/ })).toBeNull();
});

it('keeps its list when the reader comes back during an outage, and never the text the item itself withdrew (#5016)', async () => {
  const other = { ...item, id: PARENT, quote_or_summary: '다른 근거 메모' };
  let down = false;
  // The list answers late: it still holds the text after the item said it is gone.
  installFetch(
    () => down ? response({ code: 'internal.unexpected' }, 503) : response({ items: [item, other], page: { has_more: false } }),
    () => response({ code: 'not_found.record' }, 404),
  );
  const client = createFeatureQueryClient();
  const first = await mount('/integration/evidence', client);
  const row = await screen.findByRole('button', { name: new RegExp(item.quote_or_summary as string) });
  fireEvent.click(row);
  await screen.findByText('선택한 근거를 찾을 수 없습니다.');
  await waitFor(() => expect(screen.queryByText(item.quote_or_summary as string)).toBeNull());
  first.unmount();
  down = true;
  await mount('/integration/evidence', client);
  expect(await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /다른 근거 메모/ })).toBeInTheDocument();
  expect(screen.queryByText(item.quote_or_summary as string)).toBeNull();
  // Only a list answer from before the item's own holds it, so it has no row either.
  expect(screen.queryByRole('button', { name: /원본 접근 권한/ })).toBeNull();
  client.clear();
});

it.each([404, 403])('gives an item its own read answered with %s a row without the text once a later list names it, and its text when it opens (#5016)', async (status) => {
  const text = item.quote_or_summary as string;
  const other = { ...item, id: PARENT, quote_or_summary: '다른 근거 메모' };
  let allowed = false;
  installFetch(
    () => response({ items: [item, other], page: { has_more: false } }),
    () => allowed ? response(item) : response({ code: status === 404 ? 'not_found.record' : 'permission.denied', detail: { reason: 'not_reporter' } }, status),
  );
  const { client } = await mount();
  const settled = () => waitFor(() => expect(client.isFetching({ queryKey: ['evidence-inventory'] })).toBe(0));
  const refresh = async () => {
    await act(() => client.invalidateQueries({ predicate: ({ queryKey }) => queryKey.includes('list') }));
    await settled();
  };
  const withheld = () => screen.queryByRole('button', { name: /원본 접근 권한 또는 승인 상태가 변경되어/ });
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(text) }));
  await screen.findByRole('button', { name: '패널 닫기' });
  await settled();
  fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
  await screen.findByRole('button', { name: /다른 근거 메모/ });
  expect(withheld()).toBeNull();
  expect(screen.queryByText(text)).toBeNull();

  await refresh();
  expect(withheld()).toBeVisible();
  expect(screen.queryByText(text)).toBeNull();

  allowed = true;
  fireEvent.click(withheld() as HTMLElement);
  await screen.findByRole('link', { name: 'Finding 보기' });
  fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
  expect(await screen.findByRole('button', { name: new RegExp(text) })).toBeVisible();
  expect(withheld()).toBeNull();
  client.clear();
});

it('keeps an item that is gone away when a further page comes, which does not read the page that holds it again (#5016)', async () => {
  const text = item.quote_or_summary as string;
  const other = { ...item, id: PARENT, quote_or_summary: '다른 근거 메모' };
  const further = { ...item, id: '99999999-9999-4999-8999-999999999999', quote_or_summary: '다음 쪽 근거 메모' };
  installFetch(
    (url) => response(url.searchParams.get('cursor') === 'next'
      ? { items: [further], page: { has_more: false } }
      : { items: [item, other], page: { has_more: true, cursor: 'next' } }),
    () => response({ code: 'not_found.record', detail: {} }, 404),
  );
  const { client } = await mount();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(text) }));
  fireEvent.click(await screen.findByRole('button', { name: '패널 닫기' }));
  await screen.findByRole('button', { name: /다른 근거 메모/ });
  const withheld = () => screen.queryByRole('button', { name: /원본 접근 권한 또는 승인 상태가 변경되어/ });
  expect(withheld()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /더 보기|더 불러오기/ }));
  await screen.findByRole('button', { name: /다음 쪽 근거 메모/ });
  expect(withheld()).toBeNull();
  expect(screen.queryByText(text)).toBeNull();
  client.clear();
});

it('keeps what the own read of an item withdrew under every filter, and takes it back under every filter (#5016)', async () => {
  const { quote_or_summary: _quote, ...metadata } = item;
  const withheld = getEvidenceInventoryResponseSchema.parse({ ...metadata, content_state: 'withheld' });
  const other = { ...item, id: PARENT, quote_or_summary: '다른 근거 메모' };
  let own: unknown = withheld;
  // Every list answer lags behind: it still holds the text.
  installFetch(() => response({ items: [item, other], page: { has_more: false } }), () => response(own));
  const client = createFeatureQueryClient();
  const open = async (url: string) => {
    const view = await mount(url, client);
    await screen.findByRole('button', { name: /다른 근거 메모/ });
    return view;
  };
  const text = item.quote_or_summary as string;
  const all = '/integration/evidence';
  const filtered = `/integration/evidence?source=${item.source_type}`;

  (await open(filtered)).unmount();
  const withdrawing = await open(`${all}?selected=${ID}`);
  await waitFor(() => expect(screen.queryByText(text)).toBeNull());
  withdrawing.unmount();
  const elsewhere = await open(filtered);
  expect(screen.queryByText(text)).toBeNull();
  elsewhere.unmount();

  own = item;
  const restoring = await open(`${filtered}&selected=${ID}`);
  await waitFor(() => expect(screen.getAllByText(text).length).toBeGreaterThan(0));
  restoring.unmount();
  await open(all);
  expect(screen.getAllByText(text).length).toBeGreaterThan(0);
  client.clear();
});
