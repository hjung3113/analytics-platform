// The triage screen over a small server: two Managed Systems, a queue that loses the confirmed VOC, permission answers per System and
// actor, and uploads and publishes that the test answers itself. The importing test mocks `RichEditor` with `TextareaEditor`.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { vi } from 'vitest';

import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { useVocDetailParts } from '../../detail/useVocDetailParts';
import { TriageScreen } from '../TriageScreen';

export const MS_A = '10000000-0000-4000-8000-000000000001';
export const MS_B = '10000000-0000-4000-8000-000000000002';
export const ACTOR_1 = '10000000-0000-4000-8000-000000000201';
export const ACTOR_2 = '10000000-0000-4000-8000-000000000202';
const AT = '2026-11-20T00:00:00.000Z';
const vocId = (system: string, n: number) => `10000000-0000-4000-8000-000000000${system === MS_A ? 1 : 3}0${n}`;
export const VOCS_A = [1, 2, 3, 4, 5, 6].map((n) => vocId(MS_A, n));
export const VOCS_B = [1, 2].map((n) => vocId(MS_B, n));
const systemOf = (id: string) => (VOCS_A.includes(id) ? MS_A : MS_B);

/** `deny`: an answer without the System. `refuse`: a 403 on the question itself. `fail`: a 503. `hold`: no answer. */
export type Access = 'allow' | 'deny' | 'refuse' | 'fail' | 'hold';
export type Address = 'A' | 'B' | 'all';

export interface PublishRequest {
  vocId: string;
  actor: string;
  text: string;
  status: string;
  attachmentIds: string[];
  answer: (kind?: 'ok' | 'refuse' | 'fail') => Promise<void>;
}
export interface UploadRequest {
  signal: AbortSignal | null | undefined;
  answer: (serverId: string | null) => Promise<void>;
}

function Detail({ vocId: id }: { vocId: string }) {
  return <div data-testid="voc-detail">{useVocDetailParts({ vocId: id, onClose: () => undefined }).body}</div>;
}

const addressSearch = (address: Address) => ({
  view: 'triage',
  tab: 'untriaged',
  ...(address === 'all' ? {} : { managedSystem: address === 'A' ? MS_A : MS_B }),
});

const problem = (status: number, code: string) => Response.json({ code, message: 'no' }, { status });

export function mountDrafts(start: Address = 'A') {
  const client = createFeatureQueryClient();
  /** Answers whose body the client still reads, and every step the client has taken. */
  let unread = 0;
  let steps = 0;
  client.getQueryCache().subscribe(() => { steps += 1; });
  client.getMutationCache().subscribe(() => { steps += 1; });
  /** Until every answer given so far is read and the client has come to rest. A fixed wait ends too early on a slow machine. */
  const settle = async () => {
    let seen: number;
    let rounds = 0;
    do {
      seen = steps;
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
      if ((rounds += 1) > 400) throw new Error('the client does not come to rest');
    } while (unread > 0 || steps !== seen);
  };
  const server = {
    actor: ACTOR_1,
    role: 'developer' as 'developer' | 'admin',
    access: { [MS_A]: 'allow', [MS_B]: 'allow' } as Record<string, Access>,
    /** The workspace-wide question: `deny` makes the gate ask for the scope. */
    workspace: 'deny' as Access,
    queue: 'allow' as 'allow' | 'refuse',
    session: 'allow' as 'allow' | 'fail',
    status: new Map<string, string>(),
    triaged: new Set<string>(),
    /** The answers of accepted confirmations wait for `releaseConfirms`. */
    holdConfirms: false,
  };
  const publishes: PublishRequest[] = [];
  const uploads: UploadRequest[] = [];
  /** Permission reads without an answer, oldest first. */
  let heldReads: { system: string | null; answer: (access?: Access) => void }[] = [];
  let heldConfirms: (() => void)[] = [];
  const undos: (() => void)[] = [];
  const notifyError = vi.fn<(message: string) => void>();
  let publishSeq = 0;
  let setSearch!: (next: Record<string, string>) => void;
  let showDetail!: (id: string | null) => void;
  let startVisit!: (next: number) => void;

  const row = (id: string) => ({
    id, display_id: `VOC-${id.slice(-3)}`, title: `VOC ${id.slice(-3)}`, primary_managed_system_id: systemOf(id), analytics_area_id: null,
    reporter_id: '10000000-0000-4000-8000-000000000299', owner_user_id: null, owner_team_id: null, severity: 'medium',
    reporter_facing_status: server.status.get(id) ?? 'received', triage_state: server.triaged.has(id) ? 'triaged' : 'untriaged',
    source_context: 'direct_use', created_at: AT, updated_at: AT, similar_count: 0, review_postponed_at: null, attachment_count: 0,
  });
  const detail = (id: string) => ({
    ...row(id), description_rich_content: { type: 'doc', content: [] }, next_actions: [],
    next_reporter_states: { allowed: ['received', 'reviewing', 'progress'], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null }, conversation_timeline: [], conversation_page: { has_more: false },
    permission_decisions: {}, attachments: [],
  });
  /** A held read is answered by `releaseReads`, with what the server says then, or by `releaseOldest`. */
  const hold = (system: string | null, ask: (access?: Access) => Response | Promise<Response>) =>
    new Promise<Response>((resolve) => { heldReads.push({ system, answer: (access) => resolve(ask(access)) }); });
  const answerCheck = (system: string | null, read: () => Access): Response | Promise<Response> => {
    const access = read();
    if (access === 'hold') return hold(system, (given) => answerCheck(system, given === undefined ? read : () => given));
    if (access === 'fail') return problem(503, 'internal.unexpected');
    if (access === 'refuse') return problem(403, 'permission.denied');
    return Response.json(access === 'allow'
      ? { state: 'approved', decision: { allow: true } }
      : { state: 'request_access', decision: { allow: false } });
  };
  /** One scope answer for both Systems: an outage or a refusal of either is that of the read. */
  const answerScope = (): Response | Promise<Response> => {
    const modes = [server.access[MS_A], server.access[MS_B]];
    if (modes.includes('hold')) return hold(null, answerScope);
    for (const mode of ['refuse', 'fail'] as const) if (modes.includes(mode)) return answerCheck(null, () => mode);
    return Response.json({ scope: { kind: 'scoped', managed_system_ids: [MS_A, MS_B].filter((id) => server.access[id] === 'allow') } });
  };

  const serve = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), 'http://localhost');
    const method = (init?.method ?? 'GET').toUpperCase();
    const system = url.searchParams.get('managed_system_id');
    if (url.pathname === '/me') {
      if (server.session === 'fail') return problem(503, 'internal.unexpected');
      return Response.json({
        actor: { id: server.actor, external_id: server.actor, email: 'a@x.test', display_name: server.actor.slice(-3), role_level: server.role },
        workspace_id: 'ws',
      });
    }
    if (url.pathname === '/me/permissions/check') {
      return answerCheck(system, () => (system === null ? server.workspace : server.access[system] ?? 'deny'));
    }
    if (url.pathname === '/me/permissions/scope') {
      return url.searchParams.get('capability') === 'voc.triage'
        ? answerScope()
        : Response.json({ scope: { kind: 'scoped', managed_system_ids: [MS_A, MS_B] } });
    }
    if (url.pathname === '/nav/counts') return Response.json({ counts: {} });
    if (url.pathname === '/vocs') {
      if (server.queue === 'refuse') return problem(403, 'permission.denied');
      const ids = [...(system === MS_B ? [] : VOCS_A), ...(system === MS_A ? [] : VOCS_B)];
      return Response.json({ items: ids.filter((id) => !server.triaged.has(id)).map(row), page: { has_more: false } });
    }
    if (url.pathname === '/attachments' && method === 'POST') {
      return new Promise<Response>((resolve) => {
        uploads.push({
          signal: init?.signal,
          answer: async (serverId) => {
            resolve(serverId === null
              ? problem(503, 'storage.unavailable')
              : Response.json({
                id: serverId, name: 'note.txt', size_bytes: 5, mime_type: 'text/plain', uploaded_by_actor_id: server.actor, created_at: AT,
              }, { status: 201 }));
            await settle();
          },
        });
      });
    }
    const publishTo = /^\/vocs\/([^/]+)\/public-updates$/.exec(url.pathname)?.[1];
    if (publishTo !== undefined && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as {
        body_rich_content: { content: { content: { text: string }[] }[] }; next_reporter_facing_status: string; attachment_ids: string[];
      };
      return new Promise<Response>((resolve) => {
        publishes.push({
          vocId: publishTo,
          actor: server.actor,
          text: body.body_rich_content.content[0]?.content[0]?.text ?? '',
          status: body.next_reporter_facing_status,
          attachmentIds: body.attachment_ids,
          answer: async (kind = 'ok') => {
            if (kind === 'refuse') resolve(problem(403, 'permission.denied'));
            else if (kind === 'fail') resolve(problem(503, 'internal.unexpected'));
            else {
              const before = server.status.get(publishTo) ?? 'received';
              server.status.set(publishTo, body.next_reporter_facing_status);
              resolve(Response.json({
                public_update: {
                  id: `10000000-0000-4000-8000-0000000009${String((publishSeq += 1)).padStart(2, '0')}`, voc_id: publishTo,
                  body_rich_content: body.body_rich_content, reporter_facing_status_before: before,
                  reporter_facing_status_after: body.next_reporter_facing_status, skip_public_update: false, skip_reason: null, created_at: AT,
                },
                voc: detail(publishTo),
              }));
            }
            await settle();
          },
        });
      });
    }
    const id = /^\/vocs\/([^/]+)$/.exec(url.pathname)?.[1];
    if (id !== undefined) {
      if (method !== 'PATCH') return Response.json(detail(id));
      server.triaged.add(id);
      if (server.holdConfirms) await new Promise<void>((resolve) => { heldConfirms.push(resolve); });
      return Response.json({ id, triage_state: 'triaged', updated_at: AT });
    }
    return Response.json({
      items: [], actors: [], requests: [], page: { has_more: false }, total: 0, available: false, reason: 'provider_disabled',
    });
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await serve(input, init);
    unread += 1;
    for (const read of ['json', 'text'] as const) {
      const body = response[read].bind(response);
      response[read] = async () => { try { return await body(); } finally { unread -= 1; } };
    }
    return response;
  }));

  function Page() {
    const [search, set] = React.useState<Record<string, string>>(addressSearch(start));
    setSearch = set;
    const [detailOf, setDetailOf] = React.useState<string | null>(null);
    showDetail = setDetailOf;
    const host: HostSeam = {
      canLink: () => true,
      Link: ({ to, children, ...rest }) => <a href={to} {...rest}>{children}</a>,
      useSearch: () => search,
      useNavigate: () => (to) => set(Object.fromEntries(new URL(to, 'http://localhost').searchParams)),
      useHere: () => '/vocs?view=triage',
      useTitle: () => undefined,
      notify: ({ action, variant }) => {
        if (variant === 'undo' && action) undos.push(action.onAction);
        return `notice-${undos.length}`;
      },
      dismiss: () => undefined,
      notifyError,
      notifySuccess: vi.fn(),
    };
    return <HostSeamProvider value={host}>{detailOf === null ? <TriageScreen /> : <Detail vocId={detailOf} />}</HostSeamProvider>;
  }
  function Session() {
    const [visit, setVisit] = React.useState(0);
    startVisit = setVisit;
    return <Page key={visit} />;
  }
  const view = render(<QueryClientProvider client={client}><Session /></QueryClientProvider>);

  const editor = () => screen.queryByTestId<HTMLTextAreaElement>('draft-editor');
  const dialog = () => screen.getByTestId('triage-public-update-dialog');
  const publishButton = () => within(dialog()).getByRole<HTMLButtonElement>('button', { name: '답변 공개' });
  const statusBox = () => within(within(dialog()).getByTestId('reporter-status-change-block')).getByRole('combobox');

  return {
    client, server, publishes, uploads, undos, notifyError, editor, publishButton, statusBox, settle,
    async confirm(): Promise<void> {
      const confirm = await screen.findByRole('button', { name: /분류 확정/ });
      await waitFor(() => { if ((confirm as HTMLButtonElement).disabled) throw new Error('confirm is not ready'); });
      fireEvent.click(confirm);
      await settle();
    },
    async releaseConfirms() {
      const answers = heldConfirms;
      heldConfirms = [];
      for (const answer of answers) answer();
      await settle();
    },
    async open(): Promise<HTMLTextAreaElement> {
      await this.confirm();
      return screen.findByTestId<HTMLTextAreaElement>('draft-editor');
    },
    type(text: string) {
      fireEvent.change(screen.getByTestId('draft-editor'), { target: { value: text } });
    },
    async pickStatus(label: string) {
      fireEvent.click(statusBox());
      fireEvent.click(await screen.findByRole('option', { name: new RegExp(`^${label}`) }));
    },
    async attach() {
      const before = uploads.length;
      const input = dialog().querySelector<HTMLInputElement>('input[type="file"]');
      if (input === null) throw new Error('no file input');
      fireEvent.change(input, { target: { files: [new File(['hello'], 'note.txt', { type: 'text/plain' })] } });
      await waitFor(() => { if (uploads.length !== before + 1) throw new Error('the upload did not start'); });
    },
    async press() {
      const before = publishes.length;
      fireEvent.click(publishButton());
      await waitFor(() => { if (publishes.length !== before + 1) throw new Error('nothing was sent'); });
    },
    /** Closes the dialog and, when it asks, presses the real confirmation. */
    async discard() {
      fireEvent.click(within(dialog()).getByRole('button', { name: '닫기' }));
      const question = screen.queryByRole('alertdialog');
      if (question !== null) fireEvent.click(within(question).getByRole('button', { name: '이동' }));
      await settle();
    },
    async go(address: Address) {
      act(() => setSearch(addressSearch(address)));
      await settle();
    },
    /** What a return to the tab does: every permission read on screen asks again. */
    async rereadAccess() {
      await act(async () => {
        void client.refetchQueries({ queryKey: ['permission-check'], type: 'active' });
        void client.refetchQueries({ queryKey: ['permission-scope', 'voc.triage'], type: 'active' });
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      await settle();
    },
    async releaseReads() {
      const reads = heldReads;
      heldReads = [];
      for (const read of reads) read.answer();
      await settle();
    },
    /** The oldest waiting check of a System answers with what the server said when it was asked. Returns how many still wait. */
    async releaseOldest(system: string, access: Access) {
      const index = heldReads.findIndex((read) => read.system === system);
      if (index < 0) throw new Error('no check waits');
      heldReads.splice(index, 1)[0]?.answer(access);
      await settle();
      return heldReads.filter((read) => read.system === system).length;
    },
    /** How many checks of a System were asked. */
    checksOf: (system: string) => vi.mocked(fetch).mock.calls
      .filter(([url]) => String(url).includes('/me/permissions/check') && String(url).includes(system)).length,
    /** Leaves the triage screen for the normal detail of a VOC. */
    async openDetail(id: string) {
      act(() => showDetail(id));
      await settle();
    },
    recheckButton: () => within(dialog()).queryByRole<HTMLButtonElement>('button', { name: '다시 확인' }),
    async rereadQueue() {
      await act(async () => { await client.refetchQueries({ queryKey: ['vocs', 'triage'], type: 'active' }); });
      await settle();
    },
    async changeActor(actor: string) {
      server.actor = actor;
      await act(async () => { await client.refetchQueries({ queryKey: ['me'], exact: true }); });
      await settle();
    },
    /** A confirmed role change: the bridge ends the session generation, its cache and its screens, and the same actor starts again. */
    async promote() {
      server.role = 'admin';
      client.clear();
      act(() => startVisit(1));
      await settle();
    },
    async dispose() {
      view.unmount();
      await client.cancelQueries();
      client.clear();
    },
  };
}

export type Drafts = ReturnType<typeof mountDrafts>;
