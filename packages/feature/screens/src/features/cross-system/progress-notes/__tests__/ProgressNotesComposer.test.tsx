// ProgressNotesComposer on a real TipTap editor (#1182 Do 7): a rejected submit keeps the note
// text; a successful one clears it and puts DOM focus back in the editable.

import { workspaceActorsQueryKey } from '../../../../lib/cross-system/useWorkspaceActors';
import { useEditorTimerCleanup, useJsdomRangeGeometry } from '../../../../test/realEditor';
import type { TipTapEditor } from '../../../../ui/index';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

vi.mock('../../../../lib/api/findings-comments', () => ({
  listFindingComments: vi.fn(),
  createFindingComment: vi.fn(),
}));

import { createFindingComment } from '../../../../lib/api/findings-comments';
import * as idempotency from '../../../../lib/api/idempotency';
import { ProgressNotesComposer } from '../ProgressNotesComposer';

const NOTE = {
  id: 'c1',
  finding_id: 'f1',
  actor_id: 'a1',
  kind: 'note' as const,
  from_status: null,
  to_status: null,
  body_rich_content: { type: 'doc', content: [{ type: 'paragraph' }] },
  created_at: '2026-09-01T10:00:00Z',
};

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

describe('<ProgressNotesComposer> submit outcomes (real editor)', () => {
  useJsdomRangeGeometry();
  useEditorTimerCleanup();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function mountWithNote(actors?: { id: string; display_name: string }[]): Promise<TipTapEditor> {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    if (actors) client.setQueryData(workspaceActorsQueryKey, { actors });
    render(
      <QueryClientProvider client={client}>
        <ProgressNotesComposer resource={{ kind: 'finding', id: 'finding-1' }} />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getByTestId('progress-notes-composer').querySelector('.ProseMirror'),
      ).not.toBeNull(),
    );
    const dom = screen
      .getByTestId('progress-notes-composer')
      .querySelector('.ProseMirror') as HTMLElement & { editor: TipTapEditor };
    act(() => {
      dom.editor.commands.setContent('진행 메모');
    });
    return dom.editor;
  }

  it('names the editor textbox with its label', async () => {
    await mountWithNote();
    expect(await screen.findByRole('textbox', { name: '진행 메모 내용' })).toBeInTheDocument();
  });

  it('a rejected submit keeps the note text', async () => {
    vi.mocked(createFindingComment).mockRejectedValue(new Error('서버 오류'));
    const editor = await mountWithNote();

    fireEvent.click(screen.getByRole('button', { name: '메모 추가' }));
    await waitFor(() => expect(createFindingComment).toHaveBeenCalledTimes(1));
    await act(async () => {
      await nextFrame();
    });

    expect(editor.getText()).toBe('진행 메모');
  });

  it('does not mint an idempotency key on submit', async () => {
    vi.mocked(createFindingComment).mockResolvedValue({ comment: NOTE });
    const mintSpy = vi.spyOn(idempotency, 'mintIdempotencyKey');
    await mountWithNote();

    fireEvent.click(screen.getByRole('button', { name: '메모 추가' }));
    await waitFor(() => expect(createFindingComment).toHaveBeenCalledTimes(1));

    expect(mintSpy).not.toHaveBeenCalled();
    mintSpy.mockRestore();
  });

  it('a successful submit clears the note and focuses the editor', async () => {
    vi.mocked(createFindingComment).mockResolvedValue({ comment: NOTE });
    const editor = await mountWithNote();
    const submit = screen.getByRole('button', { name: '메모 추가' });
    act(() => submit.focus());

    fireEvent.click(submit);

    await waitFor(() => expect(editor.getText()).toBe(''));
    await act(async () => {
      await nextFrame();
    });
    await waitFor(() => expect(editor.view.dom).toHaveFocus());
  });

  const actor = { id: '00000000-0000-0000-0000-000000000042', display_name: '홍길동' };

  it.each(['Enter', 'pointer'])('%s inserts the active actor at the caret and restores editor focus', async (action) => {
    const user = userEvent.setup();
    const editor = await mountWithNote([actor]);
    act(() => {
      editor.commands.setTextSelection(4);
      editor.view.focus();
    });
    await user.click(screen.getByRole('button', { name: '@멘션' }));
    if (action === 'Enter') await user.keyboard('{ArrowDown}{Enter}');
    else await user.click(screen.getByRole('option', { name: '홍길동' }));

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await waitFor(() => expect(editor.view.dom).toHaveFocus(), { timeout: 1000 });
    expect(editor.getJSON().content?.[0]?.content).toEqual([
      { type: 'text', text: '진행 ' },
      { type: 'mention', attrs: { actor_id: actor.id } },
      { type: 'text', text: '메모' },
    ]);
    expect(editor.state.selection.from).toBe(5);
  });

  it.each(['홍', 'missing'])('Escape cancels the popup and restores the editor caret (query %s)', async (query) => {
    const user = userEvent.setup();
    const editor = await mountWithNote([actor]);
    act(() => {
      editor.commands.setTextSelection(4);
      editor.view.focus();
    });
    const trigger = screen.getByRole('button', { name: '@멘션' });
    await user.click(trigger);
    await user.keyboard(`${query}{Escape}`);

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await waitFor(() => expect(editor.view.dom).toHaveFocus(), { timeout: 1000 });
    expect(editor.state.selection.from).toBe(4);
    expect(editor.getText()).toBe('진행 메모');
    await user.click(trigger);
    expect(screen.getByRole('textbox', { name: '멤버 검색' })).toHaveValue('');
  });


  it.each(['before Escape', 'before close autofocus', 'before the next animation frame'])(
    'Escape leaves a newer focus destination alone (%s)',
    async (phase) => {
      const user = userEvent.setup();
      const editor = await mountWithNote([actor]);
      act(() => {
        editor.commands.setTextSelection(4);
        editor.view.focus();
      });
      await user.click(screen.getByRole('button', { name: '@멘션' }));
      render(<button type="button">Outside control</button>);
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
        expect(editor.getText()).toBe('진행 메모');
      } finally {
        animationFrame.mockRestore();
      }
    },
  );

  it.each(['outside click', 'Tab'])('%s keeps the next control focused after the mention popup closes', async (action) => {
    const user = userEvent.setup();
    const editor = await mountWithNote([actor]);
    act(() => {
      editor.commands.setTextSelection(4);
      editor.view.focus();
    });
    await user.click(screen.getByRole('button', { name: '@멘션' }));
    render(<button type="button">Outside control</button>);
    const destination = screen.getByRole('button', { name: action === 'Tab' ? '메모 추가' : 'Outside control' });
    if (action === 'Tab') await user.tab();
    else await user.click(destination);

    await waitFor(() => expect(destination).toHaveFocus(), { timeout: 1000 });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(editor.state.selection.from).toBe(4);
  });
});
