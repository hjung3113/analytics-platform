import { I18nProvider } from '@ap/kernel';
import { createRef, useState } from 'react';
import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PastedRowsInput, type PastedRowError, type PastedRowsInputHandle } from '../PastedRowsInput';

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

const namedColumns = columns.map((column, index) => ({ ...column, headerAliases: [index === 0 ? 'sample_name' : 'sample_count'] }));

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

  it.each(['TSV', 'HTML'])('counts data rows after mapping a %s header', format => {
    const onChange = vi.fn();
    render(<PastedRowsInput columns={namedColumns} maxRows={1000} onChange={onChange} />, { wrapper: I18nProvider });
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

describe('grid header vocabulary', () => {
  const unsupportedHeaders = {
    aliases: ['legacy_code'],
    message: (header: string) => `Open the file to import "${header}".`,
  };

  it.each([
    ['range', 'Sample\tlegacy_code\nReplace\t42'],
    ['single plain cell', 'legacy_code'],
  ])('refuses an unsupported header pasted as a %s', (_format, text) => {
    const ref = createRef<PastedRowsInputHandle>();
    const onChange = vi.fn();
    const onDraftChange = vi.fn();
    render(<PastedRowsInput ref={ref} columns={namedColumns} maxRows={4} onChange={onChange}
      onDraftChange={onDraftChange} initialRows={[['Keep', '2']]} unsupportedHeaders={unsupportedHeaders}
    />, { wrapper: I18nProvider });

    const first = screen.getByRole('textbox', { name: '1 · Sample' });
    const event = createEvent.paste(first, { clipboardData: { getData: (type: string) => type === 'text/plain' ? text : '' } });
    fireEvent(first, event);

    expect(screen.getByRole('status').textContent).toBe('Open the file to import "legacy_code".');
    expect(event.defaultPrevented).toBe(true);
    expect(first).toHaveValue('Keep');
    expect(screen.getByRole('textbox', { name: '1 · Count' })).toHaveValue('2');
    expect(screen.getAllByRole('textbox')).toHaveLength(2);
    expect(onChange).not.toHaveBeenCalled();
    expect(onDraftChange).not.toHaveBeenCalled();
    let blocked: boolean | undefined;
    act(() => { blocked = ref.current?.reportErrors(); });
    expect(blocked).toBe(true);
  });

  it.each([
    { vocabulary: 'column aliases alone', secondCell: 'sample_name', props: {} },
    { vocabulary: 'column and unsupported aliases', secondCell: 'legacy_code', props: { unsupportedHeaders } },
  ])('reports a reordered row made of $vocabulary as a header row', ({ secondCell, props }) => {
    const onChange = vi.fn();
    render(<PastedRowsInput columns={namedColumns} maxRows={4} initialRows={[['Keep', secondCell]]}
      onChange={onChange} {...props} />, { wrapper: I18nProvider });

    const first = screen.getByRole('textbox', { name: '1 · Sample' });
    fireEvent.change(first, { target: { value: 'sample_count' } });
    expect(first).toHaveAccessibleDescription('머리글 낱말이 든 행입니다. 그 셀을 고치거나 행을 삭제해 주세요. 머리글 낱말과 같은 실제 이름은 CSV 파일로 가져오세요.');
    expect(onChange).toHaveBeenLastCalledWith([], [
      { row: 1, column: 0, message: '머리글 낱말이 든 행입니다. 그 셀을 고치거나 행을 삭제해 주세요. 머리글 낱말과 같은 실제 이름은 CSV 파일로 가져오세요.' },
    ]);
  });

  const mixedRowMessage = '머리글 낱말이 든 행입니다. 그 셀을 고치거나 행을 삭제해 주세요. 머리글 낱말과 같은 실제 이름은 CSV 파일로 가져오세요.';

  it.each([
    ['a column alias', 'sample_name', {}],
    ['an unsupported alias', 'legacy_code', { unsupportedHeaders }],
  ] as const)('H2 rejects a mixed row containing %s', (_alias, value, props) => {
    const onChange = vi.fn();
    render(<PastedRowsInput columns={namedColumns} maxRows={4} initialRows={[['Keep', '2']]}
      onChange={onChange} {...props} />, { wrapper: I18nProvider });
    const first = screen.getByRole('textbox', { name: '1 · Sample' });
    fireEvent.change(first, { target: { value } });
    expect(onChange).toHaveBeenLastCalledWith([], [{ row: 1, column: 0, message: mixedRowMessage }]);
    expect(first).toHaveAccessibleDescription(mixedRowMessage);
  });

  it('H2 rejects a repeated header merged with an untouched count', () => {
    const onChange = vi.fn();
    render(<PastedRowsInput columns={namedColumns} maxRows={4} initialRows={[['Old', '1'], ['Keep', '2']]}
      onChange={onChange} />, { wrapper: I18nProvider });
    paste(screen.getByRole('textbox', { name: '1 · Sample' }), 'Sample\nA\nsample_name');
    expect(screen.getByRole('textbox', { name: '2 · Count' })).toHaveValue('2');
    expect(onChange).toHaveBeenLastCalledWith([['A', 1]], [{ row: 2, column: 0, message: mixedRowMessage }]);
  });

  it('H2 reports a restored mixed row before any edit', () => {
    const ref = createRef<PastedRowsInputHandle>();
    render(<PastedRowsInput ref={ref} columns={namedColumns} maxRows={4} initialRows={[['sample_name', '2']]}
      onChange={vi.fn()} />, { wrapper: I18nProvider });
    let blocked: boolean | undefined;
    act(() => { blocked = ref.current?.reportErrors(); });
    expect(blocked).toBe(true);
    const first = screen.getByRole('textbox', { name: '1 · Sample' });
    expect(first).toHaveFocus();
    expect(first).toHaveAccessibleDescription(mixedRowMessage);
  });

  it('H2 rejects a vocabulary cell inserted by native plain-text paste', () => {
    const onChange = vi.fn();
    render(<PastedRowsInput columns={namedColumns} maxRows={4} initialRows={[['Keep', '2']]}
      onChange={onChange} unsupportedHeaders={unsupportedHeaders} />, { wrapper: I18nProvider });
    const first = screen.getByRole('textbox', { name: '1 · Sample' });
    fireEvent.keyDown(first, { key: 'v', shiftKey: true, ctrlKey: true });
    const event = createEvent.paste(first, { clipboardData: { getData: () => 'legacy_code' } });
    fireEvent(first, event);
    expect(event.defaultPrevented).toBe(false);
    // jsdom dispatches the paste event without performing the browser's insertion.
    fireEvent.input(first, { target: { value: 'legacy_code' } });
    expect(onChange).toHaveBeenLastCalledWith([], [{ row: 1, column: 0, message: mixedRowMessage }]);
    expect(first).toHaveAccessibleDescription(mixedRowMessage);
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

describe('declared headers', () => {
  function setupNamed(initialRows?: readonly (readonly string[])[]) {
    const ref = createRef<PastedRowsInputHandle>();
    const onChange = vi.fn();
    const onDraftChange = vi.fn();
    render(<PastedRowsInput ref={ref} columns={namedColumns} maxRows={4} onChange={onChange}
      onDraftChange={onDraftChange} {...(initialRows ? { initialRows } : {})} />, { wrapper: I18nProvider });
    const first = screen.getByRole('textbox', { name: '1 · Sample' });
    return { first, ref, onChange, onDraftChange };
  }

  it('maps a reordered header by name at the focused row regardless of the focused column', () => {
    const { onChange } = setupNamed([['Keep', '1'], ['Old', '2']]);
    paste(screen.getByRole('textbox', { name: '2 · Count' }), ' ｓａｍｐｌｅ＿ｃｏｕｎｔ \tSample\n7\tMapped');
    expect(screen.getByRole('textbox', { name: '2 · Count' })).toHaveValue('7');
    expect(onChange).toHaveBeenLastCalledWith([['Keep', 1], ['Mapped', 7]], []);
  });

  it('leaves columns absent from the pasted header untouched', () => {
    const { first, onDraftChange } = setupNamed([['Old', '2']]);
    paste(first, 'Sample\nNew');
    expect(onDraftChange).toHaveBeenLastCalledWith([['New', '2']]);
  });

  it.each([
    ['unknown', 'Sample\tNotes\nNew\t7', 'Notes'],
    ['missing required', 'Count\n7', 'Sample'],
    ['duplicate', 'Sample\tsample_name\nNew\tOther', 'sample_name'],
    ['unmapped data', 'Sample\t\nNew\tMemo', 'Memo'],
  ])('refuses a claim with %s and preserves both callbacks and the draft', (_case, range, label) => {
    const { first, onChange, onDraftChange } = setupNamed([['Keep', '2']]);
    paste(first, range);
    expect(screen.getByRole('status')).toHaveTextContent(label);
    expect(first).toHaveValue('Keep');
    expect(screen.getByRole('textbox', { name: '1 · Count' })).toHaveValue('2');
    expect(onChange).not.toHaveBeenCalled();
    expect(onDraftChange).not.toHaveBeenCalled();
  });

  it('keeps comparisons case-sensitive', () => {
    const { first, onChange } = setupNamed();
    paste(first, 'SAMPLE_NAME\t7');
    expect(onChange).toHaveBeenLastCalledWith([['SAMPLE_NAME', 7]], []);
  });

  it('leaves header-like text positional when aliases are absent', () => {
    const { first, onChange } = setup();
    paste(first, 'Sample\t7');
    expect(onChange).toHaveBeenLastCalledWith([['Sample', 7]], []);
  });

  it('keeps a repeated header visible and excludes it from the valid rows', () => {
    const { first, onChange, onDraftChange } = setupNamed();
    paste(first, 'Sample\tCount\nA\t2\nsample_name\tsample_count\nB\t3');
    const headerCell = screen.getByRole('textbox', { name: '2 · Sample' });
    expect(headerCell).toHaveValue('sample_name');
    expect(headerCell).toHaveAccessibleDescription('머리글 낱말이 든 행입니다. 그 셀을 고치거나 행을 삭제해 주세요. 머리글 낱말과 같은 실제 이름은 CSV 파일로 가져오세요.');
    expect(onChange).toHaveBeenLastCalledWith([['A', 2], ['B', 3]], [
      { row: 2, column: 0, message: '머리글 낱말이 든 행입니다. 그 셀을 고치거나 행을 삭제해 주세요. 머리글 낱말과 같은 실제 이름은 CSV 파일로 가져오세요.' },
    ]);
    expect(onDraftChange).toHaveBeenLastCalledWith([['A', '2'], ['sample_name', 'sample_count'], ['B', '3']]);
  });

  it('restores raw draft cells and marks a typed header using the same row rule', () => {
    const { first, onChange, onDraftChange } = setupNamed([['Old\nName', '2'], ['sample_name', 'sample_count']]);
    expect(first).toHaveValue('Old Name');
    expect(screen.getByRole('textbox', { name: '2 · Sample' })).toBeInvalid();
    fireEvent.change(screen.getByRole('textbox', { name: '1 · Count' }), { target: { value: '' } });
    fireEvent.change(first, { target: { value: 'Sample' } });
    expect(first).toHaveAccessibleDescription('머리글 낱말이 든 행입니다. 그 셀을 고치거나 행을 삭제해 주세요. 머리글 낱말과 같은 실제 이름은 CSV 파일로 가져오세요.');
    expect(onChange.mock.lastCall?.[0]).toEqual([]);
    expect(onDraftChange).toHaveBeenLastCalledWith([['Sample', ''], ['sample_name', 'sample_count']]);
  });

  it('focuses the first cell on request and reports the first invalid cell and distinct row count', () => {
    const { first, ref } = setupNamed([['Valid', '1'], ['', 'oops'], ['Sample', 'Count']]);
    ref.current?.focusFirstCell();
    expect(first).toHaveFocus();
    let blocked: boolean | undefined;
    act(() => { blocked = ref.current?.reportErrors(); });
    expect(blocked).toBe(true);
    expect(screen.getByRole('textbox', { name: '2 · Sample' })).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('2개 행에 오류가 있습니다.');
  });
});
