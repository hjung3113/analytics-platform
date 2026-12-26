import type { PublicVocListResponse, PublicVocView, VocDetailEnvelope } from '@ap/feature-shared';
import { type InfiniteData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// TipTap does not run in jsdom: a textarea holds the text of the document the composer controls.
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

import { PublicVocListScreen } from '../PublicVocListScreen';
import { VocReadingPane } from '../VocReadingPane';

const ID_1 = '11111111-1111-4111-8111-111111111111';
const ID_2 = '22222222-2222-4222-8222-222222222222';
const ID_3 = '33333333-3333-4333-8333-333333333333';
const ID_4 = '44444444-4444-4444-8444-444444444444';
const MS = '55555555-5555-4555-8555-555555555555';
const ME = '66666666-6666-4666-8666-666666666666';

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

const listItem = (id: string, title: string, mine = false) => ({
  id,
  display_id: `VOC-${id.slice(0, 2)}`,
  title,
  reporter_facing_status: 'progress' as const,
  managed_system: { id: MS, name: '플랫폼' },
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-21T00:00:00.000Z',
  mine,
});

const publicView = (id: string, title: string, mine = false): PublicVocView => ({
  ...listItem(id, title, mine),
  description_rich_content: doc(`${title} 본문`),
  entries: [],
  attachments: [],
});

const detailEnvelope = (id: string, title: string): VocDetailEnvelope =>
  ({
    id,
    display_id: `VOC-${id.slice(0, 2)}`,
    title,
    reporter_facing_status: 'progress',
    created_at: '2026-07-20T00:00:00.000Z',
    updated_at: '2026-07-21T00:00:00.000Z',
    description_rich_content: doc(`${title} 본문`),
    attachments: [],
    primary_managed_system_id: MS,
    analytics_area_id: null,
    reporter_id: ME,
    owner_user_id: null,
    owner_team_id: null,
    severity: 'medium',
    triage_state: 'triaged',
    source_context: 'direct_use',
    similar_count: 0,
    similar: { items: [] },
    next_actions: [],
    next_reporter_states: { allowed: [], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: [],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachment_count: 0,
  }) as unknown as VocDetailEnvelope;

const SESSION = {
  actor: { id: ME, external_id: 'u1', email: 'u1@example.test', display_name: '사용자', role_level: 'user' },
  workspace_id: MS,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const failWith = (status: number, code = 'internal.unexpected') => () => json({ code, message: 'err' }, status);
const networkError = () => {
  throw new TypeError('Failed to fetch');
};
const malformedAnswer = () => new Response('not-json', { status: 200, headers: { 'content-type': 'application/json' } });

type Responder = (path: string) => Response | Promise<Response>;

const OTHER_LIST_KEY = ['vocs', 'public', 'pages', { q: '', mine: true, systemId: null }] as const;
const ACTIVE_LIST_KEY = ['vocs', 'public', 'pages', { q: '', mine: false, systemId: null }] as const;

let client: QueryClient;
let paths: string[];
let listPage1: Responder;
let listNextPage: Responder;
let publicDetailAnswer: Responder;
let reporterDetailAnswer: Responder;

function seedOtherListQuery(mine = false) {
  const data: InfiniteData<PublicVocListResponse, string | undefined> = {
    pages: [{ items: [listItem(ID_1, '첫 번째 VOC', mine), listItem(ID_3, '세 번째 VOC', mine)], page: { has_more: true, cursor: 'c-other' } }],
    pageParams: [undefined],
  };
  client.setQueryData(OTHER_LIST_KEY, data);
}

function ListAndPane({
  initialSelected = null,
  showList = true,
}: {
  initialSelected?: string | null;
  showList?: boolean;
}) {
  const [selectedId, setSelectedId] = React.useState<string | null>(initialSelected);
  return (
    <div>
      {showList ? (
        <PublicVocListScreen
          query={{ q: '', mine: false, systemId: null }}
          onQueryChange={vi.fn()}
          selectedId={selectedId}
          onSelect={setSelectedId}
        />
      ) : null}
      {selectedId !== null ? <VocReadingPane vocId={selectedId} variant="embedded" /> : null}
    </div>
  );
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  paths = [];
  listPage1 = () => json({ items: [listItem(ID_1, '첫 번째 VOC'), listItem(ID_2, '두 번째 VOC')], page: { has_more: true, cursor: 'c2' } });
  listNextPage = () => json({ items: [listItem(ID_4, '네 번째 VOC')], page: { has_more: false } });
  publicDetailAnswer = () => json(publicView(ID_1, '첫 번째 VOC'));
  reporterDetailAnswer = () => json(detailEnvelope(ID_1, '첫 번째 VOC'));

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      paths.push(path);
      if (path.startsWith('/managed-systems')) return json({ items: [], total: 0 });
      if (path === '/me') return json(SESSION);
      if (path === '/actors?workspace=current') return json({ actors: [] });
      if (path.startsWith('/vocs/public?')) {
        return path.includes('cursor=') ? listNextPage(path) : listPage1(path);
      }
      if (path === `/vocs/public/${ID_1}`) return publicDetailAnswer(path);
      if (path === `/vocs/${ID_1}`) return reporterDetailAnswer(path);
      if (path.startsWith(`/vocs/${ID_1}/conversation`)) return json({ items: [], page: { has_more: false } });
      return json({ code: 'internal.unexpected', message: 'unhandled' }, 500);
    }),
  );
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

const listRequests = () => paths.filter((p) => p.startsWith('/vocs/public?'));

describe('public VOC list follows final answers at once', () => {
  it.each([
    ['404', failWith(404, 'not_found.record')],
    ['403', failWith(403, 'permission.denied')],
  ])('removes the row from all cached pages without re-reading the list when the public detail returns %s', async (_label, finalAnswer) => {
    seedOtherListQuery();
    render(
      <QueryClientProvider client={client}>
        <ListAndPane />
      </QueryClientProvider>,
    );

    const row1 = await screen.findByRole('button', { name: /첫 번째 VOC/ });
    expect(screen.getByRole('button', { name: /두 번째 VOC/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '더 불러오기' })).toBeInTheDocument();
    const listCallsBefore = listRequests().length;

    fireEvent.click(row1);
    await screen.findByTestId('public-voc-detail');

    publicDetailAnswer = finalAnswer;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_1] });
    });

    await waitFor(() => expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull());
    expect(listRequests()).toHaveLength(listCallsBefore);
    expect(screen.getByRole('button', { name: /두 번째 VOC/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '더 불러오기' })).toBeInTheDocument();

    const otherData = client.getQueryData<InfiniteData<PublicVocListResponse, string | undefined>>(OTHER_LIST_KEY);
    expect(otherData?.pages[0]?.items.map((row) => row.id)).toEqual([ID_3]);
    expect(otherData?.pages[0]?.page).toEqual({ has_more: true, cursor: 'c-other' });

    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    expect(await screen.findByRole('button', { name: /네 번째 VOC/ })).toBeInTheDocument();
    expect(listRequests().some((p) => p.includes('cursor=c2'))).toBe(true);
  });

  it.each([
    ['404', failWith(404, 'not_found.record')],
    ['403', failWith(403, 'permission.denied')],
  ])('removes the row from all cached pages without re-reading the list when useVocDetail returns %s', async (_label, finalAnswer) => {
    listPage1 = () =>
      json({ items: [listItem(ID_1, '첫 번째 VOC', true), listItem(ID_2, '두 번째 VOC')], page: { has_more: true, cursor: 'c2' } });
    publicDetailAnswer = () => json(publicView(ID_1, '첫 번째 VOC', true));
    seedOtherListQuery(true);

    render(
      <QueryClientProvider client={client}>
        <ListAndPane />
      </QueryClientProvider>,
    );

    const row1 = await screen.findByRole('button', { name: /첫 번째 VOC/ });
    const listCallsBefore = listRequests().length;

    fireEvent.click(row1);
    await screen.findByTestId('reporter-voc-detail');

    reporterDetailAnswer = finalAnswer;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc', ID_1] });
    });

    await waitFor(() => expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull());
    expect(listRequests()).toHaveLength(listCallsBefore);
    expect(screen.getByRole('button', { name: /두 번째 VOC/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '더 불러오기' })).toBeInTheDocument();

    const otherData = client.getQueryData<InfiniteData<PublicVocListResponse, string | undefined>>(OTHER_LIST_KEY);
    expect(otherData?.pages[0]?.items.map((row) => row.id)).toEqual([ID_3]);
    expect(otherData?.pages[0]?.page).toEqual({ has_more: true, cursor: 'c-other' });
  });

  it.each([
    ['503', failWith(503)],
    ['401', failWith(401, 'auth.session_invalid')],
    ['408', failWith(408, 'request.timeout')],
    ['429', failWith(429, 'rate_limited.actor')],
    ['network error', networkError],
    ['malformed answer', malformedAnswer],
  ])('keeps the row and content when the public detail re-read ends with %s', async (_label, nonFinalAnswer) => {
    render(
      <QueryClientProvider client={client}>
        <ListAndPane />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /첫 번째 VOC/ }));
    await screen.findByTestId('public-voc-detail');

    publicDetailAnswer = nonFinalAnswer;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_1] });
    });

    await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.');
    expect(screen.getByRole('button', { name: /첫 번째 VOC/ })).toBeInTheDocument();
    expect(screen.getByText('첫 번째 VOC 본문')).toBeInTheDocument();
  });

  it('keeps the row, content and typed reply when the reporter detail re-read returns 503', async () => {
    listPage1 = () =>
      json({ items: [listItem(ID_1, '첫 번째 VOC', true), listItem(ID_2, '두 번째 VOC')], page: { has_more: true, cursor: 'c2' } });
    publicDetailAnswer = () => json(publicView(ID_1, '첫 번째 VOC', true));

    render(
      <QueryClientProvider client={client}>
        <ListAndPane />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /첫 번째 VOC/ }));
    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-reporter-reply');
    fireEvent.change(editor, { target: { value: '작성 중인 답글' } });
    expect(editor).toHaveValue('작성 중인 답글');

    reporterDetailAnswer = failWith(503);
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc', ID_1] });
    });

    await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.');
    expect(screen.getByRole('button', { name: /첫 번째 VOC/ })).toBeInTheDocument();
    expect(screen.getByText('첫 번째 VOC 본문')).toBeInTheDocument();
    expect(screen.getByTestId<HTMLTextAreaElement>('editor-reporter-reply')).toHaveValue('작성 중인 답글');
  });
});

describe('public VOC list itself handles final vs non-final answers', () => {
  it('clears all cached public list queries without retrying when a list re-read returns 403', async () => {
    seedOtherListQuery();
    render(
      <QueryClientProvider client={client}>
        <PublicVocListScreen
          query={{ q: '', mine: false, systemId: null }}
          onQueryChange={vi.fn()}
          selectedId={null}
          onSelect={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('button', { name: /첫 번째 VOC/ });
    const callsBefore = listRequests().length;

    listPage1 = failWith(403, 'permission.denied');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ACTIVE_LIST_KEY });
    });

    expect(await screen.findByText('불러오기 실패')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull();
    expect(listRequests()).toHaveLength(callsBefore + 1);
    expect(client.getQueryData(OTHER_LIST_KEY)).toBeUndefined();
  });

  it('clears all cached public list queries without retrying when loading a later page returns 403', async () => {
    seedOtherListQuery();
    render(
      <QueryClientProvider client={client}>
        <PublicVocListScreen
          query={{ q: '', mine: false, systemId: null }}
          onQueryChange={vi.fn()}
          selectedId={null}
          onSelect={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('button', { name: /첫 번째 VOC/ });
    const callsBefore = listRequests().length;

    listNextPage = failWith(403, 'permission.denied');
    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));

    expect(await screen.findByText('불러오기 실패')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull();
    expect(screen.queryByText('볼 수 있는 VOC가 없습니다')).toBeNull();
    expect(listRequests()).toHaveLength(callsBefore + 1);
    expect(client.getQueryData(OTHER_LIST_KEY)).toBeUndefined();
  });

  it('drops only the failing query without emptying other cached queries when a later page returns 400', async () => {
    seedOtherListQuery();
    render(
      <QueryClientProvider client={client}>
        <PublicVocListScreen
          query={{ q: '', mine: false, systemId: null }}
          onQueryChange={vi.fn()}
          selectedId={null}
          onSelect={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('button', { name: /첫 번째 VOC/ });
    const callsBefore = listRequests().length;

    listNextPage = failWith(400, 'validation.invalid_cursor');
    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));

    expect(await screen.findByText('불러오기 실패')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull();
    expect(listRequests()).toHaveLength(callsBefore + 1);

    const otherData = client.getQueryData<InfiniteData<PublicVocListResponse, string | undefined>>(OTHER_LIST_KEY);
    expect(otherData?.pages[0]?.items.map((row) => row.id)).toEqual([ID_1, ID_3]);
  });

  it('keeps rows when a list re-read returns 503 (retries once) or 401 (does not retry)', async () => {
    render(
      <QueryClientProvider client={client}>
        <PublicVocListScreen
          query={{ q: '', mine: false, systemId: null }}
          onQueryChange={vi.fn()}
          selectedId={null}
          onSelect={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('button', { name: /첫 번째 VOC/ });

    const before503 = listRequests().length;
    listPage1 = failWith(503);
    await act(async () => {
      await client.invalidateQueries({ queryKey: ACTIVE_LIST_KEY });
    });
    await waitFor(() => expect(listRequests()).toHaveLength(before503 + 2));
    expect(screen.getByRole('button', { name: /첫 번째 VOC/ })).toBeInTheDocument();

    const before401 = listRequests().length;
    listPage1 = failWith(401, 'auth.session_invalid');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ACTIVE_LIST_KEY });
    });
    await waitFor(() => expect(listRequests()).toHaveLength(before401 + 1));
    expect(screen.getByRole('button', { name: /첫 번째 VOC/ })).toBeInTheDocument();
  });
});

describe('removing a row preserves list freshness and holds against an in-flight read', () => {
  it('keeps isInvalidated, dataUpdatedAt and error on a stale/failed list and reads it again on next mount', async () => {
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <ListAndPane showList />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /첫 번째 VOC/ }));
    await screen.findByTestId('public-voc-detail');

    // Simulate a previous re-read failure on the list, then unmount the list while the pane stays open.
    listPage1 = failWith(503);
    await act(async () => {
      await client.invalidateQueries({ queryKey: ACTIVE_LIST_KEY });
    });
    const activeQuery = client.getQueryCache().find({ queryKey: ACTIVE_LIST_KEY, exact: true });
    if (!activeQuery) throw new Error('expected active list query');
    await waitFor(() => expect(activeQuery.state.status).toBe('error'));

    rerender(
      <QueryClientProvider client={client}>
        <ListAndPane showList={false} />
      </QueryClientProvider>,
    );

    const staleUpdatedAt = Date.now() - 60_000;
    const savedError = activeQuery.state.error;
    activeQuery.setState({ dataUpdatedAt: staleUpdatedAt, isInvalidated: true });

    const callsBeforeRemoval = listRequests().length;
    publicDetailAnswer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_1] });
    });

    await waitFor(() => {
      const data = client.getQueryData<InfiniteData<PublicVocListResponse, string | undefined>>(ACTIVE_LIST_KEY);
      expect(data?.pages[0]?.items.map((row) => row.id)).toEqual([ID_2]);
    });

    expect(activeQuery.state.isInvalidated).toBe(true);
    expect(activeQuery.state.dataUpdatedAt).toBe(staleUpdatedAt);
    expect(activeQuery.state.error).toBe(savedError);
    expect(activeQuery.state.status).toBe('error');
    expect(listRequests()).toHaveLength(callsBeforeRemoval);

    // Remounting the list must read from the server again because the list stayed stale and invalidated.
    listPage1 = () => json({ items: [listItem(ID_2, '두 번째 VOC')], page: { has_more: false } });
    rerender(
      <QueryClientProvider client={client}>
        <ListAndPane showList />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(listRequests()).toHaveLength(callsBeforeRemoval + 1));
    expect(screen.getByRole('button', { name: /두 번째 VOC/ })).toBeInTheDocument();
  });

  it('keeps the removed row out when an in-flight load-more arrives without flashing it back', async () => {
    let resolveNextPage!: (response: Response) => void;
    const nextPagePromise = new Promise<Response>((resolve) => {
      resolveNextPage = resolve;
    });
    listNextPage = () => nextPagePromise;

    render(
      <QueryClientProvider client={client}>
        <ListAndPane />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /첫 번째 VOC/ }));
    await screen.findByTestId('public-voc-detail');

    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    await waitFor(() => expect(listRequests().some((p) => p.includes('cursor=c2'))).toBe(true));
    const listCallsWhileLoadingMore = listRequests().length;

    publicDetailAnswer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_1] });
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull());

    // Watch every DOM mutation from here until the new page renders: the removed row must never flash back.
    const scrollRegion = screen.getByTestId('public-voc-list-scroll');
    let sawRemovedRow = false;
    const observer = new MutationObserver(() => {
      if (scrollRegion.textContent?.includes('첫 번째 VOC')) sawRemovedRow = true;
    });
    observer.observe(scrollRegion, { childList: true, subtree: true, characterData: true });

    await act(async () => {
      resolveNextPage(json({ items: [listItem(ID_4, '네 번째 VOC')], page: { has_more: true, cursor: 'c3' } }));
      await nextPagePromise;
    });

    expect(await screen.findByRole('button', { name: /네 번째 VOC/ })).toBeInTheDocument();
    observer.disconnect();

    expect(sawRemovedRow).toBe(false);
    expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull();
    expect(screen.getByRole('button', { name: /두 번째 VOC/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '더 불러오기' })).toBeInTheDocument();
    expect(listRequests()).toHaveLength(listCallsWhileLoadingMore);
  });

  it('keeps the removed row out and shows retry when an in-flight load-more fails with 503', async () => {
    let resolveNextPage!: (response: Response) => void;
    let firstAttempt = true;
    const nextPagePromise = new Promise<Response>((resolve) => {
      resolveNextPage = resolve;
    });
    listNextPage = () => {
      if (firstAttempt) {
        firstAttempt = false;
        return nextPagePromise;
      }
      return failWith(503)();
    };

    render(
      <QueryClientProvider client={client}>
        <ListAndPane />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /첫 번째 VOC/ }));
    await screen.findByTestId('public-voc-detail');

    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    await waitFor(() => expect(listRequests().some((p) => p.includes('cursor=c2'))).toBe(true));

    publicDetailAnswer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_1] });
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull());

    await act(async () => {
      resolveNextPage(failWith(503)());
      await nextPagePromise;
    });

    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull();
    expect(screen.getByRole('button', { name: /두 번째 VOC/ })).toBeInTheDocument();
  });

  it('keeps the removed row out when an in-flight load-more is cancelled with revert', async () => {
    listNextPage = () => new Promise<Response>(() => {});

    render(
      <QueryClientProvider client={client}>
        <ListAndPane />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /첫 번째 VOC/ }));
    await screen.findByTestId('public-voc-detail');

    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    await waitFor(() => expect(listRequests().some((p) => p.includes('cursor=c2'))).toBe(true));

    publicDetailAnswer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_1] });
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull());

    await act(async () => {
      await client.cancelQueries({ queryKey: ACTIVE_LIST_KEY }, { revert: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const cached = client.getQueryData<InfiniteData<PublicVocListResponse, string | undefined>>(ACTIVE_LIST_KEY);
    expect(cached?.pages.flatMap((page) => page.items).map((row) => row.id)).toEqual([ID_2]);
    expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull();
    expect(screen.getByRole('button', { name: /두 번째 VOC/ })).toBeInTheDocument();
  });

  it('shows the row when a list re-read started after the removal includes it', async () => {
    render(
      <QueryClientProvider client={client}>
        <ListAndPane />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /첫 번째 VOC/ }));
    await screen.findByTestId('public-voc-detail');

    publicDetailAnswer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_1] });
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull());

    await act(async () => {
      await client.invalidateQueries({ queryKey: ACTIVE_LIST_KEY });
    });

    expect(await screen.findByRole('button', { name: /첫 번째 VOC/ })).toBeInTheDocument();
  });
});
