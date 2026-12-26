import type { VocDetailEnvelope, VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import { type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  type Doc = import('@ap/ui').TipTapDoc;
  const textOf = (doc: Doc | null | undefined) =>
    (doc as { content?: { content?: { text?: string }[] }[] } | null | undefined)?.content?.[0]?.content?.[0]?.text ?? '';
  return {
    ...actual,
    RichEditor: ({ surface, value, onChange }: { surface: string; value?: Doc | null; onChange?: (doc: Doc) => void }) =>
      React.createElement('textarea', {
        'data-testid': `editor-${surface}`,
        value: textOf(value),
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
          onChange?.({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: event.target.value }] }],
          } as Doc),
      }),
  };
});

import { FeatureScreenRoot } from '../../../../global-screens/FeatureScreenRoot';
import type { HostSeam } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { VocDetailPanel } from '../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { PublicVocListScreen } from '../../components/public/PublicVocListScreen';
import { TriageScreen } from '../../components/triage/TriageScreen';
import { InboxScreen } from '../InboxScreen';

const MS_A = '10000000-0000-4000-8000-000000000001';
const VOC_1 = '10000000-0000-4000-8000-000000000101';
const VOC_2 = '10000000-0000-4000-8000-000000000102';
const ME_ID = '10000000-0000-4000-8000-000000000099';
const AT = '2026-11-20T00:00:00.000Z';

const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const listRow = (id: string, title: string): VocListItem => ({
  id,
  display_id: `VOC-${id.slice(-3)}`,
  title,
  primary_managed_system_id: MS_A,
  analytics_area_id: null,
  reporter_id: ME_ID,
  owner_user_id: null,
  owner_team_id: null,
  severity: 'medium',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: AT,
  updated_at: AT,
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
});

const publicRow = (id: string, title: string) => ({
  id,
  display_id: `VOC-${id.slice(-3)}`,
  title,
  managed_system: { id: MS_A, name: '시스템 A' },
  reporter_facing_status: 'received' as const,
  mine: false,
  created_at: AT,
  updated_at: AT,
});

const detailEnvelope = (id: string, title: string): VocDetailEnvelope =>
  ({
    id,
    display_id: `VOC-${id.slice(-3)}`,
    title,
    primary_managed_system_id: MS_A,
    analytics_area_id: null,
    reporter_id: ME_ID,
    owner_user_id: null,
    owner_team_id: null,
    severity: 'medium',
    reporter_facing_status: 'received',
    triage_state: 'untriaged',
    source_context: 'direct_use',
    created_at: AT,
    updated_at: AT,
    similar_count: 0,
    similar: { items: [] },
    description_rich_content: doc(`${title} 본문`),
    next_actions: [],
    next_reporter_states: { allowed: [], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: [],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachments: [],
    attachment_count: 0,
  }) as unknown as VocDetailEnvelope;

const summaryEnvelope = (id: string): VocSummaryEnvelope => ({
  id,
  display_id: `VOC-${id.slice(-3)}`,
  primary_managed_system_id: MS_A,
  reporter_facing_status: 'received',
  created_at: AT,
  permission_decisions: { _self: { state: 'summary_visible' } },
});

const SESSION = {
  actor: { id: ME_ID, external_id: 'op-1', email: 'op@x.test', display_name: '운영자', role_level: 'admin' },
  workspace_id: 'ws-1',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Responder = (url: URL, init?: RequestInit) => Response | Promise<Response>;

let client: QueryClient;
let requestedUrls: Array<{ method: string; url: URL }>;
let currentSearch: Record<string, string>;
let setSearch: (next: Record<string, string>) => void;

function mountScreen(screenEl: React.ReactElement, initial: Record<string, string> = {}) {
  currentSearch = initial;
  function Harness() {
    const [search, set] = React.useState<Record<string, string>>(initial);
    currentSearch = search;
    setSearch = set;
    const host: HostSeam = {
      canLink: () => true,
      Link: ({ to, children, ...rest }) => (
        <a href={to} {...rest}>
          {children}
        </a>
      ),
      useSearch: () => search,
      useNavigate: () => (to) => set(Object.fromEntries(new URL(to, 'http://localhost').searchParams)),
      useHere: () => `/vocs?${new URLSearchParams(search).toString()}`,
      useTitle: () => undefined,
      notify: () => 'notice',
      dismiss: () => undefined,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    return (
      <FeatureScreenRoot client={client} host={host}>
        {screenEl}
      </FeatureScreenRoot>
    );
  }
  return render(<Harness />);
}

function installTransport(handlers: {
  inbox?: Responder;
  triage?: Responder;
  my?: Responder;
  publicList?: Responder;
  detail?: (id: string, url: URL, init?: RequestInit) => Response | Promise<Response>;
  patch?: (id: string, url: URL, init?: RequestInit) => Response | Promise<Response>;
  navCounts?: Responder;
}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const method = (init?.method ?? 'GET').toUpperCase();
      requestedUrls.push({ method, url });

      if (url.pathname === '/me') return json(SESSION);
      if (url.pathname === '/me/permissions/check') return json({ state: 'approved', decision: { allow: true } });
      if (url.pathname === '/me/permissions/scope') return json({ scope: { kind: 'scoped', managed_system_ids: [MS_A] } });
      if (url.pathname === '/nav/counts') return handlers.navCounts ? handlers.navCounts(url, init) : json({ counts: { 'voc.triage': 2 } });
      if (url.pathname === '/vocs/public') {
        return handlers.publicList
          ? handlers.publicList(url, init)
          : json({ items: [publicRow(VOC_1, '첫 번째 VOC'), publicRow(VOC_2, '두 번째 VOC')], page: { has_more: false } });
      }
      if (url.pathname === '/vocs') {
        const view = url.searchParams.get('view');
        if (view === 'inbox' && handlers.inbox) return handlers.inbox(url, init);
        if (view === 'triage' && handlers.triage) return handlers.triage(url, init);
        if (view === 'my' && handlers.my) return handlers.my(url, init);
        return json({ items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } });
      }
      const detailMatch = /^\/vocs\/([^/]+)$/.exec(url.pathname);
      const matchedId = detailMatch?.[1];
      if (matchedId !== undefined) {
        if (method === 'PATCH' && handlers.patch) return handlers.patch(matchedId, url, init);
        if (handlers.detail) return handlers.detail(matchedId, url, init);
        return json(detailEnvelope(matchedId, matchedId === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC'));
      }
      if (url.pathname.endsWith('/recommendations')) return json({ available: false, reason: 'provider_disabled', items: [] });
      if (url.pathname.endsWith('/conversation')) return json({ items: [], page: { has_more: false } });
      if (url.pathname.startsWith('/actors')) return json({ actors: [] });
      if (url.pathname.startsWith('/managed-systems')) return json({ items: [{ id: MS_A, name: '시스템 A', slug: 'sys-a', archived_at: null }] });
      if (url.pathname.startsWith('/analytics-areas')) return json({ items: [] });
      return json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 });
    }),
  );
}

beforeEach(() => {
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  requestedUrls = [];
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

describe('placeholder list drops a refused row immediately', () => {
  it('inbox drops the refused row while a new search request is still pending', async () => {
    const pendingSearch = deferred<Response>();
    let detailStatus = 200;

    installTransport({
      inbox: (url) => {
        if (url.searchParams.get('q') === '검색') return pendingSearch.promise;
        return json({ items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } });
      },
      detail: (id) =>
        detailStatus === 403
          ? json({ code: 'permission.denied', message: 'forbidden' }, 403)
          : json(detailEnvelope(id, '첫 번째 VOC')),
    });

    mountScreen(
      <>
        <InboxScreen view="inbox" renderDetail={() => null} />
        <VocDetailPanel vocId={VOC_1} onClose={() => undefined} />
      </>,
      { view: 'inbox', tab: 'untriaged', selected: VOC_1 },
    );

    const listRegion = await screen.findByRole('region', { name: 'VOC 목록' });
    expect(await within(listRegion).findByText('첫 번째 VOC')).toBeInTheDocument();
    expect(within(listRegion).getByText('두 번째 VOC')).toBeInTheDocument();
    await screen.findByText('첫 번째 VOC 본문');

    // Commit a new search via the search input so the inbox renders the previous page as placeholder while the search is pending.
    const searchInput = screen.getByRole('searchbox');
    fireEvent.change(searchInput, { target: { value: '검색' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    await waitFor(() =>
      expect(requestedUrls.some((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('q') === '검색')).toBe(true),
    );
    expect(within(listRegion).getByText('첫 번째 VOC')).toBeInTheDocument();

    // Detail returns 403 while the search request is still pending.
    detailStatus = 403;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => {
      expect(within(listRegion).queryByText('첫 번째 VOC')).toBeNull();
    });
    expect(within(listRegion).getByText('두 번째 VOC')).toBeInTheDocument();
  });

  it('triage drops the refused row while a pin-only list request is still pending', async () => {
    const pendingPin = deferred<Response>();
    let detailStatus = 200;

    installTransport({
      triage: (url) => {
        if (url.searchParams.get('pin_voc_id') === VOC_2) return pendingPin.promise;
        return json({ items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } });
      },
      detail: (id) =>
        id === VOC_2 && detailStatus === 403
          ? json({ code: 'permission.denied', message: 'forbidden' }, 403)
          : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC')),
    });

    mountScreen(<TriageScreen />, { view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });

    const queue = await screen.findByRole('tabpanel');
    expect(await within(queue).findByText('첫 번째 VOC')).toBeInTheDocument();
    expect(within(queue).getByText('두 번째 VOC')).toBeInTheDocument();

    // Switch pin to VOC_2; its list read stays pending while showing the previous page as placeholder, and its detail returns 403.
    detailStatus = 403;
    act(() => {
      setSearch({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_2 });
    });

    await waitFor(() => {
      expect(within(queue).queryByText('두 번째 VOC')).toBeNull();
    });
    expect(within(queue).getByText('첫 번째 VOC')).toBeInTheDocument();
  });
});

describe('triage summary keeps the selected VOC in the panel', () => {
  it('with a sibling row, removes the row from the queue, keeps the summary panel and URL, and does not read the sibling detail', async () => {
    let summaryMode = false;

    installTransport({
      triage: () =>
        summaryMode
          ? json({ items: [listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } })
          : json({ items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }),
      detail: (id) =>
        id === VOC_1 && summaryMode
          ? json(summaryEnvelope(VOC_1))
          : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC')),
    });

    mountScreen(<TriageScreen />, { view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });

    const queue = await screen.findByRole('tabpanel');
    expect(await within(queue).findByText('첫 번째 VOC')).toBeInTheDocument();
    await screen.findByText('첫 번째 VOC 본문');

    summaryMode = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => {
      expect(within(queue).queryByText('첫 번째 VOC')).toBeNull();
    });
    expect(within(queue).getByText('두 번째 VOC')).toBeInTheDocument();

    const panel = screen.getByTestId('triage-panel-column');
    expect(within(panel).getByText('VOC-101')).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /확정/ })).toBeNull();
    expect(currentSearch.selected).toBe(VOC_1);
    expect(requestedUrls.filter((r) => r.url.pathname === `/vocs/${VOC_2}`)).toHaveLength(0);
  });

  it('with a single row, keeps the summary panel and URL after the row leaves', async () => {
    let summaryMode = false;

    installTransport({
      triage: () =>
        summaryMode
          ? json({ items: [], page: { has_more: false } })
          : json({ items: [listRow(VOC_1, '첫 번째 VOC')], page: { has_more: false } }),
      detail: (id) =>
        id === VOC_1 && summaryMode
          ? json(summaryEnvelope(VOC_1))
          : json(detailEnvelope(id, '첫 번째 VOC')),
    });

    mountScreen(<TriageScreen />, { view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });

    const queue = await screen.findByRole('tabpanel');
    expect(await within(queue).findByText('첫 번째 VOC')).toBeInTheDocument();
    await screen.findByText('첫 번째 VOC 본문');

    summaryMode = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => {
      expect(within(queue).queryByText('첫 번째 VOC')).toBeNull();
    });

    const panel = screen.getByTestId('triage-panel-column');
    expect(within(panel).getByText('VOC-101')).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /확정/ })).toBeNull();
    expect(currentSearch.selected).toBe(VOC_1);
  });
});

describe('triage optimistic exclusion survives row removal while command is pending', () => {
  it('keeps the optimistically removed row hidden when removal happens before the server command commits', async () => {
    const pendingPatch = deferred<Response>();
    const pendingListReread = deferred<undefined>();
    let listReadCount = 0;
    let detailRefused = false;

    installTransport({
      triage: async () => {
        listReadCount += 1;
        // Initial load and post-advance pin=VOC_2 load both settle with [VOC_1, VOC_2] while PATCH is pending.
        if (listReadCount <= 2) {
          return json({ items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } });
        }
        await pendingListReread.promise;
        return json({ items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } });
      },
      detail: (id) =>
        id === VOC_1 && detailRefused
          ? json({ code: 'permission.denied', message: 'forbidden' }, 403)
          : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC')),
      patch: () => pendingPatch.promise,
    });

    mountScreen(<TriageScreen />, { view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });

    const queue = await screen.findByRole('tabpanel');
    expect(await within(queue).findByText('첫 번째 VOC')).toBeInTheDocument();
    await screen.findByText('첫 번째 VOC 본문');

    // Start a triage confirm command on VOC_1; it removes VOC_1 optimistically while PATCH is pending.
    fireEvent.click(screen.getByRole('button', { name: /확정/ }));
    await waitFor(() => expect(within(queue).queryByText('첫 번째 VOC')).toBeNull());
    // Wait for the post-advance queue read (pin_voc_id=VOC_2) to settle so queueSettled is true before refusal.
    await waitFor(() => expect(listReadCount).toBe(2));
    await screen.findByText('두 번째 VOC 본문');

    // While PATCH is still pending, VOC_1 detail returns 403 (triggering row removal + server re-read).
    detailRefused = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], type: 'all', exact: true });
    });

    // Removal must immediately start a server re-read so queueSettled stays false while it runs.
    await waitFor(() => expect(listReadCount).toBe(3));

    // Server re-read settles while PATCH is still uncommitted, so server still includes VOC_1.
    await act(async () => {
      pendingListReread.resolve(undefined);
      await new Promise((r) => setTimeout(r, 10));
    });

    // The optimistic exclusion must still be alive and keep VOC_1 hidden.
    expect(within(queue).queryByText('첫 번째 VOC')).toBeNull();
    expect(within(queue).getByText('두 번째 VOC')).toBeInTheDocument();
  });
});

describe('public list revalidates on next mount even when a public read was running during refusal', () => {
  it('removes the row with no immediate request, ignores the stale running read, and asks again on remount', async () => {
    const runningPublicRead = deferred<Response>();
    let publicCalls = 0;
    let detailRefused = false;

    installTransport({
      publicList: () => {
        publicCalls += 1;
        if (publicCalls === 1) {
          return json({ items: [publicRow(VOC_1, '첫 번째 VOC'), publicRow(VOC_2, '두 번째 VOC')], page: { has_more: false } });
        }
        if (publicCalls === 2) return runningPublicRead.promise;
        return json({ items: [publicRow(VOC_1, '첫 번째 VOC'), publicRow(VOC_2, '두 번째 VOC')], page: { has_more: false } });
      },
      detail: (id) =>
        detailRefused
          ? json({ code: 'permission.denied', message: 'forbidden' }, 403)
          : json(detailEnvelope(id, '첫 번째 VOC')),
    });

    let setShowPublic!: (show: boolean) => void;
    function PublicAndDetail() {
      const [showPublic, set] = React.useState(true);
      setShowPublic = set;
      return (
        <>
          {showPublic ? (
            <PublicVocListScreen
              query={{ q: '', mine: false, systemId: null }}
              onQueryChange={() => undefined}
              selectedId={null}
              onSelect={() => undefined}
            />
          ) : null}
          <VocDetailPanel vocId={VOC_1} onClose={() => undefined} />
        </>
      );
    }

    mountScreen(<PublicAndDetail />);
    const publicList = await screen.findByRole('list');
    expect(await within(publicList).findByText('첫 번째 VOC')).toBeInTheDocument();
    await screen.findByText('첫 번째 VOC 본문');

    // Start a public list refetch and keep it running.
    act(() => {
      void client.refetchQueries({ queryKey: ['vocs', 'public', 'pages'] });
    });
    await waitFor(() => expect(publicCalls).toBe(2));

    // Operator detail returns 403 while the public read is running.
    detailRefused = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => expect(within(publicList).queryByText('첫 번째 VOC')).toBeNull());
    expect(within(publicList).getByText('두 번째 VOC')).toBeInTheDocument();
    expect(publicCalls).toBe(2);

    // The older public read settles later; it must neither restore the row nor clear invalidation.
    await act(async () => {
      runningPublicRead.resolve(
        json({ items: [publicRow(VOC_1, '첫 번째 VOC'), publicRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }),
      );
      await runningPublicRead.promise;
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(within(publicList).queryByText('첫 번째 VOC')).toBeNull();
    expect(publicCalls).toBe(2);

    // Unmount and remount PublicVocListScreen: the next mount asks the server again.
    act(() => {
      setShowPublic(false);
    });
    act(() => {
      setShowPublic(true);
    });

    await waitFor(() => expect(publicCalls).toBe(3));
    const remountedList = await screen.findByRole('list');
    expect(await within(remountedList).findByText('첫 번째 VOC')).toBeInTheDocument();
  });
});

describe('detail retry button hands focus to the detail frame when 403 removes it', () => {
  it('moves focus to the focusable detail frame instead of document.body', async () => {
    let status = 503;

    installTransport({
      detail: () =>
        status === 503
          ? json({ code: 'internal.unavailable', message: 'busy' }, 503)
          : json({ code: 'permission.denied', message: 'forbidden' }, 403),
    });

    mountScreen(
      <div tabIndex={-1} data-testid="detail-frame">
        <VocDetailPanel vocId={VOC_1} onClose={() => undefined} />
      </div>,
    );

    const retryButton = await screen.findByRole('button', { name: '다시 시도' });
    retryButton.focus();
    expect(document.activeElement).toBe(retryButton);

    status = 403;
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    });
    expect(document.activeElement).toBe(screen.getByTestId('detail-frame'));
  });
});

describe('loading and next-page controls after removing the only loaded row', () => {
  it('inbox shows loading while re-reading and shows load-more without empty text when a next page exists', async () => {
    const reread = deferred<Response>();
    let inboxCalls = 0;
    let detailRefused = false;

    installTransport({
      inbox: () => {
        inboxCalls += 1;
        if (inboxCalls === 1) {
          return json({ items: [listRow(VOC_1, '첫 번째 VOC')], page: { has_more: true, cursor: 'c2' } });
        }
        return reread.promise;
      },
      detail: (id) =>
        detailRefused
          ? json({ code: 'permission.denied', message: 'forbidden' }, 403)
          : json(detailEnvelope(id, '첫 번째 VOC')),
    });

    mountScreen(
      <>
        <InboxScreen view="inbox" renderDetail={() => null} />
        <VocDetailPanel vocId={VOC_1} onClose={() => undefined} />
      </>,
      { view: 'inbox', tab: 'untriaged', selected: VOC_1 },
    );

    const listRegion = await screen.findByRole('region', { name: 'VOC 목록' });
    expect(await within(listRegion).findByText('첫 번째 VOC')).toBeInTheDocument();
    await screen.findByText('첫 번째 VOC 본문');

    detailRefused = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    // While the inbox re-read is running with zero visible rows, show loading and not the empty state.
    await waitFor(() => {
      expect(within(listRegion).getByRole('rowgroup', { name: 'VOC 목록 로딩 중' })).toBeInTheDocument();
    });
    expect(screen.queryByText('큐가 비었습니다')).toBeNull();

    // When the re-read settles with no rows on page 1 but has_more: true, show load-more and no empty text.
    await act(async () => {
      reread.resolve(json({ items: [], page: { has_more: true, cursor: 'c2' } }));
      await reread.promise;
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /더 불러오기/ })).toBeInTheDocument();
    });
    expect(screen.queryByText('큐가 비었습니다')).toBeNull();
  });

  it('triage shows loading while re-reading, shows load-more without empty text when a next page exists, and refreshes counts', async () => {
    const reread = deferred<Response>();
    let triageCalls = 0;
    let navCountCalls = 0;
    let detailRefused = false;

    installTransport({
      triage: () => {
        triageCalls += 1;
        if (triageCalls === 1) {
          return json({ items: [listRow(VOC_1, '첫 번째 VOC')], page: { has_more: true, cursor: 'c2' } });
        }
        return reread.promise;
      },
      navCounts: () => {
        navCountCalls += 1;
        return json({ counts: { 'voc.triage': navCountCalls === 1 ? 2 : 1 } });
      },
      detail: (id) =>
        detailRefused
          ? json({ code: 'permission.denied', message: 'forbidden' }, 403)
          : json(detailEnvelope(id, '첫 번째 VOC')),
    });

    mountScreen(<TriageScreen />, { view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });

    const queue = await screen.findByRole('tabpanel');
    expect(await within(queue).findByText('첫 번째 VOC')).toBeInTheDocument();
    await screen.findByText('첫 번째 VOC 본문');

    detailRefused = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => {
      expect(within(queue).getByText('불러오는 중…')).toBeInTheDocument();
    });

    await act(async () => {
      reread.resolve(json({ items: [], page: { has_more: true, cursor: 'c2' } }));
      await reread.promise;
    });

    await waitFor(() => {
      expect(within(queue).getByRole('button', { name: /더 / })).toBeInTheDocument();
    });
    expect(within(queue).queryByText(/비어 있습니다|VOC가 없습니다/)).toBeNull();
    await waitFor(() => expect(screen.getByTestId('triage-queue-total')).toHaveTextContent('1 VOC'));
  });
});

describe('request counts for one detail refusal across mounted and hidden lists', () => {
  it('asks each mounted list once (inbox, triage, my) and does not re-read the detail or loop', async () => {
    let refused = false;
    installTransport({
      inbox: () =>
        json({ items: refused ? [listRow(VOC_2, '두 번째 VOC')] : [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }),
      triage: () =>
        json({ items: refused ? [listRow(VOC_2, '두 번째 VOC')] : [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }),
      my: () =>
        json({ items: refused ? [listRow(VOC_2, '두 번째 VOC')] : [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }),
      detail: (id) =>
        id === VOC_1 && refused
          ? json({ code: 'permission.denied', message: 'forbidden' }, 403)
          : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC')),
    });

    mountScreen(
      <>
        <InboxScreen view="inbox" renderDetail={() => null} />
        <TriageScreen />
        <InboxScreen view="my" renderDetail={() => null} />
        <VocDetailPanel vocId={VOC_1} onClose={() => undefined} />
      </>,
      { view: 'triage', tab: 'untriaged', managedSystem: MS_A },
    );

    await screen.findByText('첫 번째 VOC 본문');
    await waitFor(() => {
      expect(requestedUrls.some((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'inbox')).toBe(true);
      expect(requestedUrls.some((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'triage')).toBe(true);
      expect(requestedUrls.some((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'my')).toBe(true);
    });

    const beforeRefusal = requestedUrls.length;
    refused = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => {
      const after = requestedUrls.slice(beforeRefusal);
      expect(after.filter((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'inbox')).toHaveLength(1);
      expect(after.filter((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'triage')).toHaveLength(1);
      expect(after.filter((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'my')).toHaveLength(1);
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    const after = requestedUrls.slice(beforeRefusal);
    expect(after.filter((r) => r.url.pathname === `/vocs/${VOC_1}`)).toHaveLength(1);
    expect(after.filter((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'inbox')).toHaveLength(1);
    expect(after.filter((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'triage')).toHaveLength(1);
    expect(after.filter((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'my')).toHaveLength(1);
  });

  it('asks only mounted lists on refusal and marks hidden lists stale until they mount again', async () => {
    let refused = false;
    installTransport({
      inbox: () =>
        json({ items: refused ? [listRow(VOC_2, '두 번째 VOC')] : [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }),
      triage: () =>
        json({ items: refused ? [listRow(VOC_2, '두 번째 VOC')] : [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }),
      my: () =>
        json({ items: refused ? [listRow(VOC_2, '두 번째 VOC')] : [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }),
      detail: (id) =>
        id === VOC_1 && refused
          ? json({ code: 'permission.denied', message: 'forbidden' }, 403)
          : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC')),
    });

    let setHidden!: (hidden: boolean) => void;
    function MultiLists() {
      const [hidden, set] = React.useState(false);
      setHidden = set;
      return (
        <>
          <InboxScreen view="inbox" renderDetail={() => null} />
          {!hidden ? <TriageScreen /> : null}
          {!hidden ? <InboxScreen view="my" renderDetail={() => null} /> : null}
          <VocDetailPanel vocId={VOC_1} onClose={() => undefined} />
        </>
      );
    }

    mountScreen(<MultiLists />, { view: 'triage', tab: 'untriaged', managedSystem: MS_A });

    await screen.findByText('첫 번째 VOC 본문');
    await waitFor(() => {
      expect(requestedUrls.some((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'inbox')).toBe(true);
      expect(requestedUrls.some((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'triage')).toBe(true);
      expect(requestedUrls.some((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'my')).toBe(true);
    });

    // Hide triage and my while keeping inbox mounted.
    act(() => {
      setHidden(true);
    });

    const beforeRefusal = requestedUrls.length;
    refused = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => {
      const after = requestedUrls.slice(beforeRefusal);
      expect(after.filter((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'inbox')).toHaveLength(1);
    });

    const whileHidden = requestedUrls.slice(beforeRefusal);
    expect(whileHidden.filter((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'triage')).toHaveLength(0);
    expect(whileHidden.filter((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'my')).toHaveLength(0);

    // Remount triage and my: each asks once because it was marked stale.
    act(() => {
      setHidden(false);
    });

    await waitFor(() => {
      const afterRemount = requestedUrls.slice(beforeRefusal);
      expect(afterRemount.filter((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'triage')).toHaveLength(1);
      expect(afterRemount.filter((r) => r.url.pathname === '/vocs' && r.url.searchParams.get('view') === 'my')).toHaveLength(1);
    });
  });
});
