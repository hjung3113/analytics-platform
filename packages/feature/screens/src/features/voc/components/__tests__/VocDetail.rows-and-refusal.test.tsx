import type { VocDetailEnvelope, VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import { runTriageCompensation } from '../../lib/triage-compensation';
import type { TriageSnapshot } from '../../lib/triage-types';
import { useVocDetailParts } from '../detail/useVocDetailParts';
import { ReporterVocDetail } from '../reporter/ReporterVocDetail';

const VOC_1 = '11111111-1111-4111-8111-111111111111';
const VOC_2 = '22222222-2222-4222-8222-222222222222';
const ME = '44444444-4444-4444-8444-444444444444';
const MS = '33333333-3333-4333-8333-333333333333';

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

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

const detailEnvelope = (id: string, title: string): VocDetailEnvelope =>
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

let client: QueryClient;
let inboxAnswer: Responder;
let triageAnswer: Responder;
let myAnswer: Responder;
let detailAnswer: Responder;
let patchAnswer: Responder;

function mount(element: React.ReactElement) {
  return render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={HOST}>{element}</HostSeamProvider>
    </QueryClientProvider>,
  );
}

function ListsAndOperatorDetail({ vocId }: { vocId: string }) {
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
      <VocDetailPanel vocId={vocId} onClose={() => undefined} />
    </div>
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  const twoRows = () =>
    json({
      items: [listItem(VOC_1, '첫 번째 VOC'), listItem(VOC_2, '두 번째 VOC')],
      page: { has_more: true, cursor: 'c-next' },
    });
  inboxAnswer = twoRows;
  triageAnswer = twoRows;
  myAnswer = twoRows;
  detailAnswer = () => json(detailEnvelope(VOC_1, '첫 번째 VOC'));
  patchAnswer = () => json({ id: VOC_1, triage_state: 'untriaged', updated_at: '2026-07-23T00:00:00.000Z' });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (path === '/me') return json(SESSION);
      if (path === '/actors?workspace=current') return json({ actors: [] });
      if (path.startsWith('/me/permissions/check')) return json({ state: 'approved', decision: { allow: true } });
      if (path.startsWith(`/vocs/${VOC_1}/conversation`)) return json({ items: [], page: { has_more: false } });
      if (path === `/vocs/${VOC_1}` && method === 'PATCH') return patchAnswer(path, init);
      if (path === `/vocs/${VOC_1}`) return detailAnswer(path, init);
      if (path.startsWith('/vocs?')) {
        if (path.includes('view=inbox')) return inboxAnswer(path, init);
        if (path.includes('view=triage')) return triageAnswer(path, init);
        if (path.includes('view=my')) return myAnswer(path, init);
      }
      return json({ code: 'internal.unexpected', message: 'unhandled' }, 500);
    }),
  );
});

afterEach(() => {
  onlineManager.setOnline(true);
  client.clear();
  vi.unstubAllGlobals();
});

describe('VOC lists follow detail refusals and summaries (R6)', () => {
  it.each([
    ['404', 404, 'not_found.record'],
    ['403', 403, 'permission.denied'],
  ])('detail %s removes the row from inbox, triage and my, keeps it out when an in-flight list read settles, and shows it again on a later read', async (_label, status, code) => {
    mount(<ListsAndOperatorDetail vocId={VOC_1} />);

    await waitFor(() => {
      expect(within(screen.getByTestId('inbox-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
      expect(within(screen.getByTestId('triage-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
      expect(within(screen.getByTestId('my-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
    });

    // Start in-flight list reads BEFORE the detail refusal arrives.
    const inflightInbox = deferred<Response>();
    const inflightTriage = deferred<Response>();
    let inboxCall = 0;
    let triageCall = 0;
    inboxAnswer = () => {
      inboxCall += 1;
      if (inboxCall === 1) return inflightInbox.promise;
      if (inboxCall === 2) {
        // Automatic re-read triggered by row removal reflects the server's post-refusal list.
        return json({
          items: [listItem(VOC_2, '두 번째 VOC')],
          page: { has_more: true, cursor: 'c-after-refusal' },
        });
      }
      return json({
        items: [listItem(VOC_1, '첫 번째 VOC'), listItem(VOC_2, '두 번째 VOC')],
        page: { has_more: true, cursor: 'c-later' },
      });
    };
    triageAnswer = () => {
      triageCall += 1;
      if (triageCall === 1) return inflightTriage.promise;
      if (triageCall === 2) {
        return json({
          items: [listItem(VOC_2, '두 번째 VOC')],
          page: { has_more: false },
        });
      }
      return json({
        items: [listItem(VOC_1, '첫 번째 VOC'), listItem(VOC_2, '두 번째 VOC')],
        page: { has_more: false },
      });
    };
    myAnswer = () =>
      json({
        items: [listItem(VOC_2, '두 번째 VOC')],
        page: { has_more: false },
      });

    act(() => {
      void client.refetchQueries({ queryKey: ['vocs', 'inbox'] });
      void client.refetchQueries({ queryKey: ['vocs', 'triage'] });
    });
    await waitFor(() => expect(inboxCall === 1 && triageCall === 1).toBe(true));

    // Detail returns 404 or 403 while those list reads are still running.
    detailAnswer = () => json({ code, message: 'refused' }, status);
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => {
      expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).toBeNull();
      expect(within(screen.getByTestId('triage-list')).queryByText('첫 번째 VOC')).toBeNull();
      expect(within(screen.getByTestId('my-list')).queryByText('첫 번째 VOC')).toBeNull();
    });
    expect(within(screen.getByTestId('inbox-list')).getByText('두 번째 VOC')).toBeInTheDocument();
    expect(within(screen.getByTestId('triage-list')).getByText('두 번째 VOC')).toBeInTheDocument();

    // The already-running list reads settle afterwards with the row: it must stay gone.
    await act(async () => {
      inflightInbox.resolve(
        json({
          items: [listItem(VOC_1, '첫 번째 VOC'), listItem(VOC_2, '두 번째 VOC')],
          page: { has_more: true, cursor: 'c-inflight' },
        }),
      );
      inflightTriage.resolve(
        json({
          items: [listItem(VOC_1, '첫 번째 VOC'), listItem(VOC_2, '두 번째 VOC')],
          page: { has_more: false },
        }),
      );
      await Promise.all([inflightInbox.promise, inflightTriage.promise]);
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).toBeNull();
    expect(within(screen.getByTestId('triage-list')).queryByText('첫 번째 VOC')).toBeNull();

    // A later list read started after the refusal that includes the row shows it again.
    await act(async () => {
      await client.refetchQueries({ queryKey: ['vocs', 'inbox'] });
      await client.refetchQueries({ queryKey: ['vocs', 'triage'] });
    });

    await waitFor(() => {
      expect(within(screen.getByTestId('inbox-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
      expect(within(screen.getByTestId('triage-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
    });
  });

  it('summary answer removes the row from inbox and triage while keeping it in my', async () => {
    mount(<ListsAndOperatorDetail vocId={VOC_1} />);

    await waitFor(() => {
      expect(within(screen.getByTestId('inbox-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
      expect(within(screen.getByTestId('triage-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
      expect(within(screen.getByTestId('my-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
    });

    detailAnswer = () => json(summaryEnvelope(VOC_1));
    inboxAnswer = () => json({ items: [listItem(VOC_2, '두 번째 VOC')], page: { has_more: false } });
    triageAnswer = () => json({ items: [listItem(VOC_2, '두 번째 VOC')], page: { has_more: false } });
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });

    await waitFor(() => {
      expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).toBeNull();
      expect(within(screen.getByTestId('triage-list')).queryByText('첫 번째 VOC')).toBeNull();
    });
    expect(within(screen.getByTestId('my-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
  });
});

describe('cancelled detail read whose refusal arrives late (R0)', () => {
  it('keeps the newer detail on screen and leaves list rows intact', async () => {
    mount(<ListsAndOperatorDetail vocId={VOC_1} />);
    await screen.findByText('첫 번째 VOC 본문');

    // Start a re-read whose transport ignores abort and will reject late with 403.
    const lateRefusal = deferred<Response>();
    let attempt = 0;
    detailAnswer = () => {
      attempt += 1;
      if (attempt === 1) return lateRefusal.promise;
      return json(detailEnvelope(VOC_1, '새로 불러온 제목'));
    };

    act(() => {
      void client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    await waitFor(() => expect(attempt).toBe(1));

    // Cancel the older read and complete a newer read.
    await act(async () => {
      await client.cancelQueries({ queryKey: ['voc', VOC_1], exact: true }, { silent: true });
      await client.refetchQueries({ queryKey: ['voc', VOC_1], exact: true });
    });
    expect(await screen.findByText('새로 불러온 제목 본문')).toBeInTheDocument();

    // Now the cancelled read's 403 arrives late.
    await act(async () => {
      lateRefusal.resolve(json({ code: 'permission.denied', message: 'late' }, 403));
      await lateRefusal.promise;
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(screen.getByText('새로 불러온 제목 본문')).toBeInTheDocument();
    expect(within(screen.getByTestId('inbox-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
  });
});

describe('triage-compensation shares the detail options factory', () => {
  it('refetches the query without a mounted detail observer so compensation owns its refusal options', async () => {
    const snapshot: TriageSnapshot = {
      vocId: VOC_1,
      wasConfirm: true,
      severity: 'medium',
      ownerUserId: null,
      ownerTeamId: null,
      analyticsAreaId: null,
      triageState: 'untriaged',
      reviewPostponedAt: null,
      ifMatch: '2026-07-20T00:00:00.000Z',
    };

    function ListsOnly() {
      const inbox = useVocListPages({ view: 'inbox' });
      const triage = useVocList({ view: 'triage' });
      const inboxItems = inbox.data?.pages.flatMap((p) => p.items) ?? [];
      const triageItems = triage.data?.items ?? [];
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
        </div>
      );
    }

    const patchCalls: Array<RequestInit | undefined> = [];
    patchAnswer = (_path, init) => {
      patchCalls.push(init);
      return json({ id: VOC_1, triage_state: 'untriaged', updated_at: '2026-07-23T00:00:00.000Z' });
    };
    const restore = vi.fn();

    mount(<ListsOnly />);
    await waitFor(() => {
      expect(within(screen.getByTestId('inbox-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
      expect(within(screen.getByTestId('triage-list')).getByText('첫 번째 VOC')).toBeInTheDocument();
    });

    // Populate ['voc', VOC_1] through runTriageCompensation with NO detail observer mounted.
    await runTriageCompensation({
      queryClient: client,
      snapshot,
      output: undefined,
      restore,
    });
    expect(client.getQueryData(['voc', VOC_1])).toBeDefined();
    expect(patchCalls).toHaveLength(1);
    expect(restore).toHaveBeenCalledWith(VOC_1);

    // Refetch ['voc', VOC_1] while still unobserved so only compensation's options run.
    detailAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);
    inboxAnswer = () => json({ items: [listItem(VOC_2, '두 번째 VOC')], page: { has_more: false } });
    triageAnswer = () => json({ items: [listItem(VOC_2, '두 번째 VOC')], page: { has_more: false } });
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1], type: 'all', exact: true });
    });

    await waitFor(() => {
      expect(client.getQueryData(['voc', VOC_1])).toBeUndefined();
      expect(within(screen.getByTestId('inbox-list')).queryByText('첫 번째 VOC')).toBeNull();
      expect(within(screen.getByTestId('triage-list')).queryByText('첫 번째 VOC')).toBeNull();
    });
  });
});

describe('first open while offline shows loading and resolves after reconnect (R3)', () => {
  it('operator detail: shows loading while offline, then shows the detail on reconnect', async () => {
    onlineManager.setOnline(false);
    mount(<VocDetailPanel vocId={VOC_1} onClose={() => undefined} />);

    expect(screen.getByLabelText('VOC 상세 불러오는 중')).toBeInTheDocument();
    expect(screen.queryByText(/VOC를 찾을 수 없습니다/)).toBeNull();

    act(() => {
      onlineManager.setOnline(true);
    });

    expect(await screen.findByText('첫 번째 VOC 본문')).toBeInTheDocument();
  });

  it('reporter detail: shows loading while offline, then shows the detail on reconnect', async () => {
    onlineManager.setOnline(false);
    mount(<ReporterVocDetail vocId={VOC_1} />);

    expect(screen.getByLabelText('VOC 상세 불러오는 중')).toBeInTheDocument();
    expect(screen.queryByText(/VOC를 찾을 수 없습니다/)).toBeNull();

    act(() => {
      onlineManager.setOnline(true);
    });

    expect(await screen.findByText('첫 번째 VOC 본문')).toBeInTheDocument();
  });

  it('empty vocId does not stay in an endless loading view', () => {
    function EmptyOperator() {
      const parts = useVocDetailParts({ vocId: '', onClose: () => undefined });
      return <div data-testid="op-view">{parts.view.kind}</div>;
    }

    mount(
      <>
        <EmptyOperator />
        <ReporterVocDetail vocId="" />
      </>,
    );

    expect(screen.getByTestId('op-view')).toHaveTextContent('not-found');
    expect(screen.queryByLabelText('VOC 상세 불러오는 중')).toBeNull();
  });
});

describe('operator detail load error retry (decision f)', () => {
  it('503 without data shows 다시 시도, asks again and renders the detail on success', async () => {
    detailAnswer = () => json({ code: 'internal.unexpected', message: 'boom' }, 503);
    mount(
      <div tabIndex={-1} data-testid="panel-region">
        <VocDetailPanel vocId={VOC_1} onClose={() => undefined} />
      </div>,
    );

    const retry = await screen.findByRole('button', { name: '다시 시도' }, { timeout: 5000 });
    expect(screen.getByText('데이터를 불러오지 못했습니다.')).toBeInTheDocument();
    retry.focus();

    const nextRead = deferred<Response>();
    detailAnswer = () => nextRead.promise;
    fireEvent.click(retry);

    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'));
    expect(retry).toHaveFocus();

    await act(async () => {
      nextRead.resolve(json(detailEnvelope(VOC_1, '복구된 VOC')));
      await nextRead.promise;
    });

    expect(await screen.findByText('복구된 VOC 본문')).toBeInTheDocument();
    expect(screen.getByTestId('panel-region')).toHaveFocus();
  });

  it('403 without data shows the error message with no 다시 시도 button', async () => {
    detailAnswer = () => json({ code: 'permission.denied', message: 'denied' }, 403);
    mount(<VocDetailPanel vocId={VOC_1} onClose={() => undefined} />);

    expect(await screen.findByText('데이터를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('404 without data shows not-found with no 다시 시도 button', async () => {
    detailAnswer = () => json({ code: 'not_found.record', message: 'missing' }, 404);
    mount(<VocDetailPanel vocId={VOC_1} onClose={() => undefined} />);

    expect(await screen.findByText('VOC를 찾을 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });
});
