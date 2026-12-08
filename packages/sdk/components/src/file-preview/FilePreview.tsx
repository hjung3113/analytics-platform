import { useMessages } from '@ap/kernel';
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Tabs, TabsContent, TabsList, TabsTrigger,
} from '@ap/ui';
import { FileText, Quote } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { FilePreviewGrid } from './FilePreviewGrid';
import { FILE_PREVIEW_MESSAGES } from './messages';
import { readInitialRange, selectedBounds, type FilePreviewInitialRange, type FilePreviewRange, type RowSelection } from './rowRange';
import { isPreviewDelimiter, PREVIEW_DELIMITERS, PREVIEW_ENCODINGS, usePreviewWindows, type FilePreviewFetch, type PreviewOptions } from './usePreviewWindows';

export interface FilePreviewProps {
  file: { id: string; name: string; sizeBytes: number };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fetchWindow: FilePreviewFetch;
  rowPicking?: { maxRows: number; onCite: (range: FilePreviewRange) => void };
  initialRange?: FilePreviewInitialRange;
}

const BYTES_PER_KIB = 1024;
function formatFileSize(bytes: number): string {
  if (bytes < BYTES_PER_KIB) return `${bytes} B`;
  const kib = bytes / BYTES_PER_KIB;
  if (kib < BYTES_PER_KIB) return `${Number(kib.toFixed(1))} KB`;
  return `${Number((kib / BYTES_PER_KIB).toFixed(1))} MB`;
}

function encodingLabel(encoding: (typeof PREVIEW_ENCODINGS)[number]) {
  return encoding === 'utf-8-bom' ? 'UTF-8 BOM' : encoding.toUpperCase();
}

type PreviewSelection = RowSelection & { origin: 'reference' | 'user' };

function PreviewBody({ file, fetchWindow, rowPicking, initialRange }: Omit<FilePreviewProps, 'open' | 'onOpenChange'>) {
  const m = useMessages(FILE_PREVIEW_MESSAGES);
  const reference = readInitialRange(initialRange);
  const options = reference?.sheet != null ? { sheet: reference.sheet } : { delimiter: reference?.delimiter ?? undefined };
  const { state, dispatch } = usePreviewWindows(file.id, fetchWindow, {
    from: reference?.rowFrom ?? 1,
    options: reference ? options : {},
  });
  const [selection, setSelection] = useState<PreviewSelection | null>(() =>
    reference ? { origin: 'reference', anchor: reference.rowFrom, end: reference.rowTo } : null);
  const { format, window, options: query } = state;
  const bounds = selection ? selectedBounds(selection) : null;
  const count = bounds ? bounds.rowTo - bounds.rowFrom + 1 : 0;
  const overLimit = !!rowPicking && count > rowPicking.maxRows;
  const initialSelection = selection?.origin === 'reference';
  const nextFrom = window?.nextFrom;
  const hasNext = nextFrom != null && state.phase !== 'failed';
  const needsRange = initialSelection && bounds && nextFrom != null && nextFrom <= bounds.rowTo;
  const rangeLoaded = !!bounds && !!window?.rows.some(({ row }) => row === bounds.rowFrom)
    && window.rows.some(({ row }) => row === bounds.rowTo);
  const unavailable = (initialRange && !reference) || (initialSelection && state.phase === 'ready' && !needsRange && !rangeLoaded);
  const next = useCallback(() => dispatch({ type: 'next' }), [dispatch]);

  useEffect(() => {
    if (state.phase === 'ready' && needsRange) next();
  }, [state.phase, needsRange, next, nextFrom]);

  function change(nextQuery: PreviewOptions) {
    setSelection(null);
    dispatch({ type: 'change', options: nextQuery });
  }

  const pick = useCallback((row: number, { extend, from }: { extend: boolean; from?: number }) => {
    setSelection(current => {
      if (!extend) return { origin: 'user', anchor: row, end: row };
      const anchor = current && (from === undefined || from === current.end) ? current.anchor : from ?? row;
      return { origin: 'user', anchor, end: row };
    });
  }, []);

  function cite() {
    if (!rowPicking || !bounds || !window || !rangeLoaded || overLimit) return;
    if (window.format === 'sheet') rowPicking.onCite({ ...bounds, sheet: window.sheet, delimiter: null });
    else rowPicking.onCite({ ...bounds, sheet: null, delimiter: window.delimiter });
  }

  const sheets = format?.sheets ?? [];
  // Radix uses tab values in DOM IDs. Sheet names can contain whitespace.
  const activeTab = sheets.findIndex(({ name }) => name === (query.sheet ?? format?.sheet));
  const rangeLabel = bounds && m('rowRange', { from: bounds.rowFrom, to: bounds.rowTo });
  const grid = window?.rows.length ? <FilePreviewGrid
    rows={window.rows} selection={selection} onPick={rowPicking ? pick : undefined}
    revealRow={initialSelection ? reference?.rowFrom : undefined} hasNext={hasNext} onNext={next}
  /> : null;

  return <>
    <DialogHeader className="min-w-0 pr-8">
      <div className="flex min-w-0 items-center gap-2">
        <FileText className="size-4 shrink-0 text-text-muted" aria-hidden />
        <DialogTitle className="min-w-0" title={file.name}>
          <span className="t-section-title block truncate break-keep">{file.name}</span>
        </DialogTitle>
        <DialogDescription className="shrink-0">
          <span className="t-caption">{formatFileSize(file.sizeBytes)}</span>
        </DialogDescription>
      </div>
    </DialogHeader>
    {format?.format === 'text' && <div className="flex shrink-0 items-center gap-2">
      <Select value={query.encoding ?? 'auto'} onValueChange={value => {
        if (value === 'auto') change({ delimiter: query.delimiter });
        else {
          const encoding = PREVIEW_ENCODINGS.find(candidate => candidate === value);
          if (encoding) change({ ...query, encoding });
        }
      }}>
        <SelectTrigger density="compact" className="w-36" aria-label={m('encoding')}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="auto">{m('encodingAuto', { encoding: encodingLabel(format.encoding) })}</SelectItem>
          {PREVIEW_ENCODINGS.map(encoding => <SelectItem key={encoding} value={encoding}>{encodingLabel(encoding)}</SelectItem>)}
        </SelectContent>
      </Select>
      <Select value={query.delimiter ?? format.delimiter} onValueChange={delimiter => {
        if (isPreviewDelimiter(delimiter)) change({ ...query, delimiter });
      }}>
        <SelectTrigger density="compact" className="w-24" aria-label={m('delimiter')}><SelectValue /></SelectTrigger>
        <SelectContent>
          {PREVIEW_DELIMITERS.map(delimiter => <SelectItem key={delimiter} value={delimiter}>{m(delimiter)}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>}
    {format?.format === 'sheet' ? <Tabs value={String(activeTab)} onValueChange={tab => {
      const sheet = sheets[Number(tab)];
      if (sheet) change({ sheet: sheet.name });
    }} className="flex min-h-0 flex-col">
      <TabsList aria-label={m('sheets')} className="shrink-0">
        {sheets.map(({ name }, index) => <TabsTrigger key={name} value={String(index)} className="break-keep">{name}</TabsTrigger>)}
      </TabsList>
      {sheets.map(({ name }, index) => <TabsContent key={name} value={String(index)} tabIndex={-1}
        className="min-h-0 flex-col data-[state=active]:flex">
        {index === activeTab ? grid : null}
      </TabsContent>)}
    </Tabs> : grid}
    {state.phase === 'loading' && <p role="status" className="t-caption break-keep">{m('loading')}</p>}
    {state.phase === 'failed' && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 break-keep text-text-danger-label">
      <span className="t-caption">{m(state.error)}</span>
      {state.error !== 'preview.too_large' && <Button type="button" variant="outline" size="toolbar"
        onClick={() => dispatch({ type: 'retry' })}>{m('retry')}</Button>}
    </div>}
    {state.phase === 'ready' && !grid && <p role="status" className="t-caption break-keep">{m('empty')}</p>}
    {window && (window.truncated.columns || window.truncated.cells || window.encodingReplaced) &&
      <div role="status" className="t-caption flex shrink-0 flex-wrap gap-x-2 break-keep text-text-muted">
        {window.truncated.columns && <span>{m('columns')}</span>}
        {window.truncated.cells && <span>{m('cells')}</span>}
        {window.encodingReplaced && <span>{m('replaced')}</span>}
      </div>}
    {unavailable && <p role="status" className="t-caption break-keep">{m('rangeUnavailable')}</p>}
    {(rowPicking || rangeLabel) && <DialogFooter className="shrink-0 sm:items-center">
      <span aria-live="polite" className="t-caption grow break-keep tabular-nums">
        {rangeLabel ? m('selection', { range: rangeLabel, count }) : m('pick')}
        {overLimit && <> {m('rangeLimit', { max: rowPicking.maxRows })}</>}
      </span>
      {rowPicking && <Button type="button" size="sm" disabled={!rangeLoaded || overLimit} onClick={cite}>
        <Quote className="size-4" aria-hidden />{m('cite')}
      </Button>}
    </DialogFooter>}
  </>;
}

export function FilePreview({ open, onOpenChange, initialRange, ...preview }: FilePreviewProps) {
  const m = useMessages(FILE_PREVIEW_MESSAGES);
  const { id } = preview.file;
  const { sheet, delimiter, rowFrom, rowTo } = initialRange ?? {};
  const sessionKey = JSON.stringify([id, sheet, delimiter, rowFrom, rowTo]);
  return <Dialog open={open} onOpenChange={onOpenChange}>
    {open && <DialogContent closeLabel={m('close')} className="flex max-h-[80vh] max-w-5xl flex-col gap-3"
      onOpenAutoFocus={event => {
        if (event.target instanceof HTMLElement) {
          event.preventDefault();
          event.target.focus({ preventScroll: true });
        }
      }}>
      <PreviewBody key={sessionKey} {...preview} initialRange={initialRange} />
    </DialogContent>}
  </Dialog>;
}
