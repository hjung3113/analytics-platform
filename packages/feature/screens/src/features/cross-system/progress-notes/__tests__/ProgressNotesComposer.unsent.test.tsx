// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FormSurfaceHost, type FormSurfaceGuardProps } from '@ap/ui';

import { useEditorTimerCleanup, useJsdomRangeGeometry } from '../../../../test/realEditor';
import type { TipTapEditor } from '../../../../ui/index';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

vi.mock('../../../../lib/api/findings-comments', () => ({
  listFindingComments: vi.fn(),
  createFindingComment: vi.fn(),
}));

import { createFindingComment } from '../../../../lib/api/findings-comments';
import { ProgressNotesComposer } from '../ProgressNotesComposer';

const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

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

describe('ProgressNotesComposer unsent text (#4801)', () => {
  useJsdomRangeGeometry();
  useEditorTimerCleanup();

  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    cleanup();
  });

  async function mountEditor(): Promise<TipTapEditor> {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <ProgressNotesComposer resource={{ kind: 'finding', id: 'finding-1' }} />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('progress-notes-composer').querySelector('.ProseMirror')).not.toBeNull(),
    );
    const dom = screen
      .getByTestId('progress-notes-composer')
      .querySelector('.ProseMirror') as HTMLElement & { editor: TipTapEditor };
    return dom.editor;
  }

  it('asks on reload when text is typed and does not ask when empty or whitespace-only', async () => {
    const editor = await mountEditor();
    expect(reloadAsks()).toBe(false);

    act(() => { editor.commands.setContent('   '); });
    expect(reloadAsks()).toBe(false);

    act(() => { editor.commands.setContent('진행 상황 메모'); });
    await waitFor(() => expect(reloadAsks()).toBe(true));

    act(() => { editor.commands.clearContent(); });
    await waitFor(() => expect(reloadAsks()).toBe(false));
  });

  it('does not ask after a successful submit', async () => {
    vi.mocked(createFindingComment).mockResolvedValue({ comment: NOTE });
    const editor = await mountEditor();
    act(() => { editor.commands.setContent('보낼 메모'); });
    await waitFor(() => expect(reloadAsks()).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: '메모 추가' }));
    await waitFor(() => expect(editor.getText()).toBe(''));
    expect(reloadAsks()).toBe(false);
  });

  it('keeps text and still asks after a failed submit', async () => {
    vi.mocked(createFindingComment).mockRejectedValue(new Error('서버 오류'));
    const editor = await mountEditor();
    act(() => { editor.commands.setContent('실패 메모'); });
    await waitFor(() => expect(reloadAsks()).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: '메모 추가' }));
    await waitFor(() => expect(createFindingComment).toHaveBeenCalledTimes(1));
    expect(editor.getText()).toBe('실패 메모');
    expect(reloadAsks()).toBe(true);
  });

  it('C5: keeps text typed while a previous send is in flight and keeps reload guard on', async () => {
    let resolveSend!: (value: { comment: typeof NOTE }) => void;
    vi.mocked(createFindingComment).mockImplementation(
      () => new Promise((resolve) => { resolveSend = resolve; }),
    );
    const editor = await mountEditor();
    act(() => { editor.commands.setContent('첫 메모'); });
    await waitFor(() => expect(reloadAsks()).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: '메모 추가' }));
    await waitFor(() => expect(createFindingComment).toHaveBeenCalledTimes(1));
    act(() => { editor.commands.setContent('전송 중 새 메모'); });

    await act(async () => {
      resolveSend({ comment: NOTE });
      await Promise.resolve();
    });

    expect(editor.getText()).toBe('전송 중 새 메모');
    expect(reloadAsks()).toBe(true);
  });

  it('C5: keeps text written after a route discard while a previous send is in flight', async () => {
    let resolveSend!: (value: { comment: typeof NOTE }) => void;
    vi.mocked(createFindingComment).mockImplementation(
      () => new Promise((resolve) => { resolveSend = resolve; }),
    );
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

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
          <ProgressNotesComposer resource={{ kind: 'finding', id: 'finding-1' }} />
        </FormSurfaceHost>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('progress-notes-composer').querySelector('.ProseMirror')).not.toBeNull(),
    );
    const dom = screen
      .getByTestId('progress-notes-composer')
      .querySelector('.ProseMirror') as HTMLElement & { editor: TipTapEditor };
    const editor = dom.editor;

    act(() => { editor.commands.setContent('버릴 첫 메모'); });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: '메모 추가' }));
    await waitFor(() => expect(createFindingComment).toHaveBeenCalledTimes(1));

    act(() => { dirtyGuards()[0]?.onDiscard(); });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(0));

    act(() => { editor.commands.setContent('버린 뒤 새 메모'); });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    await act(async () => {
      resolveSend({ comment: NOTE });
      await Promise.resolve();
    });

    expect(editor.getText()).toBe('버린 뒤 새 메모');
    expect(dirtyGuards()).toHaveLength(1);
  });

  it('C5: still clears editor when an in-flight editor event emits the exact same normalized content', async () => {
    let resolveSend!: (value: { comment: typeof NOTE }) => void;
    vi.mocked(createFindingComment).mockImplementation(
      () => new Promise((resolve) => { resolveSend = resolve; }),
    );
    const editor = await mountEditor();
    act(() => {
      editor.commands.setContent('<p><a href="https://example.com">링크 메모</a></p>');
    });
    await waitFor(() => expect(reloadAsks()).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: '메모 추가' }));
    await waitFor(() => expect(createFindingComment).toHaveBeenCalledTimes(1));

    act(() => {
      editor
        .chain()
        .selectAll()
        .setLink({ href: 'https://example.com', target: '_self' })
        .run();
    });

    await act(async () => {
      resolveSend({ comment: NOTE });
      await Promise.resolve();
    });

    await waitFor(() => expect(editor.getText()).toBe(''));
    expect(reloadAsks()).toBe(false);
  });

  it('C5: keeps identical text written after a route discard while previous send is in flight', async () => {
    let resolveSend!: (value: { comment: typeof NOTE }) => void;
    vi.mocked(createFindingComment).mockImplementation(
      () => new Promise((resolve) => { resolveSend = resolve; }),
    );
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

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
          <ProgressNotesComposer resource={{ kind: 'finding', id: 'finding-1' }} />
        </FormSurfaceHost>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('progress-notes-composer').querySelector('.ProseMirror')).not.toBeNull(),
    );
    const dom = screen
      .getByTestId('progress-notes-composer')
      .querySelector('.ProseMirror') as HTMLElement & { editor: TipTapEditor };
    const editor = dom.editor;

    act(() => { editor.commands.setContent('같은 메모'); });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: '메모 추가' }));
    await waitFor(() => expect(createFindingComment).toHaveBeenCalledTimes(1));

    act(() => { dirtyGuards()[0]?.onDiscard(); });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(0));

    act(() => { editor.commands.setContent('같은 메모'); });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    await act(async () => {
      resolveSend({ comment: NOTE });
      await Promise.resolve();
    });

    expect(editor.getText()).toBe('같은 메모');
    expect(dirtyGuards()).toHaveLength(1);
  });
});
