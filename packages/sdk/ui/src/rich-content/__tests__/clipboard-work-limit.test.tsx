/// <reference types="@testing-library/jest-dom" />
// C3: a pasted range the document can never hold is refused from its parsed shape, before any padded array or node is built.
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../tsv', async importOriginal => {
  const actual = await importOriginal<typeof import('../tsv')>();
  return { ...actual, padRows: vi.fn(actual.padRows), tableDocFromRows: vi.fn(actual.tableDocFromRows) };
});
import { padRows, tableDocFromRows } from '../tsv';
import { clipboard, mountEditor } from './clipboard-helpers';

describe('a small paste that would grow to millions of cells', () => {
  it('is refused without padding rows or building a table (2,000 cells in the first row, 1,999 one-cell rows)', async () => {
    const { editor } = await mountEditor('comment');
    const before = JSON.stringify(editor.getJSON());
    const text = [`${'\t'.repeat(1999)}`, ...Array.from({ length: 1999 }, () => 'x')].join('\n');
    expect(text.length).toBeLessThan(10_000);
    vi.mocked(padRows).mockClear();
    vi.mocked(tableDocFromRows).mockClear();
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: text }) });
    expect(await screen.findByRole('alert')).toHaveTextContent('붙여넣은 표가 큽니다(2,000행).');
    expect(padRows).not.toHaveBeenCalled();
    expect(tableDocFromRows).not.toHaveBeenCalled();
    expect(JSON.stringify(editor.getJSON())).toBe(before);
  });

  it('still builds the table for an ordinary range', async () => {
    const { editor } = await mountEditor('comment');
    vi.mocked(tableDocFromRows).mockClear();
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'a\tb\nc\td' }) });
    expect(tableDocFromRows).toHaveBeenCalledOnce();
  });
});
