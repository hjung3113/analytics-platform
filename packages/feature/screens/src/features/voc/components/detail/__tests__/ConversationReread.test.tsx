// What the VOC conversation shows when a later read of it does not succeed (#4845). The real useVocConversation,
// useVocDetail, composers and cache run on mocked apiRequest/apiClient.
import type { ConversationEntry, ConversationPage, PublicVocView, VocDetailEnvelope, VocSummaryEnvelope } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
  RichContentRenderer: ({ doc }: { doc: unknown }) => {
    const entryText = (doc as { entry?: string } | null | undefined)?.entry;
    return entryText !== undefined ? <div data-testid="entry-body">{entryText}</div> : <div>body</div>;
  },
  RichEditor: ({
    value,
    onChange,
    ariaLabel,
  }: {
    value?: import('@ap/ui').TipTapDoc | null;
    onChange?: (doc: import('@ap/ui').TipTapDoc) => void;
    ariaLabel?: string;
  }) => {
    const text =
      (value?.content?.[0] as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? '';
    return React.createElement(
      'div',
      {
        role: 'textbox',
        'aria-label': ariaLabel ?? 'editor',
        onClick: () =>
          onChange?.({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
          }),
      },
      text,
    );
  },
}));

import { apiClient, apiRequest } from '../../../../../lib/api/client';
import { ME_QUERY_KEY } from '../../../../../lib/api/me';
import { ApiError } from '../../../../../lib/api/types';
import { useVocDetail } from '../../../../../lib/cross-system/useVocDetail';
import {
  vocConversationKey,
  vocConversationPrefix,
  vocDetailKey,
  vocPrefix,
} from '../../../../../lib/cross-system/vocReadState';
import { workspaceActorsQueryKey } from '../../../../../lib/cross-system/useWorkspaceActors';
import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import { VocDetailPanel } from '../../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { tanstackHost } from '../../../../../test/host-adapters/lib/host/tanstack-host';
import { useVocConversation } from '../../../hooks/useVocConversation';
import { VocReadingPane } from '../../public/VocReadingPane';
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

function pendingUntilAborted(signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('aborted', 'AbortError'));
      return;
    }
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  });
}

const TABS = { public: '신고자 대화', internal: '내부' } as const;
type Tab = keyof typeof TABS;
const other = (tab: Tab): Tab => (tab === 'public' ? 'internal' : 'public');
const kindOf = (tab: Tab): 'internal_comment' | undefined => (tab === 'internal' ? 'internal_comment' : undefined);

/** What the server answers to a conversation read; null = the entries. */
let failure: Error | null;
let client: QueryClient;

const HOST: HostSeam = {
  ...tanstackHost,
  useTitle: () => undefined,
  Link: ({ children }) => <a href="/">{children}</a>,
  useNavigate: () => () => undefined,
  useSearch: () => ({}),
  useHere: () => '/vocs',
};

afterEach(() => {
  onlineManager.setOnline(true);
});

beforeEach(() => {
  failure = null;
  vi.mocked(apiClient).mockImplementation(async (method, path, opts) => {
    if (opts?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
      return {
        data: {
          ...DETAIL_ENVELOPE,
          conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
          conversation_page: { has_more: false },
        },
      } as never;
    }
    return pendingUntilAborted(opts?.signal);
  });
  const defaultApiRequest = async (_method: string, path: string, _schema: unknown, opts?: { signal?: AbortSignal }) => {
    if (opts?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (failure) throw failure;
    const internal = new URL(path, 'http://test.local').searchParams.get('kind') === 'internal_comment';
    return { data: page([internal ? entry(9, 'internal_comment') : entry(6, 'public_update')]) } as never;
  };
  vi.mocked(apiRequest).mockImplementation(defaultApiRequest as typeof apiRequest);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  // The detail brings entries of its own: 5 for the reporter, 8 internal.
  client.setQueryData(vocDetailKey(client, VOC_ID), {
    ...DETAIL_ENVELOPE,
    conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
    conversation_page: { has_more: false },
  });
});

function Detail(): React.ReactElement | null {
  const { data, isError, isLoading } = useVocDetail(VOC_ID);
  if (isLoading) return <p data-testid="detail-loading">loading</p>;
  if (isError && data === undefined) return <p data-testid="detail-withdrawn">withdrawn</p>;
  if (data && !('conversation_timeline' in data)) return <p data-testid="detail-summary">{data.display_id}</p>;
  return data ? (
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
  const trigger = await waitFor(() => screen.getByRole('tab', { name: TABS[tab] }));
  fireEvent.mouseDown(trigger, { button: 0 });
  await waitFor(() => expect(screen.getByRole('tab', { name: TABS[tab] })).toHaveAttribute('aria-selected', 'true'));
}

async function reread(): Promise<void> {
  await act(async () => {
    await client.refetchQueries({ queryKey: vocConversationPrefix(), type: 'active' });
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

    // After the refusal moves to a new generation, the detail re-reads and renders again with the refusal notice.
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(text));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(DETAIL_ENVELOPE.title);
    await open(tab);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(text));
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();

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
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
    expect(shown()).toEqual([]);
    failure = null;
    await open(tab);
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
    expect(apiClient).not.toHaveBeenCalled();
    await open(other(tab));
    expect(shown()).toEqual(ENTRIES[other(tab)]);
  });

  it('discards a detail read started before the refusal so recovery shows no former entry', async () => {
    await readBoth(tab);
    let resolveFirstDetail!: (value: { data: VocDetailEnvelope }) => void;
    let firstDetailSignal: AbortSignal | undefined;
    let detailCalls = 0;
    vi.mocked(apiClient).mockImplementation((method, path, opts) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailCalls += 1;
        if (detailCalls === 1) {
          firstDetailSignal = opts?.signal;
          // Intentionally ignore signal so the buffered pre-refusal answer can settle late.
          return new Promise((resolve) => { resolveFirstDetail = resolve as typeof resolveFirstDetail; });
        }
        return pendingUntilAborted(opts?.signal);
      }
      return Promise.resolve({ data: {} }) as never;
    });
    const detailRefetch = client.refetchQueries({ queryKey: vocDetailKey(client, VOC_ID), exact: true });
    await waitFor(() => expect(resolveFirstDetail).toBeTypeOf('function'));
    expect(firstDetailSignal?.aborted).toBe(false);

    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByTestId('detail-loading')).toBeVisible());

    const reads = vi.mocked(apiRequest).mock.calls.length;
    await act(async () => {
      resolveFirstDetail({
        data: {
          ...DETAIL_ENVELOPE,
          title: '갱신된 제목',
          conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
          conversation_page: { has_more: false },
        },
      });
      await detailRefetch;
    });

    // The pre-refusal detail answer belongs to the discarded generation and reaches neither screen nor current cache.
    expect(vi.mocked(apiRequest).mock.calls.length).toBe(reads);
    expect(screen.queryByRole('heading', { name: '갱신된 제목' })).toBeNull();
    expect(screen.getByTestId('detail-loading')).toBeVisible();
    expect(client.getQueryData(vocDetailKey(client, VOC_ID))).toBeUndefined();

    // When a fresh detail read succeeds and conversation recovers, no former inline entry appears.
    vi.mocked(apiClient).mockImplementation(async () => ({
      data: {
        ...DETAIL_ENVELOPE,
        conversation_timeline: [],
        conversation_page: { has_more: false },
      },
    }) as never);
    await client.cancelQueries({ queryKey: vocDetailKey(client, VOC_ID), exact: true });
    await act(async () => {
      await client.refetchQueries({ queryKey: vocDetailKey(client, VOC_ID), exact: true });
    });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toBeVisible());
    await open(tab);
    failure = null;
    await reread();
    await waitFor(() => expect(shown()).toEqual([ENTRIES[tab][1]]));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows loading and refusal without former entries when the panel closes during a detail read, opens again, and recovers', async () => {
    const view = mount();
    await open(other(tab));
    await waitFor(() => expect(shown()).toEqual(ENTRIES[other(tab)]));
    await open(tab);
    await waitFor(() => expect(shown()).toEqual(ENTRIES[tab]));

    vi.mocked(apiClient).mockImplementation((_method, _path, opts) => pendingUntilAborted(opts?.signal));
    void client.refetchQueries({ queryKey: vocDetailKey(client, VOC_ID), exact: true });

    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByTestId('detail-loading')).toBeVisible());

    // Closing the panel while the new-generation detail read is pending leaves no old detail on reopen.
    view.unmount();

    const savedMock = vi.mocked(apiRequest).getMockImplementation();
    vi.mocked(apiRequest).mockImplementation((_method, _path, _schema, opts) => pendingUntilAborted(opts?.signal));
    mount();
    expect(screen.getByTestId('detail-loading')).toBeVisible();
    expect(shown()).toEqual([]);

    // Fresh detail arrives while conversation is still refused, then conversation recovers.
    vi.mocked(apiClient).mockImplementation(async () => ({
      data: {
        ...DETAIL_ENVELOPE,
        conversation_timeline: [],
        conversation_page: { has_more: false },
      },
    }) as never);
    await client.cancelQueries({ queryKey: vocDetailKey(client, VOC_ID), exact: true });
    await act(async () => {
      await client.refetchQueries({ queryKey: vocDetailKey(client, VOC_ID), exact: true });
    });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.'));
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(screen.queryByText(LOADING)).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();

    if (savedMock) vi.mocked(apiRequest).mockImplementation(savedMock);
    failure = null;
    await open(tab);
    await client.cancelQueries({ queryKey: vocConversationPrefix(VOC_ID) });
    await reread();
    await waitFor(() => expect(shown()).toEqual([ENTRIES[tab][1]]));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the refusal text without retry in the other tab while its request is held and after it ends in 503', async () => {
    await readBoth(tab);
    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
    await open(tab);

    let rejectOther!: (err: Error) => void;
    vi.mocked(apiRequest).mockImplementation(
      () => new Promise((_resolve, reject) => { rejectOther = reject; }),
    );
    await open(other(tab));
    await waitFor(() => expect(rejectOther).toBeTypeOf('function'));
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
    let refused = false;
    vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
      const url = new URL(path, 'http://test.local');
      if (refused || url.searchParams.get('cursor')) {
        refused = true;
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

    vi.mocked(apiRequest).mockImplementation((_method, _path, _schema, opts) => pendingUntilAborted(opts?.signal));
    await open(other(tab));
    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
  });

  it('clears the conversation when a multi-page refetch is refused on the second page', async () => {
    let refuseSecondPage = false;
    let refused = false;
    vi.mocked(apiRequest).mockImplementation(async (_method, path, _schema, opts) => {
      if (opts?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      if (refused) throw new ApiError(403, { code: 'permission.denied', message: 'x' });
      const url = new URL(path, 'http://test.local');
      const internal = url.searchParams.get('kind') === 'internal_comment';
      if (url.searchParams.get('cursor') === 'cursor-1') {
        if (refuseSecondPage) {
          refused = true;
          throw new ApiError(403, { code: 'permission.denied', message: 'x' });
        }
        return { data: page([internal ? entry(7, 'internal_comment') : entry(4, 'public_update')]) } as never;
      }
      return {
        data: page([internal ? entry(9, 'internal_comment') : entry(6, 'public_update')], 'cursor-1'),
      } as never;
    });

    await readBoth(tab);
    fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }));
    const twoPageEntries = tab === 'public' ? [4, 5, 6] : [7, 8, 9];
    await waitFor(() => expect(shown()).toEqual(twoPageEntries));

    refuseSecondPage = true;
    await reread();

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(client.getQueryData(vocConversationKey(client, VOC_ID, kindOf(tab)))).toBeUndefined();
  });

  it('leaves a live sibling next page on the discarded generation so neither late settlement nor recovery restores former entries', async () => {
    let resolveOtherNext!: (value: { data: ConversationPage }) => void;
    let otherNextSignal: AbortSignal | undefined;
    let triggerOtherNext!: () => void;
    const currentKind = kindOf(tab);
    const otherKind = kindOf(other(tab));
    const recoveredOtherEntry = otherKind === 'internal_comment' ? entry(12, 'internal_comment') : entry(11, 'public_update');
    let recovered = false;

    vi.mocked(apiRequest).mockImplementation(async (_method, path, _schema, opts) => {
      const url = new URL(path, 'http://test.local');
      const isOther = (url.searchParams.get('kind') === 'internal_comment') === (otherKind === 'internal_comment');
      if (isOther && url.searchParams.get('cursor')) {
        otherNextSignal = opts?.signal;
        // Intentionally ignore signal so the buffered next-page body can arrive late after cancellation.
        return new Promise((resolve) => { resolveOtherNext = resolve as typeof resolveOtherNext; });
      }
      if (opts?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      if (failure) throw failure;
      if (recovered && isOther) {
        return { data: page([recoveredOtherEntry]) } as never;
      }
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

    // Start next page for the other kind and confirm it stays live until the refusal arrives.
    act(() => triggerOtherNext());
    await waitFor(() => expect(resolveOtherNext).toBeTypeOf('function'));
    expect(otherNextSignal?.aborted).toBe(false);

    // Refetch ONLY the refusing kind so the sibling next page is not cancelled by the test helper.
    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await act(async () => {
      await client.refetchQueries({ queryKey: vocConversationKey(client, VOC_ID, currentKind), exact: true });
    });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.'));

    // Late next page for the other kind from the old generation settles after the refusal.
    await act(async () => {
      resolveOtherNext({
        data: page([otherKind === 'internal_comment' ? entry(7, 'internal_comment') : entry(4, 'public_update')]),
      });
    });

    expect(client.getQueryData(vocConversationKey(client, VOC_ID, otherKind))).toBeUndefined();
    await open(other(tab));
    expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();

    // Recovery brings only the fresh page; neither the former page 1 nor the late next page returns.
    failure = null;
    recovered = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: vocConversationKey(client, VOC_ID, otherKind), exact: true });
    });
    const expectedRecoveredId = otherKind === 'internal_comment' ? 12 : 11;
    await waitFor(() => expect(shown()).toEqual([expectedRecoveredId]));
    expect(screen.queryByRole('alert')).toBeNull();
    const cachedOther = client.getQueryData<{ pages: ConversationPage[] }>(
      vocConversationKey(client, VOC_ID, otherKind),
    );
    expect(cachedOther?.pages.flatMap((p) => p.items.map((item) => item.id))).toEqual([recoveredOtherEntry.id]);
  });
});

describe('detail re-read triggered by a conversation refusal', () => {
  function DetailWithReply(): React.ReactElement | null {
    const { data, isError, isLoading } = useVocDetail(VOC_ID);
    if (isLoading) return <p data-testid="detail-loading">loading</p>;
    if (isError && data === undefined) return <p data-testid="detail-withdrawn">withdrawn</p>;
    if (data && !('conversation_timeline' in data)) return <p data-testid="detail-summary">{data.display_id}</p>;
    return data ? (
      <>
        <h1>{data.title}</h1>
        <ConversationTimeline voc={data} canTriage />
        <ReporterReplyComposer voc={data} me={ME_RESPONSE} />
      </>
    ) : null;
  }

  it('triggers exactly one detail read on refusal and shows withdrawn state when detail answers 404', async () => {
    let detailGets = 0;
    vi.mocked(apiClient).mockImplementation(async () => {
      detailGets += 1;
      throw new ApiError(404, { code: 'not_found.record', message: 'x' });
    });

    render(<QueryClientProvider client={client}><DetailWithReply /></QueryClientProvider>);
    await waitFor(() => expect(shown()).toEqual(ENTRIES.public));

    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await reread();

    await waitFor(() => expect(screen.getByTestId('detail-withdrawn')).toBeVisible());
    expect(detailGets).toBe(1);
    expect(client.getQueryData(vocDetailKey(client, VOC_ID))).toBeUndefined();
  });

  it('triggers exactly one detail read on refusal and shows summary state when detail answers a summary', async () => {
    let detailGets = 0;
    const summary: VocSummaryEnvelope = {
      id: VOC_ID,
      display_id: DETAIL_ENVELOPE.display_id,
      primary_managed_system_id: DETAIL_ENVELOPE.primary_managed_system_id,
      reporter_facing_status: DETAIL_ENVELOPE.reporter_facing_status,
      created_at: DETAIL_ENVELOPE.created_at,
      permission_decisions: { _self: { state: 'summary_visible' } },
    };
    vi.mocked(apiClient).mockImplementation(async () => {
      detailGets += 1;
      return { data: summary } as never;
    });

    render(<QueryClientProvider client={client}><DetailWithReply /></QueryClientProvider>);
    await waitFor(() => expect(shown()).toEqual(ENTRIES.public));

    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();

    await waitFor(() => expect(screen.getByTestId('detail-summary')).toHaveTextContent(DETAIL_ENVELOPE.display_id));
    expect(detailGets).toBe(1);
  });

  it.each([
    ['503', new ApiError(503, { code: 'internal.unexpected', message: 'x' })],
    ['408', new ApiError(408, { code: 'internal.unexpected', message: 'x' })],
    ['429', new ApiError(429, { code: 'rate_limited.actor', message: 'x' })],
    ['network error', new TypeError('Failed to fetch')],
  ])('shows loading during the automatic retry, shows failure once %s ends in error, and restores with empty composer on retry', async (_label, detailError) => {
    let detailGets = 0;
    let rejectRetry!: (err: Error) => void;
    let recover = false;
    vi.mocked(apiClient).mockImplementation((method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailGets += 1;
        if (recover) {
          return Promise.resolve({
            data: {
              ...DETAIL_ENVELOPE,
              reporter_id: ME_RESPONSE.actor.id,
              conversation_timeline: [entry(5, 'public_update')],
              conversation_page: { has_more: false },
            },
          }) as never;
        }
        if (detailGets === 1) return Promise.reject(detailError);
        return new Promise((_resolve, reject) => {
          rejectRetry = reject;
        });
      }
      return Promise.resolve({ data: {} }) as never;
    });

    client.setQueryData(ME_QUERY_KEY, ME_RESPONSE);
    client.setQueryData(workspaceActorsQueryKey, { items: [ME_RESPONSE.actor] });
    client.setQueryData(vocDetailKey(client, VOC_ID), {
      ...DETAIL_ENVELOPE,
      reporter_id: ME_RESPONSE.actor.id,
      conversation_timeline: [entry(5, 'public_update')],
      conversation_page: { has_more: false },
    });

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <ReporterVocDetail vocId={VOC_ID} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(shown()).toEqual([5, 6]));

    const textbox = screen.getByRole('textbox', { name: '신고자 답글 내용' });
    fireEvent.click(textbox);
    expect(textbox).toHaveTextContent('hello');

    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();

    // During the one automatic retry, the new generation shows loading without former detail or entries.
    await waitFor(() => expect(rejectRetry).toBeTypeOf('function'));
    expect(detailGets).toBe(2);
    expect(screen.queryByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeNull();
    expect(shown()).toEqual([]);

    // Once the automatic retry fails, neither former conversation nor former detail is shown.
    await act(async () => {
      rejectRetry(detailError);
    });
    await waitFor(() => expect(screen.getByText('데이터를 불러오지 못했습니다.')).toBeVisible());
    expect(screen.queryByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeNull();
    expect(shown()).toEqual([]);
    expect(screen.getByRole('button', { name: RETRY })).toBeEnabled();

    // A repeated refusal while the record stands causes no extra detail read.
    await act(async () => {
      await client.refetchQueries({ queryKey: vocConversationPrefix(VOC_ID) });
    });
    expect(detailGets).toBe(2);

    // A later successful detail read via retry shows the detail again.
    recover = true;
    failure = null;
    fireEvent.click(screen.getByRole('button', { name: RETRY }));
    await waitFor(() => expect(screen.getByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeVisible());
    expect(detailGets).toBe(3);
    expect(screen.getByRole('textbox', { name: '신고자 답글 내용' })).toHaveTextContent('');
  });

  it('shows loading (never not-found or former detail) when the detail re-read is paused offline, including on a later open, and restores it once online', async () => {
    let detailGets = 0;
    vi.mocked(apiClient).mockImplementation(async (method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailGets += 1;
        return {
          data: {
            ...DETAIL_ENVELOPE,
            reporter_id: ME_RESPONSE.actor.id,
            conversation_timeline: [entry(5, 'public_update')],
            conversation_page: { has_more: false },
          },
        } as never;
      }
      return { data: {} } as never;
    });

    client.setQueryData(ME_QUERY_KEY, ME_RESPONSE);
    client.setQueryData(workspaceActorsQueryKey, { items: [ME_RESPONSE.actor] });
    client.setQueryData(vocDetailKey(client, VOC_ID), {
      ...DETAIL_ENVELOPE,
      reporter_id: ME_RESPONSE.actor.id,
      conversation_timeline: [entry(5, 'public_update')],
      conversation_page: { has_more: false },
    });

    const view = render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <ReporterVocDetail vocId={VOC_ID} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(shown()).toEqual([5, 6]));

    // Browser goes offline just as the refusal lands so the detail re-read cannot start (paused).
    vi.mocked(apiRequest).mockImplementationOnce(async () => {
      onlineManager.setOnline(false);
      throw new ApiError(403, { code: 'permission.denied', message: 'x' });
    });
    await reread();

    await waitFor(() => expect(screen.getByLabelText('VOC 상세 불러오는 중')).toBeVisible());
    expect(screen.queryByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeNull();
    expect(screen.queryByText('VOC를 찾을 수 없습니다')).toBeNull();
    expect(shown()).toEqual([]);
    expect(detailGets).toBe(0);

    // Reopening the detail while still offline also shows loading, never former detail or not-found.
    view.unmount();
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <ReporterVocDetail vocId={VOC_ID} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText('VOC 상세 불러오는 중')).toBeVisible());
    expect(screen.queryByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeNull();
    expect(screen.queryByText('VOC를 찾을 수 없습니다')).toBeNull();
    expect(detailGets).toBe(0);

    // Once back online, the paused detail read runs and restores the detail.
    failure = null;
    act(() => {
      onlineManager.setOnline(true);
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeVisible());
    expect(detailGets).toBe(1);
  });

  it('withholds a detail opened later after a failed detail re-read until a detail read succeeds', async () => {
    let detailGets = 0;
    let shouldSucceed = false;
    vi.mocked(apiClient).mockImplementation(async (method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailGets += 1;
        if (!shouldSucceed) {
          throw new ApiError(503, { code: 'internal.unexpected', message: 'x' });
        }
        return {
          data: {
            ...DETAIL_ENVELOPE,
            conversation_timeline: [entry(5, 'public_update')],
            conversation_page: { has_more: false },
          },
        } as never;
      }
      return { data: {} } as never;
    });

    const view = render(<QueryClientProvider client={client}><DetailWithReply /></QueryClientProvider>);
    await waitFor(() => expect(shown()).toEqual(ENTRIES.public));

    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByTestId('detail-withdrawn')).toBeVisible());
    expect(detailGets).toBe(2);

    // Closing and reopening the detail while the server still returns 503 never shows the former detail.
    view.unmount();
    render(<QueryClientProvider client={client}><DetailWithReply /></QueryClientProvider>);
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    await waitFor(() => expect(detailGets).toBe(4));
    await waitFor(() => expect(screen.getByTestId('detail-withdrawn')).toBeVisible());

    shouldSucceed = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: vocDetailKey(client, VOC_ID), exact: true });
    });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(DETAIL_ENVELOPE.title));
  });

  describe('typed text across detail re-read outcomes in operator panel and reporter detail', () => {
    function seedRealDetailCache() {
      client.setQueryData(ME_QUERY_KEY, ME_RESPONSE);
      client.setQueryData(workspaceActorsQueryKey, { items: [ME_RESPONSE.actor] });
      client.setQueryData(vocDetailKey(client, VOC_ID), {
        ...DETAIL_ENVELOPE,
        reporter_id: ME_RESPONSE.actor.id,
        conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
        conversation_page: { has_more: false },
      });
    }

    function mockAuxiliaryApiClient(detailHandler: (opts?: { signal?: AbortSignal }) => Promise<unknown>) {
      vi.mocked(apiClient).mockImplementation((method, path, opts) => {
        if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
          return detailHandler(opts) as never;
        }
        if (path.startsWith('/me/permissions/check')) {
          return Promise.resolve({ data: { state: 'approved', decision: { allow: true } } }) as never;
        }
        if (path.startsWith('/analytics-areas')) {
          return Promise.resolve({ data: { items: [] } }) as never;
        }
        return pendingUntilAborted(opts?.signal);
      });
    }

    it.each([
      ['operator panel', 'operator' as const, '담당자 답변 내용'],
      ['reporter detail', 'reporter' as const, '신고자 답글 내용'],
    ])('%s: keeps typed text when the detail re-read after refusal succeeds', async (_label, surface, editorLabel) => {
      seedRealDetailCache();
      mockAuxiliaryApiClient(async () => ({
        data: {
          ...DETAIL_ENVELOPE,
          reporter_id: ME_RESPONSE.actor.id,
          conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
          conversation_page: { has_more: false },
        },
      }));

      render(
        <QueryClientProvider client={client}>
          <HostSeamProvider value={HOST}>
            {surface === 'operator' ? (
              <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
            ) : (
              <ReporterVocDetail vocId={VOC_ID} />
            )}
          </HostSeamProvider>
        </QueryClientProvider>,
      );

      await waitFor(() => expect(shown()).toEqual([5, 6]));
      const textbox = screen.getByRole('textbox', { name: editorLabel });
      fireEvent.click(textbox);
      expect(textbox).toHaveTextContent('hello');

      failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
      await reread();

      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
      expect(screen.getByRole('textbox', { name: editorLabel })).toHaveTextContent('hello');
    });

    it.each([
      ['operator panel', 'operator' as const, '담당자 답변 내용'],
      ['reporter detail', 'reporter' as const, '신고자 답글 내용'],
    ])('%s: discards typed text when the detail re-read after refusal fails with 503', async (_label, surface, editorLabel) => {
      seedRealDetailCache();
      let detailGets = 0;
      let recover = false;
      mockAuxiliaryApiClient(async () => {
        detailGets += 1;
        if (!recover) {
          throw new ApiError(503, { code: 'internal.unexpected', message: 'x' });
        }
        return {
          data: {
            ...DETAIL_ENVELOPE,
            reporter_id: ME_RESPONSE.actor.id,
            conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
            conversation_page: { has_more: false },
          },
        };
      });

      render(
        <QueryClientProvider client={client}>
          <HostSeamProvider value={HOST}>
            {surface === 'operator' ? (
              <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
            ) : (
              <ReporterVocDetail vocId={VOC_ID} />
            )}
          </HostSeamProvider>
        </QueryClientProvider>,
      );

      await waitFor(() => expect(shown()).toEqual([5, 6]));
      const textbox = screen.getByRole('textbox', { name: editorLabel });
      fireEvent.click(textbox);
      expect(textbox).toHaveTextContent('hello');

      failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
      await reread();

      await waitFor(() => expect(screen.getByText('데이터를 불러오지 못했습니다.')).toBeVisible());
      expect(detailGets).toBe(2);
      expect(screen.queryByRole('textbox', { name: editorLabel })).toBeNull();
      expect(screen.queryByText(DETAIL_ENVELOPE.title)).toBeNull();
      expect(shown()).toEqual([]);

      // After a later successful detail read, the panel renders again with an empty composer.
      recover = true;
      failure = null;
      if (surface === 'reporter') {
        fireEvent.click(screen.getByRole('button', { name: RETRY }));
      } else {
        await act(async () => {
          await client.refetchQueries({ queryKey: vocDetailKey(client, VOC_ID), exact: true });
        });
      }
      await waitFor(() => expect(screen.getByRole('textbox', { name: editorLabel })).toBeVisible());
      expect(screen.getByRole('textbox', { name: editorLabel })).toHaveTextContent('');
    });
  });
});

describe('aborted reads and client.clear()', () => {
  it('does not remove the refusal record when an aborted conversation read succeeds', async () => {
    await readBoth('public');
    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));

    let resolveConv!: (value: { data: ConversationPage }) => void;
    let convSignal: AbortSignal | undefined;
    vi.mocked(apiRequest).mockImplementation((_method, _path, _schema, opts) => {
      convSignal = opts?.signal;
      return new Promise((resolve) => { resolveConv = resolve as typeof resolveConv; });
    });

    const convKey = vocConversationKey(client, VOC_ID, undefined);
    const pendingRefetch = client.refetchQueries({ queryKey: convKey, exact: true });
    await waitFor(() => expect(resolveConv).toBeTypeOf('function'));
    await client.cancelQueries({ queryKey: convKey, exact: true });
    expect(convSignal?.aborted).toBe(true);

    await act(async () => {
      resolveConv({ data: page([entry(6, 'public_update')]) });
      await pendingRefetch;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');
    expect(shown()).toEqual([]);
  });

  it('does not create a refusal record when an aborted conversation read is refused', async () => {
    await readBoth('public');

    let rejectConv!: (err: Error) => void;
    let convSignal: AbortSignal | undefined;
    vi.mocked(apiRequest).mockImplementation((_method, _path, _schema, opts) => {
      convSignal = opts?.signal;
      return new Promise((_resolve, reject) => { rejectConv = reject; });
    });

    const convKey = vocConversationKey(client, VOC_ID, undefined);
    const pendingRefetch = client.refetchQueries({ queryKey: convKey, exact: true });
    await waitFor(() => expect(rejectConv).toBeTypeOf('function'));
    await client.cancelQueries({ queryKey: convKey, exact: true });
    expect(convSignal?.aborted).toBe(true);

    await act(async () => {
      rejectConv(new ApiError(403, { code: 'permission.denied', message: 'x' }));
      await pendingRefetch;
      await Promise.resolve();
    });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(shown()).toEqual(ENTRIES.public);
  });

  it('writes nothing when a buffered refusal settles after client.clear()', async () => {
    await readBoth('public');

    let rejectConv!: (err: Error) => void;
    let convSignal: AbortSignal | undefined;
    vi.mocked(apiRequest).mockImplementation((_method, _path, _schema, opts) => {
      convSignal = opts?.signal;
      return new Promise((_resolve, reject) => { rejectConv = reject; });
    });

    void client.refetchQueries({ queryKey: vocConversationKey(client, VOC_ID, undefined), exact: true });
    await waitFor(() => expect(rejectConv).toBeTypeOf('function'));

    act(() => client.clear());
    expect(convSignal?.aborted).toBe(true);

    await act(async () => {
      rejectConv(new ApiError(403, { code: 'permission.denied', message: 'x' }));
      await Promise.resolve();
    });

    expect(client.getQueryData(['voc-read-state'])).toBeUndefined();
  });

  it('does not clear a new refusal when a buffered success from before client.clear() settles', async () => {
    const view = mount();
    await waitFor(() => expect(shown()).toEqual(ENTRIES.public));

    let resolveOld!: (value: { data: ConversationPage }) => void;
    let oldSignal: AbortSignal | undefined;
    vi.mocked(apiRequest).mockImplementationOnce((_method, _path, _schema, opts) => {
      oldSignal = opts?.signal;
      return new Promise((resolve) => { resolveOld = resolve as typeof resolveOld; });
    });

    void client.refetchQueries({ queryKey: vocConversationKey(client, VOC_ID, undefined), exact: true });
    await waitFor(() => expect(resolveOld).toBeTypeOf('function'));

    view.unmount();
    act(() => client.clear());
    expect(oldSignal?.aborted).toBe(true);

    // A fresh refusal in the cleared cache must survive the old buffered success.
    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    client.setQueryData(vocDetailKey(client, VOC_ID), {
      ...DETAIL_ENVELOPE,
      conversation_timeline: [entry(5, 'public_update')],
      conversation_page: { has_more: false },
    });
    mount();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));

    await act(async () => {
      resolveOld({ data: page([entry(6, 'public_update')]) });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');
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
    await open(tab);
    expect(shown()).toEqual([]);

    // Access returns; posting invalidates the VOC prefix, whose re-read recovers the conversation.
    failure = null;
    vi.mocked(apiClient).mockImplementation(async (method, path) => {
      if (method === 'POST') return { data: { voc: DETAIL_ENVELOPE } } as never;
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        return {
          data: {
            ...DETAIL_ENVELOPE,
            conversation_timeline: [postedEntry, entry(8, 'internal_comment'), entry(5, 'public_update')],
            conversation_page: { has_more: false },
          },
        } as never;
      }
      return pendingUntilAborted();
    });

    fireEvent.click(screen.getByRole('textbox', { name: ariaLabel }));
    fireEvent.click(screen.getByRole('button', { name: submitLabel }));

    await waitFor(() => expect(shown()).toEqual(expectedIds));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stops with a bounded number of requests when the detail is authorized and the conversation is refused every time', async () => {
    let detailGetCount = 0;
    let conversationGetCount = 0;

    render(
      <QueryClientProvider client={client}>
        <DetailWithComposers />
      </QueryClientProvider>,
    );
    await open('public');
    await waitFor(() => expect(shown()).toEqual(ENTRIES.public));

    vi.mocked(apiClient).mockImplementation(async (method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailGetCount += 1;
        return {
          data: {
            ...DETAIL_ENVELOPE,
            conversation_timeline: [entry(5, 'public_update')],
            conversation_page: { has_more: false },
          },
        } as never;
      }
      if (method === 'POST') return { data: { voc: DETAIL_ENVELOPE } } as never;
      return pendingUntilAborted();
    });
    vi.mocked(apiRequest).mockImplementation(async () => {
      conversationGetCount += 1;
      throw new ApiError(403, { code: 'permission.denied', message: 'x' });
    });

    // Initial refusal triggers 1 detail GET -> 1 conversation GET -> stops because a record already stands.
    await reread();
    await waitFor(() => expect(detailGetCount).toBe(1));
    await waitFor(() => expect(conversationGetCount).toBe(2));
    // Flush microtasks to prove no further loop is scheduled.
    await act(async () => { await Promise.resolve(); });

    expect(detailGetCount).toBe(1);
    expect(conversationGetCount).toBe(2);
    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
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
  it('discards a detail read started before the refusal so recovery and remount show no former entry', async () => {
    client.setQueryData(ME_QUERY_KEY, ME_RESPONSE);
    client.setQueryData(workspaceActorsQueryKey, { items: [ME_RESPONSE.actor] });
    client.setQueryData(vocDetailKey(client, VOC_ID), {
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

    let resolveFirstDetail!: (value: { data: VocDetailEnvelope }) => void;
    let detailCalls = 0;
    vi.mocked(apiClient).mockImplementation((method, path, opts) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailCalls += 1;
        if (detailCalls === 1) {
          return new Promise((resolve) => { resolveFirstDetail = resolve as typeof resolveFirstDetail; });
        }
        return pendingUntilAborted(opts?.signal);
      }
      return Promise.resolve({ data: {} }) as never;
    });
    const detailRefetch = client.refetchQueries({ queryKey: vocDetailKey(client, VOC_ID), exact: true });
    await waitFor(() => expect(resolveFirstDetail).toBeTypeOf('function'));

    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByLabelText('VOC 상세 불러오는 중')).toBeVisible());

    await act(async () => {
      resolveFirstDetail({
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

    expect(screen.queryByRole('heading', { name: '갱신된 신고자 제목' })).toBeNull();
    expect(shown()).toEqual([]);

    view.unmount();
    const savedMock = vi.mocked(apiRequest).getMockImplementation();
    vi.mocked(apiRequest).mockImplementation((_method, _path, _schema, opts) => pendingUntilAborted(opts?.signal));
    vi.mocked(apiClient).mockImplementation(async () => ({
      data: {
        ...DETAIL_ENVELOPE,
        reporter_id: ME_RESPONSE.actor.id,
        conversation_timeline: [],
        conversation_page: { has_more: false },
      },
    }) as never);
    render(
      <QueryClientProvider client={client}>
        <ReporterVocDetail vocId={VOC_ID} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.'));
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(screen.queryByText(LOADING)).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();

    if (savedMock) vi.mocked(apiRequest).mockImplementation(savedMock);
    failure = null;
    await client.cancelQueries({ queryKey: vocConversationPrefix(VOC_ID) });
    await reread();
    await waitFor(() => expect(shown()).toEqual([6]));
  });

  it('brings the conversation back on reply when the own reading pane is opened with an upper-case id', async () => {
    const lowerId = '00000000-0000-4000-8000-00000000abcd';
    const upperId = lowerId.toUpperCase();
    const ownDetail: VocDetailEnvelope = {
      ...DETAIL_ENVELOPE,
      id: lowerId,
      reporter_id: ME_RESPONSE.actor.id,
      conversation_timeline: [entry(5, 'public_update')],
      conversation_page: { has_more: false },
    };
    const publicView: PublicVocView = {
      id: lowerId,
      display_id: DETAIL_ENVELOPE.display_id,
      title: DETAIL_ENVELOPE.title,
      managed_system: { id: DETAIL_ENVELOPE.primary_managed_system_id, name: 'Test MS' },
      reporter_facing_status: DETAIL_ENVELOPE.reporter_facing_status,
      created_at: DETAIL_ENVELOPE.created_at,
      updated_at: DETAIL_ENVELOPE.updated_at,
      description_rich_content: null,
      mine: true,
      entries: [],
      attachments: [],
    };

    client.setQueryData(ME_QUERY_KEY, ME_RESPONSE);
    client.setQueryData(workspaceActorsQueryKey, { items: [ME_RESPONSE.actor] });
    client.setQueryData(['voc-public', upperId], publicView);
    client.setQueryData(vocDetailKey(client, lowerId), ownDetail);

    vi.mocked(apiClient).mockImplementation(async (method, path) => {
      if (method === 'GET' && path === `/vocs/${lowerId}`) return { data: ownDetail } as never;
      return pendingUntilAborted();
    });

    render(
      <QueryClientProvider client={client}>
        <VocReadingPane vocId={upperId} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(shown()).toEqual([5, 6]));

    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
    expect(shown()).toEqual([]);

    // Access returns; reply invalidates ['voc', lowerId], which must refetch the open detail and recover conversation.
    failure = null;
    vi.mocked(apiClient).mockImplementation(async (method, path) => {
      if (method === 'POST') return { data: { voc: ownDetail } } as never;
      if (method === 'GET' && path === `/vocs/${lowerId}`) {
        return {
          data: {
            ...ownDetail,
            conversation_timeline: [entry(7, 'reporter_reply'), entry(5, 'public_update')],
            conversation_page: { has_more: false },
          },
        } as never;
      }
      return pendingUntilAborted();
    });

    fireEvent.click(screen.getByRole('textbox', { name: '신고자 답글 내용' }));
    fireEvent.click(screen.getByRole('button', { name: '답글 보내기' }));

    await waitFor(() => expect(shown()).toEqual([5, 6, 7]));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('generation-keyed reread regressions (#4845)', () => {
  it('C7: keeps former detail and conversation off screen while a resumed offline detail read is held, then renders the fresh detail', async () => {
    let resolveDetail!: (value: { data: VocDetailEnvelope }) => void;
    let detailGets = 0;
    vi.mocked(apiClient).mockImplementation((method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailGets += 1;
        return new Promise((resolve) => { resolveDetail = resolve as typeof resolveDetail; });
      }
      return pendingUntilAborted();
    });

    client.setQueryData(ME_QUERY_KEY, ME_RESPONSE);
    client.setQueryData(workspaceActorsQueryKey, { items: [ME_RESPONSE.actor] });
    client.setQueryData(vocDetailKey(client, VOC_ID), {
      ...DETAIL_ENVELOPE,
      reporter_id: ME_RESPONSE.actor.id,
      conversation_timeline: [entry(5, 'public_update')],
      conversation_page: { has_more: false },
    });

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <ReporterVocDetail vocId={VOC_ID} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(shown()).toEqual([5, 6]));

    vi.mocked(apiRequest).mockImplementationOnce(async () => {
      onlineManager.setOnline(false);
      throw new ApiError(403, { code: 'permission.denied', message: 'x' });
    });
    await reread();

    await waitFor(() => expect(screen.queryByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeNull());
    expect(screen.queryByText('VOC를 찾을 수 없습니다')).toBeNull();
    expect(shown()).toEqual([]);
    expect(detailGets).toBe(0);

    // Reconnect while the resumed detail GET is held: former detail and conversation must not return.
    failure = null;
    act(() => {
      onlineManager.setOnline(true);
    });
    await waitFor(() => expect(detailGets).toBe(1));
    expect(screen.queryByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeNull();
    expect(screen.queryByText('VOC를 찾을 수 없습니다')).toBeNull();
    expect(shown()).toEqual([]);

    await act(async () => {
      resolveDetail({
        data: {
          ...DETAIL_ENVELOPE,
          title: '다시 읽은 최신 제목',
          reporter_id: ME_RESPONSE.actor.id,
          conversation_timeline: [entry(12, 'public_update')],
          conversation_page: { has_more: false },
        },
      });
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: '다시 읽은 최신 제목' })).toBeVisible());
    expect(screen.queryByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeNull();
  });

  it('C1a: held detail read at a repeated refusal on the other tab never restores former inline entries after recovery', async () => {
    let resolveHeldDetail!: (value: { data: VocDetailEnvelope }) => void;
    let detailGets = 0;
    vi.mocked(apiClient).mockImplementation((method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailGets += 1;
        return new Promise((resolve) => { resolveHeldDetail = resolve as typeof resolveHeldDetail; });
      }
      return pendingUntilAborted();
    });

    function OtherKindRefuser(): null {
      useVocConversation({ vocId: VOC_ID, kind: 'internal_comment' });
      return null;
    }

    render(
      <QueryClientProvider client={client}>
        <Detail />
        <OtherKindRefuser />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(shown()).toEqual([5, 6]));

    // First refusal starts a detail re-read that stays held.
    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await act(async () => {
      await client.refetchQueries({ queryKey: vocConversationKey(client, VOC_ID, undefined), type: 'active' });
    });
    await waitFor(() => expect(detailGets).toBe(1));

    // While the detail re-read is held, the other conversation kind is refused too.
    await act(async () => {
      await client.refetchQueries({ queryKey: vocConversationKey(client, VOC_ID, 'internal_comment'), type: 'active' });
    });

    // Access returns as the held detail answers late with former content including entry(5) and entry(8).
    failure = null;
    await act(async () => {
      resolveHeldDetail({
        data: {
          ...DETAIL_ENVELOPE,
          title: '이전 상세 제목',
          conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
          conversation_page: { has_more: false },
        },
      });
    });

    // Only the fresh conversation page entry (6) may be shown, never former inline entry 5.
    await reread();
    await waitFor(() => expect(shown()).toEqual([6]));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('C1b: a cache-empty detail read in flight at the refusal never publishes former content when it settles late', async () => {
    client.clear();
    let resolveEmptyDetail!: (value: { data: VocDetailEnvelope }) => void;
    let detailGets = 0;
    vi.mocked(apiClient).mockImplementation((method, path, opts) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailGets += 1;
        if (detailGets === 1) {
          // Intentionally ignore signal so the pre-refusal answer settles late.
          return new Promise((resolve) => { resolveEmptyDetail = resolve as typeof resolveEmptyDetail; });
        }
        return pendingUntilAborted(opts?.signal);
      }
      return pendingUntilAborted(opts?.signal);
    });

    let refuseConv!: (err: Error) => void;
    vi.mocked(apiRequest).mockImplementationOnce(
      () => new Promise((_resolve, reject) => { refuseConv = reject; }),
    );

    function DetailAndConversation(): React.ReactElement {
      const detail = useVocDetail(VOC_ID);
      const conv = useVocConversation({ vocId: VOC_ID });
      return (
        <div>
          {detail.data && 'title' in detail.data ? <h1>{detail.data.title}</h1> : <p>no-detail</p>}
          <p data-testid="conv-count">{conv.data?.pages.flatMap((p) => p.items).length ?? 0}</p>
        </div>
      );
    }

    render(
      <QueryClientProvider client={client}>
        <DetailAndConversation />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(detailGets).toBe(1));
    await waitFor(() => expect(refuseConv).toBeTypeOf('function'));

    // Conversation is refused while the cache-empty detail read is in flight.
    await act(async () => {
      refuseConv(new ApiError(403, { code: 'permission.denied', message: 'x' }));
    });

    // The pre-refusal detail read answers late with former content.
    await act(async () => {
      resolveEmptyDetail({
        data: {
          ...DETAIL_ENVELOPE,
          title: '거절 전 읽은 제목',
          conversation_timeline: [entry(5, 'public_update')],
          conversation_page: { has_more: false },
        },
      });
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(screen.queryByRole('heading', { name: '거절 전 읽은 제목' })).toBeNull();
    expect(screen.getByText('no-detail')).toBeVisible();
  });

  it('C5: a cancelled detail read whose 403 arrives late keeps data and typed text both during a live replacement and after it commits', async () => {
    client.setQueryData(ME_QUERY_KEY, ME_RESPONSE);
    client.setQueryData(workspaceActorsQueryKey, { items: [ME_RESPONSE.actor] });
    client.setQueryData(vocDetailKey(client, VOC_ID), {
      ...DETAIL_ENVELOPE,
      reporter_id: ME_RESPONSE.actor.id,
      conversation_timeline: [entry(5, 'public_update')],
      conversation_page: { has_more: false },
    });

    let rejectFirst!: (err: Error) => void;
    let resolveSecond!: (value: { data: VocDetailEnvelope }) => void;
    let rejectThird!: (err: Error) => void;
    let detailCalls = 0;
    vi.mocked(apiClient).mockImplementation((method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailCalls += 1;
        if (detailCalls === 1) return new Promise((_resolve, reject) => { rejectFirst = reject; });
        if (detailCalls === 2) return new Promise((resolve) => { resolveSecond = resolve as typeof resolveSecond; });
        if (detailCalls === 3) return new Promise((_resolve, reject) => { rejectThird = reject; });
        return Promise.resolve({
          data: {
            ...DETAIL_ENVELOPE,
            title: '교체 완료 제목',
            reporter_id: ME_RESPONSE.actor.id,
            conversation_timeline: [entry(5, 'public_update')],
            conversation_page: { has_more: false },
          },
        }) as never;
      }
      return pendingUntilAborted();
    });

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <ReporterVocDetail vocId={VOC_ID} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(shown()).toEqual([5, 6]));

    const textbox = screen.getByRole('textbox', { name: '신고자 답글 내용' });
    fireEvent.click(textbox);
    expect(textbox).toHaveTextContent('hello');

    // Case 1: first read is cancelled by a live replacement read, then first read rejects late with 403.
    void client.refetchQueries({ queryKey: vocPrefix(VOC_ID) });
    await waitFor(() => expect(detailCalls).toBe(1));
    void client.refetchQueries({ queryKey: vocPrefix(VOC_ID) }, { cancelRefetch: true });
    await waitFor(() => expect(detailCalls).toBe(2));

    await act(async () => {
      rejectFirst(new ApiError(403, { code: 'permission.denied', message: 'x' }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.getByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeVisible();
    expect(screen.getByRole('textbox', { name: '신고자 답글 내용' })).toHaveTextContent('hello');

    await act(async () => {
      resolveSecond({
        data: {
          ...DETAIL_ENVELOPE,
          title: '첫 교체 제목',
          reporter_id: ME_RESPONSE.actor.id,
          conversation_timeline: [entry(5, 'public_update')],
          conversation_page: { has_more: false },
        },
      });
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: '첫 교체 제목' })).toBeVisible());
    expect(screen.getByRole('textbox', { name: '신고자 답글 내용' })).toHaveTextContent('hello');

    // Case 2: third read is cancelled by a replacement that commits first, then third read rejects late with 403.
    void client.refetchQueries({ queryKey: vocPrefix(VOC_ID) });
    await waitFor(() => expect(detailCalls).toBe(3));
    await act(async () => {
      await client.refetchQueries({ queryKey: vocPrefix(VOC_ID) }, { cancelRefetch: true });
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: '교체 완료 제목' })).toBeVisible());

    await act(async () => {
      rejectThird(new ApiError(403, { code: 'permission.denied', message: 'x' }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.getByRole('heading', { name: '교체 완료 제목' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: '신고자 답글 내용' })).toHaveTextContent('hello');
  });

  it.each([
    ['operator panel', 'operator' as const, '담당자 답변 내용'],
    ['reporter detail', 'reporter' as const, '신고자 답글 내용'],
  ])('draft (a) %s: really re-reads the detail with a fresh title and keeps typed text', async (_label, surface, editorLabel) => {
    client.setQueryData(ME_QUERY_KEY, ME_RESPONSE);
    client.setQueryData(workspaceActorsQueryKey, { items: [ME_RESPONSE.actor] });
    client.setQueryData(vocDetailKey(client, VOC_ID), {
      ...DETAIL_ENVELOPE,
      reporter_id: ME_RESPONSE.actor.id,
      conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
      conversation_page: { has_more: false },
    });

    let detailGets = 0;
    vi.mocked(apiClient).mockImplementation((method, path, opts) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailGets += 1;
        return Promise.resolve({
          data: {
            ...DETAIL_ENVELOPE,
            title: '다시 읽은 상세 제목',
            reporter_id: ME_RESPONSE.actor.id,
            conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
            conversation_page: { has_more: false },
          },
        }) as never;
      }
      if (path.startsWith('/me/permissions/check')) {
        return Promise.resolve({ data: { state: 'approved', decision: { allow: true } } }) as never;
      }
      if (path.startsWith('/analytics-areas')) {
        return Promise.resolve({ data: { items: [] } }) as never;
      }
      return pendingUntilAborted(opts?.signal);
    });

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          {surface === 'operator' ? (
            <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
          ) : (
            <ReporterVocDetail vocId={VOC_ID} />
          )}
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(shown()).toEqual([5, 6]));
    const textbox = screen.getByRole('textbox', { name: editorLabel });
    fireEvent.click(textbox);
    expect(textbox).toHaveTextContent('hello');

    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();

    await waitFor(() => expect(detailGets).toBe(1));
    await waitFor(() => expect(screen.getByRole('heading', { name: '다시 읽은 상세 제목' })).toBeVisible());
    expect(screen.getByRole('textbox', { name: editorLabel })).toHaveTextContent('hello');
  });

  it.each([
    ['operator panel', 'operator' as const, '담당자 답변 내용'],
    ['reporter detail', 'reporter' as const, '신고자 답글 내용'],
  ])('draft (d) %s: discards typed text when the detail re-read ends in a final failure (404)', async (_label, surface, editorLabel) => {
    client.setQueryData(ME_QUERY_KEY, ME_RESPONSE);
    client.setQueryData(workspaceActorsQueryKey, { items: [ME_RESPONSE.actor] });
    client.setQueryData(vocDetailKey(client, VOC_ID), {
      ...DETAIL_ENVELOPE,
      reporter_id: ME_RESPONSE.actor.id,
      conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
      conversation_page: { has_more: false },
    });

    let recover = false;
    vi.mocked(apiClient).mockImplementation((method, path, opts) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        if (!recover) return Promise.reject(new ApiError(404, { code: 'not_found.record', message: 'x' }));
        return Promise.resolve({
          data: {
            ...DETAIL_ENVELOPE,
            title: '복구된 제목',
            reporter_id: ME_RESPONSE.actor.id,
            conversation_timeline: [entry(8, 'internal_comment'), entry(5, 'public_update')],
            conversation_page: { has_more: false },
          },
        }) as never;
      }
      if (path.startsWith('/me/permissions/check')) {
        return Promise.resolve({ data: { state: 'approved', decision: { allow: true } } }) as never;
      }
      if (path.startsWith('/analytics-areas')) {
        return Promise.resolve({ data: { items: [] } }) as never;
      }
      return pendingUntilAborted(opts?.signal);
    });

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          {surface === 'operator' ? (
            <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
          ) : (
            <ReporterVocDetail vocId={VOC_ID} />
          )}
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(shown()).toEqual([5, 6]));
    const textbox = screen.getByRole('textbox', { name: editorLabel });
    fireEvent.click(textbox);
    expect(textbox).toHaveTextContent('hello');

    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await reread();

    // Wait for the 404 detail answer to settle into the not-found view so the draft is discarded.
    await waitFor(() => expect(screen.getByText(/찾을 수 없습니다/)).toBeVisible());
    expect(screen.queryByRole('textbox', { name: editorLabel })).toBeNull();

    recover = true;
    failure = null;
    await act(async () => {
      await client.refetchQueries({ queryKey: vocPrefix(VOC_ID) });
    });
    await waitFor(() => expect(screen.getByRole('textbox', { name: editorLabel })).toBeVisible());
    expect(screen.getByRole('textbox', { name: editorLabel })).toBeEmptyDOMElement();
  });

  it('point 4 with recovery: repeated refusal keeps detail bounded to one read and never draws former inline entries after recovery', async () => {
    let detailGets = 0;
    let convState: 'refuse' | 'recover' = 'refuse';
    vi.mocked(apiClient).mockImplementation(async (method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailGets += 1;
        return {
          data: {
            ...DETAIL_ENVELOPE,
            conversation_timeline: [entry(5, 'public_update')],
            conversation_page: { has_more: false },
          },
        } as never;
      }
      return { data: {} } as never;
    });

    mount();
    await waitFor(() => expect(shown()).toEqual([5, 6]));

    vi.mocked(apiRequest).mockImplementation(async () => {
      if (convState === 'refuse') throw new ApiError(403, { code: 'permission.denied', message: 'x' });
      return { data: page([entry(12, 'public_update')]) } as never;
    });

    // First refusal triggers 1 detail GET; detail succeeds with entry(5), then conversation is refused again.
    await reread();
    await waitFor(() => expect(detailGets).toBe(1));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
    expect(shown()).toEqual([]);

    // Another refusal while standing must NOT trigger another detail read.
    await reread();
    await act(async () => { await Promise.resolve(); });
    expect(detailGets).toBe(1);

    // Later recovery: only the fresh conversation entry (12) is drawn, never entry(5) from the pre-refusal detail.
    convState = 'recover';
    await reread();
    await waitFor(() => expect(shown()).toEqual([12]));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('point 6: an in-flight mutation settling after a refusal invalidates without writing pre-refusal content under the new key', async () => {
    let resolvePost!: (value: { data: unknown }) => void;
    let detailGets = 0;
    vi.mocked(apiClient).mockImplementation((method, path) => {
      if (method === 'POST') {
        return new Promise((resolve) => { resolvePost = resolve as typeof resolvePost; });
      }
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailGets += 1;
        return Promise.resolve({
          data: {
            ...DETAIL_ENVELOPE,
            title: `최신 상세 ${detailGets}`,
            conversation_timeline: [entry(15, 'public_update')],
            conversation_page: { has_more: false },
          },
        }) as never;
      }
      return pendingUntilAborted();
    });

    function DetailWithReply(): React.ReactElement | null {
      const { data, isLoading } = useVocDetail(VOC_ID);
      if (isLoading) return <p>loading</p>;
      return data && 'conversation_timeline' in data ? (
        <>
          <h1>{data.title}</h1>
          <ConversationTimeline voc={data} canTriage />
          <ReporterReplyComposer voc={data} me={ME_RESPONSE} />
        </>
      ) : null;
    }

    render(
      <QueryClientProvider client={client}>
        <DetailWithReply />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(shown()).toEqual([5, 6]));

    // Start a reply mutation before the refusal lands.
    fireEvent.click(screen.getByRole('textbox', { name: '신고자 답글 내용' }));
    fireEvent.click(screen.getByRole('button', { name: '답글 보내기' }));
    await waitFor(() => expect(resolvePost).toBeTypeOf('function'));

    // Refusal lands while POST is in flight.
    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(detailGets).toBe(1));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));

    // POST settles after the refusal with pre-refusal voc payload; it invalidates and triggers a fresh detail read, never restoring old title/entries.
    failure = null;
    await act(async () => {
      resolvePost({ data: { voc: { ...DETAIL_ENVELOPE, title: '거절 전 응답 제목' } } });
    });

    await waitFor(() => expect(detailGets).toBe(2));
    await waitFor(() => expect(screen.getByRole('heading', { name: '최신 상세 2' })).toBeVisible());
    expect(screen.queryByRole('heading', { name: '거절 전 응답 제목' })).toBeNull();
    expect(screen.queryByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeNull();
  });

  it('moves detail and conversation to new non-repeating generation keys on refusal (also across client.clear())', async () => {
    mount();
    await waitFor(() => expect(shown()).toEqual([5, 6]));

    const oldDetailKey = vocDetailKey(client, VOC_ID);
    const oldConvKey = vocConversationKey(client, VOC_ID, undefined);

    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));

    const newDetailKey = vocDetailKey(client, VOC_ID);
    const newConvKey = vocConversationKey(client, VOC_ID, undefined);
    expect(newDetailKey).not.toEqual(oldDetailKey);
    expect(newConvKey).not.toEqual(oldConvKey);

    // Late writes targeting the captured pre-refusal keys cannot reach the current keys or screen.
    client.setQueryData(oldDetailKey, { ...DETAIL_ENVELOPE, title: '이전 키 제목' });
    client.setQueryData(oldConvKey, { pageParams: [''], pages: [page([entry(99, 'public_update')])] });
    expect(screen.queryByRole('heading', { name: '이전 키 제목' })).toBeNull();
    expect(shown()).toEqual([]);

    // Generations never repeat across client.clear().
    act(() => client.clear());
    const afterClearDetailKey = vocDetailKey(client, VOC_ID);
    const afterClearConvKey = vocConversationKey(client, VOC_ID, undefined);
    expect(afterClearDetailKey).not.toEqual(oldDetailKey);
    expect(afterClearDetailKey).not.toEqual(newDetailKey);
    expect(afterClearConvKey).not.toEqual(oldConvKey);
    expect(afterClearConvKey).not.toEqual(newConvKey);
  });

  it('ignores a conversation read started before a repeated refusal and removes unobserved sibling queries', async () => {
    let detailGets = 0;
    let firstPublicResolve: ((value: unknown) => void) | null = null;
    let refuseInternal = false;
    let publicCallsAfterRefusal = 0;

    vi.mocked(apiClient).mockImplementation(async (method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailGets += 1;
        return {
          data: {
            ...DETAIL_ENVELOPE,
            conversation_timeline: [],
            conversation_page: { has_more: false },
          },
        } as never;
      }
      return { data: {} } as never;
    });

    mount();
    await waitFor(() => expect(shown()).toEqual([5, 6]));

    // Trigger first refusal so the VOC advances to the next generation with a standing refusal.
    let genPhase: 'first-refusal' | 'overlap' | 'recover' = 'first-refusal';
    vi.mocked(apiRequest).mockImplementation((_method, url) => {
      const isInternal = String(url).includes('kind=internal_comment');
      if (genPhase === 'first-refusal') {
        if (!isInternal && detailGets === 0) {
          return Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'x' }));
        }
        if (!isInternal) {
          genPhase = 'overlap';
          return new Promise((resolve) => {
            firstPublicResolve = resolve;
          }) as never;
        }
      }
      if (genPhase === 'overlap') {
        if (isInternal && refuseInternal) {
          return Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'x' }));
        }
        return Promise.resolve({ data: page([entry(21, 'public_update')]) }) as never;
      }
      publicCallsAfterRefusal += 1;
      return Promise.resolve({ data: page([entry(30, 'public_update')]) }) as never;
    });

    await reread();
    await waitFor(() => expect(detailGets).toBe(1));
    await waitFor(() => expect(firstPublicResolve).toBeTypeOf('function'));

    // Switch to internal tab so the in-flight public read becomes unobserved, then refuse internal (second refusal).
    refuseInternal = true;
    fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '내부' })).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
    expect(detailGets).toBe(1);

    // The unobserved public query of this generation is removed from the cache.
    const publicKey = vocConversationKey(client, VOC_ID, undefined);
    expect(client.getQueryCache().find({ queryKey: publicKey, exact: true })).toBeUndefined();

    // The earlier public read resolves after the second refusal; it must neither clear the refusal nor populate the cache.
    await act(async () => {
      firstPublicResolve?.({ data: page([entry(20, 'public_update')]) });
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');
    expect(client.getQueryData(publicKey)).toBeUndefined();

    // Returning to the public tab issues a fresh read started after the second refusal and renders only its fresh entry.
    genPhase = 'recover';
    fireEvent.mouseDown(screen.getByRole('tab', { name: '신고자 대화' }));
    await waitFor(() => expect(shown()).toEqual([30]));
    expect(publicCallsAfterRefusal).toBe(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
