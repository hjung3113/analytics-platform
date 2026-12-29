// @vitest-environment jsdom
// Real-editor regression tests for C1 (in-editor attachment upload discard) and
// C5 (content-based send comparison across same-value updates, add/remove file,
// post-discard identical text, and in-flight editor upload) (#4801).
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({
  Toaster: () => null,
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

vi.mock('../../../../../lib/api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../../lib/api/client')>();
  const apiClient = vi.fn();
  const apiRequest = vi.fn(
    async (
      method: string,
      path: string,
      parser: ((data: unknown) => unknown) | { parse: (data: unknown) => unknown },
      opts?: unknown,
    ) => {
      const res = (await apiClient(method, path, opts)) as { data: unknown; [k: string]: unknown };
      const raw = res?.data;
      let data: unknown = raw;
      if (raw && typeof raw === 'object' && 'voc' in raw) {
        const {
          makeInternalCommentReceipt,
          makePublicUpdateReceipt,
          makeReporterReplyReceipt,
        } = await import('./_fixtures');
        const voc = (raw as { voc: VocDetailEnvelope }).voc;
        const body = (opts as { body?: { body_rich_content?: unknown } } | undefined)?.body;
        const bodyOverride =
          body?.body_rich_content !== undefined
            ? { body_rich_content: body.body_rich_content }
            : {};
        const base = path.includes('/public-updates')
          ? makePublicUpdateReceipt(voc, bodyOverride)
          : path.includes('/reporter-replies')
            ? makeReporterReplyReceipt(voc, bodyOverride)
            : path.includes('/internal-comments')
              ? makeInternalCommentReceipt(voc, {
                  actor_id: voc.owner_user_id ?? voc.reporter_id,
                  ...bodyOverride,
                })
              : {};
        data = { ...base, ...(raw as Record<string, unknown>) };
      }
      const parse = typeof parser === 'function' ? parser : (input: unknown) => parser.parse(input);
      return { ...res, data: parse(data) };
    },
  );
  return { ...original, apiClient, apiRequest };
});

import * as attachmentsApi from '../../../../../lib/api/attachments';
import { apiClient } from '../../../../../lib/api/client';
import type { MeResponse } from '../../../../../lib/api/me';
import type { VocDetailEnvelope } from '@ap/feature-shared';
import { FormSurfaceHost, type FormSurfaceGuardProps } from '@ap/ui';
import { makeQueryWrapper } from '../../../../../test/query-wrapper';
import { useEditorTimerCleanup, useJsdomRangeGeometry } from '../../../../../test/realEditor';
import type { TipTapEditor } from '../../../../../ui/index';
import { ComposerSection } from '../ComposerSection';
import { InternalCommentComposer } from '../InternalCommentComposer';
import { PublicUpdateComposer } from '../PublicUpdateComposer';
import { ReporterReplyComposer } from '../ReporterReplyComposer';

const ACTOR_ID = '00000000-0000-4000-8000-000000000002';

const BASE_VOC: VocDetailEnvelope = {
  id: '00000000-0000-4000-8000-000000004811',
  display_id: 'VOC-4811',
  title: '테스트 VOC',
  primary_managed_system_id: '00000000-0000-4000-8000-000000000020',
  analytics_area_id: null,
  reporter_id: ACTOR_ID,
  owner_user_id: ACTOR_ID,
  owner_team_id: null,
  severity: 'low',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-05-01T00:00:00Z',
  updated_at: '2026-05-01T00:00:00Z',
  similar_count: 0,
  description_rich_content: { type: 'doc', content: [] },
  next_actions: [],
  next_reporter_states: { allowed: ['reviewing'], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null },
  conversation_timeline: [],
  conversation_page: { has_more: false },
  permission_decisions: {},
  attachments: [],
  attachment_count: 0,
} as unknown as VocDetailEnvelope;

const ME: MeResponse = {
  actor: {
    id: ACTOR_ID,
    external_id: 'actor-1',
    email: 'actor@platform.local',
    display_name: '담당자',
    role_level: 'admin',
  },
  workspace_id: 'ws-1',
};

type UploadedAttachment = Awaited<ReturnType<typeof attachmentsApi.uploadAttachment>>;

function makeAttachment(id: string, name = 'file.txt'): UploadedAttachment {
  return {
    id,
    name,
    size_bytes: 128,
    mime_type: 'text/plain',
    uploaded_by_actor_id: ACTOR_ID,
    created_at: '2026-05-22T10:00:00.000Z',
  };
}

function makeFile(name = 'file.txt'): File {
  return new File(['hello'], name, { type: 'text/plain' });
}

function makeGuardCollector() {
  const liveGuards = new Map<symbol, FormSurfaceGuardProps>();
  function CaptureGuard(props: FormSurfaceGuardProps) {
    const idRef = React.useRef(Symbol());
    liveGuards.set(idRef.current, props);
    React.useEffect(() => {
      const id = idRef.current;
      return () => { liveGuards.delete(id); };
    }, []);
    return null;
  }
  const dirtyGuards = () => [...liveGuards.values()].filter((g) => g.dirty);
  return { CaptureGuard, dirtyGuards };
}

async function getLiveEditor(containerTestId: string): Promise<TipTapEditor> {
  await waitFor(() => {
    const pm = screen.getByTestId(containerTestId).querySelector('.ProseMirror') as
      | (HTMLElement & { editor?: TipTapEditor })
      | null;
    expect(pm?.editor).toBeTruthy();
  });
  const pm = screen.getByTestId(containerTestId).querySelector('.ProseMirror') as HTMLElement & {
    editor: TipTapEditor;
  };
  return pm.editor;
}

function pickEditorAttachFile(attachButtonTestId: string, file: File): void {
  const button = screen.getByTestId(attachButtonTestId);
  const input = button.parentElement?.querySelector('input[type="file"]') as HTMLInputElement | null;
  if (!input) throw new Error(`File input not found next to ${attachButtonTestId}`);
  fireEvent.change(input, { target: { files: [file] } });
}

function editorHasAttachmentRef(editor: TipTapEditor, id?: string): boolean {
  let found = false;
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'attachmentRef' && (id === undefined || node.attrs.id === id)) {
      found = true;
    }
  });
  return found;
}

describe('C1 (real editor): in-editor attachment upload discard with empty body', () => {
  useJsdomRangeGeometry();
  useEditorTimerCleanup();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(apiClient).mockReset();
  });
  afterEach(() => {
    cleanup();
  });

  it.each([
    {
      surface: 'reply',
      tabName: '신고자 답글',
      composerTestId: 'reporter-reply-composer',
      attachTestId: 'reporter-reply-attach',
      submitLabel: '답글 보내기',
    },
    {
      surface: 'internal',
      tabName: '내부 코멘트',
      composerTestId: 'internal-comment-composer',
      attachTestId: 'internal-comment-attach',
      submitLabel: '내부 코멘트 추가',
    },
  ] as const)(
    '$surface: aborts in-editor upload on discard while body stays empty, counts as unsent while running, and never inserts into next text',
    async ({ tabName, composerTestId, attachTestId, submitLabel }) => {
      let resolveUpload!: (att: UploadedAttachment) => void;
      const uploadSpy = vi
        .spyOn(attachmentsApi, 'uploadAttachment')
        .mockReturnValueOnce(new Promise<UploadedAttachment>((resolve) => { resolveUpload = resolve; }));
      const apiSpy = vi.mocked(apiClient).mockImplementation(async (method) => {
        if (method === 'POST') {
          return { data: { voc: BASE_VOC }, status: 201, headers: new Headers() } as never;
        }
        return { data: { items: [] }, status: 200, headers: new Headers() } as never;
      });
      const postCalls = () => apiSpy.mock.calls.filter((call) => call[0] === 'POST');

      let latestDirty = false;
      let discardFn: (() => void) | null = null;
      const Wrapper = makeQueryWrapper();
      render(
        <Wrapper>
          <ComposerSection
            voc={BASE_VOC}
            me={ME}
            canTriage
            onDirtyChange={(dirty) => { latestDirty = dirty; }}
            onRegisterDiscard={(fn) => { discardFn = fn; }}
          />
        </Wrapper>,
      );

      fireEvent.click(screen.getByRole('tab', { name: tabName }));
      const editor = await getLiveEditor(composerTestId);

      // Start an in-editor upload with an empty body.
      pickEditorAttachFile(attachTestId, makeFile('discarded-inline.txt'));
      await waitFor(() => expect(uploadSpy).toHaveBeenCalledTimes(1));
      expect(latestDirty).toBe(true);

      const signal = uploadSpy.mock.calls[0]?.[1]?.signal;
      expect(signal).toBeDefined();
      expect(signal?.aborted).toBe(false);

      // Discard while body is still empty (null -> null).
      act(() => { discardFn?.(); });
      await waitFor(() => expect(latestDirty).toBe(false));
      expect(signal?.aborted).toBe(true);

      // Late server response resolves after discard.
      await act(async () => {
        resolveUpload(makeAttachment('11111111-1111-4111-8111-111111111111', 'discarded-inline.txt'));
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(editorHasAttachmentRef(editor)).toBe(false);
      expect(latestDirty).toBe(false);

      // Next text is sent without the discarded attachment id.
      act(() => { editor.commands.setContent('다음 글'); });
      await waitFor(() => expect(latestDirty).toBe(true));

      fireEvent.click(screen.getByRole('button', { name: submitLabel }));
      await waitFor(() => expect(postCalls()).toHaveLength(1));
      const sentBody = (postCalls()[0]?.[2] as { body: { attachment_ids?: string[] } }).body;
      expect(sentBody.attachment_ids).toEqual([]);
    },
  );

  it.each([
    {
      name: 'ReporterReplyComposer',
      composerTestId: 'reporter-reply-composer',
      attachTestId: 'reporter-reply-attach',
      renderComposer: () => <ReporterReplyComposer voc={BASE_VOC} me={ME} />,
    },
    {
      name: 'InternalCommentComposer',
      composerTestId: 'internal-comment-composer',
      attachTestId: 'internal-comment-attach',
      renderComposer: () => <InternalCommentComposer voc={BASE_VOC} me={ME} />,
    },
  ] as const)(
    'standalone $name: counts in-editor upload as unsent, aborts on route discard, and never inserts late file',
    async ({ composerTestId, attachTestId, renderComposer }) => {
      let resolveUpload!: (att: UploadedAttachment) => void;
      const uploadSpy = vi
        .spyOn(attachmentsApi, 'uploadAttachment')
        .mockReturnValueOnce(new Promise<UploadedAttachment>((resolve) => { resolveUpload = resolve; }));

      const { CaptureGuard, dirtyGuards } = makeGuardCollector();
      const Wrapper = makeQueryWrapper();
      render(
        <Wrapper>
          <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
            {renderComposer()}
          </FormSurfaceHost>
        </Wrapper>,
      );

      const editor = await getLiveEditor(composerTestId);
      pickEditorAttachFile(attachTestId, makeFile('standalone-inline.txt'));
      await waitFor(() => expect(uploadSpy).toHaveBeenCalledTimes(1));
      expect(dirtyGuards()).toHaveLength(1);
      const signal = uploadSpy.mock.calls[0]?.[1]?.signal;
      expect(signal?.aborted).toBe(false);

      act(() => { dirtyGuards()[0]?.onDiscard(); });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(0));
      expect(signal?.aborted).toBe(true);

      await act(async () => {
        resolveUpload(makeAttachment('22222222-2222-4222-8222-222222222222', 'standalone-inline.txt'));
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(editorHasAttachmentRef(editor)).toBe(false);
      expect(dirtyGuards()).toHaveLength(0);
    },
  );
});

describe('C5 (real editor): content-based comparison for sent draft', () => {
  useJsdomRangeGeometry();
  useEditorTimerCleanup();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(apiClient).mockReset();
  });
  afterEach(() => {
    cleanup();
  });

  const ALL_COMPOSERS = [
    {
      name: 'PublicUpdateComposer',
      composerTestId: 'public-update-composer',
      dropzoneTestId: 'public-update-attachment-dropzone',
      submitLabel: '답변 공개',
      renderComposer: () => <PublicUpdateComposer voc={BASE_VOC} me={ME} />,
    },
    {
      name: 'ReporterReplyComposer',
      composerTestId: 'reporter-reply-composer',
      dropzoneTestId: 'reporter-reply-attachment-dropzone',
      submitLabel: '답글 보내기',
      renderComposer: () => <ReporterReplyComposer voc={BASE_VOC} me={ME} />,
    },
    {
      name: 'InternalCommentComposer',
      composerTestId: 'internal-comment-composer',
      dropzoneTestId: 'internal-comment-attachment-dropzone',
      submitLabel: '내부 코멘트 추가',
      renderComposer: () => <InternalCommentComposer voc={BASE_VOC} me={ME} />,
    },
  ] as const;

  it.each(ALL_COMPOSERS)(
    '$name: still clears editor when an in-flight editor event emits the exact same normalized content',
    async ({ composerTestId, submitLabel, renderComposer }) => {
      let resolveSend!: () => void;
      vi.mocked(apiClient).mockImplementation((method) => {
        if (method !== 'POST') {
          return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
        }
        return new Promise((resolve) => {
          resolveSend = () =>
            resolve({ data: { voc: BASE_VOC }, status: 201, headers: new Headers() } as never);
        });
      });

      const { CaptureGuard, dirtyGuards } = makeGuardCollector();
      const Wrapper = makeQueryWrapper();
      render(
        <Wrapper>
          <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
            {renderComposer()}
          </FormSurfaceHost>
        </Wrapper>,
      );

      const editor = await getLiveEditor(composerTestId);
      const usesLink = typeof editor.commands.setLink === 'function';
      act(() => {
        editor.commands.setContent(
          usesLink
            ? '<p><a href="https://example.com">링크</a></p>'
            : '<ol><li><p>항목</p></li></ol>',
        );
      });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

      fireEvent.click(screen.getByRole('button', { name: submitLabel }));
      await waitFor(() => expect(resolveSend).toBeDefined());

      // Trigger a real ProseMirror docChanged transaction allowed on this surface
      // whose normalized doc JSON is identical to A, and verify onUpdate ran with docChanged.
      let docChangedUpdatesDuringSend = 0;
      const trackUpdate = ({ transaction }: { transaction: { docChanged: boolean } }) => {
        if (transaction.docChanged) docChangedUpdatesDuringSend += 1;
      };
      editor.on('update', trackUpdate);
      act(() => {
        if (usesLink) {
          editor
            .chain()
            .selectAll()
            .setLink({ href: 'https://example.com', target: '_self' })
            .run();
        } else {
          // public-update allows orderedList; TipTap's `start` attr is stripped by normalizeClient.
          editor.commands.updateAttributes('orderedList', { start: 2 });
        }
      });
      editor.off('update', trackUpdate);
      expect(docChangedUpdatesDuringSend).toBeGreaterThan(0);

      await act(async () => {
        resolveSend();
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(editor.getText()).toBe('');
      expect(dirtyGuards()).toHaveLength(0);
    },
  );

  it.each(ALL_COMPOSERS)(
    '$name: still clears editor when a file is added and removed again while send is in flight',
    async ({ composerTestId, dropzoneTestId, submitLabel, renderComposer }) => {
      let resolveSend!: () => void;
      vi.mocked(apiClient).mockImplementation((method) => {
        if (method !== 'POST') {
          return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
        }
        return new Promise((resolve) => {
          resolveSend = () =>
            resolve({ data: { voc: BASE_VOC }, status: 201, headers: new Headers() } as never);
        });
      });
      vi.spyOn(attachmentsApi, 'uploadAttachment').mockResolvedValue(
        makeAttachment('33333333-3333-4333-8333-333333333333', 'temp.txt'),
      );

      const { CaptureGuard, dirtyGuards } = makeGuardCollector();
      const Wrapper = makeQueryWrapper();
      render(
        <Wrapper>
          <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
            {renderComposer()}
          </FormSurfaceHost>
        </Wrapper>,
      );

      const editor = await getLiveEditor(composerTestId);
      act(() => { editor.commands.setContent('보낼 초안'); });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

      fireEvent.click(screen.getByRole('button', { name: submitLabel }));
      await waitFor(() => expect(resolveSend).toBeDefined());

      // Add a file, wait for upload, then remove it again before send settles.
      const input = screen.getByTestId(`${dropzoneTestId}-input`) as HTMLInputElement;
      fireEvent.change(input, { target: { files: [makeFile('temp.txt')] } });
      await waitFor(() => expect(screen.getByTestId(`${dropzoneTestId}-rows`)).toBeTruthy());
      const removeBtn = screen.getByRole('button', { name: /삭제|제거|temp\.txt/ });
      fireEvent.click(removeBtn);
      await waitFor(() => expect(screen.queryByTestId(`${dropzoneTestId}-rows`)).toBeNull());

      await act(async () => {
        resolveSend();
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(editor.getText()).toBe('');
      expect(dirtyGuards()).toHaveLength(0);
    },
  );

  it.each(ALL_COMPOSERS)(
    '$name: keeps identical text written after a discard while previous send is in flight',
    async ({ composerTestId, submitLabel, renderComposer }) => {
      let resolveSend!: () => void;
      vi.mocked(apiClient).mockImplementation((method) => {
        if (method !== 'POST') {
          return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
        }
        return new Promise((resolve) => {
          resolveSend = () =>
            resolve({ data: { voc: BASE_VOC }, status: 201, headers: new Headers() } as never);
        });
      });

      const { CaptureGuard, dirtyGuards } = makeGuardCollector();
      const Wrapper = makeQueryWrapper();
      render(
        <Wrapper>
          <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
            {renderComposer()}
          </FormSurfaceHost>
        </Wrapper>,
      );

      const editor = await getLiveEditor(composerTestId);
      act(() => { editor.commands.setContent('같은 내용'); });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

      fireEvent.click(screen.getByRole('button', { name: submitLabel }));
      await waitFor(() => expect(resolveSend).toBeDefined());

      // Discard, then type the exact same text again before the earlier send settles.
      act(() => { dirtyGuards()[0]?.onDiscard(); });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(0));

      act(() => { editor.commands.setContent('같은 내용'); });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

      await act(async () => {
        resolveSend();
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(editor.getText()).toBe('같은 내용');
      expect(dirtyGuards()).toHaveLength(1);
    },
  );

  it.each([
    {
      name: 'ReporterReplyComposer',
      composerTestId: 'reporter-reply-composer',
      attachTestId: 'reporter-reply-attach',
      submitLabel: '답글 보내기',
      renderComposer: () => <ReporterReplyComposer voc={BASE_VOC} me={ME} />,
    },
    {
      name: 'InternalCommentComposer',
      composerTestId: 'internal-comment-composer',
      attachTestId: 'internal-comment-attach',
      submitLabel: '내부 코멘트 추가',
      renderComposer: () => <InternalCommentComposer voc={BASE_VOC} me={ME} />,
    },
  ] as const)(
    '$name: keeps draft and inserts editor attachment when editor upload starts while send is in flight',
    async ({ composerTestId, attachTestId, submitLabel, renderComposer }) => {
      let resolveSend!: () => void;
      vi.mocked(apiClient).mockImplementation((method) => {
        if (method !== 'POST') {
          return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
        }
        return new Promise((resolve) => {
          resolveSend = () =>
            resolve({ data: { voc: BASE_VOC }, status: 201, headers: new Headers() } as never);
        });
      });
      let resolveUpload!: (att: UploadedAttachment) => void;
      vi.spyOn(attachmentsApi, 'uploadAttachment').mockReturnValueOnce(
        new Promise<UploadedAttachment>((resolve) => { resolveUpload = resolve; }),
      );

      const { CaptureGuard, dirtyGuards } = makeGuardCollector();
      const Wrapper = makeQueryWrapper();
      render(
        <Wrapper>
          <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
            {renderComposer()}
          </FormSurfaceHost>
        </Wrapper>,
      );

      const editor = await getLiveEditor(composerTestId);
      act(() => { editor.commands.setContent('전송할 글'); });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

      fireEvent.click(screen.getByRole('button', { name: submitLabel }));
      await waitFor(() => expect(resolveSend).toBeDefined());

      // Start an in-editor upload while send A is still in flight.
      pickEditorAttachFile(attachTestId, makeFile('during-send.txt'));
      await waitFor(() => expect(resolveUpload).toBeDefined());

      // Send A succeeds while the editor upload is still running.
      await act(async () => {
        resolveSend();
        await new Promise((r) => setTimeout(r, 0));
      });

      // Draft and guard stay because an upload is running.
      expect(editor.getText()).toBe('전송할 글');
      expect(dirtyGuards()).toHaveLength(1);

      // Now the editor upload finishes and inserts its attachmentRef.
      await act(async () => {
        resolveUpload(makeAttachment('44444444-4444-4444-8444-444444444444', 'during-send.txt'));
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(editorHasAttachmentRef(editor, '44444444-4444-4444-8444-444444444444')).toBe(true);
      expect(dirtyGuards()).toHaveLength(1);
    },
  );
});

describe('C5g (real editor, detail panel): status baseline across discard and same-generation success', () => {
  useJsdomRangeGeometry();
  useEditorTimerCleanup();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(apiClient).mockReset();
  });
  afterEach(() => {
    cleanup();
  });

  const PROGRESS_VOC: VocDetailEnvelope = {
    ...BASE_VOC,
    reporter_facing_status: 'progress',
    next_reporter_states: {
      allowed: ['prep', 'progress'],
      forbidden: {},
    },
  } as unknown as VocDetailEnvelope;

  it('discard then late success never re-marks an empty parent-held draft dirty', async () => {
    let resolveSend!: () => void;
    vi.mocked(apiClient).mockImplementation((method) => {
      if (method !== 'POST') {
        return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
      }
      return new Promise((resolve) => {
        resolveSend = () =>
          resolve({
            data: {
              voc: {
                ...PROGRESS_VOC,
                reporter_facing_status: 'prep',
                updated_at: '2026-05-02T00:00:00Z',
              },
            },
            status: 201,
            headers: new Headers(),
          } as never);
      });
    });

    let latestDirty = false;
    let discardFn: (() => void) | null = null;
    const onCloseRequest = vi.fn();
    const Wrapper = makeQueryWrapper();
    render(
      <Wrapper>
        <ComposerSection
          voc={PROGRESS_VOC}
          me={ME}
          canTriage
          onDirtyChange={(dirty) => { latestDirty = dirty; }}
          onRegisterDiscard={(fn) => { discardFn = fn; }}
          onCloseRequest={onCloseRequest}
        />
      </Wrapper>,
    );

    const editor = await getLiveEditor('public-update-composer');
    act(() => { editor.commands.setContent('진행 중 답변 A'); });
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '해결 준비 중' }));
    await waitFor(() => expect(latestDirty).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(resolveSend).toBeDefined());

    // Parent guard discards the draft while POST A is still in flight.
    act(() => { discardFn?.(); });
    await waitFor(() => expect(latestDirty).toBe(false));
    expect(editor.getText()).toBe('');

    // Late success of the discarded generation arrives.
    await act(async () => {
      resolveSend();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(latestDirty).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(onCloseRequest).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('same generation: re-picking the pre-send status while A is in flight stays dirty after A saves the new status, and picking the saved status clears it', async () => {
    let resolveSend!: () => void;
    vi.mocked(apiClient).mockImplementation((method) => {
      if (method !== 'POST') {
        return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
      }
      return new Promise((resolve) => {
        resolveSend = () =>
          resolve({
            data: {
              voc: {
                ...PROGRESS_VOC,
                reporter_facing_status: 'prep',
                updated_at: '2026-05-02T00:00:00Z',
              },
            },
            status: 201,
            headers: new Headers(),
          } as never);
      });
    });

    let latestDirty = false;
    const onCloseRequest = vi.fn();
    const Wrapper = makeQueryWrapper();
    render(
      <Wrapper>
        <ComposerSection
          voc={PROGRESS_VOC}
          me={ME}
          canTriage
          onDirtyChange={(dirty) => { latestDirty = dirty; }}
          onCloseRequest={onCloseRequest}
        />
      </Wrapper>,
    );

    const editor = await getLiveEditor('public-update-composer');
    act(() => { editor.commands.setContent('진행 중 답변 A'); });
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '해결 준비 중' }));
    await waitFor(() => expect(latestDirty).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(resolveSend).toBeDefined());

    // While A is in flight, explicitly re-pick the pre-send status ('progress') and clear body.
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '처리 중 (현재)' }));
    act(() => { editor.commands.clearContent(true); });
    await waitFor(() => expect(editor.getText()).toBe(''));

    // A succeeds with ready_for_resolution: remaining choice 'progress' differs from saved status.
    await act(async () => {
      resolveSend();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(latestDirty).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onCloseRequest).not.toHaveBeenCalled();

    // Cancel close and pick the saved status ('prep') -> clean, closes without asking.
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '해결 준비 중' }));
    await waitFor(() => expect(latestDirty).toBe(false));

    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(onCloseRequest).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('C5i: discard while send A is held then late success + re-read follows new status and lets B send at once', async () => {
    const RECEIVED_VOC: VocDetailEnvelope = {
      ...BASE_VOC,
      reporter_facing_status: 'received',
      updated_at: '2026-05-01T00:00:00Z',
      next_reporter_states: { allowed: ['reviewing', 'progress'], forbidden: {} },
    } as unknown as VocDetailEnvelope;
    const REVIEWING_VOC: VocDetailEnvelope = {
      ...BASE_VOC,
      reporter_facing_status: 'reviewing',
      updated_at: '2026-05-01T00:01:00Z',
      next_reporter_states: {
        allowed: ['progress', 'prep'],
        forbidden: { received: '다시 접수 상태로 돌릴 수 없습니다.' },
      },
    } as unknown as VocDetailEnvelope;

    let resolveSendA!: () => void;
    const sentBodies: Array<{ next_reporter_facing_status: string; body_rich_content: unknown }> = [];
    vi.mocked(apiClient).mockImplementation((method, _path, options) => {
      if (method !== 'POST') {
        return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
      }
      const body = (options as { body: { next_reporter_facing_status: string; body_rich_content: unknown } }).body;
      sentBodies.push(body);
      if (sentBodies.length === 1) {
        return new Promise((resolve) => {
          resolveSendA = () =>
            resolve({
              data: { voc: REVIEWING_VOC },
              status: 201,
              headers: new Headers(),
            } as never);
        });
      }
      return Promise.resolve({
        data: { voc: { ...REVIEWING_VOC, updated_at: '2026-05-01T00:02:00Z' } },
        status: 201,
        headers: new Headers(),
      } as never);
    });

    let latestDirty = false;
    let discardFn: (() => void) | null = null;
    const Wrapper = makeQueryWrapper();
    const ui = (voc: VocDetailEnvelope) => (
      <Wrapper>
        <ComposerSection
          voc={voc}
          me={ME}
          canTriage
          onDirtyChange={(dirty) => { latestDirty = dirty; }}
          onRegisterDiscard={(fn) => { discardFn = fn; }}
        />
      </Wrapper>
    );
    const { rerender } = render(ui(RECEIVED_VOC));

    const editor = await getLiveEditor('public-update-composer');
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '검토 중' }));
    act(() => { editor.commands.setContent('답변 A'); });
    await waitFor(() => expect(latestDirty).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(resolveSendA).toBeDefined());

    // Discard while same VOC stays open.
    act(() => { discardFn?.(); });
    await waitFor(() => expect(latestDirty).toBe(false));
    expect(editor.getText()).toBe('');

    // Late success of A arrives and detail re-reads with 'reviewing'.
    await act(async () => {
      resolveSendA();
      await new Promise((r) => setTimeout(r, 20));
    });
    rerender(ui(REVIEWING_VOC));

    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('reviewing');
    expect(
      screen.queryByText('선택한 상태로는 더 이상 전환할 수 없습니다'),
    ).not.toBeInTheDocument();
    expect(latestDirty).toBe(false);

    // Typing B lets it send immediately with the current status ('reviewing').
    act(() => { editor.commands.setContent('답변 B'); });
    const publish = screen.getByRole('button', { name: '답변 공개' });
    await waitFor(() => expect(publish).not.toBeDisabled());
    fireEvent.click(publish);

    await waitFor(() => expect(sentBodies).toHaveLength(2));
    expect(sentBodies[1]?.next_reporter_facing_status).toBe('reviewing');
  });

  it('C5i sibling: a pick made after discard and before the late success stays', async () => {
    const RECEIVED_VOC: VocDetailEnvelope = {
      ...BASE_VOC,
      reporter_facing_status: 'received',
      updated_at: '2026-05-01T00:00:00Z',
      next_reporter_states: { allowed: ['reviewing', 'progress'], forbidden: {} },
    } as unknown as VocDetailEnvelope;
    const REVIEWING_VOC: VocDetailEnvelope = {
      ...BASE_VOC,
      reporter_facing_status: 'reviewing',
      updated_at: '2026-05-01T00:01:00Z',
      next_reporter_states: { allowed: ['progress', 'prep'], forbidden: {} },
    } as unknown as VocDetailEnvelope;

    let resolveSendA!: () => void;
    vi.mocked(apiClient).mockImplementation((method) => {
      if (method !== 'POST') {
        return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
      }
      return new Promise((resolve) => {
        resolveSendA = () =>
          resolve({
            data: { voc: REVIEWING_VOC },
            status: 201,
            headers: new Headers(),
          } as never);
      });
    });

    let latestDirty = false;
    let discardFn: (() => void) | null = null;
    const Wrapper = makeQueryWrapper();
    const ui = (voc: VocDetailEnvelope) => (
      <Wrapper>
        <ComposerSection
          voc={voc}
          me={ME}
          canTriage
          onDirtyChange={(dirty) => { latestDirty = dirty; }}
          onRegisterDiscard={(fn) => { discardFn = fn; }}
        />
      </Wrapper>
    );
    const { rerender } = render(ui(RECEIVED_VOC));

    const editor = await getLiveEditor('public-update-composer');
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '검토 중' }));
    act(() => { editor.commands.setContent('답변 A'); });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(resolveSendA).toBeDefined());

    act(() => { discardFn?.(); });
    await waitFor(() => expect(latestDirty).toBe(false));

    // Pick 'progress' after discard and before A succeeds.
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '처리 중' }));
    await waitFor(() => expect(latestDirty).toBe(true));

    await act(async () => {
      resolveSendA();
      await new Promise((r) => setTimeout(r, 20));
    });
    rerender(ui(REVIEWING_VOC));

    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('progress');
    expect(latestDirty).toBe(true);
  });

  it('C5h: after success and another person moving the VOC, picking current status with an empty editor closes without asking', async () => {
    const PREP_VOC: VocDetailEnvelope = {
      ...PROGRESS_VOC,
      reporter_facing_status: 'prep',
      updated_at: '2026-05-02T00:00:00Z',
      next_reporter_states: { allowed: ['progress', 'resolved'], forbidden: {} },
    } as unknown as VocDetailEnvelope;
    const MOVED_BACK_PROGRESS_VOC: VocDetailEnvelope = {
      ...PROGRESS_VOC,
      reporter_facing_status: 'progress',
      updated_at: '2026-05-03T00:00:00Z',
      next_reporter_states: { allowed: ['prep', 'resolved'], forbidden: {} },
    } as unknown as VocDetailEnvelope;

    vi.mocked(apiClient).mockImplementation((method) => {
      if (method !== 'POST') {
        return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
      }
      return Promise.resolve({
        data: { voc: PREP_VOC },
        status: 201,
        headers: new Headers(),
      } as never);
    });

    let latestDirty = false;
    const onCloseRequest = vi.fn();
    const Wrapper = makeQueryWrapper();
    const ui = (voc: VocDetailEnvelope) => (
      <Wrapper>
        <ComposerSection
          voc={voc}
          me={ME}
          canTriage
          onDirtyChange={(dirty) => { latestDirty = dirty; }}
          onCloseRequest={onCloseRequest}
        />
      </Wrapper>
    );
    const { rerender } = render(ui(PROGRESS_VOC));

    const editor = await getLiveEditor('public-update-composer');
    act(() => { editor.commands.setContent('준비 완료'); });
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '해결 준비 중' }));
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));

    await waitFor(() => expect(editor.getText()).toBe(''));
    rerender(ui(PREP_VOC));
    // Another person moves the VOC to 'progress'.
    rerender(ui(MOVED_BACK_PROGRESS_VOC));

    // Pick '처리 중 (현재)' with an empty editor: closing must not ask.
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '처리 중 (현재)' }));
    await waitFor(() => expect(latestDirty).toBe(false));

    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(onCloseRequest).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('re-read during an unpicked send keeps staged status until own publish settles, clears the unchanged sent draft, and does not alter the running request', async () => {
    const RECEIVED_VOC: VocDetailEnvelope = {
      ...BASE_VOC,
      reporter_facing_status: 'received',
      updated_at: '2026-05-01T00:00:00Z',
      next_reporter_states: { allowed: ['reviewing'], forbidden: {} },
    } as unknown as VocDetailEnvelope;
    const REVIEWING_VOC: VocDetailEnvelope = {
      ...BASE_VOC,
      reporter_facing_status: 'reviewing',
      updated_at: '2026-05-01T00:01:00Z',
      next_reporter_states: { allowed: ['progress'], forbidden: {} },
    } as unknown as VocDetailEnvelope;

    let resolveSend!: () => void;
    const sentStatuses: string[] = [];
    vi.mocked(apiClient).mockImplementation((method, _path, options) => {
      if (method !== 'POST') {
        return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
      }
      sentStatuses.push(
        (options as { body: { next_reporter_facing_status: string } }).body.next_reporter_facing_status,
      );
      return new Promise((resolve) => {
        resolveSend = () =>
          resolve({
            data: { voc: RECEIVED_VOC },
            status: 201,
            headers: new Headers(),
          } as never);
      });
    });

    let latestDirty = false;
    const Wrapper = makeQueryWrapper();
    const ui = (voc: VocDetailEnvelope) => (
      <Wrapper>
        <ComposerSection
          voc={voc}
          me={ME}
          canTriage
          onDirtyChange={(dirty) => { latestDirty = dirty; }}
        />
      </Wrapper>
    );
    const { rerender } = render(ui(RECEIVED_VOC));

    const editor = await getLiveEditor('public-update-composer');
    act(() => { editor.commands.setContent('상태 미선택 답변'); });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(resolveSend).toBeDefined());
    expect(sentStatuses).toEqual(['received']);

    // While POST is in flight, a re-read alone does not move stagedStatus.
    rerender(ui(REVIEWING_VOC));
    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('received');
    expect(sentStatuses).toEqual(['received']);

    await act(async () => {
      resolveSend();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('reviewing');
    expect(editor.getText()).toBe('');
    expect(latestDirty).toBe(false);
    expect(sentStatuses).toEqual(['received']);
  });

  it.each([false, true] as const)(
    'C5j (forbidden from older status, discard=%s): older move read before answer does not block B and picking published status closes without asking',
    async (discardDuringSend) => {
      const START_VOC: VocDetailEnvelope = {
        ...PROGRESS_VOC,
        updated_at: '2026-05-01T00:00:00Z',
        next_reporter_states: { allowed: ['prep', 'resolved'], forbidden: {} },
      } as unknown as VocDetailEnvelope;
      const OLDER_PREP_VOC: VocDetailEnvelope = {
        ...PROGRESS_VOC,
        reporter_facing_status: 'prep',
        updated_at: '2026-05-01T00:00:30Z',
        next_reporter_states: { allowed: ['resolved'], forbidden: {} },
      } as unknown as VocDetailEnvelope;
      const ANSWER_RESOLVED_VOC: VocDetailEnvelope = {
        ...PROGRESS_VOC,
        reporter_facing_status: 'resolved',
        updated_at: '2026-05-01T00:01:00Z',
        next_reporter_states: {
          allowed: ['closed', 'reopened'],
          forbidden: { prep: '해결됨에서 해결 준비 중으로 되돌릴 수 없습니다.' },
        },
      } as unknown as VocDetailEnvelope;

      let resolveSendA!: () => void;
      const sentBodies: Array<{ next_reporter_facing_status: string }> = [];
      vi.mocked(apiClient).mockImplementation((method, _path, options) => {
        if (method !== 'POST') {
          return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
        }
        sentBodies.push((options as { body: { next_reporter_facing_status: string } }).body);
        if (sentBodies.length === 1) {
          return new Promise((resolve) => {
            resolveSendA = () =>
              resolve({
                data: { voc: ANSWER_RESOLVED_VOC },
                status: 201,
                headers: new Headers(),
              } as never);
          });
        }
        return Promise.resolve({
          data: { voc: { ...ANSWER_RESOLVED_VOC, updated_at: '2026-05-01T00:02:00Z' } },
          status: 201,
          headers: new Headers(),
        } as never);
      });

      let latestDirty = false;
      let discardFn: (() => void) | null = null;
      const onCloseRequest = vi.fn();
      const Wrapper = makeQueryWrapper();
      const ui = (voc: VocDetailEnvelope) => (
        <Wrapper>
          <ComposerSection
            voc={voc}
            me={ME}
            canTriage
            onDirtyChange={(dirty) => { latestDirty = dirty; }}
            onRegisterDiscard={(fn) => { discardFn = fn; }}
            onCloseRequest={onCloseRequest}
          />
        </Wrapper>
      );
      const { rerender } = render(ui(START_VOC));

      const editor = await getLiveEditor('public-update-composer');
      fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
      fireEvent.click(await screen.findByRole('option', { name: '해결됨' }));
      act(() => { editor.commands.setContent('답변 A'); });
      fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
      await waitFor(() => expect(resolveSendA).toBeDefined());

      if (discardDuringSend) {
        act(() => { discardFn?.(); });
        await waitFor(() => expect(latestDirty).toBe(false));
      }

      // Older move saved before A is read while A is still pending.
      rerender(ui(OLDER_PREP_VOC));

      await act(async () => {
        resolveSendA();
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('resolved');
      expect(editor.getText()).toBe('');

      if (!discardDuringSend) {
        // Before detail catches up, picking the published status with an empty editor closes without asking.
        fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
        fireEvent.click(await screen.findByRole('option', { name: '해결됨' }));
        await waitFor(() => expect(latestDirty).toBe(false));

        fireEvent.click(screen.getByRole('button', { name: '닫기' }));
        expect(onCloseRequest).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      }

      // Detail catches up to A's resolved version.
      rerender(ui(ANSWER_RESOLVED_VOC));
      expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('resolved');
      expect(
        screen.queryByText('선택한 상태로는 더 이상 전환할 수 없습니다'),
      ).not.toBeInTheDocument();

      // Next answer B carries the published status ('resolved') and is not blocked.
      act(() => { editor.commands.setContent('답변 B'); });
      const publish = screen.getByRole('button', { name: '답변 공개' });
      await waitFor(() => expect(publish).not.toBeDisabled());
      fireEvent.click(publish);

      await waitFor(() => expect(sentBodies).toHaveLength(2));
      expect(sentBodies[1]?.next_reporter_facing_status).toBe('resolved');
    },
  );

  it.each([false, true] as const)(
    'C5j (allowed from older status, discard=%s): older move read before answer does not replace published status on B',
    async (discardDuringSend) => {
      const START_RESOLVED_VOC: VocDetailEnvelope = {
        ...PROGRESS_VOC,
        reporter_facing_status: 'resolved',
        updated_at: '2026-05-01T00:00:00Z',
        next_reporter_states: { allowed: ['reopened', 'closed'], forbidden: {} },
      } as unknown as VocDetailEnvelope;
      const OLDER_CLOSED_VOC: VocDetailEnvelope = {
        ...PROGRESS_VOC,
        reporter_facing_status: 'closed',
        updated_at: '2026-05-01T00:00:30Z',
        next_reporter_states: { allowed: ['reopened'], forbidden: {} },
      } as unknown as VocDetailEnvelope;
      const ANSWER_REOPENED_VOC: VocDetailEnvelope = {
        ...PROGRESS_VOC,
        reporter_facing_status: 'reopened',
        updated_at: '2026-05-01T00:01:00Z',
        next_reporter_states: { allowed: ['progress', 'prep', 'resolved', 'closed'], forbidden: {} },
      } as unknown as VocDetailEnvelope;

      let resolveSendA!: () => void;
      const sentBodies: Array<{ next_reporter_facing_status: string }> = [];
      vi.mocked(apiClient).mockImplementation((method, _path, options) => {
        if (method !== 'POST') {
          return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
        }
        sentBodies.push((options as { body: { next_reporter_facing_status: string } }).body);
        if (sentBodies.length === 1) {
          return new Promise((resolve) => {
            resolveSendA = () =>
              resolve({
                data: { voc: ANSWER_REOPENED_VOC },
                status: 201,
                headers: new Headers(),
              } as never);
          });
        }
        return Promise.resolve({
          data: { voc: { ...ANSWER_REOPENED_VOC, updated_at: '2026-05-01T00:02:00Z' } },
          status: 201,
          headers: new Headers(),
        } as never);
      });

      let latestDirty = false;
      let discardFn: (() => void) | null = null;
      const Wrapper = makeQueryWrapper();
      const ui = (voc: VocDetailEnvelope) => (
        <Wrapper>
          <ComposerSection
            voc={voc}
            me={ME}
            canTriage
            onDirtyChange={(dirty) => { latestDirty = dirty; }}
            onRegisterDiscard={(fn) => { discardFn = fn; }}
          />
        </Wrapper>
      );
      const { rerender } = render(ui(START_RESOLVED_VOC));

      const editor = await getLiveEditor('public-update-composer');
      fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
      fireEvent.click(await screen.findByRole('option', { name: '다시 처리 중' }));
      act(() => { editor.commands.setContent('답변 A'); });
      fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
      await waitFor(() => expect(resolveSendA).toBeDefined());

      if (discardDuringSend) {
        act(() => { discardFn?.(); });
        await waitFor(() => expect(latestDirty).toBe(false));
      }

      // Older move saved before A is read while A is pending.
      rerender(ui(OLDER_CLOSED_VOC));

      await act(async () => {
        resolveSendA();
        await new Promise((r) => setTimeout(r, 20));
      });
      rerender(ui(ANSWER_REOPENED_VOC));

      expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('reopened');

      act(() => { editor.commands.setContent('답변 B'); });
      const publish = screen.getByRole('button', { name: '답변 공개' });
      await waitFor(() => expect(publish).not.toBeDisabled());
      fireEvent.click(publish);

      await waitFor(() => expect(sentBodies).toHaveLength(2));
      expect(sentBodies[1]?.next_reporter_facing_status).toBe('reopened');
    },
  );

  it('C5k: sent without a pick, picking another status during send and back to the sent one clears draft and closes without asking', async () => {
    const UPDATED_PROGRESS_VOC: VocDetailEnvelope = {
      ...PROGRESS_VOC,
      updated_at: '2026-05-01T00:01:00Z',
    } as unknown as VocDetailEnvelope;

    let resolveSend!: () => void;
    vi.mocked(apiClient).mockImplementation((method) => {
      if (method !== 'POST') {
        return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
      }
      return new Promise((resolve) => {
        resolveSend = () =>
          resolve({
            data: { voc: UPDATED_PROGRESS_VOC },
            status: 201,
            headers: new Headers(),
          } as never);
      });
    });

    let latestDirty = false;
    const onCloseRequest = vi.fn();
    const Wrapper = makeQueryWrapper();
    render(
      <Wrapper>
        <ComposerSection
          voc={PROGRESS_VOC}
          me={ME}
          canTriage
          onDirtyChange={(dirty) => { latestDirty = dirty; }}
          onCloseRequest={onCloseRequest}
        />
      </Wrapper>,
    );

    const editor = await getLiveEditor('public-update-composer');
    act(() => { editor.commands.setContent('상태 미선택 초안'); });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(resolveSend).toBeDefined());

    // Pick another status during send, then return to the sent status ('progress').
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '해결 준비 중' }));
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '처리 중 (현재)' }));

    await act(async () => {
      resolveSend();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(editor.getText()).toBe('');
    expect(latestDirty).toBe(false);
    expect(screen.getByRole('button', { name: '답변 공개' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(onCloseRequest).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('C5k opposite: sent without a pick, picking another status during send and keeping it different preserves the draft', async () => {
    const UPDATED_PROGRESS_VOC: VocDetailEnvelope = {
      ...PROGRESS_VOC,
      updated_at: '2026-05-01T00:01:00Z',
    } as unknown as VocDetailEnvelope;

    let resolveSend!: () => void;
    vi.mocked(apiClient).mockImplementation((method) => {
      if (method !== 'POST') {
        return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
      }
      return new Promise((resolve) => {
        resolveSend = () =>
          resolve({
            data: { voc: UPDATED_PROGRESS_VOC },
            status: 201,
            headers: new Headers(),
          } as never);
      });
    });

    let latestDirty = false;
    const onCloseRequest = vi.fn();
    const Wrapper = makeQueryWrapper();
    render(
      <Wrapper>
        <ComposerSection
          voc={PROGRESS_VOC}
          me={ME}
          canTriage
          onDirtyChange={(dirty) => { latestDirty = dirty; }}
          onCloseRequest={onCloseRequest}
        />
      </Wrapper>,
    );

    const editor = await getLiveEditor('public-update-composer');
    act(() => { editor.commands.setContent('상태 변경 유지'); });
    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));
    await waitFor(() => expect(resolveSend).toBeDefined());

    // Pick another status during send and leave it different.
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '해결 준비 중' }));

    await act(async () => {
      resolveSend();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(editor.getText()).toBe('상태 변경 유지');
    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveValue('prep');
    expect(latestDirty).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onCloseRequest).not.toHaveBeenCalled();
  });
});
