// Shared by the clipboard tests: a mounted editor, a fake clipboardData and table readers.
import { render, waitFor } from '@testing-library/react';
import type { Editor, JSONContent } from '@tiptap/core';
import type * as React from 'react';
import { expect, vi } from 'vitest';
vi.mock('@tiptap/extension-drag-handle-react', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
import RichEditorImpl from '../RichEditorImpl';
import type { RichEditorSurface, TipTapDoc } from '../RichEditor';

export const TABLE_SURFACES = ['comment', 'internal-comment', 'voc-description'] as const satisfies readonly RichEditorSurface[];

export async function mountEditor(surface: RichEditorSurface, value?: TipTapDoc) {
  let editor: Editor | null = null;
  const emitted: TipTapDoc[] = [];
  const rendered = render(<RichEditorImpl surface={surface} ariaLabel="본문" {...(value ? { defaultValue: value } : {})} onChange={doc => { emitted.push(doc); }} toolbar={live => { editor = live; return null; }} />);
  await waitFor(() => expect(editor).not.toBeNull());
  return { ...rendered, emitted, editor: editor as unknown as Editor };
}

export function clipboard(data: { plain?: string; html?: string; files?: File[] }) {
  return {
    files: data.files ?? [], items: [], types: [...(data.plain === undefined ? [] : ['text/plain']), ...(data.html === undefined ? [] : ['text/html'])],
    getData: (type: string) => type === 'text/plain' ? data.plain ?? '' : type === 'text/html' ? data.html ?? '' : '',
  };
}

export const grid = (rows: number, cols: number) => Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => `r${r}c${c}`));
export const tablesOf = (doc: JSONContent): JSONContent[] => (doc.content ?? []).filter(node => node.type === 'table');
export const cellTexts = (table: JSONContent) => (table.content ?? []).map(row => (row.content ?? []).map(cell => JSON.stringify(cell.content).match(/"text":"([^"]*)"/)?.[1] ?? ''));
