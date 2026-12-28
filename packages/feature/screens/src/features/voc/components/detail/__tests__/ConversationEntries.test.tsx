// Order, control place and focus of the VOC conversation (#4741). The real useVocConversation runs on a mocked
// apiRequest, so the paging, the merge with the detail envelope and the focus rules are proven together.
import type { ConversationEntry, ConversationPage } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';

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

/** Every element that takes focus from now on: a hand-over goes straight to its one successor. */
function recordFocus(): EventTarget[] {
  const taken: EventTarget[] = [];
  const record = (event: FocusEvent) => event.target && taken.push(event.target);
  document.addEventListener('focusin', record);
  onTestFinished(() => document.removeEventListener('focusin', record));
  return taken;
}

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
  answers = {};
  vi.mocked(apiRequest).mockImplementation(async (_method, path) => {
    const cursor = new URL(path, 'http://test.local').searchParams.get('cursor') ?? '';
    const answer = await answers[cursor];
    if (answer === undefined) throw new Error(`unexpected cursor ${cursor}`);
    if (answer instanceof Error) throw answer;
    return { data: answer } as never;
  });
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

function expectBeforeFirstEntry(element: HTMLElement): void {
  const [first] = screen.getAllByTestId('entry-body');
  expect(first?.compareDocumentPosition(element)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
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
    const taken = recordFocus();

    await waitFor(() => expect(shown()).toEqual([7, 6, 5, 4, 3]));
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expectFocusOnEntry(3);
    expect(taken).toEqual([document.activeElement]);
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
    await waitFor(() => expect(shown()).toEqual([5, 6]));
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
    // Only the queried cursor shows the control so the press occurs after the first page has committed.
    mount(inline, false);
    await screen.findByRole('button', { name: LOAD_MORE });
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

  // C2: if the person scrolls away while a page is pending, do not pull them back with revealIfHidden.
  it.each([
    ['a nonfinal page', 'p3'],
    ['the final page', undefined],
  ])('respects a user scroll during %s in answer-first', async (_label, nextCursor) => {
    const inline = [reply(8), reply(7), reply(6), answer(5)];
    const next = held();
    answers = { '': page(inline, 'p2'), p2: next.promise };
    mount(inline, true);
    await settled();
    const scroller = screen.getByTestId('scroller');
    Object.defineProperties(scroller, { scrollHeight: { value: 1200 }, clientHeight: { value: 200 } });
    scroller.scrollTop = 30;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 200, height: 200 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = index * 100 - scroller.scrollTop;
      return { top, bottom: top + 100, height: 100 } as DOMRect;
    });
    try {
      const control = screen.getByRole('button', { name: LOAD_MORE });
      control.focus();
      fireEvent.click(control);
      await screen.findByRole('button', { name: LOADING });

      // User wheels down to look at newer entries (entries 7 and 8) while leaving focus on the button.
      scroller.scrollTop = 230;
      fireEvent.scroll(scroller);

      await next.release(page([reply(4), reply(3)], nextCursor));
      await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6, 7, 8]));
      // Entry 7 (index 2 -> 4) stays in place: 230 + 200 = 430; no reveal pull back to the top.
      expect(scroller.scrollTop).toBe(430);
      if (nextCursor) {
        expect(screen.getByRole('button', { name: LOAD_MORE })).toHaveFocus();
      } else {
        expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
        expectFocusOnEntry(4);
      }
    } finally {
      rect.mockRestore();
    }
  });

  // C3: an unpressed, surviving control keeps focus when an automatic read delivers earlier entries.
  it('keeps focus on an unpressed surviving control when an automatic read arrives in answer-first', async () => {
    const inline = [reply(6), answer(5), reply(4)];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    answers = { '': page(inline, 'p2') };
    render(
      <QueryClientProvider client={client}>
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <PublicTimeline vocId={VOC_ID} inline={inline} hasMore={true} order="answer-first" />
        </div>
      </QueryClientProvider>,
    );
    await settled();
    await waitFor(() => expect(client.isFetching()).toBe(0));

    // Reveal the loaded earlier entry once so `startId` is cleared and the control remains for page 2.
    press();
    expect(shown()).toEqual([4, 5, 6]);
    const control = screen.getByRole('button', { name: LOAD_MORE });
    control.focus();
    expect(control).toHaveFocus();

    // An automatic background read brings an older entry while the control is focused but not pressed.
    answers = { '': page([reply(6), answer(5), reply(4), reply(3)], 'p2') };
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-conversation', VOC_ID] });
    });
    await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
    expect(control).toHaveFocus();
  });

  it('keeps focus on a surviving control when an automatic read arrives after an earlier failed request in answer-first', async () => {
    const inline = [reply(6), answer(5)];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    answers = { '': page(inline, 'p2'), p2: new Error('next page failed') };
    render(
      <QueryClientProvider client={client}>
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <PublicTimeline vocId={VOC_ID} inline={inline} hasMore={true} order="answer-first" />
        </div>
      </QueryClientProvider>,
    );
    await settled();
    await waitFor(() => expect(client.isFetching()).toBe(0));

    const control = screen.getByRole('button', { name: LOAD_MORE });
    control.focus();
    fireEvent.click(control);
    await screen.findByRole('alert');
    expect(control).toHaveFocus();

    // Automatic background refetch delivers an older entry while the control still survives.
    answers = { '': page([reply(6), answer(5), reply(4)], 'p2'), p2: new Error('still failing') };
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-conversation', VOC_ID] });
    });
    await waitFor(() => expect(shown()).toEqual([4, 5, 6]));
    expect(screen.getByRole('button', { name: LOAD_MORE })).toHaveFocus();
  });

  // C4: hold the topmost visible entry (or last entry if list is above view; none if below; none on pure append).
  it('holds the topmost visible entry on a mixed insert in answer-first', async () => {
    const inline = [reply(8), reply(6), answer(4), reply(2)];
    answers = { '': page(inline) };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (current: ConversationEntry[]) => (
      <QueryClientProvider client={client}>
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <PublicTimeline vocId={VOC_ID} inline={current} hasMore={false} order="answer-first" />
        </div>
      </QueryClientProvider>
    );
    const { rerender } = render(view(inline));
    await settled();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    // Reveal earlier loaded entry once so `startId` is cleared and entries [2, 4, 6, 8] are all shown.
    press();
    expect(shown()).toEqual([2, 4, 6, 8]);

    const scroller = screen.getByTestId('scroller');
    Object.defineProperties(scroller, { scrollHeight: { value: 1500 }, clientHeight: { value: 200 } });
    let listTop = 0;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 200, height: 200 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = listTop + index * 100 - scroller.scrollTop;
      return { top, bottom: top + 100, height: 100 } as DOMRect;
    });
    try {
      // 1. Middle row visible: [2, 4, 6, 8], scrollTop=230 -> entry 6 at [-30, 70] is topmost visible.
      //    Mixed insert -> [1..9] moves entry 6 from index 2 to index 5 (+300px) -> scrollTop=530.
      scroller.scrollTop = 230;
      const mixed = [reply(9), reply(8), reply(7), reply(6), reply(5), answer(4), reply(3), reply(2), reply(1)];
      rerender(view(mixed));
      expect(shown()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(scroller.scrollTop).toBe(530);

      // 2. Pure append at the end causes no programmed scroll.
      rerender(view([reply(10), ...mixed]));
      expect(shown()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(scroller.scrollTop).toBe(530);

      // 3. Whole list above visible area (person is at the reply field): hold the last entry (10).
      //    Entries 1..10 span [0, 1000]; scrollTop=1050 puts all entries above [0, 200].
      scroller.scrollTop = 1050;
      const withEarlier = [...[reply(10), ...mixed], reply(0)];
      rerender(view(withEarlier));
      expect(shown()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(scroller.scrollTop).toBe(1150);

      // 4. Whole list below visible area: do not scroll at all.
      listTop = 400;
      scroller.scrollTop = 0;
      rerender(view([...withEarlier, entry(-1, 'reporter_reply', '2026-04-30T23:59:00.000Z')]));
      expect(scroller.scrollTop).toBe(0);
    } finally {
      rect.mockRestore();
    }
  });
});

// #4694: the staff detail reads from oldest to newest in both tabs and hides nothing behind the control.
describe.each([
  ['신고자 대화', 'reporter_reply', 'public_update'],
  ['내부', 'internal_comment', 'internal_comment'],
] as const)('staff conversation, %s', (tab, kind, answerKind) => {
  const entries = (...numbers: number[]) => numbers.map((n) => entry(n, kind));
  const mount = async (inline: ConversationEntry[], hasMore = true, waitForFirstPage = true) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (timeline: ConversationEntry[]) => (
      <QueryClientProvider client={client}>
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <ConversationTimeline
            voc={{ ...DETAIL_ENVELOPE, conversation_timeline: timeline, conversation_page: { has_more: hasMore } }}
            canTriage
          />
        </div>
      </QueryClientProvider>
    );
    const { rerender } = render(view(inline));
    if (tab === '내부') fireEvent.mouseDown(screen.getByRole('tab', { name: tab }));
    await settled();
    if (waitForFirstPage) {
      // Let the first page land, so that a press reads the next one.
      await waitFor(() => expect(client.isFetching()).toBe(0));
    }
    return { client, update: (timeline: ConversationEntry[]) => rerender(view(timeline)) };
  };
  const press = () => fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }));
  /** jsdom has no layout: every entry is 100 px high, and the scroll offset moves them all. */
  const withLayout = async (scrollTop: number, run: (scroller: HTMLElement) => Promise<void>, listTop = 0) => {
    const scroller = screen.getByTestId('scroller');
    Object.defineProperties(scroller, { scrollHeight: { value: 2000 }, clientHeight: { value: 200 } });
    scroller.scrollTop = scrollTop;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 200, height: 200 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = listTop + index * 100 - scroller.scrollTop;
      return { top, bottom: top + 100, height: 100 } as DOMRect;
    });
    try {
      await run(scroller);
    } finally {
      rect.mockRestore();
    }
  };

  it('shows every loaded entry from oldest to newest at once, also those before a staff answer', async () => {
    const inline = [entry(6, kind), entry(5, answerKind), entry(4, kind), entry(3, kind)];
    answers = { '': page(inline, 'p2') };
    await mount(inline);
    expect(shown()).toEqual([3, 4, 5, 6]);
    expectBeforeFirstEntry(screen.getByRole('button', { name: LOAD_MORE }));
  });

  it('reverses the merged order of entries of one millisecond', async () => {
    const at = '2026-05-01T00:05:00.123Z';
    const inline = [1, 3, 2].map((n) => entry(n, kind, at));
    answers = { '': page(inline) };
    await mount(inline, false);
    expect(shown()).toEqual([2, 3, 1]);
  });

  it.each([
    ['a page with more behind it', 'p3'],
    ['the last page', undefined],
  ])('adds %s above, moves focus to the nearest added entry and scrolls only as far as it needs to show', async (_case, cursor) => {
    const next = held();
    answers = { '': page(entries(6, 5), 'p2'), p2: next.promise };
    await mount(entries(6, 5));
    await withLayout(30, async (scroller) => {
      press();
      expect(await screen.findByRole('button', { name: LOADING })).toHaveFocus();
      await next.release(page(entries(4, 3), cursor));
      await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
      // Holding entry 5 scrolls 30 -> 230 and leaves entry 4 at [-130, -30]; showing it moves up the least, 130 px.
      expect(scroller.scrollTop).toBe(100);
    });
    expect(screen.queryAllByRole('button', { name: LOAD_MORE })).toHaveLength(cursor ? 1 : 0);
    expectFocusOnEntry(4);
  });

  it('holds the entry looked at when a page comes above, and leaves focus the person moved', async () => {
    const next = held();
    answers = { '': page(entries(6, 5), 'p2'), p2: next.promise };
    await mount(entries(6, 5));
    await withLayout(30, async (scroller) => {
      press();
      await screen.findByRole('button', { name: LOADING });
      const current = screen.getByRole('tab', { name: tab });
      current.focus();
      await next.release(page(entries(4, 3), 'p3'));
      await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
      expect(scroller.scrollTop).toBe(230);
      expect(current).toHaveFocus();
    });
  });

  it('moves focus to the oldest entry when the last page adds nothing', async () => {
    answers = { '': page(entries(6, 5), 'p2'), p2: page([]) };
    await mount(entries(6, 5));
    press();
    await waitFor(() => expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull());
    expect(shown()).toEqual([5, 6]);
    expectFocusOnEntry(5);
  });

  it('shows a next-page failure before the first entry; its retry adds the page there', async () => {
    answers = { '': page(entries(6, 5), 'p2'), p2: new Error('next page failed') };
    await mount(entries(6, 5));
    press();
    const alert = await screen.findByRole('alert');
    expectBeforeFirstEntry(alert);
    const retry = screen.getByRole('button', { name: RETRY });
    expect(alert.contains(retry)).toBe(true);

    answers['p2'] = page(entries(4, 3));
    fireEvent.click(retry);
    await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
    expect(screen.queryByRole('alert')).toBeNull();
    expectFocusOnEntry(4);
  });

  it('adds a new post at the end and does not scroll', async () => {
    answers = { '': page(entries(6, 5)) };
    const { update } = await mount(entries(6, 5), false);
    await withLayout(30, async (scroller) => {
      update([entry(7, answerKind), ...entries(6, 5)]);
      expect(shown()).toEqual([5, 6, 7]);
      expect(scroller.scrollTop).toBe(30);
    });
  });

  // C2: the person's scroll during a pending page wins over revealIfHidden.
  it.each([
    ['a nonfinal page', 'p3'],
    ['the final page', undefined],
  ])('keeps the user scroll position when scrolling away during %s', async (_label, cursor) => {
    const next = held();
    const initial = entries(12, 11, 10, 9, 8, 7, 6, 5);
    answers = { '': page(initial, 'p2'), p2: next.promise };
    await mount(initial);
    await withLayout(30, async (scroller) => {
      const control = screen.getByRole('button', { name: LOAD_MORE });
      control.focus();
      fireEvent.click(control);
      await screen.findByRole('button', { name: LOADING });

      // User wheels down to offset 630 without clicking anything, leaving focus on the button.
      scroller.scrollTop = 630;
      fireEvent.scroll(scroller);

      await next.release(page(entries(4, 3), cursor));
      await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
      // Topmost visible entry (entry 11, index 6 -> 8) stays in place: 630 + 200 = 830.
      expect(scroller.scrollTop).toBe(830);
      if (cursor) {
        expect(screen.getByRole('button', { name: LOAD_MORE })).toHaveFocus();
      } else {
        expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
        expectFocusOnEntry(4);
      }
    });
  });

  // C3: focus moves only for a request the person made.
  it('keeps focus on an unpressed surviving control when the first read brings older entries', async () => {
    const first = held();
    answers = { '': first.promise };
    await mount(entries(6, 5), true, false);

    const control = screen.getByRole('button', { name: LOAD_MORE });
    control.focus();
    expect(control).toHaveFocus();

    await first.release(page(entries(6, 5, 4, 3), 'p2'));
    await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
    expect(screen.getByRole('button', { name: LOAD_MORE })).toHaveFocus();
  });

  it('keeps focus on a surviving control when an automatic read arrives after an earlier failed request', async () => {
    answers = { '': page(entries(6, 5), 'p2'), p2: new Error('next page failed') };
    const { client } = await mount(entries(6, 5));

    const control = screen.getByRole('button', { name: LOAD_MORE });
    control.focus();
    fireEvent.click(control);
    await screen.findByRole('alert');
    expect(control).toHaveFocus();

    // The failed request's mark ended; a later automatic read must not move focus off the surviving control.
    answers = { '': page(entries(6, 5, 4, 3), 'p2'), p2: new Error('still failing') };
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc-conversation', VOC_ID] });
    });
    await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
    expect(screen.getByRole('button', { name: LOAD_MORE })).toHaveFocus();
  });

  // C4: hold what is being looked at (middle visible row, list above view, list below view, pure append).
  it('holds the topmost visible middle row through a mixed insert', async () => {
    answers = { '': page(entries(8, 6, 4, 2)) };
    const { update } = await mount(entries(8, 6, 4, 2), false);
    await withLayout(230, async (scroller) => {
      // [2, 4, 6, 8]: at scrollTop=230, entry 6 (index 2) is at [-30, 70], topmost visible in [0, 200].
      // Mixed insert -> [1, 2, 3, 4, 5, 6, 7, 8, 9] moves entry 6 from index 2 to index 5 (+300px).
      update(entries(9, 8, 7, 6, 5, 4, 3, 2, 1));
      expect(shown()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(scroller.scrollTop).toBe(530);
    });
  });

  it('holds the last entry when the whole list is above the visible area (reply field in view)', async () => {
    answers = { '': page(entries(8, 6, 4, 2)) };
    const { update } = await mount(entries(8, 6, 4, 2), false);
    await withLayout(420, async (scroller) => {
      // [2, 4, 6, 8] spans [0, 400]; at scrollTop=420 all entries are above [0, 200] (reply field in view).
      // Mixed insert -> [1..9] moves last entry 8 from index 3 to index 7 (+400px).
      update(entries(9, 8, 7, 6, 5, 4, 3, 2, 1));
      expect(shown()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(scroller.scrollTop).toBe(820);
    });
  });

  it('does not scroll when the whole list is below the visible area', async () => {
    answers = { '': page(entries(8, 6, 4, 2)) };
    const { update } = await mount(entries(8, 6, 4, 2), false);
    await withLayout(
      0,
      async (scroller) => {
        // List starts at y=400, wholly below [0, 200].
        update(entries(9, 8, 7, 6, 5, 4, 3, 2, 1));
        expect(shown()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(scroller.scrollTop).toBe(0);
      },
      400,
    );
  });

  it('causes no programmed scroll on a pure append even when the list is above the view', async () => {
    answers = { '': page(entries(8, 6, 4, 2)) };
    const { update } = await mount(entries(8, 6, 4, 2), false);
    await withLayout(420, async (scroller) => {
      update(entries(9, 8, 6, 4, 2));
      expect(shown()).toEqual([2, 4, 6, 8, 9]);
      expect(scroller.scrollTop).toBe(420);
    });
  });

  it('falls back to the nearest surviving visible entry when the held entry is removed', async () => {
    const initial = entries(8, 6, 4, 2);
    answers = { '': page([]) };
    const { update } = await mount(initial, false);
    await withLayout(230, async (scroller) => {
      // [2, 4, 6, 8]: entry 6 (index 2) is topmost visible [-30, 70], entry 8 (index 3) is next visible [70, 170].
      // Refresh removes entry 6 and inserts 1, 3, 5 above -> [1, 2, 3, 4, 5, 8]: entry 8 moves from index 3 to 5 (+200px).
      update(entries(8, 5, 4, 3, 2, 1));
      expect(shown()).toEqual([1, 2, 3, 4, 5, 8]);
      expect(scroller.scrollTop).toBe(430);
    });
  });

  it('does not mistake a layout shift (browser scroll anchoring) during a pending fetch for a user scroll', async () => {
    const next = held();
    answers = { '': page(entries(6, 5), 'p2'), p2: next.promise };
    await mount(entries(6, 5));
    const scroller = screen.getByTestId('scroller');
    Object.defineProperties(scroller, { scrollHeight: { value: 2000 }, clientHeight: { value: 200 } });
    scroller.scrollTop = 30;
    let layoutShift = 0;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 200, height: 200 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = layoutShift + index * 100 - scroller.scrollTop;
      return { top, bottom: top + 100, height: 100 } as DOMRect;
    });
    try {
      press();
      await screen.findByRole('button', { name: LOADING });

      // Simulate browser scroll anchoring compensating a +40px shift above the list: scrollTop moves 30 -> 70
      // while the reference entry's viewport top stays unchanged.
      layoutShift = 40;
      scroller.scrollTop = 70;
      fireEvent.scroll(scroller);

      await next.release(page(entries(4, 3), 'p3'));
      await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
      // Minimal reveal still runs: anchor hold moves 70 -> 270, entry 4 is at [-130, -30], reveal moves up 130 -> 140.
      expectFocusOnEntry(4);
      expect(scroller.scrollTop).toBe(140);
    } finally {
      rect.mockRestore();
    }
  });
});

describe.each(['staff public', 'staff internal', 'answer-first'] as const)('page handoff in %s', (surface) => {
  const firstRows = [12, 11, 10, 9, 8, 7, 6, 5];
  const entries = (...numbers: number[]) =>
    numbers.map((n) =>
      entry(n, surface === 'staff internal' ? 'internal_comment' : n === 5 ? 'public_update' : 'reporter_reply'),
    );
  const key = ['voc-conversation', VOC_ID, surface === 'staff internal' ? 'internal_comment' : undefined];
  const press = () => fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }));

  function mount(inline: ConversationEntry[], retry = false) {
    const client = new QueryClient({ defaultOptions: { queries: { retry, retryDelay: 0 } } });
    const view = (timeline: ConversationEntry[]) => (
      <QueryClientProvider client={client}>
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          {surface === 'answer-first' ? (
            <PublicTimeline vocId={VOC_ID} inline={timeline} hasMore order="answer-first" />
          ) : (
            <ConversationTimeline
              voc={{ ...DETAIL_ENVELOPE, conversation_timeline: timeline, conversation_page: { has_more: true } }}
              canTriage
            />
          )}
        </div>
      </QueryClientProvider>
    );
    const { rerender } = render(view(inline));
    if (surface === 'staff internal') fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
    return { client, update: (timeline: ConversationEntry[]) => rerender(view(timeline)) };
  }

  async function withLayout(scrollTop: number, run: (scroller: HTMLElement) => Promise<void>, listTop = 0) {
    const scroller = screen.getByTestId('scroller');
    Object.defineProperties(scroller, { scrollHeight: { value: 2000 }, clientHeight: { value: 200 } });
    scroller.scrollTop = scrollTop;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 200, height: 200 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = listTop + index * 100 - scroller.scrollTop;
      return { top, bottom: top + 100, height: 100 } as DOMRect;
    });
    try {
      await run(scroller);
    } finally {
      rect.mockRestore();
    }
  }

  it('holds the view when the next scroll reaches the previous reveal offset', async () => {
    const first = entries(...firstRows);
    const next = held();
    answers = { '': page(first, 'p2'), p2: page(entries(4, 3), 'p3'), p3: next.promise };
    const { client } = mount(first);
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe('success'));

    await withLayout(30, async (scroller) => {
      press();
      await waitFor(() => expect(shown()[0]).toBe(3));
      expectFocusOnEntry(4);
      expect(scroller.scrollTop).toBe(100);

      scroller.scrollTop = 30;
      const control = screen.getByRole('button', { name: LOAD_MORE });
      fireEvent.click(control);
      await screen.findByRole('button', { name: LOADING });
      scroller.scrollTop = 100;
      fireEvent.scroll(scroller);

      await next.release(page(entries(2, 1), 'p4'));
      await waitFor(() => expect(shown()[0]).toBe(1));
      expect(scroller.scrollTop).toBe(300);
      expect(control).toHaveFocus();
    });
  });

  it('holds a half-pixel move even when the response precedes the scroll event', async () => {
    const first = entries(...firstRows);
    const next = held();
    answers = { '': page(first, 'p2'), p2: next.promise };
    const { client } = mount(first);
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe('success'));

    await withLayout(30, async (scroller) => {
      const control = screen.getByRole('button', { name: LOAD_MORE });
      fireEvent.click(control);
      await screen.findByRole('button', { name: LOADING });
      scroller.scrollTop = 30.5;

      await next.release(page(entries(4, 3), 'p3'));
      await waitFor(() => expect(shown()[0]).toBe(3));
      expect(scroller.scrollTop).toBe(230.5);
      expect(control).toHaveFocus();
    });
  });

  it('keeps the paging control focused when a press joins the first read', async () => {
    const first = held();
    answers = { '': first.promise };
    const initial = entries(6, 5);
    const { client } = mount(initial);
    await waitFor(() => expect(client.getQueryState(key)?.fetchStatus).toBe('fetching'));

    const control = screen.getByRole('button', { name: LOAD_MORE });
    fireEvent.click(control);
    await first.release(page([...initial, ...entries(4, 3)], 'p2'));

    await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
    expect(vi.mocked(apiRequest).mock.calls.some(([, url]) => url.includes('cursor='))).toBe(false);
    expect(control).toHaveFocus();
  });

  it('keeps the paging control focused when invalidation replaces its pending page', async () => {
    const first = entries(6, 5);
    const next = held();
    answers = { '': page(first, 'p2'), p2: next.promise };
    const { client } = mount(first);
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe('success'));

    const control = screen.getByRole('button', { name: LOAD_MORE });
    fireEvent.click(control);
    await screen.findByRole('button', { name: LOADING });
    const pageCall = vi.mocked(apiRequest).mock.calls.find(([, url]) => url.includes('cursor=p2'));
    expect(pageCall?.[3]?.signal?.aborted).toBe(false);
    answers[''] = page([...first, ...entries(4, 3)], 'p2');
    await act(async () => {
      await client.invalidateQueries({ queryKey: key, exact: true });
    });
    expect(pageCall?.[3]?.signal?.aborted).toBe(true);
    await next.release(page(entries(2, 1)));

    await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
    expect(control).toHaveFocus();
  });

  it('hands focus over after the same page pauses offline and resumes', async () => {
    const first = entries(6, 5);
    let rejectPage: (error: Error) => void = () => undefined;
    const attempt = new Promise<ConversationPage>((_resolve, reject) => {
      rejectPage = reject;
    });
    answers = { '': page(first, 'p2'), p2: attempt };
    const { client } = mount(first, true);
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe('success'));

    const control = screen.getByRole('button', { name: LOAD_MORE });
    fireEvent.click(control);
    await screen.findByRole('button', { name: LOADING });
    const wasOnline = onlineManager.isOnline();
    try {
      onlineManager.setOnline(false);
      rejectPage(new Error('offline'));
      await waitFor(() => expect(client.getQueryState(key)?.fetchStatus).toBe('paused'));
      await waitFor(() => expect(control).toHaveAccessibleName(LOAD_MORE));
      expect(control).toHaveFocus();

      answers.p2 = page(entries(4, 3), 'p3');
      onlineManager.setOnline(true);
      await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
      expectFocusOnEntry(4);
    } finally {
      onlineManager.setOnline(wasOnline);
    }
  });

  it('hands focus to the nearest added entry when a scrolled retry disappears', async () => {
    const first = entries(...firstRows);
    const next = held();
    answers = { '': page(first, 'p2'), p2: new Error('page failed') };
    const { client } = mount(first);
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe('success'));

    await withLayout(30, async (scroller) => {
      press();
      const retry = await screen.findByRole('button', { name: RETRY });
      answers.p2 = next.promise;
      fireEvent.click(retry);
      await screen.findByRole('button', { name: LOADING });
      expect(retry).toHaveFocus();
      scroller.scrollTop = 230;
      const taken = recordFocus();

      await next.release(page(entries(4, 3), 'p3'));
      await waitFor(() => expect(shown()[0]).toBe(3));
      expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
      expect(screen.getByRole('button', { name: LOAD_MORE })).toBeInTheDocument();
      expect(scroller.scrollTop).toBe(430);
      expectFocusOnEntry(4);
      expect(taken).toEqual([document.activeElement]);
    });
  });

  it('measures again after its own insert below the viewport while a page is pending', async () => {
    const first = entries(...firstRows);
    const next = held();
    answers = { '': page(first, 'p2'), p2: next.promise };
    const { client, update } = mount(first);
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe('success'));

    await withLayout(
      0,
      async (scroller) => {
        press();
        await screen.findByRole('button', { name: LOADING });
        update([...first, ...entries(4)]);
        expect(shown()[0]).toBe(4);
        expect(scroller.scrollTop).toBe(0);

        await next.release(page(entries(3, 2), 'p3'));
        await waitFor(() => expect(shown()[0]).toBe(2));
        expectFocusOnEntry(3);
        expect(scroller.scrollTop).toBe(300);
      },
      300,
    );
  });

  it('recognizes an appended page when another read has already started by the first commit that shows it', async () => {
    const first = entries(6, 5);
    const next = held();
    const refresh = held();
    answers = { '': page(first, 'p2'), p2: next.promise };
    const { client } = mount(first);
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe('success'));
    const before = client.getQueryData<{ pages: ConversationPage[] }>(key)?.pages[0];

    press();
    await screen.findByRole('button', { name: LOADING });
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      unsubscribe();
      expect(shown()).toEqual([5, 6]);
      answers[''] = refresh.promise;
      void client.invalidateQueries({ queryKey: key, exact: true });
    });
    try {
      await next.release(page(entries(4, 3), 'p3'));
      await waitFor(() => expect(shown()).toEqual([3, 4, 5, 6]));
      expect(client.getQueryState(key)?.fetchStatus).toBe('fetching');
      expect(client.getQueryData<{ pages: ConversationPage[] }>(key)?.pages[0] === before).toBe(true);
      expectFocusOnEntry(4);
    } finally {
      unsubscribe();
    }
  });
});

describe('exclusive display table (D1–D7) and focus hand-over (#4845)', () => {
  it('D4: no entries while pending shows only accessible loading status and busy skeleton, never paging or empty text', () => {
    const first = held();
    answers = { '': first.promise };
    const { container } = render(withClient(<PublicTimeline vocId={VOC_ID} inline={[]} hasMore={true} />));

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('대화 불러오는 중');
    const busyRegion = container.querySelector('[aria-busy="true"]');
    expect(busyRegion).not.toBeNull();
    expect(busyRegion?.contains(status)).toBe(false);
    expect(screen.queryByRole('button', { name: '이전 항목 더보기' })).toBeNull();
    expect(screen.queryByText('아직 대화가 없습니다.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('D5: first-page failure with no entries shows only failure alert with retry, never empty text', async () => {
    answers = { '': new Error('boom') };
    render(withClient(<PublicTimeline vocId={VOC_ID} inline={[]} hasMore={false} />));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.queryByText('아직 대화가 없습니다.')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: '이전 항목 더보기' })).toBeNull();

    answers = { '': page([entry(1, 'public_update')]) };
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(shown()).toEqual([1]));
  });

  it('D5 (next-page error) and D6: filtered-out page with more pages shows only paging control, and its error shows only alert calling fetchNextPage', async () => {
    answers = {
      '': page([entry(1, 'internal_comment')], 'c2'),
      c2: new Error('boom'),
    };
    render(withClient(<PublicTimeline vocId={VOC_ID} inline={[]} hasMore={true} />));

    // D6: success, no visible public entries, more pages -> paging control only
    await waitFor(() => expect(screen.getByRole('button', { name: '이전 항목 더보기' })).toBeInTheDocument());
    expect(screen.queryByText('아직 대화가 없습니다.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();

    // Next-page error with 0 visible entries -> D5 failure line only, retry calls fetchNextPage
    fireEvent.click(screen.getByRole('button', { name: '이전 항목 더보기' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.queryByText('아직 대화가 없습니다.')).toBeNull();
    expect(screen.queryByRole('button', { name: '이전 항목 더보기' })).toBeNull();

    answers.c2 = page([entry(2, 'public_update')]);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(shown()).toEqual([2]));
  });

  it('D7: no entries, success and no more pages shows only empty text', async () => {
    answers = { '': page([]) };
    render(withClient(<PublicTimeline vocId={VOC_ID} inline={[]} hasMore={false} />));

    await waitFor(() => expect(screen.getByText('아직 대화가 없습니다.')).toBeInTheDocument());
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: '이전 항목 더보기' })).toBeNull();
  });

  it('hands focus to the conversation root when a focused entry, attachment link or first-page retry leaves', async () => {
    const testClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = (node: React.ReactNode) => (
      <QueryClientProvider client={testClient}>
        <div>
          <button type="button">외부 버튼</button>
          {node}
        </div>
      </QueryClientProvider>
    );
    const withAttachment = {
      ...entry(1, 'public_update'),
      attachments: [
        {
          id: '55555555-5555-4555-8555-555555555555',
          name: 'log.txt',
          mime_type: 'text/plain',
          size_bytes: 120,
          uploaded_by_actor_id: '00000000-0000-4000-9000-000000000001',
          created_at: '2026-05-01T00:00:00.000Z',
          linked_at: '2026-05-01T00:00:00.000Z',
        },
      ],
    };
    answers = { '': page([withAttachment]) };
    const { container, rerender } = render(wrap(<PublicTimeline vocId={VOC_ID} inline={[withAttachment]} hasMore={false} />));
    await settled();
    const root = container.querySelector('[tabindex="-1"]') as HTMLElement;

    // 1. Focused entry leaves
    const firstEntry = screen.getByText('1').closest('[tabindex="-1"]') as HTMLElement;
    firstEntry.focus();
    expect(document.activeElement).toBe(firstEntry);

    const pending = held();
    answers = { '': pending.promise };
    await act(async () => {
      testClient.resetQueries({ queryKey: ['voc-conversation', VOC_ID] });
    });
    rerender(wrap(<PublicTimeline vocId={VOC_ID} inline={[]} hasMore={false} />));
    expect(document.activeElement).toBe(root);

    // 2. Focused attachment link leaves
    await pending.release(page([withAttachment]));
    await waitFor(() => expect(screen.getByRole('link', { name: /log\.txt/ })).toBeInTheDocument());
    const attachmentLink = screen.getByRole('link', { name: /log\.txt/ });
    attachmentLink.focus();
    expect(document.activeElement).toBe(attachmentLink);

    const pending2 = held();
    answers = { '': pending2.promise };
    await act(async () => {
      void testClient.resetQueries({ queryKey: ['voc-conversation', VOC_ID] });
    });
    await waitFor(() => expect(screen.getByRole('status')).toBeInTheDocument());
    expect(document.activeElement).toBe(root);

    // 3. First-page retry button leaves when retrying
    answers = { '': new Error('boom') };
    await act(async () => {
      testClient.resetQueries({ queryKey: ['voc-conversation', VOC_ID] });
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument());
    const retryBtn = screen.getByRole('button', { name: '다시 시도' });
    retryBtn.focus();
    const pending3 = held();
    answers = { '': pending3.promise };
    fireEvent.click(retryBtn);
    await waitFor(() => expect(screen.getByRole('status')).toBeInTheDocument());
    expect(document.activeElement).toBe(root);

    // 4. Focus outside the conversation is not touched
    const outside = screen.getByRole('button', { name: '외부 버튼' });
    outside.focus();
    await pending3.release(page([withAttachment]));
    await waitFor(() => expect(shown()).toEqual([1]));
    expect(document.activeElement).toBe(outside);
    testClient.clear();
  });
});
