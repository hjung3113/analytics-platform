// What the VOC conversation shows when a later read of it does not succeed (#4845). The real useVocConversation,
// useVocDetail, composers and cache run on mocked apiRequest/apiClient.
import type { ConversationEntry, ConversationPage, VocDetailEnvelope } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/client')>()),
  apiClient: vi.fn(),
  apiRequest: vi.fn(),
}));
vi.mock('../../../../../lib/cross-system/useMentionLabelResolver', () => ({
  useMentionLabelResolver: () => () => null,
}));
vi.mock('@ap/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ap/ui')>()),
  RichContentRenderer: ({ doc }: { doc: unknown }) => (
    <div data-testid="entry-body">{(doc as { entry: string }).entry}</div>
  ),
  RichEditor: ({ onChange, ariaLabel }: { onChange?: (doc: import('@ap/ui').TipTapDoc) => void; ariaLabel?: string }) =>
    React.createElement('div', {
      role: 'textbox',
      'aria-label': ariaLabel ?? 'editor',
      onClick: () =>
        onChange?.({
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
        }),
    }),
}));

import { apiClient, apiRequest } from '../../../../../lib/api/client';
import { ME_QUERY_KEY } from '../../../../../lib/api/me';
import { ApiError } from '../../../../../lib/api/types';
import { useVocDetail } from '../../../../../lib/cross-system/useVocDetail';
import { workspaceActorsQueryKey } from '../../../../../lib/cross-system/useWorkspaceActors';
import { useVocConversation } from '../../../hooks/useVocConversation';
import { ReporterVocDetail } from '../../reporter/ReporterVocDetail';
import { ConversationTimeline } from '../ConversationTimeline';
import { InternalCommentComposer } from '../InternalCommentComposer';
import { ReporterReplyComposer } from '../ReporterReplyComposer';
import { DETAIL_ENVELOPE, ME_RESPONSE } from './_fixtures';

const VOC_ID = DETAIL_ENVELOPE.id;
const EMPTY = '아직 대화가 없습니다.';
const LOADING = '불러오는 중…';
const LOAD_MORE = '이전 항목 더보기';
const RETRY = '다시 시도';

type Kind = ConversationEntry['kind'];

/** Entry `n`: a larger number is a newer entry. */
function entry(n: number, kind: Kind, createdAt?: string): ConversationEntry {
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  return {
    id,
    kind,
    actor_id: '00000000-0000-4000-9000-000000000001',
    body_rich_content: { entry: String(n) },
    created_at: createdAt ?? `2026-05-01T00:${String(n).padStart(2, '0')}:00.000Z`,
    visibility: kind === 'internal_comment' ? 'internal' : 'public',
    attachments: [],
  };
}

function page(items: ConversationEntry[], cursor?: string): ConversationPage {
  return { items, page: cursor ? { cursor, has_more: true } : { has_more: false } };
}

const TABS = { public: '신고자 대화', internal: '내부' } as const;
type Tab = keyof typeof TABS;
const other = (tab: Tab): Tab => (tab === 'public' ? 'internal' : 'public');

/** What the server answers to a conversation read; null = the entries. */
let failure: Error | null;
let client: QueryClient;

beforeEach(() => {
  failure = null;
  vi.mocked(apiClient).mockReset();
  vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
    if (failure) throw failure;
    const internal = new URL(path, 'http://test.local').searchParams.get('kind') === 'internal_comment';
    return { data: page([internal ? entry(9, 'internal_comment') : entry(6, 'public_update')]) } as never;
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The detail brings entries of its own: 5 for the reporter, 8 internal.
  client.setQueryData(['voc', VOC_ID], {
    ...DETAIL_ENVELOPE,
    conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
    conversation_page: { has_more: false },
  });
});

function Detail(): React.ReactElement | null {
  const { data } = useVocDetail(VOC_ID);
  return data && 'conversation_timeline' in data ? (
    <>
      <h1>{data.title}</h1>
      <ConversationTimeline voc={data} canTriage />
    </>
  ) : null;
}

const mount = () => render(<QueryClientProvider client={client}><Detail /></QueryClientProvider>);
const shown = () => screen.queryAllByTestId('entry-body').map((body) => Number(body.textContent)).sort();
const ENTRIES = { public: [5, 6], internal: [8, 9] };

async function open(tab: Tab): Promise<void> {
  fireEvent.mouseDown(screen.getByRole('tab', { name: TABS[tab] }), { button: 0 });
  await waitFor(() => expect(screen.getByRole('tab', { name: TABS[tab] })).toHaveAttribute('aria-selected', 'true'));
}

async function reread(): Promise<void> {
  await act(async () => {
    await client.refetchQueries({ queryKey: ['voc-conversation'], type: 'active' });
  });
}

/** Both tabs were read; `tab` is open. */
async function readBoth(tab: Tab): Promise<void> {
  mount();
  await open(other(tab));
  await waitFor(() => expect(shown()).toEqual(ENTRIES[other(tab)]));
  await open(tab);
  await waitFor(() => expect(shown()).toEqual(ENTRIES[tab]));
}

const refusals = [
  [403, 'permission.denied', '권한이 없습니다.'],
  [404, 'not_found.record', '존재하지 않거나 접근할 수 없는 항목입니다.'],
] as const;

describe.each(['public', 'internal'] as const)('a later read of the conversation, %s tab open', (tab) => {
  it.each(refusals)('shows the state of a final answer (%d) in both tabs, without entries and retry', async (status, code, text) => {
    await readBoth(tab);
    failure = new ApiError(status, { code, message: 'x' });
    await reread();

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(text));
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();
    // The rest of the detail has its own read.
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(DETAIL_ENVELOPE.title);

    let answer: () => void = () => undefined;
    vi.mocked(apiRequest).mockImplementation(async () => {
      await new Promise<void>((done) => { answer = done; });
      throw failure;
    });
    await open(other(tab));
    expect(shown()).toEqual([]);
    expect(screen.queryByText(EMPTY)).toBeNull();
    await act(async () => answer());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(text));
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
  });

  it('does not bring the entries back or offer retry when a passing failure follows a final answer', async () => {
    await readBoth(tab);
    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await reread();
    failure = new ApiError(503, { code: 'internal.unexpected', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.'));
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(shown()).toEqual([]);
  });

  it('shows the conversation again once it is answered again', async () => {
    await readBoth(tab);
    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(shown()).toEqual([]));
    failure = null;
    await reread();
    await waitFor(() => expect(shown()).toEqual([ENTRIES[tab][1]]));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['503', new ApiError(503, { code: 'internal.unexpected', message: 'x' })],
    ['400', new ApiError(400, { code: 'validation.failed', message: 'x' })],
    ['no answer', new TypeError('network')],
  ])('keeps the entries of both tabs and offers a retry after %s', async (_name, error) => {
    await readBoth(tab);
    failure = error;
    await reread();
    await waitFor(() => expect(screen.getByRole('button', { name: RETRY })).toBeVisible());
    expect(shown()).toEqual(ENTRIES[tab]);
    await open(other(tab));
    expect(shown()).toEqual(ENTRIES[other(tab)]);
  });

  it('keeps the refusal when a detail read started before it answers after it, and after switching tabs', async () => {
    await readBoth(tab);
    let resolveDetail!: (value: { data: VocDetailEnvelope }) => void;
    vi.mocked(apiClient).mockImplementation((method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        return new Promise((resolve) => { resolveDetail = resolve as typeof resolveDetail; });
      }
      return Promise.resolve({ data: {} }) as never;
    });
    const detailRefetch = client.refetchQueries({ queryKey: ['voc', VOC_ID] });
    await waitFor(() => expect(resolveDetail).toBeTypeOf('function'));

    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));

    const reads = vi.mocked(apiRequest).mock.calls.length;
    await act(async () => {
      resolveDetail({
        data: {
          ...DETAIL_ENVELOPE,
          title: '갱신된 제목',
          conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
          conversation_page: { has_more: false },
        },
      });
      await detailRefetch;
    });

    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('갱신된 제목'));
    // The answer began before the refusal, so it does not send the conversation to be read again.
    expect(vi.mocked(apiRequest).mock.calls.length).toBe(reads);
    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();

    vi.mocked(apiRequest).mockImplementation(() => new Promise(() => undefined));
    await open(other(tab));
    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(screen.queryByText(LOADING)).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it('keeps the refusal when the panel closes during a detail re-read and opens again', async () => {
    const view = mount();
    await open(other(tab));
    await waitFor(() => expect(shown()).toEqual(ENTRIES[other(tab)]));
    await open(tab);
    await waitFor(() => expect(shown()).toEqual(ENTRIES[tab]));

    vi.mocked(apiClient).mockImplementation(
      (_method, _path, opts) =>
        new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    void client.refetchQueries({ queryKey: ['voc', VOC_ID] });

    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.'));

    // Closing the panel cancels the in-flight detail refetch and reverts ['voc', id] to its pre-refetch snapshot.
    view.unmount();

    vi.mocked(apiRequest).mockImplementation(() => new Promise(() => undefined));
    mount();
    expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(screen.queryByText(LOADING)).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it('shows the refusal text without retry in the other tab while its request is held and after it ends in 503', async () => {
    await readBoth(tab);
    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));

    let rejectOther!: (err: Error) => void;
    vi.mocked(apiRequest).mockImplementation(
      () => new Promise((_resolve, reject) => { rejectOther = reject; }),
    );
    await open(other(tab));
    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(screen.queryByText(LOADING)).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();

    await act(async () => {
      rejectOther(new ApiError(503, { code: 'internal.unexpected', message: 'x' }));
    });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
  });

  it('clears the conversation when loading the next page is refused', async () => {
    vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
      const url = new URL(path, 'http://test.local');
      if (url.searchParams.get('cursor')) {
        throw new ApiError(403, { code: 'permission.denied', message: 'x' });
      }
      const internal = url.searchParams.get('kind') === 'internal_comment';
      return {
        data: page([internal ? entry(9, 'internal_comment') : entry(6, 'public_update')], 'cursor-1'),
      } as never;
    });

    await readBoth(tab);
    fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();

    vi.mocked(apiRequest).mockImplementation(() => new Promise(() => undefined));
    await open(other(tab));
    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
  });

  it('keeps the refusal when a next page already running for the other kind answers after it', async () => {
    let resolveOtherNext!: (value: { data: ConversationPage }) => void;
    let triggerOtherNext!: () => void;
    const otherKind = other(tab) === 'internal' ? 'internal_comment' : undefined;

    vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
      const url = new URL(path, 'http://test.local');
      const isOther = (url.searchParams.get('kind') === 'internal_comment') === (otherKind === 'internal_comment');
      if (isOther && url.searchParams.get('cursor')) {
        return new Promise((resolve) => { resolveOtherNext = resolve as typeof resolveOtherNext; });
      }
      if (failure) throw failure;
      const internal = url.searchParams.get('kind') === 'internal_comment';
      return {
        data: page([internal ? entry(9, 'internal_comment') : entry(6, 'public_update')], isOther ? 'cursor-other' : undefined),
      } as never;
    });

    function OtherKindObserver(): null {
      const q = useVocConversation({ vocId: VOC_ID, ...(otherKind ? { kind: otherKind } : {}) });
      triggerOtherNext = () => { void q.fetchNextPage(); };
      return null;
    }

    render(
      <QueryClientProvider client={client}>
        <Detail />
        <OtherKindObserver />
      </QueryClientProvider>,
    );
    await open(tab);
    await waitFor(() => expect(shown()).toEqual(ENTRIES[tab]));

    // Start next page for the other kind before the refusal arrives.
    act(() => triggerOtherNext());
    await waitFor(() => expect(resolveOtherNext).toBeTypeOf('function'));

    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.'));

    // Late next page for the other kind settles after the refusal.
    await act(async () => {
      resolveOtherNext({
        data: page([otherKind === 'internal_comment' ? entry(7, 'internal_comment') : entry(4, 'public_update')]),
      });
    });

    await open(other(tab));
    expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
  });
});

describe('conversation recovery after posting a reply or internal comment', () => {
  function DetailWithComposers(): React.ReactElement | null {
    const { data } = useVocDetail(VOC_ID);
    return data && 'conversation_timeline' in data ? (
      <>
        <h1>{data.title}</h1>
        <ConversationTimeline voc={data} canTriage />
        <ReporterReplyComposer voc={data} me={ME_RESPONSE} />
        <InternalCommentComposer voc={data} me={ME_RESPONSE} />
      </>
    ) : null;
  }

  it.each([
    ['reporter reply', 'public' as const, '신고자 답글 내용', '답글 보내기', entry(7, 'reporter_reply'), [5, 6, 7]],
    ['internal comment', 'internal' as const, '내부 코멘트 내용', '내부 코멘트 추가', entry(7, 'internal_comment'), [7, 8, 9]],
  ])('brings the conversation back when %s succeeds and its detail re-read is authorized', async (_label, tab, ariaLabel, submitLabel, postedEntry, expectedIds) => {
    render(
      <QueryClientProvider client={client}>
        <DetailWithComposers />
      </QueryClientProvider>,
    );
    await open(tab);
    await waitFor(() => expect(shown()).toEqual(ENTRIES[tab]));

    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
    expect(shown()).toEqual([]);

    // Access returns; posting invalidates ['voc', VOC_ID], whose re-read recovers the conversation.
    failure = null;
    vi.mocked(apiClient).mockImplementation(async (method) => {
      if (method === 'POST') return { data: { voc: DETAIL_ENVELOPE } } as never;
      return {
        data: {
          ...DETAIL_ENVELOPE,
          conversation_timeline: [postedEntry, entry(8, 'internal_comment'), entry(5, 'public_update')],
          conversation_page: { has_more: false },
        },
      } as never;
    });

    fireEvent.click(screen.getByRole('textbox', { name: ariaLabel }));
    fireEvent.click(screen.getByRole('button', { name: submitLabel }));

    await waitFor(() => expect(shown()).toEqual(expectedIds));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stops with a bounded number of requests when the conversation is refused again after a detail re-read', async () => {
    render(
      <QueryClientProvider client={client}>
        <DetailWithComposers />
      </QueryClientProvider>,
    );
    await open('public');
    await waitFor(() => expect(shown()).toEqual(ENTRIES.public));

    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));

    let postCount = 0;
    let detailGetCount = 0;
    let conversationGetCount = 0;

    vi.mocked(apiClient).mockImplementation(async (method) => {
      if (method === 'POST') {
        postCount += 1;
        return { data: { voc: DETAIL_ENVELOPE } } as never;
      }
      detailGetCount += 1;
      return {
        data: {
          ...DETAIL_ENVELOPE,
          conversation_timeline: [entry(11, 'reporter_reply'), entry(5, 'public_update')],
          conversation_page: { has_more: false },
        },
      } as never;
    });
    vi.mocked(apiRequest).mockImplementation(async () => {
      conversationGetCount += 1;
      throw new ApiError(403, { code: 'permission.denied', message: 'x' });
    });

    fireEvent.click(screen.getByRole('textbox', { name: '신고자 답글 내용' }));
    fireEvent.click(screen.getByRole('button', { name: '답글 보내기' }));

    await waitFor(() => expect(conversationGetCount).toBe(1));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(postCount).toBe(1);
    expect(detailGetCount).toBe(1);
    expect(conversationGetCount).toBe(1);
  });
});

describe('reporter own detail (ReporterVocDetail)', () => {
  it('keeps the refusal when a detail read started before it answers after it, and across remount', async () => {
    client.setQueryData(ME_QUERY_KEY, ME_RESPONSE);
    client.setQueryData(workspaceActorsQueryKey, { items: [ME_RESPONSE.actor] });
    client.setQueryData(['voc', VOC_ID], {
      ...DETAIL_ENVELOPE,
      reporter_id: ME_RESPONSE.actor.id,
      conversation_timeline: [entry(5, 'public_update')],
      conversation_page: { has_more: false },
    });

    const view = render(
      <QueryClientProvider client={client}>
        <ReporterVocDetail vocId={VOC_ID} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(shown()).toEqual([5, 6]));

    let resolveDetail!: (value: { data: VocDetailEnvelope }) => void;
    vi.mocked(apiClient).mockImplementation((method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        return new Promise((resolve) => { resolveDetail = resolve as typeof resolveDetail; });
      }
      return Promise.resolve({ data: {} }) as never;
    });
    const detailRefetch = client.refetchQueries({ queryKey: ['voc', VOC_ID] });
    await waitFor(() => expect(resolveDetail).toBeTypeOf('function'));

    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.'));

    await act(async () => {
      resolveDetail({
        data: {
          ...DETAIL_ENVELOPE,
          reporter_id: ME_RESPONSE.actor.id,
          title: '갱신된 신고자 제목',
          conversation_timeline: [entry(5, 'public_update')],
          conversation_page: { has_more: false },
        },
      });
      await detailRefetch;
    });

    await waitFor(() => expect(screen.getByRole('heading', { name: '갱신된 신고자 제목' })).toBeVisible());
    expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();

    view.unmount();
    vi.mocked(apiRequest).mockImplementation(() => new Promise(() => undefined));
    render(
      <QueryClientProvider client={client}>
        <ReporterVocDetail vocId={VOC_ID} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(screen.queryByText(LOADING)).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();
  });
});
