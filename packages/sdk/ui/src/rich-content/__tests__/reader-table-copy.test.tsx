/// <reference types="@testing-library/jest-dom" />
// WP-5b-1: copying table cells out of the reader puts TSV in text/plain (and the cells' HTML in text/html); the «표 복사» button copies one table.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RichContentRenderer } from '../../index';
import type { TipTapDoc } from '../RichEditor';
import { rowsToTsv, tableDocFromRows } from '../tsv';

const rows = [['name', 'size'], ['a "quoted"', '1'], ['two\nlines', '2']];
const doc = (...nodes: unknown[]) => ({ type: 'doc', content: nodes }) as TipTapDoc;
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

function copyFrom(root: Element) {
  const data: Record<string, string> = {};
  const event = fireEvent.copy(root, { clipboardData: { setData: (type: string, value: string) => { data[type] = value; } } });
  return { data, prevented: !event };
}
function select(from: Node, fromOffset: number, to: Node, toOffset: number) {
  act(() => { window.getSelection()!.setBaseAndExtent(from, fromOffset, to, toOffset); });
}
const textOf = (cell: Element) => cell.querySelector('p')!.firstChild!;

describe('copying from the reader', () => {
  afterEach(() => { window.getSelection()?.removeAllRanges(); });

  it('puts the TSV of the selected cells in text/plain and their HTML in text/html', () => {
    const { container } = render(<RichContentRenderer doc={doc(tableDocFromRows(rows))} mode="internal" surface="comment" />);
    const cells = container.querySelectorAll('td');
    select(textOf(cells[0]!), 1, textOf(cells[5]!), 1);
    const { data, prevented } = copyFrom(container.querySelector('.rich-content')!);
    expect(prevented).toBe(true);
    expect(data['text/plain']).toBe(rowsToTsv([['name', 'size'], ['a "quoted"', '1'], ['two\nlines', '2']]));
    expect(data['text/html']).toContain('<table');
    expect(data['text/html']).toContain('a "quoted"');
  });

  it('copies only the selected cells of a part of the table', () => {
    const { container } = render(<RichContentRenderer doc={doc(tableDocFromRows(rows))} mode="internal" surface="comment" />);
    const cells = container.querySelectorAll('td');
    select(textOf(cells[2]!), 0, textOf(cells[3]!), 1);
    expect(copyFrom(container.querySelector('.rich-content')!).data['text/plain']).toBe('"a ""quoted"""\t1');
  });

  it('copies the whole table when the selection wraps it', () => {
    const { container } = render(<RichContentRenderer doc={doc(tableDocFromRows(rows))} mode="internal" surface="comment" />);
    const root = container.querySelector('.rich-content')!;
    select(root, 0, root, root.childNodes.length);
    expect(copyFrom(root).data['text/plain']).toBe(rowsToTsv(rows));
  });

  it('leaves the default copy for text inside one cell, outside tables, and spanning text and a table', () => {
    const { container } = render(<RichContentRenderer doc={doc(paragraph('before'), tableDocFromRows(rows))} mode="internal" surface="comment" />);
    const root = container.querySelector('.rich-content')!;
    const cells = container.querySelectorAll('td');
    select(textOf(cells[2]!), 1, textOf(cells[2]!), 4);
    expect(copyFrom(root)).toEqual({ data: {}, prevented: false });
    select(root.querySelector('p')!.firstChild!, 0, root.querySelector('p')!.firstChild!, 3);
    expect(copyFrom(root)).toEqual({ data: {}, prevented: false });
    select(root.querySelector('p')!.firstChild!, 0, textOf(cells[1]!), 2);
    expect(copyFrom(root)).toEqual({ data: {}, prevented: false });
  });

  it('does nothing when nothing is selected', () => {
    const { container } = render(<RichContentRenderer doc={doc(tableDocFromRows(rows))} mode="internal" surface="comment" />);
    expect(copyFrom(container.querySelector('.rich-content')!)).toEqual({ data: {}, prevented: false });
  });
});

describe('the table copy button', () => {
  const writeText = vi.fn(async (_text: string) => {});
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    writeText.mockClear();
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('has one focusable button per table that copies that table as TSV and says 복사됨 for about 1.5 seconds', async () => {
    render(<RichContentRenderer doc={doc(tableDocFromRows(rows), paragraph('between'), tableDocFromRows([['x', 'y']]))} mode="internal" surface="comment" />);
    const buttons = screen.getAllByRole('button', { name: '표 복사' });
    expect(buttons).toHaveLength(2);
    await act(async () => { buttons[1]!.focus(); });
    expect(buttons[1]).toHaveFocus();
    await act(async () => { fireEvent.click(buttons[1]!); });
    expect(writeText).toHaveBeenLastCalledWith('x\ty');
    expect(screen.getByText('복사됨')).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(1600); });
    expect(screen.queryByText('복사됨')).toBeNull();
    await act(async () => { fireEvent.click(buttons[0]!); });
    expect(writeText).toHaveBeenLastCalledWith(rowsToTsv(rows));
  });

  it('adds no button and no text without a table, and leaves the reader text unchanged with one', () => {
    const plain = render(<RichContentRenderer doc={doc(paragraph('only text'))} mode="internal" surface="comment" />);
    expect(plain.queryByRole('button', { name: '표 복사' })).toBeNull();
    plain.unmount();
    const { container } = render(<RichContentRenderer doc={doc(tableDocFromRows([['a', 'b']]))} mode="internal" surface="comment" />);
    expect(container.querySelector('.rich-content')).toHaveTextContent(/^ab$/);
    expect(within(container).getByRole('button', { name: '표 복사' })).toBeInTheDocument();
  });
});
