import { dataFileExtension, PREVIEW_DELIMITERS, PREVIEW_ENCODINGS, type RowReference } from '@ap/contracts';
import { formatFileSize, useMessages, usePlatformOptional } from '@ap/kernel';
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Tabs, TabsContent, TabsList, TabsTrigger,
} from '@ap/ui';
import { Copy, Download, FileText, Quote } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { pageFallbackTarget } from '../state/pageFocus';
import { copyWithClipboardEvent, hasAsyncClipboard, writeClipboard } from '../table/clipboard';
import { FilePreviewGrid } from './FilePreviewGrid';
import { FILE_PREVIEW_MESSAGES } from './messages';
import {
  isPreviewDelimiter, readInitialRange, selectedBounds, type FilePreviewInitialRange, type FilePreviewRange,
  type RowPickOptions, type RowPosition, type RowSelection,
} from './rowRange';
import { fetchCopyHeader, readCopyRows, serializePreviewRows, type CopyHeader } from './previewCopy';
import { WINDOW_ROWS, usePreviewWindows, type FilePreviewFetch, type PreviewOptions, type PreviewPage } from './usePreviewWindows';

type CitationSource = Pick<RowReference, 'attachmentId' | 'sha256'>;

export interface FilePreviewProps {
  file: { id: string; name: string; sizeBytes: number };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fetchWindow: FilePreviewFetch;
  formatHint?: 'text' | 'sheet';
  /** Allow copying preview rows as TSV and HTML. Defaults to true. */
  copyRows?: boolean;
  rowPicking?: { maxRows: number; onCite: (range: FilePreviewRange, source: CitationSource) => void };
  initialRange?: FilePreviewInitialRange;
}

function encodingLabel(encoding: (typeof PREVIEW_ENCODINGS)[number]) {
  return encoding === 'utf-8-bom' ? 'UTF-8 BOM' : encoding.toUpperCase();
}

type PreviewSelection =
  | (RowSelection & { origin: 'reference' })
  | { origin: 'user'; anchor: RowPosition; end: RowPosition };

type PreviewBodyProps = Omit<FilePreviewProps, 'open' | 'onOpenChange'> & { dialog: HTMLDivElement | null };

function PreviewBody({ file, fetchWindow, formatHint, copyRows = true, rowPicking, initialRange, dialog }: PreviewBodyProps) {
  const m = useMessages(FILE_PREVIEW_MESSAGES);
  const platform = usePlatformOptional();
  const clippedHintId = useId();
  const reference = readInitialRange(initialRange);
  const options: PreviewOptions = {};
  if (reference?.sheet != null) options.sheet = reference.sheet;
  if (isPreviewDelimiter(reference?.delimiter)) options.delimiter = reference.delimiter;
  const { state, dispatch } = usePreviewWindows(file.id, fetchWindow, {
    from: reference?.rowFrom ?? 1,
    options,
    savedEnd: reference?.rowTo,
  });
  const [selection, setSelection] = useState<PreviewSelection | null>(() =>
    reference ? { origin: 'reference', anchor: { row: reference.rowFrom }, end: { row: reference.rowTo } } : null);
  const [usingLocator, setUsingLocator] = useState(!!initialRange);
  const [showTextSettings, setShowTextSettings] = useState(false);
  const header = useRef<HTMLDivElement>(null);
  const denied = state.phase === 'unavailable';
  if (denied && selection) setSelection(null);
  const { displayFormat: format, data, read } = state;
  const { options: query } = read;
  const bounds = selection ? selectedBounds(selection) : null;
  const count = bounds ? bounds.rowTo - bounds.rowFrom + 1 : 0;
  const overLimit = !!rowPicking && count > rowPicking.maxRows;
  const initialSelection = selection?.origin === 'reference';
  const nextFrom = data?.nextFrom;
  const hasNext = nextFrom != null;
  const needsRange = initialSelection && !!bounds && nextFrom != null && nextFrom <= bounds.rowTo;
  const rangeLoaded = !!bounds && !!data && (
    selection?.origin === 'user' || (data.pages[0]?.first === bounds.rowFrom && data.includesSavedEnd)
  );
  const canCite = rangeLoaded && !overLimit;
  const selectable = copyRows || !!rowPicking;
  const downloadHref = data ? platform?.adapter.fileDownloadHref?.(file.id) : undefined;
  const [copyNote, setCopyNote] = useState<{ selection: PreviewSelection; text: string }>();
  const copyAttempt = useRef<AbortController | null>(null);
  const copyHeader = useRef<{ read: typeof read; header: CopyHeader } | undefined>(undefined);
  useLayoutEffect(() => () => {
    copyAttempt.current?.abort();
    copyHeader.current = undefined;
  }, [read, denied, copyRows]);
  const badLocator = !denied && usingLocator && (
    !reference || state.phase === 'failed' || (state.phase === 'ready' && initialSelection && !needsRange && !rangeLoaded)
  );
  const next = useCallback(() => dispatch({ type: 'next' }), [dispatch]);
  const revisit = useCallback((page: PreviewPage) => dispatch({ type: 'revisit', page }), [dispatch]);

  useEffect(() => {
    if (state.phase === 'ready' && hasNext && (needsRange || data?.emptyWindow)) next();
  }, [state.phase, hasNext, needsRange, next, nextFrom, data?.emptyWindow]);

  useLayoutEffect(() => {
    if (denied) header.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  }, [denied]);

  function change(nextQuery: PreviewOptions) {
    setSelection(null);
    setUsingLocator(false);
    dispatch({ type: 'change', options: nextQuery });
  }

  const pick = useCallback((end: RowPosition, { extend, from, modifier }: RowPickOptions) => {
    setUsingLocator(false);
    setSelection(current => {
      const modifiesCopy = copyRows && modifier;
      if (modifiesCopy && current?.anchor.row === end.row && current.end.row === end.row) return null;
      if (!extend && !modifiesCopy) return { origin: 'user', anchor: end, end };
      if (!current || (from && from.row !== current.end.row)) return { origin: 'user', anchor: from ?? end, end };
      // A citation opens its read at the saved anchor, the first position in the grid.
      const anchor = current.origin === 'user' ? current.anchor : { row: current.anchor.row, index: 0 };
      return { origin: 'user', anchor, end };
    });
  }, [copyRows]);

  function cite() {
    if (!rowPicking || !bounds || !data || !canCite) return;
    const { attachmentId, sha256, sheet, delimiter } = data.format;
    rowPicking.onCite({ ...bounds, sheet, delimiter }, { attachmentId, sha256 });
  }

  async function copy() {
    if (!copyRows || !selection || !bounds || !data) return;
    copyAttempt.current?.abort();
    const controller = new AbortController();
    copyAttempt.current = controller;
    const { signal } = controller;
    const announce = (text: string) => {
      if (!signal.aborted) setCopyNote({ selection, text });
    };

    const recordCount = selection.origin === 'user' ? Math.abs(selection.anchor.index - selection.end.index) + 1 : undefined;
    const rows = rangeLoaded ? readCopyRows(data, bounds, recordCount) : 'copyRowsUnavailable';
    if (rows === 'copyLimit') {
      const limit = m('copyLimit', { max: WINDOW_ROWS });
      announce(downloadHref ? `${limit} ${m('copyDownloadHint')}` : limit);
      return;
    }
    if (rows === 'copyRowsUnavailable') {
      announce(m(rows));
      return;
    }

    let fetchedHeader = copyHeader.current?.read === read ? copyHeader.current.header : undefined;
    const header = data.pinned ?? fetchedHeader?.row;
    const payload = header ? serializePreviewRows(header, rows) : fetchCopyHeader(data, fetchWindow, signal).then(first => {
      if (typeof first === 'string') dispatch({ type: 'copy-header-refused', read, signal });
      if (signal.aborted || !first || typeof first === 'string') throw new Error(m('copyHeaderUnavailable'));
      fetchedHeader = first;
      copyHeader.current = { read, header: first };
      return serializePreviewRows(first.row, rows);
    });
    const copied = () => {
      const status = [m('copied', { count: rows.length })];
      if (fetchedHeader?.truncated.columns) status.push(m('columns'));
      if (fetchedHeader?.truncated.cells) status.push(m('cells'));
      if (fetchedHeader?.encodingReplaced) status.push(m('replaced'));
      return status.join(' ');
    };
    const copyFailed = m('copyFailed');
    if (payload instanceof Promise) {
      announce(m('copyHeaderLoading'));
      void payload.catch(() => {}); // The clipboard can reject before consuming the header read.
    }

    let write: Promise<void> | undefined;
    if (hasAsyncClipboard()) {
      try {
        write = writeClipboard(payload);
      } catch (error) {
        if (!(error instanceof TypeError)) {
          announce(copyFailed);
          return;
        }
        // A synchronous ClipboardItem refusal can still use the copy event.
      }
    }
    try {
      if (write) {
        try {
          await write;
          await payload;
          announce(copied());
        } catch {
          await payload;
          announce(copyFailed);
        }
        return;
      }
      const loaded = payload instanceof Promise ? await payload : payload;
      // If the browser needs a fresh gesture after the header read, the next attempt uses the cached header.
      if (!signal.aborted) announce(copyWithClipboardEvent(loaded) ? copied() : copyFailed);
    } catch {
      announce(m('copyHeaderUnavailable'));
    }
  }

  const extension = dataFileExtension(file.name);
  const textHint = formatHint ?? (extension && extension !== '.xlsx' ? 'text' : undefined);
  const textFormat = format?.format === 'text' ? format : null;
  if (!showTextSettings && !format && !query.sheet && textHint === 'text' &&
    state.phase === 'failed' && state.error === 'preview.unsupported') {
    setShowTextSettings(true);
  }
  const canDecode = !denied && (textFormat || (!format && showTextSettings));
  const sheets = format?.sheets ?? [];
  // Radix uses tab values in DOM IDs. Sheet names can contain whitespace.
  const activeTab = sheets.findIndex(({ name }) => name === (query.sheet ?? format?.sheet));
  const rangeLabel = bounds && m('rowRange', { from: bounds.rowFrom, to: bounds.rowTo });
  const rowCount = data && read.from === 1 && data.nextFrom === null
    ? <span className="t-caption ml-auto shrink-0 tabular-nums">{m('rowCount', { count: data.count })}</span>
    : null;
  const hasRows = !!data && data.count > 0;
  const showClippedHint = selectable && hasRows;
  const grid = hasRows ? <FilePreviewGrid
    rows={data} dialog={dialog} selection={selection} onPick={selectable ? pick : undefined}
    onCopy={copyRows && bounds ? copy : undefined}
    copyModifiers={copyRows}
    rowDescriptionId={showClippedHint ? clippedHintId : undefined}
    revealRow={initialSelection ? reference?.rowFrom : undefined} hasNext={hasNext}
    phase={state.phase} onNext={next} onRevisit={revisit}
  /> : null;

  return <>
    <DialogHeader className="min-w-0 pr-8">
      <div ref={header} className="flex min-w-0 items-center gap-2">
        <FileText className="size-4 shrink-0 text-text-muted" aria-hidden />
        <DialogTitle className="min-w-0" title={denied ? undefined : file.name}>
          <span className="t-section-title block truncate break-keep">{denied ? m('title') : file.name}</span>
        </DialogTitle>
        {!denied && <DialogDescription className="shrink-0">
          <span className="t-caption">{formatFileSize(file.sizeBytes)}</span>
        </DialogDescription>}
        {downloadHref && <Button asChild variant="outline" size="toolbar" className="ml-auto shrink-0">
          <a href={downloadHref} download={file.name}><Download className="size-4" aria-hidden />{m('download')}</a>
        </Button>}
      </div>
    </DialogHeader>
    {canDecode && <div className="flex shrink-0 items-center gap-2">
      <Select value={query.encoding ?? 'auto'} onValueChange={value => {
        if (value === 'auto') change({ delimiter: query.delimiter });
        else {
          const encoding = PREVIEW_ENCODINGS.find(candidate => candidate === value);
          if (encoding) change({ ...query, encoding });
        }
      }}>
        <SelectTrigger density="compact" className="w-36" aria-label={m('encoding')}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="auto">{textFormat?.encoding ? m('encodingAuto', { encoding: encodingLabel(textFormat.encoding) }) : m('auto')}</SelectItem>
          {PREVIEW_ENCODINGS.map(encoding => <SelectItem key={encoding} value={encoding}>{encodingLabel(encoding)}</SelectItem>)}
        </SelectContent>
      </Select>
      <Select value={query.delimiter ?? textFormat?.delimiter ?? 'auto'} onValueChange={delimiter => {
        if (delimiter === 'auto') change({ encoding: query.encoding });
        else if (isPreviewDelimiter(delimiter)) change({ ...query, delimiter });
      }}>
        <SelectTrigger density="compact" className="w-24" aria-label={m('delimiter')}><SelectValue /></SelectTrigger>
        <SelectContent>
          {!textFormat && <SelectItem value="auto">{m('auto')}</SelectItem>}
          {PREVIEW_DELIMITERS.map(delimiter => <SelectItem key={delimiter} value={delimiter}>{m(delimiter)}</SelectItem>)}
        </SelectContent>
      </Select>
      {rowCount}
    </div>}
    {format?.format === 'sheet' ? <Tabs value={String(activeTab)} onValueChange={tab => {
      const sheet = sheets[Number(tab)];
      if (sheet) change({ sheet: sheet.name });
    }} className="flex min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2">
        <TabsList aria-label={m('sheets')} overflow="menu" moreLabel={m('moreSheets')} className="min-w-0 flex-1">
          {sheets.map(({ name }, index) => <TabsTrigger key={name} value={String(index)} className="break-keep">{name}</TabsTrigger>)}
        </TabsList>
        {rowCount}
      </div>
      {sheets.map(({ name }, index) => <TabsContent key={name} value={String(index)} tabIndex={-1}
        className="min-h-0 flex-col data-[state=active]:flex">
        {index === activeTab ? grid : null}
      </TabsContent>)}
    </Tabs> : grid}
    {state.phase === 'loading' && <p role="status" className="t-caption break-keep">{m('loading')}</p>}
    {denied && <DialogDescription role="alert" className="break-keep">
      <span className="t-caption">{m('preview.not_found')}</span>
    </DialogDescription>}
    {state.phase === 'failed' && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 break-keep text-text-danger-label">
      <span className="t-caption">{m(state.error)}</span>
      {state.error !== 'preview.too_large' && <Button type="button" variant="outline" size="toolbar"
        onClick={() => dispatch({ type: 'retry' })}>{m('retry')}</Button>}
    </div>}
    {state.phase === 'ready' && nextFrom === null && !grid && <p role="status" className="t-caption break-keep">{m('empty')}</p>}
    {data && (data.format.truncated.columns || data.format.truncated.cells || data.format.encodingReplaced) &&
      <div role="status" className="t-caption flex shrink-0 flex-wrap gap-x-2 break-keep text-text-muted">
        {data.format.truncated.columns && <span>{m('columns')}</span>}
        {data.format.truncated.cells && <span>{m('cells')}</span>}
        {data.format.encodingReplaced && <span>{m('replaced')}</span>}
      </div>}
    {badLocator && <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 break-keep">
      <span className="t-caption">{m('rangeUnavailable')}</span>
      <Button type="button" variant="outline" size="toolbar" onClick={() => change({})}>{m('fromStart')}</Button>
    </div>}
    {(rowPicking || rangeLabel || (copyRows && hasRows)) && <DialogFooter className="shrink-0 sm:items-center">
      <div className="min-w-0 grow break-keep">
        <span aria-live="polite" className="t-caption tabular-nums">
          {rangeLabel && m('selection', { range: rangeLabel, count })}
          {!rangeLabel && !denied && m('pick')}
          {overLimit && <> {m('rangeLimit', { max: rowPicking.maxRows })}</>}
        </span>
        {showClippedHint && <span id={clippedHintId} className="t-caption ml-2 text-text-muted">{m('clippedHint')}</span>}
        {copyRows && <span aria-live="polite" className="t-caption block">
          {!denied && copyNote?.selection === selection && copyNote.text}
        </span>}
      </div>
      {rowPicking && <Button type="button" size="sm" disabled={!canCite} onClick={cite}>
        <Quote className="size-4" aria-hidden />{m('cite')}
      </Button>}
      {copyRows && !denied && <Button type="button" variant="outline" size="sm" disabled={!bounds || !data} onClick={() => void copy()}>
        <Copy className="size-4" aria-hidden />{m('copy')}
      </Button>}
    </DialogFooter>}
  </>;
}

type FocusReturn = { opener: HTMLElement; surfaces: readonly HTMLElement[] };

/** Read while the opener is attached: once removed, it no longer knows what it was in. Nearest surface first, the page last. */
function captureFocusReturn(opener: Element | null): FocusReturn | null {
  if (!(opener instanceof HTMLElement) || opener === opener.ownerDocument.body) return null;
  const surfaces: HTMLElement[] = [];
  const selector = '[role="region"][tabindex], [role="tabpanel"][tabindex], [role="dialog"][tabindex]';
  for (let node = opener.closest<HTMLElement>(selector); node; node = node.parentElement?.closest<HTMLElement>(selector) ?? null) {
    surfaces.push(node);
  }
  const page = pageFallbackTarget(opener);
  return { opener, surfaces: page ? [...surfaces, page] : surfaces };
}

function canHoldFocus(element: HTMLElement) {
  return element.isConnected && !element.closest('[hidden], [inert], :disabled');
}

/** The dialog itself returns focus to a live opener. This covers only an opener that cannot take it. */
function focusSurfaceOfLostOpener({ opener, surfaces }: FocusReturn) {
  const { activeElement, body } = opener.ownerDocument;
  if ((activeElement && activeElement !== body) || canHoldFocus(opener)) return;
  surfaces.find(canHoldFocus)?.focus({ preventScroll: true });
}

export function FilePreview({ open, onOpenChange, initialRange, ...preview }: FilePreviewProps) {
  const m = useMessages(FILE_PREVIEW_MESSAGES);
  const [dialog, setDialog] = useState<HTMLDivElement | null>(null);
  const focusReturn = useRef<FocusReturn | null>(null);
  const { id } = preview.file;
  const { sheet, delimiter, rowFrom, rowTo } = initialRange ?? {};
  const sessionKey = JSON.stringify([id, sheet, delimiter, rowFrom, rowTo]);
  return <Dialog open={open} onOpenChange={onOpenChange}>
    {open && <DialogContent ref={setDialog} closeLabel={m('close')} className="flex max-h-[80vh] max-w-5xl flex-col gap-3"
      onOpenAutoFocus={event => {
        focusReturn.current = captureFocusReturn(document.activeElement);
        if (event.target instanceof HTMLElement) {
          event.preventDefault();
          event.target.focus({ preventScroll: true });
        }
      }}
      onCloseAutoFocus={() => { if (focusReturn.current) focusSurfaceOfLostOpener(focusReturn.current); }}>
      <PreviewBody key={sessionKey} {...preview} initialRange={initialRange} dialog={dialog} />
    </DialogContent>}
  </Dialog>;
}
