import type { ConversationEntry, VocDetailEnvelope, VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import { type QueryClient, QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query';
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

import { createFeatureQueryClient, shouldRetryQuery } from '../../../../lib/query/query-client';
import { vocDetailQueryOptions } from '../../../../lib/cross-system/useVocDetail';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { tanstackHost } from '../../../../test/host-adapters/lib/host/tanstack-host';
import { VocDetailPanel } from '../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { useVocConversation } from '../../hooks/useVocConversation';
import * as withdrawVocRecordModule from '../../hooks/withdrawVocRecord';
import { useTriagePages } from '../../hooks/useTriagePages';
import { useVocListPages } from '../../hooks/useVocListPages';
import { VocReadingPane } from '../public/VocReadingPane';
import { ReporterVocDetail } from '../reporter/ReporterVocDetail';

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
  const triage = useTriagePages({ view: 'triage' });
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
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retry: shouldRetryQuery, retryDelay: 10 } });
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
      if (lowerPath === `/vocs/${VOC_2}` && method === 'GET') {
        return detailAnswer(path, init);
      }
      if (lowerPath.startsWith(`/vocs/${VOC_2}/conversation`)) {
        return json({ items: [], page: { has_more: false } });
      }
      if (lowerPath.startsWith(`/vocs/${VOC_2}/public-update-candidates`)) {
        return json({ items: [] });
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
      expect(screen.getByRole('status')).toHaveTextContent('대화 불러오는 중');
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

  it('T12: keeps draft and focus and asks conversation again for an entry only in the conversation response', async () => {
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
      expect(screen.getByRole('status')).toHaveTextContent('대화 불러오는 중');
    });

    const convBeforeRecovery = conversationRequests;
    // Entry exists ONLY in the conversation response (detail has empty inline timeline)
    conversationAnswer = () =>
      json({ items: [entry(uid(3), 'public_update', '대화 응답 전용 항목')], page: { has_more: false } });
    decidingDetail.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));

    await waitFor(() => {
      expect(screen.getByText('대화 응답 전용 항목')).toBeInTheDocument();
    });
    expect(conversationRequests).toBe(convBeforeRecovery + 1);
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

  it.each(['full', 'summary'] as const)(
    'drops body at the 5 s limit and accepts a later %s answer (including after an earlier failed re-read)',
    async (lateKind) => {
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

      // Later answer still commits; full asks conversation once, summary asks none
      vi.useRealTimers();
      const convBeforeLate = conversationRequests;
      conversationAnswer = () =>
        json({ items: [entry(uid(7), 'public_update', '늦게 도착한 대화')], page: { has_more: false } });
      await act(async () => {
        hungDetail.resolve(
          lateKind === 'full'
            ? json(detailEnvelope(VOC_1, '늦게 도착한 제목', [entry(uid(7), 'public_update', '늦게 도착한 대화')]))
            : json(summaryEnvelope(VOC_1)),
        );
        await Promise.resolve();
      });

      if (lateKind === 'full') {
        await waitFor(() => {
          expect(detailPane().getByRole('heading', { name: '늦게 도착한 제목' })).toBeInTheDocument();
          expect(screen.getByText('늦게 도착한 대화')).toBeInTheDocument();
        });
        expect(conversationRequests).toBe(convBeforeLate + 1);
      } else {
        await waitFor(() => {
          expect(screen.queryByLabelText('VOC 상세 불러오는 중')).not.toBeInTheDocument();
          expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
        });
        expect(detailPane().queryByRole('heading', { name: '첫 번째 VOC' })).not.toBeInTheDocument();
        expect(conversationRequests).toBe(convBeforeLate);
      }
    },
  );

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

  it.each(['cancel', 'reset'] as const)(
    'T8: deciding detail %s with nothing running asks once more, keeps the hold, and keeps the original 5 s limit',
    async (kind) => {
      await openAndWaitReady();

      vi.useFakeTimers();
      const firstDeciding = deferred<Response>();
      const afterInterruption = deferred<Response>();
      let n = 0;
      detailAnswer = (_p, init) => {
        n += 1;
        return abortableResponse(n === 1 ? firstDeciding : afterInterruption, init?.signal);
      };
      conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

      await act(async () => {
        void client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(n).toBe(1);

      // Advance 3 s into the original 5 s decision window
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });
      expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();

      const convBeforeInterrupt = conversationRequests;
      await act(async () => {
        if (kind === 'cancel') {
          await client.cancelQueries({ queryKey: ['voc', VOC_1], exact: true });
        } else {
          client.getQueryCache().find({ queryKey: ['voc', VOC_1], exact: true })?.reset();
        }
        await vi.advanceTimersByTimeAsync(1);
      });

      // Asked once more, still held (no conversation GET on focus)
      expect(n).toBe(2);
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(conversationRequests).toBe(convBeforeInterrupt);

      // Original 5 s limit fires 2 s later (not reset to a fresh 5 s)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100);
      });
      expect(detailPane().queryByRole('heading', { name: '첫 번째 VOC' })).not.toBeInTheDocument();

      conversationAnswer = () => json({ items: [], page: { has_more: false } });
      await act(async () => {
        afterInterruption.resolve(json(detailEnvelope(VOC_1, '중단 후 재조회 제목', [])));
        await vi.advanceTimersByTimeAsync(20);
      });
      expect(detailPane().getByRole('heading', { name: '중단 후 재조회 제목' })).toBeInTheDocument();
    },
  );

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

  it('regression: closing after the body leaves on conversation-triggered refusal shows no stale dirty prompt', async () => {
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

  it('guard G11: closing after the detail own re-read answers 404 calls onClose once with no prompt', async () => {
    const onClose = vi.fn();
    mount(<ListsAndOperatorDetail vocId={VOC_1} onClose={onClose} />);
    await waitFor(() => {
      expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();
    });

    const editor = screen.getByTestId('editor-public-update') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: '미저장 초안' } });

    detailAnswer = () => json({ code: 'not_found.record', message: 'gone' }, 404);
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => {
      expect(screen.getByText('VOC를 찾을 수 없습니다.')).toBeInTheDocument();
    });

    const closeBtn = screen.getByRole('button', { name: /닫기|선택 해제/ });
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it.each(['focus', 'reconnect', 'terminal-refusal'] as const)(
    'T1: retired detail retry firing in a hidden tab does not block a later %s re-read (C1)',
    async (trigger) => {
      client.setDefaultOptions({ queries: { retry: shouldRetryQuery, retryDelay: 200 } });
      await openAndWaitReady();

      vi.useFakeTimers();
      // 1. Background detail re-read gets 503 and enters 200 ms retry wait
      let detailCalls = 0;
      detailAnswer = () => {
        detailCalls += 1;
        if (detailCalls === 1) return json({ code: 'service.unavailable', message: 'busy' }, 503);
        return json(detailEnvelope(VOC_1, '복구된 VOC', []));
      };
      await act(async () => {
        void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(detailCalls).toBe(1);

      // 2. While detail is in retry wait, conversation gets 404 -> cancels old retryer and starts deciding read
      const decidingDetail = deferred<Response>();
      detailAnswer = () => decidingDetail.promise;
      conversationAnswer = () => json({ code: 'not_found.record', message: 'gone' }, 404);
      await act(async () => {
        void client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
        await vi.advanceTimersByTimeAsync(10);
      });

      if (trigger === 'terminal-refusal') {
        // Re-ask also gets 404 -> detail settled refused without data
        await act(async () => {
          decidingDetail.resolve(json(detailEnvelope(VOC_1, '복구된 VOC', [])));
          await vi.advanceTimersByTimeAsync(20);
        });
        expect(screen.getByText('VOC를 찾을 수 없습니다.')).toBeInTheDocument();
      } else {
        // Detail recovered in full and conversation succeeded
        conversationAnswer = () => json({ items: [], page: { has_more: false } });
        await act(async () => {
          decidingDetail.resolve(json(detailEnvelope(VOC_1, '복구된 VOC', [])));
          await vi.advanceTimersByTimeAsync(20);
        });
        expect(detailPane().getByRole('heading', { name: '복구된 VOC' })).toBeInTheDocument();
      }
      detailAnswer = () => json(detailEnvelope(VOC_1, '재조회 VOC', []));

      // 3. Hide tab and advance past the old 200 ms retry delay + 30 s staleTime
      await act(async () => {
        focusManager.setFocused(false);
        await vi.advanceTimersByTimeAsync(31_000);
      });

      const detailBefore = detailRequests;
      if (trigger === 'reconnect') {
        await act(async () => {
          onlineManager.setOnline(false);
          onlineManager.setOnline(true);
          await vi.advanceTimersByTimeAsync(10);
        });
      } else {
        await act(async () => {
          focusManager.setFocused(true);
          await vi.advanceTimersByTimeAsync(10);
        });
      }

      expect(detailRequests).toBeGreaterThan(detailBefore);
    },
  );

  it('T1 companion: genuine offline pause is kept and resumes by itself when the connection returns', async () => {
    await openAndWaitReady();

    onlineManager.setOnline(false);
    const detailBefore = detailRequests;
    detailAnswer = () => json(detailEnvelope(VOC_1, '오프라인 복구 제목', []));

    await act(async () => {
      void client.invalidateQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    const query = client.getQueryCache().find({ queryKey: ['voc', VOC_1], exact: true });
    expect(query?.state.fetchStatus).toBe('paused');
    expect(detailRequests).toBe(detailBefore);

    await act(async () => {
      onlineManager.setOnline(true);
    });

    await waitFor(() => expect(detailPane().getByRole('heading', { name: '오프라인 복구 제목' })).toBeInTheDocument());
    expect(detailRequests).toBe(detailBefore + 1);
  });

  it('T6: re-ask getting 503 then 404 on its retry settles detail unavailable with fixed counts', async () => {
    await openAndWaitReady();

    const decidingDetail = deferred<Response>();
    let phase: 'first' | 'reask-503' | 'reask-404' = 'first';
    detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
    conversationAnswer = () => {
      if (phase === 'first') return json({ code: 'permission.denied', message: 'denied' }, 403);
      if (phase === 'reask-503') {
        phase = 'reask-404';
        return json({ code: 'service.unavailable', message: 'busy' }, 503);
      }
      return json({ code: 'not_found.record', message: 'gone' }, 404);
    };

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    const detailBefore = detailRequests;
    const convBefore = conversationRequests;
    phase = 'reask-503';
    decidingDetail.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));

    await waitFor(() => {
      expect(screen.getByText('VOC를 찾을 수 없습니다.')).toBeInTheDocument();
    });
    expect(detailRequests).toBe(detailBefore);
    expect(conversationRequests).toBe(convBefore + 2);
  });

  it.each(['close-last-observer', 'remove-query', 'client-clear'] as const)(
    'T10: %s during deciding writes nothing when a late 200 detail answer arrives',
    async (ownerEnd) => {
      const view = await openAndWaitReady();

      const decidingDetail = deferred<Response>();
      detailAnswer = () => decidingDetail.promise;
      conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

      await act(async () => {
        await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
      });

      const detailQuery = client.getQueryCache().find({ queryKey: ['voc', VOC_1], exact: true });
      expect(detailQuery).toBeDefined();

      if (ownerEnd === 'close-last-observer') {
        view.unmount();
      } else if (ownerEnd === 'remove-query') {
        client.removeQueries({ queryKey: ['voc', VOC_1], exact: true });
      } else {
        client.clear();
      }

      const convAfterEnd = conversationRequests;
      await act(async () => {
        decidingDetail.resolve(json(detailEnvelope(VOC_1, '늦은 응답 제목', [])));
        await Promise.resolve();
      });

      expect(client.getQueryData(['voc', VOC_1])).toBeUndefined();
      expect(detailQuery?.state.data).toBeUndefined();
      expect(conversationRequests).toBe(convAfterEnd);
    },
  );

  it('T10: does not re-fetch conversation if a still-mounted child renders after client.clear() removes a deciding detail (#5018)', async () => {
    let rerenderChild!: () => void;
    let convMounts = true;
    let rerenderHost!: () => void;

    function StaleTimelineChild() {
      const [, setTick] = React.useState(0);
      rerenderChild = () => setTick((t) => t + 1);
      useVocConversation({ vocId: VOC_1 });
      return null;
    }

    function Wrapper() {
      const [, setTick] = React.useState(0);
      rerenderHost = () => setTick((t) => t + 1);
      // Keep detail observed directly so the test controls when the child unmounts.
      React.useEffect(() => {
        const obs = client.getQueryCache().build(client, vocDetailQueryOptions(client, VOC_1));
        return () => {
          void obs;
        };
      }, []);
      return convMounts ? <StaleTimelineChild /> : null;
    }

    // Seed detail with an observer so followDetailDecision enters deciding on 403.
    const detailQuery = client.getQueryCache().build(client, vocDetailQueryOptions(client, VOC_1));
    detailQuery.setData(detailEnvelope(VOC_1, '첫 번째 VOC'));
    const noopObserver = {
      onQueryUpdate: () => undefined,
      getCurrentQuery: () => detailQuery,
    };
    detailQuery.addObserver(noopObserver as never);

    mount(<Wrapper />);
    await waitFor(() => expect(conversationRequests).toBe(1));

    const decidingDetail = deferred<Response>();
    detailAnswer = () => decidingDetail.promise;
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });
    expect(withdrawVocRecordModule.isVocRecordDeciding(client, VOC_1)).toBe(true);
    const convAfterRefusal = conversationRequests;

    // Simulate client.clear() removing the deciding detail query while the child renders before unmounting.
    act(() => {
      client.clear();
      rerenderChild();
    });
    expect(conversationRequests).toBe(convAfterRefusal);

    // Unmount the stale child and resolve the late 200 detail answer: nothing is written or fetched.
    convMounts = false;
    act(() => {
      rerenderHost();
    });
    await act(async () => {
      decidingDetail.resolve(json(detailEnvelope(VOC_1, '늦은 응답 제목', [])));
      await Promise.resolve();
    });
    expect(client.getQueryData(['voc', VOC_1])).toBeUndefined();
    expect(conversationRequests).toBe(convAfterRefusal);

    // Re-opening the same VOC adds a fresh detail query, which lifts the hold and lets conversation load.
    const freshDetail = client.getQueryCache().build(client, vocDetailQueryOptions(client, VOC_1));
    freshDetail.setData(detailEnvelope(VOC_1, '새 상세 제목'));
    expect(withdrawVocRecordModule.isVocRecordDeciding(client, VOC_1)).toBe(false);
    conversationAnswer = () => json({ items: [entry(uid(11), 'public_update', '재오픈 대화')], page: { has_more: false } });
    convMounts = true;
    act(() => {
      rerenderHost();
    });
    await waitFor(() => expect(conversationRequests).toBe(convAfterRefusal + 1));
  });

  it('T2: holds all conversation reads while deciding across tab change, focus and reconnect, then asks open tab once', async () => {
    await openAndWaitReady();

    const decidingDetail = deferred<Response>();
    detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    const convAfterRefusal = conversationRequests;
    // Switch to internal tab while deciding -> must NOT start a conversation GET
    fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
    fireEvent.click(screen.getByRole('tab', { name: '내부' }));
    // Trigger focus and reconnect while deciding -> must NOT start a conversation GET
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    expect(conversationRequests).toBe(convAfterRefusal);

    // Detail answers in full -> exactly 1 conversation GET for the open tab
    conversationAnswer = () =>
      json({ items: [entry(uid(99), 'internal_comment', '재조회 내부 항목')], page: { has_more: false } });
    decidingDetail.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));

    await waitFor(() => expect(detailPane().getByText('재조회 내부 항목')).toBeInTheDocument());
    expect(conversationRequests).toBe(convAfterRefusal + 1);
  });

  it.each(['summary', '404', '503'] as const)(
    'T3: holds conversation across tab change and focus during decision and leaves both caches empty on %s',
    async (outcome) => {
      const view = await openAndWaitReady();

      const decidingDetail = deferred<Response>();
      let detailFailCount = 0;
      detailAnswer = (_p, init) => {
        if (outcome === '503') {
          detailFailCount += 1;
          if (detailFailCount === 1) return abortableResponse(decidingDetail, init?.signal);
          return json({ code: 'service.unavailable', message: 'busy' }, 503);
        }
        return abortableResponse(decidingDetail, init?.signal);
      };
      conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

      await act(async () => {
        await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
      });

      const convAfterRefusal = conversationRequests;
      // Even if server would answer 200, hold prevents any request during decision
      conversationAnswer = () =>
        json({ items: [entry(uid(50), 'internal_comment', '새어 나온 항목')], page: { has_more: false } });
      fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
      fireEvent.click(screen.getByRole('tab', { name: '내부' }));
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      expect(conversationRequests).toBe(convAfterRefusal);

      if (outcome === 'summary') {
        decidingDetail.resolve(json(summaryEnvelope(VOC_1)));
        await waitFor(() => expect(detailPane().queryByRole('heading', { name: '첫 번째 VOC' })).not.toBeInTheDocument());
      } else if (outcome === '404') {
        decidingDetail.resolve(json({ code: 'not_found.record', message: 'gone' }, 404));
        await waitFor(() => expect(screen.getByText('VOC를 찾을 수 없습니다.')).toBeInTheDocument());
      } else {
        decidingDetail.resolve(json({ code: 'service.unavailable', message: 'busy' }, 503));
        await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument());
      }

      expect(screen.queryByText('새어 나온 항목')).not.toBeInTheDocument();
      for (const q of client.getQueryCache().findAll({ queryKey: ['voc-conversation', VOC_1] })) {
        expect(q.state.data).toBeUndefined();
      }
      view.unmount();

      // No cached conversation replay on a later mount while transport is pending
      const heldLater = deferred<Response>();
      conversationAnswer = (_p, init) => abortableResponse(heldLater, init?.signal);
      mount(<ListsAndOperatorDetail vocId={VOC_1} />);
      expect(screen.queryByText('새어 나온 항목')).not.toBeInTheDocument();
      expect(screen.queryByText('공개 대화 항목')).not.toBeInTheDocument();
    },
  );

  it.each([false, true] as const)(
    'T4: closing during pending re-ask, switching VOC, and reopening starts a fresh decision (withFindingObserver=%s)',
    async (withFindingObserver) => {
      function FindingDetailObserver() {
        const q = client.getQueryCache();
        React.useEffect(() => {
          const opts = vocDetailQueryOptions(client, VOC_1);
          const unsub = client.getQueryCache().subscribe(() => undefined);
          void client.prefetchQuery(opts);
          return unsub;
        }, [q]);
        return null;
      }

      // Mount a real second observer of the same detail query when withFindingObserver is true
      let observerUnsub: (() => void) | undefined;
      if (withFindingObserver) {
        const { QueryObserver } = await import('@tanstack/react-query');
        const obs = new QueryObserver(client, vocDetailQueryOptions(client, VOC_1));
        observerUnsub = obs.subscribe(() => undefined);
      }

      try {
        const view = await openAndWaitReady(VOC_1);

        const decidingDetail = deferred<Response>();
        const reaskConv = deferred<Response>();
        let convPhase: 'refuse' | 'reask' | 'refuse2' = 'refuse';
        detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
        conversationAnswer = (_p, init) => {
          if (convPhase === 'refuse') return json({ code: 'permission.denied', message: 'denied' }, 403);
          if (convPhase === 'reask') return abortableResponse(reaskConv, init?.signal);
          return json({ code: 'not_found.record', message: 'gone' }, 404);
        };

        await act(async () => {
          await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
        });

        convPhase = 'reask';
        decidingDetail.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));
        await waitFor(() => expect(conversationRequests).toBeGreaterThanOrEqual(3));

        // Close VOC_1 while re-ask is pending, open VOC_2, then reopen VOC_1
        detailAnswer = (path) =>
          path.toLowerCase().includes(VOC_2)
            ? json(detailEnvelope(VOC_2, '두 번째 VOC', []))
            : json(detailEnvelope(VOC_1, '첫 번째 VOC', []));
        view.rerender(
          <QueryClientProvider client={client}>
            <HostSeamProvider value={HOST}>
              <ListsAndOperatorDetail vocId={VOC_2} />
            </HostSeamProvider>
          </QueryClientProvider>,
        );
        await waitFor(() => expect(detailPane().getByRole('heading', { name: '두 번째 VOC' })).toBeInTheDocument());

        // Reopen VOC_1 within 30s staleTime; its fresh conversation read gets 404 -> must start a NEW decision, not terminal drop!
        const secondDecision = deferred<Response>();
        detailAnswer = (_p, init) => abortableResponse(secondDecision, init?.signal);
        convPhase = 'refuse2';
        view.rerender(
          <QueryClientProvider client={client}>
            <HostSeamProvider value={HOST}>
              <ListsAndOperatorDetail vocId={VOC_1} />
            </HostSeamProvider>
          </QueryClientProvider>,
        );

        await waitFor(() => expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument());
        // Must still be deciding: heading stays, row stays in inbox list, not unavailable!
        expect(screen.queryByText('VOC를 찾을 수 없습니다.')).not.toBeInTheDocument();
        expect(within(screen.getByTestId('inbox-list')).getByText('첫 번째 VOC')).toBeInTheDocument();

        secondDecision.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));
        void FindingDetailObserver;
      } finally {
        observerUnsub?.();
      }
    },
  );

  it.each(['public-first', 'internal-first'] as const)(
    'T5: two mounted kinds both re-asked, one 200 and one 404 (%s), settles unavailable with 2 detail GETs total',
    async (order) => {
      function DualKindPanel() {
        const internal = useVocConversation({ vocId: VOC_1, kind: 'internal_comment' });
        return (
          <div>
            <ListsAndOperatorDetail vocId={VOC_1} />
            <span data-testid="extra-internal">{internal.data?.pages.flatMap((p) => p.items).length ?? 0}</span>
          </div>
        );
      }

      mount(<DualKindPanel />);
      await waitFor(() => {
        expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();
        expect(detailPane().getByText('공개 대화 항목')).toBeInTheDocument();
        expect(screen.getByTestId('extra-internal')).toHaveTextContent('1');
      });
      expect(detailRequests).toBe(1);

      const decidingDetail = deferred<Response>();
      const pubReask = deferred<Response>();
      const intReask = deferred<Response>();
      let phase: 'refuse' | 'reask' = 'refuse';
      let pubReaskStarted = false;
      let intReaskStarted = false;

      detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
      conversationAnswer = (path, init) => {
        if (phase === 'refuse') return json({ code: 'permission.denied', message: 'denied' }, 403);
        if (path.includes('kind=internal_comment')) {
          intReaskStarted = true;
          return abortableResponse(intReask, init?.signal);
        }
        pubReaskStarted = true;
        return abortableResponse(pubReask, init?.signal);
      };

      await act(async () => {
        await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1, undefined] });
      });

      phase = 'reask';
      decidingDetail.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));
      await waitFor(() => {
        expect(detailRequests).toBe(2);
        expect(pubReaskStarted).toBe(true);
        expect(intReaskStarted).toBe(true);
      });

      if (order === 'public-first') {
        pubReask.resolve(json({ items: [entry(uid(61), 'public_update', '공개 성공')], page: { has_more: false } }));
        await waitFor(() => expect(detailPane().getByText('공개 성공')).toBeInTheDocument());
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await act(async () => {
          intReask.resolve(json({ code: 'not_found.record', message: 'gone' }, 404));
          await vi.advanceTimersByTimeAsync(50);
        });
      } else {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await act(async () => {
          intReask.resolve(json({ code: 'not_found.record', message: 'gone' }, 404));
          await vi.advanceTimersByTimeAsync(50);
        });
        expect(screen.getByText('VOC를 찾을 수 없습니다.')).toBeInTheDocument();
        await act(async () => {
          pubReask.resolve(json({ items: [entry(uid(61), 'public_update', '공개 성공')], page: { has_more: false } }));
          await vi.advanceTimersByTimeAsync(50);
        });
      }

      try {
        expect(screen.getByText('VOC를 찾을 수 없습니다.')).toBeInTheDocument();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2_000);
        });
        expect(detailRequests).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('C2: paused never-started re-ask after tab leave and return starts a new decision and keeps detail and draft on first refusal', async () => {
    await openAndWaitReady();

    const decidingDetail = deferred<Response>();
    let convPhase: 'refuse-pub' | 'refuse-int' = 'refuse-pub';
    let internalRequests = 0;
    detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
    conversationAnswer = (path) => {
      if (path.includes('kind=internal_comment')) {
        internalRequests += 1;
        return json({ code: 'not_found.record', message: 'gone' }, 404);
      }
      if (convPhase === 'refuse-pub') return json({ code: 'permission.denied', message: 'denied' }, 403);
      return json({ items: [], page: { has_more: false } });
    };

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1, undefined] });
    });

    // Open internal tab for the first time during the decision, then go offline before detail settles
    fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
    fireEvent.click(screen.getByRole('tab', { name: '내부' }));
    onlineManager.setOnline(false);

    convPhase = 'refuse-int';
    decidingDetail.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));
    await waitFor(() => {
      expect(withdrawVocRecordModule.isVocRecordDeciding(client, VOC_1)).toBe(false);
    });
    expect(internalRequests).toBe(0);

    // Leave internal tab and return while still offline, then type a new draft
    fireEvent.mouseDown(screen.getByRole('tab', { name: '신고자 대화' }));
    fireEvent.click(screen.getByRole('tab', { name: '신고자 대화' }));
    fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
    fireEvent.click(screen.getByRole('tab', { name: '내부' }));

    const draftEditor = (await screen.findByTestId('editor-public-update')) as HTMLTextAreaElement;
    fireEvent.change(draftEditor, { target: { value: '오프라인 초안' } });
    expect(draftEditor.value).toBe('오프라인 초안');

    // Reconnect: first internal refusal must start a new decision and preserve detail + draft
    const secondDecision = deferred<Response>();
    const detailBeforeReconnect = detailRequests;
    detailAnswer = (_p, init) => abortableResponse(secondDecision, init?.signal);
    await act(async () => {
      onlineManager.setOnline(true);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(internalRequests).toBe(1);
      expect(detailRequests).toBe(detailBeforeReconnect + 1);
    });
    expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();
    expect((screen.getByTestId('editor-public-update') as HTMLTextAreaElement).value).toBe('오프라인 초안');
    expect(screen.queryByText('VOC를 찾을 수 없습니다.')).not.toBeInTheDocument();

    conversationAnswer = () => json({ items: [], page: { has_more: false } });
    secondDecision.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));
    await waitFor(() => expect(withdrawVocRecordModule.isVocRecordDeciding(client, VOC_1)).toBe(false));
  });

  it('C2: paused never-started re-ask without leaving tab settles unavailable after second refusal with no further request', async () => {
    await openAndWaitReady();

    const decidingDetail = deferred<Response>();
    let internalRequests = 0;
    detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
    conversationAnswer = (path) => {
      if (path.includes('kind=internal_comment')) {
        internalRequests += 1;
        return json({ code: 'not_found.record', message: 'gone' }, 404);
      }
      return json({ code: 'permission.denied', message: 'denied' }, 403);
    };

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1, undefined] });
    });

    // Open internal tab during decision, go offline before detail settles
    fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
    fireEvent.click(screen.getByRole('tab', { name: '내부' }));
    onlineManager.setOnline(false);

    decidingDetail.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC', [])));
    await waitFor(() => expect(withdrawVocRecordModule.isVocRecordDeciding(client, VOC_1)).toBe(false));
    expect(internalRequests).toBe(0);

    // Stay on internal tab and reconnect: first 404 runs one more detail decision, second 404 settles unavailable
    detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC', []));
    const detailBeforeReconnect = detailRequests;
    await act(async () => {
      onlineManager.setOnline(true);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('VOC를 찾을 수 없습니다.')).toBeInTheDocument();
    });
    expect(detailRequests).toBe(detailBeforeReconnect + 1);
    expect(internalRequests).toBe(2);
    expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).not.toBeInTheDocument();
  });

  it.each(['paging', 'retry'] as const)(
    'C3a: stale %s handler fired after withdrawal and before React renders starts no request and shows no entry during hold',
    async (trigger) => {
      detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC', [entry(uid(1), 'public_update', '공개 대화 항목')]));
      conversationAnswer = () =>
        trigger === 'paging'
          ? json({ items: [entry(uid(1), 'public_update', '공개 대화 항목')], page: { has_more: true, cursor: 'c2' } })
          : json({ code: 'internal.err', message: 'transient' }, 500);

      await openAndWaitReady();

      const actionBtn =
        trigger === 'paging'
          ? await screen.findByRole('button', { name: '이전 항목 더보기' })
          : await screen.findByRole('button', { name: '다시 시도' });

      const decidingDetail = deferred<Response>();
      detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);

      let refusedOnce = false;
      let requestsAfterHold = 0;
      conversationAnswer = () => {
        if (!refusedOnce) {
          refusedOnce = true;
          return json({ code: 'permission.denied', message: 'denied' }, 403);
        }
        requestsAfterHold += 1;
        return json({ items: [entry(uid(77), 'public_update', '나중에 온 대화 항목')], page: { has_more: false } });
      };

      // Fire the still-mounted button synchronously as soon as the hold starts, before React commits D4
      let clickedDuringHold = false;
      const unsub = client.getQueryCache().subscribe(() => {
        if (!clickedDuringHold && withdrawVocRecordModule.isVocRecordDeciding(client, VOC_1) && actionBtn.isConnected) {
          clickedDuringHold = true;
          actionBtn.click();
        }
      });

      try {
        await act(async () => {
          await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1, undefined] });
        });
      } finally {
        unsub();
      }

      expect(clickedDuringHold).toBe(true);
      expect(requestsAfterHold).toBe(0);
      expect(screen.queryByText('나중에 온 대화 항목')).not.toBeInTheDocument();

      // Detail ends in 503 after retry -> conversation cache remains empty
      detailAnswer = () => json({ code: 'service.unavailable', message: 'busy' }, 503);
      decidingDetail.resolve(json({ code: 'service.unavailable', message: 'busy' }, 503));
      await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument());
      for (const q of client.getQueryCache().findAll({ queryKey: ['voc-conversation', VOC_1] })) {
        expect(q.state.data).toBeUndefined();
      }
    },
  );

  it('C3c guard: reporter answer-first paging button shows older entries in an ordinary readable opening', async () => {
    const newestAnswer = entry(uid(31), 'public_update', '최신 담당자 답변', '2026-07-22T03:00:00.000Z');
    const olderReply = entry(uid(30), 'reporter_reply', '이전 신고자 대화', '2026-07-22T01:00:00.000Z');
    detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC', [newestAnswer, olderReply]));
    conversationAnswer = () => json({ items: [newestAnswer, olderReply], page: { has_more: false } });

    mount(<ReporterVocDetail vocId={VOC_1} />);

    const loadMoreBtn = await screen.findByRole('button', { name: '이전 항목 더보기' });
    expect(screen.getByText('최신 담당자 답변')).toBeInTheDocument();
    expect(screen.queryByText('이전 신고자 대화')).not.toBeInTheDocument();

    fireEvent.click(loadMoreBtn);

    expect(await screen.findByText('이전 신고자 대화')).toBeInTheDocument();
    expect(screen.getByText('최신 담당자 답변')).toBeInTheDocument();
  });

  const tableDoc = (rows: string[][]) => ({
    type: 'doc',
    content: [
      {
        type: 'table',
        content: rows.map((cells) => ({
          type: 'tableRow',
          content: cells.map((text) => ({
            type: 'tableCell',
            content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
          })),
        })),
      },
    ],
  });

  const detailsDoc = (summary: string, body: string) => ({
    type: 'doc',
    content: [
      {
        type: 'details',
        attrs: { open: false },
        content: [
          { type: 'detailsSummary', content: [{ type: 'text', text: summary }] },
          { type: 'detailsContent', content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }] },
        ],
      },
    ],
  });

  const entryWithDoc = (
    id: string,
    kind: 'public_update' | 'reporter_reply' | 'internal_comment',
    bodyDoc: Record<string, unknown>,
    createdAt = '2026-07-22T01:00:00.000Z',
  ): ConversationEntry => ({ ...entry(id, kind, '', createdAt), body_rich_content: bodyDoc }) as unknown as ConversationEntry;

  function stubClipboard() {
    const writeText = vi.fn(async (_text: string) => undefined);
    const prevSecure = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
    const prevClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    return {
      writeText,
      restore: () => {
        if (prevSecure) Object.defineProperty(window, 'isSecureContext', prevSecure);
        else Reflect.deleteProperty(window, 'isSecureContext');
        if (prevClipboard) Object.defineProperty(navigator, 'clipboard', prevClipboard);
        else Reflect.deleteProperty(navigator, 'clipboard');
      },
    };
  }

  function selectFirstTwoTableCells(table: HTMLElement) {
    const selection = window.getSelection();
    const cells = table.querySelectorAll('td');
    const firstText = cells.item(0)?.querySelector('p')?.firstChild;
    const secondText = cells.item(1)?.querySelector('p')?.firstChild;
    if (!selection || !firstText || !secondText) {
      throw new Error('Expected selection and two table cell text nodes');
    }
    act(() => {
      selection.setBaseAndExtent(firstText, 0, secondText, 1);
    });
  }

  it.each(['public', 'internal'] as const)(
    'C3d guard: %s timeline 표 복사 copies table TSV in an ordinary readable opening',
    async (tab) => {
      const clipboard = stubClipboard();
      const rows = [
        ['항목', '값'],
        ['행1', '내용1'],
      ];
      const kind = tab === 'internal' ? 'internal_comment' : 'public_update';
      const tableEntry = entryWithDoc(uid(44), kind, tableDoc(rows));
      detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC', [tableEntry]));
      conversationAnswer = (path) => {
        const isInternal = path.includes('kind=internal_comment');
        return (tab === 'internal') === isInternal
          ? json({ items: [tableEntry], page: { has_more: false } })
          : json({ items: [], page: { has_more: false } });
      };

      try {
        mount(<ListsAndOperatorDetail vocId={VOC_1} />);
        await waitFor(() => expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument());
        if (tab === 'internal') {
          fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
          fireEvent.click(screen.getByRole('tab', { name: '내부' }));
        }

        const copyBtn = await screen.findByRole('button', { name: '표 복사' });
        await act(async () => {
          fireEvent.click(copyBtn);
        });
        expect(clipboard.writeText).toHaveBeenCalledWith('항목\t값\n행1\t내용1');
      } finally {
        clipboard.restore();
      }
    },
  );

  it('C3d guard: internal timeline collapsed block opens on summary click in an ordinary readable opening', async () => {
    const collapsedEntry = entryWithDoc(uid(45), 'internal_comment', detailsDoc('접힌 요약', '숨긴 내부 내용'));
    detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC', [collapsedEntry]));
    conversationAnswer = (path) =>
      path.includes('kind=internal_comment')
        ? json({ items: [collapsedEntry], page: { has_more: false } })
        : json({ items: [], page: { has_more: false } });

    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitFor(() => expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument());
    fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
    fireEvent.click(screen.getByRole('tab', { name: '내부' }));

    const summary = await screen.findByText('접힌 요약');
    const details = summary.closest('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);

    fireEvent.click(summary);
    expect(details.open).toBe(true);
  });

  it('C3d guard: multi-cell table selection copy sets TSV and HTML on clipboardData in an ordinary readable opening', async () => {
    const rows = [
      ['항목', '값'],
      ['행1', '내용1'],
    ];
    const tableEntry = entryWithDoc(uid(46), 'public_update', tableDoc(rows));
    detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC', [tableEntry]));
    conversationAnswer = () => json({ items: [tableEntry], page: { has_more: false } });

    try {
      mount(<ListsAndOperatorDetail vocId={VOC_1} />);
      await screen.findByRole('button', { name: '표 복사' });

      const table = detailPane().getByRole('table');
      const richRoot = table.closest('.rich-content') as HTMLElement;
      selectFirstTwoTableCells(table);

      const copiedData: Record<string, string> = {};
      const notPrevented = fireEvent.copy(richRoot, {
        clipboardData: {
          setData: (type: string, value: string) => {
            copiedData[type] = value;
          },
        },
      });
      expect(notPrevented).toBe(false);
      expect(copiedData['text/plain']).toBe('항목\t값');
      expect(copiedData['text/html']).toContain('<table');
    } finally {
      window.getSelection()?.removeAllRanges();
    }
  });

  it.each(['503', 'full'] as const)(
    'C3e guard: detail re-read answering %s keeps 표 복사 and collapsed block working',
    async (outcome) => {
      const clipboard = stubClipboard();
      const rows = [
        ['항목', '값'],
        ['행1', '내용1'],
      ];
      const tableEntry = entryWithDoc(uid(57), 'internal_comment', tableDoc(rows), '2026-07-22T02:00:00.000Z');
      const collapsedEntry = entryWithDoc(
        uid(58),
        'internal_comment',
        detailsDoc('접힌 요약', '숨긴 내부 내용'),
        '2026-07-22T01:00:00.000Z',
      );
      const queryKey = ['voc-conversation', VOC_1, 'internal_comment'] as const;

      detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC', [tableEntry, collapsedEntry]));
      conversationAnswer = (path) =>
        path.includes('kind=internal_comment')
          ? json({ items: [tableEntry, collapsedEntry], page: { has_more: false } })
          : json({ items: [], page: { has_more: false } });

      try {
        mount(<ListsAndOperatorDetail vocId={VOC_1} />);
        await waitFor(() => expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument());
        fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
        fireEvent.click(screen.getByRole('tab', { name: '내부' }));

        const copyBtn = await screen.findByRole('button', { name: '표 복사' });
        const summary = await screen.findByText('접힌 요약');
        const details = summary.closest('details') as HTMLDetailsElement;
        expect(details).not.toBeNull();
        expect(details.open).toBe(false);
        await waitFor(() => expect(client.getQueryData(queryKey)).toBeDefined());

        detailAnswer = () =>
          outcome === '503'
            ? json({ code: 'service.unavailable', message: 'busy' }, 503)
            : json(detailEnvelope(VOC_1, '첫 번째 VOC (재조회)', [tableEntry, collapsedEntry]));

        await act(async () => {
          await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
        });

        const detailQuery = client.getQueryCache().find({ queryKey: ['voc', VOC_1], exact: true });
        expect(detailQuery?.state.status).toBe(outcome === '503' ? 'error' : 'success');
        expect(detailQuery?.state.data).toBeDefined();

        await act(async () => {
          fireEvent.click(copyBtn);
          fireEvent.click(summary);
        });

        expect(clipboard.writeText).toHaveBeenCalledWith('항목\t값\n행1\t내용1');
        expect(details.open).toBe(true);
      } finally {
        clipboard.restore();
      }
    },
  );

  it('C3b: conversation data that slipped into cache during hold is cleared on a 503 decision end', async () => {
    const view = await openAndWaitReady();

    const decidingDetail = deferred<Response>();
    detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
    conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1, undefined] });
    });
    expect(withdrawVocRecordModule.isVocRecordDeciding(client, VOC_1)).toBe(true);

    // Simulate a conversation read that slipped past the hook directly on the query during the hold
    conversationAnswer = () =>
      json({ items: [entry(uid(78), 'public_update', '끼어든 대화 항목')], page: { has_more: false } });
    const convQuery = client.getQueryCache().find({ queryKey: ['voc-conversation', VOC_1, undefined], exact: true });
    await act(async () => {
      await convQuery?.fetch();
    });
    expect(client.getQueryData(['voc-conversation', VOC_1, undefined])).toBeDefined();

    // Detail ends in 503 (exhausted retry) -> non-full-detail end clears cached conversations
    detailAnswer = () => json({ code: 'service.unavailable', message: 'busy' }, 503);
    decidingDetail.resolve(json({ code: 'service.unavailable', message: 'busy' }, 503));
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument());

    for (const q of client.getQueryCache().findAll({ queryKey: ['voc-conversation', VOC_1] })) {
      expect(q.state.data).toBeUndefined();
    }
    view.unmount();

    // No replay on a later mount
    const heldLater = deferred<Response>();
    conversationAnswer = (_p, init) => abortableResponse(heldLater, init?.signal);
    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    expect(screen.queryByText('끼어든 대화 항목')).not.toBeInTheDocument();
  });

  it('C9: cancelling the deciding detail after the 5 s limit and again while replacement is pending never restores body until a readable answer', async () => {
    await openAndWaitReady();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const firstDeciding = deferred<Response>();
      const secondDeciding = deferred<Response>();
      const thirdDeciding = deferred<Response>();
      let attempt = 0;
      detailAnswer = (_p, init) => {
        attempt += 1;
        if (attempt === 1) return abortableResponse(firstDeciding, init?.signal);
        if (attempt === 2) return abortableResponse(secondDeciding, init?.signal);
        return abortableResponse(thirdDeciding, init?.signal);
      };
      conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);

      await act(async () => {
        void client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(attempt).toBe(1);

      // Pass the 5 s limit -> body is dropped
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_100);
      });
      expect(detailPane().queryByRole('heading', { name: '첫 번째 VOC' })).not.toBeInTheDocument();
      expect(screen.queryByText('공개 대화 항목')).not.toBeInTheDocument();

      // Cancel after the limit -> replacement starts, body must stay absent
      await act(async () => {
        await client.cancelQueries({ queryKey: ['voc', VOC_1], exact: true });
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(attempt).toBe(2);
      expect(detailPane().queryByRole('heading', { name: '첫 번째 VOC' })).not.toBeInTheDocument();
      expect(screen.queryByText('공개 대화 항목')).not.toBeInTheDocument();
      expect(client.getQueryData(['voc', VOC_1])).toBeUndefined();

      // Cancel a second time while replacement is pending -> still no body
      await act(async () => {
        await client.cancelQueries({ queryKey: ['voc', VOC_1], exact: true });
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(attempt).toBe(3);
      expect(detailPane().queryByRole('heading', { name: '첫 번째 VOC' })).not.toBeInTheDocument();
      expect(screen.queryByText('공개 대화 항목')).not.toBeInTheDocument();
      expect(client.getQueryData(['voc', VOC_1])).toBeUndefined();

      // Readable answer arrives -> settles normally
      vi.useRealTimers();
      conversationAnswer = () =>
        json({ items: [entry(uid(88), 'public_update', '복구된 대화')], page: { has_more: false } });
      await act(async () => {
        thirdDeciding.resolve(json(detailEnvelope(VOC_1, '복구된 제목', [])));
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(detailPane().getByRole('heading', { name: '복구된 제목' })).toBeInTheDocument();
        expect(screen.getByText('복구된 대화')).toBeInTheDocument();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['404', 'summary'] as const)(
    'T7: detail itself answering %s clears cached conversations even without a prior conversation refusal',
    async (outcome) => {
      await openAndWaitReady();
      expect(client.getQueryData(['voc-conversation', VOC_1, undefined])).toBeDefined();

      detailAnswer = () =>
        outcome === '404'
          ? json({ code: 'not_found.record', message: 'gone' }, 404)
          : json(summaryEnvelope(VOC_1));

      await act(async () => {
        await client.refetchQueries({ queryKey: ['voc', VOC_1] });
      });

      await waitFor(() => {
        for (const q of client.getQueryCache().findAll({ queryKey: ['voc-conversation', VOC_1] })) {
          expect(q.state.data).toBeUndefined();
        }
      });
    },
  );

  it('N1: narrower full detail re-read resets both conversation kinds and re-asks the open tab once', async () => {
    const publicUpdate = entry(uid(101), 'public_update', '공개 안내 항목', '2026-07-22T03:00:00.000Z');
    const otherReply = entry(uid(102), 'reporter_reply', '다른 사람 답변 항목', '2026-07-22T02:00:00.000Z');
    const internalNote = entry(uid(103), 'internal_comment', '내부 메모 항목', '2026-07-22T02:30:00.000Z');
    const olderReply = entry(uid(104), 'reporter_reply', '이전 페이지 답변 항목', '2026-07-22T01:00:00.000Z');

    detailAnswer = () =>
      json({
        ...detailEnvelope(VOC_1, '첫 번째 VOC', [publicUpdate, otherReply, internalNote]),
        conversation_page: { has_more: true },
      });
    conversationAnswer = (path) => {
      if (path.includes('kind=internal_comment')) {
        return json({ items: [internalNote], page: { has_more: false } });
      }
      if (path.includes('cursor=c2')) {
        return json({ items: [olderReply], page: { has_more: false } });
      }
      return json({ items: [publicUpdate, otherReply], page: { has_more: true, cursor: 'c2' } });
    };

    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitFor(() => {
      expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument();
      expect(screen.getByText('다른 사람 답변 항목')).toBeInTheDocument();
    });

    // Populate internal conversation kind in cache, then return to public tab
    fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
    fireEvent.click(screen.getByRole('tab', { name: '내부' }));
    await screen.findByText('내부 메모 항목');
    fireEvent.mouseDown(screen.getByRole('tab', { name: '신고자 대화' }));
    fireEvent.click(screen.getByRole('tab', { name: '신고자 대화' }));

    // Load page 2 on public tab
    const loadMoreBtn = await screen.findByRole('button', { name: '이전 항목 더보기' });
    fireEvent.click(loadMoreBtn);
    await screen.findByText('이전 페이지 답변 항목');

    expect(client.getQueryData(['voc-conversation', VOC_1, 'internal_comment'])).toBeDefined();

    // Now detail re-reads with narrower timeline (otherReply omitted, has_more: false)
    detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC (축소)', [publicUpdate]));
    conversationAnswer = (path) =>
      path.includes('kind=internal_comment')
        ? json({ items: [], page: { has_more: false } })
        : json({ items: [publicUpdate], page: { has_more: false } });

    const convBefore = conversationRequests;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => {
      expect(detailPane().getByRole('heading', { name: '첫 번째 VOC (축소)' })).toBeInTheDocument();
      expect(screen.queryByText('다른 사람 답변 항목')).not.toBeInTheDocument();
      expect(screen.queryByText('이전 페이지 답변 항목')).not.toBeInTheDocument();
    });
    expect(screen.getByText('공개 안내 항목')).toBeInTheDocument();
    expect(conversationRequests).toBe(convBefore + 1);
    expect(client.getQueryData(['voc-conversation', VOC_1, 'internal_comment'])).toBeUndefined();
    const publicCache = client.getQueryData<{ pages: { items: ConversationEntry[] }[] }>([
      'voc-conversation',
      VOC_1,
      undefined,
    ]);
    expect(publicCache?.pages).toHaveLength(1);
    expect(publicCache?.pages[0]?.items.map((item) => item.id)).toEqual([publicUpdate.id]);
  });

  it('N2: narrower full detail re-read keeps omitted entries away and shows failure line when conversation re-read answers 503', async () => {
    const publicUpdate = entry(uid(105), 'public_update', '공개 안내 항목', '2026-07-22T03:00:00.000Z');
    const otherReply = entry(uid(106), 'reporter_reply', '다른 사람 답변 항목', '2026-07-22T02:00:00.000Z');
    const olderReply = entry(uid(107), 'reporter_reply', '이전 페이지 답변 항목', '2026-07-22T01:00:00.000Z');

    detailAnswer = () =>
      json({
        ...detailEnvelope(VOC_1, '첫 번째 VOC', [publicUpdate, otherReply]),
        conversation_page: { has_more: true },
      });
    conversationAnswer = (path) => {
      if (path.includes('cursor=c2')) {
        return json({ items: [olderReply], page: { has_more: false } });
      }
      return json({ items: [publicUpdate, otherReply], page: { has_more: true, cursor: 'c2' } });
    };

    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitFor(() => {
      expect(screen.getByText('다른 사람 답변 항목')).toBeInTheDocument();
    });

    fireEvent.click(await screen.findByRole('button', { name: '이전 항목 더보기' }));
    await screen.findByText('이전 페이지 답변 항목');

    // Narrower detail, conversation re-read fails with 503
    detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC (축소)', [publicUpdate]));
    conversationAnswer = () => json({ code: 'service.unavailable', message: 'busy' }, 503);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => {
      expect(screen.getByText('대화를 불러오지 못했습니다.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    });
    expect(screen.getByText('공개 안내 항목')).toBeInTheDocument();
    expect(screen.queryByText('다른 사람 답변 항목')).not.toBeInTheDocument();
    expect(screen.queryByText('이전 페이지 답변 항목')).not.toBeInTheDocument();
  });

  it('G1: older page stays with no conversation re-read when full detail has_more is true (unchanged and with a new entry)', async () => {
    const newestEntry = entry(uid(108), 'public_update', '최신 공개 항목', '2026-07-22T03:00:00.000Z');
    const middleEntry = entry(uid(109), 'reporter_reply', '중간 답변 항목', '2026-07-22T02:00:00.000Z');
    const olderEntry = entry(uid(110), 'reporter_reply', '이전 페이지 항목', '2026-07-22T01:00:00.000Z');
    const brandNewEntry = entry(uid(111), 'public_update', '새로 추가된 공개 항목', '2026-07-22T04:00:00.000Z');

    detailAnswer = () =>
      json({
        ...detailEnvelope(VOC_1, '첫 번째 VOC', [newestEntry, middleEntry]),
        conversation_page: { has_more: true },
      });
    conversationAnswer = (path) =>
      path.includes('cursor=c2')
        ? json({ items: [olderEntry], page: { has_more: false } })
        : json({ items: [newestEntry, middleEntry], page: { has_more: true, cursor: 'c2' } });

    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await screen.findByText('중간 답변 항목');

    fireEvent.click(await screen.findByRole('button', { name: '이전 항목 더보기' }));
    await screen.findByText('이전 페이지 항목');

    const convBefore = conversationRequests;

    // 1. Unchanged detail with has_more: true -> older page stays, 0 conversation GETs
    detailAnswer = () =>
      json({
        ...detailEnvelope(VOC_1, '첫 번째 VOC (유지)', [newestEntry, middleEntry]),
        conversation_page: { has_more: true },
      });
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await waitFor(() =>
      expect(detailPane().getByRole('heading', { name: '첫 번째 VOC (유지)' })).toBeInTheDocument(),
    );
    expect(screen.getByText('이전 페이지 항목')).toBeInTheDocument();
    expect(conversationRequests).toBe(convBefore);

    // 2. Detail with a new entry and has_more: true -> new entry joins, older page stays, 0 conversation GETs
    detailAnswer = () =>
      json({
        ...detailEnvelope(VOC_1, '첫 번째 VOC (신규)', [brandNewEntry, newestEntry, middleEntry]),
        conversation_page: { has_more: true },
      });
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await waitFor(() => {
      expect(detailPane().getByRole('heading', { name: '첫 번째 VOC (신규)' })).toBeInTheDocument();
      expect(screen.getByText('새로 추가된 공개 항목')).toBeInTheDocument();
    });
    expect(screen.getByText('이전 페이지 항목')).toBeInTheDocument();
    expect(conversationRequests).toBe(convBefore);
  });

  it.each(['steady-clock', 'clock-set-back'] as const)(
    'G2: conversation re-read answering with a newer entry while detail is in flight is not reset (%s)',
    async (clockMode) => {
      const initialEntry = entry(uid(112), 'public_update', '초기 공개 항목', '2026-07-22T01:00:00.000Z');
      const newerEntry = entry(uid(113), 'public_update', '방금 도착한 대화 항목', '2026-07-22T02:00:00.000Z');
      let nowMs = 1_700_000_000_000;
      const nowSpy = clockMode === 'clock-set-back' ? vi.spyOn(Date, 'now').mockImplementation(() => nowMs) : undefined;

      try {
        detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC', [initialEntry]));
        conversationAnswer = () => json({ items: [initialEntry], page: { has_more: false } });

        mount(<ListsAndOperatorDetail vocId={VOC_1} />);
        await screen.findByText('초기 공개 항목');
        await waitFor(() => expect(client.getQueryData(['voc-conversation', VOC_1, undefined])).toBeDefined());

        // Start a detail re-read that stays in flight
        const detailGate = deferred<Response>();
        detailAnswer = (_p, init) => abortableResponse(detailGate, init?.signal);
        void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
        await waitFor(() => expect(detailRequests).toBe(2));

        // Optionally set the system clock back before the conversation re-read answers
        if (clockMode === 'clock-set-back') {
          nowMs -= 60_000;
        }

        // Conversation re-read answers with a newer entry while detail is in flight
        conversationAnswer = () => json({ items: [newerEntry, initialEntry], page: { has_more: false } });
        await act(async () => {
          await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1, undefined], exact: true });
        });
        await screen.findByText('방금 도착한 대화 항목');

        const convBeforeDetailSettles = conversationRequests;
        await act(async () => {
          detailGate.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC (이전 시점)', [initialEntry])));
          await Promise.resolve();
        });

        await waitFor(() =>
          expect(detailPane().getByRole('heading', { name: '첫 번째 VOC (이전 시점)' })).toBeInTheDocument(),
        );
        expect(screen.getByText('방금 도착한 대화 항목')).toBeInTheDocument();
        expect(conversationRequests).toBe(convBeforeDetailSettles);
      } finally {
        nowSpy?.mockRestore();
      }
    },
  );

  it('G2: pages re-read with the same content while detail is in flight are not reset', async () => {
    const publicUpdate = entry(uid(130), 'public_update', '공개 안내 항목', '2026-07-22T03:00:00.000Z');
    const reply = entry(uid(131), 'reporter_reply', '다시 읽은 답변 항목', '2026-07-22T02:00:00.000Z');
    const olderReply = entry(uid(132), 'reporter_reply', '이전 페이지 항목', '2026-07-22T01:00:00.000Z');
    detailAnswer = () =>
      json({
        ...detailEnvelope(VOC_1, '첫 번째 VOC', [publicUpdate, reply]),
        conversation_page: { has_more: true },
      });
    conversationAnswer = (path) =>
      path.includes('cursor=c2')
        ? json({ items: [olderReply], page: { has_more: false } })
        : json({ items: [publicUpdate, reply], page: { has_more: true, cursor: 'c2' } });

    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await screen.findByText('다시 읽은 답변 항목');
    fireEvent.click(await screen.findByRole('button', { name: '이전 항목 더보기' }));
    await screen.findByText('이전 페이지 항목');

    const detailGate = deferred<Response>();
    detailAnswer = (_p, init) => abortableResponse(detailGate, init?.signal);
    void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    await waitFor(() => expect(detailRequests).toBe(2));

    // Both pages answer again with the same content, after the detail was asked
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1, undefined], exact: true });
    });
    const convBefore = conversationRequests;
    await act(async () => {
      detailGate.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC (이전 시점)', [publicUpdate])));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(detailPane().getByRole('heading', { name: '첫 번째 VOC (이전 시점)' })).toBeInTheDocument(),
    );
    expect(screen.getByText('다시 읽은 답변 항목')).toBeInTheDocument();
    expect(screen.getByText('이전 페이지 항목')).toBeInTheDocument();
    expect(conversationRequests).toBe(convBefore);
  });

  it('G5: a block the reader opened stays open when the conversation is re-read with the same content', async () => {
    const collapsedEntry = entryWithDoc(uid(133), 'internal_comment', detailsDoc('접힌 요약', '펼친 내용'));
    detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC', [collapsedEntry]));
    conversationAnswer = (path) =>
      json({ items: path.includes('kind=internal_comment') ? [collapsedEntry] : [], page: { has_more: false } });

    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await waitFor(() => expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument());
    fireEvent.mouseDown(screen.getByRole('tab', { name: '내부' }));
    fireEvent.click(screen.getByRole('tab', { name: '내부' }));
    const summary = await screen.findByText('접힌 요약');
    await waitFor(() => expect(client.getQueryData(['voc-conversation', VOC_1, 'internal_comment'])).toBeDefined());
    fireEvent.click(summary);
    expect(summary.closest('details')?.open).toBe(true);

    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1, 'internal_comment'], exact: true });
    });
    expect(summary.isConnected).toBe(true);
    expect(summary.closest('details')?.open).toBe(true);
  });

  it('G3: a next page loaded while detail is in flight still lets the older first page trigger reset on a narrower detail', async () => {
    const publicUpdate = entry(uid(114), 'public_update', '공개 안내 항목', '2026-07-22T03:00:00.000Z');
    const otherReply = entry(uid(115), 'reporter_reply', '축소될 답변 항목', '2026-07-22T02:00:00.000Z');
    const nextPageEntry = entry(uid(116), 'reporter_reply', '진행 중 읽은 다음 쪽 항목', '2026-07-22T01:00:00.000Z');

    detailAnswer = () =>
      json({
        ...detailEnvelope(VOC_1, '첫 번째 VOC', [publicUpdate, otherReply]),
        conversation_page: { has_more: true },
      });
    conversationAnswer = (path) =>
      path.includes('cursor=c2')
        ? json({ items: [nextPageEntry], page: { has_more: false } })
        : json({ items: [publicUpdate, otherReply], page: { has_more: true, cursor: 'c2' } });

    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await screen.findByText('축소될 답변 항목');
    const loadMoreBtn = await screen.findByRole('button', { name: '이전 항목 더보기' });

    // Start a detail re-read that stays in flight
    const detailGate = deferred<Response>();
    detailAnswer = (_p, init) => abortableResponse(detailGate, init?.signal);
    void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    await waitFor(() => expect(detailRequests).toBe(2));

    // Load page 2 while detail is in flight (page 1 stays the same reference, page 2 is newer)
    fireEvent.click(loadMoreBtn);
    await screen.findByText('진행 중 읽은 다음 쪽 항목');

    // Now resolve the detail with a narrower answer omitting otherReply
    conversationAnswer = () => json({ items: [publicUpdate], page: { has_more: false } });
    const convBefore = conversationRequests;
    await act(async () => {
      detailGate.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC (축소)', [publicUpdate])));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(detailPane().getByRole('heading', { name: '첫 번째 VOC (축소)' })).toBeInTheDocument();
      expect(screen.queryByText('축소될 답변 항목')).not.toBeInTheDocument();
      expect(screen.queryByText('진행 중 읽은 다음 쪽 항목')).not.toBeInTheDocument();
    });
    expect(screen.getByText('공개 안내 항목')).toBeInTheDocument();
    expect(conversationRequests).toBe(convBefore + 1);
  });

  it.each(['public update', 'internal comment'] as const)(
    'G4: an own %s re-reads the detail only and keeps the older page',
    async (kind) => {
      const internal = kind === 'internal comment';
      const entryKind = internal ? 'internal_comment' : 'public_update';
      const firstEntry = entry(uid(120), entryKind, '첫 페이지 항목', '2026-07-22T03:00:00.000Z');
      const olderEntry = entry(uid(121), entryKind, '이전 페이지 항목', '2026-07-22T01:00:00.000Z');
      const ownEntry = entry(uid(122), entryKind, '방금 쓴 항목', '2026-07-22T04:00:00.000Z');
      const detailWith = (timeline: ConversationEntry[]) => ({
        ...detailEnvelope(VOC_1, '첫 번째 VOC', timeline),
        conversation_page: { has_more: true },
      });

      detailAnswer = () => json(detailWith([firstEntry]));
      conversationAnswer = (path) => {
        if (path.includes('kind=internal_comment') !== internal) return json({ items: [], page: { has_more: false } });
        return path.includes('cursor=c2')
          ? json({ items: [olderEntry], page: { has_more: false } })
          : json({ items: [firstEntry], page: { has_more: true, cursor: 'c2' } });
      };
      const written = () => json({ [entryKind]: { ...ownEntry, voc_id: VOC_1 }, voc: detailWith([ownEntry, firstEntry]) }, 201);
      publicUpdatePostAnswer = written;
      const base = globalThis.fetch;
      let commentPosts = 0;
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).toLowerCase() !== `/vocs/${VOC_1}/internal-comments`) return base(input, init);
        commentPosts += 1;
        return Promise.resolve(written());
      });

      mount(<ListsAndOperatorDetail vocId={VOC_1} />);
      await waitFor(() => expect(detailPane().getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument());
      if (internal) {
        for (const name of ['내부', '내부 코멘트']) {
          fireEvent.mouseDown(screen.getByRole('tab', { name }));
          fireEvent.click(screen.getByRole('tab', { name }));
        }
      }
      fireEvent.click(await screen.findByRole('button', { name: '이전 항목 더보기' }));
      await screen.findByText('이전 페이지 항목');

      const conversationsBefore = conversationRequests;
      const detailsBefore = detailRequests;
      detailAnswer = () => json(detailWith([ownEntry, firstEntry]));
      fireEvent.change(screen.getByTestId(internal ? 'editor-internal-comment' : 'editor-public-update'), {
        target: { value: '방금 쓴 항목' },
      });
      fireEvent.click(screen.getByRole('button', { name: internal ? '내부 코멘트 추가' : '답변 공개' }));

      await screen.findByText('방금 쓴 항목', { selector: '.rich-content *' });
      expect(internal ? commentPosts : publicUpdatePostCount).toBe(1);
      expect(detailRequests).toBe(detailsBefore + 1);
      expect(screen.getByText('이전 페이지 항목')).toBeInTheDocument();
      expect(conversationRequests).toBe(conversationsBefore);
    },
  );

  it.each(['summary', 'detail-404', 'conversation-403'] as const)(
    'W1: %s clears conversation cache immediately and removes old entry from DOM by the next timer without act',
    async (trigger) => {
      await openAndWaitReady();
      const convQuery = client.getQueryCache().find({ queryKey: ['voc-conversation', VOC_1, undefined], exact: true });
      expect(convQuery?.state.data).toBeDefined();

      const decidingDetail = deferred<Response>();
      if (trigger === 'summary') {
        detailAnswer = () => json(summaryEnvelope(VOC_1));
      } else if (trigger === 'detail-404') {
        detailAnswer = () => json({ code: 'not_found.record', message: 'gone' }, 404);
      } else {
        detailAnswer = (_p, init) => abortableResponse(decidingDetail, init?.signal);
        conversationAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);
      }

      const timerCheck = deferred<{ emptyAtCacheChange: boolean; entryInDomAtNextTimer: boolean }>();
      let sawEmpty = false;
      const unsub = client.getQueryCache().subscribe((event) => {
        if (sawEmpty || event.query !== convQuery) return;
        if (convQuery.state.data !== undefined) return;
        sawEmpty = true;
        const emptyAtCacheChange = convQuery.state.data === undefined;
        queueMicrotask(() => {
          setTimeout(() => {
            timerCheck.resolve({
              emptyAtCacheChange,
              entryInDomAtNextTimer: screen.queryByText('공개 대화 항목') !== null,
            });
          }, 0);
        });
      });

      try {
        const targetKey =
          trigger === 'conversation-403' ? (['voc-conversation', VOC_1, undefined] as const) : (['voc', VOC_1] as const);
        void client.refetchQueries({ queryKey: targetKey, exact: true });

        const result = await timerCheck.promise;
        expect(result.emptyAtCacheChange).toBe(true);
        expect(result.entryInDomAtNextTimer).toBe(false);
      } finally {
        unsub();
        decidingDetail.resolve(json({ code: 'permission.denied', message: 'denied' }, 403));
      }
    },
  );
});
