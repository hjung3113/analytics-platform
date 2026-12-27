// The validated `voc` returned by a conversation command is followed as a detail answer (#4893),
// including when the follow-up detail re-read fails.
import type { ConversationEntry, VocDetailEnvelope, VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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

import { vocConversationQueryKey, vocDetailQueryKey } from '../../../../lib/cross-system/vocQueryKeys';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { tanstackHost } from '../../../../test/host-adapters/lib/host/tanstack-host';
import { useVocList } from '../../hooks/useVocList';
import { useVocListPages } from '../../hooks/useVocListPages';
import { useVocDetailParts } from '../detail/useVocDetailParts';
import { ReporterVocDetail } from '../reporter/ReporterVocDetail';

const VOC_1 = '11111111-1111-4111-8111-111111111111';
const VOC_2 = '22222222-2222-4222-8222-222222222222';
const ME = '44444444-4444-4444-8444-444444444444';
const MS = '33333333-3333-4333-8333-333333333333';
const REREAD_ERROR = '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.';

const uid = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

const entry = (
  id: string,
  kind: 'public_update' | 'reporter_reply' | 'internal_comment',
  text: string,
  createdAt = '2026-07-22T01:00:00.000Z',
): ConversationEntry =>
  ({
    id,
    kind,
    actor_id: ME,
    created_at: createdAt,
    visibility: kind === 'internal_comment' ? 'internal' : kind === 'reporter_reply' ? 'reporter' : 'public',
    body_rich_content: doc(text),
    attachments: [],
    ...(kind === 'public_update'
      ? {
          reporter_facing_status_before: 'received',
          reporter_facing_status_after: 'reviewing',
          skip_public_update: false,
          skip_reason: null,
        }
      : {}),
  }) as unknown as ConversationEntry;

const listItem = (id: string, title: string): VocListItem => ({
  id,
  display_id: `VOC-${id.slice(0, 2)}`,
  title,
  primary_managed_system_id: MS,
  analytics_area_id: null,
  reporter_id: ME,
  owner_user_id: null,
  owner_team_id: null,
  severity: 'medium',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-22T00:00:00.000Z',
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
});

const detailEnvelope = (
  id: string,
  title: string,
  overrides: Partial<VocDetailEnvelope> = {},
): VocDetailEnvelope =>
  ({
    id,
    display_id: `VOC-${id.slice(0, 2)}`,
    title,
    primary_managed_system_id: MS,
    analytics_area_id: null,
    reporter_id: ME,
    owner_user_id: null,
    owner_team_id: null,
    severity: 'medium',
    reporter_facing_status: 'reviewing',
    triage_state: 'triaged',
    source_context: 'direct_use',
    created_at: '2026-07-20T00:00:00.000Z',
    updated_at: '2026-07-22T00:00:00.000Z',
    similar_count: 0,
    similar: { items: [] },
    description_rich_content: doc(`${title} 본문`),
    next_actions: [],
    next_reporter_states: { allowed: [], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: [
      entry(uid(1), 'public_update', '기존 공개 안내', '2026-07-22T01:00:00.000Z'),
      entry(uid(2), 'internal_comment', '기존 내부 메모', '2026-07-22T01:05:00.000Z'),
    ],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachments: [],
    attachment_count: 0,
    ...overrides,
  }) as unknown as VocDetailEnvelope;

const summaryEnvelope = (id: string): VocSummaryEnvelope => ({
  id,
  display_id: `VOC-${id.slice(0, 2)}`,
  primary_managed_system_id: MS,
  reporter_facing_status: 'reviewing',
  created_at: '2026-07-20T00:00:00.000Z',
  permission_decisions: { _self: { state: 'denied' } },
});

const SESSION = {
  actor: { id: ME, external_id: 'u1', email: 'me@x.test', display_name: '김운영', role_level: 'admin' },
  workspace_id: MS,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Responder = (path: string, init?: RequestInit) => Response | Promise<Response>;

const HOST: HostSeam = {
  ...tanstackHost,
  useTitle: () => undefined,
  Link: ({ children }) => <a href="/">{children}</a>,
  useNavigate: () => () => undefined,
  useSearch: () => ({}),
  useHere: () => '/vocs',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let client: QueryClient;
let listAnswer: Responder;
let detailAnswers: Record<string, Responder>;
let conversationAnswer: Responder;
let commandAnswer: Responder;

function mount(element: React.ReactElement) {
  return render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={HOST}>{element}</HostSeamProvider>
    </QueryClientProvider>,
  );
}

function OperatorDetail({ vocId, onClose = () => undefined }: { vocId: string; onClose?: () => void }) {
  const parts = useVocDetailParts({ vocId, onClose });
  return (
    <div>
      <button type="button" onClick={parts.requestClose}>
        닫기
      </button>
      {parts.renderRegions?.(({ notice, regions, footer }) => (
        <>
          {notice}
          <div>
            {regions.body}
            {regions.activity}
          </div>
          {footer}
        </>
      )) ?? parts.body}
    </div>
  );
}

function ListsAndOperatorDetail({ vocId, onClose = () => undefined }: { vocId: string; onClose?: () => void }) {
  const inbox = useVocListPages({ view: 'inbox' });
  const triage = useVocList({ view: 'triage' });
  const my = useVocListPages({ view: 'my' });
  const inboxItems = inbox.data?.pages.flatMap((p) => p.items) ?? [];
  const triageItems = triage.data?.items ?? [];
  const myItems = my.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div>
      <ul data-testid="inbox-list">
        {inboxItems.map((row) => (
          <li key={row.id}>{row.title}</li>
        ))}
      </ul>
      <ul data-testid="triage-list">
        {triageItems.map((row) => (
          <li key={row.id}>{row.title}</li>
        ))}
      </ul>
      <ul data-testid="my-list">
        {myItems.map((row) => (
          <li key={row.id}>{row.title}</li>
        ))}
      </ul>
      <OperatorDetail vocId={vocId} onClose={onClose} />
    </div>
  );
}

function MyListAndReporterDetail({ vocId }: { vocId: string }) {
  const my = useVocListPages({ view: 'my' });
  const myItems = my.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div>
      <ul data-testid="my-list">
        {myItems.map((row) => (
          <li key={row.id}>{row.title}</li>
        ))}
      </ul>
      <ReporterVocDetail vocId={vocId} />
    </div>
  );
}

const publicUpdateReceipt = (voc: VocDetailEnvelope | VocSummaryEnvelope) => ({
  public_update: {
    id: uid(10),
    voc_id: VOC_1,
    body_rich_content: doc('새 공개 안내'),
    reporter_facing_status_before: 'reviewing',
    reporter_facing_status_after: 'reviewing',
    skip_public_update: false,
    skip_reason: null,
    created_at: '2026-07-22T02:00:00.000Z',
  },
  voc,
});

const internalCommentReceipt = (voc: VocDetailEnvelope | VocSummaryEnvelope) => ({
  internal_comment: {
    id: uid(11),
    voc_id: VOC_1,
    actor_id: ME,
    body_rich_content: doc('새 내부 메모'),
    created_at: '2026-07-22T02:00:00.000Z',
  },
  voc,
});

const reporterReplyReceipt = (voc: VocDetailEnvelope | VocSummaryEnvelope) => ({
  reporter_reply: {
    id: uid(12),
    voc_id: VOC_1,
    actor_id: ME,
    body_rich_content: doc('새 신고자 답글'),
    created_at: '2026-07-22T02:00:00.000Z',
  },
  voc,
});

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 }, mutations: { retry: false } } });
  const twoRows = () =>
    json({
      items: [listItem(VOC_1, '첫 번째 VOC'), listItem(VOC_2, '두 번째 VOC')],
      page: { has_more: false },
    });
  listAnswer = twoRows;
  detailAnswers = {
    [VOC_1]: () => json(detailEnvelope(VOC_1, '첫 번째 VOC')),
    [VOC_2]: () => json(detailEnvelope(VOC_2, '두 번째 VOC')),
  };
  conversationAnswer = () => json({ items: [], page: { has_more: false } });
  commandAnswer = () => json({ code: 'internal.unexpected', message: 'unexpected command' }, 500);

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (path === '/me') return json(SESSION);
      if (path.startsWith('/me/permissions/check')) return json({ state: 'approved', decision: { allow: true } });
      if (path === '/actors?workspace=current') return json({ actors: [] });
      if (path === '/nav/counts') return json({ inbox: 1, triage: 1, my_vocs: 1 });
      if (path.startsWith('/analytics-areas')) return json({ items: [] });
      if (path.startsWith('/vocs?')) return listAnswer(path, init);
      if (method === 'GET' && path === `/vocs/${VOC_1}`) return detailAnswers[VOC_1]?.(path, init) ?? json({}, 404);
      if (method === 'GET' && path === `/vocs/${VOC_2}`) return detailAnswers[VOC_2]?.(path, init) ?? json({}, 404);
      if (method === 'GET' && path.startsWith(`/vocs/${VOC_1}/conversation`)) return conversationAnswer(path, init);
      if (method === 'GET' && path.startsWith(`/vocs/${VOC_2}/conversation`)) return json({ items: [], page: { has_more: false } });
      if (method === 'GET' && path.includes('/recommendations')) return json({ available: false, reason: 'provider_disabled' });
      if (method === 'POST' && path.startsWith(`/vocs/${VOC_1}/`)) return commandAnswer(path, init);
      return json({ code: 'internal.unexpected', message: `unmocked ${method} ${path}` }, 500);
    }),
  );
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

async function waitForListsAndOperatorDetail() {
  await screen.findByText('첫 번째 VOC 본문');
  await waitFor(() => {
    expect(within(screen.getByTestId('inbox-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
    expect(within(screen.getByTestId('triage-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
    expect(within(screen.getByTestId('my-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
  });
}

describe('conversation command answer updates the VOC detail and lists like a detail read (#4893)', () => {
  it('(a) public update: summary answer with 503 re-read swaps to summary, strips operator lists, clears conversations, and settles draft', async () => {
    const onClose = vi.fn();
    mount(<ListsAndOperatorDetail vocId={VOC_1} onClose={onClose} />);
    await waitForListsAndOperatorDetail();

    // Seed a cached conversation page to verify clearVocConversations runs.
    client.setQueryData(vocConversationQueryKey(VOC_1, 'public_update'), {
      pages: [{ items: [entry(uid(1), 'public_update', '기존 공개 안내')], page: { has_more: false } }],
      pageParams: [''],
    });

    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-public-update');
    fireEvent.change(editor, { target: { value: '공개 답변 초안' } });

    listAnswer = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    detailAnswers[VOC_1] = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    commandAnswer = () => json(publicUpdateReceipt(summaryEnvelope(VOC_1)), 201);

    fireEvent.click(screen.getByRole('button', { name: /답변 공개/ }));

    // Panel switches to the summary view and shows the re-read notice when GET fails with 503.
    await waitFor(() => {
      expect(screen.queryByText('첫 번째 VOC 본문')).not.toBeInTheDocument();
      expect(screen.queryByTestId('editor-public-update')).not.toBeInTheDocument();
      expect(screen.getByText(REREAD_ERROR)).toBeInTheDocument();
    });

    // Operator lists drop the row; my list keeps it (same rule as detail summary).
    expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('inbox-list')).getByText('두 번째 VOC')).toBeInTheDocument();
    expect(within(screen.getByTestId('triage-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('my-list')).getByText('첫 번째 VOC')).toBeInTheDocument();

    // Cached conversations are cleared.
    expect(client.getQueryData(vocConversationQueryKey(VOC_1, 'public_update'))).toBeUndefined();

    // Draft was settled before summary replaced the panel: closing does not prompt dirty confirmation.
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/저장하지 않은/)).not.toBeInTheDocument();
  });

  it('(a) internal comment: summary answer with 503 re-read swaps to summary, strips operator lists, clears conversations, and settles draft', async () => {
    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitForListsAndOperatorDetail();

    client.setQueryData(vocConversationQueryKey(VOC_1, 'internal_comment'), {
      pages: [{ items: [entry(uid(2), 'internal_comment', '기존 내부 메모')], page: { has_more: false } }],
      pageParams: [''],
    });

    fireEvent.click(screen.getByRole('tab', { name: /내부 코멘트/ }));
    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-internal-comment');
    fireEvent.change(editor, { target: { value: '내부 메모 초안' } });

    detailAnswers[VOC_1] = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    commandAnswer = () => json(internalCommentReceipt(summaryEnvelope(VOC_1)), 201);

    fireEvent.click(screen.getByRole('button', { name: /내부 코멘트 추가/ }));

    await waitFor(() => {
      expect(screen.queryByText('첫 번째 VOC 본문')).not.toBeInTheDocument();
      expect(screen.queryByTestId('editor-internal-comment')).not.toBeInTheDocument();
      expect(screen.getByText(REREAD_ERROR)).toBeInTheDocument();
    });

    expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('triage-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('my-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
    expect(client.getQueryData(vocConversationQueryKey(VOC_1, 'internal_comment'))).toBeUndefined();
  });

  it('(a) reporter reply: narrower full answer with fewer entries and 503 re-read follows command answer, resets narrowed conversations, and settles draft', async () => {
    const initialTimeline = [
      entry(uid(3), 'reporter_reply', '제외된 이전 항목', '2026-07-22T01:10:00.000Z'),
      entry(uid(1), 'public_update', '유지되는 공개 안내', '2026-07-22T01:00:00.000Z'),
    ];
    detailAnswers[VOC_1] = () =>
      json(detailEnvelope(VOC_1, '첫 번째 VOC', { conversation_timeline: initialTimeline }));

    mount(<MyListAndReporterDetail vocId={VOC_1} />);
    await screen.findByText('유지되는 공개 안내');
    expect(screen.getByText('제외된 이전 항목')).toBeInTheDocument();
    await waitFor(() => {
      expect(within(screen.getByTestId('my-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
    });

    // Seed a cached conversation page that still holds the omitted entry.
    client.setQueryData(vocConversationQueryKey(VOC_1, 'public_update'), {
      pages: [{ items: initialTimeline, page: { has_more: false } }],
      pageParams: [''],
    });

    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-reporter-reply');
    fireEvent.change(editor, { target: { value: '신고자 답글 초안' } });

    const narrowedVoc = detailEnvelope(VOC_1, '첫 번째 VOC', {
      updated_at: '2026-07-22T02:00:00.000Z',
      conversation_timeline: [
        entry(uid(12), 'reporter_reply', '새 신고자 답글', '2026-07-22T02:00:00.000Z'),
        entry(uid(1), 'public_update', '유지되는 공개 안내', '2026-07-22T01:00:00.000Z'),
      ],
    });
    detailAnswers[VOC_1] = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    conversationAnswer = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    commandAnswer = () => json(reporterReplyReceipt(narrowedVoc), 201);

    fireEvent.click(screen.getByRole('button', { name: /답글 보내기/ }));

    await waitFor(() => {
      expect(screen.getByText('새 신고자 답글')).toBeInTheDocument();
      expect(screen.queryByText('제외된 이전 항목')).not.toBeInTheDocument();
      expect(screen.getByText(REREAD_ERROR)).toBeInTheDocument();
    });

    // Draft is settled.
    expect(screen.getByTestId<HTMLTextAreaElement>('editor-reporter-reply')).toHaveValue('');
    // Narrowed conversation cache was reset.
    expect(client.getQueryData(vocConversationQueryKey(VOC_1, 'public_update'))).toBeUndefined();
    // My list keeps the row (same rule as a full detail read).
    expect(within(screen.getByTestId('my-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
  });

  it('(b) public update: ordinary full answer with 503 re-read shows the new entry and re-read notice', async () => {
    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitForListsAndOperatorDetail();

    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-public-update');
    fireEvent.change(editor, { target: { value: '새 공개 답변' } });

    const updatedVoc = detailEnvelope(VOC_1, '첫 번째 VOC', {
      updated_at: '2026-07-22T02:00:00.000Z',
      conversation_timeline: [
        entry(uid(1), 'public_update', '기존 공개 안내', '2026-07-22T01:00:00.000Z'),
        entry(uid(10), 'public_update', '새 공개 답변', '2026-07-22T02:00:00.000Z'),
      ],
    });
    detailAnswers[VOC_1] = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    commandAnswer = () => json(publicUpdateReceipt(updatedVoc), 201);

    fireEvent.click(screen.getByRole('button', { name: /답변 공개/ }));

    await waitFor(() => {
      expect(screen.getByText('새 공개 답변')).toBeInTheDocument();
      expect(screen.getByText(REREAD_ERROR)).toBeInTheDocument();
    });
    expect(screen.getByTestId<HTMLTextAreaElement>('editor-public-update')).toHaveValue('');
  });

  it('(b) internal comment: ordinary full answer with 503 re-read shows the new entry and re-read notice', async () => {
    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitForListsAndOperatorDetail();

    fireEvent.click(screen.getByRole('tab', { name: /내부 코멘트/ }));
    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-internal-comment');
    fireEvent.change(editor, { target: { value: '새 내부 코멘트 본문' } });

    const updatedVoc = detailEnvelope(VOC_1, '첫 번째 VOC', {
      updated_at: '2026-07-22T02:00:00.000Z',
      conversation_timeline: [
        entry(uid(1), 'public_update', '기존 공개 안내', '2026-07-22T01:00:00.000Z'),
        entry(uid(2), 'internal_comment', '기존 내부 메모', '2026-07-22T01:05:00.000Z'),
        entry(uid(11), 'internal_comment', '새 내부 코멘트 본문', '2026-07-22T02:00:00.000Z'),
      ],
    });
    detailAnswers[VOC_1] = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    commandAnswer = () => json(internalCommentReceipt(updatedVoc), 201);

    fireEvent.click(screen.getByRole('button', { name: /내부 코멘트 추가/ }));

    await waitFor(() => {
      expect(screen.getByText('새 내부 코멘트 본문')).toBeInTheDocument();
      expect(screen.getByText(REREAD_ERROR)).toBeInTheDocument();
    });
    expect(screen.getByTestId<HTMLTextAreaElement>('editor-internal-comment')).toHaveValue('');
  });

  it('(b) reporter reply: ordinary full answer with 503 re-read shows the new entry and re-read notice', async () => {
    mount(<MyListAndReporterDetail vocId={VOC_1} />);
    await screen.findByText('기존 공개 안내');

    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-reporter-reply');
    fireEvent.change(editor, { target: { value: '신고자 새 답글 본문' } });

    const updatedVoc = detailEnvelope(VOC_1, '첫 번째 VOC', {
      updated_at: '2026-07-22T02:00:00.000Z',
      conversation_timeline: [
        entry(uid(12), 'reporter_reply', '신고자 새 답글 본문', '2026-07-22T02:00:00.000Z'),
        entry(uid(1), 'public_update', '기존 공개 안내', '2026-07-22T01:00:00.000Z'),
      ],
    });
    detailAnswers[VOC_1] = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    commandAnswer = () => json(reporterReplyReceipt(updatedVoc), 201);

    fireEvent.click(screen.getByRole('button', { name: /답글 보내기/ }));

    await waitFor(() => {
      expect(screen.getByText('신고자 새 답글 본문')).toBeInTheDocument();
      expect(screen.getByText(REREAD_ERROR)).toBeInTheDocument();
    });
    expect(screen.getByTestId<HTMLTextAreaElement>('editor-reporter-reply')).toHaveValue('');
  });

  it('(c) a newer detail answer that arrives while the command runs is not replaced by the command older answer', async () => {
    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitForListsAndOperatorDetail();

    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-public-update');
    fireEvent.change(editor, { target: { value: '늦게 온 답변' } });

    const pendingCommand = deferred<Response>();
    commandAnswer = () => pendingCommand.promise;

    fireEvent.click(screen.getByRole('button', { name: /답변 공개/ }));

    // A newer detail answer arrives while the command is still running.
    const newerVoc = detailEnvelope(VOC_1, '더 최신 상세 제목', {
      updated_at: '2026-07-22T03:00:00.000Z',
      description_rich_content: doc('더 최신 상세 본문'),
    });
    detailAnswers[VOC_1] = () => json(newerVoc);
    await act(async () => {
      await client.refetchQueries({ queryKey: vocDetailQueryKey(VOC_1), exact: true });
    });
    await screen.findByText('더 최신 상세 본문');

    // Follow-up re-read after the command fails with 503; command returns an older updated_at.
    detailAnswers[VOC_1] = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    const olderCommandVoc = detailEnvelope(VOC_1, '이전 명령 응답 제목', {
      updated_at: '2026-07-22T02:00:00.000Z',
      description_rich_content: doc('이전 명령 응답 본문'),
    });

    await act(async () => {
      pendingCommand.resolve(json(publicUpdateReceipt(olderCommandVoc), 201));
      await pendingCommand.promise;
    });

    await waitFor(() => {
      expect(screen.getByText(REREAD_ERROR)).toBeInTheDocument();
    });
    expect(screen.getByText('더 최신 상세 본문')).toBeInTheDocument();
    expect(screen.queryByText('이전 명령 응답 본문')).not.toBeInTheDocument();
  });

  it('(d) a detail read that started before the command and ends after it does not bring the earlier answer back', async () => {
    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitForListsAndOperatorDetail();

    // Start a slow detail read that will resolve with the earlier full answer.
    const slowDetailRead = deferred<Response>();
    detailAnswers[VOC_1] = () => slowDetailRead.promise;
    void client.refetchQueries({ queryKey: vocDetailQueryKey(VOC_1), exact: true });

    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-public-update');
    fireEvent.change(editor, { target: { value: '요약으로 바뀌는 답변' } });

    const pendingCommand = deferred<Response>();
    commandAnswer = () => pendingCommand.promise;
    fireEvent.click(screen.getByRole('button', { name: /답변 공개/ }));

    // Next detail read (the re-read after command) fails with 503.
    detailAnswers[VOC_1] = () => json({ code: 'internal.unexpected', message: 'down' }, 503);

    await act(async () => {
      pendingCommand.resolve(json(publicUpdateReceipt(summaryEnvelope(VOC_1)), 201));
      await pendingCommand.promise;
    });

    await waitFor(() => {
      expect(screen.queryByText('첫 번째 VOC 본문')).not.toBeInTheDocument();
    });

    // Now the earlier detail read finishes with the old full detail.
    await act(async () => {
      slowDetailRead.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC')));
      await slowDetailRead.promise;
      await new Promise((r) => setTimeout(r, 10));
    });

    // Earlier full detail must NOT come back.
    expect(screen.queryByText('첫 번째 VOC 본문')).not.toBeInTheDocument();
    const cached = client.getQueryData(vocDetailQueryKey(VOC_1)) as Record<string, unknown> | undefined;
    expect(cached).toBeDefined();
    expect('title' in (cached ?? {})).toBe(false);
  });

  it('(e) a detail that was refused while the command ran stays withdrawn', async () => {
    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitForListsAndOperatorDetail();

    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-public-update');
    fireEvent.change(editor, { target: { value: '거절 중 보낸 답변' } });

    const pendingCommand = deferred<Response>();
    commandAnswer = () => pendingCommand.promise;
    fireEvent.click(screen.getByRole('button', { name: /답변 공개/ }));

    // Detail read is refused with 403 while the command is in flight.
    detailAnswers[VOC_1] = () => json({ code: 'permission.denied', message: 'denied' }, 403);
    await act(async () => {
      await client.refetchQueries({ queryKey: vocDetailQueryKey(VOC_1), exact: true });
    });

    await waitFor(() => {
      expect(screen.queryByText('첫 번째 VOC 본문')).not.toBeInTheDocument();
      expect(client.getQueryData(vocDetailQueryKey(VOC_1))).toBeUndefined();
    });

    // Subsequent re-read fails transiently; command resolves with a full envelope.
    detailAnswers[VOC_1] = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    await act(async () => {
      pendingCommand.resolve(
        json(
          publicUpdateReceipt(
            detailEnvelope(VOC_1, '복구되면 안 되는 제목', {
              updated_at: '2026-07-22T02:00:00.000Z',
              description_rich_content: doc('복구되면 안 되는 본문'),
            }),
          ),
          201,
        ),
      );
      await pendingCommand.promise;
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(client.getQueryData(vocDetailQueryKey(VOC_1))).toBeUndefined();
    expect(screen.queryByText('복구되면 안 되는 본문')).not.toBeInTheDocument();
  });

  it('(e2) when the detail query is gone (cache cleared) while the command runs, no missing query is created', async () => {
    const view = mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitForListsAndOperatorDetail();

    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-public-update');
    fireEvent.change(editor, { target: { value: '세션 종료 중 보낸 답변' } });

    const pendingCommand = deferred<Response>();
    commandAnswer = () => pendingCommand.promise;
    fireEvent.click(screen.getByRole('button', { name: /답변 공개/ }));

    // Unmount and clear cache (session ended).
    view.unmount();
    client.clear();
    expect(client.getQueryCache().find({ queryKey: vocDetailQueryKey(VOC_1), exact: true })).toBeUndefined();

    await act(async () => {
      pendingCommand.resolve(json(publicUpdateReceipt(summaryEnvelope(VOC_1)), 201));
      await pendingCommand.promise;
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(client.getQueryCache().find({ queryKey: vocDetailQueryKey(VOC_1), exact: true })).toBeUndefined();
  });

  it('(f) when the composer is unmounted before the answer comes, the answer is still applied', async () => {
    const view = mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitForListsAndOperatorDetail();

    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-public-update');
    fireEvent.change(editor, { target: { value: '닫힌 뒤 도착한 답변' } });

    const pendingCommand = deferred<Response>();
    commandAnswer = () => pendingCommand.promise;
    fireEvent.click(screen.getByRole('button', { name: /답변 공개/ }));

    // Switch panel to VOC_2 so VOC_1's composer unmounts while ['voc', VOC_1] stays cached.
    view.rerender(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <ListsAndOperatorDetail vocId={VOC_2} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('두 번째 VOC 본문');

    listAnswer = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    detailAnswers[VOC_1] = () => json({ code: 'internal.unexpected', message: 'down' }, 503);
    await act(async () => {
      pendingCommand.resolve(json(publicUpdateReceipt(summaryEnvelope(VOC_1)), 201));
      await pendingCommand.promise;
    });

    // Cached detail for VOC_1 is updated to summary and operator lists drop VOC_1.
    await waitFor(() => {
      const cached = client.getQueryData(vocDetailQueryKey(VOC_1)) as Record<string, unknown> | undefined;
      expect(cached).toBeDefined();
      expect('title' in (cached ?? {})).toBe(false);
      expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
      expect(within(screen.getByTestId('triage-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
    });
  });
});
