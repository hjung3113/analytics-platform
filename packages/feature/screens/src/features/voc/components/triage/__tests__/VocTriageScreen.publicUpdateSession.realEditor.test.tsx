// @vitest-environment jsdom
// Real-editor regression tests for C5a (one opening = one session),
// C5b (unsent after success including default prefill), and
// C5c ("still received" is an opening condition, not a staying condition) (#4801).
import { retireRefusedAnswers } from '../../../../../lib/query/refused-read';
import {
  noticeHost,
  registerNoticeHost,
  undoNoticeRenderer,
} from '../../../../../test/notice-host';
import type { MeResponse } from '../../../../../lib/api/me';
import type { VocDetailEnvelope, VocListItem } from '@ap/feature-shared';
import { FormSurfaceHost, type FormSurfaceGuardProps } from '@ap/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEditorTimerCleanup, useJsdomRangeGeometry } from '../../../../../test/realEditor';
import type { TipTapEditor } from '../../../../../ui/index';
import { jsonResponse } from '../../../../../test/json-response';
import { VOC_TRIAGE_PUBLIC_UPDATE_COPY } from '../../../../../lib/copy/voc';

vi.mock('../../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [], total: 0 })),
}));
vi.mock('../../../../../lib/api/voc-owner-candidates', () => ({
  fetchVocOwnerCandidates: vi.fn(async () => ({ actors: [] })),
}));
vi.mock('../ClusterSectionReadOnly', () => ({ ClusterSectionReadOnly: () => null }));

import { TriagePublicUpdateDialog, useTriagePublicUpdate } from '../TriagePublicUpdateDialog';
import { VocTriageScreen } from '../VocTriageScreen';

const VOC_1_ID = '10000000-0000-4000-8000-000000004801';
const VOC_2_ID = '10000000-0000-4000-8000-000000004802';
const MS_ID = '10000000-0000-4000-8000-000000000099';
const ME: MeResponse = {
  actor: {
    id: '10000000-0000-4000-8000-000000000010',
    external_id: 'triage-operator',
    email: 'operator@example.test',
    display_name: '운영자',
    role_level: 'developer',
  },
  workspace_id: '10000000-0000-4000-8000-000000000098',
};

function makeVoc(
  id: string,
  displayId: string,
  status: VocListItem['reporter_facing_status'] = 'received',
): VocListItem {
  return {
    id,
    display_id: displayId,
    title: `${displayId} 제목`,
    reporter_facing_status: status,
    severity: null,
    owner_user_id: null,
    owner_team_id: null,
    analytics_area_id: null,
    primary_managed_system_id: MS_ID,
    reporter_id: '10000000-0000-4000-8000-000000000020',
    triage_state: 'untriaged',
    source_context: 'direct_use',
    created_at: '2026-05-01T00:00:00.000Z',
    updated_at: '2026-05-01T00:00:00.000Z',
    similar_count: 0,
    review_postponed_at: null,
    attachment_count: 0,
  };
}

function makeDetail(
  id: string,
  displayId: string,
  status: VocDetailEnvelope['reporter_facing_status'] = 'received',
  updatedAt = '2026-05-02T00:00:00.000Z',
): VocDetailEnvelope {
  return {
    ...makeVoc(id, displayId, status),
    updated_at: updatedAt,
    description_rich_content: { type: 'doc', content: [] },
    next_actions: [],
    next_reporter_states: {
      allowed: status === 'received' ? ['reviewing'] : ['progress'],
      forbidden: {},
    },
    linked_execution: { findingRef: null, taskRef: null },
    conversation_timeline: [],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachments: [],
  };
}

let noticeSeq = 0;
let latestUndoRenderer: ((id: string | number) => React.ReactNode) | null = null;

beforeAll(() => {
  registerNoticeHost();
});

async function getLiveDialogEditor(): Promise<TipTapEditor> {
  await screen.findByTestId('triage-public-update-dialog');
  await waitFor(() => {
    const pm = screen
      .getByTestId('public-update-composer')
      .querySelector('.ProseMirror') as (HTMLElement & { editor?: TipTapEditor }) | null;
    expect(pm?.editor).toBeTruthy();
  });
  const pm = screen
    .getByTestId('public-update-composer')
    .querySelector('.ProseMirror') as HTMLElement & { editor: TipTapEditor };
  return pm.editor;
}

function makeGuardCollector() {
  const liveGuards = new Map<symbol, FormSurfaceGuardProps>();
  function CaptureGuard(props: FormSurfaceGuardProps) {
    const idRef = React.useRef(Symbol());
    liveGuards.set(idRef.current, props);
    React.useEffect(() => {
      const id = idRef.current;
      return () => {
        liveGuards.delete(id);
      };
    }, []);
    return null;
  }
  const dirtyGuards = () => [...liveGuards.values()].filter((g) => g.dirty);
  return { CaptureGuard, dirtyGuards };
}

interface DeferredPost {
  vocId: string;
  body: Record<string, unknown>;
  resolveOk: (nextStatus?: VocDetailEnvelope['reporter_facing_status']) => void;
  resolveError: (status?: number, code?: string) => void;
}

function setupRealEditorTriage({
  items = [makeVoc(VOC_1_ID, 'VOC-4801'), makeVoc(VOC_2_ID, 'VOC-4802')],
  initialSelectedId = VOC_1_ID,
  holdPosts = true,
  seededDetail,
}: {
  items?: VocListItem[];
  initialSelectedId?: string;
  holdPosts?: boolean;
  seededDetail?: VocDetailEnvelope;
} = {}) {
  const statusByVoc = new Map<string, VocDetailEnvelope['reporter_facing_status']>();
  const displayByVoc = new Map<string, string>();
  const updatedAtByVoc = new Map<string, string>();
  const getOverrideByVoc = new Map<string, () => Response | Promise<Response>>();
  for (const item of items) {
    statusByVoc.set(item.id, item.reporter_facing_status);
    displayByVoc.set(item.id, item.display_id);
    updatedAtByVoc.set(item.id, '2026-05-02T00:00:00.000Z');
  }

  const heldPosts: DeferredPost[] = [];
  let postSeq = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const vocId = url.match(/\/vocs\/([^/?]+)/)?.[1] ?? VOC_1_ID;
      const displayId = displayByVoc.get(vocId) ?? 'VOC-4801';

      if (method === 'PATCH') {
        const triageState = body.triage_state === 'untriaged' ? 'untriaged' : 'triaged';
        return jsonResponse({
          id: vocId,
          triage_state: triageState,
          updated_at: '2026-05-03T00:00:00.000Z',
        });
      }

      if (method === 'POST' && url.includes('/public-updates')) {
        const nextStatus =
          (body.next_reporter_facing_status as VocDetailEnvelope['reporter_facing_status']) ??
          'reviewing';
        const makeSuccessResponse = (
          finalStatus: VocDetailEnvelope['reporter_facing_status'] = nextStatus,
        ) => {
          postSeq += 1;
          const nextUpdatedAt = `2026-05-03T00:00:0${postSeq}.000Z`;
          statusByVoc.set(vocId, finalStatus);
          updatedAtByVoc.set(vocId, nextUpdatedAt);
          return jsonResponse({
            public_update: {
              id: `10000000-0000-4000-8000-0000000000${40 + postSeq}`,
              voc_id: vocId,
              body_rich_content: body.body_rich_content,
              reporter_facing_status_before: 'received',
              reporter_facing_status_after: finalStatus,
              skip_public_update: false,
              skip_reason: null,
              created_at: nextUpdatedAt,
            },
            voc: makeDetail(vocId, displayId, finalStatus, nextUpdatedAt),
          });
        };
        if (!holdPosts) return makeSuccessResponse();
        return new Promise<Response>((resolve) => {
          heldPosts.push({
            vocId,
            body,
            resolveOk: (finalStatus) => resolve(makeSuccessResponse(finalStatus)),
            resolveError: (status = 500, code = 'internal.error') =>
              resolve(jsonResponse({ code, message: 'failed' }, status)),
          });
        });
      }

      if (method === 'GET' && url.includes(`/vocs/${vocId}`)) {
        const override = getOverrideByVoc.get(vocId);
        if (override) return override();
        return jsonResponse(
          makeDetail(
            vocId,
            displayId,
            statusByVoc.get(vocId) ?? 'received',
            updatedAtByVoc.get(vocId) ?? '2026-05-02T00:00:00.000Z',
          ),
        );
      }

      if (url.includes('/me/permissions/check')) return jsonResponse({ state: 'approved', decision: { allow: true } });
      return jsonResponse({ items: [] });
    }),
  );

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  retireRefusedAnswers(client);
  if (seededDetail) {
    client.setQueryData(['voc', seededDetail.id], seededDetail);
  }

  const { CaptureGuard, dirtyGuards } = makeGuardCollector();

  function Harness({ me = ME }: { me?: MeResponse }) {
    const [selectedId, setSelectedId] = React.useState<string | null>(initialSelectedId);
    const publicUpdate = useTriagePublicUpdate({ confirmedMe: me });
    return (
      <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
        <VocTriageScreen
          items={items}
          selectedId={selectedId}
          activeTab="untriaged"
          onSelectVoc={setSelectedId}
          onAdvanceVoc={setSelectedId}
          onTabChange={vi.fn()}
          onConfirmSuccess={publicUpdate.open}
          onUndoConfirm={publicUpdate.dismiss}
          onPublicUpdateHoldChange={publicUpdate.setHeld}
        />
        <TriagePublicUpdateDialog controller={publicUpdate} me={me} confirmedMe={me} />
      </FormSurfaceHost>
    );
  }

  const rendered = render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
  return {
    ...rendered,
    rerenderMe: (me: MeResponse) =>
      rendered.rerender(
        <QueryClientProvider client={client}>
          <Harness me={me} />
        </QueryClientProvider>,
      ),
    client,
    heldPosts,
    statusByVoc,
    getOverrideByVoc,
    dirtyGuards,
  };
}

describe('VocTriageScreen Public Update dialog sessions (real editor, C5a-C5c)', () => {
  useJsdomRangeGeometry();
  useEditorTimerCleanup();

  beforeEach(() => {
    noticeSeq = 0;
    latestUndoRenderer = null;
    noticeHost.notify.mockReset();
    noticeHost.dismiss.mockReset();
    noticeHost.notify.mockImplementation((notice) => {
      noticeSeq += 1;
      if (notice.variant === 'undo') latestUndoRenderer = undoNoticeRenderer(notice);
      return `triage-toast-${noticeSeq}`;
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('C5a (next VOC): late send success from a closed first VOC never closes or dismisses undo of the next VOC session', async () => {
    const { heldPosts } = setupRealEditorTriage();

    // Session 1 on VOC 1: confirm, edit A, submit (held).
    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor1 = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    act(() => {
      editor1.commands.setContent('첫 VOC 답변 A');
    });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(heldPosts).toHaveLength(1));

    // Close session 1 via Escape + confirm discard.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '이동' }));
    await waitFor(() =>
      expect(screen.queryByTestId('triage-public-update-dialog')).not.toBeInTheDocument(),
    );

    // Confirm VOC 2 (already auto-advanced as selected) -> opens session 2.
    noticeHost.dismiss.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor2 = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    act(() => {
      editor2.commands.setContent('다음 VOC 답변 B');
    });

    // Session 1's POST settles late.
    await act(async () => {
      heldPosts[0]?.resolveOk('reviewing');
      await new Promise((r) => setTimeout(r, 20));
    });

    // Session 2 must stay open with B and its undo must not be dismissed.
    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();
    expect(editor2.getText()).toBe('다음 VOC 답변 B');
    expect(noticeHost.dismiss).not.toHaveBeenCalledWith(expect.stringContaining('triage-toast-2'));
  });

  it('C5a (same VOC reopened): late send success from the first opening never closes or dismisses undo of the reopened session', async () => {
    const { heldPosts } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801')],
    });

    // Session 1 on VOC 1: confirm, edit A, submit (held).
    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor1 = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    act(() => {
      editor1.commands.setContent('첫 열기 답변 A');
    });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(heldPosts).toHaveLength(1));

    // Close session 1 via Escape + discard.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '이동' }));
    await waitFor(() =>
      expect(screen.queryByTestId('triage-public-update-dialog')).not.toBeInTheDocument(),
    );

    // Undo VOC 1's triage so it returns to untriaged, then confirm VOC 1 again -> session 2.
    expect(latestUndoRenderer).not.toBeNull();
    const undoToast = render(
      <ol data-sonner-toaster>
        <li data-sonner-toast>{latestUndoRenderer?.('triage-toast-1')}</li>
      </ol>,
    );
    fireEvent.click(screen.getByRole('button', { name: '실행 취소' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /분류 확정/ })).toBeEnabled());
    undoToast.unmount();

    noticeHost.dismiss.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor2 = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    const session2ToastId = noticeHost.notify.mock.results.at(-1)?.value as string;
    act(() => {
      editor2.commands.setContent('다시 연 같은 VOC 답변 B');
    });

    // Session 1's POST settles late (also invalidating ['voc', VOC_1_ID] to reviewing).
    await act(async () => {
      heldPosts[0]?.resolveOk('reviewing');
      await new Promise((r) => setTimeout(r, 30));
    });

    // Session 2 must stay open with B, and session 2's undo toast must NOT be dismissed.
    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();
    expect(editor2.getText()).toBe('다시 연 같은 VOC 답변 B');
    expect(noticeHost.dismiss).not.toHaveBeenCalledWith(session2ToastId);
  });

  it('C5a (late POST failure): a failed send from a closed first session never clears sending state of a later session', async () => {
    const { client, heldPosts, statusByVoc } = setupRealEditorTriage();

    // Session 1 on VOC 1: edit A, start POST (held), then close via Escape + discard.
    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor1 = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    act(() => {
      editor1.commands.setContent('실패할 첫 답변 A');
    });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(heldPosts).toHaveLength(1));

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '이동' }));
    await waitFor(() =>
      expect(screen.queryByTestId('triage-public-update-dialog')).not.toBeInTheDocument(),
    );

    // Session 2 on VOC 2: submit default prefill unchanged (dirty=false, sending=true).
    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(heldPosts).toHaveLength(2));

    // Session 1's POST fails late; then VOC 2 re-reads with reviewing while session 2 is still sending.
    await act(async () => {
      heldPosts[0]?.resolveError(500, 'internal.error');
      await new Promise((r) => setTimeout(r, 20));
    });
    statusByVoc.set(VOC_2_ID, 'reviewing');
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_2_ID], exact: true });
      await new Promise((r) => setTimeout(r, 20));
    });

    // Session 2 is still sending, so it must stay open.
    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();
  });

  it('C5c (opening gate): closes when the first fresh read of a session already moved away from received', async () => {
    const { statusByVoc } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801', 'received')],
      seededDetail: makeDetail(VOC_1_ID, 'VOC-4801', 'received', '2026-05-01T00:00:00.000Z'),
    });
    // Server already moved VOC 1 to reviewing before the first fresh read completes.
    statusByVoc.set(VOC_1_ID, 'reviewing');

    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    await waitFor(() =>
      expect(screen.queryByTestId('triage-public-update-dialog')).not.toBeInTheDocument(),
    );
  });

  it('C5c (typed before the first fresh read): keeps the dialog and the text when that read has another status', async () => {
    const { getOverrideByVoc } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801', 'received')],
      seededDetail: makeDetail(VOC_1_ID, 'VOC-4801', 'received', '2026-05-01T00:00:00.000Z'),
    });
    let answerRead: (response: Response) => void = () => {};
    getOverrideByVoc.set(
      VOC_1_ID,
      () =>
        new Promise<Response>((resolve) => {
          answerRead = resolve;
        }),
    );

    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor = await getLiveDialogEditor();
    act(() => {
      editor.commands.setContent('첫 읽기 전에 쓴 답변');
    });
    await act(async () => {
      answerRead(jsonResponse(makeDetail(VOC_1_ID, 'VOC-4801', 'reviewing')));
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();
    expect(editor.getText()).toBe('첫 읽기 전에 쓴 답변');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  it('C5b: content remaining after A succeeds counts as unsent even when equal to default prefill; Escape and close button ask once; empty composer closes without asking', async () => {
    const { heldPosts } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801')],
    });

    // Confirm VOC 1 -> edit A -> publish (held).
    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    act(() => {
      editor.commands.setContent('먼저 보낸 답변 A');
    });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(heldPosts).toHaveLength(1));

    // While A is in flight, replace body with the exact default prefill text.
    act(() => {
      editor.commands.setContent(VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill);
    });

    // A succeeds -> dialog stays open with the prefill text.
    await act(async () => {
      heldPosts[0]?.resolveOk('reviewing');
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();
    expect(editor.getText()).toBe(VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill);

    // Escape asks once.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();

    // Close button asks once.
    const closeBtn = screen.getByRole('button', { name: '닫기' });
    fireEvent.click(closeBtn);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    // Emptying the composer (no file, status already matches reviewing) is not unsent -> closes without asking.
    act(() => {
      editor.commands.clearContent(true);
    });
    await waitFor(() => expect(editor.getText()).toBe(''));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByTestId('triage-public-update-dialog')).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('C5b (fresh opening): untouched default prefill still closes without asking', async () => {
    setupRealEditorTriage({ items: [makeVoc(VOC_1_ID, 'VOC-4801')] });
    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor = await getLiveDialogEditor();
    expect(editor.getText()).toBe(VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill);

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByTestId('triage-public-update-dialog')).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('C5c: keeps the dialog when a re-read with reviewing arrives before the in-flight POST responds', async () => {
    const { client, heldPosts, statusByVoc } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801')],
    });

    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    act(() => {
      editor.commands.setContent('답변 A');
    });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(heldPosts).toHaveLength(1));

    // Type newer B while A is still pending.
    act(() => {
      editor.commands.setContent('전송 중 새로 쓴 B');
    });

    // Server already reflects reviewing on a focus re-read before POST responds.
    statusByVoc.set(VOC_1_ID, 'reviewing');
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1_ID], exact: true });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();
    expect(editor.getText()).toBe('전송 중 새로 쓴 B');
  });

  it('C5c: keeps the dialog on a new-status re-read when unsent content exists, but closes an untouched idle dialog', async () => {
    const { client, statusByVoc } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801')],
    });

    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());

    // Edit unsent content, then re-read returns reviewing -> dialog stays open.
    act(() => {
      editor.commands.setContent('미전송 답변');
    });
    statusByVoc.set(VOC_1_ID, 'reviewing');
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1_ID], exact: true });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();
    expect(editor.getText()).toBe('미전송 답변');
  });

  it('C5c (untouched idle): closes when a later re-read moves status away from received', async () => {
    const { client, statusByVoc } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801')],
    });

    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());

    statusByVoc.set(VOC_1_ID, 'reviewing');
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1_ID], exact: true });
    });

    await waitFor(() =>
      expect(screen.queryByTestId('triage-public-update-dialog')).not.toBeInTheDocument(),
    );
  });

  it('C5c (final refusal & permission lost): withdraws composer on 403 and closes on permission loss even with unsent content', async () => {
    const { client, getOverrideByVoc, rerenderMe } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801')],
    });

    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    act(() => {
      editor.commands.setContent('미전송 답변');
    });

    // Final 403 refusal withdraws the composer and shows load error.
    getOverrideByVoc.set(VOC_1_ID, () =>
      jsonResponse({ code: 'permission.denied', message: 'denied' }, 403),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1_ID], exact: true });
    });
    expect(await screen.findByText(VOC_TRIAGE_PUBLIC_UPDATE_COPY.loadError)).toBeInTheDocument();
    expect(screen.queryByTestId('public-update-composer')).not.toBeInTheDocument();

    // Permission loss closes the dialog.
    rerenderMe({ ...ME, actor: { ...ME.actor, role_level: 'user' } });
    await waitFor(() =>
      expect(screen.queryByTestId('triage-public-update-dialog')).not.toBeInTheDocument(),
    );
  });

  it('C5e (retry answers another status): final refusal ends composer and retry with reviewing closes without mounting a fresh composer', async () => {
    const { client, getOverrideByVoc, heldPosts, statusByVoc } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801')],
    });

    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor1 = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    act(() => {
      editor1.commands.setContent('거절 전 보낸 답변 A');
    });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(heldPosts).toHaveLength(1));

    // Final 403 refusal withdraws the detail and ends the composer.
    getOverrideByVoc.set(VOC_1_ID, () =>
      jsonResponse({ code: 'permission.denied', message: 'denied' }, 403),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1_ID], exact: true });
    });
    expect(await screen.findByText(VOC_TRIAGE_PUBLIC_UPDATE_COPY.loadError)).toBeInTheDocument();
    expect(screen.queryByTestId('public-update-composer')).not.toBeInTheDocument();

    // Retry answers reviewing -> decides anew as an opening: closes with no fresh composer.
    getOverrideByVoc.delete(VOC_1_ID);
    statusByVoc.set(VOC_1_ID, 'reviewing');
    fireEvent.click(screen.getByRole('button', { name: VOC_TRIAGE_PUBLIC_UPDATE_COPY.retry }));

    await waitFor(() =>
      expect(screen.queryByTestId('triage-public-update-dialog')).not.toBeInTheDocument(),
    );
    expect(screen.queryByTestId('public-update-composer')).not.toBeInTheDocument();
  });

  it('C5e (retry answers received): fresh composer opens with default text and late success of A never closes B', async () => {
    const { client, getOverrideByVoc, heldPosts } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801')],
    });

    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor1 = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    act(() => {
      editor1.commands.setContent('거절 전 보낸 답변 A');
    });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(heldPosts).toHaveLength(1));

    // Final 403 refusal ends composer 1.
    getOverrideByVoc.set(VOC_1_ID, () =>
      jsonResponse({ code: 'permission.denied', message: 'denied' }, 403),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1_ID], exact: true });
    });
    expect(await screen.findByText(VOC_TRIAGE_PUBLIC_UPDATE_COPY.loadError)).toBeInTheDocument();
    expect(screen.queryByTestId('public-update-composer')).not.toBeInTheDocument();

    // Retry answers received -> opens a fresh composer with default prefill.
    getOverrideByVoc.delete(VOC_1_ID);
    fireEvent.click(screen.getByRole('button', { name: VOC_TRIAGE_PUBLIC_UPDATE_COPY.retry }));
    const editor2 = await getLiveDialogEditor();
    expect(editor2).not.toBe(editor1);
    expect(editor2.getText()).toBe(VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill);

    // Write B in the fresh composer, then A succeeds late.
    act(() => {
      editor2.commands.setContent('다시 시도 뒤 쓴 답변 B');
    });
    await act(async () => {
      heldPosts[0]?.resolveOk('reviewing');
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();
    expect(editor2.getText()).toBe('다시 시도 뒤 쓴 답변 B');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  it('C5e (restricted detail): a read without the body also ends the composer, and the late success of A never closes B', async () => {
    const { client, getOverrideByVoc, heldPosts } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801')],
    });

    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor1 = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
    act(() => {
      editor1.commands.setContent('먼저 보낸 답변 A');
    });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(heldPosts).toHaveLength(1));

    getOverrideByVoc.set(VOC_1_ID, () => {
      const { description_rich_content: _body, ...restricted } = makeDetail(VOC_1_ID, 'VOC-4801');
      return jsonResponse(restricted);
    });
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1_ID], exact: true });
    });
    expect(await screen.findByText(VOC_TRIAGE_PUBLIC_UPDATE_COPY.loadError)).toBeInTheDocument();
    expect(screen.queryByTestId('public-update-composer')).not.toBeInTheDocument();

    getOverrideByVoc.delete(VOC_1_ID);
    fireEvent.click(screen.getByRole('button', { name: VOC_TRIAGE_PUBLIC_UPDATE_COPY.retry }));
    const editor2 = await getLiveDialogEditor();
    expect(editor2.getText()).toBe(VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill);
    act(() => {
      editor2.commands.setContent('다시 연 뒤 쓴 답변 B');
    });
    await act(async () => {
      heldPosts[0]?.resolveOk('reviewing');
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();
    expect(editor2.getText()).toBe('다시 연 뒤 쓴 답변 B');
  });

  it('C5f: keeps dialog and asks on Escape when body is replaced with default prefill while A is in flight, GET moves to closed, and A is rejected', async () => {
    const { client, getOverrideByVoc, heldPosts } = setupRealEditorTriage({
      items: [makeVoc(VOC_1_ID, 'VOC-4801')],
    });

    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    const editor = await getLiveDialogEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());

    // Edit default prefill to A and send with reviewing (held).
    act(() => {
      editor.commands.setContent('고쳐 쓴 답변 A');
    });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(heldPosts).toHaveLength(1));

    // While A is in flight, replace body with the exact default prefill text.
    act(() => {
      editor.commands.setContent(VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill);
    });

    // Another actor moves the VOC to closed and GET returns the new status.
    getOverrideByVoc.set(VOC_1_ID, () =>
      jsonResponse({
        ...makeDetail(VOC_1_ID, 'VOC-4801', 'closed', '2026-05-04T00:00:00.000Z'),
        next_reporter_states: {
          allowed: [],
          forbidden: { reviewing: '종료된 VOC는 검토 중으로 바꿀 수 없습니다.' },
        },
      }),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_1_ID], exact: true });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();
    expect(editor.getText()).toBe(VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill);

    // A is rejected with 422 invalid_transition.
    await act(async () => {
      heldPosts[0]?.resolveError(422, 'reporter_facing_status.invalid_transition');
      await new Promise((r) => setTimeout(r, 20));
    });

    // Dialog and unsent body stay open; Escape asks once.
    expect(screen.getByTestId('triage-public-update-dialog')).toBeInTheDocument();
    expect(editor.getText()).toBe(VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });
});
