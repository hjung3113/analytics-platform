import { act, fireEvent, render, within } from '@testing-library/react';
import { Editor, Node, type JSONContent } from '@tiptap/core';
import { EditorContent } from '@tiptap/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EditorContextBars } from '../EditorContextBars';
import { buildExtensionsForSurface } from '../editor-extensions';
import type { RichEditorSurface, TipTapDoc } from '../RichEditor';
import { RichContentRenderer } from '../RichContentRenderer';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const text = (value: string): JSONContent => ({ type: 'text', text: value });
const p = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });
const attachment = (id: string, name: string): JSONContent => ({ type: 'attachmentRef', attrs: { id, name } });
const attachments = [{ id: first, name: 'schedule.tsv' }, { id: second, name: 'notes.pdf' }];
const resolveMentionLabel = (id: string) => id === first ? 'Ari' : null;
const resolveAttachmentUrl = (id: string) => id === second ? '/test-image.png' : null;
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const writeText = vi.fn(async (_value: string) => {});

beforeEach(() => {
  writeText.mockClear();
  vi.stubGlobal('isSecureContext', true);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  vi.unstubAllGlobals();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

function tableDoc(cells: JSONContent[][]): TipTapDoc {
  return {
    type: 'doc', content: [{
      type: 'table', content: [{
        type: 'tableRow', content: cells.map(content => ({ type: 'tableCell', content })),
      }],
    }],
  } as TipTapDoc;
}

function copySelection(element: HTMLElement) {
  const data: Record<string, string> = {};
  fireEvent.copy(element, { clipboardData: {
    clearData: () => { for (const key of Object.keys(data)) delete data[key]; },
    setData: (type: string, value: string) => { data[type] = value; },
  } });
  return data;
}

async function editorCopies(doc: TipTapDoc, surface: RichEditorSurface, imageName?: string, hardBreak?: boolean) {
  const extensions = buildExtensionsForSurface(surface, '', {
    resolveAttachmentUrl, resolveMentionLabel, onFiles: () => {},
    ...(imageName ? { resolveAttachmentName: (id: string) => id === second ? imageName : undefined } : {}),
  });
  // This synthetic node exercises the copy seam without changing any live surface's allowlist.
  if (hardBreak) extensions.push(Node.create({
    name: 'hardBreak', group: 'inline', inline: true, renderHTML: () => ['br'],
  }));
  const editor = new Editor({ extensions, content: doc as JSONContent, injectCSS: false });
  const rendered = render(<><EditorContextBars editor={editor} /><EditorContent editor={editor} /></>);
  try {
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 120, bottom: 140, left: 10, right: 10 });
    const positions: number[] = [];
    editor.state.doc.descendants((node, pos) => { if (node.type.name === 'tableCell') positions.push(pos); });
    act(() => { editor.commands.setCellSelection({ anchorCell: positions[0]!, headCell: positions.at(-1)! }); });
    const selection = copySelection(editor.view.dom)['text/plain'];
    // The first cell may start with a block atom. Find the first cursor position in the table.
    act(() => { editor.commands.setTextSelection(positions[0]! + 2); });
    const bar = await within(rendered.container).findByRole('toolbar', { name: '표 편집' });
    await act(async () => { fireEvent.click(within(bar).getByRole('button', { name: '표 복사' })); });
    return { selection, button: writeText.mock.lastCall?.[0] };
  } finally {
    rendered.unmount();
    editor.destroy();
  }
}

async function readerCopies(doc: TipTapDoc, surface: RichEditorSurface, names = attachments, prepare?: (root: HTMLElement) => void) {
  const rendered = render(<RichContentRenderer doc={doc} mode="internal" surface={surface}
    attachments={names} resolveMentionLabel={resolveMentionLabel} resolveAttachmentUrl={resolveAttachmentUrl} />);
  try {
    const root = rendered.container.querySelector<HTMLElement>('.rich-content')!;
    prepare?.(root);
    const cells = root.querySelectorAll('td');
    window.getSelection()!.setBaseAndExtent(cells[0]!, 0, cells[cells.length - 1]!, cells[cells.length - 1]!.childNodes.length);
    const data = copySelection(root);
    await act(async () => { fireEvent.click(rendered.getByRole('button', { name: '표 복사' })); });
    return { selection: data['text/plain'], button: writeText.mock.lastCall?.[0], html: data['text/html'] };
  } finally {
    window.getSelection()?.removeAllRanges();
    rendered.unmount();
  }
}

const attachmentDoc = tableDoc([[p(text('Schedule')), attachment(first, 'schedule.tsv')], [attachment(second, 'notes.pdf')]]);
const attachmentTsv = '"Schedule\nschedule.tsv"\tnotes.pdf';

it('T8 copies paragraph and attachment labels in order on both reader paths', async () => {
  const { selection, button } = await readerCopies(attachmentDoc, 'internal-comment');
  expect([selection, button]).toEqual([attachmentTsv, attachmentTsv]);
});

it('T9 copies paragraph and attachment labels in order on both editor paths', async () => {
  const { selection, button } = await editorCopies(attachmentDoc, 'internal-comment');
  expect([selection, button]).toEqual([attachmentTsv, attachmentTsv]);
});

it('T10 keeps displayed cell text in parity on all four paths', async () => {
  const inlineAndBlocks = tableDoc([
    [p(text('Hi '), { type: 'mention', attrs: { actor_id: first } }, text('!')), p(), p(text('after'))],
    [{ type: 'bulletList', content: [{ type: 'listItem', content: [p(text('item'))] }] },
      { type: 'codeBlock', attrs: { language: 'javascript' }, content: [text('let x = 1;\nlet y = 2;')] }],
  ]);
  const image = tableDoc([[p(text('Image')), { type: 'image', attrs: { id: second } }], [p(text('end'))]]);
  const breaks = tableDoc([[p(text('before'), { type: 'hardBreak' }, text('after'))], [p(text('end'))]]);
  const checklist = tableDoc([[{
    type: 'taskList', content: [
      { type: 'taskItem', attrs: { checked: true }, content: [p(text('Check one'))] },
      { type: 'taskItem', attrs: { checked: false }, content: [p(text('Check two'))] },
    ],
  }, p(), p(text('after'))], [p(text('end'))]]);
  const fixtures = [
    { doc: attachmentDoc, surface: 'internal-comment', names: attachments, expected: attachmentTsv },
    { doc: inlineAndBlocks, surface: 'internal-comment', expected: '"Hi @Ari!\n\nafter"\t"item\nlet x = 1;\nlet y = 2;"' },
    { doc: image, surface: 'voc-description', imageName: 'plot.png', expected: '"Image\nplot.png"\tend' },
    { doc: image, surface: 'voc-description', expected: '"Image\nattachment"\tend' },
    { doc: breaks, surface: 'comment', hardBreak: true, expected: '"before\nafter"\tend' },
    { doc: checklist, surface: 'voc-description', expected: '"Check one\nCheck two\n\nafter"\tend' },
  ] as const;
  for (const fixture of fixtures) {
    const imageName = 'imageName' in fixture ? fixture.imageName : undefined;
    const hardBreak = 'hardBreak' in fixture;
    const editor = await editorCopies(fixture.doc, fixture.surface, imageName, hardBreak);
    const imageNames = imageName ? [{ id: second, name: imageName }] : [];
    const names = 'names' in fixture ? fixture.names : imageNames;
    // Stored hardBreak is stripped by the allowlist. Supply its rendered DOM at the reader copy seam.
    const reader = await readerCopies(fixture.doc, fixture.surface, names, hardBreak ? root => {
      const paragraph = root.querySelector('td p')!;
      paragraph.replaceChildren('before', document.createElement('br'), 'after');
    } : undefined);
    expect([editor.selection, editor.button, reader.selection, reader.button]).toEqual(Array(4).fill(fixture.expected));
  }
});

it('T11 prefixes formula and tab-leading values on both reader paths and leaves both editor copies literal', async () => {
  const doc = tableDoc([[p(text('=1+1'))], [p(text('\tvalue'))]]);
  const editor = await editorCopies(doc, 'comment');
  const reader = await readerCopies(doc, 'comment');
  expect([editor.selection, editor.button]).toEqual(['=1+1\t"\tvalue"', '=1+1\t"\tvalue"']);
  expect([reader.selection, reader.button]).toEqual(["'=1+1\t\"'\tvalue\"", "'=1+1\t\"'\tvalue\""]);
  const html = new DOMParser().parseFromString(reader.html!, 'text/html');
  expect(Array.from(html.querySelectorAll('td'), cell => cell.textContent)).toEqual(["'=1+1", "'\tvalue"]);
});

it('C5 guards a formula at the start of a checklist cell in reader TSV and HTML', async () => {
  const doc = tableDoc([[{ type: 'taskList', content: [{ type: 'taskItem', content: [p(text('=1+1'))] }] }], [p(text('end'))]]);
  const editor = await editorCopies(doc, 'voc-description');
  const reader = await readerCopies(doc, 'voc-description');
  expect([editor.selection, editor.button]).toEqual(['=1+1\tend', '=1+1\tend']);
  expect([reader.selection, reader.button]).toEqual(["'=1+1\tend", "'=1+1\tend"]);
  const html = new DOMParser().parseFromString(reader.html!, 'text/html');
  expect(html.querySelector('td li p')?.textContent).toBe("'=1+1");
  expect(html.querySelector('td li label')?.textContent).toBe('');
});

it('C5 copies inner table lines without adding a line for its copy controls', async () => {
  const nestedTable = (tableDoc([[p(text('inside'))], [p(), p(text('after blank'))]]) as JSONContent).content![0]!;
  const doc = tableDoc([[p(text('before')), nestedTable], [p(text('end'))]]);
  const expected = '"before\ninside\n\nafter blank"\tend';
  const editor = await editorCopies(doc, 'voc-description');
  expect([editor.selection, editor.button]).toEqual([expected, expected]);
  const reader = render(<RichContentRenderer doc={doc} mode="internal" surface="voc-description" />);
  const [outer] = reader.getAllByRole('button', { name: '표 복사' });
  await act(async () => { fireEvent.click(outer!); });
  expect(writeText.mock.lastCall?.[0]).toBe(expected);
});
