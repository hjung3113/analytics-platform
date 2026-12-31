import type { PublicVocListResponse, PublicVocView, VocDetailEnvelope } from '@ap/feature-shared';
import { type InfiniteData, QueryClient, QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retireRefusedAnswers } from '../../../../../lib/query/refused-read';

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
import type { PublicVocQuery } from '../public-voc-query';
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
let publicDetail2Answer: Responder;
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
  retireRefusedAnswers(client);
  paths = [];
  listPage1 = () => json({ items: [listItem(ID_1, '첫 번째 VOC'), listItem(ID_2, '두 번째 VOC')], page: { has_more: true, cursor: 'c2' } });
  listNextPage = () => json({ items: [listItem(ID_4, '네 번째 VOC')], page: { has_more: false } });
  publicDetailAnswer = () => json(publicView(ID_1, '첫 번째 VOC'));
  publicDetail2Answer = () => json(publicView(ID_2, '두 번째 VOC'));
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
      if (path === `/vocs/public/${ID_2}`) return publicDetail2Answer(path);
      if (path === `/vocs/${ID_1}`) return reporterDetailAnswer(path);
      if (path.startsWith(`/vocs/${ID_1}/conversation`)) return json({ items: [], page: { has_more: false } });
      return json({ code: 'internal.unexpected', message: 'unhandled' }, 500);
    }),
  );
});

afterEach(() => {
  onlineManager.setOnline(true);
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

  it.each([400, 422])('keeps the loaded rows and other cached queries when a later page returns %s', async (status) => {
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

    listNextPage = failWith(status, 'validation.invalid_cursor');
    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));

    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /첫 번째 VOC/ })).toBeVisible();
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function SearchableList({ initialQ }: { initialQ: string }) {
  const [query, setQuery] = React.useState<PublicVocQuery>({ q: initialQ, mine: false, systemId: null });
  return (
    <PublicVocListScreen
      query={query}
      onQueryChange={(patch) => setQuery((prev) => ({ ...prev, ...patch }))}
      selectedId={null}
      onSelect={vi.fn()}
    />
  );
}

describe('overlapping searches paused offline and resumed around a 403', () => {
  it('403 first: drops the inactive search so its older 200 cannot repopulate it without a new read, and visible retry works', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    let firstStarted = false;
    let secondStarted = false;
    listPage1 = (path) => {
      if (path.includes('q=first') && !firstStarted) {
        firstStarted = true;
        return first.promise;
      }
      if (path.includes('q=second') && !secondStarted) {
        secondStarted = true;
        return second.promise;
      }
      if (path.includes('q=first')) {
        return json({ items: [listItem(ID_3, '세 번째 VOC')], page: { has_more: false } });
      }
      return json({ items: [listItem(ID_4, '네 번째 VOC')], page: { has_more: false } });
    };

    onlineManager.setOnline(false);
    render(
      <QueryClientProvider client={client}>
        <SearchableList initialQ="first" />
      </QueryClientProvider>,
    );

    const searchInput = screen.getByRole('searchbox');
    fireEvent.change(searchInput, { target: { value: 'second' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });

    act(() => {
      onlineManager.setOnline(true);
    });

    await waitFor(() => {
      expect(listRequests().some((p) => p.includes('q=first'))).toBe(true);
      expect(listRequests().some((p) => p.includes('q=second'))).toBe(true);
    });

    // 403 settles first on the visible second search.
    await act(async () => {
      second.resolve(failWith(403, 'permission.denied')());
      await second.promise;
    });
    expect(await screen.findByText('불러오기 실패')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();

    // The older first search finishes with 200 afterwards: it must not repopulate the cache.
    await act(async () => {
      first.resolve(json({ items: [listItem(ID_1, '첫 번째 VOC')], page: { has_more: false } }));
      await first.promise;
    });

    // Visible retry starts a new read after the 403 and renders the server's newest answer.
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('button', { name: /네 번째 VOC/ })).toBeInTheDocument();

    // Switching back to the first search must send a new request, never replay the older 200.
    const firstCallsBefore = listRequests().filter((p) => p.includes('q=first')).length;
    fireEvent.change(searchInput, { target: { value: 'first' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });

    expect(await screen.findByRole('button', { name: /세 번째 VOC/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull();
    expect(listRequests().filter((p) => p.includes('q=first'))).toHaveLength(firstCallsBefore + 1);
  });

  it('403 last: clears the already-answered visible search into load-error with working retry (never stuck pending/idle)', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    let firstStarted = false;
    let secondStarted = false;
    listPage1 = (path) => {
      if (path.includes('q=first') && !firstStarted) {
        firstStarted = true;
        return first.promise;
      }
      if (path.includes('q=second') && !secondStarted) {
        secondStarted = true;
        return second.promise;
      }
      return json({ items: [listItem(ID_4, '네 번째 VOC')], page: { has_more: false } });
    };

    onlineManager.setOnline(false);
    render(
      <QueryClientProvider client={client}>
        <SearchableList initialQ="first" />
      </QueryClientProvider>,
    );

    const searchInput = screen.getByRole('searchbox');
    fireEvent.change(searchInput, { target: { value: 'second' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });

    act(() => {
      onlineManager.setOnline(true);
    });

    await waitFor(() => {
      expect(listRequests().some((p) => p.includes('q=first'))).toBe(true);
      expect(listRequests().some((p) => p.includes('q=second'))).toBe(true);
    });

    // Visible second search succeeds first.
    await act(async () => {
      second.resolve(json({ items: [listItem(ID_2, '두 번째 VOC')], page: { has_more: false } }));
      await second.promise;
    });
    expect(await screen.findByRole('button', { name: /두 번째 VOC/ })).toBeInTheDocument();

    // Older inactive first search settles with 403 afterwards.
    await act(async () => {
      first.resolve(failWith(403, 'permission.denied')());
      await first.promise;
    });

    expect(await screen.findByText('불러오기 실패')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /두 번째 VOC/ })).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();

    const retry = screen.getByRole('button', { name: '다시 시도' });
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: /네 번째 VOC/ })).toBeInTheDocument();
  });

  it('403 on inactive search while visible search is still in-flight: older visible 200 cannot overwrite the refusal, and retry works', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    let firstStarted = false;
    let secondStarted = false;
    listPage1 = (path) => {
      if (path.includes('q=first') && !firstStarted) {
        firstStarted = true;
        return first.promise;
      }
      if (path.includes('q=second') && !secondStarted) {
        secondStarted = true;
        return second.promise;
      }
      return json({ items: [listItem(ID_4, '네 번째 VOC')], page: { has_more: false } });
    };

    onlineManager.setOnline(false);
    render(
      <QueryClientProvider client={client}>
        <SearchableList initialQ="first" />
      </QueryClientProvider>,
    );

    const searchInput = screen.getByRole('searchbox');
    fireEvent.change(searchInput, { target: { value: 'second' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });

    act(() => {
      onlineManager.setOnline(true);
    });

    await waitFor(() => {
      expect(listRequests().some((p) => p.includes('q=first'))).toBe(true);
      expect(listRequests().some((p) => p.includes('q=second'))).toBe(true);
    });

    // Inactive first search returns 403 while visible second search is still in-flight.
    await act(async () => {
      first.resolve(failWith(403, 'permission.denied')());
      await first.promise;
    });
    expect(await screen.findByText('불러오기 실패')).toBeInTheDocument();

    // Now the older in-flight second search resolves with 200: it must not overwrite the error state.
    await act(async () => {
      second.resolve(json({ items: [listItem(ID_2, '두 번째 VOC')], page: { has_more: false } }));
      await second.promise;
    });
    expect(screen.queryByRole('button', { name: /두 번째 VOC/ })).toBeNull();
    expect(screen.getByText('불러오기 실패')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('button', { name: /네 번째 VOC/ })).toBeInTheDocument();
  });
});

describe('keyboard focus stays on the list section when a focused control disappears, and elsewhere stays untouched', () => {
  it('moves focus to the list section when the focused row is withdrawn while keeping the reading pane notice', async () => {
    render(
      <QueryClientProvider client={client}>
        <ListAndPane />
      </QueryClientProvider>,
    );

    const row1 = await screen.findByRole('button', { name: /첫 번째 VOC/ });
    row1.focus();
    expect(document.activeElement).toBe(row1);

    fireEvent.click(row1);
    await screen.findByTestId('public-voc-detail');
    expect(document.activeElement).toBe(row1);

    publicDetailAnswer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_1] });
    });

    await waitFor(() => expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'VOC 목록' }));
    expect(screen.getByText('VOC를 찾을 수 없습니다')).toBeInTheDocument();
  });

  it('moves focus to the list section when focused load-more is denied', async () => {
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

    const loadMore = await screen.findByRole('button', { name: '더 불러오기' });
    loadMore.focus();
    expect(document.activeElement).toBe(loadMore);

    listNextPage = failWith(403, 'permission.denied');
    fireEvent.click(loadMore);

    expect(await screen.findByText('불러오기 실패')).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'VOC 목록' }));
  });

  it('moves focus to the list section when focused list retry unmounts into loading', async () => {
    listPage1 = failWith(403, 'permission.denied');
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

    const retry = await screen.findByRole('button', { name: '다시 시도' });
    retry.focus();
    expect(document.activeElement).toBe(retry);

    const pending = deferred<Response>();
    listPage1 = () => pending.promise;
    fireEvent.click(retry);

    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'VOC 목록' }));
  });

  it('does not move focus when focus is already on the search box or in the reading pane', async () => {
    function ListAndFocusablePane() {
      const [selectedId, setSelectedId] = React.useState<string | null>(null);
      return (
        <div>
          <PublicVocListScreen
            query={{ q: '', mine: false, systemId: null }}
            onQueryChange={vi.fn()}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
          <section aria-label="VOC 상세" tabIndex={-1}>
            {selectedId !== null ? <VocReadingPane vocId={selectedId} variant="embedded" /> : null}
          </section>
        </div>
      );
    }

    render(
      <QueryClientProvider client={client}>
        <ListAndFocusablePane />
      </QueryClientProvider>,
    );

    const row1 = await screen.findByRole('button', { name: /첫 번째 VOC/ });
    fireEvent.click(row1);
    await screen.findByTestId('public-voc-detail');

    const searchInput = screen.getByRole('searchbox');
    searchInput.focus();
    expect(document.activeElement).toBe(searchInput);

    publicDetailAnswer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_1] });
    });

    await waitFor(() => expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull());
    expect(document.activeElement).toBe(searchInput);

    // Now move focus into the reading pane and withdraw the second row.
    const row2 = screen.getByRole('button', { name: /두 번째 VOC/ });
    fireEvent.click(row2);
    await screen.findByText('두 번째 VOC 본문');

    const paneRegion = screen.getByRole('region', { name: 'VOC 상세' });
    paneRegion.focus();
    expect(document.activeElement).toBe(paneRegion);

    publicDetail2Answer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_2] });
    });

    await waitFor(() => expect(screen.queryByRole('button', { name: /두 번째 VOC/ })).toBeNull());
    expect(document.activeElement).toBe(paneRegion);
  });
});

describe('empty preserved pages and single retry button', () => {
  it('shows a single retry button that re-reads the failed next page when all rows are withdrawn but pages and cursor are kept', async () => {
    const nextDeferred = deferred<Response>();
    let firstAttempt = true;
    listNextPage = () => {
      if (firstAttempt) {
        firstAttempt = false;
        return nextDeferred.promise;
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
    publicDetailAnswer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_1] });
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull());

    // Start next-page load before the last row is withdrawn.
    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    await waitFor(() => expect(listRequests().some((p) => p.includes('cursor=c2'))).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: /두 번째 VOC/ }));
    await screen.findByText('두 번째 VOC 본문');
    publicDetail2Answer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_2] });
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /두 번째 VOC/ })).toBeNull());

    await act(async () => {
      nextDeferred.resolve(failWith(503)());
      await nextDeferred.promise;
    });

    const retries = await screen.findAllByRole('button', { name: '다시 시도' });
    expect(retries).toHaveLength(1);
    const [retryButton] = retries;
    if (!retryButton) throw new Error('expected retry button');

    listNextPage = () => json({ items: [listItem(ID_4, '네 번째 VOC')], page: { has_more: false } });
    const beforeRetry = listRequests().length;
    fireEvent.click(retryButton);

    expect(await screen.findByRole('button', { name: /네 번째 VOC/ })).toBeInTheDocument();
    const afterRetry = listRequests().slice(beforeRetry);
    expect(afterRetry).toHaveLength(1);
    expect(afterRetry[0]).toContain('cursor=c2');
  });

  it('shows a single retry button that reads page one when no answer is kept (withdrawn)', async () => {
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
    listNextPage = failWith(403, 'permission.denied');
    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));

    const retries = await screen.findAllByRole('button', { name: '다시 시도' });
    expect(retries).toHaveLength(1);
    const [retryButton] = retries;
    if (!retryButton) throw new Error('expected retry button');

    listPage1 = () => json({ items: [listItem(ID_3, '세 번째 VOC')], page: { has_more: false } });
    const beforeRetry = listRequests().length;
    fireEvent.click(retryButton);

    expect(await screen.findByRole('button', { name: /세 번째 VOC/ })).toBeInTheDocument();
    const afterRetry = listRequests().slice(beforeRetry);
    expect(afterRetry).toHaveLength(1);
    expect(afterRetry[0]).not.toContain('cursor=');
  });

  it('does not claim the list is empty while offering load-more when all rows are withdrawn and more pages remain', async () => {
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

    fireEvent.click(screen.getByRole('button', { name: /두 번째 VOC/ }));
    await screen.findByText('두 번째 VOC 본문');
    publicDetail2Answer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_2] });
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /두 번째 VOC/ })).toBeNull());

    expect(screen.queryByText('볼 수 있는 VOC가 없습니다')).toBeNull();
    expect(screen.queryByText('조건에 맞는 VOC가 없습니다')).toBeNull();
    expect(screen.getByRole('button', { name: '더 불러오기' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    expect(await screen.findByRole('button', { name: /네 번째 VOC/ })).toBeInTheDocument();
  });
});

/**
 * Real Chromium blurs a focused button when it becomes disabled (dispatching
 * blur/focusout with relatedTarget: null and moving document.activeElement to
 * document.body) once the commit settles and React's event system is active again.
 * jsdom does not do this, so we trap `disabled` on the button to match the browser.
 */
function imitateBrowserDisabledBlur(button: HTMLButtonElement): () => void {
  const protoDesc = Object.getOwnPropertyDescriptor(HTMLButtonElement.prototype, 'disabled');
  const protoGet = protoDesc?.get;
  const protoSet = protoDesc?.set;
  if (!protoGet || !protoSet) throw new Error('HTMLButtonElement.prototype.disabled descriptor missing');
  const origSetAttribute = button.setAttribute.bind(button);
  let scheduled = false;
  const scheduleBrowserBlur = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (!button.disabled || document.activeElement !== button) return;
      // jsdom ignores button.blur() while disabled=true, so temporarily re-enable
      // to let jsdom clear activeElement to body, then restore disabled=true and
      // dispatch blur/focusout with relatedTarget: null as Chromium does.
      const stop = (event: Event) => event.stopImmediatePropagation();
      button.addEventListener('blur', stop, true);
      button.addEventListener('focusout', stop, true);
      protoSet.call(button, false);
      button.blur();
      protoSet.call(button, true);
      button.removeEventListener('blur', stop, true);
      button.removeEventListener('focusout', stop, true);
      button.dispatchEvent(new FocusEvent('blur', { bubbles: false, relatedTarget: null }));
      button.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    });
  };
  Object.defineProperty(button, 'disabled', {
    configurable: true,
    get() {
      return protoGet.call(this);
    },
    set(value: boolean) {
      protoSet.call(this, value);
      if (value) scheduleBrowserBlur();
    },
  });
  button.setAttribute = (name: string, value: string) => {
    origSetAttribute(name, value);
    if (name.toLowerCase() === 'disabled') scheduleBrowserBlur();
  };
  return () => {
    Reflect.deleteProperty(button, 'disabled');
    button.setAttribute = origSetAttribute;
  };
}

describe('load-more keyboard focus under browser disabled-blur and inward focus rings', () => {
  it.each([
    ['more pages remain', { has_more: true, cursor: 'c3' }],
    ['last page reached', { has_more: false }],
  ])('holds focus off body during load and moves focus to the first newly added row when %s', async (_label, nextPage) => {
    const pending = deferred<Response>();
    listNextPage = () => pending.promise;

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

    const loadMore = (await screen.findByRole('button', { name: '더 불러오기' })) as HTMLButtonElement;
    const cleanup = imitateBrowserDisabledBlur(loadMore);
    try {
      loadMore.focus();
      expect(document.activeElement).toBe(loadMore);

      fireEvent.click(loadMore);

      await waitFor(() => expect(loadMore).toHaveAttribute('aria-disabled', 'true'));
      expect(document.activeElement).toBe(screen.getByRole('region', { name: 'VOC 목록' }));

      await act(async () => {
        pending.resolve(json({ items: [listItem(ID_3, '세 번째 VOC'), listItem(ID_4, '네 번째 VOC')], page: nextPage }));
        await pending.promise;
      });

      const firstNewRow = await screen.findByRole('button', { name: /세 번째 VOC/ });
      expect(document.activeElement).toBe(firstNewRow);
    } finally {
      cleanup();
    }
  });

  it('returns focus to the load-more retry button after a 503 transient failure, and moves to the first new row on retry', async () => {
    const firstAttempt = deferred<Response>();
    let attempts = 0;
    listNextPage = () => {
      attempts += 1;
      if (attempts === 1) return firstAttempt.promise;
      return failWith(503)();
    };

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

    const loadMore = (await screen.findByRole('button', { name: '더 불러오기' })) as HTMLButtonElement;
    const cleanup = imitateBrowserDisabledBlur(loadMore);
    try {
      loadMore.focus();
      fireEvent.click(loadMore);

      await waitFor(() => expect(loadMore).toHaveAttribute('aria-disabled', 'true'));
      expect(document.activeElement).toBe(screen.getByRole('region', { name: 'VOC 목록' }));

      await act(async () => {
        firstAttempt.resolve(failWith(503)());
        await firstAttempt.promise;
      });

      const retryButton = await screen.findByRole('button', { name: '다시 시도' });
      expect(retryButton).toBeEnabled();
      expect(document.activeElement).toBe(retryButton);

      listNextPage = () => json({ items: [listItem(ID_4, '네 번째 VOC')], page: { has_more: false } });
      fireEvent.click(retryButton);

      const firstNewRow = await screen.findByRole('button', { name: /네 번째 VOC/ });
      expect(document.activeElement).toBe(firstNewRow);
    } finally {
      cleanup();
    }
  });

  it('keeps focus on the VOC 목록 section when focused load-more is denied under browser disabled-blur', async () => {
    const pending = deferred<Response>();
    listNextPage = () => pending.promise;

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

    const loadMore = (await screen.findByRole('button', { name: '더 불러오기' })) as HTMLButtonElement;
    const cleanup = imitateBrowserDisabledBlur(loadMore);
    try {
      loadMore.focus();
      expect(document.activeElement).toBe(loadMore);

      fireEvent.click(loadMore);
      await waitFor(() => expect(loadMore).toHaveAttribute('aria-disabled', 'true'));

      await act(async () => {
        pending.resolve(failWith(403, 'permission.denied')());
        await pending.promise;
      });

      expect(await screen.findByText('불러오기 실패')).toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByRole('region', { name: 'VOC 목록' }));
    } finally {
      cleanup();
    }
  });

  it('never steals focus back if the reader moved focus elsewhere while load-more was in flight', async () => {
    const pending = deferred<Response>();
    listNextPage = () => pending.promise;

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

    const loadMore = (await screen.findByRole('button', { name: '더 불러오기' })) as HTMLButtonElement;
    const cleanup = imitateBrowserDisabledBlur(loadMore);
    try {
      loadMore.focus();
      fireEvent.click(loadMore);

      await waitFor(() => expect(loadMore).toHaveAttribute('aria-disabled', 'true'));
      const searchInput = screen.getByRole('searchbox');
      searchInput.focus();
      expect(document.activeElement).toBe(searchInput);

      await act(async () => {
        pending.resolve(json({ items: [listItem(ID_3, '세 번째 VOC')], page: { has_more: false } }));
        await pending.promise;
      });

      await screen.findByRole('button', { name: /세 번째 VOC/ });
      expect(document.activeElement).toBe(searchInput);
    } finally {
      cleanup();
    }
  });

  it('does not take focus back when the reader clicks an empty place during load (focus on body)', async () => {
    const pending = deferred<Response>();
    listNextPage = () => pending.promise;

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

    const loadMore = (await screen.findByRole('button', { name: '더 불러오기' })) as HTMLButtonElement;
    const cleanup = imitateBrowserDisabledBlur(loadMore);
    try {
      loadMore.focus();
      fireEvent.click(loadMore);

      await waitFor(() => expect(loadMore).toHaveAttribute('aria-disabled', 'true'));
      const section = screen.getByRole('region', { name: 'VOC 목록' });
      expect(document.activeElement).toBe(section);

      // A press on an empty place begins with pointerdown, as in the browser.
      fireEvent.pointerDown(section);
      section.blur();
      expect(document.activeElement).toBe(document.body);

      await act(async () => {
        pending.resolve(json({ items: [listItem(ID_3, '세 번째 VOC')], page: { has_more: false } }));
        await pending.promise;
      });

      await screen.findByRole('button', { name: /세 번째 VOC/ });
      expect(document.activeElement).toBe(document.body);
    } finally {
      cleanup();
    }
  });

  // #5131: the empty place is the paging footer's own padding, around the busy button. The shared control never moves
  // focus, so the reader's departure to the body is where it stays when the last page arrives.
  it('does not take focus back when the reader presses the empty paging footer during load (focus on body)', async () => {
    const pending = deferred<Response>();
    listNextPage = () => pending.promise;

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

    const loadMore = (await screen.findByRole('button', { name: '더 불러오기' })) as HTMLButtonElement;
    const cleanup = imitateBrowserDisabledBlur(loadMore);
    try {
      loadMore.focus();
      fireEvent.click(loadMore);

      await waitFor(() => expect(loadMore).toHaveAttribute('aria-disabled', 'true'));
      const section = screen.getByRole('region', { name: 'VOC 목록' });
      expect(document.activeElement).toBe(section);

      const footer = loadMore.parentElement;
      if (footer === null) throw new Error('the paging footer is missing');
      fireEvent.pointerDown(footer);
      section.blur();
      expect(document.activeElement).toBe(document.body);

      await act(async () => {
        pending.resolve(json({ items: [listItem(ID_3, '세 번째 VOC')], page: { has_more: false } }));
        await pending.promise;
      });

      await screen.findByRole('button', { name: /세 번째 VOC/ });
      expect(document.activeElement).toBe(document.body);
    } finally {
      cleanup();
    }
  });

  // #5131: Public VOC moves focus itself, so its paging button never holds focus: the shared control leaves after the
  // last page instead of staying to say everything is loaded.
  it('leaves after the last page in Public VOC, where focus is parked on the section', async () => {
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
    const loadMore = (await screen.findByRole('button', { name: '더 불러오기' })) as HTMLButtonElement;
    loadMore.focus();
    fireEvent.click(loadMore);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'VOC 목록' })));

    const firstNewRow = await screen.findByRole('button', { name: /네 번째 VOC/ });

    expect(screen.queryByRole('button', { name: '더 불러오기' })).toBeNull();
    expect(screen.queryByRole('button', { name: '모두 불러왔습니다' })).toBeNull();
    expect(document.activeElement).toBe(firstNewRow);
  });

  it('uses an inward focus-ring offset on the VOC 목록 section and list rows so containers do not clip it', async () => {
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

    const section = screen.getByRole('region', { name: 'VOC 목록' });
    const firstRow = await screen.findByRole('button', { name: /첫 번째 VOC/ });
    expect(section).toHaveClass('focus-visible:-outline-offset-2');
    expect(firstRow).toHaveClass('focus-visible:-outline-offset-2');
  });
});

describe('paused load-more focus handover, empty-body retry lock, and scroll-preserving focus', () => {
  it.each([
    ['success', () => json({ items: [listItem(ID_3, '세 번째 VOC')], page: { has_more: false } }), 'row'],
    ['scope denial', failWith(403, 'permission.denied'), 'section'],
    ['invalid cursor', failWith(422, 'validation.invalid_cursor'), 'button'],
    ['transient 503 failure', failWith(503), 'button'],
  ] as const)(
    'keeps focus handover alive across an offline pause before retry and settles on %s',
    async (_label, resumeAnswer, expectedTarget) => {
      let rejectFirst!: (reason?: unknown) => void;
      const firstAttempt = new Promise<Response>((_resolve, reject) => {
        rejectFirst = reject;
      });
      let attempts = 0;
      listNextPage = () => {
        attempts += 1;
        if (attempts === 1) return firstAttempt;
        return resumeAnswer();
      };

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

      const loadMore = (await screen.findByRole('button', { name: '더 불러오기' })) as HTMLButtonElement;
      const cleanup = imitateBrowserDisabledBlur(loadMore);
      try {
        loadMore.focus();
        fireEvent.click(loadMore);

        await waitFor(() => expect(loadMore).toHaveAttribute('aria-disabled', 'true'));
        const section = screen.getByRole('region', { name: 'VOC 목록' });
        expect(document.activeElement).toBe(section);

        // Network error followed by offline before the automatic retry pauses the fetch.
        await act(async () => {
          onlineManager.setOnline(false);
          rejectFirst(new TypeError('Failed to fetch'));
          await firstAttempt.catch(() => undefined);
        });

        await waitFor(() => expect(client.getQueryState(ACTIVE_LIST_KEY)?.fetchStatus).toBe('paused'));
        await waitFor(() => expect(loadMore).toBeEnabled());
        expect(document.activeElement).toBe(section);

        // Coming back online resumes the paused retry and completes the handover.
        await act(async () => {
          onlineManager.setOnline(true);
        });

        if (expectedTarget === 'row') {
          const firstNewRow = await screen.findByRole('button', { name: /세 번째 VOC/ });
          expect(document.activeElement).toBe(firstNewRow);
        } else if (expectedTarget === 'section') {
          expect(await screen.findByText('불러오기 실패')).toBeInTheDocument();
          expect(document.activeElement).toBe(section);
        } else {
          const retryButton = await screen.findByRole('button', { name: '다시 시도' });
          expect(retryButton).toBeEnabled();
          expect(document.activeElement).toBe(retryButton);
        }
      } finally {
        cleanup();
      }
    },
  );

  it('drops the handover when another read replaces the paused page request, so a row new on page one gets no focus', async () => {
    let attempts = 0;
    listNextPage = () => {
      attempts += 1;
      return Promise.reject(new TypeError('Failed to fetch'));
    };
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
    const loadMore = await screen.findByRole('button', { name: '더 불러오기' });
    loadMore.focus();
    try {
      // A hidden tab pauses the automatic retry while the connection stays.
      focusManager.setFocused(false);
      fireEvent.click(loadMore);
      await waitFor(() => expect(client.getQueryState(ACTIVE_LIST_KEY)?.fetchStatus).toBe('paused'));
      const section = screen.getByRole('region', { name: 'VOC 목록' });
      expect(document.activeElement).toBe(section);

      listPage1 = () => json({ items: [listItem(ID_4, '네 번째 VOC'), listItem(ID_1, '첫 번째 VOC')], page: { has_more: true, cursor: 'c2' } });
      await act(async () => {
        await client.invalidateQueries({ queryKey: ['vocs'] });
      });
      expect(await screen.findByRole('button', { name: /네 번째 VOC/ })).toBeInTheDocument();
      expect(attempts).toBe(1);
      expect(document.activeElement).toBe(section);
    } finally {
      focusManager.setFocused(undefined);
    }
  });

  it('disables the empty-body retry button while the next-page retry is in flight so two presses send one request', async () => {
    const firstNext = deferred<Response>();
    let firstPhase = true;
    listNextPage = () => {
      if (firstPhase) {
        firstPhase = false;
        return firstNext.promise;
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
    publicDetailAnswer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_1] });
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /첫 번째 VOC/ })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    await waitFor(() => expect(listRequests().some((p) => p.includes('cursor=c2'))).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: /두 번째 VOC/ }));
    await screen.findByText('두 번째 VOC 본문');
    publicDetail2Answer = failWith(404, 'not_found.record');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-public', ID_2] });
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /두 번째 VOC/ })).toBeNull());

    await act(async () => {
      firstNext.resolve(failWith(503)());
      await firstNext.promise;
    });

    const retryButton = await screen.findByRole('button', { name: '다시 시도' });
    const slowRetry = deferred<Response>();
    listNextPage = () => slowRetry.promise;
    const beforeRetry = listRequests().length;

    fireEvent.click(retryButton);
    await waitFor(() => expect(listRequests().length).toBe(beforeRetry + 1));
    expect(retryButton).toBeDisabled();

    // A second press while the answer is slow must not start another request.
    fireEvent.click(retryButton);
    expect(listRequests().slice(beforeRetry)).toHaveLength(1);

    await act(async () => {
      slowRetry.resolve(json({ items: [listItem(ID_4, '네 번째 VOC')], page: { has_more: false } }));
      await slowRetry.promise;
    });

    expect(await screen.findByRole('button', { name: /네 번째 VOC/ })).toBeInTheDocument();
    const afterRetry = listRequests().slice(beforeRetry);
    expect(afterRetry).toHaveLength(1);
    expect(afterRetry[0]).toContain('cursor=c2');
  });

  it.each([
    ['scrolled since press', 40, { preventScroll: true }],
    ['did not scroll since press', 200, undefined],
  ] as const)(
    'focuses the first new row with the right preventScroll option when the reader %s',
    async (_label, scrollAfterPress, expectedFocusArg) => {
      const pending = deferred<Response>();
      listNextPage = () => pending.promise;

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

      const listBody = screen.getByTestId('public-voc-list-scroll');
      const loadMore = (await screen.findByRole('button', { name: '더 불러오기' })) as HTMLButtonElement;
      const cleanup = imitateBrowserDisabledBlur(loadMore);
      const focusCalls: Array<{ target: HTMLElement; arg: FocusOptions | undefined }> = [];
      const origFocus = HTMLElement.prototype.focus;
      const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
        this: HTMLElement,
        options?: FocusOptions,
      ) {
        focusCalls.push({ target: this, arg: options });
        return origFocus.call(this, options);
      });

      try {
        listBody.scrollTop = 200;
        loadMore.focus();
        fireEvent.click(loadMore);

        await waitFor(() => expect(loadMore).toHaveAttribute('aria-disabled', 'true'));
        listBody.scrollTop = scrollAfterPress;
        focusCalls.length = 0;

        await act(async () => {
          pending.resolve(json({ items: [listItem(ID_3, '세 번째 VOC')], page: { has_more: false } }));
          await pending.promise;
        });

        const firstNewRow = await screen.findByRole('button', { name: /세 번째 VOC/ });
        expect(document.activeElement).toBe(firstNewRow);
        const rowFocusCall = focusCalls.find((entry) => entry.target === firstNewRow);
        expect(rowFocusCall).toBeDefined();
        expect(rowFocusCall?.arg).toEqual(expectedFocusArg);
      } finally {
        focusSpy.mockRestore();
        cleanup();
      }
    },
  );
});
