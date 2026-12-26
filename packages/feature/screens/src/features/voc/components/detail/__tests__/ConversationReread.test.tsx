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
  vi.mocked(apiClient).mockImplementation((_method, _path, opts) => pendingUntilAborted(opts?.signal));
  const defaultApiRequest = async (_method: string, path: string, _schema: unknown, opts?: { signal?: AbortSignal }) => {
    if (opts?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (failure) throw failure;
    const internal = new URL(path, 'http://test.local').searchParams.get('kind') === 'internal_comment';
    return { data: page([internal ? entry(9, 'internal_comment') : entry(6, 'public_update')]) } as never;
  };
  vi.mocked(apiRequest).mockImplementation(defaultApiRequest as typeof apiRequest);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  // The detail brings entries of its own: 5 for the reporter, 8 internal.
  client.setQueryData(['voc', VOC_ID], {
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
    // The panel stays mounted while the detail re-read runs.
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
    const detailRefetch = client.refetchQueries({ queryKey: ['voc', VOC_ID] });
    await waitFor(() => expect(resolveFirstDetail).toBeTypeOf('function'));
    expect(firstDetailSignal?.aborted).toBe(false);

    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.'));
    expect(firstDetailSignal?.aborted).toBe(true);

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

    // The cancelled pre-refusal detail answer is discarded and triggers no conversation read.
    expect(vi.mocked(apiRequest).mock.calls.length).toBe(reads);
    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();

    // After recovery, neither the screen nor the detail cache holds the former inline entry.
    failure = null;
    await reread();
    await waitFor(() => expect(shown()).toEqual([ENTRIES[tab][1]]));
    expect(screen.queryByRole('alert')).toBeNull();
    const cachedDetail = client.getQueryData<VocDetailEnvelope>(['voc', VOC_ID]);
    expect(cachedDetail?.conversation_timeline).toEqual([]);
  });

  it('reverts to the emptied detail when the panel closes during a detail read, opens again, and recovers', async () => {
    const view = mount();
    await open(other(tab));
    await waitFor(() => expect(shown()).toEqual(ENTRIES[other(tab)]));
    await open(tab);
    await waitFor(() => expect(shown()).toEqual(ENTRIES[tab]));

    vi.mocked(apiClient).mockImplementation((_method, _path, opts) => pendingUntilAborted(opts?.signal));
    void client.refetchQueries({ queryKey: ['voc', VOC_ID] });

    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.'));

    // Closing the panel cancels the in-flight detail re-read and reverts ['voc', id] to its emptied snapshot.
    view.unmount();

    const savedMock = vi.mocked(apiRequest).getMockImplementation();
    vi.mocked(apiRequest).mockImplementation((_method, _path, _schema, opts) => pendingUntilAborted(opts?.signal));
    mount();
    expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(screen.queryByText(LOADING)).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();

    // Recovery brings only the fresh page; the former inline entry is in neither screen nor detail cache.
    if (savedMock) vi.mocked(apiRequest).mockImplementation(savedMock);
    failure = null;
    await open(tab);
    await client.cancelQueries({ queryKey: ['voc-conversation', VOC_ID] });
    await reread();
    await waitFor(() => expect(shown()).toEqual([ENTRIES[tab][1]]));
    expect(screen.queryByRole('alert')).toBeNull();
    const cachedDetail = client.getQueryData<VocDetailEnvelope>(['voc', VOC_ID]);
    expect(cachedDetail?.conversation_timeline).toEqual([]);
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

    vi.mocked(apiRequest).mockImplementation((_method, _path, _schema, opts) => pendingUntilAborted(opts?.signal));
    await open(other(tab));
    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
  });

  it('clears the conversation when a multi-page refetch is refused on the second page', async () => {
    let refuseSecondPage = false;
    vi.mocked(apiRequest).mockImplementation(async (_method, path, _schema, opts) => {
      if (opts?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      const url = new URL(path, 'http://test.local');
      const internal = url.searchParams.get('kind') === 'internal_comment';
      if (url.searchParams.get('cursor') === 'cursor-1') {
        if (refuseSecondPage) throw new ApiError(403, { code: 'permission.denied', message: 'x' });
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
    expect(client.getQueryData(['voc-conversation', VOC_ID, kindOf(tab)])).toBeUndefined();
    expect(client.getQueryData<VocDetailEnvelope>(['voc', VOC_ID])?.conversation_timeline).toEqual([]);
  });

  it('cancels a live sibling next page at the refusal so neither late settlement nor recovery restores former entries', async () => {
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
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_ID, currentKind], exact: true });
    });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.'));

    // The refusal cancelled the sibling fetch and left it idle with no cached answer.
    expect(otherNextSignal?.aborted).toBe(true);
    const otherQueryState = client.getQueryState(['voc-conversation', VOC_ID, otherKind]);
    expect(otherQueryState?.fetchStatus).toBe('idle');
    expect(otherQueryState?.data).toBeUndefined();

    // Late next page for the other kind settles after the refusal.
    await act(async () => {
      resolveOtherNext({
        data: page([otherKind === 'internal_comment' ? entry(7, 'internal_comment') : entry(4, 'public_update')]),
      });
    });

    expect(client.getQueryData(['voc-conversation', VOC_ID, otherKind])).toBeUndefined();
    await open(other(tab));
    expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();

    // Recovery brings only the fresh page; neither the former page 1 nor the late next page returns.
    failure = null;
    recovered = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_ID, otherKind], exact: true });
    });
    const expectedRecoveredId = otherKind === 'internal_comment' ? 12 : 11;
    await waitFor(() => expect(shown()).toEqual([expectedRecoveredId]));
    expect(screen.queryByRole('alert')).toBeNull();
    const cachedOther = client.getQueryData<{ pages: ConversationPage[] }>(['voc-conversation', VOC_ID, otherKind]);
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
    expect(client.getQueryData(['voc', VOC_ID])).toBeUndefined();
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
  ])('keeps the panel during the automatic retry, withholds the detail once %s ends in error, and restores it on a later read', async (_label, detailError) => {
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
    client.setQueryData(['voc', VOC_ID], {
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

    // During the one automatic retry, the panel and typed text stay mounted with the refusal notice.
    await waitFor(() => expect(rejectRetry).toBeTypeOf('function'));
    expect(detailGets).toBe(2);
    expect(screen.getByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeVisible();
    expect(screen.getByRole('textbox', { name: '신고자 답글 내용' })).toHaveTextContent('hello');
    expect(screen.getByRole('alert')).toHaveTextContent('권한이 없습니다.');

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
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_ID] });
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

  it('withholds the detail when the detail re-read is paused offline, including on a later open, and restores it once online', async () => {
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
    client.setQueryData(['voc', VOC_ID], {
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

    await waitFor(() => expect(screen.getByText('데이터를 불러오지 못했습니다.')).toBeVisible());
    expect(screen.queryByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeNull();
    expect(screen.queryByText('VOC를 찾을 수 없습니다')).toBeNull();
    expect(shown()).toEqual([]);
    expect(detailGets).toBe(0);

    // Reopening the detail while still offline also withholds the former detail.
    view.unmount();
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <ReporterVocDetail vocId={VOC_ID} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByText('데이터를 불러오지 못했습니다.')).toBeVisible());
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
    expect(screen.getByTestId('detail-withdrawn')).toBeVisible();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    await waitFor(() => expect(detailGets).toBe(4));
    expect(screen.getByTestId('detail-withdrawn')).toBeVisible();

    shouldSucceed = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_ID], exact: true });
    });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(DETAIL_ENVELOPE.title));
  });

  describe('typed text across detail re-read outcomes in operator panel and reporter detail', () => {
    function seedRealDetailCache() {
      client.setQueryData(ME_QUERY_KEY, ME_RESPONSE);
      client.setQueryData(workspaceActorsQueryKey, { items: [ME_RESPONSE.actor] });
      client.setQueryData(['voc', VOC_ID], {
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
          await client.refetchQueries({ queryKey: ['voc', VOC_ID], exact: true });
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

    const pendingRefetch = client.refetchQueries({ queryKey: ['voc-conversation', VOC_ID, undefined], exact: true });
    await waitFor(() => expect(resolveConv).toBeTypeOf('function'));
    await client.cancelQueries({ queryKey: ['voc-conversation', VOC_ID, undefined], exact: true });
    expect(convSignal?.aborted).toBe(true);

    await act(async () => {
      resolveConv({ data: page([entry(6, 'public_update')]) });
      await pendingRefetch;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(client.getQueryData<Record<string, unknown>>(['voc-conversation-refusal'])?.[VOC_ID]).toBeDefined();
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

    const pendingRefetch = client.refetchQueries({ queryKey: ['voc-conversation', VOC_ID, undefined], exact: true });
    await waitFor(() => expect(rejectConv).toBeTypeOf('function'));
    await client.cancelQueries({ queryKey: ['voc-conversation', VOC_ID, undefined], exact: true });
    expect(convSignal?.aborted).toBe(true);

    await act(async () => {
      rejectConv(new ApiError(403, { code: 'permission.denied', message: 'x' }));
      await pendingRefetch;
      await Promise.resolve();
    });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(shown()).toEqual(ENTRIES.public);
    expect(client.getQueryData(['voc-conversation-refusal'])).toBeUndefined();
  });

  it('writes nothing when a buffered refusal settles after client.clear()', async () => {
    await readBoth('public');

    let rejectConv!: (err: Error) => void;
    let convSignal: AbortSignal | undefined;
    vi.mocked(apiRequest).mockImplementation((_method, _path, _schema, opts) => {
      convSignal = opts?.signal;
      return new Promise((_resolve, reject) => { rejectConv = reject; });
    });

    void client.refetchQueries({ queryKey: ['voc-conversation', VOC_ID, undefined], exact: true });
    await waitFor(() => expect(rejectConv).toBeTypeOf('function'));

    act(() => client.clear());
    expect(convSignal?.aborted).toBe(true);

    await act(async () => {
      rejectConv(new ApiError(403, { code: 'permission.denied', message: 'x' }));
      await Promise.resolve();
    });

    expect(client.getQueryData(['voc-conversation-refusal'])).toBeUndefined();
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

    void client.refetchQueries({ queryKey: ['voc-conversation', VOC_ID, undefined], exact: true });
    await waitFor(() => expect(resolveOld).toBeTypeOf('function'));

    view.unmount();
    act(() => client.clear());
    expect(oldSignal?.aborted).toBe(true);

    // A fresh refusal in the cleared cache must survive the old buffered success.
    failure = new ApiError(403, { code: 'permission.denied', message: 'x' });
    client.setQueryData(['voc', VOC_ID], {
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

    expect(client.getQueryData<Record<string, unknown>>(['voc-conversation-refusal'])?.[VOC_ID]).toBeDefined();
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

    vi.mocked(apiClient).mockImplementation(async (method) => {
      if (method === 'GET') {
        detailGetCount += 1;
        return {
          data: {
            ...DETAIL_ENVELOPE,
            conversation_timeline: [entry(5, 'public_update')],
            conversation_page: { has_more: false },
          },
        } as never;
      }
      return { data: { voc: DETAIL_ENVELOPE } } as never;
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
    expect(client.getQueryData<VocDetailEnvelope>(['voc', VOC_ID])?.conversation_timeline).toEqual([]);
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

    let resolveFirstDetail!: (value: { data: VocDetailEnvelope }) => void;
    let firstDetailSignal: AbortSignal | undefined;
    let detailCalls = 0;
    vi.mocked(apiClient).mockImplementation((method, path, opts) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        detailCalls += 1;
        if (detailCalls === 1) {
          firstDetailSignal = opts?.signal;
          return new Promise((resolve) => { resolveFirstDetail = resolve as typeof resolveFirstDetail; });
        }
        return pendingUntilAborted(opts?.signal);
      }
      return Promise.resolve({ data: {} }) as never;
    });
    const detailRefetch = client.refetchQueries({ queryKey: ['voc', VOC_ID] });
    await waitFor(() => expect(resolveFirstDetail).toBeTypeOf('function'));

    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.'));
    expect(firstDetailSignal?.aborted).toBe(true);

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

    expect(screen.getByRole('alert')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.');
    expect(shown()).toEqual([]);
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();

    view.unmount();
    const savedMock = vi.mocked(apiRequest).getMockImplementation();
    vi.mocked(apiRequest).mockImplementation((_method, _path, _schema, opts) => pendingUntilAborted(opts?.signal));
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

    if (savedMock) vi.mocked(apiRequest).mockImplementation(savedMock);
    failure = null;
    await client.cancelQueries({ queryKey: ['voc-conversation', VOC_ID] });
    await reread();
    await waitFor(() => expect(shown()).toEqual([6]));
    expect(client.getQueryData<VocDetailEnvelope>(['voc', VOC_ID])?.conversation_timeline).toEqual([]);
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
    client.setQueryData(['voc', lowerId], ownDetail);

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
