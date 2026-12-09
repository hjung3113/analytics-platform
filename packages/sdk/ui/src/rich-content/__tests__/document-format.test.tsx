// One `document` format (#3764 WP-5a), SDK side: which capabilities a surface resolves to, what the editor loads for
// it, and that the reader draws the structural nodes on every surface that carries them. The editor chrome of the
// comment surfaces (compact toolbar, no `/` menu or drag handle) is unchanged here; WP-5b changes it.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { getExtensionsForSurface } from '../allowlist-local';
import { RichContentRenderer } from '../RichContentRenderer';
import { RichEditor, type TipTapDoc } from '../RichEditor';

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const table = {
  type: 'table',
  content: [
    { type: 'tableRow', content: [{ type: 'tableHeader', content: [p('장비')] }, { type: 'tableHeader', content: [p('상태')] }] },
    { type: 'tableRow', content: [{ type: 'tableCell', content: [p('EQ-A')] }, { type: 'tableCell', content: [p('정상')] }] },
  ],
};
const code = { type: 'codeBlock', attrs: { language: 'kotlin' }, content: [{ type: 'text', text: 'val x = 1' }] };
const structural: TipTapDoc = { type: 'doc', content: [
  { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '개요' }] },
  { type: 'blockquote', content: [p('인용')] },
  { type: 'horizontalRule' },
  { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p('확인')] }] },
  table,
  code,
  { type: 'paragraph', content: [{ type: 'text', text: '표시', marks: [{ type: 'underline' }, { type: 'strike' }, { type: 'highlight', attrs: { color: 'warning' } }] }] },
] };

const STRUCTURAL = ['heading', 'blockquote', 'horizontalRule', 'codeBlock', 'taskList', 'table', 'details', 'tableOfContents', 'underline', 'strike', 'highlight', 'color'] as const;

describe('capabilities by surface', () => {
  it.each(['comment', 'internal-comment'] as const)('%s resolves to the structural document capabilities', (surface) => {
    expect(getExtensionsForSurface(surface)).toEqual(expect.arrayContaining([...STRUCTURAL]));
  });

  it('comment has no provider capability; internal-comment keeps mention and attachmentRef', () => {
    expect(getExtensionsForSurface('comment')).not.toContain('mention');
    expect(getExtensionsForSurface('comment')).not.toContain('attachmentRef');
    expect(getExtensionsForSurface('comment')).not.toContain('image');
    expect(getExtensionsForSurface('internal-comment')).toEqual(expect.arrayContaining(['mention', 'attachmentRef']));
  });

  it.each(['public-update', 'reporter-reply'] as const)('%s adds tables and code blocks, not mentions', (surface) => {
    expect(getExtensionsForSurface(surface)).toEqual(expect.arrayContaining(['table', 'codeBlock']));
    expect(getExtensionsForSurface(surface)).not.toContain('mention');
    expect(getExtensionsForSurface(surface)).not.toContain('heading');
  });
});

describe('reader', () => {
  it.each(['comment', 'internal-comment'] as const)('draws the structural set of a stored %s', (surface) => {
    const { container } = render(<RichContentRenderer doc={structural} surface={surface} mode="internal" />);
    expect(container.querySelector('h2')).toHaveTextContent('개요');
    expect(container.querySelector('blockquote')).toHaveTextContent('인용');
    expect(container.querySelector('hr')).not.toBeNull();
    expect(container.querySelector('input[type="checkbox"]')).toBeChecked();
    expect(container.querySelectorAll('table th')).toHaveLength(2);
    expect(container.querySelector('table td')).toHaveTextContent('EQ-A');
    expect(container.querySelector('table')?.parentElement).toHaveAttribute('data-rich-table-scroll');
    expect(container.querySelector('pre code')).toHaveTextContent('val x = 1');
    expect(container.querySelector('u s mark, u mark, s mark, mark')).toHaveTextContent('표시');
    expect(container.firstElementChild).toHaveAttribute('data-rich-extended');
  });

  // The structural blocks are styled on every surface that carries them, but the document typography (text size,
  // line height, paragraph margins) stays with the surface that always had it, so existing comments do not change.
  it('keeps the document typography on the VOC description only', () => {
    const doc: TipTapDoc = { type: 'doc', content: [p('본문')] };
    const voc = render(<RichContentRenderer doc={doc} surface="voc-description" mode="internal" />).container;
    const comment = render(<RichContentRenderer doc={doc} surface="comment" mode="internal" />).container;
    expect(voc.firstElementChild).toHaveAttribute('data-rich-typography');
    expect(comment.firstElementChild).toHaveAttribute('data-rich-extended');
    expect(comment.firstElementChild).not.toHaveAttribute('data-rich-typography');
  });

  it.each(['public-update', 'reporter-reply'] as const)('draws a table and a code block on the external surface %s', (surface) => {
    const { container } = render(<RichContentRenderer doc={{ type: 'doc', content: [table, code] }} surface={surface} mode="reporter_visible" />);
    expect(container.querySelectorAll('table tr')).toHaveLength(2);
    expect(container.querySelector('table td')).toHaveTextContent('EQ-A');
    expect(container.querySelector('pre code')).toHaveTextContent('val x = 1');
  });

  // The language is stored as a free string (<=32 characters) and was written into the class attribute as is.
  it.each(['comment', 'public-update'] as const)('draws no injected class from a code-block language on %s', (surface) => {
    const hostile = { type: 'codeBlock', attrs: { language: 'x fixed inset-0' }, content: [{ type: 'text', text: 'a' }] };
    const { container } = render(<RichContentRenderer doc={{ type: 'doc', content: [hostile, code] }} surface={surface} mode="internal" />);
    const classes = [...container.querySelectorAll('pre code')].map(node => node.getAttribute('class') ?? '');
    expect(classes.join(' ')).not.toMatch(/fixed|inset-0/);
    expect(classes[1]).toContain('language-kotlin');
  });

  it('still drops, on a comment, what the comment surface does not carry', () => {
    const hostile: TipTapDoc = { type: 'doc', content: [p('본문'), { type: 'mention', attrs: { actor_id: '22222222-2222-4222-8222-222222222222' } }, { type: 'image', attrs: { id: '00000000-0000-4000-8000-000000000001' } }] };
    const { container } = render(<RichContentRenderer doc={hostile} surface="comment" mode="internal" />);
    expect(container.querySelector('[data-type="mention"], img')).toBeNull();
    expect(container).toHaveTextContent('본문');
  });
});

describe('editor on the comment surfaces', () => {
  async function editorFor(surface: 'comment' | 'internal-comment' | 'voc-description') {
    let live: Editor | null = null;
    render(<RichEditor surface={surface} toolbar={(editor) => { live = editor; return null; }} />);
    await waitFor(() => expect(live).not.toBeNull());
    return live as unknown as Editor;
  }

  it.each(['comment', 'internal-comment'] as const)('%s loads the structural extensions and accepts a stored table', async (surface) => {
    const editor = await editorFor(surface);
    const names = new Set(editor.extensionManager.extensions.map((extension) => extension.name));
    for (const name of ['heading', 'blockquote', 'horizontalRule', 'codeBlock', 'taskList', 'taskItem', 'table', 'tableRow', 'tableHeader', 'tableCell', 'details', 'underline', 'strike', 'highlight', 'textStyle']) {
      expect(names.has(name), name).toBe(true);
    }
    expect(names.has('image')).toBe(false);
    editor.commands.setContent(structural);
    expect(editor.getJSON().content?.map((node) => node.type)).toEqual(['heading', 'blockquote', 'horizontalRule', 'taskList', 'table', 'codeBlock', 'paragraph']);
  });

  // The stored language is a free string; the editor must not turn it into arbitrary class names either.
  it.each(['comment', 'voc-description'] as const)('%s editor draws no injected class from a code-block language', async (surface) => {
    const editor = await editorFor(surface);
    editor.commands.setContent({ type: 'doc', content: [
      { type: 'codeBlock', attrs: { language: 'x fixed inset-0' }, content: [{ type: 'text', text: 'a' }] },
      code,
    ] });
    const classes = [...editor.view.dom.querySelectorAll('pre code')].map(node => node.getAttribute('class') ?? '');
    expect(classes.join(' ')).not.toMatch(/fixed|inset-0/);
    expect(classes[1]).toContain('language-kotlin');
  });

  it('comment loads neither the mention nor the attachment extension', async () => {
    const names = new Set((await editorFor('comment')).extensionManager.extensions.map((extension) => extension.name));
    expect(names.has('mention')).toBe(false);
    expect(names.has('attachmentRef')).toBe(false);
  });

  it.each([
    ['comment', ['굵게', '기울임', '링크', '글머리 목록', '번호 목록']],
    ['internal-comment', ['굵게', '기울임', '링크', '글머리 목록', '번호 목록']],
  ] as const)('%s keeps its compact default toolbar and gains no drag handle', async (surface, labels) => {
    render(<RichEditor surface={surface} />);
    const toolbar = await screen.findByRole('toolbar', { name: '본문 서식' });
    expect(within(toolbar).getAllByRole('button').map((button) => button.getAttribute('aria-label')).sort()).toEqual([...labels].sort());
    expect(screen.queryByRole('button', { name: '블록 끌어 옮기기' })).toBeNull();
  });

  const slashRegistered = (editor: Editor) => editor.state.plugins.some(plugin => (plugin as unknown as { key: string }).key.startsWith('richContentSlash'));

  it.each(['comment', 'internal-comment'] as const)('%s registers no `/` block menu while voc-description does', async (surface) => {
    const editor = await editorFor(surface);
    // The block menu registers in an effect after the editor is ready: give it time to appear before saying it did not.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    act(() => { editor.commands.focus(); editor.commands.insertContent('/'); });
    expect(slashRegistered(editor)).toBe(false);
    expect(screen.queryByRole('listbox', { name: '블록 추가' })).toBeNull();
    cleanup();
    const control = await editorFor('voc-description');
    await waitFor(() => expect(slashRegistered(control)).toBe(true));
    act(() => { control.commands.focus(); control.commands.insertContent('/'); });
    expect(await screen.findByRole('listbox', { name: '블록 추가' })).toBeInTheDocument();
  });
});
