// The reads that gate the triage screen: `/me`, the point check and the capability scope. A failed one must neither start a loop of
// reads nor take the workbench, with a half-written answer in it, away (#4782). Real query client, mocked HTTP.
import type { TipTapDoc } from '@ap/ui';
import type { QueryClient } from '@tanstack/react-query';
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// TipTap does not run in jsdom: a textarea holds the text of the document the composer controls.
vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  const textOf = (doc: TipTapDoc | null | undefined) =>
    (doc as { content?: { content?: { text?: string }[] }[] } | null | undefined)?.content?.[0]?.content?.[0]?.text ?? '';
  return {
    ...actual,
    RichEditor: ({ value, onChange }: { value?: TipTapDoc | null; onChange?: (doc: TipTapDoc) => void }) =>
      React.createElement('textarea', {
        'data-testid': 'editor',
        value: textOf(value),
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
          onChange?.({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: event.target.value }] }] } as TipTapDoc),
      }),
  };
});

import { meBridgeQueryOptions } from '../../../../../lib/api/me';
import { permissionCheckQueryOptions } from '../../../../../lib/cross-system/usePermissionCheckBridge';
import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import { VOC_LIST_LOAD_ERROR_LABELS } from '../../../../../lib/copy/voc';
import { VOC_TRIAGE_TAB_EMPTY_LABEL } from '../../../../../lib/copy/voc-views';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { TriageScreen } from '../TriageScreen';

const SYSTEM = '10000000-0000-4000-8000-000000000001';
const OTHER_SYSTEM = '10000000-0000-4000-8000-000000000002';
const VOC = '10000000-0000-4000-8000-000000000003';
const ME = '10000000-0000-4000-8000-000000000004';
const AT = '2026-11-20T00:00:00.000Z';
const ROW = {
  id: VOC, display_id: 'VOC-101', title: '대기 중인 VOC', primary_managed_system_id: SYSTEM, analytics_area_id: null,
  reporter_id: OTHER_SYSTEM, owner_user_id: null, owner_team_id: null, severity: 'high', reporter_facing_status: 'received',
  triage_state: 'untriaged', source_context: 'direct_use', created_at: AT, updated_at: AT, similar_count: 0,
  review_postponed_at: null, attachment_count: 0,
};
const DETAIL = {
  ...ROW, description_rich_content: { type: 'doc', content: [] }, next_actions: [],
  next_reporter_states: { allowed: ['reviewing'], forbidden: {} }, linked_execution: { findingRef: null, taskRef: null },
  conversation_timeline: [], conversation_page: { has_more: false }, permission_decisions: {}, attachments: [],
};
const SESSION = {
  actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '운영자', role_level: 'developer' }, workspace_id: 'ws',
};

type Answer = () => Response | Promise<Response>;
const ok = (body: unknown): Answer => () => Response.json(body);
const failWith = (status: number, code = 'internal.unexpected'): Answer => () => Response.json({ code, message: 'boom' }, { status });
const networkError: Answer = () => { throw new TypeError('Failed to fetch'); };
const after = (ms: number, answer: Answer): Answer => async () => {
  await new Promise((resolve) => setTimeout(resolve, ms));
  return answer();
};
const APPROVED = ok({ state: 'approved', decision: { allow: true } });
const NOT_APPROVED = ok({ state: 'request_access', decision: { allow: false, requestable: [{ workspace_id: 'ws' }] } });
const SCOPED = ok({ scope: { kind: 'scoped', managed_system_ids: [SYSTEM] } });
const REFUSED = failWith(403, 'permission.denied');

const ME_KEY = ['me'];
const SCOPE_KEY = ['permission-scope', 'voc.triage'];
const checkKey = (system: string | null) => ['permission-check', 'voc.triage', system];
const RETRY = { name: '다시 시도' };
const SESSION_FAILED = '분류 화면을 불러오지 못했습니다';
const CHECK_FAILED = '분류 권한을 확인하지 못했습니다';

let answers: { me: Answer; scope: Answer; check: (system: string | null) => Response | Promise<Response> };
let calls: string[];
let client: QueryClient;
let setSearch: (search: Record<string, string>) => void;

const callsTo = (path: string) => calls.filter((call) => call === path).length;
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

beforeEach(() => {
  answers = { me: ok(SESSION), scope: SCOPED, check: NOT_APPROVED };
  calls = [];
  client = createFeatureQueryClient();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname: path, searchParams } = new URL(String(input), 'http://localhost');
    calls.push(path);
    // An endless loop of reads stops here, so it fails the count of calls and not the whole run.
    if (path === '/me') return callsTo('/me') > 40 ? new Promise<Response>(() => undefined) : answers.me();
    if (path === '/me/permissions/check') return answers.check(searchParams.get('managed_system_id'));
    if (path === '/me/permissions/scope') return searchParams.get('capability') === 'voc.triage' ? answers.scope() : SCOPED();
    if (path === '/vocs') return Response.json({ items: [ROW], page: { has_more: false } });
    if (path === `/vocs/${VOC}`) {
      if (init?.method === 'PATCH') return Response.json({ id: VOC, triage_state: 'triaged', updated_at: AT });
      return Response.json(DETAIL);
    }
    if (path === '/nav/counts') return Response.json({ counts: {} });
    return Response.json({ items: [], actors: [], requests: [], page: { has_more: false }, total: 0, available: false, reason: 'provider_disabled' });
  }));
});
afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

function mount(initial: Record<string, string> = {}) {
  function Page() {
    const [search, set] = React.useState<Record<string, string>>({ view: 'triage', tab: 'untriaged', selected: VOC, ...initial });
    setSearch = set;
    const host: HostSeam = {
      canLink: () => true,
      Link: ({ to, children, ...rest }) => <a href={to} {...rest}>{children}</a>,
      useSearch: () => search,
      useNavigate: () => (to) => set(Object.fromEntries(new URL(to, 'http://localhost').searchParams)),
      useHere: () => '/vocs?view=triage',
      useTitle: () => undefined,
      notify: () => 'notice',
      dismiss: () => undefined,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    return <HostSeamProvider value={host}><TriageScreen /></HostSeamProvider>;
  }
  return render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
}

const workbench = () => screen.findByRole('tab', { name: /미분류/ }, { timeout: 5000 });
const queryWorkbench = () => screen.queryByRole('tab', { name: /미분류/ });
function expectOnlyLoading() {
  expect(screen.getByText('불러오는 중…')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('heading', { name: '분류', level: 2 })).toBeNull();
  expect(queryWorkbench()).toBeNull();
}

async function reread(queryKey: readonly unknown[]) {
  await act(async () => {
    await client.refetchQueries({ queryKey, exact: true });
    // The query client tells its observers in a later task.
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}

async function writeAnswer() {
  await workbench();
  fireEvent.click(await screen.findByRole('button', { name: /분류 확정/ }, { timeout: 5000 }));
  const editor = await screen.findByTestId('editor', {}, { timeout: 5000 });
  fireEvent.change(editor, { target: { value: '작성 중인 답변' } });
  editor.focus();
  expect(editor).toHaveFocus();
  return editor;
}

describe('the first /me fails', () => {
  it.each([0, 50])('asks once, says so and opens the workbench on retry (answer after %i ms)', async (ms) => {
    answers.me = after(ms, failWith(503));
    mount();
    await wait(600);
    expect(callsTo('/me')).toBe(1);
    expect(callsTo('/vocs')).toBeLessThanOrEqual(1);
    expect(screen.getByRole('alert')).toHaveTextContent(SESSION_FAILED);

    const retry = screen.getByRole('button', RETRY);
    retry.focus();
    fireEvent.click(retry);
    await wait(0);
    if (ms > 0) {
      expect(screen.getByRole('button', RETRY)).toBe(retry);
      expect(retry).toHaveAttribute('aria-busy', 'true');
      fireEvent.click(retry);
    }
    await wait(ms + 100);
    expect(callsTo('/me')).toBe(2);
    expect(screen.getByRole('button', RETRY)).toBe(retry);
    expect(retry).not.toHaveAttribute('aria-busy');
    expect(retry).toHaveFocus();

    answers.me = after(ms, ok(SESSION));
    fireEvent.click(retry);
    expect(await workbench()).toHaveFocus();
    expect(callsTo('/me')).toBe(3);
    expect(screen.queryByText(SESSION_FAILED)).toBeNull();
  });

  it('keeps the permission card when triage is not allowed', async () => {
    answers.me = failWith(503);
    answers.scope = ok({ scope: { kind: 'scoped', managed_system_ids: [] } });
    mount();
    expect(await screen.findByRole('button', { name: '권한 요청' })).toBeInTheDocument();
    await wait(300);
    expect(callsTo('/me')).toBe(1);
  });
});

it.each([['a failed', failWith(503)], ['a refused', REFUSED], ['a slow', after(50, ok(SESSION))]] as const)(
  'keeps the workbench and the typed text through %s /me re-read', async (_name, answer) => {
    mount();
    const editor = await writeAnswer();
    answers.me = answer;
    await reread(ME_KEY);
    expect(screen.getByTestId('editor')).toBe(editor);
    expect(editor).toHaveValue('작성 중인 답변');
    expect(editor).toHaveFocus();
  },
);

describe.each([
  { read: 'the scope', initial: {}, key: SCOPE_KEY, set: (answer: Answer) => { answers.scope = answer; } },
  { read: 'the point check', initial: { managedSystem: SYSTEM }, key: checkKey(SYSTEM), set: (answer: Answer) => { answers.check = answer; } },
])('$read is read again', ({ initial, key, set }) => {
  beforeEach(() => { if ('managedSystem' in initial) answers.check = APPROVED; });

  it.each([
    ['401', failWith(401, 'auth.session_invalid')],
    ['503', failWith(503)],
    ['a network error', networkError],
  ])('keeps the dialog, its text and focus after %s', async (_name, answer) => {
    mount(initial);
    const editor = await writeAnswer();
    set(answer);
    await reread(key);
    expect(client.getQueryState(key)?.status).toBe('error');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('editor')).toBe(editor);
    expect(editor).toHaveValue('작성 중인 답변');
    expect(editor).toHaveFocus();
  });

  it('withdraws after a 403, and a later 503 does not bring the workbench back, in this mount or the next', async () => {
    const view = mount(initial);
    await writeAnswer();
    set(REFUSED);
    await reread(key);
    expect(screen.queryByTestId('editor')).toBeNull();
    expect(queryWorkbench()).toBeNull();
    expect(screen.getByRole('heading', { name: '분류', level: 2 })).toBeInTheDocument();

    set(failWith(503));
    await reread(key);
    expect(queryWorkbench()).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(CHECK_FAILED);

    view.unmount();
    mount(initial);
    await screen.findByText(CHECK_FAILED);
    expect(queryWorkbench()).toBeNull();
  });

  it('says it could not check when the first read fails, without a verdict, and opens on retry', async () => {
    set(failWith(503));
    mount(initial);
    expect(await screen.findByRole('alert')).toHaveTextContent(CHECK_FAILED);
    expect(screen.queryByRole('heading', { name: '분류', level: 2 })).toBeNull();
    expect(screen.queryByText(/권한이 없습니다/)).toBeNull();
    expect(callsTo('/vocs')).toBe(0);
    set('managedSystem' in initial ? APPROVED : SCOPED);
    fireEvent.click(screen.getByRole('button', RETRY));
    expect(await workbench()).toBeInTheDocument();
  });
});

it('keeps the workbench the scope admitted while a failed point check is read again', async () => {
  answers.check = failWith(503);
  mount();
  const editor = await writeAnswer();
  answers.check = after(30, failWith(503));
  await reread(checkKey(null));
  expect(screen.getByTestId('editor')).toBe(editor);
});

describe('another target', () => {
  it('does not carry the answer of one Managed System to the next', async () => {
    answers.check = (system) => (system === SYSTEM ? APPROVED() : failWith(503)());
    mount({ managedSystem: SYSTEM });
    await workbench();
    act(() => setSearch({ view: 'triage', tab: 'untriaged', managedSystem: OTHER_SYSTEM }));
    expect(queryWorkbench()).toBeNull();
    await screen.findByText(CHECK_FAILED);
    expect(queryWorkbench()).toBeNull();
  });

  it.each([['refused', REFUSED], ['failed', failWith(503)]])(
    'shows only that it is loading while the next Managed System is first read, after a %s one', async (outcome, answer) => {
      answers.check = (system) => (system === SYSTEM ? answer() : after(80, APPROVED)());
      mount({ managedSystem: SYSTEM });
      if (outcome === 'refused') await screen.findByRole('heading', { name: '분류', level: 2 });
      else await screen.findByText(CHECK_FAILED);
      act(() => setSearch({ view: 'triage', tab: 'untriaged', managedSystem: OTHER_SYSTEM }));
      expectOnlyLoading();
      await wait(20);
      expectOnlyLoading();
      expect(await workbench()).toBeInTheDocument();
    },
  );
});

describe('a read that ended badly before this mount', () => {
  it('says nothing of an earlier /me failure while /me is read, and opens', async () => {
    answers.me = failWith(503);
    await act(async () => { await client.prefetchQuery({ ...meBridgeQueryOptions(), retry: false }); });
    expect(client.getQueryState(ME_KEY)?.status).toBe('error');
    answers.me = after(80, ok(SESSION));
    mount();
    await wait(40);
    expectOnlyLoading();
    expect(await workbench()).toBeInTheDocument();
    expect(callsTo('/me')).toBe(2);
  });

  it('reads /me once more, without a loop, when it fails again', async () => {
    answers.me = failWith(503);
    await act(async () => { await client.prefetchQuery({ ...meBridgeQueryOptions(), retry: false }); });
    mount();
    await wait(600);
    expect(callsTo('/me')).toBe(2);
    expect(screen.getByRole('alert')).toHaveTextContent(SESSION_FAILED);
  });

  it.each([['refusal', REFUSED], ['failure', failWith(503)]])('says nothing of an earlier %s of the scope while it is read', async (_name, answer) => {
    answers.scope = answer;
    const view = mount();
    await waitFor(() => expect(client.getQueryState(SCOPE_KEY)?.status).toBe('error'));
    view.unmount();
    answers.scope = after(80, SCOPED);
    mount();
    await wait(40);
    expectOnlyLoading();
    expect(await workbench()).toBeInTheDocument();
  });

  it('says nothing of an earlier failure of the scope that is first needed now', async () => {
    answers.scope = failWith(503);
    const view = mount();
    await screen.findByText(CHECK_FAILED);
    view.unmount();
    // The point check is unknown again, so the scope is not asked at first.
    client.removeQueries({ queryKey: checkKey(null) });
    answers.check = after(20, NOT_APPROVED);
    answers.scope = after(80, SCOPED);
    mount();
    await wait(60);
    expectOnlyLoading();
    expect(await workbench()).toBeInTheDocument();
  });
});

describe('the point check stops allowing the whole workspace, with the scope never read', () => {
  beforeEach(() => { answers.check = APPROVED; });

  function expectKept(editor: HTMLElement) {
    expect(screen.getByTestId('editor')).toBe(editor);
    expect(editor).toHaveValue('작성 중인 답변');
    expect(editor).toHaveFocus();
  }

  it('keeps the typed text until the scope answers, and after it admits', async () => {
    mount();
    const editor = await writeAnswer();
    expect(callsTo('/me/permissions/scope')).toBe(1); // `voc.read`, of the area select
    answers.check = NOT_APPROVED;
    answers.scope = after(60, SCOPED);
    await reread(checkKey(null));
    expectKept(editor);
    await wait(120);
    expect(client.getQueryState(SCOPE_KEY)?.status).toBe('success');
    expectKept(editor);
  });

  it.each([['admits nothing', ok({ scope: { kind: 'scoped', managed_system_ids: [] } })], ['is refused', REFUSED]])(
    'withdraws when the scope %s', async (_name, answer) => {
      mount();
      const editor = await writeAnswer();
      answers.check = NOT_APPROVED;
      answers.scope = after(60, answer);
      await reread(checkKey(null));
      expectKept(editor);
      await wait(120);
      expect(screen.queryByTestId('editor')).toBeNull();
      expect(queryWorkbench()).toBeNull();
      expect(screen.getByRole('heading', { name: '분류', level: 2 })).toBeInTheDocument();
    },
  );

  it('keeps the typed text through a failed scope read, which is no answer, and withdraws by the next one', async () => {
    mount();
    const editor = await writeAnswer();
    answers.check = NOT_APPROVED;
    answers.scope = failWith(503);
    await reread(checkKey(null));
    await waitFor(() => expect(client.getQueryState(SCOPE_KEY)?.status).toBe('error'));
    await wait(20);
    expectKept(editor);
    answers.scope = ok({ scope: { kind: 'scoped', managed_system_ids: [] } });
    await reread(SCOPE_KEY);
    expect(screen.queryByTestId('editor')).toBeNull();
  });

  it('withdraws at once when the point check is refused, and a failed scope read does not bring the workbench back', async () => {
    mount();
    await writeAnswer();
    answers.check = REFUSED;
    answers.scope = after(60, failWith(503));
    await reread(checkKey(null));
    expect(screen.queryByTestId('editor')).toBeNull();
    expectOnlyLoading();
    await screen.findByText(CHECK_FAILED);
    expect(queryWorkbench()).toBeNull();
  });

  it('does not keep the workbench of a Managed System for the whole workspace', async () => {
    answers.check = (system) => (system === SYSTEM ? APPROVED() : NOT_APPROVED());
    answers.scope = after(80, SCOPED);
    // The answer for the whole workspace is known, so only the scope is missing after the switch.
    await act(async () => { await client.prefetchQuery(permissionCheckQueryOptions({ capability: 'voc.triage' })); });
    mount({ managedSystem: SYSTEM });
    await workbench();
    act(() => setSearch({ view: 'triage', tab: 'untriaged' }));
    expectOnlyLoading();
    expect(await workbench()).toBeInTheDocument();
  });
});

describe('the queue is read again', () => {
  const FIRST_PAGE = ok({ items: [ROW], page: { has_more: false } });
  const LATER_ROW = { ...ROW, id: '10000000-0000-4000-8000-000000000005', display_id: 'VOC-102', title: '다음 쪽의 VOC' };
  let queue: (search: URLSearchParams) => Response | Promise<Response>;

  beforeEach(() => {
    answers.check = APPROVED;
    queue = FIRST_PAGE;
    const others = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(String(input), 'http://localhost');
      return pathname === '/vocs' ? queue(searchParams) : others(input, init);
    }));
  });

  const rereadQueue = () => act(async () => {
    await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  const rows = () => screen.queryAllByText(/대기 중인 VOC|다음 쪽의 VOC/);
  const card = () => screen.queryByRole('heading', { name: '분류', level: 2 });
  async function openQueue(initial: Record<string, string> = {}) {
    mount(initial);
    await workbench();
    await waitFor(() => expect(rows()).not.toHaveLength(0));
  }
  /** Nothing to show after a failure is a load error, not an empty tab. */
  function expectLoadError() {
    expect(rows()).toHaveLength(0);
    expect(screen.getByRole('alert')).toHaveTextContent(VOC_LIST_LOAD_ERROR_LABELS.title);
  }
  async function refuseQueue() {
    queue = REFUSED;
    await rereadQueue();
    expect(card()).toBeInTheDocument();
    expect(rows()).toHaveLength(0);
  }
  /** The scope was never read and does not answer now, so the gate holds the open workbench. */
  async function holdGate() {
    answers.check = NOT_APPROVED;
    answers.scope = failWith(503);
    await reread(checkKey(null));
    await waitFor(() => expect(client.getQueryState(SCOPE_KEY)?.status).toBe('error'));
    expect(queryWorkbench()).toBeInTheDocument();
  }

  it.each([
    ['approved', '503', failWith(503)],
    ['approved', 'a network error', networkError],
    ['held', '503', failWith(503)],
    ['held', 'a network error', networkError],
  ] as const)('keeps refused rows away after %s, a 403 and %s, and opens on a good read', async (gate, _name, failure) => {
    await openQueue();
    if (gate === 'held') await holdGate();
    await refuseQueue();
    queue = failure;
    await rereadQueue();
    expectLoadError();
    queue = FIRST_PAGE;
    await rereadQueue();
    expect(queryWorkbench()).toBeInTheDocument();
    expect(rows()).not.toHaveLength(0);
  });

  it('keeps the rows of another selection away: the pin placeholder and the retained page', async () => {
    await openQueue();
    queue = failWith(503);
    act(() => setSearch({ view: 'triage', tab: 'untriaged', selected: LATER_ROW.id }));
    await wait(1500);
    expect(rows()).not.toHaveLength(0);
    // Longer away than the cache keeps an unused list: only the screen still holds it.
    client.removeQueries({ queryKey: ['vocs', 'triage'], type: 'inactive' });
    await refuseQueue();
    queue = after(40, failWith(503));
    const read = client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
    await wait(20);
    expect(rows()).toHaveLength(0);
    await act(async () => { await read; });
    await wait(5);
    expectLoadError();
  });

  it('keeps refused rows away when the reader leaves right after the 403 and comes back to a 503', async () => {
    const view = mount();
    await workbench();
    await waitFor(() => expect(rows()).not.toHaveLength(0));
    queue = REFUSED;
    void client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' });
    // Well within the wait before a second attempt, if there were one.
    await wait(20);
    view.unmount();
    queue = failWith(503);
    mount();
    await workbench();
    expect(rows()).toHaveLength(0);
    await wait(1500);
    expectLoadError();
  });

  describe('offline', () => {
    const emptyTab = () => screen.queryByText(VOC_TRIAGE_TAB_EMPTY_LABEL);
    afterEach(() => { onlineManager.setOnline(true); });

    it('keeps the card of a refused queue through a paused re-read, and opens on a good read', async () => {
      await openQueue();
      await refuseQueue();
      act(() => onlineManager.setOnline(false));
      await rereadQueue();
      expect(client.getQueryCache().findAll({ queryKey: ['vocs', 'triage'], fetchStatus: 'paused' })).toHaveLength(1);
      expect(card()).toBeInTheDocument();
      expect(emptyTab()).toBeNull();
      queue = FIRST_PAGE;
      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(rows()).not.toHaveLength(0));
      expect(card()).toBeNull();
    });

    it('does not call a tab empty that was never read', async () => {
      await openQueue();
      act(() => onlineManager.setOnline(false));
      act(() => setSearch({ view: 'triage', tab: 'high' }));
      await wait(20);
      expect(queryWorkbench()).toBeInTheDocument();
      expect(emptyTab()).toBeNull();
      expect(screen.getByText('불러오는 중…')).toBeInTheDocument();
    });
  });

  it('withdraws the other tabs of the queue too', async () => {
    await openQueue();
    act(() => setSearch({ view: 'triage', tab: 'high', selected: VOC }));
    await waitFor(() => expect(rows()).not.toHaveLength(0));
    await refuseQueue();
    queue = failWith(503);
    act(() => setSearch({ view: 'triage', tab: 'untriaged', selected: VOC }));
    expect(rows()).toHaveLength(0);
    await wait(1500);
    expectLoadError();
  });

  it('withdraws every page when a later page is refused, and opens on a good read', async () => {
    const pages = (later: Answer) => (search: URLSearchParams) =>
      search.has('cursor') ? later() : Response.json({ items: [ROW], page: { has_more: true, cursor: 'next' } });
    const good = pages(ok({ items: [LATER_ROW], page: { has_more: false } }));
    queue = pages(REFUSED);
    await openQueue();
    // Both the later page and the re-asked first page are refused -> denial card, no rows.
    queue = REFUSED;
    fireEvent.click(screen.getByRole('button', { name: /더 / }));
    await waitFor(() => expect(card()).toBeInTheDocument());
    expect(rows()).toHaveLength(0);
    queue = failWith(503);
    await rereadQueue();
    expectLoadError();
    queue = good;
    await rereadQueue();
    await waitFor(() => expect(rows()).not.toHaveLength(0));
    // Paging returned to not requested after the refusal; asking again loads the next page.
    fireEvent.click(screen.getByRole('button', { name: /더 / }));
    await waitFor(() => expect(screen.queryAllByText('다음 쪽의 VOC')).not.toHaveLength(0));
    // Both pages loaded now: a refusal of the first one takes the appended one with it.
    await refuseQueue();
    queue = failWith(503);
    await rereadQueue();
    expectLoadError();
  });

  it.each([['a 401', failWith(401, 'auth.session_invalid')], ['503', failWith(503)], ['a network error', networkError]])(
    'keeps the rows and the typed text after %s', async (_name, answer) => {
      mount();
      const editor = await writeAnswer();
      const before = rows().length;
      queue = answer;
      await rereadQueue();
      expect(rows()).toHaveLength(before);
      expect(screen.getByTestId('editor')).toBe(editor);
      expect(editor).toHaveValue('작성 중인 답변');
    },
  );

  it('keeps pages in the selected context', async () => {
    queue = (search) => search.has('cursor')
      ? Response.json({ items: [LATER_ROW], page: { has_more: false } })
      : Response.json({ items: [ROW], page: { has_more: true, cursor: 'next' } });
    await openQueue({ managedSystem: SYSTEM });
    fireEvent.click(screen.getByRole('button', { name: /더 / }));
    const laterRow = await screen.findByRole('button', { name: `${LATER_ROW.display_id} ${LATER_ROW.title}` });
    laterRow.focus();
    const later = client.getQueryCache().findAll({ queryKey: ['vocs', 'triage', 'more'] })
      .find((query) => query.state.data !== undefined);
    const first = client.getQueryCache().findAll({ queryKey: ['vocs', 'triage', SYSTEM] })
      .find((query) => query.state.data !== undefined);
    if (!first) throw new Error('Missing first page');
    const cached = ['vocs', 'triage', OTHER_SYSTEM, ...first.queryKey.slice(3)];
    client.setQueryData(cached, { items: [{ ...ROW, primary_managed_system_id: OTHER_SYSTEM }], page: { has_more: false } });
    client.setQueryData(SCOPE_KEY, { scope: { kind: 'scoped', managed_system_ids: [SYSTEM, OTHER_SYSTEM] } });
    await act(async () => {
      client.setQueryData(SCOPE_KEY, { scope: { kind: 'scoped', managed_system_ids: [SYSTEM] } });
    });
    expect(client.getQueryData(cached)).toBeUndefined();
    expect(laterRow).toHaveFocus();
    expect(later?.state.data).toMatchObject({ pages: [{ items: [LATER_ROW] }] });
  });

  it('refreshes the cursor chain with the first page', async () => {
    queue = (search) => search.has('cursor')
      ? Response.json({ items: [LATER_ROW], page: { has_more: false } })
      : Response.json({ items: [ROW], page: { has_more: true, cursor: 'next' } });
    await openQueue();
    fireEvent.click(screen.getByRole('button', { name: /더 / }));
    await screen.findByText(LATER_ROW.title);
    const later = client.getQueryCache().findAll({ queryKey: ['vocs', 'triage', 'more'] })
      .find((query) => query.state.data !== undefined);
    expect(later).toBeDefined();
    queue = FIRST_PAGE;
    client.setQueryData(SCOPE_KEY, { scope: { kind: 'scoped', managed_system_ids: [SYSTEM, OTHER_SYSTEM] } });
    await act(async () => {
      client.setQueryData(SCOPE_KEY, { scope: { kind: 'scoped', managed_system_ids: [OTHER_SYSTEM] } });
    });
    await waitFor(() => {
      expect(screen.queryByText(LATER_ROW.title)).not.toBeInTheDocument();
    });
    expect(later && client.getQueryCache().get(later.queryHash)).toBeUndefined();
  });

  it('validates retained pages against their context', async () => {
    await openQueue();
    queue = failWith(503);
    act(() => setSearch({ view: 'triage', tab: 'untriaged', selected: LATER_ROW.id }));
    await wait(1500);
    expect(rows()).not.toHaveLength(0);
    client.removeQueries({ queryKey: ['vocs', 'triage'], type: 'inactive' });
    client.setQueryData(SCOPE_KEY, { scope: { kind: 'scoped', managed_system_ids: [SYSTEM, OTHER_SYSTEM] } });
    await act(async () => {
      client.setQueryData(SCOPE_KEY, { scope: { kind: 'scoped', managed_system_ids: [OTHER_SYSTEM] } });
    });
    expect(rows()).toHaveLength(0);
  });

  it('keeps the rows when only the cursor of a later page is not accepted', async () => {
    queue = (search) => search.has('cursor')
      ? failWith(400, 'validation.failed')()
      : Response.json({ items: [ROW], page: { has_more: true, cursor: 'next' } });
    await openQueue();
    fireEvent.click(screen.getByRole('button', { name: /더 / }));
    await screen.findByRole('alert');
    expect(rows()).not.toHaveLength(0);
  });
});

it('announces a second identical failure, with the retry button and its focus in place', async () => {
  answers.me = failWith(503);
  mount();
  const alert = await screen.findByRole('alert');
  const retry = screen.getByRole('button', RETRY);
  retry.focus();
  const added: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) added.push(node.textContent ?? '');
  });
  observer.observe(alert, { childList: true, subtree: true });
  fireEvent.click(retry);
  await waitFor(() => expect(callsTo('/me')).toBe(2));
  await wait(50);
  observer.disconnect();
  // A screen reader speaks what is added to the alert; unchanged text stays silent.
  expect(added).toEqual([expect.stringMatching(/\S/)]);
  expect(screen.getByRole('alert')).toBe(alert);
  expect(alert).toHaveTextContent(SESSION_FAILED);
  expect(screen.getByRole('button', RETRY)).toBe(retry);
  expect(retry).toHaveFocus();
});

it('loaded values follow the current permission', async () => {
  const fetchBefore = vi.mocked(fetch).getMockImplementation();
  if (!fetchBefore) throw new Error('Missing fetch fixture');
  let current = true;
  let replacementCalls = 0;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (!current && pathname === '/vocs') {
      replacementCalls += 1;
      return Response.json({ items: [], page: { has_more: false } });
    }
    return fetchBefore(input, init);
  });
  answers.scope = ok({ scope: { kind: 'scoped', managed_system_ids: [SYSTEM, OTHER_SYSTEM] } });
  mount();
  await workbench();
  const oldList = await waitFor(() => {
    const list = client.getQueryCache().findAll({ queryKey: ['vocs', 'triage'] })
      .find((query) => query.state.data !== undefined);
    if (!list) throw new Error('Missing list answer');
    expect(list.state.data).toMatchObject({ items: [ROW] });
    return list;
  });
  const priorCheck = client.getQueryData(checkKey(null));
  current = false;
  answers.scope = ok({ scope: { kind: 'scoped', managed_system_ids: [OTHER_SYSTEM] } });
  await reread(SCOPE_KEY);
  await waitFor(() => expect(oldList.state.data).toMatchObject({ items: [] }));
  expect(client.getQueryData(checkKey(null))).toBe(priorCheck);
  expect(replacementCalls).toBe(1);
  expect(queryWorkbench()).toBeInTheDocument();
});
