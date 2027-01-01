import type { TipTapDoc } from '@ap/ui';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import fc from 'fast-check';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  const textOf = (doc: TipTapDoc | null | undefined) =>
    (doc as { content?: { content?: { text?: string }[] }[] } | null | undefined)?.content?.[0]?.content?.[0]?.text ?? '';
  return {
    ...actual,
    RichEditor: ({ value, onChange }: { value?: TipTapDoc | null; onChange?: (doc: TipTapDoc) => void }) =>
      React.createElement('textarea', {
        'data-testid': 'draft-editor',
        value: textOf(value),
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
          onChange?.({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: event.target.value }] }],
          } as TipTapDoc),
      }),
  };
});

import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { TriageScreen } from '../TriageScreen';

const MS_A = '10000000-0000-4000-8000-000000000001';
const MS_B = '10000000-0000-4000-8000-000000000002';
const VOC_A = '10000000-0000-4000-8000-000000000101';
const VOC_B = '10000000-0000-4000-8000-000000000102';
const ACTOR_1 = '10000000-0000-4000-8000-000000000201';
const ACTOR_2 = '10000000-0000-4000-8000-000000000202';
const AT = '2026-11-20T00:00:00.000Z';

const makeRow = (id: string, ms: string, title: string) => ({
  id,
  display_id: `VOC-${id.slice(-3)}`,
  title,
  primary_managed_system_id: ms,
  analytics_area_id: null,
  reporter_id: ACTOR_2,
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

const makeDetail = (id: string, ms: string, title: string) => ({
  ...makeRow(id, ms, title),
  description_rich_content: { type: 'doc', content: [] },
  next_actions: [],
  next_reporter_states: { allowed: ['reviewing', 'progress'], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null },
  conversation_timeline: [],
  conversation_page: { has_more: false },
  permission_decisions: {},
  attachments: [],
});

const COMMANDS = [
  'type',
  'pick_status',
  'attach_uploading',
  'notice_loading',
  'notice_failed',
  'notice_gone',
  'send_in_flight_notice_answer',
  'submit',
  'submit_then_type',
  'discard',
  'actor_changes',
  'access_lost',
] as const;

type DraftCommand = (typeof COMMANDS)[number];

afterEach(() => {
  vi.unstubAllGlobals();
});

async function pickStatusInDialog() {
  const block = screen.queryByTestId('reporter-status-change-block');
  if (!block) return null;
  const trigger = within(block).queryByRole('combobox');
  if (!trigger) return null;
  const beforeText = trigger.textContent?.trim() ?? '';
  fireEvent.click(trigger);
  const options = await screen.findAllByRole('option');
  const nextOption = options.find((opt) => {
    const label = opt.textContent?.trim() ?? '';
    return label.length > 0 && label !== beforeText && opt.getAttribute('aria-disabled') !== 'true';
  });
  if (!nextOption) {
    fireEvent.keyDown(document.body, { key: 'Escape' });
    return null;
  }
  const pickedLabel = nextOption.textContent?.trim() ?? '';
  fireEvent.click(nextOption);
  return pickedLabel;
}

async function runSequence(commands: DraftCommand[]) {
  const client = createFeatureQueryClient();
  let currentActor = ACTOR_1;
  let checkMode: 'allow' | 'loading' | 'failed' | 'denied' = 'allow';
  const pendingCheck: { resolve: ((res: Response) => void) | null } = { resolve: null };
  const pendingPublish: Array<{ resolve: (res: Response) => void; actor: string; body: Record<string, unknown> }> = [];
  const pendingUploads: Array<{ signal: AbortSignal | null | undefined; resolve: (res: Response) => void }> = [];
  let publishCount = 0;
  let attachSeq = 0;
  let setSearch!: (next: Record<string, string>) => void;

  const respondCheck = () => {
    if (checkMode === 'loading') {
      return new Promise<Response>((resolve) => {
        pendingCheck.resolve = resolve;
      });
    }
    if (checkMode === 'failed') {
      return Response.json({ code: 'internal.unexpected', message: 'fail' }, { status: 503 });
    }
    if (checkMode === 'denied') {
      return Response.json({ state: 'rejected', decision: { allow: false } });
    }
    return Response.json({ state: 'approved', decision: { allow: true } });
  };

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.pathname === '/me') {
        return Response.json({
          actor: {
            id: currentActor,
            external_id: currentActor,
            email: `${currentActor}@x.test`,
            display_name: currentActor === ACTOR_1 ? 'Actor 1' : 'Actor 2',
            role_level: 'developer',
          },
          workspace_id: 'ws',
        });
      }
      if (url.pathname === '/me/permissions/check') return respondCheck();
      if (url.pathname === '/me/permissions/scope') {
        return Response.json({ scope: { kind: 'scoped', managed_system_ids: [MS_A, MS_B] } });
      }
      if (url.pathname === '/nav/counts') return Response.json({ counts: {} });
      if (url.pathname === '/vocs') {
        const ms = url.searchParams.get('managed_system_id') ?? MS_A;
        const rows = ms === MS_B ? [makeRow(VOC_B, MS_B, 'VOC B')] : [makeRow(VOC_A, MS_A, 'VOC A')];
        return Response.json({ items: rows, page: { has_more: false } });
      }
      if (url.pathname === '/attachments' && method === 'POST') {
        return new Promise<Response>((resolve) => {
          pendingUploads.push({ signal: init?.signal, resolve });
        });
      }
      const match = /^\/vocs\/([^/]+)$/.exec(url.pathname);
      if (match?.[1] !== undefined) {
        const id = match[1];
        if (method === 'PATCH') {
          return Response.json({ id, triage_state: 'triaged', updated_at: AT });
        }
        return Response.json(makeDetail(id, id === VOC_B ? MS_B : MS_A, id === VOC_B ? 'VOC B' : 'VOC A'));
      }
      if (url.pathname.endsWith('/public-updates') && method === 'POST') {
        publishCount += 1;
        const sentActor = currentActor;
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        return new Promise<Response>((resolve) => {
          pendingPublish.push({
            resolve,
            actor: sentActor,
            body,
          });
        });
      }
      return Response.json({
        items: [],
        actors: [],
        requests: [],
        page: { has_more: false },
        total: 0,
        available: false,
        reason: 'provider_disabled',
      });
    }),
  );

  function Harness() {
    const [search, set] = React.useState<Record<string, string>>({
      view: 'triage',
      tab: 'untriaged',
      managedSystem: MS_A,
      selected: VOC_A,
    });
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
      useHere: () => '/vocs?view=triage',
      useTitle: () => undefined,
      notify: () => 'notice',
      dismiss: () => undefined,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    return (
      <HostSeamProvider value={host}>
        <TriageScreen />
      </HostSeamProvider>
    );
  }

  const view = render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );

  let expectedDraft: string | null = null;
  let expectedStatusLabel: string | null = null;
  let mountedEditorNode: Element | null = null;
  let revision = 0;
  let activeSession = true;

  const assertKeptAcrossNotice = () => {
    if (!activeSession) return;
    const editor = screen.queryByTestId('draft-editor') as HTMLTextAreaElement | null;
    expect(editor).not.toBeNull();
    if (mountedEditorNode !== null) expect(editor).toBe(mountedEditorNode);
    if (expectedDraft !== null) expect(editor).toHaveValue(expectedDraft);
    if (expectedStatusLabel !== null) {
      const block = screen.getByTestId('reporter-status-change-block');
      expect(within(block).getByRole('combobox')).toHaveTextContent(expectedStatusLabel);
    }
    for (const upload of pendingUploads) {
      expect(upload.signal?.aborted ?? false).toBe(false);
    }
  };

  try {
    await screen.findByRole('tab', { name: /미분류/ });
    fireEvent.click(await screen.findByRole('button', { name: /분류 확정/ }));
    mountedEditorNode = await screen.findByTestId('draft-editor');

    for (const cmd of commands) {
      switch (cmd) {
        case 'type': {
          const editor = screen.queryByTestId('draft-editor') as HTMLTextAreaElement | null;
          if (!editor) break;
          const nextText = `draft-${++revision}`;
          fireEvent.change(editor, { target: { value: nextText } });
          expectedDraft = nextText;
          mountedEditorNode = editor;
          break;
        }
        case 'pick_status': {
          if (!screen.queryByTestId('draft-editor')) break;
          const picked = await pickStatusInDialog();
          if (picked !== null) expectedStatusLabel = picked;
          break;
        }
        case 'attach_uploading': {
          const dialog = screen.queryByTestId('triage-public-update-dialog');
          if (!dialog) break;
          const input = dialog.querySelector('input[type="file"]') as HTMLInputElement | null;
          if (!input) break;
          const before = pendingUploads.length;
          fireEvent.change(input, {
            target: { files: [new File(['hello'], `note-${++attachSeq}.txt`, { type: 'text/plain' })] },
          });
          await waitFor(() => expect(pendingUploads.length).toBeGreaterThan(before));
          break;
        }
        case 'notice_loading': {
          checkMode = 'loading';
          act(() => {
            setSearch({
              view: 'triage',
              tab: 'untriaged',
              managedSystem: MS_B,
              selected: VOC_B,
            });
          });
          await waitFor(() => expect(screen.getByText('불러오는 중…')).toBeInTheDocument());
          assertKeptAcrossNotice();
          break;
        }
        case 'notice_failed': {
          checkMode = 'failed';
          act(() => {
            setSearch({
              view: 'triage',
              tab: 'untriaged',
              managedSystem: MS_B,
              selected: VOC_B,
            });
          });
          if (pendingCheck.resolve) {
            const resolve = pendingCheck.resolve;
            pendingCheck.resolve = null;
            await act(async () => {
              resolve(Response.json({ code: 'internal.unexpected', message: 'fail' }, { status: 503 }));
            });
          }
          await waitFor(() => expect(screen.getByText('분류 권한을 확인하지 못했습니다')).toBeInTheDocument());
          assertKeptAcrossNotice();
          break;
        }
        case 'notice_gone': {
          checkMode = 'allow';
          if (pendingCheck.resolve) {
            const resolve = pendingCheck.resolve;
            pendingCheck.resolve = null;
            await act(async () => {
              resolve(Response.json({ state: 'approved', decision: { allow: true } }));
            });
          }
          act(() => {
            setSearch({
              view: 'triage',
              tab: 'untriaged',
              managedSystem: MS_A,
              selected: VOC_A,
            });
          });
          await act(async () => {
            await client.refetchQueries({ queryKey: ['permission-check'], exact: false });
          });
          assertKeptAcrossNotice();
          break;
        }
        case 'send_in_flight_notice_answer': {
          const editor = screen.queryByTestId('draft-editor') as HTMLTextAreaElement | null;
          if (!editor) break;
          const submitBtn = screen.queryByRole('button', { name: '답변 공개' });
          if (!submitBtn || (submitBtn as HTMLButtonElement).disabled) break;
          const beforePublish = publishCount;
          fireEvent.click(submitBtn);
          await waitFor(() => expect(publishCount).toBe(beforePublish + 1));

          // Notice arrives while the send is still in flight.
          checkMode = 'loading';
          act(() => {
            setSearch({
              view: 'triage',
              tab: 'untriaged',
              managedSystem: MS_B,
              selected: VOC_B,
            });
          });
          await waitFor(() => expect(screen.getByText('불러오는 중…')).toBeInTheDocument());
          assertKeptAcrossNotice();
          expect(publishCount).toBe(beforePublish + 1);

          // Answer arrives while notice is still shown.
          const pending = pendingPublish.shift();
          if (pending) {
            const nextStatus =
              (pending.body.next_reporter_facing_status as string | undefined) ?? 'reviewing';
            await act(async () => {
              pending.resolve(
                Response.json({
                  public_update: {
                    id: '10000000-0000-4000-8000-000000000091',
                    voc_id: VOC_A,
                    body_rich_content: pending.body.body_rich_content,
                    reporter_facing_status_before: 'received',
                    reporter_facing_status_after: nextStatus,
                    skip_public_update: false,
                    skip_reason: null,
                    created_at: AT,
                  },
                  voc: { ...makeDetail(VOC_A, MS_A, 'VOC A'), reporter_facing_status: nextStatus },
                }),
              );
            });
          }
          activeSession = false;
          expectedDraft = null;
          expectedStatusLabel = null;
          mountedEditorNode = null;
          await waitFor(() => expect(screen.queryByTestId('draft-editor')).toBeNull());
          break;
        }
        case 'submit':
        case 'submit_then_type': {
          const editor = screen.queryByTestId('draft-editor') as HTMLTextAreaElement | null;
          if (!editor) break;
          const submitBtn = screen.queryByRole('button', { name: '답변 공개' });
          if (!submitBtn || (submitBtn as HTMLButtonElement).disabled) break;
          const beforePublish = publishCount;
          fireEvent.click(submitBtn);
          await waitFor(() => expect(publishCount).toBe(beforePublish + 1));
          if (cmd === 'submit_then_type') {
            const newer = `draft-${++revision}`;
            fireEvent.change(editor, { target: { value: newer } });
            expectedDraft = newer;
          } else {
            activeSession = false;
            expectedDraft = null;
            expectedStatusLabel = null;
            mountedEditorNode = null;
          }
          const pending = pendingPublish.shift();
          if (pending) {
            const nextStatus =
              (pending.body.next_reporter_facing_status as string | undefined) ?? 'reviewing';
            await act(async () => {
              pending.resolve(
                Response.json({
                  public_update: {
                    id: '10000000-0000-4000-8000-000000000091',
                    voc_id: VOC_A,
                    body_rich_content: pending.body.body_rich_content,
                    reporter_facing_status_before: 'received',
                    reporter_facing_status_after: nextStatus,
                    skip_public_update: false,
                    skip_reason: null,
                    created_at: AT,
                  },
                  voc: { ...makeDetail(VOC_A, MS_A, 'VOC A'), reporter_facing_status: nextStatus },
                }),
              );
            });
          }
          break;
        }
        case 'discard': {
          const closeBtn = screen.queryByRole('button', { name: '닫기' });
          if (!closeBtn) break;
          fireEvent.click(closeBtn);
          const discardBtn = screen.queryByRole('button', { name: '버리기' });
          if (discardBtn) fireEvent.click(discardBtn);
          activeSession = false;
          expectedDraft = null;
          expectedStatusLabel = null;
          mountedEditorNode = null;
          break;
        }
        case 'actor_changes': {
          currentActor = currentActor === ACTOR_1 ? ACTOR_2 : ACTOR_1;
          const beforePublish = publishCount;
          await act(async () => {
            await client.refetchQueries({ queryKey: ['me'], exact: true });
            await new Promise((resolve) => setTimeout(resolve, 0));
          });
          activeSession = false;
          expectedDraft = null;
          expectedStatusLabel = null;
          mountedEditorNode = null;
          expect(screen.queryByTestId('draft-editor')).toBeNull();
          expect(publishCount).toBe(beforePublish);
          break;
        }
        case 'access_lost': {
          checkMode = 'denied';
          act(() => {
            setSearch({
              view: 'triage',
              tab: 'untriaged',
              managedSystem: MS_A,
              selected: VOC_A,
            });
          });
          await act(async () => {
            await client.refetchQueries({ queryKey: ['permission-check'], exact: false });
          });
          activeSession = false;
          expectedDraft = null;
          expectedStatusLabel = null;
          mountedEditorNode = null;
          await waitFor(() => expect(screen.queryByTestId('draft-editor')).toBeNull());
          break;
        }
      }
    }
  } finally {
    view.unmount();
    await client.cancelQueries();
    client.clear();
  }
}

describe('TriageScreen drafts property (#5010)', () => {
  it('keeps body, status pick, running upload and DOM node across loading and failed notices', async () => {
    await runSequence(['type', 'pick_status', 'attach_uploading', 'notice_loading', 'notice_failed', 'notice_gone']);
  });

  it('keeps an in-flight send alive across a notice and completes with one publish', async () => {
    await runSequence(['type', 'send_in_flight_notice_answer']);
  });

  it('satisfies draft lifetime invariants across generated command sequences', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...COMMANDS), { minLength: 1, maxLength: 6 }),
        runSequence,
      ),
      {
        numRuns: 10,
        examples: [
          [['type', 'pick_status', 'notice_loading', 'notice_gone']],
          [['type', 'attach_uploading', 'notice_failed', 'notice_gone']],
          [['type', 'send_in_flight_notice_answer']],
          [['type', 'actor_changes']],
          [['type', 'access_lost', 'notice_gone']],
        ],
      },
    );
  }, 60000);
});
