import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FeatureScreenRoot } from '../../../../global-screens/FeatureScreenRoot';
import type { HostSeam } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { TriageScreen } from '../../components/triage/TriageScreen';
import { InboxScreen } from '../InboxScreen';

const MS_A = '10000000-0000-4000-8000-000000000001';
const MS_B = '10000000-0000-4000-8000-000000000002';
const VOC_1 = '10000000-0000-4000-8000-000000000101';
const VOC_2 = '10000000-0000-4000-8000-000000000102';
const VOC_3 = '10000000-0000-4000-8000-000000000103';
const ME_ID = '10000000-0000-4000-8000-000000000099';
const AT = '2026-11-20T00:00:00.000Z';

const row = (id: string, title: string, ms: string) => ({
  id,
  display_id: `VOC-${id.slice(-3)}`,
  title,
  primary_managed_system_id: ms,
  analytics_area_id: null,
  reporter_id: ME_ID,
  owner_user_id: null,
  owner_team_id: null,
  severity: 'high' as const,
  reporter_facing_status: 'received' as const,
  triage_state: 'untriaged' as const,
  source_context: 'direct_use' as const,
  created_at: AT,
  updated_at: AT,
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
});

const SESSION = {
  actor: { id: ME_ID, external_id: 'op-1', email: 'op@x.test', display_name: '운영자', role_level: 'developer' },
  workspace_id: 'ws-1',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let client: QueryClient;
let requestedUrls: URL[];
let currentSearch: Record<string, string>;
let setSearch: (next: Record<string, string>) => void;

function mountScreen(screenEl: React.ReactElement, initial: Record<string, string>) {
  currentSearch = initial;
  function Harness() {
    const [search, set] = React.useState<Record<string, string>>(initial);
    currentSearch = search;
    setSearch = set;
    const host: HostSeam = {
      canLink: () => true,
      Link: ({ to, children, ...rest }) => (
        <a href={to} {...rest}>
          {children}
        </a>
      ),
      useSearch: () => search,
      useNavigate: () => (to) => set(Object.fromEntries(new URL(to, 'http://localhost').searchParams)),
      useHere: () => `/vocs?${new URLSearchParams(search).toString()}`,
      useTitle: () => undefined,
      notify: () => 'notice',
      dismiss: () => undefined,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    return (
      <FeatureScreenRoot client={client} host={host}>
        {screenEl}
      </FeatureScreenRoot>
    );
  }
  return render(<Harness />);
}

beforeEach(() => {
  client = createFeatureQueryClient();
  requestedUrls = [];
});

afterEach(() => {
  onlineManager.setOnline(true);
  client.clear();
  vi.unstubAllGlobals();
});

describe('TriageScreen later page refusal', () => {
  it('asks the first page once, shows its answer, and does not loop', async () => {
    let laterRefused = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        requestedUrls.push(url);
        if (url.pathname === '/me') return json(SESSION);
        if (url.pathname === '/me/permissions/check') return json({ state: 'approved', decision: { allow: true } });
        if (url.pathname === '/me/permissions/scope') return json({ scope: { kind: 'scoped', managed_system_ids: [MS_A] } });
        if (url.pathname === '/vocs') {
          if (url.searchParams.has('cursor')) {
            return laterRefused
              ? json({ code: 'permission.denied', message: 'forbidden' }, 403)
              : json({ items: [row(VOC_2, '둘째 쪽 VOC', MS_A)], page: { has_more: false } });
          }
          return json({ items: [row(VOC_1, '첫 쪽 VOC', MS_A)], page: { has_more: true, cursor: 'c2' } });
        }
        if (url.pathname === '/nav/counts') return json({ counts: {} });
        return json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 });
      }),
    );

    mountScreen(<TriageScreen />, { view: 'triage', tab: 'untriaged', managedSystem: MS_A });
    expect((await screen.findAllByText('첫 쪽 VOC')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /더 / }));
    await waitFor(() =>
      expect(requestedUrls.filter((u) => u.pathname === '/vocs' && !u.searchParams.has('cursor'))).toHaveLength(2),
    );
    await act(async () => {
      await new Promise((ok) => setTimeout(ok, 80));
    });

    const vocCalls = requestedUrls.filter((u) => u.pathname === '/vocs');
    expect(vocCalls.map((u) => [u.searchParams.get('managed_system_id'), u.searchParams.get('cursor')])).toEqual([
      [MS_A, null],
      [MS_A, 'c2'],
      [MS_A, null],
    ]);
    expect(screen.getAllByText('첫 쪽 VOC').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: '권한 요청' })).toBeNull();
    laterRefused = false;
  });
});

describe('InboxScreen denial, evictDeniedVocRead, focus, and [guard] C9', () => {
  it('evicts cached VOC data, closes the selected detail, and focuses the denial on visible 403', async () => {
    let deny = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        requestedUrls.push(url);
        if (url.pathname === '/me') return json(SESSION);
        if (url.pathname === '/me/permissions/check') {
          return json({
            state: 'request_access',
            decision: { allow: false, reason: 'no_grant', requestable: [{ workspace_id: 'ws-1' }] },
          });
        }
        if (url.pathname === '/vocs') {
          if (deny) {
            return json(
              {
                code: 'permission.denied',
                message: 'forbidden',
                requestable_permission: { permission: 'voc.read', managed_system_id: MS_A },
              },
              403,
            );
          }
          return json({ items: [row(VOC_1, '수신함 VOC', MS_A)], page: { has_more: false } });
        }
        if (url.pathname === '/nav/counts') return json({ counts: {} });
        return json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 });
      }),
    );

    client.setQueryData(['voc', VOC_1], { id: VOC_1, title: '캐시된 상세' });
    mountScreen(
      <InboxScreen
        view="inbox"
        renderDetail={(id) => (
          <div data-testid="detail-drawer">
            <button type="button">{id}</button>
          </div>
        )}
      />,
      { view: 'inbox', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 },
    );
    expect(await screen.findByText('수신함 VOC')).toBeInTheDocument();
    expect(currentSearch.selected).toBe(VOC_1);
    const opener = screen.getByRole('button', { name: /^수신함 VOC/ });
    opener.focus();
    expect(opener).toHaveFocus();

    deny = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'inbox'] });
    });

    await waitFor(() => expect(screen.queryByText('수신함 VOC')).toBeNull());
    await waitFor(() => expect(currentSearch.selected).toBeUndefined());
    await waitFor(() => expect(client.getQueryData(['voc', VOC_1])).toBeUndefined());
    await waitFor(() => {
      const heading = screen.getByRole('heading', { name: /VOC 처리함/ });
      const card = heading.closest('[tabindex="-1"]');
      expect(card).not.toBeNull();
      expect(card?.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(document.body);
    });
  });

  it('[guard] C9: the access check asks about the Managed System now selected', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        requestedUrls.push(url);
        if (url.pathname === '/me') return json(SESSION);
        if (url.pathname === '/me/permissions/check') {
          return json({
            state: 'request_access',
            decision: { allow: false, reason: 'no_grant', requestable: [{ workspace_id: 'ws-1' }] },
          });
        }
        if (url.pathname === '/vocs') {
          const ms = url.searchParams.get('managed_system_id') ?? MS_A;
          return json(
            {
              code: 'permission.denied',
              message: 'forbidden',
              requestable_permission: { permission: 'voc.read', managed_system_id: ms },
            },
            403,
          );
        }
        if (url.pathname === '/nav/counts') return json({ counts: {} });
        return json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 });
      }),
    );

    mountScreen(<InboxScreen view="inbox" renderDetail={() => null} />, { view: 'inbox', tab: 'untriaged', managedSystem: MS_A });
    await waitFor(() =>
      expect(
        requestedUrls.some(
          (u) => u.pathname === '/me/permissions/check' && u.searchParams.get('managed_system_id') === MS_A,
        ),
      ).toBe(true),
    );

    requestedUrls = [];
    act(() => setSearch({ view: 'inbox', tab: 'untriaged', managedSystem: MS_B }));
    await waitFor(() =>
      expect(
        requestedUrls.some(
          (u) => u.pathname === '/me/permissions/check' && u.searchParams.get('managed_system_id') === MS_B,
        ),
      ).toBe(true),
    );
    const checkSystems = requestedUrls
      .filter((u) => u.pathname === '/me/permissions/check')
      .map((u) => u.searchParams.get('managed_system_id'));
    expect(checkSystems).toContain(MS_B);
    expect(checkSystems).not.toContain(MS_A);
  });
});

interface PendingVocCall {
  url: URL;
  managedSystemId: string | null;
  signal: AbortSignal | undefined;
  resolve: (response: Response) => void;
}

function mountTwoInboxScreens(initialA: Record<string, string>, initialB: Record<string, string>) {
  function Pane({ initial }: { initial: Record<string, string> }) {
    const [search, set] = React.useState<Record<string, string>>(initial);
    const host: HostSeam = {
      canLink: () => true,
      Link: ({ to, children, ...rest }) => (
        <a href={to} {...rest}>
          {children}
        </a>
      ),
      useSearch: () => search,
      useNavigate: () => (to) => set(Object.fromEntries(new URL(to, 'http://localhost').searchParams)),
      useHere: () => `/vocs?${new URLSearchParams(search).toString()}`,
      useTitle: () => undefined,
      notify: () => 'notice',
      dismiss: () => undefined,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    return (
      <FeatureScreenRoot client={client} host={host}>
        <InboxScreen view="inbox" renderDetail={() => null} />
      </FeatureScreenRoot>
    );
  }
  return render(
    <>
      <Pane initial={initialA} />
      <Pane initial={initialB} />
    </>,
  );
}

describe('InboxScreen sibling replacement under real host seam', () => {
  it('keeps sibling replacement running without aborting when another inbox screen is denied', async () => {
    const pendingVocCalls: PendingVocCall[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
        requestedUrls.push(url);
        if (url.pathname === '/me') return Promise.resolve(json(SESSION));
        if (url.pathname === '/me/permissions/check') {
          return Promise.resolve(
            json({
              state: 'request_access',
              decision: { allow: false, reason: 'no_grant', requestable: [{ workspace_id: 'ws-1' }] },
            }),
          );
        }
        if (url.pathname === '/nav/counts') return Promise.resolve(json({ counts: {} }));
        if (url.pathname === '/vocs') {
          return new Promise<Response>((resolve) => {
            pendingVocCalls.push({
              url,
              managedSystemId: url.searchParams.get('managed_system_id'),
              signal: init?.signal ?? undefined,
              resolve,
            });
          });
        }
        return Promise.resolve(json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 }));
      }),
    );

    mountTwoInboxScreens(
      { view: 'inbox', tab: 'untriaged', managedSystem: MS_A },
      { view: 'inbox', tab: 'untriaged', managedSystem: MS_B },
    );
    await waitFor(() => expect(pendingVocCalls).toHaveLength(2));

    await act(async () => {
      pendingVocCalls
        .find((c) => c.managedSystemId === MS_B)
        ?.resolve(json({ items: [row(VOC_2, 'B 이전 행', MS_B)], page: { has_more: false } }));
    });
    expect(await screen.findByText('B 이전 행')).toBeInTheDocument();
    await act(async () => {
      pendingVocCalls
        .find((c) => c.managedSystemId === MS_A)
        ?.resolve(json({ items: [row(VOC_1, 'A 이전 행', MS_A)], page: { has_more: false } }));
    });
    expect(await screen.findByText('A 이전 행')).toBeInTheDocument();
    await act(async () => {
      void client.refetchQueries({ queryKey: ['vocs', 'inbox'], predicate: (query) => JSON.stringify(query.queryKey).includes(MS_A) });
    });
    await waitFor(() => expect(pendingVocCalls).toHaveLength(3));

    // A is asked again and returns 403; B's replacement starts and is held pending while A's visible denial closes its drawer.
    await act(async () => {
      pendingVocCalls[2]
        ?.resolve(
          json(
            {
              code: 'permission.denied',
              message: 'forbidden',
              requestable_permission: { permission: 'voc.read', managed_system_id: MS_A },
            },
            403,
          ),
        );
    });

    await screen.findByRole('heading', { name: /VOC 처리함/ });
    await waitFor(() => expect(pendingVocCalls).toHaveLength(4));
    const replacement = pendingVocCalls[3];
    expect(replacement?.managedSystemId).toBe(MS_B);
    expect(replacement?.signal?.aborted).toBe(false);
    expect(screen.queryByText('B 이전 행')).toBeNull();

    await act(async () => {
      replacement?.resolve(json({ items: [row(VOC_3, 'B 최신 행', MS_B)], page: { has_more: false } }));
    });
    expect(await screen.findByText('B 최신 행')).toBeInTheDocument();
    expect(pendingVocCalls.map((c) => c.managedSystemId)).toEqual([MS_A, MS_B, MS_A, MS_B]);
  });

  it('shows loading instead of empty state during an offline inbox replacement, then renders the answer after reconnect', async () => {
    const pendingVocCalls: PendingVocCall[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
        requestedUrls.push(url);
        if (url.pathname === '/me') return Promise.resolve(json(SESSION));
        if (url.pathname === '/me/permissions/check') {
          return Promise.resolve(
            json({
              state: 'request_access',
              decision: { allow: false, reason: 'no_grant', requestable: [{ workspace_id: 'ws-1' }] },
            }),
          );
        }
        if (url.pathname === '/nav/counts') return Promise.resolve(json({ counts: {} }));
        if (url.pathname === '/vocs') {
          return new Promise<Response>((resolve) => {
            pendingVocCalls.push({
              url,
              managedSystemId: url.searchParams.get('managed_system_id'),
              signal: init?.signal ?? undefined,
              resolve,
            });
          });
        }
        return Promise.resolve(json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 }));
      }),
    );

    mountTwoInboxScreens(
      { view: 'inbox', tab: 'untriaged', managedSystem: MS_A },
      { view: 'inbox', tab: 'untriaged', managedSystem: MS_B },
    );
    await waitFor(() => expect(pendingVocCalls).toHaveLength(2));

    await act(async () => {
      pendingVocCalls
        .find((c) => c.managedSystemId === MS_A)
        ?.resolve(json({ items: [row(VOC_1, 'A 행', MS_A)], page: { has_more: false } }));
      pendingVocCalls
        .find((c) => c.managedSystemId === MS_B)
        ?.resolve(json({ items: [row(VOC_2, 'B 이전 행', MS_B)], page: { has_more: false } }));
    });
    expect(await screen.findByText('A 행')).toBeInTheDocument();
    expect(await screen.findByText('B 이전 행')).toBeInTheDocument();

    // Start A's refetch, then go offline before A's 403 arrives so B's replacement pauses offline.
    void client.refetchQueries({
      queryKey: ['vocs', 'inbox', 'pages'],
      predicate: (query) => {
        const seg = query.queryKey[3];
        return typeof seg === 'object' && seg !== null && 'managedSystemId' in seg && seg.managedSystemId === MS_A;
      },
    });
    await waitFor(() => expect(pendingVocCalls).toHaveLength(3));
    act(() => onlineManager.setOnline(false));

    await act(async () => {
      pendingVocCalls[2]?.resolve(
        json(
          {
            code: 'permission.denied',
            message: 'forbidden',
            requestable_permission: { permission: 'voc.read', managed_system_id: MS_A },
          },
          403,
        ),
      );
    });

    await waitFor(() => expect(screen.queryByText('B 이전 행')).toBeNull());
    expect(screen.getByRole('rowgroup', { name: 'VOC 목록 로딩 중' })).toBeInTheDocument();
    expect(screen.queryByText('큐가 비었습니다')).toBeNull();

    // Reconnect: B's replacement runs and renders its own fresh answer.
    const bCallsBeforeReconnect = pendingVocCalls.filter((c) => c.managedSystemId === MS_B).length;
    act(() => onlineManager.setOnline(true));
    await waitFor(() =>
      expect(pendingVocCalls.filter((c) => c.managedSystemId === MS_B)).toHaveLength(bCallsBeforeReconnect + 1),
    );
    const bReplacement = pendingVocCalls.filter((c) => c.managedSystemId === MS_B).at(-1);
    await act(async () => {
      bReplacement?.resolve(json({ items: [row(VOC_3, 'B 재연결 행', MS_B)], page: { has_more: false } }));
    });
    expect(await screen.findByText('B 재연결 행')).toBeInTheDocument();
  });
});

describe('later-page non-403 failures keep loaded rows and paging retry', () => {
  const errorBody = (status: number) => {
    if (status === 422) return json({ code: 'validation.failed', message: 'invalid cursor' }, 422);
    if (status === 401) return json({ code: 'auth.session_invalid', message: 'unauthenticated' }, 401);
    return json({ code: 'internal.unexpected', message: 'unavailable' }, 503);
  };

  it.each([422, 401, 503])('inbox keeps loaded rows and paging retry on later page %i', async (status) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        requestedUrls.push(url);
        if (url.pathname === '/me') return json(SESSION);
        if (url.pathname === '/me/permissions/scope') return json({ scope: { kind: 'all' } });
        if (url.pathname === '/nav/counts') return json({ counts: {} });
        if (url.pathname === '/vocs') {
          if (url.searchParams.has('cursor')) return errorBody(status);
          return json({ items: [row(VOC_1, '수신함 첫 쪽', MS_A)], page: { has_more: true, cursor: 'c2' } });
        }
        return json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 });
      }),
    );

    mountScreen(<InboxScreen view="inbox" renderDetail={() => null} />, {
      view: 'inbox',
      tab: 'untriaged',
      managedSystem: MS_A,
    });
    expect(await screen.findByText('수신함 첫 쪽')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.getByText('수신함 첫 쪽')).toBeInTheDocument();

    const vocCalls = requestedUrls.filter((u) => u.pathname === '/vocs');
    expect(vocCalls.map((u) => u.searchParams.get('cursor'))).toEqual([null, 'c2', 'c2']);
  });

  it.each([422, 401, 503])('my view keeps loaded rows and paging retry on later page %i', async (status) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        requestedUrls.push(url);
        if (url.pathname === '/me') return json(SESSION);
        if (url.pathname === '/me/permissions/scope') return json({ scope: { kind: 'all' } });
        if (url.pathname === '/nav/counts') return json({ counts: {} });
        if (url.pathname === '/vocs') {
          if (url.searchParams.has('cursor')) return errorBody(status);
          return json({ items: [row(VOC_1, '내 VOC 첫 쪽', MS_A)], page: { has_more: true, cursor: 'c2' } });
        }
        return json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 });
      }),
    );

    mountScreen(<InboxScreen view="my" renderDetail={() => null} />, {
      view: 'my',
      managedSystem: MS_A,
    });
    expect(await screen.findByText('내 VOC 첫 쪽')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.getByText('내 VOC 첫 쪽')).toBeInTheDocument();

    const vocCalls = requestedUrls.filter((u) => u.pathname === '/vocs');
    expect(vocCalls.map((u) => u.searchParams.get('cursor'))).toEqual([null, 'c2', 'c2']);
  });

  it.each([422, 401, 503])('triage keeps loaded pages and paging retry on later page %i', async (status) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        requestedUrls.push(url);
        if (url.pathname === '/me') return json(SESSION);
        if (url.pathname === '/me/permissions/check') return json({ state: 'approved', decision: { allow: true } });
        if (url.pathname === '/me/permissions/scope') return json({ scope: { kind: 'scoped', managed_system_ids: [MS_A] } });
        if (url.pathname === '/nav/counts') return json({ counts: {} });
        if (url.pathname === '/vocs') {
          const cursor = url.searchParams.get('cursor');
          if (cursor === 'c2') {
            return json({ items: [row(VOC_2, '분류 둘째 쪽', MS_A)], page: { has_more: true, cursor: 'c3' } });
          }
          if (cursor === 'c3') return errorBody(status);
          return json({ items: [row(VOC_1, '분류 첫 쪽', MS_A)], page: { has_more: true, cursor: 'c2' } });
        }
        return json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 });
      }),
    );

    mountScreen(<TriageScreen />, { view: 'triage', tab: 'untriaged', managedSystem: MS_A });
    expect((await screen.findAllByText('분류 첫 쪽')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /더 / }));
    expect((await screen.findAllByText('분류 둘째 쪽')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /더 / }));
    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.getAllByText('분류 첫 쪽').length).toBeGreaterThan(0);
    expect(screen.getAllByText('분류 둘째 쪽').length).toBeGreaterThan(0);

    const vocCalls = requestedUrls.filter((u) => u.pathname === '/vocs');
    // One chain: a manual or automatic next page makes one attempt on 503 (C9); 422 and 401 are final.
    expect(vocCalls.map((u) => u.searchParams.get('cursor'))).toEqual([null, 'c2', 'c3']);
  });
});
