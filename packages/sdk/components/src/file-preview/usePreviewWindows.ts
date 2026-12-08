import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';

export const PREVIEW_ENCODINGS = ['utf-8', 'cp949', 'utf-8-bom'] as const;
export const PREVIEW_DELIMITERS = ['comma', 'tab', 'none'] as const;
type Encoding = (typeof PREVIEW_ENCODINGS)[number];
type Delimiter = (typeof PREVIEW_DELIMITERS)[number];
export type PreviewOptions = { sheet?: string; encoding?: Encoding; delimiter?: Delimiter };

// Structural wire types for the caller port. The SDK cannot depend on the server's schema package.
export type FilePreviewRequest = PreviewOptions & { attachmentId: string; from: number; limit: number };
type PreviewFields = {
  attachmentId: string;
  sha256: string;
  encodingReplaced: boolean;
  rows: { row: number; cells: string[] }[];
  nextFrom: number | null;
  truncated: { columns: boolean; cells: boolean };
};
type PreviewFormat =
  | { format: 'text'; encoding: Encoding; delimiter: Delimiter; sheet: null; sheets: { name: string }[] }
  | { format: 'sheet'; encoding: null; delimiter: null; sheet: string; sheets: { name: string }[] };
export type FilePreviewWindow = PreviewFields & PreviewFormat;
export type FilePreviewErrorCode = 'preview.too_large' | 'preview.timeout' | 'preview.unsupported' | 'preview.not_found';
export type FilePreviewFetch = (request: FilePreviewRequest, signal: AbortSignal) => Promise<FilePreviewWindow | FilePreviewErrorCode>;

const WINDOW_ROWS = 100;
export function isPreviewDelimiter(value: unknown): value is Delimiter {
  return PREVIEW_DELIMITERS.some(delimiter => delimiter === value);
}

type Request = { from: number; options: PreviewOptions };
type Failure = FilePreviewErrorCode | 'error';
type State = {
  request: Request;
  options: PreviewOptions;
  format: PreviewFormat | null;
  window: FilePreviewWindow | null;
} & ({ phase: 'loading' | 'ready' } | { phase: 'failed'; error: Failure });

type Action =
  | { type: 'change'; options: PreviewOptions }
  | { type: 'next' }
  | { type: 'retry' }
  | { type: 'settled'; request: Request; signal: AbortSignal; result: FilePreviewWindow | Failure };

function initialState(request: Request): State {
  return { request, options: request.options, format: null, window: null, phase: 'loading' };
}

function mergeWindows(previous: FilePreviewWindow | null, next: FilePreviewWindow): FilePreviewWindow {
  if (!previous) return next;
  return {
    ...next,
    rows: [...previous.rows, ...next.rows],
    encodingReplaced: previous.encodingReplaced || next.encodingReplaced,
    truncated: {
      columns: previous.truncated.columns || next.truncated.columns,
      cells: previous.truncated.cells || next.truncated.cells,
    },
  };
}

function validWindow(request: Request, previous: FilePreviewWindow | null, next: FilePreviewWindow): boolean {
  const { from, options } = request;
  if (options.sheet !== undefined && next.sheet !== options.sheet) return false;
  if (options.delimiter !== undefined && next.delimiter !== options.delimiter) return false;
  if (options.encoding !== undefined && next.encoding !== options.encoding) return false;
  if (previous && (next.sha256 !== previous.sha256 || next.format !== previous.format)) return false;
  let lastRow = from - 1;
  for (const { row } of next.rows) {
    if (!Number.isSafeInteger(row) || row <= lastRow) return false;
    lastRow = row;
  }
  return next.nextFrom === null || (Number.isSafeInteger(next.nextFrom) && next.nextFrom > Math.max(from, lastRow));
}

function reduceWindows(state: State, action: Action): State {
  switch (action.type) {
    case 'change':
      return { ...initialState({ from: 1, options: action.options }), format: state.format };
    case 'next': {
      if (state.phase !== 'ready' || !state.window || state.window.nextFrom === null) return state;
      const { sheet, encoding, delimiter, nextFrom } = state.window;
      // Continue with the exact sheet or text interpretation used for the rows above.
      const options = sheet === null ? { encoding, delimiter } : { sheet };
      return { ...state, request: { from: nextFrom, options }, phase: 'loading' };
    }
    case 'retry':
      return state.phase === 'failed' ? { ...state, phase: 'loading' } : state;
    case 'settled': {
      if (action.signal.aborted || action.request !== state.request) return state;
      const { result } = action;
      if (typeof result === 'string') return { ...state, phase: 'failed', error: result };
      if (!validWindow(state.request, state.window, result)) return { ...state, phase: 'failed', error: 'error' };
      const { rows: _rows, ...format } = result;
      return {
        ...state, phase: 'ready', window: mergeWindows(state.window, result),
        format,
      };
    }
  }
}

export function usePreviewWindows(attachmentId: string, fetchWindow: FilePreviewFetch, initialRequest: Request) {
  const [state, dispatch] = useReducer(reduceWindows, initialRequest, initialState);
  const pending = state.phase === 'loading' ? state.request : null;
  // A new callback can close over current caller data without reloading the same window.
  const fetch = useRef(fetchWindow);
  useLayoutEffect(() => { fetch.current = fetchWindow; }, [fetchWindow]);

  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load(request: Request) {
      let result: FilePreviewWindow | Failure;
      try {
        result = await fetch.current({ ...request.options, attachmentId, from: request.from, limit: WINDOW_ROWS }, signal);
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
