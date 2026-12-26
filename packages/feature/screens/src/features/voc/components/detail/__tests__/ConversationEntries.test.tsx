// Order, control place and focus of the VOC conversation (#4741). The real useVocConversation runs on a mocked
// apiRequest, so the paging, the merge with the detail envelope and the focus rules are proven together.
import type { ConversationEntry, ConversationPage } from '@ap/feature-shared';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/client')>()),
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
}));

import { apiRequest } from '../../../../../lib/api/client';
import { ConversationTimeline } from '../ConversationTimeline';
import { InternalTimeline } from '../InternalTimeline';
import { PublicTimeline } from '../PublicTimeline';
import { RereadFailedNotice } from '../RereadFailedNotice';
import { DETAIL_ENVELOPE } from './_fixtures';

const VOC_ID = DETAIL_ENVELOPE.id;
const LOAD_MORE = '이전 항목 더보기';
const LOADING = '불러오는 중…';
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

/** Answers by cursor ('' is the first page). An Error rejects; a promise holds the answer back. */
type Answer = ConversationPage | Error | Promise<ConversationPage>;
let answers: Record<string, Answer>;

function held(): { promise: Promise<ConversationPage>; release: (value: ConversationPage) => Promise<void> } {
  let resolve: (value: ConversationPage) => void = () => undefined;
  const promise = new Promise<ConversationPage>((done) => {
    resolve = done;
  });
  return {
    promise,
    release: async (value) => {
      await act(async () => {
        resolve(value);
        await promise;
      });
    },
  };
}

beforeEach(() => {
  onlineManager.setOnline(true);
  answers = {};
  vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
    const cursor = new URL(path, 'http://test.local').searchParams.get('cursor') ?? '';
    const answer = await answers[cursor];
    if (answer === undefined) throw new Error(`unexpected cursor ${cursor}`);
    if (answer instanceof Error) throw answer;
    return { data: answer } as never;
  });
});

afterEach(() => {
  onlineManager.setOnline(true);
});

function withClient(node: React.ReactNode): React.ReactElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      {node}
      <input aria-label="composer" />
    </QueryClientProvider>
  );
}

function shown(): number[] {
  return screen.queryAllByTestId('entry-body').map((body) => Number(body.textContent));
}

function expectAfterLastEntry(element: HTMLElement): void {
  const last = screen.getAllByTestId('entry-body').at(-1);
  expect(last?.compareDocumentPosition(element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
}

function expectFocusOnEntry(n: number): void {
  const bodies = document.activeElement?.querySelectorAll('[data-testid="entry-body"]') ?? [];
  expect([...bodies].map((body) => body.textContent)).toEqual([String(n)]);
}

const settled = () => waitFor(() => expect(apiRequest).toHaveBeenCalled());

describe.each([
  ['Public', PublicTimeline, 'public_update'],
  ['Internal', InternalTimeline, 'internal_comment'],
] as const)('%s conversation', (_name, Timeline, kind) => {
  const entries = (...numbers: number[]) => numbers.map((n) => entry(n, kind));
  const mount = (inline: ConversationEntry[], hasMore = true) =>
    render(withClient(<Timeline vocId={VOC_ID} inline={inline} hasMore={hasMore} />));
  /** Presses the control once the first page has been read. */
  const pressLoadMore = async () => {
    await settled();
    const control = await screen.findByRole('button', { name: LOAD_MORE });
    control.focus();
    fireEvent.click(control);
    return control;
  };

  it('stays newest first over two pages, with the control after the oldest entry', async () => {
    answers = { '': page(entries(6, 5, 4), 'p2'), p2: page(entries(3, 2), 'p3') };
    mount(entries(6, 5, 4));
    await settled();
    expect(shown()).toEqual([6, 5, 4]);
    expectAfterLastEntry(screen.getByRole('button', { name: LOAD_MORE }));

    await pressLoadMore();
    await waitFor(() => expect(shown()).toHaveLength(5));
    expect(shown()).toEqual([6, 5, 4, 3, 2]);
    expectAfterLastEntry(screen.getByRole('button', { name: LOAD_MORE }));
  });

  it('puts an entry only the detail holds first when it is the newest', async () => {
    answers = { '': page(entries(5, 4, 1)) };
    mount(entries(6, 5, 4), false);
    await waitFor(() => expect(shown()).toHaveLength(4));
    expect(shown()).toEqual([6, 5, 4, 1]);
  });

  it('puts an entry only the page holds first when it is the newest', async () => {
    answers = { '': page(entries(7, 5)) };
    mount(entries(6, 5, 4), false);
    await waitFor(() => expect(shown()).toHaveLength(4));
    expect(shown()).toEqual([7, 6, 5, 4]);
  });

  it('shows an id both sources hold once, in the copy of the page', async () => {
    answers = { '': page([{ ...entry(5, kind), body_rich_content: { entry: '55' } }]) };
    mount(entries(6, 5), false);
    await waitFor(() => expect(shown()).toEqual([6, 55]));
  });

  it('orders entries of one instant by id, whatever source and notation they came in', async () => {
    const at = '2026-05-01T00:05:00.000Z';
    answers = { '': page([entry(2, kind, at)]) };
    mount([entry(3, kind, '2026-05-01T00:05:00Z'), entry(1, kind, at)], false);
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(shown()).toEqual([3, 2, 1]);
  });

  // The server orders by microseconds and answers in milliseconds: inside one millisecond only the order of the
  // answer tells which entry is newer, and the ids may run the other way.
  describe('entries of one millisecond', () => {
    const at = '2026-05-01T00:05:00.123Z';
    const tied = (...numbers: number[]) => numbers.map((n) => entry(n, kind, at));

    it('keep the order of a detail that no page repeats', async () => {
      answers = { '': page([]) };
      mount(tied(1, 3, 2), false);
      await settled();
      expect(shown()).toEqual([1, 3, 2]);
    });

    it('keep the order of a page that the detail does not repeat', async () => {
      answers = { '': page(tied(1, 3, 2)) };
      mount([], false);
      await waitFor(() => expect(shown()).toHaveLength(3));
      expect(shown()).toEqual([1, 3, 2]);
    });

    it.each([
      ['the detail is fresher', [4, 1, 3], [1, 3, 2], [4, 1, 3, 2]],
      ['the page is fresher', [1, 3], [4, 1, 3, 2], [4, 1, 3, 2]],
      ['the page holds a newer one with a smaller id', [3, 2], [1, 3, 2], [1, 3, 2]],
      ['each holds one the other lacks on either side of a shared one', [1, 3], [3, 4], [1, 3, 4]],
    ])('take their place from the entries both sources hold when %s', async (_case, detail, first, expected) => {
      answers = { '': page(tied(...first)) };
      mount(tied(...detail), false);
      await waitFor(() => expect(shown()).toHaveLength(expected.length));
      expect(shown()).toEqual(expected);
    });

    it('keep their order across a page boundary', async () => {
      answers = { '': page([...entries(9), ...tied(1, 3)], 'p2'), p2: page([...tied(2, 4), entry(0, kind)]) };
      mount([...entries(9), ...tied(1, 3)]);
      await pressLoadMore();
      await waitFor(() => expect(shown()).toHaveLength(6));
      expect(shown()).toEqual([9, 1, 3, 2, 4, 0]);
    });
  });

  it('moves focus to the first entry not shown before when the last page adds it between shown ones', async () => {
    // The detail was read when 1 was all there was, the pages after 51 more had come.
    const at = (n: number) => entry(n, kind, new Date(Date.UTC(2026, 4, 1, 0, n)).toISOString());
    const down = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i);
    answers = { '': page(down(52, 3).map(at), 'p2'), p2: page([at(2), at(1)]) };
    mount([at(1)]);
    await waitFor(() => expect(shown()).toEqual([...down(52, 3), 1]));
    await pressLoadMore();
    await waitFor(() => expect(shown()).toEqual(down(52, 1)));
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
    expectFocusOnEntry(2);
  });

  it('does not take an entry only the detail holds for a new one when it moves focus', async () => {
    answers = { '': page(entries(5, 4), 'p2'), p2: page(entries(3, 2)) };
    mount(entries(6, 5, 4));
    await pressLoadMore();
    await waitFor(() => expect(shown()).toEqual([6, 5, 4, 3, 2]));
    expectFocusOnEntry(3);
  });

  it('moves focus to the first added entry when the last page takes the control away', async () => {
    const last = held();
    answers = { '': page(entries(6, 5), 'p2'), p2: last.promise };
    mount(entries(6, 5));
    const control = await pressLoadMore();
    await screen.findByRole('button', { name: LOADING });
    expect(control).toHaveFocus();

    await last.release(page(entries(4, 3)));
    await waitFor(() => expect(shown()).toEqual([6, 5, 4, 3]));
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
    expectFocusOnEntry(4);
  });

  it('keeps focus on the control while loading and while more pages remain, and ignores a press while busy', async () => {
    const next = held();
    answers = { '': page(entries(6, 5), 'p2'), p2: next.promise };
    mount(entries(6, 5));
    const control = await pressLoadMore();
    await screen.findByRole('button', { name: LOADING });
    expect(control).toHaveFocus();
    expect(control).toHaveAttribute('aria-disabled', 'true');
    expect(control).not.toBeDisabled();
    const calls = vi.mocked(apiRequest).mock.calls.length;
    fireEvent.click(control);
    await act(async () => {
      await Promise.resolve();
    });
    expect(apiRequest).toHaveBeenCalledTimes(calls);

    await next.release(page(entries(4), 'p3'));
    await waitFor(() => expect(shown()).toEqual([6, 5, 4]));
    expect(screen.getByRole('button', { name: LOAD_MORE })).toBe(control);
    expect(control).toHaveFocus();
    expect(control).not.toHaveAttribute('aria-disabled');
  });

  it('leaves focus alone when the person moved it before the last page arrived', async () => {
    const last = held();
    answers = { '': page(entries(6, 5), 'p2'), p2: last.promise };
    mount(entries(6, 5));
    await pressLoadMore();
    await screen.findByRole('button', { name: LOADING });
    const composer = screen.getByRole('textbox', { name: 'composer' });
    composer.focus();

    await last.release(page(entries(4)));
    await waitFor(() => expect(shown()).toEqual([6, 5, 4]));
    expect(composer).toHaveFocus();
  });

  it('moves focus to the oldest entry when the last page added nothing to show', async () => {
    answers = {
      '': page(entries(6, 5), 'p2'),
      p2: page(kind === 'public_update' ? [entry(4, 'internal_comment')] : []),
    };
    mount(entries(6, 5));
    await pressLoadMore();
    await waitFor(() => expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull());
    expect(shown()).toEqual([6, 5]);
    expectFocusOnEntry(5);
  });

  it('keeps focus in the conversation when it is still empty after the last page', async () => {
    answers = { '': page([], 'p2'), p2: page([]) };
    const { container } = mount([]);
    await pressLoadMore();
    await waitFor(() => expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull());
    expect(screen.getByText('아직 대화가 없습니다.')).toBeInTheDocument();
    expect(document.body).not.toHaveFocus();
    expect(container).toContainElement(document.activeElement as HTMLElement);
  });

  it.each([
    ['the last page', undefined],
    ['a page with more behind it', 'p3'],
  ])('shows a next-page failure after the oldest entry; a retry that brings %s keeps focus', async (_case, cursor) => {
    answers = { '': page(entries(6, 5), 'p2'), p2: new Error('next page failed') };
    mount(entries(6, 5));
    const control = await pressLoadMore();
    const alert = await screen.findByRole('alert');
    expectAfterLastEntry(alert);
    expect(control).toHaveFocus();

    const next = held();
    answers['p2'] = next.promise;
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    fireEvent.click(retry);
    await screen.findByRole('button', { name: LOADING });
    expect(retry).toHaveFocus();

    await next.release(page(entries(4, 3), cursor));
    await waitFor(() => expect(shown()).toEqual([6, 5, 4, 3]));
    expect(screen.queryByRole('alert')).toBeNull();
    if (cursor) expect(screen.getByRole('button', { name: LOAD_MORE })).toHaveFocus();
    else expectFocusOnEntry(4);
  });

  it('keeps the failure line of the first read above the list', async () => {
    answers = { '': new Error('first read failed') };
    mount(entries(6, 5), false);
    const alert = await screen.findByRole('alert');
    const first = screen.getAllByTestId('entry-body')[0];
    expect(first?.compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
  });

  it.each([
    ['the only page while focus stays on the button', undefined],
    ['a page with more behind it while focus stays on the button', 'p2'],
  ])('moves focus to the first arrived entry when retrying a failed first read brings %s', async (_case, cursor) => {
    answers = { '': new Error('first read failed') };
    mount([], false);
    await screen.findByRole('alert');

    const next = held();
    answers[''] = next.promise;
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
    expect(retry).toHaveFocus();

    await next.release(page(entries(6, 5), cursor));
    await waitFor(() => expect(shown()).toEqual([6, 5]));
    expect(screen.queryByRole('alert')).toBeNull();
    expectFocusOnEntry(6);
  });

  it('keeps the retry button mounted and focused while paused offline, then moves focus on success', async () => {
    answers = { '': new Error('first read failed') };
    mount([], false);
    await screen.findByRole('alert');

    onlineManager.setOnline(false);
    answers[''] = page(entries(6, 5));
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    fireEvent.click(retry);
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole('button', { name: RETRY })).toBe(retry);
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect(retry).toHaveFocus();

    act(() => {
      onlineManager.setOnline(true);
    });
    await waitFor(() => expect(shown()).toEqual([6, 5]));
    expect(screen.queryByRole('alert')).toBeNull();
    expectFocusOnEntry(6);
  });

  it('keeps the retry button mounted and focused while paused offline, then enables it on a second failure', async () => {
    answers = { '': new Error('first read failed') };
    mount([], false);
    await screen.findByRole('alert');

    onlineManager.setOnline(false);
    answers[''] = new Error('first read failed again');
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    fireEvent.click(retry);
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole('button', { name: RETRY })).toBe(retry);
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect(retry).toHaveFocus();

    act(() => {
      onlineManager.setOnline(true);
    });
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled'));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(retry).toHaveFocus();
  });

  it('ends the retry on cancelQueries so later setQueryData moves no focus', async () => {
    answers = { '': new Error('first read failed') };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <Timeline vocId={VOC_ID} inline={[]} hasMore={false} />
        <input aria-label="composer" />
      </QueryClientProvider>,
    );
    await screen.findByRole('alert');

    const next = held();
    answers[''] = next.promise;
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    await act(async () => {
      fireEvent.click(retry);
      await client.cancelQueries({ queryKey: ['voc-conversation', VOC_ID] });
    });

    expect(screen.getByRole('button', { name: RETRY })).toBe(retry);
    expect(retry).not.toHaveAttribute('aria-disabled');
    expect(retry).toHaveFocus();

    const queryKey = ['voc-conversation', VOC_ID, kind === 'internal_comment' ? 'internal_comment' : undefined] as const;
    act(() => {
      client.setQueryData(queryKey, { pages: [page(entries(10))], pageParams: [''] });
    });
    await waitFor(() => expect(shown()).toEqual([10]));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body).toHaveFocus();
  });

  it('moves nothing when detail entries arrive during a first-read retry, and keeps the button focused on failure', async () => {
    answers = { '': new Error('first read failed') };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (inline: ConversationEntry[]) => (
      <QueryClientProvider client={client}>
        <Timeline vocId={VOC_ID} inline={inline} hasMore={false} />
      </QueryClientProvider>
    );
    const { rerender } = render(view(entries(5, 4)));
    await screen.findByRole('alert');

    let rejectRetry: (error: Error) => void = () => undefined;
    const retryPromise = new Promise<ConversationPage>((_resolve, reject) => {
      rejectRetry = reject;
    });
    answers[''] = retryPromise;
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));

    rerender(view(entries(6, 5, 4, 3)));
    expect(shown()).toEqual([6, 5, 4, 3]);
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute('aria-disabled', 'true');

    await act(async () => {
      rejectRetry(new Error('first read failed again'));
      await retryPromise.catch(() => undefined);
    });
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled'));
    expect(retry).toHaveFocus();
  });

  it('leaves focus on body when the person moves to the input and then blurs to body before retry succeeds', async () => {
    answers = { '': new Error('first read failed') };
    mount([], false);
    await screen.findByRole('alert');

    const next = held();
    answers[''] = next.promise;
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));

    const composer = screen.getByRole('textbox', { name: 'composer' });
    composer.focus();
    expect(composer).toHaveFocus();
    composer.blur();
    expect(document.body).toHaveFocus();

    await next.release(page(entries(6, 5)));
    await waitFor(() => expect(shown()).toEqual([6, 5]));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body).toHaveFocus();
  });

  it('reveals the focused entry under the sticky head and notice on a newest-first first-read retry', async () => {
    answers = { '': new Error('first read failed') };
    const detailRef = { current: null };
    render(
      withClient(
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <div data-platform-page="" style={{ '--page-sticky-offset': '50px' } as React.CSSProperties}>
            <RereadFailedNotice failure={{ count: 1, retrying: false, onRetry: vi.fn() }} detailRef={detailRef} />
            <div data-testid="timeline-box">
              <Timeline vocId={VOC_ID} inline={entries(7, 6, 5)} hasMore={false} />
            </div>
          </div>
        </div>,
      ),
    );
    const box = screen.getByTestId('timeline-box');
    const retry = await waitFor(() => {
      const button = box.querySelector('button');
      if (!button) throw new Error('waiting for retry button');
      return button;
    });
    const scroller = screen.getByTestId('scroller');
    const notice = scroller.querySelector('[data-voc-reread-notice]') as HTMLElement;
    Object.defineProperties(scroller, { scrollHeight: { value: 1000 }, clientHeight: { value: 400 } });
    scroller.scrollTop = 100;
    // Sticky head 50 + notice [50, 111] -> visible band [111, 400]. Entry 4 sits at [55, 105] before reveal.
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 400, height: 400 } as DOMRect;
      if (this === notice) return { top: 50, bottom: 111, height: 61 } as DOMRect;
      if (this.querySelector('[data-testid="entry-body"]')?.textContent === '4') {
        const top = 155 - scroller.scrollTop;
        return { top, bottom: top + 50, height: 50 } as DOMRect;
      }
      return { top: 200, bottom: 250, height: 50 } as DOMRect;
    });
    try {
      answers[''] = page(entries(7, 6, 5, 4));
      retry.focus();
      fireEvent.click(retry);
      await waitFor(() => expect(shown()).toEqual([7, 6, 5, 4]));
      expectFocusOnEntry(4);
      // [55, 105] is completely above [111, 400]; nearest reveal scrolls up 56px (100 -> 44) so it sits at [111, 161].
      expect(scroller.scrollTop).toBe(44);
    } finally {
      rect.mockRestore();
    }
  });

  it('gives no warning when unmounted while a first-read retry is in flight', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      answers = { '': new Error('first read failed') };
      const { unmount } = mount([], false);
      await screen.findByRole('alert');

      const next = held();
      answers[''] = next.promise;
      const retry = screen.getByRole('button', { name: RETRY });
      retry.focus();
      fireEvent.click(retry);
      await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));

      unmount();
      await next.release(page(entries(6, 5)));
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('keeps focus in the conversation when retrying a failed first read succeeds with an empty list', async () => {
    answers = { '': new Error('first read failed') };
    const { container } = mount([], false);
    await screen.findByRole('alert');

    answers[''] = page([]);
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByText('아직 대화가 없습니다.')).toBeInTheDocument();
    expect(document.body).not.toHaveFocus();
    expect(container).toContainElement(document.activeElement as HTMLElement);
  });

  it('keeps focus on the top retry button when retrying a failed first read fails again', async () => {
    answers = { '': new Error('first read failed') };
    mount([], false);
    await screen.findByRole('alert');

    let rejectRetry: (error: Error) => void = () => undefined;
    const retryPromise = new Promise<ConversationPage>((_resolve, reject) => {
      rejectRetry = reject;
    });
    answers[''] = retryPromise;
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
    expect(retry).toHaveFocus();

    await act(async () => {
      rejectRetry(new Error('first read failed again'));
      await retryPromise.catch(() => undefined);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: RETRY })).not.toHaveAttribute('aria-disabled'));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(retry).toHaveFocus();
  });

  it('leaves focus alone when the person moved it elsewhere while retrying a failed first read', async () => {
    answers = { '': new Error('first read failed') };
    mount([], false);
    await screen.findByRole('alert');

    const next = held();
    answers[''] = next.promise;
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));

    const composer = screen.getByRole('textbox', { name: 'composer' });
    composer.focus();

    await next.release(page(entries(6, 5)));
    await waitFor(() => expect(shown()).toEqual([6, 5]));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(composer).toHaveFocus();
  });

  it('leaves focus alone when a failed first read succeeds from a read not started by the retry button', async () => {
    answers = { '': new Error('first read failed') };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <Timeline vocId={VOC_ID} inline={[]} hasMore={false} />
        <input aria-label="composer" />
      </QueryClientProvider>,
    );
    await screen.findByRole('alert');
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();

    answers[''] = page(entries(6, 5));
    await act(async () => {
      await client.refetchQueries();
    });

    await waitFor(() => expect(shown()).toEqual([6, 5]));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body).toHaveFocus();
  });

  it('uses the first remaining earlier visible entry as the reference when a retry brings newer and older entries', async () => {
    answers = { '': new Error('first read failed') };
    mount(entries(6, 5, 4), false);
    await screen.findByRole('alert');

    // 6 is the first earlier visible entry still present, so 3 (after it) takes focus, not the newer top entry 7.
    answers[''] = page(entries(7, 5, 4, 3));
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(shown()).toEqual([7, 6, 5, 4, 3]));
    expect(screen.queryByRole('alert')).toBeNull();
    expectFocusOnEntry(3);
  });

  it('moves focus to the first older entry when the first read failed and pressing the control brings a newer top entry too', async () => {
    answers = { '': new Error('first read failed') };
    mount(entries(6, 5, 4));
    await screen.findByRole('alert');

    answers = { '': page(entries(7, 6, 5, 4, 3)) };
    const control = screen.getByRole('button', { name: LOAD_MORE });
    control.focus();
    fireEvent.click(control);

    await waitFor(() => expect(shown()).toEqual([7, 6, 5, 4, 3]));
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
    expectFocusOnEntry(3);
  });

  it('moves focus to the first older entry when the control is pressed while the first read is held and brings a newer top entry too', async () => {
    const first = held();
    answers = { '': first.promise };
    mount(entries(6, 5, 4));
    await settled();

    const control = screen.getByRole('button', { name: LOAD_MORE });
    control.focus();
    fireEvent.click(control);

    await first.release(page(entries(7, 6, 5, 4, 3)));
    await waitFor(() => expect(shown()).toEqual([7, 6, 5, 4, 3]));
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
    expectFocusOnEntry(3);
  });

  it('moves focus to the first older entry from the next-page retry button after the first read failed and pressing the control also failed', async () => {
    answers = { '': new Error('first read failed') };
    mount(entries(6, 5, 4));
    await screen.findByRole('alert');

    const control = screen.getByRole('button', { name: LOAD_MORE });
    control.focus();
    fireEvent.click(control);
    const retry = await waitFor(() => {
      const button = screen.getByRole('button', { name: RETRY });
      expectAfterLastEntry(button);
      return button;
    });

    answers = { '': page(entries(7, 6, 5, 4, 3)) };
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(shown()).toEqual([7, 6, 5, 4, 3]));
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expectFocusOnEntry(3);
  });

  it('falls back to the last entry when the answer after a failed first read brings only a newer top entry and nothing older', async () => {
    answers = { '': new Error('first read failed') };
    mount(entries(6, 5, 4));
    await screen.findByRole('alert');

    answers = { '': page(entries(7, 6, 5, 4)) };
    const control = screen.getByRole('button', { name: LOAD_MORE });
    control.focus();
    fireEvent.click(control);

    await waitFor(() => expect(shown()).toEqual([7, 6, 5, 4]));
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
    expectFocusOnEntry(4);
  });
});

describe('conversation surfaces', () => {
  it('never shows an internal comment of any page in the public conversation', async () => {
    answers = {
      '': page([entry(6, 'public_update'), entry(5, 'internal_comment')], 'p2'),
      p2: page([entry(4, 'internal_comment'), entry(3, 'reporter_reply')]),
    };
    render(withClient(<PublicTimeline vocId={VOC_ID} inline={[entry(6, 'public_update')]} hasMore />));
    await settled();
    fireEvent.click(await screen.findByRole('button', { name: LOAD_MORE }));
    await waitFor(() => expect(shown()).toHaveLength(2));
    expect(shown()).toEqual([6, 3]);
    expect(screen.queryByText('내부 코멘트')).toBeNull();
  });

  it('still hands focus to the public tab when triage access ends after a load moved focus inside 내부', async () => {
    const inline = [entry(6, 'internal_comment')];
    answers = { '': page(inline, 'p2'), p2: page([entry(5, 'internal_comment')]) };
    const voc = {
      ...DETAIL_ENVELOPE,
      conversation_timeline: inline,
      conversation_page: { has_more: true },
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (canTriage: boolean) => (
      <QueryClientProvider client={client}>
        <ConversationTimeline voc={voc} canTriage={canTriage} />
      </QueryClientProvider>
    );
    const { rerender } = render(view(true));
    fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
    await waitFor(() => expect(shown()).toEqual([6]));
    const control = await screen.findByRole('button', { name: LOAD_MORE });
    control.focus();
    fireEvent.click(control);
    await waitFor(() => expect(shown()).toEqual([6, 5]));
    expectFocusOnEntry(5);

    rerender(view(false));
    expect(screen.getByRole('tab', { name: '신고자 대화' })).toHaveFocus();
  });
});

// #4694: a reader's detail with a staff answer starts at the newest answer and runs from older to newer.
describe('conversation from the newest staff answer', () => {
  const answer = (n: number) => entry(n, 'public_update');
  const reply = (n: number) => entry(n, 'reporter_reply');
  const mount = (inline: ConversationEntry[], hasMore: boolean) =>
    render(
      withClient(
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <PublicTimeline vocId={VOC_ID} inline={inline} hasMore={hasMore} order="answer-first" />
        </div>,
      ),
    );
  const press = () => fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }));
  function expectBeforeFirstEntry(element: HTMLElement): void {
    const [first] = screen.getAllByTestId('entry-body');
    expect(first?.compareDocumentPosition(element)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
  }

  it('shows the loaded earlier entries first, then a page, with the control above and focus on the nearest new entry', async () => {
    const inline = [reply(6), answer(5), reply(4), answer(3)];
    const next = held();
    answers = { '': page(inline, 'p2'), p2: next.promise };
    mount(inline, true);
    await settled();
    expect(shown()).toEqual([5, 6]);
    const control = screen.getByRole('button', { name: LOAD_MORE });
    expectBeforeFirstEntry(control);

    const reads = vi.mocked(apiRequest).mock.calls.length;
    press();
    expect(shown()).toEqual([3, 4, 5, 6]);
    expect(apiRequest).toHaveBeenCalledTimes(reads);
    expectFocusOnEntry(4);

    press();
    await screen.findByRole('button', { name: LOADING });
    await next.release(page([reply(2), reply(1)]));
    await waitFor(() => expect(shown()).toEqual([1, 2, 3, 4, 5, 6]));
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
    expectFocusOnEntry(2);
  });

  it('moves focus to the nearest earlier entry when the loaded ones were all there is', async () => {
    const inline = [answer(5), reply(4), reply(3)];
    answers = { '': page(inline) };
    mount(inline, false);
    await settled();
    press();
    expect(shown()).toEqual([3, 4, 5]);
    expectFocusOnEntry(4);
  });

  it('shows a page failure and its retry above the entries; the retry adds the page there', async () => {
    const inline = [reply(6), answer(5)];
    answers = { '': page(inline, 'p2'), p2: new Error('next page failed') };
    mount(inline, true);
    await settled();
    await act(async () => {
      await Promise.resolve();
    });
    press();
    expectBeforeFirstEntry(await screen.findByRole('alert'));
    answers['p2'] = page([reply(4), reply(3)]);
    const retry = screen.getByRole('button', { name: RETRY });
    fireEvent.click(retry);
    await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
    expect(screen.queryByRole('alert')).toBeNull();
    expectFocusOnEntry(4);
  });

  it('keeps the entries the reader was looking at in place when earlier ones appear above them', async () => {
    const inline = [reply(6), answer(5), reply(4), reply(3)];
    answers = { '': page(inline) };
    mount(inline, false);
    await settled();
    const scroller = screen.getByTestId('scroller');
    Object.defineProperties(scroller, { scrollHeight: { value: 1000 }, clientHeight: { value: 200 } });
    scroller.scrollTop = 30;
    // jsdom has no layout: every entry is 100 px high, and the scroll offset moves them all.
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      return { top: index * 100 - scroller.scrollTop } as DOMRect;
    });
    try {
      press();
      expect(shown()).toEqual([3, 4, 5, 6]);
      expect(scroller.scrollTop).toBe(230);
    } finally {
      rect.mockRestore();
    }
  });

  // C0: hidden-part slicing in answer-first must follow merged order, not timestamp/id comparison.
  it('hides entries after the newest answer by position when they share one millisecond', async () => {
    const at = '2026-05-01T00:05:00.123Z';
    const inline = [entry(1, 'reporter_reply', at), entry(2, 'public_update', at), entry(4, 'reporter_reply', at), entry(3, 'reporter_reply', at)];
    answers = { '': page(inline) };
    mount(inline, false);
    await settled();
    expect(shown()).toEqual([2, 1]);
    press();
    expect(shown()).toEqual([3, 4, 2, 1]);
    expectFocusOnEntry(4);
  });

  // C2: when earlier entries appear above in answer-first, focus moves to the nearest added entry (even while the
  // control remains) and scrolls the least amount to show it if no part of it is in view.
  it.each([
    ['a page taller than the view above a remaining control', 'p3'],
    ['the last page taller than the view', undefined],
  ])('moves focus to the nearest added entry and reveals it when %s', async (_label, nextCursor) => {
    const inline = [reply(6), answer(5)];
    answers = { '': page(inline, 'p2'), p2: page([reply(4), reply(3), reply(2)], nextCursor) };
    mount(inline, true);
    await settled();
    const scroller = screen.getByTestId('scroller');
    Object.defineProperties(scroller, { scrollHeight: { value: 1200 }, clientHeight: { value: 200 } });
    scroller.scrollTop = 0;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 200, height: 200 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = index * 120 - scroller.scrollTop;
      return { top, bottom: top + 120, height: 120 } as DOMRect;
    });
    try {
      press();
      await waitFor(() => expect(shown()).toEqual([2, 3, 4, 5, 6]));
      if (nextCursor) expect(screen.getByRole('button', { name: LOAD_MORE })).toBeInTheDocument();
      else expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
      expectFocusOnEntry(4);
      // Holding entry 5 at top=0 placed entry 4 at [-120, 0] (completely above [0, 200]); revealing it scrolls up 120px.
      expect(scroller.scrollTop).toBe(240);
    } finally {
      rect.mockRestore();
    }
  });

  it('does not move focus when focus is elsewhere or when a page adds nothing in answer-first', async () => {
    const next = held();
    const inline = [reply(6), answer(5)];
    answers = { '': page(inline, 'p2'), p2: next.promise };
    mount(inline, true);
    await settled();
    const control = screen.getByRole('button', { name: LOAD_MORE });
    control.focus();
    fireEvent.click(control);
    await screen.findByRole('button', { name: LOADING });
    // Nothing added while control remains: control keeps focus.
    await next.release(page([entry(4, 'internal_comment')], 'p3'));
    await waitFor(() => expect(screen.getByRole('button', { name: LOAD_MORE })).toHaveFocus());

    // Focus moved elsewhere before entries arrive: focus stays there.
    const next2 = held();
    answers['p3'] = next2.promise;
    fireEvent.click(control);
    await screen.findByRole('button', { name: LOADING });
    const composer = screen.getByRole('textbox', { name: 'composer' });
    composer.focus();
    await next2.release(page([reply(3)], 'p4'));
    await waitFor(() => expect(shown()).toEqual([3, 5, 6]));
    expect(composer).toHaveFocus();
  });

  // C7: visible band excludes the page's sticky offset and an overlapping sticky re-read notice; tall entries align at
  // the nearer edge; already-visible entries keep the reader's position untouched.
  it('reveals a focused entry hidden behind the page sticky offset (--page-sticky-offset)', async () => {
    const inline = [reply(6), answer(5), reply(4)];
    answers = { '': page(inline) };
    render(
      withClient(
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <div data-platform-page="" style={{ '--page-sticky-offset': '50px' } as React.CSSProperties}>
            <PublicTimeline vocId={VOC_ID} inline={inline} hasMore={false} order="answer-first" />
          </div>
        </div>,
      ),
    );
    await settled();
    const scroller = screen.getByTestId('scroller');
    Object.defineProperties(scroller, { scrollHeight: { value: 1000 }, clientHeight: { value: 400 } });
    scroller.scrollTop = 100;
    // Container top 0, offset 50 -> visible band [50, 400]. After anchor restore (scrollTop=160), entry 4 is at [-35, 25].
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 400, height: 400 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = index * 60 + 125 - scroller.scrollTop;
      return { top, bottom: top + 60, height: 60 } as DOMRect;
    });
    try {
      press();
      expect(shown()).toEqual([4, 5, 6]);
      expectFocusOnEntry(4);
      // [-35, 25] is fully behind [0, 50]; nearest reveal moves up 85px so entry 4 sits at [50, 110].
      expect(scroller.scrollTop).toBe(75);
    } finally {
      rect.mockRestore();
    }
  });

  it('reveals a focused entry hidden behind a sticky failed-re-read notice in a reading pane', async () => {
    const inline = [reply(6), answer(5), reply(4)];
    answers = { '': page(inline) };
    const detailRef = { current: null };
    render(
      withClient(
        <div data-testid="scroller" style={{ overflowY: 'auto', '--page-sticky-offset': '0px' } as React.CSSProperties}>
          <RereadFailedNotice failure={{ count: 1, retrying: false, onRetry: vi.fn() }} detailRef={detailRef} />
          <PublicTimeline vocId={VOC_ID} inline={inline} hasMore={false} order="answer-first" />
        </div>,
      ),
    );
    await settled();
    const scroller = screen.getByTestId('scroller');
    const notice = screen.getByRole('alert');
    Object.defineProperties(scroller, { scrollHeight: { value: 1000 }, clientHeight: { value: 350 } });
    scroller.scrollTop = 100;
    // Pane top 50, notice [50, 100] -> visible band [100, 400]. After anchor restore (scrollTop=160), entry 4 is at [35, 95].
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 50, bottom: 400, height: 350 } as DOMRect;
      if (this === notice) return { top: 50, bottom: 100, height: 50 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = index * 60 + 195 - scroller.scrollTop;
      return { top, bottom: top + 60, height: 60 } as DOMRect;
    });
    try {
      press();
      expect(shown()).toEqual([4, 5, 6]);
      expectFocusOnEntry(4);
      // [35, 95] is fully behind the notice [50, 100]; nearest reveal moves up 65px so entry 4 sits at [100, 160].
      expect(scroller.scrollTop).toBe(95);
    } finally {
      rect.mockRestore();
    }
  });

  it('aligns an entry taller than the visible band at the nearer edge (moves 200, not 420)', async () => {
    const inline = [reply(6), answer(5), reply(4)];
    answers = { '': page(inline) };
    mount(inline, false);
    await settled();
    const scroller = screen.getByTestId('scroller');
    Object.defineProperties(scroller, { scrollHeight: { value: 2000 }, clientHeight: { value: 200 } });
    scroller.scrollTop = 100;
    // Band [0, 200]. After anchor restore (scrollTop=520), entry 4 is at [-420, 0].
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 200, height: 200 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = index * 420 + 100 - scroller.scrollTop;
      return { top, bottom: top + 420, height: 420 } as DOMRect;
    });
    try {
      press();
      expect(shown()).toEqual([4, 5, 6]);
      expectFocusOnEntry(4);
      // Nearest edge aligns the bottom of entry 4 with the band bottom: moves up 200px (520 -> 320), not 420px.
      expect(scroller.scrollTop).toBe(320);
    } finally {
      rect.mockRestore();
    }
  });

  it('reveals a barely peeking entry (<24px visible) under sticky chrome', async () => {
    const inline = [reply(6), answer(5), reply(4)];
    answers = { '': page(inline) };
    render(
      withClient(
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <div data-platform-page="" style={{ '--page-sticky-offset': '50px' } as React.CSSProperties}>
            <PublicTimeline vocId={VOC_ID} inline={inline} hasMore={false} order="answer-first" />
          </div>
        </div>,
      ),
    );
    await settled();
    const scroller = screen.getByTestId('scroller');
    Object.defineProperties(scroller, { scrollHeight: { value: 1000 }, clientHeight: { value: 400 } });
    scroller.scrollTop = 100;
    // Band [50, 400]. After anchor restore (scrollTop=160), entry 4 is at [0, 60]: only 10px (<24px) peeks below 50.
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 400, height: 400 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = index * 60 + 160 - scroller.scrollTop;
      return { top, bottom: top + 60, height: 60 } as DOMRect;
    });
    try {
      press();
      expectFocusOnEntry(4);
      // Moves up 50px (160 -> 110) so entry 4 is shown whole at [50, 110].
      expect(scroller.scrollTop).toBe(110);
    } finally {
      rect.mockRestore();
    }
  });

  it('does not move when a usable part of the focused entry is already in the visible band', async () => {
    const inline = [reply(6), answer(5), reply(4)];
    answers = { '': page(inline) };
    const detailRef = { current: null };
    render(
      withClient(
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <div data-platform-page="" style={{ '--page-sticky-offset': '50px' } as React.CSSProperties}>
            <RereadFailedNotice failure={{ count: 1, retrying: false, onRetry: vi.fn() }} detailRef={detailRef} />
            <PublicTimeline vocId={VOC_ID} inline={inline} hasMore={false} order="answer-first" />
          </div>
        </div>,
      ),
    );
    await settled();
    const scroller = screen.getByTestId('scroller');
    const notice = screen.getByRole('alert');
    Object.defineProperties(scroller, { scrollHeight: { value: 1000 }, clientHeight: { value: 400 } });
    scroller.scrollTop = 100;
    // Notice is at [120, 170] (not overlapping visible top 50). After anchor restore (scrollTop=160), entry 4 is at [40, 100]: 50px visible >= 24px.
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 400, height: 400 } as DOMRect;
      if (this === notice) return { top: 120, bottom: 170, height: 50 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = index * 60 + 200 - scroller.scrollTop;
      return { top, bottom: top + 60, height: 60 } as DOMRect;
    });
    try {
      press();
      expectFocusOnEntry(4);
      // Anchor restore moved scrollTop 100 -> 160; revealIfHidden must not move it further.
      expect(scroller.scrollTop).toBe(160);
    } finally {
      rect.mockRestore();
    }
  });

  it('does not move focus when detail entries prepend above during an answer-first first-read retry, and keeps the button focused on failure', async () => {
    answers = { '': new Error('first read failed') };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (inline: ConversationEntry[]) => (
      <QueryClientProvider client={client}>
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <PublicTimeline vocId={VOC_ID} inline={inline} hasMore={false} order="answer-first" />
        </div>
      </QueryClientProvider>
    );
    const { rerender } = render(view([reply(6), answer(5), reply(4)]));
    await screen.findByRole('alert');
    press();
    expect(shown()).toEqual([4, 5, 6]);

    let rejectRetry: (error: Error) => void = () => undefined;
    const retryPromise = new Promise<ConversationPage>((_resolve, reject) => {
      rejectRetry = reject;
    });
    answers[''] = retryPromise;
    const retry = screen.getByRole('button', { name: RETRY });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));

    rerender(view([reply(6), answer(5), reply(4), reply(3)]));
    expect(shown()).toEqual([3, 4, 5, 6]);
    expect(retry).toHaveFocus();

    await act(async () => {
      rejectRetry(new Error('first read failed again'));
      await retryPromise.catch(() => undefined);
    });
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled'));
    expect(retry).toHaveFocus();
  });
});
