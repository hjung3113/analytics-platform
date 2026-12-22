// TriagePanel.compensateSnapshot.test.tsx — codex REV-1 P1-#3
//
// Finding: snapshot() captures the staged panelState (the new severity / owner
// / AA the user just selected) instead of the prior VOC values. After undo,
// the compensating PATCH writes the SAME staged values back with
// triage_state='untriaged' — leaving the VOC's severity/owner/AA permanently
// mutated even though the user "undid" the triage.
//
// Fix: snapshot from voc.severity, voc.owner_user_id, voc.owner_team_id,
// voc.analytics_area_id at the moment confirm fires.

import { noticeHost, registerNoticeHost, undoNoticeRenderer } from '../../../../../test/notice-host';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [], total: 0 })),
}));

let capturedToastRenderer: ((id: string | number) => React.ReactNode) | null = null;

beforeEach(() =>
  noticeHost.notify.mockImplementation((notice) => {
    capturedToastRenderer = undoNoticeRenderer(notice);
    return 'toast-id-compensate-snap';
  }),
);
beforeAll(registerNoticeHost);

import type { VocListItem } from '@ap/feature-shared';
import { TriagePanel } from '../TriagePanel';
import { configureApiClient } from '../../../../../lib/api/client';
import { jsonResponse } from '../../../../../test/json-response';
import { makeQueryWrapper } from '../../../../../test/query-wrapper';

// VOC with PRIOR values already populated — the user is re-triaging.
const PRIOR_VOC: VocListItem = {
  id: '00000000-0000-4000-8000-000000000013',
  display_id: 'VOC-R3',
  title: 'REV-1 P1-3',
  reporter_facing_status: 'received',
  severity: 'low', // prior severity
  owner_user_id: '00000000-0000-0000-0000-000000000aaa', // prior owner
  owner_team_id: null,
  analytics_area_id: '00000000-0000-0000-0000-000000000bbb', // prior AA
  primary_managed_system_id: '00000000-0000-0000-0000-000000000099',
  reporter_id: '00000000-0000-0000-0000-000000000010',
  triage_state: 'triaged',
  source_context: 'direct_use',
  created_at: '2026-05-01T00:00:00.000Z',
  updated_at: '2026-05-01T00:00:00.000Z',
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
};

function renderCapturedToast(container: HTMLElement): HTMLElement | null {
  if (!capturedToastRenderer) return null;
  const toastEl = document.createElement('div');
  toastEl.setAttribute('data-testid', 'rev1-snap-toast-host');
  container.appendChild(toastEl);
  const node = capturedToastRenderer('toast-id-compensate-snap');
  const { createRoot } = require('react-dom/client') as typeof import('react-dom/client');
  const root = createRoot(toastEl);
  act(() => {
    root.render(node as React.ReactElement);
  });
  return toastEl;
}

describe('TriagePanel — compensating PATCH payload (REV-1 #3)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    capturedToastRenderer = null;
    configureApiClient({ basePath: '' });
    vi.restoreAllMocks();
  });

  it('compensating PATCH (settled undo) restores the PRIOR voc values, not the staged panel values', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'PATCH' && init?.body) {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        requests.push({ url, body });
      }
      // GET /actors etc. — return an empty actor list for the picker.
      if (method === 'GET') {
        return jsonResponse({ actors: [] });
      }
      return jsonResponse({
        id: PRIOR_VOC.id,
        triage_state: 'triaged',
        updated_at: '2026-05-02T00:00:00.000Z',
      });
    }) as typeof globalThis.fetch;

    const Wrapper = makeQueryWrapper();
    const { baseElement } = render(
      <Wrapper>
        <TriagePanel
          voc={PRIOR_VOC}
          onAct={vi.fn()}
          onOptimisticRemove={vi.fn()}
          onOptimisticRestore={vi.fn()}
        />
      </Wrapper>,
    );

    // User stages a NEW severity (different from prior 'low')
    const highChip = screen.getByRole('button', { name: /^높음$/ });
    fireEvent.click(highChip);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /분류 확정/i })).not.toBeDisabled();
    });

    // Confirm
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /분류 확정/i }));
    });

    await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(1));

    // First PATCH carries staged values (severity: 'high')
    expect(requests[0]?.body.severity).toBe('high');
    expect(requests[0]?.body.triage_state).toBe('triaged');

    // Render the undo toast and click 실행 취소
    expect(capturedToastRenderer).not.toBeNull();
    renderCapturedToast(baseElement);
    const undoBtn = await waitFor(() => {
      const el = baseElement.querySelector('[data-testid="rev1-snap-toast-host"] button');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    await act(async () => {
      fireEvent.click(undoBtn);
    });

    await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(2), { timeout: 3000 });

    // Compensating PATCH must restore the PRIOR values, not the staged ones.
    const comp = requests[1];
    expect(comp).toBeTruthy();
    expect(comp?.body.triage_state).toBe('triaged');
    expect(comp?.body.severity).toBe('low'); // PRIOR, not 'high'
    expect(comp?.body.owner_user_id).toBe('00000000-0000-0000-0000-000000000aaa'); // PRIOR
    expect(comp?.body.owner_team_id).toBeNull();
    expect(comp?.body.analytics_area_id).toBe('00000000-0000-0000-0000-000000000bbb'); // PRIOR
  });

  it('settled confirm undo restores needs_more_information and its prior fields', async () => {
    const voc: VocListItem = { ...PRIOR_VOC, triage_state: 'needs_more_information' };
    const requests: Array<{ body: Record<string, unknown>; headers: Headers }> = [];
    const onProcessed = vi.fn();
    const forwardUpdatedAt = '2026-05-02T00:00:00.000Z';

    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH' && init.body) {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        requests.push({ body, headers: new Headers(init.headers) });
        return jsonResponse({
          id: voc.id,
          triage_state: body.triage_state,
          updated_at: forwardUpdatedAt,
        });
      }
      return jsonResponse({ actors: [] });
    }) as typeof globalThis.fetch;

    const Wrapper = makeQueryWrapper();
    const { baseElement } = render(
      <Wrapper>
        <TriagePanel voc={voc} onAct={vi.fn()} onProcessed={onProcessed} />
      </Wrapper>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^높음$/ }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /분류 확정/i })).not.toBeDisabled();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /분류 확정/i }));
    });
    await waitFor(() => expect(onProcessed).toHaveBeenCalledWith(1));
    expect(requests[0]?.body).toMatchObject({ triage_state: 'triaged', severity: 'high' });

    const toastEl = renderCapturedToast(baseElement);
    const undoBtn = toastEl?.querySelector('button');
    expect(undoBtn).not.toBeNull();
    await act(async () => {
      fireEvent.click(undoBtn as HTMLElement);
    });
    await waitFor(() => expect(requests).toHaveLength(2));

    expect(requests[1]?.body).toEqual({
      triage_state: 'needs_more_information',
      severity: 'low',
      owner_user_id: '00000000-0000-0000-0000-000000000aaa',
      owner_team_id: null,
      analytics_area_id: '00000000-0000-0000-0000-000000000bbb',
    });
    expect(requests[1]?.headers.get('if-match')).toBe(forwardUpdatedAt);
    expect(requests[1]?.headers.get('idempotency-key')).toBeTruthy();
    expect(requests[1]?.headers.get('idempotency-key')).not.toBe(
      requests[0]?.headers.get('idempotency-key'),
    );
  });

  it('still compensates an undo accepted before the session generation was replaced', async () => {
    let superseded = false;
    configureApiClient({ basePath: '', isSessionCurrent: () => !superseded, isSuperseded: () => superseded });
    const requests: Array<{ body: Record<string, unknown>; headers: Headers }> = [];
    const forwardUpdatedAt = '2026-05-02T00:00:00.000Z';
    const saved = () => jsonResponse({ id: PRIOR_VOC.id, triage_state: 'triaged', updated_at: forwardUpdatedAt });
    let answerForward!: (response: Response) => void;
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'PATCH') return Promise.resolve(jsonResponse({ actors: [] }));
      requests.push({ body: JSON.parse(init.body as string) as Record<string, unknown>, headers: new Headers(init.headers) });
      if (requests.length > 1) return Promise.resolve(saved());
      return new Promise<Response>(resolve => { answerForward = resolve; });
    }) as typeof globalThis.fetch;

    const Wrapper = makeQueryWrapper();
    const { baseElement, unmount } = render(
      <Wrapper>
        <TriagePanel voc={PRIOR_VOC} onAct={vi.fn()} />
      </Wrapper>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^높음$/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /분류 확정/i })).not.toBeDisabled());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /분류 확정/i }));
    });
    await waitFor(() => expect(requests).toHaveLength(1));
    const undo = renderCapturedToast(baseElement)?.querySelector('button');
    await act(async () => {
      fireEvent.click(undo as HTMLElement);
    });

    // The next generation takes over while the forward PATCH is still pending.
    superseded = true;
    configureApiClient({ basePath: '' });
    unmount();
    await act(async () => answerForward(saved()));

    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]?.body).toMatchObject({ severity: 'low', analytics_area_id: PRIOR_VOC.analytics_area_id });
    expect(requests[1]?.headers.get('if-match')).toBe(forwardUpdatedAt);
  });
});
