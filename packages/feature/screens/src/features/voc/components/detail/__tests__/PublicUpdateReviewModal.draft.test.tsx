import type { ConversationEntry, VocDetailEnvelope } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

configure({ asyncUtilTimeout: 2000 });

vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  type Doc = import('@ap/ui').TipTapDoc;
  const textOf = (doc: Doc | null | undefined) =>
    (doc as { content?: { content?: { text?: string }[] }[] } | null | undefined)?.content?.[0]
      ?.content?.[0]?.text ?? '';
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
import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { VocDetailPanel } from '../../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { tanstackHost } from '../../../../../test/host-adapters/lib/host/tanstack-host';

const VOC_ID = '11111111-1111-4111-8111-11111111111a';
const MS_ID = '33333333-3333-4333-8333-333333333333';
const ME_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_ACTOR_ID = '55555555-5555-4555-8555-555555555555';
const uid = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;

const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

function makeDetail(reporterId: string, timeline: ConversationEntry[]): VocDetailEnvelope {
  return {
    id: VOC_ID,
    display_id: 'VOC-11',
    title: '검토 초안 유지 대상 VOC',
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

type FetchHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function installFetch(handler: FetchHandler) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
    return handler(url, init);
  });
}

describe('PublicUpdateReviewModal draft preservation (C14)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['added', 'withdrawn', 'chosen-gone'] as const)(
    'handles review draft over a successful re-read when a candidate is %s',
    async (change) => {
      const client = createFeatureQueryClient();
      client.setQueryData(
        permissionCheckQueryKey({ capability: 'finding.read', managedSystemId: MS_ID }),
        { state: 'approved', decision: { allow: true } },
      );
      client.setQueryData(
        permissionCheckQueryKey({ capability: 'voc.triage', managedSystemId: MS_ID }),
        { state: 'approved', decision: { allow: true } },
      );

      const candidate = (n: number) => ({
        id: uid(n),
        source_type: 'task',
        source_id: uid(n + 50),
        summary: 's',
        created_at: '2026-07-22T01:00:00.000Z',
      });
      let items = change === 'withdrawn' ? [candidate(1), candidate(2)] : [candidate(1)];
      let reads = 0;
      installFetch((url) => {
        if (url === '/me') return json(SESSION);
        if (url.startsWith('/me/permissions/check')) {
          return json({ state: 'approved', decision: { allow: true } });
        }
        if (url === `/vocs/${VOC_ID}`) return json(makeDetail(OTHER_ACTOR_ID, []));
        if (url.endsWith('/public-update-candidates')) {
          reads += 1;
          return json({ items });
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

      fireEvent.click(await screen.findByTestId('public-update-review-button'));
      const box = await screen.findByRole('textbox', { name: '담당자 답변' });
      fireEvent.change(box, { target: { value: 'typed reply' } });
      fireEvent.change(screen.getByRole('textbox', { name: /사유/ }), {
        target: { value: 'typed reason' },
      });

      items =
        change === 'added'
          ? [candidate(2), candidate(1)]
          : change === 'withdrawn'
            ? [candidate(1)]
            : [candidate(2)];

      const before = reads;
      await act(async () => {
        await client.invalidateQueries({ queryKey: ['voc-public-update-candidates', VOC_ID] });
      });

      await waitFor(() => expect(reads).toBe(before + 1));
      await waitFor(() => expect(client.isFetching()).toBe(0));

      expect(screen.getByRole('textbox', { name: '담당자 답변' })).toHaveValue(
        change === 'chosen-gone' ? '' : 'typed reply',
      );
      expect(screen.getByRole('textbox', { name: /사유/ })).toHaveValue(
        change === 'chosen-gone' ? '' : 'typed reason',
      );
    },
  );

  it.each(['apply', 'dismiss'] as const)(
    'T15: disables fields while %s is pending and keeps typed text after failure',
    async (action) => {
      const client = createFeatureQueryClient();
      client.setQueryData(
        permissionCheckQueryKey({ capability: 'finding.read', managedSystemId: MS_ID }),
        { state: 'approved', decision: { allow: true } },
      );
      client.setQueryData(
        permissionCheckQueryKey({ capability: 'voc.triage', managedSystemId: MS_ID }),
        { state: 'approved', decision: { allow: true } },
      );

      let resolvePost!: (res: Response) => void;
      const postDeferred = new Promise<Response>((res) => {
        resolvePost = res;
      });
      const candidate = {
        id: uid(1),
        source_type: 'task',
        source_id: uid(51),
        summary: 's',
        created_at: '2026-07-22T01:00:00.000Z',
      };
      installFetch((url, init) => {
        if (url === '/me') return json(SESSION);
        if (url.startsWith('/me/permissions/check')) {
          return json({ state: 'approved', decision: { allow: true } });
        }
        if (url === `/vocs/${VOC_ID}`) return json(makeDetail(OTHER_ACTOR_ID, []));
        if (url.endsWith('/public-update-candidates')) return json({ items: [candidate] });
        if (init?.method === 'POST' && url.includes('/apply-public-update-candidate')) {
          return postDeferred;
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

      fireEvent.click(await screen.findByTestId('public-update-review-button'));
      const replyBox = await screen.findByRole('textbox', { name: '담당자 답변' });
      const reasonBox = screen.getByRole('textbox', { name: /사유/ });

      if (action === 'apply') {
        fireEvent.change(replyBox, { target: { value: '적용할 답변' } });
        fireEvent.click(screen.getByRole('combobox', { name: '공개 상태' }));
        fireEvent.click(await screen.findByRole('option', { name: '해결됨' }));
        fireEvent.click(screen.getByRole('button', { name: '담당자 답변 적용' }));
      } else {
        fireEvent.change(reasonBox, { target: { value: '해제 사유' } });
        fireEvent.click(screen.getByRole('button', { name: '기각' }));
      }

      await waitFor(() => {
        expect(replyBox).toBeDisabled();
        expect(reasonBox).toBeDisabled();
        expect(screen.getByRole('combobox', { name: '후보' })).toBeDisabled();
      });

      resolvePost(json({ code: 'internal.unexpected', message: 'boom' }, 500));

      await waitFor(() => expect(replyBox).toBeEnabled());
      expect(reasonBox).toBeEnabled();
      if (action === 'apply') {
        expect(replyBox).toHaveValue('적용할 답변');
      } else {
        expect(reasonBox).toHaveValue('해제 사유');
      }
    },
  );
});
