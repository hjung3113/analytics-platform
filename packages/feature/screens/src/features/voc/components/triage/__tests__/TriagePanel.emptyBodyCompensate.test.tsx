// TriagePanel.emptyBodyCompensate.test.tsx — codex REV-3 Cluster Y
//
// Finding: `apiClient` returns `undefined` for an empty 200 body. The current
// compensate path reads `output.updated_at` when `output !== null`. If the
// PATCH responds with an empty body, `output` is `undefined`, and the strict
// `typeof output?.updated_at === 'string'` guard already in place falls back
// to the stale snapshot.ifMatch — which then 409s.
//
// Required behavior: when the first PATCH response carries no fresh
// `updated_at`, the hook must refetch `['voc', vocId]` and use the fresh
// `updated_at` from that envelope as the If-Match for the compensating PATCH.
// Throwing on `undefined` (the old breakage) is not acceptable either.

import {
  noticeHost,
  noticeMessages,
  registerNoticeHost,
  undoNoticeRenderer,
} from '../../../../../test/notice-host';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [], total: 0 })),
}));

let capturedToastRenderer: ((id: string | number) => React.ReactNode) | null = null;
let toastHostEl: HTMLElement | null = null;

beforeEach(() => {
  noticeHost.notify.mockReset();
  noticeHost.notify.mockImplementation((notice) => {
    capturedToastRenderer = undoNoticeRenderer(notice);
    return 'toast-id-clusterY';
  });
});
beforeAll(registerNoticeHost);

import type { VocListItem } from '@ap/feature-shared';
import { REFETCH_FAILURE_TOAST } from '../../../lib/triage-error-policy';
import { TriagePanel } from '../TriagePanel';
import { jsonResponse } from '../../../../../test/json-response';
import { makeQueryWrapper } from '../../../../../test/query-wrapper';

const ORIGINAL_UPDATED_AT = '2026-05-01T00:00:00.000Z';
const REFETCHED_UPDATED_AT = '2026-05-02T12:00:00.000Z';
const OTHER_VOC_ID = '00000000-0000-4000-8000-000000000098';

const MOCK_VOC: VocListItem = {
  id: '00000000-0000-4000-8000-000000000021',
  display_id: 'VOC-CY',
  title: 'REV-3 cluster Y',
  reporter_facing_status: 'received',
  severity: null,
  owner_user_id: null,
  owner_team_id: null,
  analytics_area_id: null,
  primary_managed_system_id: '00000000-0000-0000-0000-000000000099',
  reporter_id: '00000000-0000-0000-0000-000000000010',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-05-01T00:00:00.000Z',
  updated_at: ORIGINAL_UPDATED_AT,
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
};

function emptyResponse(): Response {
  return new Response('', { status: 200 });
}

function renderCapturedToast(container: HTMLElement): HTMLElement | null {
  if (!capturedToastRenderer) return null;
  const toastEl = document.createElement('div');
  toastEl.setAttribute('data-testid', 'rev3-Y-toast-host');
  container.appendChild(toastEl);
  toastHostEl = toastEl;
  const node = capturedToastRenderer('toast-id-clusterY');
  const { createRoot } = require('react-dom/client') as typeof import('react-dom/client');
  const root = createRoot(toastEl);
  act(() => {
    root.render(node as React.ReactElement);
  });
  return toastEl;
}

function clickSeverity() {
  const chips = screen.getAllByRole('button', { name: /낮음|중간|높음|심각/ });
  if (chips[0]) fireEvent.click(chips[0]);
}

function readHeader(init: RequestInit | undefined, name: string): string | undefined {
  const h = init?.headers;
  if (!h) return undefined;
  if (h instanceof Headers) return h.get(name) ?? h.get(name.toLowerCase()) ?? undefined;
  const obj = h as Record<string, string>;
  return obj[name] ?? obj[name.toLowerCase()];
}

describe('TriagePanel — empty-body compensate (REV-3 반복 VOC Y)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    capturedToastRenderer = null;
    if (toastHostEl?.parentNode) {
      toastHostEl.parentNode.removeChild(toastHostEl);
    }
    toastHostEl = null;
    vi.clearAllMocks();
    cleanup();
  });

  it('when PATCH success has empty body, compensate refetches the VOC and uses the fresh updated_at as If-Match (no throw)', async () => {
    const patchIfMatchHeaders: string[] = [];
    let vocDetailFetched = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      const url = typeof input === 'string' ? input : input.toString();

      if (method === 'GET') {
        const pathname = new URL(url, 'http://localhost').pathname;
        if (pathname.endsWith(`/vocs/${MOCK_VOC.id}`)) {
          vocDetailFetched += 1;
          // Distinct answers before and after the forward PATCH so a stale cache hit cannot pass.
          const afterPatch = patchIfMatchHeaders.length > 0;
          return jsonResponse({
            ...MOCK_VOC,
            triage_state: afterPatch ? 'triaged' : 'untriaged',
            updated_at: afterPatch ? REFETCHED_UPDATED_AT : ORIGINAL_UPDATED_AT,
            description_rich_content: null,
            next_actions: [],
            next_reporter_states: { allowed: [], forbidden: {} },
            linked_execution: { findingRef: null, taskRef: null },
            conversation_timeline: [],
            conversation_page: { has_more: false },
            permission_decisions: {},
            attachments: [],
          });
        }
        if (pathname.endsWith(`/vocs/${MOCK_VOC.id}/recommendations`)) {
          return jsonResponse({ available: false, reason: 'provider_disabled', candidates: [] });
        }
        return jsonResponse({ actors: [] });
      }

      if (method === 'PATCH') {
        const ifMatch = readHeader(init, 'If-Match');
        if (ifMatch !== undefined) patchIfMatchHeaders.push(ifMatch);
        // First PATCH: empty body (200 OK, no JSON).
        if (patchIfMatchHeaders.length === 1) return emptyResponse();
        // Compensating PATCH: succeed.
        return jsonResponse({
          id: MOCK_VOC.id,
          triage_state: 'untriaged',
          updated_at: '2026-05-03T00:00:00.000Z',
        });
      }
      return jsonResponse({});
    }) as typeof globalThis.fetch;

    const onOptimisticRestore = vi.fn();

    const Wrapper = makeQueryWrapper();
    const { baseElement } = render(
      <Wrapper>
        <TriagePanel
          voc={MOCK_VOC}
          onAct={vi.fn()}
          onOptimisticRemove={vi.fn()}
          onOptimisticRestore={onOptimisticRestore}
        />
      </Wrapper>,
    );

    // Settle the initial detail read before sending the forward PATCH so the cache is populated with ORIGINAL_UPDATED_AT.
    await screen.findByText('본문 없음');
    expect(vocDetailFetched).toBe(1);

    clickSeverity();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /분류 확정/i })).not.toBeDisabled();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /분류 확정/i }));
    });

    // First PATCH fired.
    await waitFor(() => expect(patchIfMatchHeaders.length).toBeGreaterThanOrEqual(1));
    expect(patchIfMatchHeaders[0]).toBe(ORIGINAL_UPDATED_AT);
    const readsBeforeUndo = vocDetailFetched;

    // Render undo toast and click 실행 취소
    expect(capturedToastRenderer).not.toBeNull();
    renderCapturedToast(baseElement);
    const undoBtn = await waitFor(() => {
      const el = baseElement.querySelector('[data-testid="rev3-Y-toast-host"] button');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    await act(async () => {
      fireEvent.click(undoBtn);
    });

    // After undo, compensate path must refetch the VOC detail (because the
    // first PATCH body was empty / lacked fresh updated_at) and fire a 2nd
    // PATCH using REFETCHED_UPDATED_AT as If-Match.
    await waitFor(() => expect(patchIfMatchHeaders.length).toBeGreaterThanOrEqual(2), {
      timeout: 3000,
    });
    expect(vocDetailFetched).toBeGreaterThan(readsBeforeUndo);
    expect(patchIfMatchHeaders[1]).toBe(REFETCHED_UPDATED_AT);

    // And — critically — the prior implementation would have thrown
    // `Cannot read properties of undefined (reading 'updated_at')` inside
    // compensateFn, propagating as an unhandled rejection. Verify the queue
    // got restored cleanly via onOptimisticRestore (the compensate success
    // path).
    await waitFor(() => {
      expect(onOptimisticRestore).toHaveBeenCalledWith(MOCK_VOC.id);
    });
  });

  it('when undo refetch returns another VOC id, neither caches it nor sends the second PATCH', async () => {
    const patchIfMatchHeaders: string[] = [];
    const otherEnvelope = {
      ...MOCK_VOC,
      id: OTHER_VOC_ID,
      display_id: 'VOC-OTHER',
      title: '다른 VOC',
      triage_state: 'triaged',
      updated_at: REFETCHED_UPDATED_AT,
      description_rich_content: null,
      next_actions: [],
      next_reporter_states: { allowed: [], forbidden: {} },
      linked_execution: { findingRef: null, taskRef: null },
      conversation_timeline: [],
      conversation_page: { has_more: false },
      permission_decisions: {},
      attachments: [],
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      const url = typeof input === 'string' ? input : input.toString();

      if (method === 'GET') {
        if (url.includes(`/vocs/${MOCK_VOC.id}`)) {
          return jsonResponse(otherEnvelope);
        }
        return jsonResponse({ actors: [] });
      }

      if (method === 'PATCH') {
        const ifMatch = readHeader(init, 'If-Match');
        if (ifMatch !== undefined) patchIfMatchHeaders.push(ifMatch);
        return emptyResponse();
      }
      return jsonResponse({});
    }) as typeof globalThis.fetch;

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const onOptimisticRestore = vi.fn();

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <TriagePanel
          voc={MOCK_VOC}
          onAct={vi.fn()}
          onOptimisticRemove={vi.fn()}
          onOptimisticRestore={onOptimisticRestore}
        />
      </QueryClientProvider>,
    );

    clickSeverity();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /분류 확정/i })).not.toBeDisabled();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /분류 확정/i }));
    });

    await waitFor(() => expect(patchIfMatchHeaders).toHaveLength(1));

    renderCapturedToast(container);
    const undoBtn = await waitFor(() => {
      const el = container.querySelector('[data-testid="rev3-Y-toast-host"] button');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    await act(async () => {
      fireEvent.click(undoBtn);
    });

    await waitFor(
      () => {
        expect(noticeMessages('error')).toContain(REFETCH_FAILURE_TOAST);
      },
      { timeout: 3000 },
    );

    expect(queryClient.getQueryData(['voc', MOCK_VOC.id])).toBeUndefined();
    expect(patchIfMatchHeaders).toHaveLength(1);
    expect(onOptimisticRestore).not.toHaveBeenCalled();
  });
});
