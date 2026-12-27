import type { VocDetailEnvelope, VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { VOC_TRIAGE_PAGING_COPY } from '../../../../lib/copy/voc-views';
import { FeatureScreenRoot } from '../../../../global-screens/FeatureScreenRoot';
import type { HostSeam } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { TriageScreen } from '../../components/triage/TriageScreen';

const MS_A = '10000000-0000-4000-8000-000000000001';
const VOC_1 = '10000000-0000-4000-8000-000000000101';
const VOC_2 = '10000000-0000-4000-8000-000000000102';
const ME_ID = '10000000-0000-4000-8000-000000000099';
const AT = '2026-11-20T00:00:00.000Z';

const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const listRow = (id: string, title: string): VocListItem => ({
  id,
  display_id: `VOC-${id.slice(-3)}`,
  title,
  primary_managed_system_id: MS_A,
  analytics_area_id: null,
  reporter_id: ME_ID,
  owner_user_id: null,
  owner_team_id: null,
  severity: 'medium',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: AT,
  updated_at: AT,
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
});

const detailEnvelope = (id: string, title: string): VocDetailEnvelope =>
  ({
    id,
    display_id: `VOC-${id.slice(-3)}`,
    title,
    primary_managed_system_id: MS_A,
    analytics_area_id: null,
    reporter_id: ME_ID,
    owner_user_id: null,
    owner_team_id: null,
    severity: 'medium',
    reporter_facing_status: 'received',
    triage_state: 'untriaged',
    source_context: 'direct_use',
    created_at: AT,
    updated_at: AT,
    similar_count: 0,
    similar: { items: [] },
    description_rich_content: doc(`${title} 본문`),
    next_actions: [],
    next_reporter_states: { allowed: [], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: [],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachments: [],
    attachment_count: 0,
  }) as unknown as VocDetailEnvelope;

const summaryEnvelope = (id: string): VocSummaryEnvelope => ({
  id,
  display_id: `VOC-${id.slice(-3)}`,
  primary_managed_system_id: MS_A,
  reporter_facing_status: 'received',
  created_at: AT,
  permission_decisions: {
    _self: {
      state: 'request_access',
      requestable_permission: {
        permission: 'voc.read',
        managed_system_id: MS_A,
        reason_required: false,
      },
    },
  },
});

const SESSION = {
  actor: {
    id: ME_ID,
    external_id: 'op-1',
    email: 'op@x.test',
    display_name: '운영자',
    role_level: 'admin',
  },
  workspace_id: 'ws-1',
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

type Responder = (url: URL, init?: RequestInit) => Response | Promise<Response>;

let client: QueryClient;
let requestedUrls: Array<{ method: string; url: URL }>;
let currentSearch: Record<string, string>;

function mountTriage(initial: Record<string, string>) {
  currentSearch = initial;
  function Harness() {
    const [search, set] = React.useState<Record<string, string>>(initial);
    currentSearch = search;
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
        <TriageScreen />
      </FeatureScreenRoot>
    );
  }
  return render(<Harness />);
}

function installTransport(handlers: {
  triage?: Responder;
  detail?: (id: string, url: URL, init?: RequestInit) => Response | Promise<Response>;
  patch?: (id: string, url: URL, init?: RequestInit) => Response | Promise<Response>;
}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const method = (init?.method ?? 'GET').toUpperCase();
      requestedUrls.push({ method, url });

      if (url.pathname === '/me') return json(SESSION);
      if (url.pathname === '/me/permissions/check')
        return json({ state: 'approved', decision: { allow: true } });
      if (url.pathname === '/me/permissions/scope')
        return json({ scope: { kind: 'scoped', managed_system_ids: [MS_A] } });
      if (url.pathname === '/nav/counts') return json({ counts: { 'voc.triage': 2 } });
      if (url.pathname === '/vocs') {
        if (handlers.triage) return handlers.triage(url, init);
        return json({
          items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')],
          page: { has_more: false },
        });
      }
      const detailMatch = /^\/vocs\/([^/]+)$/.exec(url.pathname);
      const matchedId = detailMatch?.[1];
      if (matchedId !== undefined) {
        if (method === 'PATCH' && handlers.patch) return handlers.patch(matchedId, url, init);
        if (handlers.detail) return handlers.detail(matchedId, url, init);
        return json(
          detailEnvelope(matchedId, matchedId === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC'),
        );
      }
      if (url.pathname.endsWith('/recommendations'))
        return json({ available: false, reason: 'provider_disabled', items: [] });
      if (url.pathname.endsWith('/conversation'))
        return json({ items: [], page: { has_more: false } });
      if (url.pathname.startsWith('/actors')) return json({ actors: [] });
      if (url.pathname.startsWith('/managed-systems'))
        return json({ items: [{ id: MS_A, name: '시스템 A', slug: 'sys-a', archived_at: null }] });
      if (url.pathname.startsWith('/analytics-areas')) return json({ items: [] });
      return json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0 });
    }),
  );
}

const detailRequests = (id: string) =>
  requestedUrls.filter((r) => r.method === 'GET' && r.url.pathname === `/vocs/${id}`);

beforeEach(() => {
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  requestedUrls = [];
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

describe('triage panel keeps the same result whichever answers first, queue or detail', () => {
  it.each([
    { mode: 'selected', order: 'queue-first' },
    { mode: 'selected', order: 'detail-first' },
    { mode: 'first', order: 'queue-first' },
    { mode: 'first', order: 'detail-first' },
  ] as const)(
    '$mode VOC, $order: summary view and URL stay and the next VOC detail is not requested',
    async ({ mode, order }) => {
      let hold = false;
      const list = deferred<Response>();
      const detail = deferred<Response>();

      installTransport({
        triage: () =>
          hold
            ? list.promise
            : json({
                items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')],
                page: { has_more: false },
              }),
        detail: (id) =>
          id === VOC_1 && hold
            ? detail.promise
            : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC')),
      });

      const initial: Record<string, string> =
        mode === 'selected'
          ? { view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 }
          : { view: 'triage', tab: 'untriaged', managedSystem: MS_A };
      mountTriage(initial);

      const queue = await screen.findByRole('tabpanel');
      await screen.findByText('첫 번째 VOC 본문');
      expect(detailRequests(VOC_2)).toHaveLength(0);

      hold = true;
      act(() => {
        void client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
        void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
      });

      await waitFor(() => {
        expect(detailRequests(VOC_1).length).toBeGreaterThanOrEqual(2);
      });

      const resolveQueue = () =>
        act(async () => {
          list.resolve(json({ items: [listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }));
        });
      const resolveDetail = () =>
        act(async () => {
          detail.resolve(json(summaryEnvelope(VOC_1)));
        });

      if (order === 'queue-first') {
        await resolveQueue();
        await waitFor(() => expect(within(queue).queryByText('첫 번째 VOC')).toBeNull());
        // Still waiting for the detail read: VOC_1 stays on screen and VOC_2 is not requested.
        expect(screen.getByText('첫 번째 VOC 본문')).toBeInTheDocument();
        expect(detailRequests(VOC_2)).toHaveLength(0);
        await resolveDetail();
      } else {
        await resolveDetail();
        await screen.findByText(/권한 요청이 필요/);
        await resolveQueue();
      }

      const panel = await screen.findByTestId('triage-panel-column');
      await waitFor(() => expect(within(panel).getByText(/권한 요청이 필요/)).toBeInTheDocument());
      expect(within(panel).getByText('VOC-101')).toBeInTheDocument();
      expect(screen.queryByText('첫 번째 VOC 본문')).toBeNull();
      expect(screen.queryByText('두 번째 VOC 본문')).toBeNull();
      expect(within(queue).queryByText('첫 번째 VOC')).toBeNull();
      expect(currentSearch.selected).toBe(mode === 'selected' ? VOC_1 : undefined);
      expect(detailRequests(VOC_2)).toHaveLength(0);
    },
  );

  it('queue first then summary with no other row left keeps the summary view and URL', async () => {
    let hold = false;
    const list = deferred<Response>();
    const detail = deferred<Response>();

    installTransport({
      triage: () =>
        hold
          ? list.promise
          : json({ items: [listRow(VOC_1, '첫 번째 VOC')], page: { has_more: false } }),
      detail: (id) =>
        id === VOC_1 && hold ? detail.promise : json(detailEnvelope(id, '첫 번째 VOC')),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const queue = await screen.findByRole('tabpanel');
    await screen.findByText('첫 번째 VOC 본문');

    hold = true;
    act(() => {
      void client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => expect(detailRequests(VOC_1).length).toBeGreaterThanOrEqual(2));

    await act(async () => {
      list.resolve(json({ items: [], page: { has_more: false } }));
    });
    await waitFor(() => expect(within(queue).queryByText('첫 번째 VOC')).toBeNull());
    expect(screen.getByText('첫 번째 VOC 본문')).toBeInTheDocument();

    await act(async () => {
      detail.resolve(json(summaryEnvelope(VOC_1)));
    });

    const panel = await screen.findByTestId('triage-panel-column');
    await waitFor(() => expect(within(panel).getByText(/권한 요청이 필요/)).toBeInTheDocument());
    expect(within(panel).getByText('VOC-101')).toBeInTheDocument();
    expect(screen.queryByText('첫 번째 VOC 본문')).toBeNull();
    expect(currentSearch.selected).toBe(VOC_1);
  });
});

describe('a VOC shown in place of the one the URL names', () => {
  it.each(['queue-first', 'detail-first'] as const)('%s: its summary view stays after its row leaves', async (order) => {
    const VOC_3 = '10000000-0000-4000-8000-000000000103';
    const titles: Record<string, string> = { [VOC_1]: '첫 번째 VOC', [VOC_2]: '두 번째 VOC', [VOC_3]: '세 번째 VOC' };
    const page = (...ids: string[]) => json({ items: ids.map((id) => listRow(id, titles[id] ?? '')), page: { has_more: false } });
    let rows = [VOC_1, VOC_2, VOC_3];
    let hold = false;
    const list = deferred<Response>();
    const detail = deferred<Response>();
    installTransport({
      triage: () => (hold ? list.promise : page(...rows)),
      detail: (id) => (id === VOC_2 && hold ? detail.promise : json(detailEnvelope(id, titles[id] ?? ''))),
    });
    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const queue = await screen.findByRole('tabpanel');
    await screen.findByText('첫 번째 VOC 본문');
    rows = [VOC_2, VOC_3];
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
    });
    await screen.findByText('두 번째 VOC 본문');
    expect(currentSearch.selected).toBe(VOC_1);

    hold = true;
    const readsBefore = detailRequests(VOC_2).length;
    act(() => {
      void client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      void client.refetchQueries({ queryKey: ['voc', VOC_2], exact: true });
    });
    await waitFor(() => expect(detailRequests(VOC_2)).toHaveLength(readsBefore + 1));
    const answers = {
      queue: () => act(async () => list.resolve(page(VOC_3))),
      detail: () => act(async () => detail.resolve(json(summaryEnvelope(VOC_2)))),
    };
    await answers[order === 'queue-first' ? 'queue' : 'detail']();
    await waitFor(() => expect(within(queue).queryByText('두 번째 VOC')).toBeNull());
    await answers[order === 'queue-first' ? 'detail' : 'queue']();

    const panel = await screen.findByTestId('triage-panel-column');
    expect(await within(panel).findByText('VOC-102')).toBeInTheDocument();
    expect(within(panel).getByText(/권한 요청이 필요/)).toBeInTheDocument();
    expect(screen.queryByText('두 번째 VOC 본문')).toBeNull();
    expect(currentSearch.selected).toBe(VOC_1);
    expect(detailRequests(VOC_3)).toHaveLength(0);
  });
});

describe('queue first, then non-summary detail outcome moves on to the next VOC', () => {
  it.each(['readable', '403', 'transient'] as const)(
    'queue first, then %s moves to the next VOC and drops the former content',
    async (outcome) => {
      let hold = false;
      const list = deferred<Response>();
      const detailFirst = deferred<Response>();
      const detailRetry = deferred<Response>();
      let heldDetailCalls = 0;

      installTransport({
        triage: () =>
          hold
            ? list.promise
            : json({
                items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')],
                page: { has_more: false },
              }),
        detail: (id) => {
          if (id === VOC_1 && hold) {
            heldDetailCalls += 1;
            return heldDetailCalls === 1 ? detailFirst.promise : detailRetry.promise;
          }
          return json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC'));
        },
      });

      mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      const queue = await screen.findByRole('tabpanel');
      await screen.findByText('첫 번째 VOC 본문');

      hold = true;
      act(() => {
        void client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
        void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
      });

      await waitFor(() => expect(heldDetailCalls).toBe(1));

      await act(async () => {
        list.resolve(json({ items: [listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }));
      });
      await waitFor(() => expect(within(queue).queryByText('첫 번째 VOC')).toBeNull());
      expect(screen.getByText('첫 번째 VOC 본문')).toBeInTheDocument();
      expect(detailRequests(VOC_2)).toHaveLength(0);

      if (outcome === 'readable') {
        await act(async () => {
          detailFirst.resolve(json(detailEnvelope(VOC_1, '첫 번째 VOC')));
        });
      } else if (outcome === '403') {
        await act(async () => {
          detailFirst.resolve(json({ code: 'permission.denied', message: 'forbidden' }, 403));
        });
      } else {
        await act(async () => {
          detailFirst.resolve(json({ code: 'service.unavailable', message: 'busy' }, 503));
        });
        await waitFor(() => expect(heldDetailCalls).toBe(2));
        // Still waiting while the retry is running.
        expect(screen.getByText('첫 번째 VOC 본문')).toBeInTheDocument();
        expect(detailRequests(VOC_2)).toHaveLength(0);
        await act(async () => {
          detailRetry.resolve(json({ code: 'service.unavailable', message: 'busy' }, 503));
        });
      }

      expect(await screen.findByText('두 번째 VOC 본문')).toBeInTheDocument();
      expect(screen.queryByText('첫 번째 VOC 본문')).toBeNull();
      expect(detailRequests(VOC_2).length).toBeGreaterThanOrEqual(1);
    },
  );
});

describe('row leaves with no detail read running', () => {
  it('moves to the next VOC at once without starting a detail read for the removed row', async () => {
    let removed = false;

    installTransport({
      triage: () =>
        json({
          items: removed
            ? [listRow(VOC_2, '두 번째 VOC')]
            : [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')],
          page: { has_more: false },
        }),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    await screen.findByText('첫 번째 VOC 본문');
    const voc1ReadsBefore = detailRequests(VOC_1).length;

    removed = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
    });

    expect(await screen.findByText('두 번째 VOC 본문')).toBeInTheDocument();
    expect(screen.queryByText('첫 번째 VOC 본문')).toBeNull();
    expect(detailRequests(VOC_1)).toHaveLength(voc1ReadsBefore);
    expect(detailRequests(VOC_2).length).toBeGreaterThanOrEqual(1);
  });
});

describe('what ends the wait besides the detail', () => {
  const rowsOf = (...ids: string[]) => ids.map((id) => listRow(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC'));

  it('a refused later page takes the panel away with the queue', async () => {
    let hold = false;
    let detailHeld = false;
    const first = deferred<Response>();
    const detail = deferred<Response>();
    installTransport({
      triage: (url) => {
        if (url.searchParams.get('cursor')) {
          hold = true;
          return json({ code: 'permission.denied', message: 'forbidden' }, 403);
        }
        return hold ? first.promise : json({ items: rowsOf(VOC_1, VOC_2), page: { has_more: true, cursor: 'next' } });
      },
      detail: (id) => (detailHeld && id === VOC_1 ? detail.promise : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC'))),
    });
    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    await screen.findByText('첫 번째 VOC 본문');
    detailHeld = true;
    act(() => {
      void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await waitFor(() => expect(detailRequests(VOC_1)).toHaveLength(2));

    fireEvent.click(screen.getByRole('button', { name: VOC_TRIAGE_PAGING_COPY.more }));
    await waitFor(() => expect(screen.queryByText('첫 번째 VOC 본문')).toBeNull());
    expect(screen.queryByTestId('triage-panel-column')).toBeNull();
    // Neither the detail nor the first page has answered yet.
    await act(async () => first.resolve(json({ items: rowsOf(VOC_2), page: { has_more: false } })));
    expect(await screen.findByText('두 번째 VOC 본문')).toBeInTheDocument();
  });

  it.each(['while its detail is read', 'after its summary'] as const)(
    'the selected VOC takes the panel back from the one shown in its place, %s',
    async (when) => {
      let rows = rowsOf(VOC_1, VOC_2);
      let detailHeld = false;
      const detail = deferred<Response>();
      installTransport({
        triage: () => json({ items: rows, page: { has_more: false } }),
        detail: (id) => (detailHeld && id === VOC_2 ? detail.promise : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC'))),
      });
      const answerQueue = async (...ids: string[]) => {
        rows = rowsOf(...ids);
        await act(async () => {
          await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
        });
      };
      mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
      await screen.findByText('첫 번째 VOC 본문');
      await answerQueue(VOC_2);
      await screen.findByText('두 번째 VOC 본문');

      detailHeld = true;
      act(() => {
        void client.refetchQueries({ queryKey: ['voc', VOC_2], exact: true });
      });
      await answerQueue();
      expect(screen.getByText('두 번째 VOC 본문')).toBeInTheDocument();
      if (when === 'after its summary') {
        await act(async () => detail.resolve(json(summaryEnvelope(VOC_2))));
        await screen.findByText('VOC-102');
      }

      await answerQueue(VOC_1);
      expect(await screen.findByText('첫 번째 VOC 본문')).toBeInTheDocument();
      expect(screen.queryByText('두 번째 VOC 본문')).toBeNull();
      expect(screen.queryByText('VOC-102')).toBeNull();
      expect(currentSearch.selected).toBe(VOC_1);
      expect(within(screen.getByRole('tabpanel')).getByRole('button', { name: /VOC-101/ })).toHaveAttribute('aria-selected', 'true');
    },
  );
});

describe('interruptions during the wait', () => {
  it('selecting another VOC during the wait switches to it at once', async () => {
    let hold = false;
    const list = deferred<Response>();
    const detail = deferred<Response>();

    installTransport({
      triage: () =>
        hold
          ? list.promise
          : json({
              items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')],
              page: { has_more: false },
            }),
      detail: (id) =>
        id === VOC_1 && hold
          ? detail.promise
          : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC')),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const queue = await screen.findByRole('tabpanel');
    await screen.findByText('첫 번째 VOC 본문');

    hold = true;
    act(() => {
      void client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await waitFor(() => expect(detailRequests(VOC_1).length).toBeGreaterThanOrEqual(2));

    await act(async () => {
      list.resolve(json({ items: [listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }));
    });
    await waitFor(() => expect(within(queue).queryByText('첫 번째 VOC')).toBeNull());
    expect(screen.getByText('첫 번째 VOC 본문')).toBeInTheDocument();

    fireEvent.click(within(queue).getByText('두 번째 VOC'));
    expect(await screen.findByText('두 번째 VOC 본문')).toBeInTheDocument();
    expect(screen.queryByText('첫 번째 VOC 본문')).toBeNull();
    expect(currentSearch.selected).toBe(VOC_2);
    expect(detailRequests(VOC_2).length).toBeGreaterThanOrEqual(1);

    // A late summary answer for VOC_1 must not replace VOC_2.
    await act(async () => {
      detail.resolve(json(summaryEnvelope(VOC_1)));
    });
    expect(screen.getByText('두 번째 VOC 본문')).toBeInTheDocument();
    expect(screen.queryByText(/권한 요청이 필요/)).toBeNull();
  });

  it('changing the tab during the wait ends the wait at once', async () => {
    let hold = false;
    const list = deferred<Response>();
    const detail = deferred<Response>();

    installTransport({
      triage: (url) => {
        if (url.searchParams.get('tab') === 'unassigned') {
          return json({ items: [listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } });
        }
        return hold
          ? list.promise
          : json({
              items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')],
              page: { has_more: false },
            });
      },
      detail: (id) =>
        id === VOC_1 && hold
          ? detail.promise
          : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC')),
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const queue = await screen.findByRole('tabpanel');
    await screen.findByText('첫 번째 VOC 본문');

    hold = true;
    act(() => {
      void client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await waitFor(() => expect(detailRequests(VOC_1).length).toBeGreaterThanOrEqual(2));

    await act(async () => {
      list.resolve(json({ items: [listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }));
    });
    await waitFor(() => expect(within(queue).queryByText('첫 번째 VOC')).toBeNull());
    expect(screen.getByText('첫 번째 VOC 본문')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: /미배정/ }));
    expect(await screen.findByText('두 번째 VOC 본문')).toBeInTheDocument();
    expect(screen.queryByText('첫 번째 VOC 본문')).toBeNull();
    expect(currentSearch.tab).toBe('unassigned');
    expect(currentSearch.selected).toBeUndefined();
  });

  it('confirming the VOC on screen during the wait moves on cleanly without sticking', async () => {
    let hold = false;
    const list = deferred<Response>();
    const detail = deferred<Response>();
    const patch = deferred<Response>();

    installTransport({
      triage: () =>
        hold
          ? list.promise
          : json({
              items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')],
              page: { has_more: false },
            }),
      detail: (id) =>
        id === VOC_1 && hold
          ? detail.promise
          : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC')),
      patch: () => patch.promise,
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    const queue = await screen.findByRole('tabpanel');
    await screen.findByText('첫 번째 VOC 본문');

    hold = true;
    act(() => {
      void client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
      void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await waitFor(() => expect(detailRequests(VOC_1).length).toBeGreaterThanOrEqual(2));

    await act(async () => {
      list.resolve(json({ items: [listRow(VOC_2, '두 번째 VOC')], page: { has_more: false } }));
    });
    await waitFor(() => expect(within(queue).queryByText('첫 번째 VOC')).toBeNull());
    expect(screen.getByText('첫 번째 VOC 본문')).toBeInTheDocument();

    fireEvent.click(within(screen.getByTestId('triage-panel-column')).getByRole('button', { name: /확정/ }));

    expect(await screen.findByText('두 번째 VOC 본문')).toBeInTheDocument();
    expect(screen.queryByText('첫 번째 VOC 본문')).toBeNull();
    expect(currentSearch.selected).toBe(VOC_2);
    expect(requestedUrls.some((r) => r.method === 'PATCH' && r.url.pathname === `/vocs/${VOC_1}`)).toBe(true);

    // A stale write selects the VOC again. Its row is still gone from the queue, so the next one keeps the panel.
    await act(async () => {
      patch.resolve(json({ code: 'conflict.stale_write', message: 'stale' }, 409));
    });
    await waitFor(() => expect(currentSearch.selected).toBe(VOC_1));
    expect(await screen.findByText('두 번째 VOC 본문')).toBeInTheDocument();
    expect(screen.queryByText('첫 번째 VOC 본문')).toBeNull();
  });
});

describe('operator command while the detail is being read', () => {
  it('moves on to the next VOC at once without waiting for the detail read', async () => {
    let holdDetail = false;
    const detail = deferred<Response>();
    const patch = deferred<Response>();

    installTransport({
      triage: () =>
        json({
          items: [listRow(VOC_1, '첫 번째 VOC'), listRow(VOC_2, '두 번째 VOC')],
          page: { has_more: false },
        }),
      detail: (id) =>
        id === VOC_1 && holdDetail
          ? detail.promise
          : json(detailEnvelope(id, id === VOC_1 ? '첫 번째 VOC' : '두 번째 VOC')),
      patch: () => patch.promise,
    });

    mountTriage({ view: 'triage', tab: 'untriaged', managedSystem: MS_A, selected: VOC_1 });
    await screen.findByText('첫 번째 VOC 본문');

    holdDetail = true;
    act(() => {
      void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await waitFor(() => expect(detailRequests(VOC_1).length).toBeGreaterThanOrEqual(2));

    fireEvent.click(within(screen.getByTestId('triage-panel-column')).getByRole('button', { name: /확정/ }));

    expect(await screen.findByText('두 번째 VOC 본문')).toBeInTheDocument();
    expect(screen.queryByText('첫 번째 VOC 본문')).toBeNull();
    expect(currentSearch.selected).toBe(VOC_2);
    expect(detailRequests(VOC_2).length).toBeGreaterThanOrEqual(1);
  });
});
