import { useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from 'react';
import { useMessages } from '@ap/kernel';
import { Button, Textarea } from '@ap/ui';
import { clipboardRows } from './clipboardRows';

const messages = {
  hint: { ko: '여기에 엑셀 범위를 붙여넣으세요', en: 'Paste a spreadsheet range here' },
  edit: { ko: '표로 편집', en: 'Edit as a table' },
  add: { ko: '행 추가', en: 'Add row' },
  remove: { ko: '{row}행 삭제', en: 'Remove row {row}' },
  required: { ko: '값을 입력해 주세요.', en: 'Enter a value.' },
  requiredMark: { ko: '필수', en: 'Required' },
  invalid: { ko: '값의 형식을 확인해 주세요.', en: 'Check the value format.' },
  oversized: { ko: '표는 최대 {cap}행까지 입력할 수 있습니다. 파일로 첨부하세요.', en: 'The table accepts up to {cap} rows. Please attach a file.' },
  extraColumns: { ko: '{count}개 열만 입력할 수 있습니다. 붙여넣은 열을 확인해 주세요.', en: 'Only {count} columns are accepted. Check the columns you pasted.' },
};

export type PastedRowsColumn<Value = string> = {
  label: string;
  required?: boolean;
  validate?(cell: string): string | null;
  parse?(cell: string): Value;
};

export type PastedRowError = { row: number; column: number; message: string };

export type PastedRowsInputProps<Value = string> = {
  columns: readonly PastedRowsColumn<Value>[];
  maxRows: number;
  label?: string;
  describedBy?: string;
  /** Valid rows only, in input order. Use errors to decide whether the complete draft can be submitted. */
  onChange(rows: readonly (readonly (Value | string)[])[], errors: readonly PastedRowError[]): void;
  /** Restore raw cells when remounting a saved draft, including rows with errors. */
  initialRows?: readonly (readonly string[])[];
  onDraftChange?(rows: readonly (readonly string[])[]): void;
  /** Open with a paste target that expands into the grid after a range is pasted or the edit button is used. */
  pasteFirst?: boolean;
  disabled?: boolean;
};

type DraftRow = { id: number; cells: string[] };

function inspect<Value>(rows: readonly DraftRow[], columns: readonly PastedRowsColumn<Value>[], t: ReturnType<typeof useMessages<keyof typeof messages>>) {
  const errors: PastedRowError[] = [];
  const valid: (Value | string)[][] = [];
  for (const [index, row] of rows.entries()) {
    const values: (Value | string)[] = [];
    const before = errors.length;
    if (row.cells.length === 0) continue;
    for (const [column, declaration] of columns.entries()) {
      const cell = row.cells[column] ?? '';
      let error = cell.trim() === '' && declaration.required ? t('required') : null;
      if (!error && cell.trim() !== '') error = declaration.validate?.(cell) ?? null;
      if (!error) {
        try {
          values.push(declaration.parse && cell.trim() !== '' ? declaration.parse(cell) : cell);
        } catch {
          error = t('invalid');
        }
      }
      if (error) errors.push({ row: index + 1, column, message: `${declaration.label}: ${error}` });
    }
    if (errors.length === before) valid.push(values);
  }
  return { errors, valid };
}

export function PastedRowsInput<Value = string>({
  columns, maxRows, label, describedBy, onChange, initialRows, onDraftChange, pasteFirst = false, disabled = false,
}: PastedRowsInputProps<Value>) {
  const t = useMessages(messages);
  const id = useId();
  const nextId = useRef(Math.max(1, initialRows?.length ?? 0));
  const plainPaste = useRef(false);
  const [rows, setRows] = useState<DraftRow[]>(() => initialRows?.length
    ? initialRows.map((cells, id) => ({ id, cells: [...cells] })) : [{ id: 0, cells: [] }]);
  const [grid, setGrid] = useState(!pasteFirst || Boolean(initialRows?.length));
  const [notice, setNotice] = useState<'oversized' | 'extraColumns' | null>(null);
  const pasteTarget = useRef<HTMLTextAreaElement>(null);
  const firstCell = useRef<HTMLTextAreaElement>(null);
  const focusGrid = useRef(false);
  useLayoutEffect(() => {
    if (grid && focusGrid.current) {
      focusGrid.current = false;
      firstCell.current?.focus();
    }
  }, [grid]);
  const { errors } = inspect(rows, columns, t);
  const errorsByRow = new Map<number, PastedRowError[]>();
  for (const error of errors) {
    const existing = errorsByRow.get(error.row);
    if (existing) existing.push(error);
    else errorsByRow.set(error.row, [error]);
  }

  function update(next: DraftRow[]) {
    setNotice(null);
    setRows(next);
    const result = inspect(next, columns, t);
    onChange(result.valid, result.errors);
    onDraftChange?.(next.map(row => Array.from(row.cells, cell => cell ?? '')));
  }

  function openGrid(next: DraftRow[]) {
    focusGrid.current = !grid;
    setGrid(true);
    update(next);
  }

  function keyDown(event: KeyboardEvent) {
    plainPaste.current = (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'v';
  }

  function paste(event: ClipboardEvent, row: number, column: number) {
    if (plainPaste.current) {
      plainPaste.current = false;
      return;
    }
    if (disabled || !event.clipboardData) return;
    const incoming = clipboardRows(event.clipboardData, maxRows - row, { singleCell: !grid });
    if (incoming.kind === 'plain') return;
    event.preventDefault();
    if (incoming.kind === 'oversized') {
      setNotice('oversized');
      return;
    }
    if (incoming.rows.some(cells => cells.length + column > columns.length)) {
      setNotice('extraColumns');
      return;
    }
    const next = [...rows];
    for (const [offset, cells] of incoming.rows.entries()) {
      const at = row + offset;
      const target = next[at] ?? { id: nextId.current++, cells: [] };
      const merged = [...target.cells];
      cells.forEach((cell, index) => { merged[column + index] = cell; });
      next[at] = { ...target, cells: merged };
    }
    openGrid(next);
  }

  return <div className="grid min-w-0 gap-2" onKeyDown={keyDown} onKeyUp={() => { plainPaste.current = false; }}
    onBlur={() => { plainPaste.current = false; }}>
    {grid ? <>
      <div className="overflow-x-auto rounded-md border border-border-subtle">
        <table aria-label={label} aria-describedby={describedBy} className="w-full text-sm">
          <thead className="bg-surface-card text-left">
            <tr>{columns.map((column, index) => <th key={index} scope="col" className="p-2 font-medium">
              {column.label}{column.required && <span className="ml-1 text-xs text-text-secondary">{t('requiredMark')}</span>}
            </th>)}<td /></tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const rowErrors = errorsByRow.get(index + 1) ?? [];
              return <RowCells key={row.id} row={row} index={index} prefix={id} columns={columns} errors={rowErrors}
                hint={!pasteFirst && rows.length === 1 && row.cells.length === 0 ? t('hint') : undefined}
                firstCellRef={index === 0 ? firstCell : undefined} disabled={disabled} removeLabel={t('remove', { row: index + 1 })}
                onRemove={() => {
                  const next = rows.filter(item => item.id !== row.id);
                  update(next.length > 0 ? next : [{ id: nextId.current++, cells: [] }]);
                }}
                onPaste={(event, col) => paste(event, index, col)}
                onCell={(col, value) => update(rows.map(item => {
                  if (item.id !== row.id) return item;
                  const cells = [...item.cells];
                  cells[col] = value;
                  return { ...item, cells };
                }))} />;
            })}
          </tbody>
        </table>
      </div>
      <Button type="button" variant="secondary" size="toolbar" className="justify-self-start"
        disabled={disabled || rows.length >= maxRows} onClick={() => update([...rows, { id: nextId.current++, cells: [] }])}>{t('add')}</Button>
    </> : <>
      <Textarea ref={pasteTarget} aria-label={label ?? t('hint')} aria-describedby={describedBy} placeholder={t('hint')} onPaste={event => paste(event, 0, 0)} disabled={disabled} />
      <Button type="button" variant="secondary" size="toolbar" className="justify-self-start" disabled={disabled}
        onClick={() => {
          const text = pasteTarget.current?.value ?? '';
          openGrid([{ id: 0, cells: text ? [text] : [] }]);
        }}>{t('edit')}</Button>
    </>}
    <p role="status" aria-live="polite" className={notice ? 'text-sm text-text-secondary' : 'sr-only'}>
      {notice && t(notice, { cap: maxRows, count: columns.length })}
    </p>
  </div>;
}

function RowCells({ row, index, prefix, columns, errors, hint, firstCellRef, disabled, removeLabel, onRemove, onPaste, onCell }: {
  row: DraftRow;
  index: number;
  prefix: string;
  columns: readonly PastedRowsColumn<unknown>[];
  errors: readonly PastedRowError[];
  hint?: string | undefined;
  firstCellRef?: Ref<HTMLTextAreaElement> | undefined;
  disabled: boolean;
  removeLabel: string;
  onRemove(): void;
  onPaste(event: ClipboardEvent, column: number): void;
  onCell(column: number, value: string): void;
}) {
  return <>
    <tr className="border-t border-border-subtle">
      {columns.map((column, col) => {
        const error = errors.some(issue => issue.column === col);
        return <td key={col} className="p-2"><Textarea rows={1} ref={col === 0 ? firstCellRef : undefined} className="min-h-8 resize-y" aria-label={`${index + 1} · ${column.label}`}
          placeholder={col === 0 ? hint : undefined} value={row.cells[col] ?? ''} disabled={disabled} aria-required={column.required} aria-invalid={error}
          aria-describedby={error ? `${prefix}-${row.id}-${col}` : undefined}
          onChange={event => onCell(col, event.target.value)} onPaste={event => onPaste(event, col)} /></td>;
      })}
      <td className="p-2"><Button type="button" variant="ghost" size="toolbar" disabled={disabled} onClick={onRemove}>{removeLabel}</Button></td>
    </tr>
    {errors.length > 0 && <tr><td colSpan={columns.length + 1} className="px-2 pb-2 text-sm text-accent-danger">
      <ul>{errors.map(error => <li key={error.column} id={`${prefix}-${row.id}-${error.column}`}>{error.message}</li>)}</ul>
    </td></tr>}
  </>;
}
