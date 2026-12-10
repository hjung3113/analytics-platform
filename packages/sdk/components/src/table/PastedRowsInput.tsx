import { useId, useImperativeHandle, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type KeyboardEvent, type Ref } from 'react';
import { useMessages } from '@ap/kernel';
import { Button } from '@ap/ui';
import { Trash2 } from 'lucide-react';
import { clipboardRows } from './clipboardRows';
import { BASE_ROW_HEIGHT, TABLE_SIZE_STEPS } from './tableSize';

const compactRow = { '--ap-table-row-h': `${BASE_ROW_HEIGHT + TABLE_SIZE_STEPS.small.rowDelta}px` } as CSSProperties;

const messages = {
  hint: { ko: '여기에 엑셀 범위를 붙여넣으세요', en: 'Paste a spreadsheet range here' },
  add: { ko: '행 추가', en: 'Add row' },
  remove: { ko: '{row}행 삭제', en: 'Remove row {row}' },
  required: { ko: '값을 입력해 주세요.', en: 'Enter a value.' },
  requiredMark: { ko: '필수', en: 'Required' },
  invalid: { ko: '값의 형식을 확인해 주세요.', en: 'Check the value format.' },
  rowErrors: { ko: '{count}개 행에 오류가 있습니다. 표시된 셀을 고쳐 주세요.', en: 'Rows with errors: {count}. Fix the marked cells.' },
  oversized: { ko: '표는 최대 {cap}행까지 입력할 수 있습니다. 파일로 첨부하세요.', en: 'The table accepts up to {cap} rows. Please attach a file.' },
  mergedCells: { ko: '병합된 셀이 있는 표입니다. 병합을 풀고 다시 붙여넣어 주세요.', en: 'This table contains merged cells. Unmerge them and paste again.' },
  headerRow: { ko: '머리글 낱말이 든 행입니다. 그 셀을 고치거나 행을 삭제해 주세요. 머리글 낱말과 같은 실제 이름은 CSV 파일로 가져오세요.', en: 'This row contains a header word. Change that cell or remove the row. To import a real name identical to a header word, use a CSV file.' },
  unknownHeader: { ko: '‘{cell}’에 해당하는 열이 없습니다. 머리글을 확인해 주세요.', en: 'No column matches “{cell}”. Check the headers.' },
  duplicateHeader: { ko: '‘{cell}’에 해당하는 열이 이미 지정됐습니다. 머리글을 확인해 주세요.', en: 'The column for “{cell}” is already mapped. Check the headers.' },
  missingHeader: { ko: '‘{cell}’ 머리글이 없습니다.', en: 'The required header “{cell}” is missing.' },
  extraColumns: { ko: '{count}개 열만 입력할 수 있습니다. 붙여넣은 열을 확인해 주세요.', en: 'Only {count} columns are accepted. Check the columns you pasted.' },
};

export type PastedRowsColumn<Value = string> = {
  label: string;
  /** Declaring aliases on any column enables header recognition. Each column label is also an alias. */
  headerAliases?: readonly string[];
  required?: boolean;
  validate?(cell: string): string | null;
  parse?(cell: string): Value;
};

export type PastedRowError = { row: number; column: number; message: string };

export type PastedRowsInputHandle = {
  focusFirstCell(): void;
  /** Report row errors or a refused header before submitting. Focus the first invalid cell and announce the row count for row errors. */
  reportErrors(): boolean;
};

export type PastedRowsInputProps<Value = string> = {
  ref?: Ref<PastedRowsInputHandle>;
  columns: readonly PastedRowsColumn<Value>[];
  /**
   * Aliases the grid cannot map. Pasting one in the first row or as a single cell is refused with message(header).
   * These aliases join all column aliases and labels in the header vocabulary.
   * Any non-empty cell key (NFKC + trim, case-sensitive) in that vocabulary makes its row invalid.
   * The row error points to the first matching cell.
   */
  unsupportedHeaders?: { aliases: readonly string[]; message(header: string): string };
  maxRows: number;
  label?: string;
  describedBy?: string;
  /** Valid rows only, in input order. Use errors to decide whether the complete draft can be submitted. */
  onChange(rows: readonly (readonly (Value | string)[])[], errors: readonly PastedRowError[]): void;
  /** Restore raw cells when remounting a saved draft, including rows with errors. */
  initialRows?: readonly (readonly string[])[];
  onDraftChange?(rows: readonly (readonly string[])[]): void;
  disabled?: boolean;
};

type DraftRow = { id: number; cells: string[] };
const singleLine = (cell: string) => cell.replace(/\r\n?|\n/g, ' ');

type AliasSets = readonly ReadonlySet<string>[];
type HeaderRefusal = { kind: 'unknownHeader' | 'duplicateHeader' | 'missingHeader'; cell: string };
type Header = { kind: 'mapped'; sources: ReadonlyMap<number, number> } | HeaderRefusal | { kind: 'positional' };
type Notice = { kind: 'oversized' | 'mergedCells' | 'extraColumns' | 'rowErrors' }
  | { kind: 'unsupportedHeader'; cell: string } | HeaderRefusal;
const headerKey = (cell: string) => cell.normalize('NFKC').trim();
type HeaderAliases = {
  columns: AliasSets;
  unsupported: ReadonlySet<string>;
  all: ReadonlySet<string>;
};

function mapHeader(cells: readonly string[], columns: readonly PastedRowsColumn<unknown>[], aliases: AliasSets): Header {
  const keys = cells.map(headerKey);
  if (!keys.some(key => key !== '' && aliases.some(names => names.has(key)))) return { kind: 'positional' };
  const sources = new Map<number, number>();
  for (const [source, key] of keys.entries()) {
    if (key === '') continue;
    const matches = aliases.flatMap((names, column) => names.has(key) ? [column] : []);
    const [column] = matches;
    const cell = cells[source] ?? '';
    if (column === undefined || matches.length > 1) return { kind: 'unknownHeader', cell };
    if (sources.has(column)) return { kind: 'duplicateHeader', cell };
    sources.set(column, source);
  }
  const missing = columns.find((column, index) => column.required && !sources.has(index));
  if (missing) return { kind: 'missingHeader', cell: missing.label };
  return { kind: 'mapped', sources };
}

function headerCellIndex(cells: readonly string[], vocabulary: ReadonlySet<string>): number {
  return cells.findIndex(cell => {
    const key = headerKey(cell ?? '');
    return key !== '' && vocabulary.has(key);
  });
}

function inspect<Value>(
  rows: readonly DraftRow[],
  columns: readonly PastedRowsColumn<Value>[],
  vocabulary: ReadonlySet<string> | undefined,
  t: ReturnType<typeof useMessages<keyof typeof messages>>,
) {
  const errors: PastedRowError[] = [];
  const valid: (Value | string)[][] = [];
  for (const [index, row] of rows.entries()) {
    const values: (Value | string)[] = [];
    const before = errors.length;
    if (row.cells.length === 0) continue;
    const headerCell = vocabulary ? headerCellIndex(row.cells, vocabulary) : -1;
    if (headerCell >= 0) {
      errors.push({ row: index + 1, column: headerCell, message: t('headerRow') });
      continue;
    }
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
  ref, columns, unsupportedHeaders, maxRows, label, describedBy, onChange, initialRows, onDraftChange, disabled = false,
}: PastedRowsInputProps<Value>) {
  const t = useMessages(messages);
  const id = useId();
  const nextId = useRef(Math.max(1, initialRows?.length ?? 0));
  const plainPaste = useRef(false);
  const [rows, setRows] = useState<DraftRow[]>(() => initialRows?.length
    ? initialRows.map((cells, id) => ({ id, cells: cells.map(singleLine) })) : [{ id: 0, cells: [] }]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const table = useRef<HTMLTableElement>(null);
  const unsupportedAliases = unsupportedHeaders?.aliases;
  const aliases = useMemo<HeaderAliases | null>(() => {
    if (!unsupportedAliases?.length && !columns.some(column => column.headerAliases !== undefined)) return null;
    const byColumn = columns.map(column => new Set([column.label, ...(column.headerAliases ?? [])].map(headerKey)));
    const unsupported = new Set((unsupportedAliases ?? []).map(headerKey).filter(Boolean));
    const all = new Set([...unsupported, ...byColumn.flatMap(names => [...names])]);
    return { columns: byColumn, unsupported, all };
  }, [columns, unsupportedAliases]);
  const { errors } = inspect(rows, columns, aliases?.all, t);
  const errorsByRow = new Map<number, PastedRowError[]>();
  for (const error of errors) {
    const existing = errorsByRow.get(error.row);
    if (existing) existing.push(error);
    else errorsByRow.set(error.row, [error]);
  }
  const noticeCount = notice?.kind === 'rowErrors' ? errorsByRow.size : columns.length;
  const noticeCell = notice && 'cell' in notice ? notice.cell : '';
  const noticeText = notice?.kind === 'unsupportedHeader'
    ? unsupportedHeaders?.message(notice.cell)
    : notice && t(notice.kind, { cap: maxRows, count: noticeCount, cell: noticeCell });
  useImperativeHandle(ref, () => ({
    focusFirstCell() { table.current?.querySelector('input')?.focus(); },
    reportErrors() {
      const firstErrorCell = table.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]');
      if (!firstErrorCell) {
        if (!notice || !('cell' in notice)) return false;
        table.current?.querySelector('input')?.focus();
        return true;
      }
      firstErrorCell.focus();
      setNotice({ kind: 'rowErrors' });
      return true;
    },
  }), [notice]);

  function update(next: DraftRow[]) {
    setNotice(null);
    setRows(next);
    const result = inspect(next, columns, aliases?.all, t);
    onChange(result.valid, result.errors);
    onDraftChange?.(next.map(row => Array.from(row.cells, cell => cell ?? '')));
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
    const availableRows = maxRows - row;
    const parseRows = aliases ? availableRows + 1 : availableRows;
    const incoming = clipboardRows(event.clipboardData, parseRows);
    const plain = incoming.kind === 'plain';
    if (!plain && incoming.kind !== 'rows') {
      event.preventDefault();
      setNotice({ kind: incoming.kind });
      return;
    }
    const first = plain ? [event.clipboardData.getData('text/plain')] : incoming.rows[0];
    const unsupportedAliases = aliases?.unsupported;
    const unsupported = unsupportedAliases?.size ? first?.find(cell => unsupportedAliases.has(headerKey(cell))) : undefined;
    if (unsupported !== undefined) {
      event.preventDefault();
      setNotice({ kind: 'unsupportedHeader', cell: unsupported.trim() });
      return;
    }
    if (plain) return;
    event.preventDefault();
    const header = aliases && first ? mapHeader(first, columns, aliases.columns) : { kind: 'positional' } as const;
    if ('cell' in header) {
      setNotice(header);
      return;
    }
    const pasted = header.kind === 'mapped' ? incoming.rows.slice(1) : incoming.rows;
    if (pasted.length === 0) {
      setNotice(null);
      return;
    }
    if (pasted.length > availableRows) {
      setNotice({ kind: 'oversized' });
      return;
    }
    if (header.kind === 'mapped') {
      const mappedSources = new Set(header.sources.values());
      for (const cells of pasted) {
        const unmapped = cells.find((cell, index) => cell.trim() !== '' && !mappedSources.has(index));
        if (unmapped !== undefined) {
          setNotice({ kind: 'unknownHeader', cell: unmapped });
          return;
        }
      }
    } else if (pasted.some(cells => cells.length + column > columns.length)) {
      setNotice({ kind: 'extraColumns' });
      return;
    }
    const next = [...rows];
    for (const [offset, cells] of pasted.entries()) {
      const at = row + offset;
      const target = next[at] ?? { id: nextId.current++, cells: [] };
      const merged = [...target.cells];
      if (header.kind === 'mapped') {
        for (const [destination, source] of header.sources) merged[destination] = singleLine(cells[source] ?? '');
      } else {
        cells.forEach((cell, index) => { merged[column + index] = singleLine(cell); });
      }
      next[at] = { ...target, cells: merged };
    }
    update(next);
  }

  return <div className="grid min-w-0 gap-2" onKeyDown={keyDown} onKeyUp={() => { plainPaste.current = false; }}
    onBlur={() => { plainPaste.current = false; }}>
    <div className="overflow-x-auto rounded-md border border-border-subtle">
      <table ref={table} aria-label={label} aria-describedby={describedBy} style={compactRow} className="w-full table-fixed border-separate border-spacing-0 text-sm">
        <colgroup>{columns.map((_, index) => <col key={index} />)}<col className="w-8" /></colgroup>
        <thead className="bg-surface-sunken text-left text-text-secondary">
          <tr>{columns.map((column, index) => <th key={index} scope="col" className="t-table-header h-(--ap-table-row-h) border-r border-border-control px-2.5">
            {column.label}{column.required && <span className="ml-1 text-xs text-text-secondary">{t('requiredMark')}</span>}
          </th>)}<td /></tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const rowErrors = errorsByRow.get(index + 1) ?? [];
            return <RowCells key={row.id} row={row} index={index} prefix={id} columns={columns} errors={rowErrors}
              hint={rows.length === 1 && row.cells.length === 0 ? t('hint') : undefined}
              disabled={disabled} removeLabel={t('remove', { row: index + 1 })}
              onRemove={() => {
                const next = rows.filter(item => item.id !== row.id);
                update(next.length > 0 ? next : [{ id: nextId.current++, cells: [] }]);
              }}
              onPaste={(event, col) => paste(event, index, col)}
              onCell={(col, value) => update(rows.map(item => {
                if (item.id !== row.id) return item;
                const cells = [...item.cells];
                cells[col] = singleLine(value);
                return { ...item, cells };
              }))} />;
          })}
        </tbody>
      </table>
    </div>
    <Button type="button" variant="secondary" size="toolbar" className="justify-self-start"
      disabled={disabled || rows.length >= maxRows} onClick={() => update([...rows, { id: nextId.current++, cells: [] }])}>{t('add')}</Button>
    <p role="status" aria-live="polite" className={notice ? 'text-sm text-text-secondary' : 'sr-only'}>
      {noticeText}
    </p>
  </div>;
}

function RowCells({ row, index, prefix, columns, errors, hint, disabled, removeLabel, onRemove, onPaste, onCell }: {
  row: DraftRow;
  index: number;
  prefix: string;
  columns: readonly PastedRowsColumn<unknown>[];
  errors: readonly PastedRowError[];
  hint?: string | undefined;
  disabled: boolean;
  removeLabel: string;
  onRemove(): void;
  onPaste(event: ClipboardEvent, column: number): void;
  onCell(column: number, value: string): void;
}) {
  return <>
    <tr>
      {columns.map((column, col) => {
        const error = errors.some(issue => issue.column === col);
        return <td key={col} className="border-t border-r border-border-control p-0"><input type="text"
          className="block h-(--ap-table-row-h) w-full min-w-0 border border-transparent bg-transparent px-2.5 text-text-primary placeholder:text-text-muted aria-invalid:border-accent-danger focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:text-text-muted"
          aria-label={`${index + 1} · ${column.label}`}
          placeholder={col === 0 ? hint : undefined} value={row.cells[col] ?? ''} disabled={disabled} aria-required={column.required} aria-invalid={error}
          aria-describedby={error ? `${prefix}-${row.id}-${col}` : undefined}
          onChange={event => onCell(col, event.target.value)} onPaste={event => onPaste(event, col)} /></td>;
      })}
      <td className="border-t border-border-control p-0 text-center"><Button type="button" variant="ghost" size="icon-xs" aria-label={removeLabel} title={removeLabel} disabled={disabled} onClick={onRemove}>
        <Trash2 className="size-4" aria-hidden />
      </Button></td>
    </tr>
    {errors.length > 0 && <tr><td colSpan={columns.length + 1} className="border-t border-border-subtle px-2.5 py-0.5 text-xs text-text-danger-label">
      {errors.map((error, position) => <span key={error.column}>{position > 0 && ' · '}<span id={`${prefix}-${row.id}-${error.column}`}>{error.message}</span></span>)}
    </td></tr>}
  </>;
}
