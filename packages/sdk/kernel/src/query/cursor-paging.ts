import { useCallback, useEffect, useLayoutEffect, useReducer } from 'react';
import { isAnswered, type ApiResponse, type EndpointSpec } from '@ap/contracts';
import { useEndpointRefreshEpoch, useMenuFetch, usePlatformQuery, type QueryState } from './query';

/**
 * Previous/next paging over opaque server cursors for a protected list (#3549). Domain-blind: the menu names its cursor
 * stacks (one per independently paged list in the same response), its filters and its copy.
 *
 * - Each step (next, previous, restart, retry) is a new read: the caller keys its read component on `readKey`, so a page
 *   is never shown from an earlier answer, including while the new read is paused offline.
 * - `forbidden` is fail-closed: the page shows its denied state until `retry`, and ignores paging until then.
 * - An invalid cursor (`cursor_invalid`, the platform API's code for an expired, tampered or foreign cursor) restarts every
 *   stack at page 1 once, and `cursorResetNotice` stays set until a later step, so the page can say why it is on page 1.
 */
export type CursorPagingState<S extends string> = {
  stacks: Readonly<Record<S, readonly string[]>>;
  read: number;
  denied: boolean;
  cursorResetNotice: boolean;
};

export type CursorPagingEvent<S extends string> =
  | { type: 'next'; stack: S; cursor: string }
  | { type: 'prev'; stack: S }
  | { type: 'restart' }
  | { type: 'denied'; read: number }
  | { type: 'cursorInvalid'; read: number }
  | { type: 'retry' };

const emptyStacks = <S extends string>(names: readonly S[]) =>
  Object.fromEntries(names.map(name => [name, []])) as unknown as Record<S, readonly string[]>;

export function initialCursorPaging<S extends string>(names: readonly S[]): CursorPagingState<S> {
  return { stacks: emptyStacks(names), read: 0, denied: false, cursorResetNotice: false };
}

const cleared = <S extends string>(stacks: Readonly<Record<S, readonly string[]>>) =>
  emptyStacks(Object.keys(stacks) as S[]);

/** The paging state machine, pure. `denied` and `cursorInvalid` carry the read they answered, so a late answer of an earlier read is ignored. */
export function stepCursorPaging<S extends string>(state: CursorPagingState<S>, event: CursorPagingEvent<S>): CursorPagingState<S> {
  if (event.type === 'denied') {
    return event.read === state.read && !state.denied ? { ...state, denied: true, cursorResetNotice: false } : state;
  }
  // Same page again: a pending cursor-reset notice stays until that first page answers.
  if (event.type === 'retry') return { ...state, denied: false, read: state.read + 1 };
  if (state.denied) return state;
  switch (event.type) {
    case 'restart':
      return { ...state, stacks: cleared(state.stacks), cursorResetNotice: false, read: state.read + 1 };
    case 'next':
      return { ...state, stacks: { ...state.stacks, [event.stack]: [...state.stacks[event.stack], event.cursor] }, cursorResetNotice: false, read: state.read + 1 };
    case 'prev':
      return state.stacks[event.stack].length > 0
        ? { ...state, stacks: { ...state.stacks, [event.stack]: state.stacks[event.stack].slice(0, -1) }, cursorResetNotice: false, read: state.read + 1 }
        : state;
    case 'cursorInvalid':
      return event.read === state.read ? { ...state, stacks: cleared(state.stacks), cursorResetNotice: true, read: state.read + 1 } : state;
  }
}

export type CursorPaging<S extends string> = {
  /** The cursor to send for each stack; `undefined` on its first page. */
  cursor: Readonly<Record<S, string | undefined>>;
  /** 1-based page number of each stack. */
  page: Readonly<Record<S, number>>;
  /** Some stack is past its first page; only then is an invalid cursor a reason to restart. */
  paged: boolean;
  /** Key the read component on this: it changes on every step and on an invalidation of `endpoints`. */
  readKey: string;
  denied: boolean;
  cursorResetNotice: boolean;
  next: (stack: S, cursor: string) => void;
  prev: (stack: S) => void;
  /** Back to page 1 of every stack, for a changed filter or order. */
  restart: () => void;
  retry: () => void;
  /** For `useProtectedRead`: report this read's `forbidden` or invalid-cursor answer. */
  reportDenied: () => void;
  reportCursorInvalid: () => void;
};

export function useCursorPaging<S extends string>(stacks: readonly S[], { endpoints }: { endpoints: readonly string[] }): CursorPaging<S> {
  const [state, dispatch] = useReducer(stepCursorPaging<S>, stacks, initialCursorPaging);
  const refreshEpoch = useEndpointRefreshEpoch(endpoints);
  const { read } = state;
  const next = useCallback((stack: S, cursor: string) => dispatch({ type: 'next', stack, cursor }), []);
  const prev = useCallback((stack: S) => dispatch({ type: 'prev', stack }), []);
  const restart = useCallback(() => dispatch({ type: 'restart' }), []);
  const retry = useCallback(() => dispatch({ type: 'retry' }), []);
  const reportDenied = useCallback(() => dispatch({ type: 'denied', read }), [read]);
  const reportCursorInvalid = useCallback(() => dispatch({ type: 'cursorInvalid', read }), [read]);
  const names = Object.keys(state.stacks) as S[];
  const cursor = Object.fromEntries(names.map(name => [name, state.stacks[name].at(-1)])) as Record<S, string | undefined>;
  const page = Object.fromEntries(names.map(name => [name, state.stacks[name].length + 1])) as Record<S, number>;
  return {
    cursor, page, paged: names.some(name => state.stacks[name].length > 0), readKey: `${read}:${refreshEpoch}`,
    denied: state.denied, cursorResetNotice: state.cursorResetNotice,
    next, prev, restart, retry, reportDenied, reportCursorInvalid,
  };
}

/** What a protected read shows: nothing (it reported denied or an invalid cursor), loading, a failed answer, or the data. */
export type ProtectedRead<T> =
  | { status: 'hidden' }
  | { status: 'loading' }
  | { status: 'error'; response: ApiResponse<T> }
  | { status: 'answered'; data: T };

export type ProtectedReadOptions<T> = {
  /** The data an `empty` answer without data stands for. */
  empty: T;
  /** The failed answer's message that means the cursor is no longer accepted. Default `cursor_invalid`. */
  invalidCursorMessage?: string;
};

/** Classifies one read's state, pure. A `refreshing` state counts as loading: a protected read never shows a kept earlier answer. */
export function classifyProtectedRead<T>(
  query: Pick<QueryState<T>, 'status' | 'response'>, paged: boolean, { empty, invalidCursorMessage = 'cursor_invalid' }: ProtectedReadOptions<T>,
): ProtectedRead<T> & { denied: boolean; cursorInvalid: boolean } {
  const response = query.status === 'refreshing' ? undefined : query.response ?? undefined;
  const answered = response ? isAnswered(response.outcome) : false;
  const denied = response?.outcome === 'forbidden';
  const cursorInvalid = paged && response?.outcome === 'error' && response.message === invalidCursorMessage;
  if (denied || cursorInvalid) return { status: 'hidden', denied, cursorInvalid };
  if (!response) return { status: 'loading', denied, cursorInvalid };
  const data = response.outcome === 'empty' ? (response.data ?? empty) : response.data;
  if (!answered || data === null || data === undefined) return { status: 'error', response, denied, cursorInvalid };
  return { status: 'answered', data, denied, cursorInvalid };
}

/**
 * One protected read of `spec` for the current paging step. Mount it in a component keyed on `paging.readKey`; it reports
 * `forbidden` and an invalid cursor back to `paging` and returns what to show.
 */
export function useProtectedRead<P, T>(
  spec: EndpointSpec<P, T>,
  params: P,
  paging: Pick<CursorPaging<string>, 'paged' | 'reportDenied' | 'reportCursorInvalid'>,
  options: ProtectedReadOptions<T>,
): ProtectedRead<T> {
  const { ready, fetch } = useMenuFetch(spec);
  const query = usePlatformQuery(signal => fetch(params, signal), { pageInputs: [spec.id, params], enabled: ready });
  const { denied, cursorInvalid, ...read } = classifyProtectedRead(query, paging.paged, options);
  const { reportDenied, reportCursorInvalid } = paging;
  useLayoutEffect(() => {
    if (denied) reportDenied();
  }, [denied, reportDenied]);
  useEffect(() => {
    if (cursorInvalid) reportCursorInvalid();
  }, [cursorInvalid, reportCursorInvalid]);
  return read;
}
