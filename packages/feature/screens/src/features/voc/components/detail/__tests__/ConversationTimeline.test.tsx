import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../hooks/useVocConversation', () => ({
  useVocConversation: vi.fn(),
}));
vi.mock('../../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/me')>()),
  useMeBridge: vi.fn(),
}));
vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichContentRenderer: () => <div data-testid="rce" />,
  };
});
vi.mock('../TimelineEntry', () => ({
  TimelineEntry: ({ entry }: { entry: ConversationEntry }) => (
    <div data-entry-id={entry.id}>
      {entry.kind === 'public_update'
        ? '담당자 답변'
        : entry.kind === 'reporter_reply'
          ? '신고자 답글'
          : '내부 코멘트'}
    </div>
  ),
}));

import { useVocConversation } from '../../../hooks/useVocConversation';
import { useMeBridge } from '../../../../../lib/api/me';
import type { ConversationEntry } from '@ap/feature-shared';
import { ConversationTimeline } from '../ConversationTimeline';
import { InternalTimeline } from '../InternalTimeline';
import { PublicTimeline } from '../PublicTimeline';
import { DETAIL_ENVELOPE, ME_RESPONSE, makeConversationQuery } from './_fixtures';

const PUBLIC_ENTRY: ConversationEntry = {
  id: 'entry-public-1',
  kind: 'public_update',
  actor_id: 'actor-99',
  body_rich_content: {},
  created_at: '2026-05-01T00:00:00Z',
  visibility: 'public',
  attachments: [],
};

const REPORTER_REPLY_ENTRY: ConversationEntry = {
  id: 'entry-reply-1',
  kind: 'reporter_reply',
  actor_id: 'actor-99',
  body_rich_content: {},
  created_at: '2026-05-01T01:00:00Z',
  visibility: 'reporter',
  attachments: [],
};

const INTERNAL_ENTRY: ConversationEntry = {
  id: 'entry-internal-1',
  kind: 'internal_comment',
  actor_id: 'actor-99',
  body_rich_content: {},
  created_at: '2026-05-01T02:00:00Z',
  visibility: 'internal',
  attachments: [],
};

type TimelineComponent = React.ComponentType<{
  vocId: string;
  inline: ConversationEntry[];
  hasMore: boolean;
}>;

function makeEntry(
  id: string,
  kind: ConversationEntry['kind'],
  text: string,
  createdAt: string,
): ConversationEntry {
  return {
    id,
    kind,
    actor_id: `${id}-actor`,
    body_rich_content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    },
    created_at: createdAt,
    visibility: kind === 'internal_comment' ? 'internal' : 'public',
    attachments: [],
  };
}

function makeWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function renderTimeline(
  Component: TimelineComponent,
  inline: ConversationEntry[],
  pages: ConversationEntry[][] | undefined,
) {
  // `Partial<UseInfiniteQueryResult<…>>` distributes over the discriminated
  // result variants, and the pending variant declares `data?: undefined`. Passing
  // `data` together with a *computed* `isPending` matches no single variant, so
  // the two states are built as separate literals instead.
  vi.mocked(useVocConversation).mockReturnValue(
    pages
      ? makeConversationQuery({
          data: { pages: pages.map((items) => ({ items, page: { has_more: false } })) },
        })
      : makeConversationQuery({ data: undefined, isPending: true }),
  );
  return render(<Component vocId="voc-timeline" inline={inline} hasMore={false} />, {
    wrapper: makeWrapper(),
  });
}

function renderedIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('[data-entry-id]')].map(
    (element) => element.dataset.entryId ?? '',
  );
}

beforeEach(() => {
  vi.mocked(useVocConversation).mockReturnValue(makeConversationQuery());
  vi.mocked(useMeBridge).mockReturnValue({ data: ME_RESPONSE } as ReturnType<typeof useMeBridge>);
});

function renderTabs(ui: React.ReactElement) {
  return render(ui, { wrapper: makeWrapper() });
}

describe('<ConversationTimeline>', () => {
  it('shows the 내부 tab when the internal-comment signal changes, without remounting', () => {
    const { rerender } = renderTabs(
      <ConversationTimeline
        voc={DETAIL_ENVELOPE}
        canTriage={true}
        postSignal={{ tab: 'internal', seq: 0 }}
      />,
    );
    const publicTab = screen.getByRole('tab', { name: '신고자 대화' });
    expect(publicTab).toHaveAttribute('aria-selected', 'true');

    rerender(
      <ConversationTimeline
        voc={DETAIL_ENVELOPE}
        canTriage={true}
        postSignal={{ tab: 'internal', seq: 1 }}
      />,
    );

    expect(screen.getByRole('tab', { name: '내부' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: '신고자 대화' })).toBe(publicTab);

    // The reader can go back to 공개; an unchanged signal does not pull them away again.
    fireEvent.mouseDown(publicTab);
    rerender(
      <ConversationTimeline
        voc={DETAIL_ENVELOPE}
        canTriage={true}
        postSignal={{ tab: 'internal', seq: 1 }}
      />,
    );
    expect(publicTab).toHaveAttribute('aria-selected', 'true');
  });

  it.each(['signal', 'reader'] as const)(
    'shows 공개 after a public post when 내부 was selected by %s',
    (selection) => {
      const { rerender } = renderTabs(<ConversationTimeline voc={DETAIL_ENVELOPE} canTriage={true} />);
      if (selection === 'signal') {
        rerender(
          <ConversationTimeline
            voc={DETAIL_ENVELOPE}
            canTriage={true}
            postSignal={{ tab: 'internal', seq: 1 }}
          />,
        );
      } else {
        fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
      }
      expect(screen.getByRole('tab', { name: '내부' })).toHaveAttribute('aria-selected', 'true');

      rerender(
        <ConversationTimeline
          voc={DETAIL_ENVELOPE}
          canTriage={true}
          postSignal={{ tab: 'public', seq: 2 }}
        />,
      );
      expect(screen.getByRole('tab', { name: '신고자 대화' })).toHaveAttribute('aria-selected', 'true');
    },
  );

  it('keeps 공개 for an internal post signal without triage permission', () => {
    const { rerender } = renderTabs(<ConversationTimeline voc={DETAIL_ENVELOPE} canTriage={false} />);
    rerender(
      <ConversationTimeline
        voc={DETAIL_ENVELOPE}
        canTriage={false}
        postSignal={{ tab: 'internal', seq: 1 }}
      />,
    );
    expect(screen.getByRole('tab', { name: '신고자 대화' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: '내부' })).not.toBeInTheDocument();
  });

  it('renders both tabs for a viewer with operator capability', () => {
    renderTabs(<ConversationTimeline voc={DETAIL_ENVELOPE} canTriage={true} />);
    expect(screen.getByRole('tab', { name: '신고자 대화' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '내부' })).toBeInTheDocument();
  });

  it('hides the internal tab for a reporter-only viewer', () => {
    const vocWithInternalEntry = {
      ...DETAIL_ENVELOPE,
      conversation_timeline: [PUBLIC_ENTRY, INTERNAL_ENTRY],
    };
    renderTabs(<ConversationTimeline voc={vocWithInternalEntry} canTriage={false} />);
    expect(screen.getByRole('tab', { name: '신고자 대화' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '신고자 대화' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: '내부' })).not.toBeInTheDocument();
    expect(screen.getByText('담당자 답변')).toBeInTheDocument();
  });

  it('falls back to public and restores focus when triage access is removed', () => {
    const vocWithEntries = {
      ...DETAIL_ENVELOPE,
      conversation_timeline: [PUBLIC_ENTRY, INTERNAL_ENTRY],
    };
    const { rerender } = renderTabs(<ConversationTimeline voc={vocWithEntries} canTriage={true} />);
    const internalTab = screen.getByRole('tab', { name: '내부' });

    fireEvent.mouseDown(internalTab);
    internalTab.focus();
    expect(internalTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('내부 코멘트')).toBeInTheDocument();

    rerender(<ConversationTimeline voc={vocWithEntries} canTriage={false} />);

    const publicTab = screen.getByRole('tab', { name: '신고자 대화' });
    expect(publicTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('담당자 답변')).toBeInTheDocument();
    expect(document.activeElement).toBe(publicTab);
  });

  it('public tab shows public_update entries', () => {
    const vocWithEntries = {
      ...DETAIL_ENVELOPE,
      conversation_timeline: [PUBLIC_ENTRY, REPORTER_REPLY_ENTRY, INTERNAL_ENTRY],
    };
    renderTabs(<ConversationTimeline voc={vocWithEntries} canTriage={true} />);
    // public tab is default; public + reporter_reply should appear
    expect(screen.getByText('담당자 답변')).toBeInTheDocument();
    expect(screen.getByText('신고자 답글')).toBeInTheDocument();
  });

  it('shows empty state when no entries in public tab', () => {
    renderTabs(<ConversationTimeline voc={DETAIL_ENVELOPE} canTriage={true} />);
    expect(screen.getByText('아직 대화가 없습니다.')).toBeInTheDocument();
  });
});

describe('deduplicated timeline rendering', () => {
  const publicInline = [
    makeEntry('public-3', 'reporter_reply', 'third public body', '2026-05-01T03:00:00Z'),
    makeEntry('public-2', 'public_update', 'second public body', '2026-05-01T02:00:00Z'),
    makeEntry('public-1', 'reporter_reply', 'first public body', '2026-05-01T01:00:00Z'),
  ];
  const internalInline = [
    makeEntry('internal-3', 'internal_comment', 'third internal body', '2026-05-01T03:30:00Z'),
    makeEntry('internal-2', 'internal_comment', 'second internal body', '2026-05-01T02:30:00Z'),
    makeEntry('internal-1', 'internal_comment', 'first internal body', '2026-05-01T01:30:00Z'),
  ];

  it.each([
    ['Public', PublicTimeline, publicInline],
    ['Internal', InternalTimeline, internalInline],
  ] as const)(
    'AC-A3a %s timeline renders identical inline and page ids exactly once',
    (_, Component, inline) => {
      const { container } = renderTimeline(Component, inline, [inline]);
      const ids = renderedIds(container);

      expect(new Set(ids)).toEqual(new Set(inline.map((entry) => entry.id)));
      expect(ids).toHaveLength(3);
    },
  );

  it.each([
    [
      'Public',
      PublicTimeline,
      publicInline,
      makeEntry('public-older', 'public_update', 'older public body', '2026-04-30T23:00:00Z'),
    ],
    [
      'Internal',
      InternalTimeline,
      internalInline,
      makeEntry(
        'internal-older',
        'internal_comment',
        'older internal body',
        '2026-04-30T23:30:00Z',
      ),
    ],
  ] as const)(
    'AC-A3b %s timeline keeps the older page entry and the deduplicated inline entries in order',
    (_, Component, inline, older) => {
      const { container } = renderTimeline(Component, inline, [[...inline, older]]);
      const ids = renderedIds(container);
      const expectedIds = [...inline.map((entry) => entry.id), older.id];

      expect(ids).toEqual(expectedIds);
      expect(new Set(ids)).toEqual(new Set(expectedIds));
      expect(ids).toHaveLength(4);
    },
  );

  it.each([
    ['Public', PublicTimeline, publicInline],
    ['Internal', InternalTimeline, internalInline],
  ] as const)(
    'AC-A3c %s timeline renders inline entries while the query is pending',
    (_, Component, inline) => {
      const { container } = renderTimeline(Component, inline, undefined);
      const ids = renderedIds(container);

      expect(ids).toEqual(inline.map((entry) => entry.id));
      expect(ids).toHaveLength(3);
    },
  );

  it.each([
    ['Public', PublicTimeline, publicInline],
    ['Internal', InternalTimeline, internalInline],
  ] as const)(
    '%s timeline shows a load-error line and retries the query',
    (_, Component, inline) => {
      const refetch = vi.fn(async () => makeConversationQuery());
      vi.mocked(useVocConversation).mockReturnValue(
        makeConversationQuery({
          data: undefined,
          isError: true,
          isSuccess: false,
          status: 'error',
          refetch,
        } as never),
      );
      const { container } = render(
        <Component vocId="voc-timeline" inline={inline} hasMore={false} />,
        { wrapper: makeWrapper() },
      );

      expect(screen.getByRole('alert')).toHaveTextContent('대화를 불러오지 못했습니다.');
      expect(renderedIds(container)).toHaveLength(inline.length);
      fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      expect(refetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['Public', PublicTimeline, publicInline],
    ['Internal', InternalTimeline, internalInline],
  ] as const)(
    '%s timeline does not show the load-error line when the query succeeds',
    (_, Component, inline) => {
      renderTimeline(Component, inline, [[]]);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it.each([
    [
      'Public',
      PublicTimeline,
      publicInline,
      makeEntry('public-older', 'public_update', 'older public body', '2026-04-30T23:00:00Z'),
    ],
    [
      'Internal',
      InternalTimeline,
      internalInline,
      makeEntry(
        'internal-older',
        'internal_comment',
        'older internal body',
        '2026-04-30T23:30:00Z',
      ),
    ],
  ] as const)(
    '%s timeline retries a failed next-page load with fetchNextPage and keeps loaded entries',
    (_, Component, inline, older) => {
      const fetchNextPage = vi.fn(async () => makeConversationQuery());
      const refetch = vi.fn(async () => makeConversationQuery());
      vi.mocked(useVocConversation).mockReturnValue(
        makeConversationQuery({
          data: {
            pages: [{ items: [older], page: { cursor: 'cursor-1', has_more: true } }],
            pageParams: [''],
          },
          hasNextPage: true,
          isError: true,
          isFetchNextPageError: true,
          isSuccess: false,
          status: 'error',
          fetchNextPage,
          refetch,
        } as never),
      );

      const { container } = render(
        <Component vocId="voc-timeline" inline={inline} hasMore={true} />,
        { wrapper: makeWrapper() },
      );

      expect(screen.getByRole('alert')).toHaveTextContent('대화를 불러오지 못했습니다.');
      expect(renderedIds(container)).toEqual([...inline.map((entry) => entry.id), older.id]);
      fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      expect(fetchNextPage).toHaveBeenCalledTimes(1);
      expect(refetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'Public',
      PublicTimeline,
      publicInline,
      makeEntry('public-older', 'public_update', 'older public body', '2026-04-30T23:00:00Z'),
    ],
    [
      'Internal',
      InternalTimeline,
      internalInline,
      makeEntry(
        'internal-older',
        'internal_comment',
        'older internal body',
        '2026-04-30T23:30:00Z',
      ),
    ],
  ] as const)(
    '%s timeline hides load-more button when query has no next page despite stale hasMore=true',
    (_, Component, inline, older) => {
      vi.mocked(useVocConversation).mockReturnValue(
        makeConversationQuery({
          data: {
            pages: [{ items: [older], page: { has_more: false } }],
          },
          hasNextPage: false,
        }),
      );

      render(<Component vocId="voc-timeline" inline={inline} hasMore={true} />, {
        wrapper: makeWrapper(),
      });

      expect(screen.queryByRole('button', { name: '이전 항목 더보기' })).toBeNull();
    },
  );
});
