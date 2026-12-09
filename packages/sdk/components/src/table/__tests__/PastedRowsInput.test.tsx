import { I18nProvider } from '@ap/kernel';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PastedRowsInput, type PastedRowError } from '../PastedRowsInput';

afterEach(cleanup);

const columns = [
  { label: 'Sample', required: true },
  { label: 'Count', parse: Number, validate: (value: string) => /^\d+$/.test(value) ? null : 'Enter a number' },
];

function paste(target: HTMLElement, plain: string, html = '') {
  fireEvent.paste(target, { clipboardData: { getData: (type: string) => type === 'text/html' ? html : plain } });
}

function setup(maxRows = 50) {
  const onChange = vi.fn();
  render(<PastedRowsInput columns={columns} maxRows={maxRows} onChange={onChange} />, { wrapper: I18nProvider });
  const first = screen.getByRole('textbox', { name: '1 · Sample' });
  return { first, onChange };
}

describe('PastedRowsInput', () => {
  it('uses single-line input cells', () => {
    const { first } = setup();
    expect(first.tagName).toBe('INPUT');
    expect(screen.getByRole('table').querySelector('textarea')).toBeNull();
  });

  it('gives the row-delete icon button an accessible name', () => {
    setup();
    const remove = screen.getByRole('button', { name: /1행 삭제|Remove row 1/ });
    expect(remove).toHaveAttribute('aria-label', expect.stringMatching(/1행 삭제|Remove row 1/));
    expect(remove.textContent).toBe('');
    expect(remove.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it('fills a 30-row TSV range and parses every valid row', () => {
    const { first, onChange } = setup();
    paste(first, Array.from({ length: 30 }, (_, i) => `Sample ${i + 1}\t${i + 1}`).join('\n'));
    expect(screen.getByRole('textbox', { name: '30 · Sample' })).toHaveValue('Sample 30');
    expect(onChange).toHaveBeenLastCalledWith(Array.from({ length: 30 }, (_, i) => [`Sample ${i + 1}`, i + 1]), []);
  });

  it('keeps quoted tabs and quotes and displays embedded line breaks as spaces', () => {
    const { first, onChange } = setup(1);
    paste(first, '"a\tb\n""c"""\t7');
    expect(first).toHaveValue('a\tb "c"');
    expect(onChange).toHaveBeenLastCalledWith([['a\tb "c"', 7]], []);
  });

  it('reads an HTML table with literal cell text', () => {
    const { first, onChange } = setup();
    paste(first, '', '<table><tr><td>A &amp; B</td><td>2</td></tr></table>');
    expect(onChange).toHaveBeenLastCalledWith([['A & B', 2]], []);
  });

  it('shows a row error before submit and keeps invalid rows out of the valid result', () => {
    function Form() {
      const [errors, setErrors] = useState<readonly PastedRowError[]>([]);
      return <>
        <PastedRowsInput columns={columns} maxRows={50} onChange={(_rows, issues) => setErrors(issues)} />
        <button disabled={errors.length > 0}>Save</button>
      </>;
    }
    render(<Form />, { wrapper: I18nProvider });
    paste(screen.getByRole('textbox', { name: '1 · Sample' }), 'A\t2\nB\tbroken');
    const invalid = screen.getByRole('textbox', { name: '2 · Count' });
    expect(invalid).toHaveAccessibleDescription('Count: Enter a number');
    expect(within(screen.getByRole('table')).getByText('Count: Enter a number')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('keeps the existing grid and offers attachment when the row cap is exceeded', () => {
    const { first } = setup(2);
    fireEvent.change(first, { target: { value: 'Keep me' } });
    paste(first, 'A\t1\nB\t2\nC\t3');
    expect(screen.getByRole('status')).toHaveTextContent(/2.*(파일로 첨부하세요|attach a file)/i);
    expect(first).toHaveValue('Keep me');
    expect(screen.queryByRole('textbox', { name: '2 · Sample' })).not.toBeInTheDocument();
  });

  it.each(['TSV', 'HTML'])('counts data rows after preparing a %s range', format => {
    const onChange = vi.fn();
    render(<PastedRowsInput columns={columns} maxRows={1000} onChange={onChange}
      preparePaste={rows => rows.filter(row => row[0] !== 'Sample')} />, { wrapper: I18nProvider });
    const first = screen.getByRole('textbox', { name: '1 · Sample' });
    const pasteSheet = (name: string, count: number) => {
      const rows = [['Sample', 'Count'], ...Array.from({ length: count }, (_, i) => [`${name} ${i + 1}`, String(i + 1)])];
      const html = format === 'HTML' ? `<table>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table>` : '';
      paste(first, rows.map(row => row.join('\t')).join('\n'), html);
    };
    pasteSheet('Keep', 1000);
    expect(first).toHaveValue('Keep 1');
    expect(onChange).toHaveBeenLastCalledWith(Array.from({ length: 1000 }, (_, i) => [`Keep ${i + 1}`, i + 1]), []);
    onChange.mockClear();
    pasteSheet('Replace', 1001);
    expect(first).toHaveValue('Keep 1');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(/1000.*(파일로 첨부하세요|attach a file)/i);
  });

  it('supports typing, adding, and removing rows', () => {
    const { first, onChange } = setup();
    fireEvent.change(first, { target: { value: 'Typed' } });
    fireEvent.change(screen.getByRole('textbox', { name: '1 · Count' }), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: /행 추가|Add row/ }));
    expect(screen.getByRole('textbox', { name: '2 · Count' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /2행 삭제|Remove row 2/ }));
    expect(screen.queryByRole('textbox', { name: '2 · Count' })).not.toBeInTheDocument();
    expect(onChange).toHaveBeenLastCalledWith([['Typed', 4]], []);
  });

  it.each(['ctrlKey', 'metaKey'])('leaves the native plain-text paste alone for %s+Shift+V', modifier => {
    const { first, onChange } = setup();
    fireEvent.keyDown(first, { key: 'v', shiftKey: true, [modifier]: true });
    paste(first, 'A\t1', '<table><tr><td>HTML</td><td>8</td></tr></table>');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: '2 · Sample' })).not.toBeInTheDocument();
    fireEvent.keyUp(first, { key: 'v' });
    paste(first, 'A\t1');
    expect(onChange).toHaveBeenLastCalledWith([['A', 1]], []);
  });
});

it.each([
  '<table><tr><td rowspan="2">Merged</td><td>5</td></tr><tr><td>6</td></tr></table>',
  '<table><tr><td>Part</td><td>5</td></tr><tr><td colspan="2">Merged</td></tr></table>',
])('rejects a merged HTML range without replacing existing cells (%s)', html => {
  const { first, onChange } = setup();
  paste(first, 'Keep first\t1\nKeep second\t2');
  onChange.mockClear();
  paste(first, 'Fallback\t9', html);
  expect(first).toHaveValue('Keep first');
  expect(screen.getByRole('textbox', { name: '1 · Count' })).toHaveValue('1');
  expect(screen.getByRole('textbox', { name: '2 · Sample' })).toHaveValue('Keep second');
  expect(screen.getByRole('textbox', { name: '2 · Count' })).toHaveValue('2');
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent(/병합된 셀이 있는 표입니다|table contains merged cells/i);
});

it('keeps an HTML line break inside the same spreadsheet cell as a space', () => {
  const { first, onChange } = setup();
  paste(first, '', '<table><tr><td>Dry<br><b>Clean</b></td><td>2</td></tr></table>');
  expect(onChange).toHaveBeenLastCalledWith([['Dry Clean', 2]], []);
});
