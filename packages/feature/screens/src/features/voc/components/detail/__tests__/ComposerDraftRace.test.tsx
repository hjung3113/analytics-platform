// @vitest-environment jsdom
// C1 & C5 regression tests: attachment discard isolation and stale send responses (#4801).
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichEditor: ({
      value,
      onChange,
      ariaLabel,
    }: {
      value?: import('@ap/ui').TipTapDoc | null;
      onChange?: (doc: import('@ap/ui').TipTapDoc) => void;
      ariaLabel?: string;
    }) => {
      const text =
        value?.content?.[0]?.content && Array.isArray(value.content[0].content)
          ? String((value.content[0].content[0] as { text?: string } | undefined)?.text ?? '')
          : '';
      return React.createElement('textarea', {
        'aria-label': ariaLabel ?? 'editor',
        value: text,
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
          const next = event.target.value;
          onChange?.(
            next
              ? { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: next }] }] }
              : { type: 'doc', content: [{ type: 'paragraph' }] },
          );
        },
      });
    },
  };
});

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
      const data =
        raw && typeof raw === 'object' && 'voc' in raw
          ? {
              public_update: {
                id: 'pu-mock',
                reporter_facing_status_after: (raw as { voc: { reporter_facing_status?: string } }).voc
                  .reporter_facing_status,
              },
              reporter_reply: { id: 'rr-mock' },
              internal_comment: { id: 'ic-mock' },
              ...(raw as Record<string, unknown>),
            }
          : raw;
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
import { ComposerSection } from '../ComposerSection';
import { InternalCommentComposer } from '../InternalCommentComposer';
import { PublicUpdateComposer } from '../PublicUpdateComposer';
import { ReporterReplyComposer } from '../ReporterReplyComposer';

const ACTOR_ID = '00000000-0000-4000-8000-000000000002';

const BASE_VOC: VocDetailEnvelope = {
  id: '00000000-0000-4000-8000-000000004801',
  display_id: 'VOC-4801',
  title: '테스트 VOC',
  primary_managed_system_id: 'ms-1',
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

describe('C1: attachment queue discard across ComposerSection and standalone ReporterReplyComposer', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(apiClient).mockReset();
  });
  afterEach(() => {
    cleanup();
  });

  it.each([
    {
      surface: 'public',
      tabName: '담당자 답변',
      ariaLabel: '담당자 답변 내용',
      dropzoneTestId: 'public-update-attachment-dropzone',
      submitLabel: '답변 공개',
    },
    {
      surface: 'reply',
      tabName: '신고자 답글',
      ariaLabel: '신고자 답글 내용',
      dropzoneTestId: 'reporter-reply-attachment-dropzone',
      submitLabel: '답글 보내기',
    },
    {
      surface: 'internal',
      tabName: '내부 코멘트',
      ariaLabel: '내부 코멘트 내용',
      dropzoneTestId: 'internal-comment-attachment-dropzone',
      submitLabel: '내부 코멘트 추가',
    },
  ] as const)(
    '$surface: aborts running upload on discard, ignores late answer, and keeps parent unsent flag right across orders',
    async ({ tabName, ariaLabel, dropzoneTestId, submitLabel }) => {
      let resolveFirst!: (att: UploadedAttachment) => void;
      let resolveSecond!: (att: UploadedAttachment) => void;
      const uploadSpy = vi
        .spyOn(attachmentsApi, 'uploadAttachment')
        .mockReturnValueOnce(new Promise<UploadedAttachment>((resolve) => { resolveFirst = resolve; }))
        .mockReturnValueOnce(new Promise<UploadedAttachment>((resolve) => { resolveSecond = resolve; }));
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
      const input = screen.getByTestId(`${dropzoneTestId}-input`) as HTMLInputElement;

      // Order 1: upload running -> discard -> late resolve ignored -> new text -> parent dirty true, sent without discarded attachment.
      fireEvent.change(input, { target: { files: [makeFile('discarded.txt')] } });
      await waitFor(() => expect(latestDirty).toBe(true));
      const firstSignal = uploadSpy.mock.calls[0]?.[1]?.signal;
      expect(firstSignal?.aborted).toBe(false);

      act(() => { discardFn?.(); });
      await waitFor(() => expect(latestDirty).toBe(false));
      expect(firstSignal?.aborted).toBe(true);
      expect(screen.queryByTestId(`${dropzoneTestId}-rows`)).toBeNull();

      await act(async () => {
        resolveFirst(makeAttachment('11111111-1111-4111-8111-111111111111', 'discarded.txt'));
        await Promise.resolve();
      });
      expect(latestDirty).toBe(false);
      expect(screen.queryByTestId(`${dropzoneTestId}-rows`)).toBeNull();

      // New text marks parent dirty and sends with empty attachment_ids.
      const editor = screen.getByRole('textbox', { name: ariaLabel });
      fireEvent.change(editor, { target: { value: '새 글' } });
      await waitFor(() => expect(latestDirty).toBe(true));

      fireEvent.click(screen.getByRole('button', { name: submitLabel }));
      await waitFor(() => expect(postCalls()).toHaveLength(1));
      const sentBody = (postCalls()[0]?.[2] as { body: { attachment_ids?: string[] } }).body;
      expect(sentBody.attachment_ids).toEqual([]);

      // Order 2: upload running -> upload done -> parent dirty stays true throughout.
      fireEvent.change(input, { target: { files: [makeFile('kept.txt')] } });
      await waitFor(() => expect(latestDirty).toBe(true));
      await act(async () => {
        resolveSecond(makeAttachment('22222222-2222-4222-8222-222222222222', 'kept.txt'));
        await Promise.resolve();
      });
      expect(latestDirty).toBe(true);
      expect(screen.getByTestId(`${dropzoneTestId}-rows`)).toBeTruthy();
    },
  );

  it('standalone ReporterReplyComposer aborts running upload on route discard and ignores late answer', async () => {
    let resolveUpload!: (att: UploadedAttachment) => void;
    const uploadSpy = vi
      .spyOn(attachmentsApi, 'uploadAttachment')
      .mockReturnValueOnce(new Promise<UploadedAttachment>((resolve) => { resolveUpload = resolve; }));

    const { CaptureGuard, dirtyGuards } = makeGuardCollector();
    const Wrapper = makeQueryWrapper();
    render(
      <Wrapper>
        <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
          <ReporterReplyComposer voc={BASE_VOC} me={ME} />
        </FormSurfaceHost>
      </Wrapper>,
    );

    const input = screen.getByTestId('reporter-reply-attachment-dropzone-input') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeFile('standalone.txt')] } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));
    const signal = uploadSpy.mock.calls[0]?.[1]?.signal;

    act(() => { dirtyGuards()[0]?.onDiscard(); });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(0));
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByTestId('reporter-reply-attachment-dropzone-rows')).toBeNull();

    await act(async () => {
      resolveUpload(makeAttachment('33333333-3333-4333-8333-333333333333', 'standalone.txt'));
      await Promise.resolve();
    });
    expect(dirtyGuards()).toHaveLength(0);
    expect(screen.queryByTestId('reporter-reply-attachment-dropzone-rows')).toBeNull();
  });
});

describe('C5: stale send success does not clear newer text, newer files, or post-discard draft', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(apiClient).mockReset();
  });
  afterEach(() => {
    cleanup();
  });

  const COMPOSERS = [
    {
      name: 'ReporterReplyComposer',
      ariaLabel: '신고자 답글 내용',
      dropzoneTestId: 'reporter-reply-attachment-dropzone',
      submitLabel: '답글 보내기',
      renderComposer: () => <ReporterReplyComposer voc={BASE_VOC} me={ME} />,
    },
    {
      name: 'PublicUpdateComposer',
      ariaLabel: '담당자 답변 내용',
      dropzoneTestId: 'public-update-attachment-dropzone',
      submitLabel: '답변 공개',
      renderComposer: () => <PublicUpdateComposer voc={BASE_VOC} me={ME} />,
    },
    {
      name: 'InternalCommentComposer',
      ariaLabel: '내부 코멘트 내용',
      dropzoneTestId: 'internal-comment-attachment-dropzone',
      submitLabel: '내부 코멘트 추가',
      renderComposer: () => <InternalCommentComposer voc={BASE_VOC} me={ME} />,
    },
  ] as const;

  it.each(COMPOSERS)(
    '$name: keeps text typed while send is in flight and keeps the guard on',
    async ({ ariaLabel, submitLabel, renderComposer }) => {
      let resolveSend!: () => void;
      const apiSpy = vi.mocked(apiClient).mockImplementation((method) => {
        if (method !== 'POST') {
          return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
        }
        return new Promise((resolve) => {
          resolveSend = () =>
            resolve({ data: { voc: BASE_VOC }, status: 201, headers: new Headers() } as never);
        });
      });
      const postCalls = () => apiSpy.mock.calls.filter((call) => call[0] === 'POST');

      const { CaptureGuard, dirtyGuards } = makeGuardCollector();
      const Wrapper = makeQueryWrapper();
      render(
        <Wrapper>
          <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
            {renderComposer()}
          </FormSurfaceHost>
        </Wrapper>,
      );

      const editor = screen.getByRole('textbox', { name: ariaLabel });
      fireEvent.change(editor, { target: { value: '첫 번째 초안' } });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

      fireEvent.click(screen.getByRole('button', { name: submitLabel }));
      await waitFor(() => expect(postCalls()).toHaveLength(1));
      // Type new text B while send A is still in flight.
      fireEvent.change(editor, { target: { value: '전송 중 추가한 새 글' } });

      await act(async () => {
        resolveSend();
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(editor).toHaveValue('전송 중 추가한 새 글');
      expect(dirtyGuards()).toHaveLength(1);
    },
  );

  it.each(COMPOSERS)(
    '$name: keeps files added while send is in flight and keeps the guard on',
    async ({ ariaLabel, dropzoneTestId, submitLabel, renderComposer }) => {
      let resolveSend!: () => void;
      const apiSpy = vi.mocked(apiClient).mockImplementation((method) => {
        if (method !== 'POST') {
          return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
        }
        return new Promise((resolve) => {
          resolveSend = () =>
            resolve({ data: { voc: BASE_VOC }, status: 201, headers: new Headers() } as never);
        });
      });
      const postCalls = () => apiSpy.mock.calls.filter((call) => call[0] === 'POST');
      vi.spyOn(attachmentsApi, 'uploadAttachment').mockResolvedValue(
        makeAttachment('44444444-4444-4444-8444-444444444444', 'added-in-flight.txt'),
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

      const editor = screen.getByRole('textbox', { name: ariaLabel });
      fireEvent.change(editor, { target: { value: '첨부 없는 첫 초안' } });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

      fireEvent.click(screen.getByRole('button', { name: submitLabel }));
      await waitFor(() => expect(postCalls()).toHaveLength(1));

      // Add a file while send A is in flight and let its upload complete before send A settles.
      const input = screen.getByTestId(`${dropzoneTestId}-input`) as HTMLInputElement;
      fireEvent.change(input, { target: { files: [makeFile('added-in-flight.txt')] } });
      await waitFor(() => expect(screen.getByTestId(`${dropzoneTestId}-rows`)).toBeTruthy());

      await act(async () => {
        resolveSend();
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(screen.getByTestId(`${dropzoneTestId}-rows`)).toBeTruthy();
      expect(dirtyGuards()).toHaveLength(1);
    },
  );

  it.each(COMPOSERS)(
    '$name: keeps text written after a discard while send is in flight and keeps the guard on',
    async ({ ariaLabel, submitLabel, renderComposer }) => {
      let resolveSend!: () => void;
      const apiSpy = vi.mocked(apiClient).mockImplementation((method) => {
        if (method !== 'POST') {
          return Promise.resolve({ data: { items: [] }, status: 200, headers: new Headers() } as never);
        }
        return new Promise((resolve) => {
          resolveSend = () =>
            resolve({ data: { voc: BASE_VOC }, status: 201, headers: new Headers() } as never);
        });
      });
      const postCalls = () => apiSpy.mock.calls.filter((call) => call[0] === 'POST');

      const { CaptureGuard, dirtyGuards } = makeGuardCollector();
      const Wrapper = makeQueryWrapper();
      render(
        <Wrapper>
          <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
            {renderComposer()}
          </FormSurfaceHost>
        </Wrapper>,
      );

      const editor = screen.getByRole('textbox', { name: ariaLabel });
      fireEvent.change(editor, { target: { value: '버릴 첫 초안' } });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

      fireEvent.click(screen.getByRole('button', { name: submitLabel }));
      await waitFor(() => expect(postCalls()).toHaveLength(1));
      // Discard while send A is in flight, then write new draft B.
      act(() => { dirtyGuards()[0]?.onDiscard(); });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(0));

      fireEvent.change(editor, { target: { value: '버린 뒤 새로 쓴 글' } });
      await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

      await act(async () => {
        resolveSend();
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(editor).toHaveValue('버린 뒤 새로 쓴 글');
      expect(dirtyGuards()).toHaveLength(1);
    },
  );
});
