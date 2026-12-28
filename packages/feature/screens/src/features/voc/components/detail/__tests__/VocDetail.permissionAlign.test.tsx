import type { ConversationEntry, VocDetailEnvelope } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

configure({ asyncUtilTimeout: 2000 });

vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  type Doc = import('@ap/ui').TipTapDoc;
  const textOf = (doc: Doc | null | undefined) =>
    (doc as { content?: { content?: { text?: string }[] }[] } | null | undefined)?.content?.[0]?.content?.[0]?.text ?? '';
  return {
    ...actual,
    RichEditor: ({
      surface,
      value,
      onChange,
    }: {
      surface: string;
      value?: Doc | null;
      onChange?: (doc: Doc) => void;
    }) =>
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

import { permissionCheckQueryKey } from '../../../../../lib/cross-system/usePermissionCheckBridge';
import { vocConversationQueryKey, vocDetailQueryKey } from '../../../../../lib/cross-system/vocQueryKeys';
import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { tanstackHost } from '../../../../../test/host-adapters/lib/host/tanstack-host';
import { VocDetailPanel } from '../../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { ConversationTimeline } from '../ConversationTimeline';

const VOC_ID = '11111111-1111-4111-8111-11111111111a';
const MS_ID = '33333333-3333-4333-8333-333333333333';
const ME_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_ACTOR_ID = '55555555-5555-4555-8555-555555555555';
const uid = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;

const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

function makeEntry(
  id: string,
  kind: 'public_update' | 'reporter_reply' | 'internal_comment',
  actorId: string,
  text: string,
  createdAt: string,
  skipReason: string | null = null,
): ConversationEntry {
  return {
    id,
    kind,
    actor_id: actorId,
    created_at: createdAt,
    visibility: kind === 'internal_comment' ? 'internal' : kind === 'reporter_reply' ? 'reporter' : 'public',
    body_rich_content: doc(text),
    attachments: [],
    ...(kind === 'public_update'
      ? {
          reporter_facing_status_before: 'received',
          reporter_facing_status_after: 'reviewing',
          skip_public_update: skipReason !== null,
          skip_reason: skipReason,
        }
      : {}),
  } as unknown as ConversationEntry;
}

function makeDetail(reporterId: string, timeline: ConversationEntry[]): VocDetailEnvelope {
  return {
    id: VOC_ID,
    display_id: 'VOC-11',
    title: '권한 정렬 대상 VOC',
    primary_managed_system_id: MS_ID,
    analytics_area_id: null,
    reporter_id: reporterId,
    owner_user_id: null,
    owner_team_id: null,
    severity: 'high',
    reporter_facing_status: 'reviewing',
    triage_state: 'untriaged',
    review_postponed_at: '2026-07-22T02:00:00.000Z',
    follow_up: {
      decision: null,
      can_record: true,
      can_withdraw: false,
    },
    source_context: 'direct_use',
    created_at: '2026-07-20T00:00:00.000Z',
    updated_at: '2026-07-22T00:00:00.000Z',
    similar_count: 0,
    similar: { items: [] },
    description_rich_content: doc('본문 내용'),
    next_actions: [],
    next_reporter_states: { allowed: ['resolved'], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: timeline,
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachments: [],
    attachment_count: 0,
  } as unknown as VocDetailEnvelope;
}

const SESSION = {
  actor: {
    id: ME_ID,
    external_id: 'dev-1',
    email: 'dev@x.test',
    display_name: '김개발',
    role_level: 'developer',
  },
  workspace_id: MS_ID,
};

const HOST: HostSeam = {
  ...tanstackHost,
  useTitle: () => undefined,
  Link: ({ children }) => <a href="/">{children}</a>,
  useNavigate: () => () => undefined,
  useSearch: () => ({}),
  useHere: () => '/vocs',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type FetchHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function installFetch(handler: FetchHandler) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
    return handler(url, init);
  });
}

describe('loaded values follow the current permission', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    [1, () => json({ state: 'request_access', decision: { allow: false, reason: 'grant_revoked' } })],
    [2, () => json({ code: 'permission.denied', message: 'denied' }, 403)],
  ] as const)(
    'loaded values follow the current permission (%s)',
    async (_, deniedCheckResponse) => {
      const publicEntry = makeEntry(uid(1), 'public_update', OTHER_ACTOR_ID, '공개 안내 문구', '2026-07-22T01:00:00.000Z', '내부 생략 사유');
      const inlineReply = makeEntry(uid(2), 'reporter_reply', OTHER_ACTOR_ID, '상세 신고자 답글', '2026-07-22T01:05:00.000Z');
      const internalEntry = makeEntry(uid(3), 'internal_comment', ME_ID, '내부 메모 문구', '2026-07-22T01:10:00.000Z');
      const pageReply = makeEntry(uid(4), 'reporter_reply', OTHER_ACTOR_ID, '페이지 신고자 답글', '2026-07-22T00:30:00.000Z');

      const fullDetail = makeDetail(OTHER_ACTOR_ID, [internalEntry, inlineReply, publicEntry]);
      const fullPage = { items: [inlineReply, publicEntry, pageReply], page: { has_more: false } };
      const internalPage = { items: [internalEntry], page: { has_more: false } };

      let checkState: 'approved' | 'denied' = 'approved';
      let detailCalls = 0;
      let convCalls = 0;
      const pendingOldDetail = deferred<Response>();
      const pendingOldConv = deferred<Response>();
      const pendingFreshDetail = deferred<VocDetailEnvelope>();
      const pendingFreshConv = deferred<{ items: ConversationEntry[]; page: { has_more: boolean } }>();

      installFetch((url) => {
        if (url === '/me') return json(SESSION);
        if (url.startsWith('/actors')) return json({ items: [] });
        if (url.startsWith('/analytics-areas')) return json({ items: [] });
        if (url.includes('/public-update-review-candidates')) return json({ items: [] });
        if (url.startsWith('/me/permissions/check')) {
          return checkState === 'approved'
            ? json({ state: 'approved', decision: { allow: true, reason: 'grant' } })
            : deniedCheckResponse();
        }
        if (url === `/vocs/${VOC_ID}`) {
          detailCalls += 1;
          if (detailCalls === 1) return json(fullDetail);
          if (detailCalls === 2) return pendingOldDetail.promise;
          return pendingFreshDetail.promise.then((body) => json(body));
        }
        if (url.startsWith(`/vocs/${VOC_ID}/conversation`)) {
          if (url.includes('kind=internal_comment')) return json(internalPage);
          convCalls += 1;
          if (convCalls === 1) return json(fullPage);
          if (convCalls === 2) return pendingOldConv.promise;
          return pendingFreshConv.promise.then((body) => json(body));
        }
        return json({ items: [] });
      });

      const client = createFeatureQueryClient();
      render(
        <QueryClientProvider client={client}>
          <HostSeamProvider value={HOST}>
            <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
          </HostSeamProvider>
        </QueryClientProvider>,
      );

      expect(await screen.findByText('공개 안내 문구')).toBeInTheDocument();
      expect(await screen.findByText('상세 신고자 답글')).toBeInTheDocument();
      expect(await screen.findByText('페이지 신고자 답글')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: '내부' })).toBeInTheDocument();

      client.setQueryData(vocConversationQueryKey(VOC_ID, 'internal_comment'), {
        pages: [internalPage],
        pageParams: [''],
      });

      act(() => {
        void client.invalidateQueries({ queryKey: vocDetailQueryKey(VOC_ID), exact: true });
        void client.invalidateQueries({ queryKey: vocConversationQueryKey(VOC_ID, undefined), exact: true });
      });
      await waitFor(() => {
        expect(detailCalls).toBe(2);
        expect(convCalls).toBe(2);
      });

      checkState = 'denied';
      await act(async () => {
        await client.invalidateQueries({
          queryKey: permissionCheckQueryKey({ capability: 'voc.triage', managedSystemId: MS_ID }),
          exact: true,
        });
      });

      await waitFor(() => {
        expect(screen.queryByRole('tab', { name: '내부' })).not.toBeInTheDocument();
        expect(detailCalls).toBe(3);
        expect(convCalls).toBe(3);
      });
      expect(client.getQueryData(vocConversationQueryKey(VOC_ID, 'internal_comment'))).toBeUndefined();

      const lateDetailEntry = makeEntry(
        uid(9),
        'reporter_reply',
        OTHER_ACTOR_ID,
        '늦게 온 상세 신고자 답글',
        '2026-07-22T01:12:00.000Z',
      );
      const latePageEntry = makeEntry(
        uid(10),
        'reporter_reply',
        OTHER_ACTOR_ID,
        '늦게 온 페이지 신고자 답글',
        '2026-07-22T01:13:00.000Z',
      );
      await act(async () => {
        pendingOldDetail.resolve(json(makeDetail(OTHER_ACTOR_ID, [lateDetailEntry, publicEntry])));
        pendingOldConv.resolve(json({ items: [latePageEntry, publicEntry], page: { has_more: false } }));
        await Promise.resolve();
      });

      expect(screen.queryByText('늦게 온 상세 신고자 답글')).not.toBeInTheDocument();
      expect(screen.queryByText('늦게 온 페이지 신고자 답글')).not.toBeInTheDocument();
      expect(screen.getByText('상세 신고자 답글')).toBeInTheDocument();
      expect(screen.getByText('페이지 신고자 답글')).toBeInTheDocument();

      const reducedPublic = { ...publicEntry, skip_reason: null };
      const reducedDetail = {
        ...makeDetail(OTHER_ACTOR_ID, [reducedPublic]),
        review_postponed_at: null,
        follow_up: { decision: null, can_record: false, can_withdraw: false },
      };
      const reducedPage = { items: [reducedPublic], page: { has_more: false } };

      await act(async () => {
        pendingFreshDetail.resolve(reducedDetail);
        pendingFreshConv.resolve(reducedPage);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen.queryByText('상세 신고자 답글')).not.toBeInTheDocument();
        expect(screen.queryByText('페이지 신고자 답글')).not.toBeInTheDocument();
      });
      expect(screen.getByText('공개 안내 문구')).toBeInTheDocument();
      const cachedDetail = client.getQueryData<VocDetailEnvelope>(vocDetailQueryKey(VOC_ID));
      expect(cachedDetail?.conversation_timeline.map((e) => e.id)).toEqual([uid(1)]);
      expect(cachedDetail?.conversation_timeline[0]?.skip_reason).toBeNull();
      expect(cachedDetail?.review_postponed_at).toBeNull();
      expect(cachedDetail?.follow_up?.can_record).toBe(false);
      expect(cachedDetail?.follow_up?.can_withdraw).toBe(false);
      const cachedPublicPages = client.getQueryData<{ pages: { items: ConversationEntry[] }[] }>(
        vocConversationQueryKey(VOC_ID, undefined),
      );
      expect(cachedPublicPages?.pages[0]?.items.map((e) => e.id)).toEqual([uid(1)]);
      expect(cachedPublicPages?.pages[0]?.items[0]?.skip_reason).toBeNull();
    },
  );

  it('loaded values follow the current permission', async () => {
    const publicEntry = makeEntry(uid(1), 'public_update', OTHER_ACTOR_ID, '공개 안내 문구', '2026-07-22T01:00:00.000Z', '내부 사유');
    const ownReply = makeEntry(uid(2), 'reporter_reply', ME_ID, '내 신고자 답글', '2026-07-22T01:05:00.000Z');
    const otherReply = makeEntry(uid(3), 'reporter_reply', OTHER_ACTOR_ID, '다른 신고자 답글', '2026-07-22T01:06:00.000Z');
    const internalEntry = makeEntry(uid(4), 'internal_comment', ME_ID, '내부 코멘트', '2026-07-22T01:10:00.000Z');

    const fullDetail = makeDetail(ME_ID, [internalEntry, otherReply, ownReply, publicEntry]);
    const fullPage = { items: [otherReply, ownReply, publicEntry], page: { has_more: false } };

    let checkState: 'approved' | 'denied' = 'approved';
    let detailCalls = 0;
    let convCalls = 0;
    const pendingFreshDetail = deferred<Response>();
    const pendingFreshConv = deferred<Response>();

    installFetch((url) => {
      if (url === '/me') return json(SESSION);
      if (url.startsWith('/actors')) return json({ items: [] });
      if (url.startsWith('/analytics-areas')) return json({ items: [] });
      if (url.includes('/public-update-review-candidates')) return json({ items: [] });
      if (url.startsWith('/me/permissions/check')) {
        return checkState === 'approved'
          ? json({ state: 'approved', decision: { allow: true, reason: 'grant' } })
          : json({ state: 'request_access', decision: { allow: false, reason: 'grant_revoked' } });
      }
      if (url === `/vocs/${VOC_ID}`) {
        detailCalls += 1;
        return detailCalls === 1 ? json(fullDetail) : pendingFreshDetail.promise;
      }
      if (url.startsWith(`/vocs/${VOC_ID}/conversation`)) {
        convCalls += 1;
        return convCalls === 1 ? json(fullPage) : pendingFreshConv.promise;
      }
      return json({ items: [] });
    });

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('내 신고자 답글')).toBeInTheDocument();
    expect(await screen.findByText('다른 신고자 답글')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: /신고자 답글/ }));
    const replyEditor = await screen.findByTestId('editor-reporter-reply');
    replyEditor.focus();
    fireEvent.change(replyEditor, { target: { value: '작성 중인 답글 초안' } });
    expect(document.activeElement).toBe(replyEditor);

    checkState = 'denied';
    await act(async () => {
      await client.invalidateQueries({
        queryKey: permissionCheckQueryKey({ capability: 'voc.triage', managedSystemId: MS_ID }),
        exact: true,
      });
    });

    await waitFor(() => {
      expect(detailCalls).toBe(2);
      expect(convCalls).toBe(2);
    });
    expect(screen.getByTestId('editor-reporter-reply')).toHaveValue('작성 중인 답글 초안');
    expect(document.activeElement).toBe(screen.getByTestId('editor-reporter-reply'));

    await act(async () => {
      pendingFreshDetail.resolve(json(makeDetail(ME_ID, [ownReply, publicEntry])));
      pendingFreshConv.resolve(json({ items: [ownReply, publicEntry], page: { has_more: false } }));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.queryByText('다른 신고자 답글')).not.toBeInTheDocument();
    });
    expect(screen.getByText('공개 안내 문구')).toBeInTheDocument();
    expect(screen.getByText('내 신고자 답글')).toBeInTheDocument();
    expect(screen.getByTestId('editor-reporter-reply')).toHaveValue('작성 중인 답글 초안');
    expect(document.activeElement).toBe(screen.getByTestId('editor-reporter-reply'));

    const cachedDetail = client.getQueryData<VocDetailEnvelope>(vocDetailQueryKey(VOC_ID));
    expect(cachedDetail?.conversation_timeline.map((e) => e.id)).toEqual([uid(2), uid(1)]);
    const cachedPublicPages = client.getQueryData<{ pages: { items: ConversationEntry[] }[] }>(
      vocConversationQueryKey(VOC_ID, undefined),
    );
    expect(cachedPublicPages?.pages[0]?.items.map((e) => e.id)).toEqual([uid(2), uid(1)]);
  });

  it('loaded values follow the current permission', async () => {
    const publicEntry = makeEntry(uid(1), 'public_update', OTHER_ACTOR_ID, '공개 안내 문구', '2026-07-22T01:00:00.000Z');
    const inlineReply = makeEntry(uid(2), 'reporter_reply', OTHER_ACTOR_ID, '상세 신고자 답글', '2026-07-22T01:05:00.000Z');
    const fullDetail = makeDetail(OTHER_ACTOR_ID, [inlineReply, publicEntry]);
    const fullPage = { items: [inlineReply, publicEntry], page: { has_more: false } };

    const pendingCheck = deferred<Response>();
    let detailCalls = 0;

    installFetch((url) => {
      if (url === '/me') return json(SESSION);
      if (url.startsWith('/actors')) return json({ items: [] });
      if (url.startsWith('/analytics-areas')) return json({ items: [] });
      if (url.includes('/public-update-review-candidates')) return json({ items: [] });
      if (url.startsWith('/me/permissions/check')) return pendingCheck.promise;
      if (url === `/vocs/${VOC_ID}`) {
        detailCalls += 1;
        return json(fullDetail);
      }
      if (url.startsWith(`/vocs/${VOC_ID}/conversation`)) return json(fullPage);
      return json({ items: [] });
    });

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('공개 안내 문구')).toBeInTheDocument();
    expect(screen.getByText('상세 신고자 답글')).toBeInTheDocument();
    expect(detailCalls).toBe(1);

    await act(async () => {
      pendingCheck.resolve(json({ code: 'internal_error', message: 'temporary' }, 500));
      await Promise.resolve();
    });

    expect(screen.getByText('상세 신고자 답글')).toBeInTheDocument();
    expect(
      client.getQueryData<VocDetailEnvelope>(vocDetailQueryKey(VOC_ID))?.conversation_timeline.map((e) => e.id),
    ).toEqual([uid(2), uid(1)]);
    expect(detailCalls).toBe(1);
  });

  it('loaded values follow the current permission', () => {
    const publicEntry = makeEntry(uid(1), 'public_update', OTHER_ACTOR_ID, '공개 안내 문구', '2026-07-22T01:00:00.000Z');
    const detail = makeDetail(OTHER_ACTOR_ID, [publicEntry]);

    const client = createFeatureQueryClient();
    client.setQueryData(vocConversationQueryKey(VOC_ID, undefined), {
      pages: [{ items: [publicEntry], page: { has_more: false } }],
      pageParams: [''],
    });

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <ConversationTimeline
            voc={detail}
            canTriage={false}
            meActor={SESSION.actor}
          />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByText('공개 안내 문구')).toBeInTheDocument();
  });

  it('loaded values follow the current permission', () => {
    const item = makeEntry(uid(1), 'public_update', OTHER_ACTOR_ID, '공개 안내 문구', '2026-07-22T01:00:00.000Z');
    const reply = makeEntry(uid(2), 'reporter_reply', OTHER_ACTOR_ID, '확인한 답글 문구', '2026-07-22T01:05:00.000Z');
    const fullVoc = makeDetail(OTHER_ACTOR_ID, [reply, item]);
    const reducedVoc = makeDetail(OTHER_ACTOR_ID, [item]);
    const client = createFeatureQueryClient();
    const view = (voc: VocDetailEnvelope, allowed: boolean) => (
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <ConversationTimeline voc={voc} canTriage={allowed} meActor={SESSION.actor} />
        </HostSeamProvider>
      </QueryClientProvider>
    );
    installFetch(() => json({ items: [], page: { has_more: false } }));
    const { rerender } = render(view(fullVoc, true));
    const replyEntry = screen.getByText('확인한 답글 문구').closest<HTMLElement>('[tabindex="-1"]');
    const publicEntry = screen.getByText('공개 안내 문구').closest<HTMLElement>('[tabindex="-1"]');
    expect(replyEntry).not.toBeNull();
    expect(publicEntry).not.toBeNull();
    replyEntry?.focus();
    expect(replyEntry).toHaveFocus();
    rerender(view(reducedVoc, false));
    expect(publicEntry).toHaveFocus();
  });

  it('loaded values follow the current permission (1)', () => {
    const item = makeEntry(uid(1), 'public_update', OTHER_ACTOR_ID, '공개 안내 문구', '2026-07-22T01:00:00.000Z');
    const reply = makeEntry(uid(2), 'reporter_reply', OTHER_ACTOR_ID, '확인한 답글 문구', '2026-07-22T01:05:00.000Z');
    const client = createFeatureQueryClient();
    const check = permissionCheckQueryKey({ capability: 'voc.triage', managedSystemId: MS_ID });
    const detailKey = vocDetailQueryKey(VOC_ID);
    const conversationKey = vocConversationQueryKey(VOC_ID, undefined);
    const previousPage = { has_more: true, cursor: 'first-cursor' };
    client.setQueryData(detailKey, { ...makeDetail(OTHER_ACTOR_ID, [reply, item]), conversation_page: previousPage });
    client.setQueryData(conversationKey, {
      pages: [{ items: [item], page: previousPage }, { items: [reply], page: previousPage }],
      pageParams: ['', 'old-cursor'],
    });
    client.setQueryData(check, { state: 'approved', decision: { allow: true } });
    client.setQueryData(check, { state: 'request_access', decision: { allow: false } });

    expect(client.getQueryData(detailKey)).toBeUndefined();
    expect(client.getQueryData(conversationKey)).toBeUndefined();
    client.clear();
  });

  it('loaded values follow the current permission (2)', async () => {
    const client = createFeatureQueryClient();
    const key = permissionCheckQueryKey({ capability: 'voc.triage', managedSystemId: MS_ID });
    const pendingUpload = deferred<Response>();
    const pendingRead = deferred<Response>();
    const voc = makeDetail(ME_ID, []);
    client.setQueryData(key, { state: 'approved', decision: { allow: true } });
    let pending = false;
    let uploads = 0;
    installFetch((url, init) => {
      if (url === '/me') return json(SESSION);
      if (url === `/vocs/${VOC_ID}`) return pending ? pendingRead.promise : json(voc);
      if (url.includes('/attachments') && init?.method === 'POST') {
        uploads += 1;
        return pendingUpload.promise;
      }
      return json({ items: [], page: { has_more: false } });
    });

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /신고자 답글/ }));
    const editor = await screen.findByTestId('editor-reporter-reply');
    const fileInput = screen.getByTestId('reporter-reply-attachment-dropzone-input');
    fireEvent.change(fileInput, { target: { files: [new File(['sample'], 'sample.txt', { type: 'text/plain' })] } });
    expect(await screen.findByText('sample.txt')).toBeInTheDocument();
    await waitFor(() => expect(uploads).toBe(1));
    fireEvent.change(editor, { target: { value: '작성 중인 답글' } });
    editor.focus();

    pending = true;
    act(() => { client.setQueryData(key, { state: 'request_access', decision: { allow: false } }); });
    await waitFor(() => expect(screen.queryByRole('tab', { name: '내부' })).not.toBeInTheDocument());
    expect(editor).toHaveValue('작성 중인 답글');
    expect(editor).toHaveFocus();
    expect(screen.getByText('sample.txt')).toBeInTheDocument();
    expect(uploads).toBe(1);
  });

  it('transitions the open review dialog to refusal on a 403 candidate response', async () => {
    const client = createFeatureQueryClient();
    const key = permissionCheckQueryKey({ capability: 'voc.triage', managedSystemId: MS_ID });
    const candidatesKey = ['voc-public-update-candidates', VOC_ID];
    const pending = deferred<Response>();
    let allowed = true;
    client.setQueryData(key, { state: 'approved', decision: { allow: true } });
    installFetch((url) => {
      if (url === '/me') return json(SESSION);
      if (url === `/vocs/${VOC_ID}`) return json(makeDetail(OTHER_ACTOR_ID, []));
      if (url.endsWith('/public-update-candidates')) {
        return allowed ? json({ items: [{
          id: uid(1), source_type: 'task', source_id: uid(2), summary: '확인할 후보',
          created_at: '2026-07-22T01:00:00.000Z',
        }] }) : pending.promise;
      }
      return json({ items: [], page: { has_more: false } });
    });
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    const trigger = await screen.findByTestId('public-update-review-button');
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('배포된 Task 후보');

    allowed = false;
    act(() => { client.setQueryData(key, { state: 'request_access', decision: { allow: false } }); });
    await act(async () => {
      pending.resolve(json({ code: 'permission.denied', message: 'denied' }, 403));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(client.getQueryData(candidatesKey)).toBeUndefined();
      expect(screen.queryByTestId('public-update-review-button')).not.toBeInTheDocument();
      expect(screen.getByRole('dialog')).toHaveTextContent('후보 목록을 불러오지 못했습니다.');
    });
    expect(screen.getByRole('dialog')).not.toHaveTextContent('배포된 Task 후보');
  });

  it('hands focus back to the conversation anchor when Escape closes the review dialog after its trigger leaves', async () => {
    const client = createFeatureQueryClient();
    const key = permissionCheckQueryKey({ capability: 'voc.triage', managedSystemId: MS_ID });
    let allowed = true;
    client.setQueryData(key, { state: 'approved', decision: { allow: true } });
    installFetch((url) => {
      if (url === '/me') return json(SESSION);
      if (url === `/vocs/${VOC_ID}`) return json(makeDetail(OTHER_ACTOR_ID, []));
      if (url.endsWith('/public-update-candidates')) {
        return allowed
          ? json({ items: [{
              id: uid(1), source_type: 'task', source_id: uid(2), summary: '확인할 후보',
              created_at: '2026-07-22T01:00:00.000Z',
            }] })
          : json({ code: 'permission.denied', message: 'denied' }, 403);
      }
      return json({ items: [], page: { has_more: false } });
    });
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    const trigger = await screen.findByTestId('public-update-review-button');
    trigger.focus();
    fireEvent.click(trigger);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    allowed = false;
    act(() => { client.setQueryData(key, { state: 'request_access', decision: { allow: false } }); });
    await waitFor(() => {
      expect(screen.queryByTestId('public-update-review-button')).not.toBeInTheDocument();
    });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(document.activeElement).toHaveAttribute('data-anchor', 'conversation');
    });
  });

});
