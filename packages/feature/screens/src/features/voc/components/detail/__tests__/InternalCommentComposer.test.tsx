// InternalCommentComposer.test.tsx — TDD RED
// Tests:
//   1. success POST shape: body_rich_content + mentions[] submitted on Add click
//   2. mentions[] deduplication: duplicate actor nodes appear only once in submitted mentions
//   3. Preview button is DOM-disabled (not hidden) per D-5.4
//
// C5.4 of slice3 #21.
// Prototype ref: docs/design/history/feedbackops-prototype/screen-voc.jsx:415-468 (internal variant)

import { ApiError } from '../../../../../lib/api';
import { workspaceActorsQueryKey } from '../../../../../lib/cross-system/useWorkspaceActors';
import { useEditorTimerCleanup, useJsdomRangeGeometry } from '../../../../../test/realEditor';
import type { TipTapEditor } from '../../../../../ui/index';
import type { RichEditorProps } from '@ap/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Module mocks ─────────────────────────────────────────────────────────────

const mockMutate = vi.fn();
const mockMutationOnError = vi.fn();
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const useRealRichEditor = vi.hoisted(() => vi.fn(() => false));
vi.mock('../../../hooks/useVocInternalCommentMutation', () => ({
  useVocInternalCommentMutation: vi.fn(
    (options: {
      onError: (error: {
        code: string;
        message: string;
        envelope: { code: string; message: string };
      }) => void;
    }) => {
      mockMutationOnError.mockImplementation(options.onError);
      return { mutate: mockMutate, isPending: false, isError: false, error: null };
    },
  ),
}));
vi.mock('sonner', () => ({
  Toaster: () => null,
  toast,
}));

// Mock RichEditor — exposes a callback to simulate doc changes with mention nodes.
let capturedOnChange: ((doc: import('@ap/ui').TipTapDoc) => void) | undefined;

vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichEditor: (props: RichEditorProps) => {
      if (useRealRichEditor()) return React.createElement(actual.RichEditor, props);
      capturedOnChange = props.onChange;
      return React.createElement('div', {
        'data-testid': 'rich-editor',
        role: 'textbox',
      });
    },
  };
});

import type { MeResponse } from '../../../../../lib/auth/useMe';
import { type VocDetailEnvelope, internalCommentRequestSchema } from '@ap/feature-shared';
import { InternalCommentComposer } from '../InternalCommentComposer';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const REPORTER_ID = '00000000-0000-0000-0000-000000000001';
const ADMIN_ID = '00000000-0000-0000-0000-000000000002';

const BASE_VOC: VocDetailEnvelope = {
  id: 'voc-uuid-1111',
  display_id: 'VOC-0001',
  title: '테스트 VOC 제목',
  primary_managed_system_id: 'ms-uuid-1111',
  analytics_area_id: null,
  reporter_id: REPORTER_ID,
  owner_user_id: ADMIN_ID,
  owner_team_id: null,
  severity: 'high',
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

const ME_ADMIN: MeResponse = {
  actor: {
    id: ADMIN_ID,
    external_id: 'admin-1',
    email: 'admin@platform.local',
    display_name: '관리자',
    role_level: 'admin',
  },
  workspace_id: 'ws-1111',
};

function makeWrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: qc }, children);
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('<InternalCommentComposer>', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedOnChange = undefined;
  });

  it('AC-A1e submits a body that passes the canonical internal-comment schema', async () => {
    render(<InternalCommentComposer voc={BASE_VOC} me={ME_ADMIN} />, { wrapper: makeWrapper() });

    // Simulate typing content with a mention node.
    const docWithMention: import('@ap/ui').TipTapDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Hello ' },
            { type: 'mention', attrs: { actor_id: REPORTER_ID } },
          ],
        },
      ],
    };
    act(() => {
      capturedOnChange?.(docWithMention);
    });

    const addBtn = screen.getByRole('button', { name: /내부 코멘트 추가/ });
    fireEvent.click(addBtn);

    await waitFor(() => expect(mockMutate).toHaveBeenCalledTimes(1));
    const callArg = (mockMutate.mock.calls[0] as unknown[])[0] as {
      body: Record<string, unknown>;
    };
    expect(callArg.body).toEqual({
      body_rich_content: docWithMention,
      mentions: [REPORTER_ID],
      attachment_ids: [],
    });
    expect(internalCommentRequestSchema.safeParse(callArg.body).success).toBe(true);
  });

  it('deduplicates duplicate mention nodes in the submitted mentions array', () => {
    render(<InternalCommentComposer voc={BASE_VOC} me={ME_ADMIN} />, { wrapper: makeWrapper() });

    // Simulate doc with two mentions of the same actor.
    const docWithDuplicateMentions: import('@ap/ui').TipTapDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'mention', attrs: { actor_id: 'actor-uuid-1' } },
            { type: 'text', text: ' and ' },
            { type: 'mention', attrs: { actor_id: 'actor-uuid-1' } }, // duplicate
            { type: 'mention', attrs: { actor_id: 'actor-uuid-2' } },
          ],
        },
      ],
    };
    act(() => {
      capturedOnChange?.(docWithDuplicateMentions);
    });

    const addBtn = screen.getByRole('button', { name: /내부 코멘트 추가/ });
    fireEvent.click(addBtn);

    expect(mockMutate).toHaveBeenCalledTimes(1);
    const callArg = (mockMutate.mock.calls[0] as unknown[])[0] as {
      body: { mentions: string[] };
    };
    const mentions: string[] = callArg.body.mentions;
    // Should be deduped: actor-uuid-1 only once
    expect(mentions.filter((m) => m === 'actor-uuid-1')).toHaveLength(1);
    expect(mentions).toContain('actor-uuid-2');
  });

  it('Preview button is DOM-disabled (not hidden) per D-5.4', () => {
    render(<InternalCommentComposer voc={BASE_VOC} me={ME_ADMIN} />, { wrapper: makeWrapper() });

    const previewBtn = screen.getByRole('button', { name: /미리보기/ });
    expect(previewBtn).toBeInTheDocument();
    expect(previewBtn).toBeDisabled();
  });

  it('disables Add note for a whitespace-only draft without calling the mutation', () => {
    render(
      <InternalCommentComposer
        voc={BASE_VOC}
        me={ME_ADMIN}
        draftDoc={{
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '   ' }] }],
        }}
      />,
      { wrapper: makeWrapper() },
    );

    expect(screen.getByTestId('internal-comment-composer')).toBeInTheDocument();
    const add = screen.getByRole('button', { name: /내부 코멘트 추가/ });
    expect(add).toBeDisabled();
    fireEvent.click(add);
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it('enables Add note for a text draft', () => {
    render(
      <InternalCommentComposer
        voc={BASE_VOC}
        me={ME_ADMIN}
        draftDoc={{
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'note' }] }],
        }}
      />,
      { wrapper: makeWrapper() },
    );

    expect(screen.getByTestId('internal-comment-composer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /내부 코멘트 추가/ })).not.toBeDisabled();
  });

  it('toasts the mapped Korean message when an internal comment fails', () => {
    render(<InternalCommentComposer voc={BASE_VOC} me={ME_ADMIN} />, { wrapper: makeWrapper() });

    act(() => {
      mockMutationOnError(
        new ApiError(422, { code: 'validation.failed', message: 'raw server message' }),
      );
    });

    expect(toast.error).toHaveBeenCalledWith('입력값이 올바르지 않습니다.');
    expect(toast.error).not.toHaveBeenCalledWith('validation.failed: raw server message');
  });
});

describe('<InternalCommentComposer> mention caret (real editor)', () => {
  useJsdomRangeGeometry();
  useEditorTimerCleanup();

  async function openMentionAtCaret() {
    const user = userEvent.setup();
    const client = new QueryClient();
    client.setQueryData(workspaceActorsQueryKey, {
      actors: [{ id: REPORTER_ID, display_name: '홍길동' }],
    });
    render(
      <QueryClientProvider client={client}>
        <InternalCommentComposer voc={BASE_VOC} me={ME_ADMIN} />
        <button type="button">Outside control</button>
      </QueryClientProvider>,
    );
    const editable = (await screen.findByRole('textbox', { name: '내부 코멘트 내용' })) as HTMLElement & {
      editor: TipTapEditor;
    };
    const { editor } = editable;
    act(() => {
      editor.commands.setContent('내부 코멘트');
      editor.commands.setTextSelection(4);
      editor.view.focus();
    });
    await user.click(screen.getByText('멘션', { selector: 'span' }));
    return { editor, user };
  }

  it('Enter inserts the cached actor at the retained caret and focuses the editor', async () => {
    await useRealRichEditor.withImplementation(() => true, async () => {
      const { editor, user } = await openMentionAtCaret();
      await user.keyboard('{ArrowDown}{Enter}');

      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      await waitFor(() => expect(editor.view.dom).toHaveFocus());
      expect(editor.getJSON().content?.[0]?.content).toEqual([
        { type: 'text', text: '내부 ' },
        { type: 'mention', attrs: { actor_id: REPORTER_ID } },
        { type: 'text', text: '코멘트' },
      ]);
      expect(editor.state.selection.from).toBe(5);
    });
  });

  it.each(['before Escape', 'before close autofocus', 'before the next animation frame'])(
    'Escape leaves a newer focus destination alone (%s)',
    async (phase) => {
      await useRealRichEditor.withImplementation(() => true, async () => {
        const { editor } = await openMentionAtCaret();
        const destination = screen.getByRole('button', { name: 'Outside control' });
        const search = screen.getByRole('textbox', { name: '멤버 검색' });
        const frames: FrameRequestCallback[] = [];
        const animationFrame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback));
        try {
          if (phase === 'before Escape') {
            act(() => {
              destination.focus();
              fireEvent.keyDown(destination, { key: 'Escape' });
            });
          } else {
            fireEvent.keyDown(search, { key: 'Escape' });
          }
          expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
          if (phase === 'before close autofocus') act(() => destination.focus());
          // Radix dispatches close autofocus from a zero-delay timer after unmount.
          await act(async () => {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          });
          act(() => {
            if (phase === 'before the next animation frame') destination.focus();
            for (const callback of frames.splice(0)) callback(performance.now());
          });
          expect(destination).toHaveFocus();
          expect(editor.state.selection.from).toBe(4);
          expect(editor.getText()).toBe('내부 코멘트');
        } finally {
          animationFrame.mockRestore();
        }
      });
    },
  );

  it('Escape cancels the popup and restores the editor caret', async () => {
    await useRealRichEditor.withImplementation(() => true, async () => {
      const user = userEvent.setup();
      const client = new QueryClient();
      client.setQueryData(workspaceActorsQueryKey, {
        actors: [{ id: REPORTER_ID, display_name: '홍길동' }],
      });
      render(
        <QueryClientProvider client={client}>
          <InternalCommentComposer voc={BASE_VOC} me={ME_ADMIN} />
        </QueryClientProvider>,
      );
      const editable = (await screen.findByRole('textbox', { name: '내부 코멘트 내용' })) as HTMLElement & {
        editor: TipTapEditor;
      };
      const { editor } = editable;
      act(() => {
        editor.commands.setContent('내부 코멘트');
        editor.commands.setTextSelection(4);
        editor.view.focus();
      });
      await user.click(screen.getByText('멘션', { selector: 'span' }));
      await user.keyboard('{ArrowDown}{Escape}');

      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      await waitFor(() => expect(editable).toHaveFocus(), { timeout: 1000 });
      expect(editor.state.selection.from).toBe(4);
      expect(editor.getText()).toBe('내부 코멘트');
    });
  });
});
