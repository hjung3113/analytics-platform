import type { ConversationEntry, VocDetailEnvelope, VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
configure({ asyncUtilTimeout: 1500 });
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

import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { tanstackHost } from '../../../../test/host-adapters/lib/host/tanstack-host';
import { VocDetailPanel } from '../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { useVocList } from '../../hooks/useVocList';
import { useVocListPages } from '../../hooks/useVocListPages';
import { VocReadingPane } from '../public/VocReadingPane';

const VOC_1 = '11111111-1111-4111-8111-11111111111a';
const VOC_1_UPPER = VOC_1.toUpperCase();
const VOC_2 = '22222222-2222-4222-8222-22222222222b';
const ME = '44444444-4444-4444-8444-444444444444';
const MS = '33333333-3333-4333-8333-333333333333';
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
  timeline: ConversationEntry[] = [
    entry(uid(1), 'public_update', '공개 대화 항목'),
    entry(uid(2), 'internal_comment', '내부 대화 항목'),
  ],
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
    next_reporter_states: { allowed: ['resolved'], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: timeline,
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachments: [],
    attachment_count: 0,
  }) as unknown as VocDetailEnvelope;

const summaryEnvelope = (id: string): VocSummaryEnvelope => ({
  id,
  display_id: `VOC-${id.slice(0, 2)}`,
  primary_managed_system_id: MS,
  reporter_facing_status: 'received',
  created_at: '2026-07-20T00:00:00.000Z',
  permission_decisions: { _self: { state: 'summary_visible' } },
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

function abortableResponse(gate: ReturnType<typeof deferred<Response>>, signal?: AbortSignal | null): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', onAbort, { once: true });
    gate.promise.then(
      (res) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(res);
      },
      (err) => {
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

let client: QueryClient;
let detailAnswer: Responder;
let conversationAnswer: Responder;
let publicUpdatePostAnswer: Responder;
let publicVocAnswer: Responder;
let detailRequests: number;
let conversationRequests: number;
let publicUpdatePostCount: number;

function mount(element: React.ReactElement) {
  return render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={HOST}>{element}</HostSeamProvider>
    </QueryClientProvider>,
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
      <div data-testid="detail-pane">
        <VocDetailPanel vocId={vocId} onClose={onClose} />
      </div>
    </div>
  );
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 10 } } });
  detailRequests = 0;
  conversationRequests = 0;
  publicUpdatePostCount = 0;

  const twoRows = () =>
    json({
      items: [listItem(VOC_1, '첫 번째 VOC'), listItem(VOC_2, '두 번째 VOC')],
      page: { has_more: false },
    });

  detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC'));
  conversationAnswer = (path) =>
    path.includes('kind=internal_comment')
      ? json({ items: [entry(uid(2), 'internal_comment', '내부 대화 항목')], page: { has_more: false } })
      : json({ items: [entry(uid(1), 'public_update', '공개 대화 항목')], page: { has_more: false } });
  publicUpdatePostAnswer = () =>
    json(
      {
        public_update: {
          id: uid(10),
          voc_id: VOC_1,
          body_rich_content: doc('새 답변'),
          reporter_facing_status_before: 'reviewing',
          reporter_facing_status_after: 'reviewing',
          skip_public_update: false,
          skip_reason: null,
          created_at: '2026-07-22T02:00:00.000Z',
        },
        voc: detailEnvelope(VOC_1, '첫 번째 VOC'),
      },
      201,
    );
  publicVocAnswer = () =>
    json({
      id: VOC_1,
      display_id: 'VOC-11',
      title: '첫 번째 VOC',
      reporter_facing_status: 'reviewing',
      created_at: '2026-07-20T00:00:00.000Z',
      updated_at: '2026-07-22T00:00:00.000Z',
      description_rich_content: doc('첫 번째 VOC 본문'),
      entries: [],
      attachments: [],
      managed_system: { id: MS, name: '시스템A' },
      mine: false,
    });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const lowerPath = path.toLowerCase();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (path === '/me') return json(SESSION);
      if (path === '/actors?workspace=current') return json({ actors: [] });
      if (path === '/analytics-areas') return json({ items: [] });
      if (path.startsWith('/me/permissions/check')) return json({ state: 'approved', decision: { allow: true } });
      if (lowerPath.startsWith(`/vocs/${VOC_1}/public-update-candidates`)) return json({ items: [] });
      if (lowerPath.startsWith(`/vocs/${VOC_1}/conversation`)) {
        conversationRequests += 1;
        return conversationAnswer(path, init);
      }
      if (lowerPath === `/vocs/${VOC_1}/public-updates` && method === 'POST') {
        publicUpdatePostCount += 1;
        return publicUpdatePostAnswer(path, init);
      }
      if (lowerPath === `/vocs/public/${VOC_1}`) {
        return publicVocAnswer(path, init);
      }
      if (lowerPath === `/vocs/${VOC_1}` && method === 'GET') {
        detailRequests += 1;
        return detailAnswer(path, init);
      }
      if (path.startsWith('/vocs?')) return twoRows();
      if (path === '/nav/counts') return json({});
      return json({ code: 'internal.unexpected', message: 'unhandled' }, 500);
    }),
  );
});

afterEach(() => {
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  client.clear();
});

const detailPane = () => within(screen.getByTestId('detail-pane'));

async function openAndWaitReady(vocId = VOC_1) {
  const result = mount(<ListsAndOperatorDetail vocId={vocId} />);
  await waitFor(() => {
    expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();
    expect(detailPane().getByText('공개 대화 항목')).toBeInTheDocument();
  });
  return result;
}

describe('VOC conversation refusal and detail withdrawal (#4845)', () => {
  it('strips both tabs including detail inline entries, shows skeleton without failure line, and keeps heading and typed text', async () => {
    await openAndWaitReady();

    // Type draft text in public update composer
    const editor = screen.getByTestId('editor-public-update') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: '작성 중인 답변' } });
    expect(editor.value).toBe('작성 중인 답변');

    // Hold the deciding detail re-read
    const decidingDetail = deferred<Response>();
    detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    // Public tab entries gone at once, skeleton shown, no failure line, heading and draft stay
    await waitFor(() => {
      expect(screen.queryByText('공개 대화 항목')).not.toBeInTheDocument();
      expect(screen.getByLabelText('대화 불러오는 중')).toBeInTheDocument();
    });
    expect(screen.queryByText('아직 대화가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText('대화를 불러오지 못했습니다.')).not.toBeInTheDocument();
    expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();
    expect((screen.getByTestId('editor-public-update') as HTMLTextAreaElement).value).toBe('작성 중인 답변');

    // Detail cache itself has stripped conversation_timeline
    const cachedDetail = client.getQueryData<VocDetailEnvelope>(['voc', VOC_1]);
    expect(cachedDetail?.conversation_timeline).toEqual([]);
    expect(cachedDetail?.conversation_page.has_more).toBe(false);

    // Switching to internal tab also shows no refused inline entries
    fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
    fireEvent.click(screen.getByRole('tab', { name: '내부' }));
    expect(screen.queryByText('내부 대화 항목')).not.toBeInTheDocument();

    // Settle pending read to clean up
    decidingDetail.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));
    await waitFor(() => expect(detailRequests).toBeGreaterThanOrEqual(2));
  });

  it('keeps draft and focus and asks conversation again when detail answers readable within 5 s', async () => {
    await openAndWaitReady();

    const editor = screen.getByTestId('editor-public-update') as HTMLTextAreaElement;
    editor.focus();
    fireEvent.change(editor, { target: { value: '유지할 답변' } });
    expect(document.activeElement).toBe(editor);

    const decidingDetail = deferred<Response>();
    detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    await waitFor(() => {
      expect(screen.getByLabelText('대화 불러오는 중')).toBeInTheDocument();
    });

    // Now conversation will return updated entries once asked again
    conversationAnswer = () =>
      json({ items: [entry(uid(3), 'public_update', '다시 읽은 공개 대화')], page: { has_more: false } });
    decidingDetail.resolve(
      json(detailEnvelope(VOC_1, '첫 번째 VOC', [entry(uid(3), 'public_update', '다시 읽은 공개 대화')])),
    );

    await waitFor(() => {
      expect(screen.getByText('다시 읽은 공개 대화')).toBeInTheDocument();
    });
    expect((screen.getByTestId('editor-public-update') as HTMLTextAreaElement).value).toBe('유지할 답변');
    expect(document.activeElement).toBe(editor);
  });

  it.each([
    ['first refusal', false],
    ['repeated refusal (R2)', true],
  ] as const)('ignores a late older detail answer while running (%s)', async (_label, repeated) => {
    await openAndWaitReady();

    if (repeated) {
      // Complete one refusal -> readable detail cycle so state is 'asked' (hold re-asked conversation)
      const reAskedConv = deferred<Response>();
      let convStep = 0;
      conversationAnswer = () => {
        convStep += 1;
        return convStep === 1
          ? json({ code: 'permission.denied', message: 'denied' }, 403)
          : reAskedConv.promise;
      };
      detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC', []));
      await act(async () => {
        await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
      });
      await waitFor(() => expect(convStep).toBe(2));
      // Now state is 'asked'; start an older detail read that stays in flight
      const oldDetail = deferred<Response>();
      detailAnswer = () => oldDetail.promise;
      void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
      await waitFor(() => expect(detailRequests).toBe(3));

      // Re-asked conversation is refused (R2) while oldDetail is running
      await act(async () => {
        reAskedConv.resolve(json({ code: 'permission.denied', message: 'denied' }, 403));
        await Promise.resolve();
      });

      // Late answer from oldDetail arrives with old title and entries
      await act(async () => {
        oldDetail.resolve(
          json(detailEnvelope(VOC_1, '오래된 제목', [entry(uid(4), 'public_update', '오래된 대화')])),
        );
        await Promise.resolve();
      });

      expect(screen.queryByText('오래된 제목')).not.toBeInTheDocument();
      expect(screen.queryByText('오래된 대화')).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByText('데이터를 불러오지 못했습니다.')).toBeInTheDocument());
      return;
    }

    const oldDetail = deferred<Response>();
    const newDetail = deferred<Response>();
    let callIdx = 0;
    detailAnswer = () => {
      callIdx += 1;
      // Do NOT abort on signal so we simulate a late response from an older request
      return callIdx === 1 ? oldDetail.promise : newDetail.promise;
    };

    // Start an older detail read
    void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    await waitFor(() => expect(callIdx).toBe(1));

    // Conversation refused while oldDetail is running
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    // Late answer from oldDetail arrives with old title and entries
    await act(async () => {
      oldDetail.resolve(
        json(detailEnvelope(VOC_1, '오래된 제목', [entry(uid(4), 'public_update', '오래된 대화')])),
      );
      await Promise.resolve();
    });

    expect(screen.queryByText('오래된 제목')).not.toBeInTheDocument();
    expect(screen.queryByText('오래된 대화')).not.toBeInTheDocument();

    conversationAnswer = () => json({ items: [], page: { has_more: false } });
    newDetail.resolve(json(detailEnvelope(VOC_1, '최신 제목', [])));
    await waitFor(() => expect(detailPane().getByRole('heading', { name: '최신 제목' })).toBeInTheDocument());
  });

  it('ignores a late older detail answer that was paused offline or waiting for retry', async () => {
    await openAndWaitReady();

    // Case A: older detail read waiting for its retry timer (first attempt 500, retry delay 500ms)
    client.setDefaultOptions({ queries: { retryDelay: 500 } });
    let detailCall = 0;
    const decidingGate = deferred<Response>();
    detailAnswer = () => {
      detailCall += 1;
      if (detailCall === 1) return json({ code: 'internal.err', message: 'boom' }, 500);
      return decidingGate.promise;
    };

    void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    await waitFor(() => expect(detailCall).toBe(1));

    // Conversation refused while older read is waiting for its retry timer
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    // The deciding read started as call #2; older retry was cancelled
    await waitFor(() => expect(detailCall).toBe(2));

    conversationAnswer = () => json({ items: [], page: { has_more: false } });
    decidingGate.resolve(json(detailEnvelope(VOC_1, '새 결정 제목', [])));
    await waitFor(() => expect(detailPane().getByRole('heading', { name: '새 결정 제목' })).toBeInTheDocument());
    expect(detailCall).toBe(2);

    // Case B: older detail read paused offline
    onlineManager.setOnline(false);
    const pausedCallsBefore = detailRequests;
    void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });

    const afterReconnectGate = deferred<Response>();
    detailAnswer = () => afterReconnectGate.promise;
    // Simulate conversation refusal arriving while client is offline (start online -> flip offline on response)
    onlineManager.setOnline(true);
    conversationAnswer = () => {
      onlineManager.setOnline(false);
      return json({ code: 'permission.denied', message: 'denied' }, 403);
    };
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    onlineManager.setOnline(true);
    await waitFor(() => expect(detailRequests).toBeGreaterThan(pausedCallsBefore));
    conversationAnswer = () => json({ items: [], page: { has_more: false } });
    afterReconnectGate.resolve(json(detailEnvelope(VOC_1, '재연결 후 제목', [])));
    await waitFor(() => expect(detailPane().getByRole('heading', { name: '재연결 후 제목' })).toBeInTheDocument());
  });

  it('lets an own write in the interval replace the deciding read and decide', async () => {
    await openAndWaitReady();

    const firstDeciding = deferred<Response>();
    const afterWriteDetail = deferred<Response>();
    let n = 0;
    detailAnswer = (_p, init) => {
      n += 1;
      return abortableResponse(n === 1 ? firstDeciding : afterWriteDetail, init?.signal);
    };
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    const editor = screen.getByTestId('editor-public-update') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: '내 답변' } });

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });
    await waitFor(() => expect(n).toBe(1));

    // Own write succeeds in the interval and invalidates ['voc', VOC_1]
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(n).toBe(2));

    // Newer read answers -> decides!
    conversationAnswer = () =>
      json({ items: [entry(uid(6), 'public_update', '게시 후 대화')], page: { has_more: false } });
    afterWriteDetail.resolve(
      json(detailEnvelope(VOC_1, '게시 후 제목', [entry(uid(6), 'public_update', '게시 후 대화')])),
    );

    await waitFor(() => {
      expect(detailPane().getByRole('heading', { name: '게시 후 제목' })).toBeInTheDocument();
      expect(screen.getByText('게시 후 대화')).toBeInTheDocument();
    });
  });

  it.each([
    ['403', 403, 'permission.denied', '데이터를 불러오지 못했습니다.'],
    ['404', 404, 'not_found.record', 'VOC를 찾을 수 없습니다.'],
  ] as const)('clears body and removes row from lists when deciding detail answers %s', async (_label, status, code, expectedCopy) => {
    await openAndWaitReady();

    detailAnswer = () => json({ code, message: 'nope' }, status);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    await waitFor(() => {
      expect(screen.getByText(expectedCopy)).toBeInTheDocument();
    });
    expect(screen.queryByText('첫 번째 VOC 본문')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('triage-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('my-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
  });

  it('replaces body with summary and removes row from operator lists only when deciding detail answers summary', async () => {
    await openAndWaitReady();

    detailAnswer = () => json(summaryEnvelope(VOC_1));
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    await waitFor(() => {
      expect(screen.queryByText('첫 번째 VOC 본문')).not.toBeInTheDocument();
      expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
      expect(within(screen.getByTestId('triage-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
    });
    // My list is untouched on summary
    expect(within(screen.getByTestId('my-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
  });

  it('shows failure view with 다시 시도 and no old content when deciding detail fails after retry', async () => {
    await openAndWaitReady();

    detailAnswer = () => json({ code: 'internal.err', message: 'boom' }, 500);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    await waitFor(() => {
      expect(screen.getByText('데이터를 불러오지 못했습니다.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    });
    expect(screen.queryByText('첫 번째 VOC 본문')).not.toBeInTheDocument();
    expect(client.getQueryData(['voc', VOC_1])).toBeUndefined();
  });

  it('drops body at the 5 s limit and accepts a later answer (including after an earlier failed re-read)', async () => {
    await openAndWaitReady();

    // First cause an earlier transient detail failure (so detail has status='error' with data)
    detailAnswer = () => json({ code: 'internal.err', message: 'transient' }, 500);
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await waitFor(() => {
      expect(client.getQueryState(['voc', VOC_1])?.status).toBe('error');
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    const hungDetail = deferred<Response>();
    detailAnswer = (_p, init) => abortableResponse(hungDetail, init?.signal);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    // Before 5 s: body still present, skeleton in conversation
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_900);
    });
    expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();

    // At 5 s: body gone, loading state (NOT failed!)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(detailPane().queryByRole('heading', { name: '첫 번째 VOC' })).not.toBeInTheDocument();
    expect(screen.queryByText('데이터를 불러오지 못했습니다.')).not.toBeInTheDocument();
    expect(screen.getByLabelText('VOC 상세 불러오는 중')).toBeInTheDocument();

    // Later answer still commits and asks conversation again
    vi.useRealTimers();
    conversationAnswer = () =>
      json({ items: [entry(uid(7), 'public_update', '늦게 도착한 대화')], page: { has_more: false } });
    await act(async () => {
      hungDetail.resolve(
        json(detailEnvelope(VOC_1, '늦게 도착한 제목', [entry(uid(7), 'public_update', '늦게 도착한 대화')])),
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(detailPane().getByRole('heading', { name: '늦게 도착한 제목' })).toBeInTheDocument();
      expect(screen.getByText('늦게 도착한 대화')).toBeInTheDocument();
    });
  });

  it('handles offline and reconnect before and after the 5 s limit', async () => {
    await openAndWaitReady();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    detailAnswer = () => json(detailEnvelope(VOC_1, '재연결 1차 제목', []));
    conversationAnswer = () => {
      onlineManager.setOnline(false);
      return json({ code: 'permission.denied', message: 'denied' }, 403);
    };

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    // Reconnect before 5 s: body never left
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();

    vi.useRealTimers();
    conversationAnswer = () => json({ items: [entry(uid(8), 'public_update', '재연결 1차 대화')], page: { has_more: false } });
    await act(async () => {
      onlineManager.setOnline(true);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(detailPane().getByRole('heading', { name: '재연결 1차 제목' })).toBeInTheDocument();
      expect(screen.getByText('재연결 1차 대화')).toBeInTheDocument();
    });

    // Now offline across the 5 s limit
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    detailAnswer = () => json(detailEnvelope(VOC_1, '재연결 2차 제목', []));
    conversationAnswer = () => {
      onlineManager.setOnline(false);
      return json({ code: 'permission.denied', message: 'denied' }, 403);
    };

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_050);
    });
    expect(detailPane().queryByRole('heading', { name: '재연결 1차 제목' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('VOC 상세 불러오는 중')).toBeInTheDocument();

    vi.useRealTimers();
    conversationAnswer = () => json({ items: [entry(uid(9), 'public_update', '재연결 2차 대화')], page: { has_more: false } });
    await act(async () => {
      onlineManager.setOnline(true);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(detailPane().getByRole('heading', { name: '재연결 2차 제목' })).toBeInTheDocument();
      expect(screen.getByText('재연결 2차 대화')).toBeInTheDocument();
    });
  });

  it.each([
    ['before limit', 1_000],
    ['after limit', 5_100],
  ] as const)('never shows the old body on close and reopen while deciding (%s)', async (_label, elapsedMs) => {
    const { rerender } = await openAndWaitReady();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    const firstDeciding = deferred<Response>();
    const reopenDetail = deferred<Response>();
    let n = 0;
    detailAnswer = (_p, init) => {
      n += 1;
      return abortableResponse(n === 1 ? firstDeciding : reopenDetail, init?.signal);
    };
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(elapsedMs);
    });

    // Close detail panel
    rerender(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <div>closed</div>
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    // Reopen detail panel
    rerender(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <ListsAndOperatorDetail vocId={VOC_1} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    // Old body must NOT appear while reopenDetail is still pending
    expect(detailPane().queryByRole('heading', { name: '첫 번째 VOC' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('VOC 상세 불러오는 중')).toBeInTheDocument();

    vi.useRealTimers();
    reopenDetail.resolve(json(detailEnvelope(VOC_1, '다시 연 제목', [])));
    await waitFor(() => expect(detailPane().getByRole('heading', { name: '다시 연 제목' })).toBeInTheDocument());
  });

  it('drops the body when deciding detail answers 401', async () => {
    await openAndWaitReady();

    detailAnswer = () => json({ code: 'auth.unauthenticated', message: 'unauth' }, 401);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    await waitFor(() => {
      expect(screen.queryByText('첫 번째 VOC 본문')).not.toBeInTheDocument();
      expect(client.getQueryData(['voc', VOC_1])).toBeUndefined();
    });
  });

  it('drops the body and asks once when deciding detail is cancelled with nothing running', async () => {
    await openAndWaitReady();

    const firstDeciding = deferred<Response>();
    const afterCancel = deferred<Response>();
    let n = 0;
    detailAnswer = (_p, init) => {
      n += 1;
      return abortableResponse(n === 1 ? firstDeciding : afterCancel, init?.signal);
    };
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });
    await waitFor(() => expect(n).toBe(1));

    // Another caller cancels the deciding detail read without starting a replacement
    await act(async () => {
      await client.cancelQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    // Body must be dropped (loading) and a replacement read asked once
    await waitFor(() => {
      expect(detailPane().queryByRole('heading', { name: '첫 번째 VOC' })).not.toBeInTheDocument();
      expect(screen.getByLabelText('VOC 상세 불러오는 중')).toBeInTheDocument();
      expect(n).toBe(2);
    });

    conversationAnswer = () => json({ items: [], page: { has_more: false } });
    afterCancel.resolve(json(detailEnvelope(VOC_1, '취소 후 재조회 제목', [])));
    await waitFor(() => expect(detailPane().getByRole('heading', { name: '취소 후 재조회 제목' })).toBeInTheDocument());
  });

  it('marks detail unavailable with fixed requests on repeated refusal after readable detail, but not while deciding', async () => {
    await openAndWaitReady();

    // Refused while deciding -> NOT unavailable yet
    const decidingDetail = deferred<Response>();
    detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });
    expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();

    // Second conversation refusal while still deciding
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });
    // Still deciding: body stays, not unavailable yet
    expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();
    expect(screen.queryByText('데이터를 불러오지 못했습니다.')).not.toBeInTheDocument();

    // Now deciding detail resolves as readable -> asks conversation again -> conversation is refused again (R2)!
    const detailBefore = detailRequests;
    const convBefore = conversationRequests;
    decidingDetail.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));

    await waitFor(() => {
      expect(screen.getByText('데이터를 불러오지 못했습니다.')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
    // Bounded requests (no infinite loop): 0 additional detail requests, 1 conversation re-ask
    expect(detailRequests).toBe(detailBefore);
    expect(conversationRequests).toBe(convBefore + 1);
  });

  it('canonicalizes upper-case VOC id across detail, conversation, public keys and own writes (R4)', async () => {
    await openAndWaitReady(VOC_1_UPPER);

    // Detail and conversation are stored under canonical lowercase keys
    expect(client.getQueryData(['voc', VOC_1])).toBeDefined();
    expect(client.getQueryData(['voc', VOC_1_UPPER])).toBeUndefined();

    // Public reading pane with uppercase id shares canonical ['voc-public', lowercase]
    const pub = mount(<VocReadingPane vocId={VOC_1_UPPER} />);
    await waitFor(() => {
      expect(client.getQueryData(['voc-public', VOC_1])).toBeDefined();
    });
    expect(client.getQueryData(['voc-public', VOC_1_UPPER])).toBeUndefined();
    pub.unmount();

    // Conversation refusal with uppercase id still strips and re-reads the same canonical detail
    const deciding = deferred<Response>();
    detailAnswer = (_p, init) => abortableResponse(deciding, init?.signal);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    const stripped = client.getQueryData<VocDetailEnvelope>(['voc', VOC_1]);
    expect(stripped?.conversation_timeline).toEqual([]);
    conversationAnswer = () => json({ items: [], page: { has_more: false } });
    deciding.resolve(json(detailEnvelope(VOC_1, '대문자 ID 갱신', [])));
    await waitFor(() => expect(detailPane().getByRole('heading', { name: '대문자 ID 갱신' })).toBeInTheDocument());
  });

  it('guard C10: a send running across a conversation refusal sends one POST and clears sent text on success', async () => {
    await openAndWaitReady();

    const postGate = deferred<Response>();
    publicUpdatePostAnswer = () => postGate.promise;

    const editor = screen.getByTestId('editor-public-update') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: '전송 중 답변' } });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(publicUpdatePostCount).toBe(1));

    // Conversation refused while POST is in flight
    const decidingDetail = deferred<Response>();
    detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    // POST still pending -> button busy, only 1 POST
    expect(publicUpdatePostCount).toBe(1);

    // POST succeeds -> clears sent text
    postGate.resolve(
      json(
        {
          public_update: {
            id: uid(11),
            voc_id: VOC_1,
            body_rich_content: doc('전송 중 답변'),
            reporter_facing_status_before: 'reviewing',
            reporter_facing_status_after: 'reviewing',
            skip_public_update: false,
            skip_reason: null,
            created_at: '2026-07-22T02:00:00.000Z',
          },
          voc: detailEnvelope(VOC_1, '첫 번째 VOC'),
        },
        201,
      ),
    );
    await waitFor(() => {
      expect((screen.getByTestId('editor-public-update') as HTMLTextAreaElement).value).toBe('');
    });
    expect(publicUpdatePostCount).toBe(1);
    decidingDetail.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));
  });

  it('guard C11: closing after the body leaves on refusal shows no stale dirty prompt', async () => {
    const onClose = vi.fn();
    mount(<ListsAndOperatorDetail vocId={VOC_1} onClose={onClose} />);
    await waitFor(() => {
      expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();
      expect(screen.getByText('공개 대화 항목')).toBeInTheDocument();
    });

    const editor = screen.getByTestId('editor-public-update') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: '미저장 초안' } });

    // Refusal -> deciding detail answers 404 -> body leaves
    detailAnswer = () => json({ code: 'not_found.record', message: 'gone' }, 404);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    await waitFor(() => {
      expect(screen.getByText('VOC를 찾을 수 없습니다.')).toBeInTheDocument();
    });

    // Closing panel calls onClose directly with no dirty confirmation dialog
    const closeBtn = screen.getByRole('button', { name: /닫기|선택 해제/ });
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
