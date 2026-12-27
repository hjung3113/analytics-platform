import type { VocDetailEnvelope } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient, shouldRetryQuery } from '../../../../lib/query/query-client';
import { VocDetailPanel } from '../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { tanstackHost } from '../../../../test/host-adapters/lib/host/tanstack-host';

configure({ asyncUtilTimeout: 3000 });

const VOC_1 = '11111111-1111-4111-8111-11111111111a';
const ME = '44444444-4444-4444-8444-444444444444';
const MS = '33333333-3333-4333-8333-333333333333';
const ATTACH_ID = '55555555-5555-4555-8555-555555555555';

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

const detailEnvelope = (title: string): VocDetailEnvelope =>
  ({
    id: VOC_1,
    display_id: 'VOC-11',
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
    conversation_timeline: [],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachments: [],
    attachment_count: 0,
  }) as unknown as VocDetailEnvelope;

const SESSION = {
  actor: { id: ME, external_id: 'u1', email: 'me@x.test', display_name: '김운영', role_level: 'admin' },
  workspace_id: MS,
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
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('VOC conversation refusal upload survival with real RichEditor (#4845 T11)', () => {
  let client: ReturnType<typeof createFeatureQueryClient>;

  beforeEach(() => {
    client = createFeatureQueryClient();
    client.setDefaultOptions({ queries: { retry: shouldRetryQuery, retryDelay: 10 } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    client.clear();
  });

  it('T11: keeps held upload progress across readable recovery and sends the uploaded attachment once in the POST body', async () => {
    const uploadGate = deferred<Response>();
    const decidingDetail = deferred<Response>();
    let uploadRequests = 0;
    let postedBody: Record<string, unknown> | null = null;
    let detailPhase: 'initial' | 'deciding' = 'initial';
    let convPhase: 'initial' | 'refuse' | 'recovered' = 'initial';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (path === '/me') return json(SESSION);
        if (path === '/actors?workspace=current') return json({ actors: [] });
        if (path === '/analytics-areas') return json({ items: [] });
        if (path.startsWith('/me/permissions/check')) return json({ state: 'approved', decision: { allow: true } });
        if (path.startsWith(`/vocs/${VOC_1}/public-update-candidates`)) return json({ items: [] });
        if (path === '/attachments' && method === 'POST') {
          uploadRequests += 1;
          return uploadGate.promise;
        }
        if (path === `/vocs/${VOC_1}/public-updates` && method === 'POST') {
          postedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          return json(
            {
              public_update: {
                id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000099',
                voc_id: VOC_1,
                body_rich_content: doc('첨부 답변'),
                reporter_facing_status_before: 'reviewing',
                reporter_facing_status_after: 'reviewing',
                skip_public_update: false,
                skip_reason: null,
                created_at: '2026-07-22T02:00:00.000Z',
              },
              voc: detailEnvelope('첫 번째 VOC'),
            },
            201,
          );
        }
        if (path.startsWith(`/vocs/${VOC_1}/conversation`)) {
          if (convPhase === 'refuse') return json({ code: 'permission.denied', message: 'denied' }, 403);
          return json({ items: [], page: { has_more: false } });
        }
        if (path === `/vocs/${VOC_1}` && method === 'GET') {
          return detailPhase === 'initial' ? json(detailEnvelope('첫 번째 VOC')) : decidingDetail.promise;
        }
        return json({ items: [] });
      }),
    );

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <VocDetailPanel vocId={VOC_1} onClose={() => undefined} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByRole('heading', { name: '첫 번째 VOC' })).toBeInTheDocument());

    // Type into the real TipTap RichEditor so publish is enabled once upload settles
    const editorEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('.ProseMirror');
      if (!el) throw new Error('ProseMirror editor not mounted');
      return el;
    });
    await act(async () => {
      editorEl.innerHTML = '<p>첨부 답변</p>';
      fireEvent.input(editorEl);
    });

    // Start an attachment upload through the real PublicUpdateComposer dropzone
    const fileInput = screen.getByTestId('public-update-attachment-dropzone-input') as HTMLInputElement;
    const file = new File(['hello'], 'evidence.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => expect(uploadRequests).toBe(1));
    expect(screen.getByText('evidence.txt')).toBeInTheDocument();

    // Conversation 403 while upload is still held -> deciding detail answers readable -> recovery
    detailPhase = 'deciding';
    convPhase = 'refuse';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-conversation', VOC_1] });
    });

    // Conversation entered loading (deciding) while upload progress row survives
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('대화 불러오는 중'));
    expect(screen.getByText('evidence.txt')).toBeInTheDocument();

    convPhase = 'recovered';
    decidingDetail.resolve(json(detailEnvelope('첫 번째 VOC')));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());

    // Progress row still survives after readable recovery, still 1 upload request
    expect(screen.getByText('evidence.txt')).toBeInTheDocument();
    expect(uploadRequests).toBe(1);

    // Resolve the held upload response
    uploadGate.resolve(
      json(
        {
          id: ATTACH_ID,
          name: 'evidence.txt',
          mime_type: 'text/plain',
          size_bytes: 5,
          uploaded_by_actor_id: ME,
          created_at: '2026-07-22T02:00:00.000Z',
        },
        201,
      ),
    );

    // Wait until upload finishes and submit button is enabled
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));

    await waitFor(() => expect(postedBody).not.toBeNull());
    expect((postedBody as Record<string, unknown> | null)?.attachment_ids).toEqual([ATTACH_ID]);
    expect(uploadRequests).toBe(1);
  });
});
