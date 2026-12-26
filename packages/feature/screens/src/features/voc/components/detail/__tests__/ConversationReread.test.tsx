// What the VOC conversation shows when a later read of it does not succeed (#4845). The real useVocConversation and the
// real detail cache run on a mocked apiRequest.
import type { ConversationEntry, ConversationPage } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
import { ApiError } from '../../../../../lib/api/types';
import { useVocDetail } from '../../../../../lib/cross-system/useVocDetail';
import { ConversationTimeline } from '../ConversationTimeline';
import { DETAIL_ENVELOPE } from './_fixtures';

const VOC_ID = DETAIL_ENVELOPE.id;
const EMPTY = '아직 대화가 없습니다.';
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

  it('does not bring the entries back when a passing failure follows a final answer', async () => {
    await readBoth(tab);
    failure = new ApiError(404, { code: 'not_found.record', message: 'x' });
    await reread();
    failure = new ApiError(503, { code: 'internal.unexpected', message: 'x' });
    await reread();
    await waitFor(() => expect(screen.getByRole('button', { name: RETRY })).toBeVisible());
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
    ['a refused cursor (400)', new ApiError(400, { code: 'validation.failed', message: 'x' })],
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
});
