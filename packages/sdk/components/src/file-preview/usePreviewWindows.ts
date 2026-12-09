import type { FilePreviewErrorCode, FilePreviewRequest, FilePreviewWindow } from '@ap/contracts';
import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';

export type FilePreviewFetch = (request: FilePreviewRequest, signal: AbortSignal) =>
  Promise<FilePreviewWindow | FilePreviewErrorCode | 'forbidden'>;

export type PreviewRefusal = 'preview.not_found' | 'forbidden';

export function isPreviewRefusal(result: Awaited<ReturnType<FilePreviewFetch>> | 'error'): result is PreviewRefusal {
  return result === 'preview.not_found' || result === 'forbidden';
}

export type PreviewOptions = Pick<FilePreviewRequest, 'sheet' | 'encoding' | 'delimiter'>;
export type PreviewRow = FilePreviewWindow['rows'][number];
type PreviewFormat = Omit<FilePreviewWindow, 'rows' | 'nextFrom' | 'resume'>;

export const WINDOW_ROWS = 100;
const CACHE_ROWS = 6 * WINDOW_ROWS;
const MIN_COLUMN_CH = 6;
// Leave horizontal panning room for a wide detail column in the preview dialog.
const MAX_COLUMN_CH = 128;
const CELL_PADDING_CH = 3;

export type PreviewPage = { from: number; start: number; count: number; first: number; last: number };
export type PreviewData = {
  format: PreviewFormat;
  pages: PreviewPage[];
  cache: ReadonlyMap<number, PreviewRow[]>;
  pinned: PreviewRow | undefined;
  initialColumnWidths: readonly number[];
  columnCount: number;
  count: number;
  nextFrom: number | null;
  resume: string | undefined;
  emptyWindow: boolean;
  includesSavedEnd: boolean;
};

type Read = { from: number; options: PreviewOptions; savedEnd?: number };
type Request = { from: number; options: PreviewOptions; page?: PreviewPage; resume?: string };
type Failure = Exclude<FilePreviewErrorCode, 'preview.not_found'> | 'error';
type State = {
  read: Read;
  data: PreviewData | null;
  displayFormat: PreviewFormat | null;
} & (
  | { phase: 'loading'; request: Request }
  | { phase: 'ready'; data: PreviewData }
  | { phase: 'failed'; request: Request; error: Failure }
  | { phase: 'unavailable' }
);

type Action =
  | { type: 'change'; options: PreviewOptions }
  | { type: 'next' }
  | { type: 'revisit'; page: PreviewPage }
  | { type: 'retry' }
  | { type: 'copy-header-refused'; read: Read; signal: AbortSignal }
  | { type: 'settled'; request: Request; signal: AbortSignal; result: FilePreviewWindow | FilePreviewErrorCode | 'forbidden' | 'error' };

function initialState(read: Read): State {
  return { read, request: read, displayFormat: null, data: null, phase: 'loading' };
}

function cacheRows(previous: PreviewData | null, from: number, rows: PreviewRow[]) {
  const cache = new Map(previous?.cache);
  if (!rows.length) return cache;
  cache.set(from, rows);
  let count = 0;
  for (const page of cache.values()) count += page.length;
  for (const [cursor, page] of cache) {
    if (count <= CACHE_ROWS) break;
    cache.delete(cursor);
    count -= page.length;
  }
  return cache;
}

function measureColumns(rows: readonly PreviewRow[]) {
  const widths: number[] = [];
  for (const { cells } of rows) {
    for (const [index, cell] of cells.entries()) {
      let width = widths[index] ?? MIN_COLUMN_CH;
      if (width === MAX_COLUMN_CH) continue;
      for (const line of cell.split(/\r\n|\r|\n/)) {
        width = Math.max(width, Math.min(MAX_COLUMN_CH, line.length + CELL_PADDING_CH));
      }
      widths[index] = width;
    }
  }
  return widths;
}

function appendWindow(read: Read, request: Request, previous: PreviewData | null, window: FilePreviewWindow): PreviewData {
  const { rows, nextFrom, resume, ...format } = { resume: undefined, ...window };
  const first = rows[0];
  const last = rows.at(-1);
  const start = previous?.count ?? 0;
  const previousFormat = previous?.format;
  const columnCount = rows.reduce((count, row) => Math.max(count, row.cells.length), previous?.columnCount ?? 0);
  return {
    format: {
      ...format,
      encodingReplaced: format.encodingReplaced || !!previousFormat?.encodingReplaced,
      truncated: {
        columns: format.truncated.columns || !!previousFormat?.truncated.columns,
        cells: format.truncated.cells || !!previousFormat?.truncated.cells,
      },
    },
    pages: first && last
      ? [...(previous?.pages ?? []), { from: request.from, start, count: rows.length, first: first.row, last: last.row }]
      : previous?.pages ?? [],
    cache: cacheRows(previous, request.from, rows),
    pinned: previous?.pinned ?? (first?.row === 1 ? first : undefined),
    initialColumnWidths: previous?.columnCount ? previous.initialColumnWidths : measureColumns(rows),
    columnCount,
    count: start + rows.length,
    nextFrom,
    resume: nextFrom === null ? undefined : resume ?? undefined,
    emptyWindow: rows.length === 0,
    includesSavedEnd: !!previous?.includesSavedEnd || rows.some(({ row }) => row === read.savedEnd),
  };
}

function validWindow(request: Request, previous: PreviewData | null, next: FilePreviewWindow): boolean {
  const { from, options, page } = request;
  if (options.sheet !== undefined && next.sheet !== options.sheet) return false;
  if (options.delimiter !== undefined && next.delimiter !== options.delimiter) return false;
  if (options.encoding !== undefined && next.encoding !== options.encoding) return false;
  if (previous && (next.sha256 !== previous.format.sha256 || next.format !== previous.format.format)) return false;
  if (next.rows.length > WINDOW_ROWS) return false;
  if (page && (next.rows.length !== page.count || next.rows[0]?.row !== page.first || next.rows.at(-1)?.row !== page.last)) return false;
  let lastRow = from - 1;
  for (const { row } of next.rows) {
    if (!Number.isSafeInteger(row) || row <= lastRow) return false;
    lastRow = row;
  }
  return next.nextFrom === null || (Number.isSafeInteger(next.nextFrom) && next.nextFrom > Math.max(from, lastRow));
}

function continueRead(state: State, from: number, target: Pick<Request, 'page' | 'resume'>): State {
  if (!state.data) return state;
  const { sheet, encoding, delimiter } = state.data.format;
  // Re-read with the interpretation accepted for this file, including auto-detected text settings.
  const options = sheet === null ? { encoding: encoding ?? undefined, delimiter: delimiter ?? undefined } : { sheet };
  return { ...state, phase: 'loading', request: { from, options, ...target } };
}

function unavailable(): State {
  return { read: { from: 1, options: {} }, phase: 'unavailable', data: null, displayFormat: null };
}

function reduceWindows(state: State, action: Action): State {
  switch (action.type) {
    case 'change':
      return state.phase === 'unavailable' ? state : {
        ...initialState({ from: 1, options: action.options }), displayFormat: state.displayFormat,
      };
    case 'next':
      return state.phase === 'ready' && state.data.nextFrom !== null
        ? continueRead(state, state.data.nextFrom, { resume: state.data.resume })
        : state;
    case 'revisit':
      return state.phase === 'ready' && !state.data.cache.has(action.page.from)
        ? continueRead(state, action.page.from, { page: action.page })
        : state;
    case 'retry':
      return state.phase === 'failed'
        ? { ...state, phase: 'loading', request: { ...state.request, resume: undefined } }
        : state;
    case 'copy-header-refused':
      return !action.signal.aborted && action.read === state.read ? unavailable() : state;
    case 'settled': {
      if (action.signal.aborted || state.phase !== 'loading' || action.request !== state.request) return state;
      const { result } = action;
      if (isPreviewRefusal(result)) return unavailable();
      if (typeof result === 'string') return { ...state, phase: 'failed', error: result };
      if (!validWindow(state.request, state.data, result)) return { ...state, phase: 'failed', error: 'error' };
      const data = state.request.page && state.data
        ? { ...state.data, cache: cacheRows(state.data, state.request.from, result.rows) }
        : appendWindow(state.read, state.request, state.data, result);
      return { read: state.read, phase: 'ready', data, displayFormat: data.format };
    }
  }
}

/** One cursor per accepted window preserves scroll positions without retaining its cells. */
export function pageAt(pages: readonly PreviewPage[], index: number): PreviewPage | undefined {
  let low = 0;
  let high = pages.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const page = pages[middle];
    if (!page) return undefined;
    if (index < page.start) high = middle - 1;
    else if (index >= page.start + page.count) low = middle + 1;
    else return page;
  }
  return undefined;
}

export function usePreviewWindows(attachmentId: string, fetchWindow: FilePreviewFetch, initialRead: Read) {
  const [state, dispatch] = useReducer(reduceWindows, initialRead, initialState);
  const pending = state.phase === 'loading' ? state.request : null;
  // A new callback can close over current caller data without reloading the same window.
  const fetch = useRef(fetchWindow);
  useLayoutEffect(() => { fetch.current = fetchWindow; }, [fetchWindow]);

  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load(request: Request) {
      let result: Awaited<ReturnType<FilePreviewFetch>> | 'error';
      try {
        const { from, options, resume } = request;
        result = await fetch.current({
          ...options, attachmentId, from, limit: WINDOW_ROWS, ...(resume === undefined ? {} : { resume }),
        }, signal);
        if (typeof result !== 'string' && result.attachmentId !== attachmentId) result = 'error';
      } catch {
        // Transport failures are visible and retry the same source window.
        result = 'error';
      }
      dispatch({ type: 'settled', request, signal, result });
    }
    void load(pending);
    return () => controller.abort();
  }, [attachmentId, pending]);

  return { state, dispatch };
}
