import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLayoutEffect, useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RichCommentComposer, useCommentFieldErrorText, type RichCommentComposerProps } from '../../index';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderComposer(options: Partial<RichCommentComposerProps> = {}) {
  const onSubmit = vi.fn<RichCommentComposerProps['onSubmit']>().mockResolvedValue('ok');
  return {
    onSubmit,
    ...render(<RichCommentComposer surface="comment" label="Comment" limit={20}
      submitLabel="Send" onSubmit={onSubmit} {...options} />, { wrapper: I18nProvider }),
  };
}

function findEditor() {
  return screen.findByRole('textbox', { name: 'Comment' });
}

function stubSelectionGeometry() {
  const createRange = document.createRange.bind(document);
  // ProseMirror measures the restored selection in a focused editor.
  vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), {
    getClientRects: () => [],
    getBoundingClientRect: () => new DOMRect(),
  }));
}

function paste(editor: HTMLElement, content: Record<string, string>) {
  // Same clipboard seam as the RichEditor extension tests. Keeps the real editor
  // and exercises its public doc updates, including normalization.
  fireEvent.paste(editor, {
    clipboardData: { files: [], items: [], getData: (type: string) => content[type] ?? '' },
  });
}

const submitButton = () => screen.getByRole('button', { name: 'Send' });

function CountingTool() {
  const [count, setCount] = useState(0);
  return <button type="button" onClick={() => setCount(previous => previous + 1)}>Tool count {count}</button>;
}

describe('RichCommentComposer', () => {
  // Exercise the lazy editor before any other test in this file loads it.
  it('mounts caller toolbar controls in the document when the editor first becomes ready', async () => {
    const recordConnection = vi.fn();
    function MeasuringTool() {
      const ref = useRef<HTMLButtonElement>(null);
      useLayoutEffect(() => { recordConnection(ref.current?.isConnected); }, []);
      return <button ref={ref} type="button">Measure tool</button>;
    }

    renderComposer({ toolbar: <><MeasuringTool /><input aria-label="Custom tool" autoFocus /></> });
    await findEditor();

    expect.soft(recordConnection).toHaveBeenCalledExactlyOnceWith(true);
    expect.soft(screen.getByRole('textbox', { name: 'Custom tool' })).toHaveFocus();
  });

  it.each(['ok', { error: 'Try again' }] as const)('keeps keyboard focus through a button send (%j)', async result => {
    stubSelectionGeometry();
    const user = userEvent.setup();
    let finish!: (value: typeof result) => void;
    renderComposer({
      initialDraft: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ready to send' }] }] },
      onSubmit: () => new Promise(resolve => { finish = resolve; }),
    });
    const editor = await findEditor();
    editor.focus();
    await user.tab();
    const send = submitButton();
    expect(send).toHaveFocus();
    await user.click(send);
    expect.soft(send).toBeEnabled();
    expect.soft(send).toHaveAttribute('aria-disabled', 'true');
    expect(send).toHaveFocus();

    await act(async () => { finish(result); });
    if (result === 'ok') {
      const newEditor = await findEditor();
      expect(newEditor).not.toBe(editor);
      expect(newEditor).toHaveFocus();
    } else {
      expect(screen.getByRole('alert')).toHaveTextContent(result.error);
      expect(send).toHaveFocus();
    }
  });

  it('uses the public label for the visible title and editor name', async () => {
    render(<RichCommentComposer surface="comment" label="Write a reply" limit={20}
      submitLabel="Send" onSubmit={async () => 'ok'} />, { wrapper: I18nProvider });
    expect(screen.getByText('Write a reply')).toBeVisible();
    expect(await screen.findByRole('textbox', { name: 'Write a reply' })).toBeVisible();
  });

  it('submits the rich doc once, locks editing while pending and clears on success', async () => {
    const { onSubmit } = renderComposer();
    let finish: (value: 'ok') => void = () => {};
    onSubmit.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    let editor = await findEditor();
    paste(editor, { 'text/html': '<p><strong>첫 댓글</strong></p>' });
    expect(submitButton()).toBeEnabled();
    fireEvent.click(submitButton());

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [{ type: 'text', text: '첫 댓글', marks: [{ type: 'bold' }] }],
      }],
    });
    expect(submitButton()).toHaveAttribute('aria-busy', 'true');
    expect(submitButton()).toBeEnabled();
    expect(submitButton()).toHaveAttribute('aria-disabled', 'true');
    await waitFor(() => expect(editor).toHaveAttribute('contenteditable', 'false'));
    fireEvent.click(submitButton());
    expect(onSubmit).toHaveBeenCalledOnce();

    await act(async () => { finish('ok'); });
    editor = await findEditor();
    expect(editor).not.toHaveTextContent('첫 댓글');
    expect(editor).toHaveAttribute('contenteditable', 'true');
    expect(submitButton()).not.toHaveAttribute('aria-busy');
    expect(screen.getByText('0 / 20')).toBeInTheDocument();
  });

  it('restores the last reported draft on a fresh mount', async () => {
    const onDraftChange = vi.fn<NonNullable<RichCommentComposerProps['onDraftChange']>>();
    const original = renderComposer({ onDraftChange });
    paste(await findEditor(), { 'text/html': '<p><strong>saved draft</strong></p>' });
    const draft = onDraftChange.mock.lastCall?.[0];
    expect(draft).toMatchObject({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'saved draft', marks: [{ type: 'bold' }] }] }],
    });
    original.unmount();

    renderComposer({ initialDraft: draft ?? null });
    expect((await findEditor()).querySelector('strong')).toHaveTextContent('saved draft');
    expect(submitButton()).toBeEnabled();
  });

  it('reports a cleared draft only after a successful send', async () => {
    const onDraftChange = vi.fn<NonNullable<RichCommentComposerProps['onDraftChange']>>();
    const { onSubmit } = renderComposer({ onDraftChange });
    onSubmit.mockResolvedValueOnce({ error: 'Try again' });
    paste(await findEditor(), { 'text/plain': 'retained draft' });
    expect(onDraftChange).toHaveBeenCalledOnce();
    fireEvent.click(submitButton());
    await screen.findByRole('alert');
    expect(onDraftChange).toHaveBeenCalledOnce();

    fireEvent.click(submitButton());
    await waitFor(() => expect(onDraftChange).toHaveBeenLastCalledWith(null));
    expect(onDraftChange).toHaveBeenCalledTimes(2);
  });

  it.each([
    { name: 'supplementary characters', text: '😀'.repeat(4000) },
    { name: 'combining marks', text: `😀${'e\u0301'.repeat(1999)}x` },
  ])('counts $name as code points at the 4,000-character boundary', async ({ text }) => {
    const { onSubmit } = renderComposer({ limit: 4000 });
    const editor = await findEditor();
    paste(editor, { 'text/plain': text });
    expect(screen.getByText('4000 / 4000')).toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
    paste(editor, { 'text/plain': 'x' });
    expect(screen.getByText('4001 / 4000')).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([
    { failure: 'returned error', error: 'Please retry this comment.' },
    { failure: 'rejection', error: '댓글을 등록하지 못했습니다. 다시 시도해 주세요.' },
  ])('keeps the draft and allows retry after $failure', async ({ failure, error }) => {
    const { onSubmit } = renderComposer();
    if (failure === 'returned error') onSubmit.mockResolvedValueOnce({ error });
    else onSubmit.mockRejectedValueOnce(new Error('Private transport detail'));
    let editor = await findEditor();
    paste(editor, { 'text/plain': 'keep me' });

    fireEvent.click(submitButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(error);
    expect(await findEditor()).toBe(editor);
    expect(editor).toHaveTextContent('keep me');
    expect(submitButton()).toBeEnabled();
    fireEvent.click(submitButton());
    await waitFor(() => {
      editor = screen.getByRole('textbox', { name: 'Comment' });
      expect(editor).not.toHaveTextContent('keep me');
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it.each([
    { code: 'required', message: '댓글 내용을 입력해 주세요.' },
    { code: 'too_long', message: '댓글이 글자 수 제한을 넘었습니다.' },
    { code: 'secret_detected', message: '댓글에서 비밀 정보로 보이는 내용을 지워 주세요.' },
    { code: 'unsupported_mark', message: '지원하지 않는 서식 또는 값이 있습니다.' },
    { code: 'constructor', message: '지원하지 않는 서식 또는 값이 있습니다.' },
  ])('words the server field code $code through useCommentFieldErrorText and keeps the draft', async ({ code, message }) => {
    function FieldRefusal() {
      const fieldText = useCommentFieldErrorText();
      return <RichCommentComposer surface="comment" label="Comment" limit={20} submitLabel="Send"
        onSubmit={async () => ({ error: fieldText(code) })} />;
    }
    render(<FieldRefusal />, { wrapper: I18nProvider });
    const editor = await findEditor();
    paste(editor, { 'text/plain': 'keep me' });

    fireEvent.click(submitButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(await findEditor()).toHaveTextContent('keep me');
    expect(submitButton()).toBeEnabled();
  });

  it.each([
    { text: '   ', count: '0 / 5', reason: '댓글 내용을 입력해 주세요.' },
    { text: '<p><em>abc</em></p><p>de</p>', count: '6 / 5', reason: '댓글은 5자까지 입력할 수 있습니다.' },
  ])('refuses a draft counted as $count through click and the shortcut', async ({ text, count, reason }) => {
    const { onSubmit } = renderComposer({ limit: 5 });
    const editor = await findEditor();
    paste(editor, { 'text/html': text });
    expect(screen.getByText(count)).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
    expect(submitButton()).toHaveAccessibleDescription(reason);
    fireEvent.click(submitButton());
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([
    { shortcut: 'Ctrl', modifiers: { ctrlKey: true } },
    { shortcut: 'Cmd', modifiers: { metaKey: true } },
  ])('submits at the limit with $shortcut+Enter', async ({ modifiers }) => {
    const { onSubmit } = renderComposer({ limit: 5 });
    let editor = await findEditor();
    paste(editor, { 'text/plain': 'abcde' });
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, { key: 'Enter', ...modifiers });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    await waitFor(() => {
      editor = screen.getByRole('textbox', { name: 'Comment' });
      expect(editor).not.toHaveTextContent('abcde');
    });
  });

  it.each([
    { phase: 'composition event', start: true, end: false, isComposing: false },
    { phase: 'native composing flag', start: false, end: false, isComposing: true },
    { phase: 'Safari composition-end Enter', start: true, end: true, isComposing: false },
  ])('guards the submit shortcut during $phase', async ({ start, end, isComposing }) => {
    const { onSubmit } = renderComposer();
    const editor = await findEditor();
    paste(editor, { 'text/plain': '한글' });
    expect(submitButton()).toBeEnabled();
    if (start) fireEvent.compositionStart(editor);
    if (end) fireEvent.compositionEnd(editor);
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true, isComposing });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(editor).toHaveTextContent('한글');
  });

  it('puts the counter and submit button in one row and renders both extension slots', async () => {
    renderComposer({
      toolbar: <button type="button">Custom tool</button>,
      references: <a href="#source">Reference</a>,
    });
    await findEditor();
    const counter = screen.getByText('0 / 20');
    expect(submitButton().parentElement).toBe(counter.parentElement);
    const toolbar = screen.getByRole('group', { name: '댓글 서식' });
    for (const name of ['굵게', '기울임', '인라인 코드', '글머리 목록', '링크', 'Custom tool']) {
      expect(within(toolbar).getByRole('button', { name })).toBeEnabled();
    }
    expect(screen.getByRole('link', { name: 'Reference' })).toBeInTheDocument();
  });

  // #3764 WP-5a: the comment surface carries the structural document set; the composer keeps its own compact toolbar.
  it('keeps its own toolbar buttons and gains no block chrome while the comment surface carries tables', async () => {
    const table = {
      type: 'table',
      content: [{ type: 'tableRow', content: [
        { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '장비' }] }] },
        { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '상태' }] }] },
      ] }],
    };
    const { onSubmit } = renderComposer({ limit: 100, initialDraft: { type: 'doc', content: [table] } });
    const editor = await findEditor();
    expect(editor.querySelector('table th')).toHaveTextContent('장비');
    const toolbar = screen.getByRole('group', { name: '댓글 서식' });
    expect(within(toolbar).getAllByRole('button').map(button => button.getAttribute('aria-label')).sort())
      .toEqual(['굵게', '글머리 목록', '기울임', '링크', '인라인 코드'].sort());
    expect(screen.queryByRole('button', { name: '블록 끌어 옮기기' })).not.toBeInTheDocument();
    fireEvent.click(submitButton());
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ type: 'doc', content: [expect.objectContaining({ type: 'table' })] });
  });

  it('opens no `/` block menu while the comment surface carries the structural set', async () => {
    stubSelectionGeometry();
    // jsdom has no hit testing; ProseMirror asks for it when the click of `type` focuses the editor.
    Object.defineProperty(document, 'elementFromPoint', { value: () => null, configurable: true, writable: true });
    try {
      renderComposer();
      const editor = await findEditor();
      // The block menu registers in an effect after the editor is ready: give it time to appear before saying it did not.
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
      await userEvent.type(editor, '/');
      expect(editor).toHaveTextContent('/');
      expect(screen.queryByRole('listbox', { name: '블록 추가' })).not.toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(document, 'elementFromPoint');
    }
  });

  it('reports a refused link URL and submits the comment without a link', async () => {
    vi.spyOn(window, 'prompt').mockReturnValue('javascript:alert(1)');
    const { onSubmit } = renderComposer();
    let editor = await findEditor();
    paste(editor, { 'text/plain': 'reference' });

    fireEvent.click(screen.getByRole('button', { name: '링크' }));
    expect(screen.getByRole('alert')).toHaveTextContent('링크 주소를 확인해 주세요.');
    fireEvent.click(submitButton());
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'reference' }] }],
    });
    await waitFor(() => {
      editor = screen.getByRole('textbox', { name: 'Comment' });
      expect(editor).not.toHaveTextContent('reference');
    });
  });

  it('disables the editor and submit button with the caller’s reason', async () => {
    renderComposer({ disabled: true, disabledReason: 'Read-only access' });
    const editor = await findEditor();
    expect(editor).toHaveAttribute('contenteditable', 'false');
    expect(submitButton()).toBeDisabled();
    expect(submitButton()).toHaveAccessibleDescription('Read-only access');
    expect(screen.getByRole('button', { name: '굵게' })).toBeDisabled();
  });

  it('starts a blank undo history and keeps keyboard focus after sending', async () => {
    const { onSubmit } = renderComposer();
    let finish: (value: 'ok') => void = () => {};
    onSubmit.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const editor = await findEditor();
    const now = vi.spyOn(Date, 'now');
    paste(editor, { 'text/plain': 'sent comment' });
    editor.focus();
    now.mockReturnValue(Date.now() + 1_000); // The successful clear falls outside ProseMirror's original undo group.
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledOnce();
    await act(async () => { finish('ok'); });

    const nextEditor = await findEditor();
    expect(nextEditor).toHaveFocus();
    expect(nextEditor.textContent).toBe('');
    stubSelectionGeometry();
    fireEvent.keyDown(nextEditor, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(nextEditor.textContent).toBe('');
    expect(submitButton()).toBeDisabled();
    expect(submitButton()).toHaveAccessibleDescription('댓글 내용을 입력해 주세요.');
    fireEvent.keyDown(nextEditor, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('keeps the caller toolbar state while resetting the sent draft and link warning', async () => {
    vi.spyOn(window, 'prompt').mockReturnValue('javascript:alert(1)');
    const { onSubmit } = renderComposer({ toolbar: <CountingTool /> });
    let finish: (value: 'ok') => void = () => {};
    onSubmit.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const editor = await findEditor();
    const tool = screen.getByRole('button', { name: 'Tool count 0' });
    fireEvent.click(tool);
    expect(tool).toHaveTextContent('Tool count 1');

    const now = vi.spyOn(Date, 'now');
    paste(editor, { 'text/plain': 'sent comment' });
    fireEvent.click(screen.getByRole('button', { name: '링크' }));
    expect(screen.getByRole('alert')).toHaveTextContent('링크 주소를 확인해 주세요.');
    now.mockReturnValue(Date.now() + 1_000);
    fireEvent.click(submitButton());
    expect(onSubmit).toHaveBeenCalledOnce();
    await act(async () => { finish('ok'); });

    const nextEditor = await findEditor();
    expect(nextEditor.textContent).toBe('');
    stubSelectionGeometry();
    fireEvent.keyDown(nextEditor, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(nextEditor.textContent).toBe('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tool count 1' })).toBe(tool);
  });

  it('clears the link address warning when the draft is sent', async () => {
    vi.spyOn(window, 'prompt').mockReturnValue('javascript:alert(1)');
    const { onSubmit } = renderComposer();
    paste(await findEditor(), { 'text/plain': 'reference' });
    fireEvent.click(screen.getByRole('button', { name: '링크' }));
    expect(screen.getByRole('alert')).toHaveTextContent('링크 주소를 확인해 주세요.');

    fireEvent.click(submitButton());
    expect(onSubmit).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});
