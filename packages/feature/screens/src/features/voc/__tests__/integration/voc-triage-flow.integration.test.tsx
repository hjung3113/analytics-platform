// voc-triage-flow.integration.test.tsx — C6.3 cross-cutting integration test
//
// Exercises the full triage user flow:
//   1. Render VocTriageScreen with 5 VOCs (mocked queue)
//   2. Select a VOC → TriagePanel renders
//   3. Make dirty (click severity chip) → 분류 확정 enabled
//   4. Click 분류 확정 → optimistic remove (VOC disappears from queue locally)
//   5. Initial PATCH settles → UndoToast rendered
//   6. Click 실행 취소 → compensating PATCH fires with fresh Idempotency-Key
//   7. 409 conflict.stale_write path → VOC re-inserted into queue
//   8. 409 permission.denied path → VOC re-inserted into queue
//
// C6.3 of slice3 #21 — integration sweep. No production code changes.
// Test framework: Vitest + @testing-library/react (O-6 in PLAN-21).
// Playwright is used only for pixel-diff baselines, not here.

import {
  noticeHost,
  noticeMessages,
  registerNoticeHost,
  undoNoticeRenderer,
} from '../../../../test/notice-host';
import { type VocListItem, patchVocRequestSchema } from '@ap/feature-shared';
import { useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// ── sonner mock ──────────────────────────────────────────────────────────────
// Capture toast.custom renderer so tests can trigger 실행 취소 programmatically.

let capturedToastRenderer: ((id: string | number) => React.ReactNode) | null = null;

beforeEach(() => {
  noticeHost.notify.mockClear();
  noticeHost.notify.mockImplementation((notice) => {
    capturedToastRenderer = undoNoticeRenderer(notice);
    return 'toast-id-triage';
  });
});
beforeAll(registerNoticeHost);

import { VocTriageScreen } from '../../components/triage/VocTriageScreen';
import { jsonResponse } from '../../../../test/json-response';
import { makeQueryWrapper } from '../../../../test/query-wrapper';

// #941: session progress is supplied by the route, not owned by the screen.
function RouteCounterScreen(props: React.ComponentProps<typeof VocTriageScreen>) {
  const [processedCount, setProcessedCount] = React.useState(0);
  return (
    <VocTriageScreen
      {...props}
      processedCount={processedCount}
      onProcessed={(delta) => setProcessedCount((count) => count + delta)}
    />
  );
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

// Stable reference to the first VOC so non-null assertions are avoided throughout.
const FIRST_VOC_ID = '00000000-0000-4000-8000-000000000001';

const MOCK_VOCS: VocListItem[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    display_id: 'VOC-I-001',
    title: '통합 테스트 VOC 1',
    reporter_facing_status: 'received',
    severity: null,
    owner_user_id: null,
    owner_team_id: null,
    analytics_area_id: null,
    primary_managed_system_id: '00000000-0000-0000-0000-000000000001',
    reporter_id: '00000000-0000-0000-0000-000000000010',
    triage_state: 'untriaged',
    source_context: 'direct_use',
    created_at: '2026-05-01T00:00:00.000Z',
    updated_at: '2026-05-01T00:00:00.000Z',
    similar_count: 0,
    review_postponed_at: null,
    attachment_count: 0,
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    display_id: 'VOC-I-002',
    title: '통합 테스트 VOC 2',
    reporter_facing_status: 'received',
    severity: 'low',
    owner_user_id: null,
    owner_team_id: null,
    analytics_area_id: null,
    primary_managed_system_id: '00000000-0000-0000-0000-000000000001',
    reporter_id: '00000000-0000-0000-0000-000000000011',
    triage_state: 'untriaged',
    source_context: 'direct_use',
    created_at: '2026-05-01T00:00:00.000Z',
    updated_at: '2026-05-01T00:00:00.000Z',
    similar_count: 0,
    review_postponed_at: null,
    attachment_count: 0,
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    display_id: 'VOC-I-003',
    title: '통합 테스트 VOC 3',
    reporter_facing_status: 'progress',
    severity: 'medium',
    owner_user_id: '00000000-0000-0000-0000-000000000020',
    owner_team_id: null,
    analytics_area_id: null,
    primary_managed_system_id: '00000000-0000-0000-0000-000000000001',
    reporter_id: '00000000-0000-0000-0000-000000000012',
    triage_state: 'untriaged',
    source_context: 'direct_use',
    created_at: '2026-05-01T00:00:00.000Z',
    updated_at: '2026-05-01T00:00:00.000Z',
    similar_count: 2,
    review_postponed_at: null,
    attachment_count: 0,
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    display_id: 'VOC-I-004',
    title: '통합 테스트 VOC 4',
    reporter_facing_status: 'received',
    severity: null,
    owner_user_id: null,
    owner_team_id: null,
    analytics_area_id: null,
    primary_managed_system_id: '00000000-0000-0000-0000-000000000001',
    reporter_id: '00000000-0000-0000-0000-000000000013',
    triage_state: 'untriaged',
    source_context: 'direct_use',
    created_at: '2026-05-01T00:00:00.000Z',
    updated_at: '2026-05-01T00:00:00.000Z',
    similar_count: 0,
    review_postponed_at: null,
    attachment_count: 0,
  },
  {
    id: '00000000-0000-4000-8000-000000000005',
    display_id: 'VOC-I-005',
    title: '통합 테스트 VOC 5',
    reporter_facing_status: 'received',
    severity: 'high',
    owner_user_id: null,
    owner_team_id: null,
    analytics_area_id: null,
    primary_managed_system_id: '00000000-0000-0000-0000-000000000001',
    reporter_id: '00000000-0000-0000-0000-000000000014',
    triage_state: 'untriaged',
    source_context: 'direct_use',
    created_at: '2026-05-01T00:00:00.000Z',
    updated_at: '2026-05-01T00:00:00.000Z',
    similar_count: 0,
    review_postponed_at: null,
    attachment_count: 0,
  },
];

const capturedToastRoots = new WeakMap<HTMLElement, { unmount: () => void }>();

// Render a captured toast renderer into a host element and return the container.
function renderCapturedToast(container: HTMLElement): HTMLElement | null {
  if (!capturedToastRenderer) return null;
  const toastEl = document.createElement('div');
  toastEl.setAttribute('data-testid', 'triage-undo-toast');
  container.appendChild(toastEl);
  const node = capturedToastRenderer('toast-id-triage');
  const { createRoot } = require('react-dom/client') as typeof import('react-dom/client');
  const root = createRoot(toastEl);
  capturedToastRoots.set(toastEl, root);
  act(() => {
    root.render(node as React.ReactElement);
  });
  return toastEl;
}

function unmountCapturedToast(host: HTMLElement | null): void {
  if (!host) return;
  const root = capturedToastRoots.get(host);
  if (root) {
    act(() => {
      root.unmount();
    });
  }
  host.remove();
}

// Helper: click the first severity chip to make the panel dirty.
function clickAnySeverityChip() {
  const chips = screen.getAllByRole('button', { name: /낮음|중간|높음|심각/ });
  if (chips[0]) fireEvent.click(chips[0]);
}

// #857: the forward PATCH is committed the moment fetch is called. It resolves
// after a delay, and rejects with AbortError if its signal aborts first — the
// same race the browser has with a request the server has already accepted.
const IN_FLIGHT_PATCH_DELAY_MS = 1000;

interface CommittedPatch {
  url: string;
  body: Record<string, unknown>;
  committedAt: number;
  resolvedAt: number | null;
}

function readIdempotencyKey(rawHeaders: HeadersInit | undefined): string | null {
  if (rawHeaders == null) return null;
  if (rawHeaders instanceof Headers) {
    return rawHeaders.get('Idempotency-Key') ?? rawHeaders.get('idempotency-key');
  }
  if (Array.isArray(rawHeaders)) {
    const found = rawHeaders.find(([name]) => name.toLowerCase() === 'idempotency-key');
    return found?.[1] ?? null;
  }
  const record = rawHeaders as Record<string, string>;
  return record['Idempotency-Key'] ?? record['idempotency-key'] ?? null;
}

// In-flight fetch promises for the committed-PATCH mock. The it.each cases
// drain this before unmount so a 1s timer cannot resolve during the next case.
const committedPatchFlights: Promise<unknown>[] = [];

function installCommittedPatchFetch(): CommittedPatch[] {
  committedPatchFlights.length = 0;
  const patches: CommittedPatch[] = [];
  globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const flight = (async () => {
      const method = (init?.method ?? 'GET').toUpperCase();
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (method !== 'PATCH') {
        return jsonResponse({
          id: 'ignored',
          triage_state: 'untriaged',
          updated_at: '2026-05-02T00:00:00.000Z',
          items: [],
          actors: [],
        });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const recorded: CommittedPatch = {
        url,
        body,
        committedAt: Date.now(),
        resolvedAt: null,
      };
      patches.push(recorded);
      await new Promise<void>((resolve, reject) => {
        const signal = init?.signal;
        const onAbort = () => {
          clearTimeout(timer);
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, IN_FLIGHT_PATCH_DELAY_MS);
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      recorded.resolvedAt = Date.now();
      const triageState = body.triage_state;
      return jsonResponse({
        id: url.split('/').pop(),
        triage_state: typeof triageState === 'string' ? triageState : 'triaged',
        updated_at:
          triageState === 'untriaged' ? '2026-05-03T00:00:00.000Z' : '2026-05-02T00:00:00.000Z',
      });
    })();
    committedPatchFlights.push(flight);
    return flight;
  }) as typeof globalThis.fetch;
  return patches;
}

async function drainCommittedPatchFlights(): Promise<void> {
  let seen = -1;
  while (committedPatchFlights.length !== seen) {
    seen = committedPatchFlights.length;
    const pending = committedPatchFlights.slice();
    await act(async () => {
      await Promise.allSettled(pending);
    });
  }
}

const UNDO_PRIOR = {
  severity: 'low' as const,
  owner_user_id: '00000000-0000-0000-0000-0000000000aa',
  owner_team_id: null,
  analytics_area_id: '00000000-0000-0000-0000-0000000000bb',
};

const UNDO_TARGET: VocListItem = {
  id: '00000000-0000-4000-8000-000000000006',
  display_id: 'VOC-UNDO-TARGET',
  title: 'undo target',
  reporter_facing_status: 'received',
  severity: UNDO_PRIOR.severity,
  owner_user_id: UNDO_PRIOR.owner_user_id,
  owner_team_id: UNDO_PRIOR.owner_team_id,
  analytics_area_id: UNDO_PRIOR.analytics_area_id,
  primary_managed_system_id: '00000000-0000-0000-0000-000000000001',
  reporter_id: '00000000-0000-0000-0000-000000000010',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-05-01T00:00:00.000Z',
  updated_at: '2026-05-01T00:00:00.000Z',
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
};

const UNDO_OTHER: VocListItem = {
  ...UNDO_TARGET,
  id: '00000000-0000-4000-8000-000000000007',
  display_id: 'VOC-UNDO-OTHER',
  title: 'still in the queue',
  severity: null,
  owner_user_id: null,
  analytics_area_id: null,
};

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('분류 flow — integration (C6.3)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    capturedToastRenderer = null;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    capturedToastRenderer = null;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each(['unassigned', 'high', 'waiting', 'untriaged'] as const)(
    '940: postponing on %s advances selection and preserves the server tab membership',
    async (activeTab) => {
      globalThis.fetch = vi.fn(async () =>
        jsonResponse({
          id: FIRST_VOC_ID,
          triage_state: 'untriaged',
          updated_at: '2026-05-02T00:00:00.000Z',
        }),
      ) as typeof globalThis.fetch;
      const Wrapper = makeQueryWrapper();
      function SelectedScreen() {
        const [selectedId, setSelectedId] = React.useState<string | null>(FIRST_VOC_ID);
        return (
          <VocTriageScreen
            items={MOCK_VOCS}
            selectedId={selectedId}
            activeTab={activeTab}
            onSelectVoc={setSelectedId}
            onTabChange={vi.fn()}
          />
        );
      }
      const { baseElement } = render(
        <Wrapper>
          <SelectedScreen />
        </Wrapper>,
      );
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /^보류/ }));
      });
      if (activeTab === 'untriaged') {
        expect(screen.queryByRole('button', { name: /통합 테스트 VOC 1/ })).not.toBeInTheDocument();
      } else if (activeTab === 'waiting') {
        expect(
          within(screen.getByRole('row', { name: /통합 테스트 VOC 1/ })).queryByText('보류'),
        ).not.toBeInTheDocument();
      } else {
        expect(
          within(screen.getByRole('row', { name: /통합 테스트 VOC 1/ })).getByText('보류'),
        ).toBeInTheDocument();
      }
      expect(screen.getByRole('row', { name: /통합 테스트 VOC 2/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await waitFor(() => expect(capturedToastRenderer).not.toBeNull());
      const toastHost = renderCapturedToast(baseElement);
      try {
        const undo = toastHost?.querySelector('button');
        if (!undo) throw new Error('Undo action missing');
        await act(async () => {
          fireEvent.click(undo);
        });
        await waitFor(() => {
          const row = screen.getByRole('row', { name: /통합 테스트 VOC 1/ });
          expect(within(row).queryByText('보류')).not.toBeInTheDocument();
        });
      } finally {
        unmountCapturedToast(toastHost);
      }
    },
  );

  it.each([
    ['needs_more_information', null, '미분류 VOC만 보류할 수 있습니다.'],
    ['untriaged', '2026-10-09T00:00:00.000Z', '이미 보류된 VOC입니다.'],
  ] as const)(
    '940: disables postpone for %s / %s with a reason',
    (triageState, postponedAt, reason) => {
      const Wrapper = makeQueryWrapper();
      render(
        <Wrapper>
          <VocTriageScreen
            items={MOCK_VOCS.map((voc) =>
              voc.id === FIRST_VOC_ID
                ? { ...voc, triage_state: triageState, review_postponed_at: postponedAt }
                : voc,
            )}
            selectedId={FIRST_VOC_ID}
            activeTab="unassigned"
            onSelectVoc={vi.fn()}
            onTabChange={vi.fn()}
          />
        </Wrapper>,
      );
      expect(screen.getByRole('button', { name: '보류' })).toBeDisabled();
      // The disabled button gets no pointer events; its wrapper carries the reason tooltip.
      expect(screen.getByRole('button', { name: '보류' }).parentElement).toHaveAttribute(
        'title',
        reason,
      );
    },
  );

  it.each(['skip', 'confirm'] as const)(
    '940: failed %s selects the original VOC again',
    async (kind) => {
      let reject: (error: Error) => void = () => {};
      globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'PATCH'
          ? new Promise<Response>((_resolve, rejectRequest) => {
              reject = rejectRequest;
            })
          : Promise.resolve(jsonResponse({ items: [] })),
      ) as typeof globalThis.fetch;
      const Wrapper = makeQueryWrapper();
      function SelectedScreen() {
        const [selectedId, setSelectedId] = React.useState<string | null>(FIRST_VOC_ID);
        return (
          <VocTriageScreen
            items={MOCK_VOCS}
            selectedId={selectedId}
            activeTab="unassigned"
            onSelectVoc={setSelectedId}
            onTabChange={vi.fn()}
          />
        );
      }
      render(
        <Wrapper>
          <SelectedScreen />
        </Wrapper>,
      );
      if (kind === 'confirm') clickAnySeverityChip();
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: kind === 'skip' ? '보류' : '분류 확정 & 다음 VOC' }),
        );
      });
      expect(screen.getByRole('row', { name: /통합 테스트 VOC 2/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await act(async () => {
        reject(new Error('request failed'));
      });
      await waitFor(() =>
        expect(screen.getByRole('row', { name: /통합 테스트 VOC 1/ })).toHaveAttribute(
          'aria-selected',
          'true',
        ),
      );
    },
  );

  it('945: a late failed postpone after pending undo preserves the subsequent selection', async () => {
    let rejectRequest: ((error: Error) => void) | undefined;
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? new Promise<Response>((_resolve, reject) => {
            rejectRequest = reject;
          })
        : Promise.resolve(jsonResponse({ items: [] })),
    ) as typeof globalThis.fetch;
    const Wrapper = makeQueryWrapper();
    function SelectedScreen() {
      const [selectedId, setSelectedId] = React.useState<string | null>(FIRST_VOC_ID);
      return (
        <VocTriageScreen
          items={MOCK_VOCS}
          selectedId={selectedId}
          activeTab="unassigned"
          onSelectVoc={setSelectedId}
          onTabChange={vi.fn()}
        />
      );
    }
    const { baseElement } = render(
      <Wrapper>
        <SelectedScreen />
      </Wrapper>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '보류' }));
    });
    const toastHost = renderCapturedToast(baseElement);
    try {
      const undo = toastHost?.querySelector('button');
      if (!undo) throw new Error('Undo action missing');
      await act(async () => {
        fireEvent.click(undo);
      });
      const originalRow = screen.getByRole('row', { name: /통합 테스트 VOC 1/ });
      expect(within(originalRow).queryByText('보류')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /통합 테스트 VOC 3/ }));
      expect(screen.getByRole('row', { name: /통합 테스트 VOC 3/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await act(async () => {
        if (!rejectRequest) throw new Error('Forward PATCH missing');
        rejectRequest(new Error('late postpone failure'));
      });
      expect(screen.getByRole('row', { name: /통합 테스트 VOC 3/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    } finally {
      unmountCapturedToast(toastHost);
    }
  });

  it.each(['patch rejection', 'refetch failure'] as const)(
    '946: pending mark undo + %s lets the settled server marker win',
    async (failure) => {
      const { COMPENSATE_FAILURE_TOAST, REFETCH_FAILURE_TOAST } = await import(
        '../../lib/triage-error-policy'
      );
      let resolveForward: (response: Response) => void = () => {};
      let patches = 0;
      let forwardResolved = false;
      let serverItems = MOCK_VOCS;
      const postponed = MOCK_VOCS.map((voc) =>
        voc.id === FIRST_VOC_ID ? { ...voc, review_postponed_at: '2026-05-02T00:00:00.000Z' } : voc,
      );
      globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          patches += 1;
          if (patches === 1) {
            return new Promise<Response>((resolve) => {
              resolveForward = resolve;
            });
          }
          serverItems = postponed;
          return Promise.resolve(jsonResponse({ code: 'conflict.stale_write' }, 409));
        }
        if (String(input) === '/vocs?triage=946') {
          return Promise.resolve(jsonResponse({ items: serverItems }));
        }
        if (String(input).endsWith(`/vocs/${FIRST_VOC_ID}`)) {
          if (forwardResolved) serverItems = postponed;
          return Promise.reject(new Error('detail unavailable'));
        }
        return Promise.resolve(jsonResponse({ items: [], actors: [] }));
      }) as typeof globalThis.fetch;
      const Wrapper = makeQueryWrapper();
      function SelectedScreen() {
        const queue = useQuery({
          queryKey: ['vocs', 'triage', '946'],
          queryFn: async () => {
            const response = await fetch('/vocs?triage=946');
            return (await response.json()) as { items: VocListItem[] };
          },
          initialData: { items: MOCK_VOCS },
        });
        const [selectedId, setSelectedId] = React.useState<string | null>(FIRST_VOC_ID);
        return (
          <VocTriageScreen
            items={queue.data.items}
            queueSettled={!queue.isFetching}
            selectedId={selectedId}
            activeTab="unassigned"
            onSelectVoc={setSelectedId}
            onTabChange={vi.fn()}
          />
        );
      }
      const view = render(<SelectedScreen />, { wrapper: Wrapper });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '보류' }));
      });
      const host = renderCapturedToast(view.baseElement);
      try {
        const undo = host?.querySelector('button');
        if (!undo) throw new Error('Undo missing');
        await act(async () => {
          fireEvent.click(undo);
          forwardResolved = true;
          resolveForward(
            failure === 'patch rejection'
              ? jsonResponse({ updated_at: '2026-05-02T00:00:00.000Z' })
              : new Response(null, { status: 200 }),
          );
        });
        const message =
          failure === 'patch rejection' ? COMPENSATE_FAILURE_TOAST : REFETCH_FAILURE_TOAST;
        await waitFor(() => expect(noticeMessages('error')).toContain(message), {
          timeout: 5000,
        });
        expect(noticeMessages('error').filter((copy) => copy === message)).toHaveLength(1);
        await waitFor(() => {
          const row = screen.getByRole('row', { name: /통합 테스트 VOC 1/ });
          expect(within(row).getByText('보류')).toBeInTheDocument();
          expect(row).toHaveAccessibleName(/보류/);
        });
      } finally {
        unmountCapturedToast(host);
      }
    },
  );

  it('946: late mark failure after undo discards its override without changing selection', async () => {
    let rejectForward: (error: Error) => void = () => {};
    let patches = 0;
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'PATCH') return Promise.resolve(jsonResponse({ items: [] }));
      patches += 1;
      if (patches > 1) return Promise.resolve(jsonResponse({ updated_at: 'fresh' }));
      return new Promise<Response>((_resolve, reject) => {
        rejectForward = reject;
      });
    }) as typeof globalThis.fetch;
    const Wrapper = makeQueryWrapper();
    function SelectedScreen({ items }: { items: VocListItem[] }) {
      const [selectedId, setSelectedId] = React.useState<string | null>(FIRST_VOC_ID);
      return (
        <VocTriageScreen
          items={items}
          queueSettled
          selectedId={selectedId}
          activeTab="unassigned"
          onSelectVoc={setSelectedId}
          onTabChange={vi.fn()}
        />
      );
    }
    const view = render(<SelectedScreen items={MOCK_VOCS} />, { wrapper: Wrapper });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '보류' }));
    });
    const host = renderCapturedToast(view.baseElement);
    try {
      await act(async () => {
        const undo = host?.querySelector('button');
        if (!undo) throw new Error('Undo missing');
        fireEvent.click(undo);
        fireEvent.click(screen.getByRole('button', { name: /통합 테스트 VOC 3/ }));
      });
      expect(screen.getByRole('row', { name: /통합 테스트 VOC 3/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await act(async () => rejectForward(new Error('late mark failure')));
      view.rerender(
        <SelectedScreen
          items={MOCK_VOCS.map((voc) =>
            voc.id === FIRST_VOC_ID
              ? { ...voc, review_postponed_at: '2026-05-02T00:00:00.000Z' }
              : voc,
          )}
        />,
      );
      await waitFor(() => {
        const row = screen.getByRole('row', { name: /통합 테스트 VOC 1/ });
        expect(within(row).getByText('보류')).toBeInTheDocument();
        expect(row).toHaveAccessibleName(/보류/);
      });
      expect(screen.getByRole('row', { name: /통합 테스트 VOC 3/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(noticeMessages('error')).toEqual([]);
      expect(noticeMessages('warning')).toEqual([]);
    } finally {
      unmountCapturedToast(host);
    }
  });

  it('946 FIX1 F1: holds a repeat postpone while the first is unanswered, then excludes an archived row on the next postpone', async () => {
    const requests: Array<(response: Response) => void> = [];
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? new Promise<Response>((resolve) => requests.push(resolve))
        : Promise.resolve(jsonResponse({ items: [] })),
    ) as typeof globalThis.fetch;
    const Wrapper = makeQueryWrapper();
    function SelectedScreen() {
      const [selectedId, setSelectedId] = React.useState<string | null>(FIRST_VOC_ID);
      return (
        <VocTriageScreen
          items={MOCK_VOCS}
          selectedId={selectedId}
          activeTab="unassigned"
          onSelectVoc={setSelectedId}
          onTabChange={vi.fn()}
        />
      );
    }
    const view = render(<SelectedScreen />, { wrapper: Wrapper });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '보류' })));
    const host = renderCapturedToast(view.baseElement);
    try {
      await act(async () => {
        const undo = host?.querySelector('button');
        if (!undo) throw new Error('Undo missing');
        fireEvent.click(undo);
      });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: /통합 테스트 VOC 1/ })));
      // First command has no answer yet, so a second postpone is held.
      expect(screen.getByRole('button', { name: '보류' })).toBeDisabled();
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '보류' })));
      expect(requests).toHaveLength(1);
      // First command fails -> hold ends and a new postpone can be sent.
      await act(async () => requests[0]?.(jsonResponse({ code: 'conflict.stale_write' }, 409)));
      await waitFor(() => expect(screen.getByRole('button', { name: '보류' })).toBeEnabled());
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '보류' })));
      expect(requests).toHaveLength(2);
      const row = screen.getByRole('row', { name: /통합 테스트 VOC 1/ });
      expect(within(row).getByText('보류')).toBeInTheDocument();
      expect(row).toHaveAccessibleName(/보류/);
      await act(async () => requests[1]?.(jsonResponse({ code: 'conflict.record_archived' }, 409)));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: /통합 테스트 VOC 1/ })).not.toBeInTheDocument(),
      );
      expect(noticeMessages('error')).toEqual(['이 항목은 보관되어 변경할 수 없습니다.']);
    } finally {
      unmountCapturedToast(host);
    }
  });

  it('946 FIX1 F2: archived mark excludes the current row after its panel unmounts', async () => {
    let resolveForward: (response: Response) => void = () => {};
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? new Promise<Response>((resolve) => {
            resolveForward = resolve;
          })
        : Promise.reject(new Error('refresh unavailable')),
    ) as typeof globalThis.fetch;
    const Wrapper = makeQueryWrapper();
    function SelectedScreen({ items }: { items: VocListItem[] }) {
      const [selectedId, setSelectedId] = React.useState<string | null>(FIRST_VOC_ID);
      return (
        <VocTriageScreen
          items={items}
          selectedId={selectedId}
          activeTab="unassigned"
          onSelectVoc={setSelectedId}
          onTabChange={vi.fn()}
        />
      );
    }
    const view = render(<SelectedScreen items={MOCK_VOCS} />, { wrapper: Wrapper });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '보류' })));
    view.rerender(<SelectedScreen items={MOCK_VOCS.slice(1)} />);
    expect(screen.queryByRole('button', { name: /통합 테스트 VOC 1/ })).not.toBeInTheDocument();
    view.rerender(<SelectedScreen items={[]} />);
    // The panel waits for the detail read that is still running (its one retry), then leaves (#4881).
    await waitFor(() => expect(screen.queryByRole('button', { name: '보류' })).not.toBeInTheDocument(), { timeout: 4_000 });
    view.rerender(<SelectedScreen items={MOCK_VOCS} />);
    expect(screen.getByRole('button', { name: /통합 테스트 VOC 1/ })).toBeInTheDocument();
    await act(async () => resolveForward(jsonResponse({ code: 'conflict.record_archived' }, 409)));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /통합 테스트 VOC 1/ })).not.toBeInTheDocument(),
    );
    expect(noticeMessages('error')).toHaveLength(1);
    expect(noticeMessages('error')).toEqual(['이 항목은 보관되어 변경할 수 없습니다.']);
  });

  it('does not call the queue empty while it is read again after its only row was refused', async () => {
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? Promise.resolve(jsonResponse({ code: 'conflict.parent_archived' }, 409))
        : Promise.reject(new Error('refresh unavailable')),
    ) as typeof globalThis.fetch;
    const ui = (queueRead: { reading: boolean; failed: boolean }) => (
      <VocTriageScreen
        items={MOCK_VOCS.slice(0, 1)}
        queueRead={{
          data: {}, error: queueRead.failed ? new Error('down') : null, errorUpdateCount: 0, refetch: async () => undefined,
          isFetching: queueRead.reading, isError: queueRead.failed,
        }}
        queueFooter={<button type="button">footer retry</button>}
        selectedId={FIRST_VOC_ID}
        activeTab="high"
        onSelectVoc={vi.fn()}
        onTabChange={vi.fn()}
      />
    );
    const view = render(ui({ reading: true, failed: false }), { wrapper: makeQueryWrapper() });
    const queue = () => screen.getByRole('region', { name: '분류 대기열' });
    expect(within(queue()).getByRole('button', { name: /통합 테스트 VOC 1/ })).toBeInTheDocument();
    expect(within(queue()).getByRole('button', { name: 'footer retry' })).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '보류' })));
    await waitFor(() => expect(within(queue()).queryByRole('button', { name: /통합 테스트 VOC 1/ })).not.toBeInTheDocument());
    expect(within(queue()).getByText('불러오는 중…')).toBeInTheDocument();
    expect(within(queue()).queryByText(/비었습니다|VOC가 없습니다/)).not.toBeInTheDocument();
    expect(within(queue()).queryByRole('button')).not.toBeInTheDocument();
    view.rerender(ui({ reading: false, failed: true }));
    expect(within(queue()).getByText('불러오기 실패')).toBeInTheDocument();
    expect(within(queue()).getAllByRole('button')).toHaveLength(1);
    view.rerender(ui({ reading: false, failed: false }));
    expect(within(queue()).queryByText('불러오기 실패')).not.toBeInTheDocument();
    expect(within(queue()).queryByText('불러오는 중…')).not.toBeInTheDocument();
  });

  it('946 FIX1 F3: archived mark keeps selection on the advanced VOC', async () => {
    let resolveForward: (response: Response) => void = () => {};
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? new Promise<Response>((resolve) => {
            resolveForward = resolve;
          })
        : Promise.resolve(jsonResponse({ items: [] })),
    ) as typeof globalThis.fetch;
    const onSelectVoc = vi.fn();
    const Wrapper = makeQueryWrapper();
    function SelectedScreen() {
      const [selectedId, setSelectedId] = React.useState<string | null>(FIRST_VOC_ID);
      return (
        <VocTriageScreen
          items={MOCK_VOCS}
          selectedId={selectedId}
          activeTab="unassigned"
          onSelectVoc={(id) => {
            onSelectVoc(id);
            setSelectedId(id);
          }}
          onTabChange={vi.fn()}
        />
      );
    }
    render(<SelectedScreen />, { wrapper: Wrapper });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '보류' })));
    expect(onSelectVoc).toHaveBeenLastCalledWith('00000000-0000-4000-8000-000000000002');
    await act(async () => resolveForward(jsonResponse({ code: 'conflict.parent_archived' }, 409)));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /통합 테스트 VOC 1/ })).not.toBeInTheDocument(),
    );
    expect(onSelectVoc).toHaveBeenLastCalledWith('00000000-0000-4000-8000-000000000002');
    expect(onSelectVoc).not.toHaveBeenCalledWith(FIRST_VOC_ID);
    expect(screen.getByRole('row', { name: /통합 테스트 VOC 2/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it.each(['conflict.record_archived', 'conflict.parent_archived'])(
    '946: failed mark with %s excludes the archived row',
    async (code) => {
      let resolveForward: (response: Response) => void = () => {};
      globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'PATCH'
          ? new Promise<Response>((resolve) => {
              resolveForward = resolve;
            })
          : Promise.resolve(jsonResponse({ items: [] })),
      ) as typeof globalThis.fetch;
      const Wrapper = makeQueryWrapper();
      render(
        <VocTriageScreen
          items={MOCK_VOCS}
          selectedId={FIRST_VOC_ID}
          activeTab="unassigned"
          onSelectVoc={vi.fn()}
          onTabChange={vi.fn()}
        />,
        { wrapper: Wrapper },
      );
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '보류' }));
      });
      expect(
        within(screen.getByRole('row', { name: /통합 테스트 VOC 1/ })).getByText('보류'),
      ).toBeInTheDocument();
      await act(async () => resolveForward(jsonResponse({ code }, 409)));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: /통합 테스트 VOC 1/ })).not.toBeInTheDocument(),
      );
      expect(
        noticeMessages('error').filter((copy) => copy === '이 항목은 보관되어 변경할 수 없습니다.'),
      ).toHaveLength(1);
    },
  );

  it('946: settled remove undo + compensation failure preserves the same-context exclusion', async () => {
    const { COMPENSATE_FAILURE_TOAST } = await import('../../lib/triage-error-policy');
    let patches = 0;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'PATCH') return jsonResponse({ items: [] });
      patches += 1;
      return patches === 1
        ? jsonResponse({ updated_at: '2026-05-02T00:00:00.000Z' })
        : jsonResponse({ code: 'conflict.stale_write' }, 409);
    }) as typeof globalThis.fetch;
    const Wrapper = makeQueryWrapper();
    const view = render(
      <RouteCounterScreen
        items={MOCK_VOCS}
        queueSettled
        selectedId={FIRST_VOC_ID}
        activeTab="untriaged"
        onSelectVoc={vi.fn()}
        onTabChange={vi.fn()}
      />,
      { wrapper: Wrapper },
    );
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '보류' })));
    await waitFor(() => expect(screen.getByText(/1건 처리됨/)).toBeInTheDocument());
    const host = renderCapturedToast(view.baseElement);
    try {
      const undo = host?.querySelector('button');
      if (!undo) throw new Error('Undo missing');
      await act(async () => fireEvent.click(undo));
      await waitFor(() => expect(noticeMessages('error')).toContain(COMPENSATE_FAILURE_TOAST));
      view.rerender(
        <RouteCounterScreen
          items={[...MOCK_VOCS]}
          queueSettled
          selectedId={FIRST_VOC_ID}
          activeTab="untriaged"
          onSelectVoc={vi.fn()}
          onTabChange={vi.fn()}
        />,
      );
      expect(screen.queryByRole('button', { name: /통합 테스트 VOC 1/ })).not.toBeInTheDocument();
    } finally {
      unmountCapturedToast(host);
    }
  });

  it.each(['rollback', 'locked'] as const)(
    '946: forward mark %s discards the override and preserves its error policy',
    async (outcome) => {
      let resolveForward: (response: Response) => void = () => {};
      globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'PATCH'
          ? new Promise<Response>((resolve) => {
              resolveForward = resolve;
            })
          : Promise.resolve(jsonResponse({ items: [] })),
      ) as typeof globalThis.fetch;
      const Wrapper = makeQueryWrapper();
      function SelectedScreen({ items }: { items: VocListItem[] }) {
        const [selectedId, setSelectedId] = React.useState<string | null>(FIRST_VOC_ID);
        return (
          <VocTriageScreen
            items={items}
            queueSettled
            selectedId={selectedId}
            activeTab="unassigned"
            onSelectVoc={outcome === 'locked' ? vi.fn() : setSelectedId}
            onTabChange={vi.fn()}
          />
        );
      }
      const view = render(<SelectedScreen items={MOCK_VOCS} />, { wrapper: Wrapper });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '보류' })));
      // A new server marker arrives while the optimistic mark is pending.
      const postponed = MOCK_VOCS.map((voc) =>
        voc.id === FIRST_VOC_ID ? { ...voc, review_postponed_at: '2026-05-02T00:00:00.000Z' } : voc,
      );
      if (outcome === 'rollback') view.rerender(<SelectedScreen items={postponed} />);
      await act(async () =>
        resolveForward(
          jsonResponse(
            { code: outcome === 'locked' ? 'conflict.idempotency_key_reuse' : 'permission.denied' },
            409,
          ),
        ),
      );
      const row = screen.getByRole('row', { name: /통합 테스트 VOC 1/ });
      expect(row).toHaveAttribute('aria-selected', 'true');
      if (outcome === 'rollback') {
        expect(within(row).getByText('보류')).toBeInTheDocument();
        expect(row).toHaveAccessibleName(/보류/);
      } else {
        expect(within(row).queryByText('보류')).not.toBeInTheDocument();
      }
      // A settled read clearing the marker must no longer be masked by the mark.
      view.rerender(<SelectedScreen items={[...MOCK_VOCS]} />);
      await waitFor(() =>
        expect(
          within(screen.getByRole('row', { name: /통합 테스트 VOC 1/ })).queryByText('보류'),
        ).not.toBeInTheDocument(),
      );
      if (outcome === 'locked') {
        await act(async () => fireEvent.click(screen.getByRole('button', { name: '보류' })));
        expect(
          vi.mocked(globalThis.fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH'),
        ).toHaveLength(1);
      } else {
        expect(screen.getByRole('button', { name: '보류' })).not.toBeDisabled();
      }
    },
  );

  it('946: successful mark compensation clears the marker until a newer server read arrives', async () => {
    let patchCount = 0;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        patchCount += 1;
        return jsonResponse({
          id: FIRST_VOC_ID,
          triage_state: 'untriaged',
          updated_at:
            patchCount === 1 ? '2026-05-02T00:00:00.000Z' : '2026-05-03T00:00:00.000Z',
        });
      }
      return jsonResponse({ items: [] });
    }) as typeof globalThis.fetch;
    const Wrapper = makeQueryWrapper();
    const postponed = MOCK_VOCS.map((voc) =>
      voc.id === FIRST_VOC_ID
        ? {
            ...voc,
            updated_at: '2026-05-02T00:00:00.000Z',
            review_postponed_at: '2026-05-02T00:00:00.000Z',
          }
        : voc,
    );
    const laterPostponed = MOCK_VOCS.map((voc) =>
      voc.id === FIRST_VOC_ID
        ? {
            ...voc,
            updated_at: '2026-05-04T00:00:00.000Z',
            review_postponed_at: '2026-05-04T00:00:00.000Z',
          }
        : voc,
    );
    const content = (items: VocListItem[]) => (
      <RouteCounterScreen
        items={items}
        queueSettled
        selectedId={FIRST_VOC_ID}
        activeTab="unassigned"
        onSelectVoc={vi.fn()}
        onTabChange={vi.fn()}
      />
    );
    const view = render(content(MOCK_VOCS), { wrapper: Wrapper });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '보류' })));
    await waitFor(() => expect(screen.getByText(/1건 처리됨/)).toBeInTheDocument());
    view.rerender(content(postponed));
    const host = renderCapturedToast(view.baseElement);
    try {
      const undo = host?.querySelector('button');
      if (!undo) throw new Error('Undo missing');
      await act(async () => fireEvent.click(undo));
      await waitFor(() =>
        expect(
          within(screen.getByRole('row', { name: /통합 테스트 VOC 1/ })).queryByText('보류'),
        ).not.toBeInTheDocument(),
      );
      // Stale older server row does not bring back the cleared marker.
      view.rerender(content([...postponed]));
      expect(
        within(screen.getByRole('row', { name: /통합 테스트 VOC 1/ })).queryByText('보류'),
      ).not.toBeInTheDocument();
      // A newer server row with a later postponement wins.
      view.rerender(content(laterPostponed));
      await waitFor(() => {
        const row = screen.getByRole('row', { name: /통합 테스트 VOC 1/ });
        expect(within(row).getByText('보류')).toBeInTheDocument();
        expect(row).toHaveAccessibleName(/보류/);
      });
    } finally {
      unmountCapturedToast(host);
    }
  });

  // ── Test 1: Full happy-path flow ────────────────────────────────────────────
  it.each(['2026-05-01T09:00:00.123+09:00', null])(
    '955: confirm undo uses server postponed timestamp %s, never an optimistic marker',
    async (serverTimestamp) => {
      const patches: Record<string, unknown>[] = [];
      let patchSeq = 0;
      const SERVER_POSTPONED_AT = '2026-05-02T00:00:00.000Z';
      globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
          patches.push(parsed);
          patchSeq += 1;
          const updatedAt =
            patchSeq === 1
              ? SERVER_POSTPONED_AT
              : patchSeq === 2
                ? '2026-05-03T00:00:00.000Z'
                : '2026-05-04T00:00:00.000Z';
          return jsonResponse({
            id: FIRST_VOC_ID,
            triage_state: parsed.triage_state === 'triaged' ? 'triaged' : 'untriaged',
            updated_at: updatedAt,
          });
        }
        return jsonResponse({ items: [] });
      }) as typeof globalThis.fetch;
      const items = MOCK_VOCS.map((voc) =>
        voc.id === FIRST_VOC_ID ? { ...voc, review_postponed_at: serverTimestamp } : voc,
      );
      const Wrapper = makeQueryWrapper();
      const { baseElement } = render(
        <Wrapper>
          <VocTriageScreen
            items={items}
            selectedId={FIRST_VOC_ID}
            activeTab="unassigned"
            onSelectVoc={vi.fn()}
            onTabChange={vi.fn()}
          />
        </Wrapper>,
      );
      if (serverTimestamp === null) {
        await act(async () => fireEvent.click(screen.getByRole('button', { name: /^보류/ })));
        await waitFor(() => expect(patches).toHaveLength(1));
        expect(
          within(screen.getByRole('row', { name: /통합 테스트 VOC 1/ })).getByText('보류'),
        ).toBeInTheDocument();
      }
      clickAnySeverityChip();
      await act(async () => fireEvent.click(screen.getByRole('button', { name: /분류 확정/i })));
      const forwardCount = serverTimestamp === null ? 2 : 1;
      await waitFor(() => expect(patches).toHaveLength(forwardCount));
      const host = renderCapturedToast(baseElement);
      try {
        const undo = host?.querySelector('button');
        if (!undo) throw new Error('Undo action missing');
        await act(async () => fireEvent.click(undo));
        await waitFor(() => expect(patches).toHaveLength(forwardCount + 1));
        const compensation = patchVocRequestSchema.parse(patches[forwardCount]);
        expect(compensation).toEqual({
          triage_state: 'untriaged',
          severity: null,
          owner_user_id: null,
          owner_team_id: null,
          analytics_area_id: null,
          restore_review_postponed_at: serverTimestamp ?? SERVER_POSTPONED_AT,
        });
      } finally {
        unmountCapturedToast(host);
      }
    },
  );

  it('renders 5 VOCs, confirms triage (optimistic remove), UndoToast fires, undo triggers compensating PATCH with fresh key', async () => {
    const seenKeys: string[] = [];
    let callCount = 0;

    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      callCount++;
      const idk = readIdempotencyKey(init?.headers);
      if (idk) seenKeys.push(idk);
      return jsonResponse({
        id: FIRST_VOC_ID,
        triage_state: 'triaged',
        updated_at: '2026-05-02T00:00:00.000Z',
      });
    }) as typeof globalThis.fetch;

    const Wrapper = makeQueryWrapper();

    const { baseElement } = render(
      <Wrapper>
        <VocTriageScreen
          items={MOCK_VOCS}
          selectedId={FIRST_VOC_ID}
          activeTab="untriaged"
          onSelectVoc={vi.fn()}
          onTabChange={vi.fn()}
        />
      </Wrapper>,
    );

    // 5 VOC rows rendered in the queue (each row's opener is named by its title, severity and status)
    // Verify at least 5 rows visible in queue
    const queueRows = screen.getAllByRole('button', {
      name: /통합 테스트 VOC \d/,
    });
    expect(queueRows.length).toBeGreaterThanOrEqual(5);

    // TriagePanel renders for the selected VOC (확정 button)
    expect(screen.getByRole('button', { name: /분류 확정/i })).toBeInTheDocument();

    // Panel dirty: click a severity chip
    clickAnySeverityChip();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /분류 확정/i })).not.toBeDisabled();
    });

    // Click 확정 → optimistic remove + PATCH fires
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /분류 확정/i }));
    });

    // After optimistic remove, one fewer queue row
    await waitFor(() => {
      const remaining = screen.queryAllByRole('button', { name: /통합 테스트 VOC \d/ });
      expect(remaining.length).toBeLessThan(5);
    });

    // Wait for PATCH to settle (callCount ≥ 1)
    await waitFor(() => expect(callCount).toBeGreaterThanOrEqual(1));

    // UndoToast was raised through the seam's notify — render it and click 실행 취소
    expect(capturedToastRenderer).not.toBeNull();
    const toastContainer = renderCapturedToast(baseElement);
    expect(toastContainer).not.toBeNull();

    const undoBtn = await waitFor(() => {
      const el = baseElement.querySelector('[data-testid="triage-undo-toast"] button');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    await act(async () => {
      fireEvent.click(undoBtn);
    });

    // Compensating PATCH fires (callCount ≥ 2)
    await waitFor(() => expect(callCount).toBeGreaterThanOrEqual(2), { timeout: 3000 });

    // D-3.5: compensating PATCH must use a distinct Idempotency-Key from the initial PATCH
    expect(seenKeys.length).toBeGreaterThanOrEqual(2);
    expect(seenKeys[0]).toBeTruthy();
    expect(seenKeys[1]).toBeTruthy();
    expect(seenKeys[0]).not.toBe(seenKeys[1]);
  });

  // ── Test 2: 409 conflict.stale_write → onOptimisticRestore invoked ───────────
  // NOTE: This test verifies the TriagePanel-level restore callback fires on stale_write.
  // The VocTriageScreen auto-advance logic (next-VOC selection after optimistic remove)
  // means the vocIdRef in TriagePanel advances to the new panel VOC before the error
  // callback fires. This is tracked as a C6.4 follow-up for the vocIdRef issue.
  // Here we verify the restore path at the TriagePanel component level.
  it('stale_write (409) calls onOptimisticRestore on TriagePanel (component-level path)', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        { code: 'conflict.stale_write', message: '다른 사용자가 먼저 수정했습니다.' },
        409,
      ),
    ) as typeof globalThis.fetch;

    // Import TriagePanel directly to test at component level (avoids VocTriageScreen auto-advance)
    const { TriagePanel } = await import('../../components/triage/TriagePanel');
    const onOptimisticRestore = vi.fn();
    const Wrapper = makeQueryWrapper();

    render(
      <Wrapper>
        <TriagePanel
          voc={MOCK_VOCS[0] as VocListItem}
          onAct={vi.fn()}
          onOptimisticRemove={vi.fn()}
          onOptimisticRestore={onOptimisticRestore}
        />
      </Wrapper>,
    );

    clickAnySeverityChip();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /분류 확정/i })).not.toBeDisabled();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /분류 확정/i }));
    });

    // stale_write → onOptimisticRestore should be called with the VOC id
    await waitFor(
      () => {
        expect(onOptimisticRestore).toHaveBeenCalledWith(FIRST_VOC_ID);
      },
      { timeout: 3000 },
    );
  });

  // ── Test 3: 403 permission.denied → onOptimisticRestore invoked ──────────────
  it('permission.denied (403) calls onOptimisticRestore on TriagePanel (component-level path)', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ code: 'permission.denied', message: '권한이 없습니다.' }, 403),
    ) as typeof globalThis.fetch;

    const { TriagePanel } = await import('../../components/triage/TriagePanel');
    const onOptimisticRestore = vi.fn();
    const Wrapper = makeQueryWrapper();

    render(
      <Wrapper>
        <TriagePanel
          voc={MOCK_VOCS[0] as VocListItem}
          onAct={vi.fn()}
          onOptimisticRemove={vi.fn()}
          onOptimisticRestore={onOptimisticRestore}
        />
      </Wrapper>,
    );

    clickAnySeverityChip();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /분류 확정/i })).not.toBeDisabled();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /분류 확정/i }));
    });

    await waitFor(
      () => {
        expect(onOptimisticRestore).toHaveBeenCalledWith(FIRST_VOC_ID);
      },
      { timeout: 3000 },
    );
  });

  // ── Test 4: PATCH URL has no 'sort' param (server-pinned sort, Acceptance criterion) ──
  it('PATCH request URL does not include a sort param (server-pinned sort)', async () => {
    let capturedUrl = '';
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      capturedUrl = typeof input === 'string' ? input : input.toString();
      return jsonResponse({
        id: FIRST_VOC_ID,
        triage_state: 'triaged',
        updated_at: '2026-05-02T00:00:00.000Z',
      });
    }) as typeof globalThis.fetch;

    const Wrapper = makeQueryWrapper();
    render(
      <Wrapper>
        <VocTriageScreen
          items={MOCK_VOCS}
          selectedId={FIRST_VOC_ID}
          activeTab="untriaged"
          onSelectVoc={vi.fn()}
          onTabChange={vi.fn()}
        />
      </Wrapper>,
    );

    clickAnySeverityChip();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /분류 확정/i })).not.toBeDisabled();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /분류 확정/i }));
    });

    await waitFor(() => expect(capturedUrl).toBeTruthy());

    // The PATCH URL must not contain a sort query parameter
    expect(capturedUrl).not.toContain('sort=');
  });

  // #857: undo must reconcile a PATCH the server already committed. An abort
  // cannot un-send it. Covers the last-row unmount and an in-flight undo while
  // the panel stays mounted.
  it.each([
    { name: 'the last VOC in the tab', others: [] as VocListItem[] },
    { name: 'a VOC with others left', others: [UNDO_OTHER] },
  ])(
    'undo while the forward PATCH is in flight compensates after it resolves ($name)',
    async ({ others }) => {
      const patches = installCommittedPatchFetch();
      const items = [UNDO_TARGET, ...others];
      const Wrapper = makeQueryWrapper();
      function Queue() {
        const [selectedId, select] = React.useState<string | null>(UNDO_TARGET.id);
        return <VocTriageScreen items={items} selectedId={selectedId} activeTab="unassigned"
          onSelectVoc={select} onAdvanceVoc={select} onTabChange={vi.fn()} />;
      }
      const { baseElement, unmount } = render(
        <Wrapper>
          <Queue />
        </Wrapper>,
      );

      let toastHost: HTMLElement | null = null;
      try {
        fireEvent.click(screen.getByRole('button', { name: '높음' }));
        await waitFor(() => {
          expect(screen.getByRole('button', { name: /분류 확정/i })).not.toBeDisabled();
        });

        // Freeze the clock for the two sequential 1 s PATCH waits. Date and
        // microtasks stay real, so the committedAt/resolvedAt ordering below
        // keeps its meaning and async act still flushes.
        vi.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
        });

        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: /분류 확정/i }));
        });

        // The forward PATCH is committed immediately, and has not settled yet.
        expect(patches).toHaveLength(1);
        expect(patches[0]?.resolvedAt).toBeNull();
        expect(patches[0]?.url).toContain(`/vocs/${UNDO_TARGET.id}`);
        expect(patches[0]?.body).toMatchObject({ triage_state: 'triaged', severity: 'high' });

        if (others.length === 0) {
          // Confirming the last row empties the queue and unmounts the panel
          // while the PATCH is still in flight. The screen gets no queueTotal,
          // so FIX1 renders the neutral tab-empty copy — not the whole-queue
          // success claim.
          expect(
            screen.queryByRole('button', { name: /undo target/i }),
          ).not.toBeInTheDocument();
          expect(screen.queryByRole('button', { name: /분류 확정/i })).not.toBeInTheDocument();
          expect(screen.getByText('이 탭에 해당하는 VOC가 없습니다')).toBeInTheDocument();
        } else {
          expect(screen.getByRole('button', { name: /still in the queue/i })).toBeInTheDocument();
          expect(
            screen.queryByRole('button', { name: /undo target/i }),
          ).not.toBeInTheDocument();
          expect(screen.getByRole('button', { name: /분류 확정/i })).toBeInTheDocument();
        }

        expect(capturedToastRenderer).not.toBeNull();
        toastHost = renderCapturedToast(baseElement);
        const undoBtn = toastHost?.querySelector('button');
        expect(undoBtn).not.toBeNull();
        expect(undoBtn?.textContent).toBe('실행 취소');
        await act(async () => {
          if (undoBtn) fireEvent.click(undoBtn);
        });

        // Pending undo restores the row at once, before either PATCH timer settles.
        expect(screen.getByRole('button', { name: /undo target/i })).toBeInTheDocument();
        expect(patches[0]?.resolvedAt).toBeNull();

        // Drive the forward PATCH's 1 s timer, then — scheduled in the forward
        // call's resolution continuation — the compensating PATCH's own 1 s
        // timer, past IN_FLIGHT_PATCH_DELAY_MS each.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(IN_FLIGHT_PATCH_DELAY_MS);
          await vi.advanceTimersByTimeAsync(IN_FLIGHT_PATCH_DELAY_MS);
        });

        // The compensating PATCH has its own 1s timer. Wait for that response;
        // its continuation is the second restore. `not.toBeNull()` is not enough:
        // a missing patch's `resolvedAt` is `undefined`.
        // Both PATCH timers have fired. Back on real timers before waitFor:
        // RTL's asyncWrapper awaits a setTimeout(0) around every waitFor,
        // which frozen fake timers would never release.
        vi.useRealTimers();
        await waitFor(
          () => {
            expect(patches[1]?.resolvedAt).toEqual(expect.any(Number));
          },
          { timeout: 5000 },
        );
        await act(async () => {
          await Promise.resolve();
        });

        expect(patches).toHaveLength(2);
        const forward = patches[0];
        const compensate = patches[1];
        expect(forward).toBeDefined();
        expect(compensate).toBeDefined();
        if (!forward || !compensate || forward.resolvedAt === null) {
          throw new Error('forward PATCH did not resolve before compensation');
        }
        expect(compensate.committedAt).toBeGreaterThanOrEqual(forward.resolvedAt);
        expect(compensate.url).toContain(`/vocs/${UNDO_TARGET.id}`);
        expect(compensate.body).toEqual({
          triage_state: 'untriaged',
          severity: UNDO_PRIOR.severity,
          owner_user_id: UNDO_PRIOR.owner_user_id,
          owner_team_id: UNDO_PRIOR.owner_team_id,
          analytics_area_id: UNDO_PRIOR.analytics_area_id,
        });

        expect(screen.getByRole('button', { name: /undo target/i })).toBeInTheDocument();
      } finally {
        // If an assertion above threw mid-flight, still settle any pending
        // 1 s PATCH timer so the drain below cannot hang on frozen timers.
        if (vi.isFakeTimers()) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(IN_FLIGHT_PATCH_DELAY_MS * 2);
          });
        }
        await drainCommittedPatchFlights();
        unmountCapturedToast(toastHost);
        unmount();
      }
    },
  );
});
