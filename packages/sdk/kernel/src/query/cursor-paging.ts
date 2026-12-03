import { useCallback, useEffect, useLayoutEffect, useReducer } from 'react';
import { isAnswered, type ApiResponse, type EndpointSpec } from '@ap/contracts';
import { jsonHash } from '../json-hash';
import { useEndpointRefreshEpoch, useMenuFetch, usePlatformQuery, type QueryState } from './query';

/**
 * Previous/next paging over opaque server cursors for a protected list (#3549, contract §17). Domain-blind: the menu names
 * its cursor stacks (one per independently paged list in the same response), its filters and its copy.
 *
 * - Every effective step (next, previous, restart, retry, an invalidation of `endpointIds`) starts a new read generation.
 *   The caller keys its read component on `readKey`, so a page is never shown from an earlier answer, also while the new
 *   read is paused offline. Reports from an earlier generation are ignored.
 * - `forbidden` is fail-closed: the list stays closed until `retry`, which reads the selected page again. A `restart`
 *   while closed clears the cursors and keeps the list closed, so the retry reads page 1 of the new filters.
 * - An invalid cursor (`cursor_invalid`, the platform API's code for an expired, tampered or foreign cursor) while any stack
 *   is past page 1 restarts every stack once and sets `cursorResetNotice`. The notice stays through a same-page retry
 *   and after the answer, until the next navigation, restart or denial.
 * - A change of `identity` (whatever else the cursors are bound to: Scope, an applied Context, a parent id) or of the
 *   stack roster starts over: page 1 of every stack, not closed, no notice.
 */
type State<S extends string> = {
  key: string;
  epoch: number;
  stacks: Readonly<Record<S, readonly string[]>>;
  read: number;
  denied: boolean;
  cursorResetNotice: boolean;
};

type Event<S extends string> =
  | { type: 'sync'; key: string; stacks: readonly S[]; epoch: number }
  | { type: 'next'; stack: S; cursor: string }
  | { type: 'prev'; stack: S }
  | { type: 'restart' }
  | { type: 'denied'; read: number }
  | { type: 'cursorInvalid'; read: number }
  | { type: 'retry' };

const emptyStacks = <S extends string>(names: readonly S[]) =>
  Object.fromEntries(names.map(name => [name, []])) as unknown as Record<S, readonly string[]>;

export function initialCursorPaging<S extends string>({ key, stacks, epoch }: { key: string; stacks: readonly S[]; epoch: number }, read = 0): State<S> {
  return { key, epoch, stacks: emptyStacks(stacks), read, denied: false, cursorResetNotice: false };
}

const cleared = <S extends string>(stacks: Readonly<Record<S, readonly string[]>>) => emptyStacks(Object.keys(stacks) as S[]);
const anyPaged = <S extends string>(stacks: Readonly<Record<S, readonly string[]>>) =>
  (Object.values(stacks) as readonly string[][]).some(stack => stack.length > 0);

/** The paging state machine, pure. `denied` and `cursorInvalid` carry the read generation they answered; any other is ignored. */
export function stepCursorPaging<S extends string>(state: State<S>, event: Event<S>): State<S> {
  switch (event.type) {
    case 'sync':
      if (event.key !== state.key) return initialCursorPaging(event, state.read + 1);
      return event.epoch === state.epoch ? state : { ...state, epoch: event.epoch, read: state.read + 1 };
    case 'denied':
      return event.read === state.read && !state.denied ? { ...state, denied: true, cursorResetNotice: false } : state;
    case 'retry':
      return { ...state, denied: false, read: state.read + 1 };
    case 'restart':
      // Closed: nothing is mounted; keep it closed and drop the cursors so the retry reads page 1 of the new filters.
      if (state.denied) return anyPaged(state.stacks) ? { ...state, stacks: cleared(state.stacks) } : state;
      return { ...state, stacks: cleared(state.stacks), cursorResetNotice: false, read: state.read + 1 };
    case 'next':
      if (state.denied) return state;
      return { ...state, stacks: { ...state.stacks, [event.stack]: [...state.stacks[event.stack], event.cursor] }, cursorResetNotice: false, read: state.read + 1 };
    case 'prev':
      if (state.denied || state.stacks[event.stack].length === 0) return state;
      return { ...state, stacks: { ...state.stacks, [event.stack]: state.stacks[event.stack].slice(0, -1) }, cursorResetNotice: false, read: state.read + 1 };
    case 'cursorInvalid':
      // Only past page 1: on page 1 an invalid cursor is the page's own error.
      if (state.denied || event.read !== state.read || !anyPaged(state.stacks)) return state;
      return { ...state, stacks: cleared(state.stacks), cursorResetNotice: true, read: state.read + 1 };
  }
}

export type CursorPaging<S extends string> = {
  /** The cursor to send for each stack; `undefined` on its first page. */
  cursor: Readonly<Record<S, string | undefined>>;
  /** 1-based page number of each stack. */
  page: Readonly<Record<S, number>>;
  /** Some stack is past its first page; only then is an invalid cursor a reason to restart. */
  paged: boolean;
  /** Key the read component on this: it changes with every read generation. */
  readKey: string;
  denied: boolean;
  cursorResetNotice: boolean;
  next: (stack: S, cursor: string) => void;
  prev: (stack: S) => void;
  /** Back to page 1 of every stack, for a changed filter or sort within the same identity. */
  restart: () => void;
  /** Read the selected page again; also the only way out of `denied`. */
  retry: () => void;
  /** For `useProtectedCursorRead`: report this generation's `forbidden` or invalid-cursor answer. */
  reportDenied: () => void;
  reportCursorInvalid: () => void;
};

export type CursorPagingOptions = {
  /** Every endpoint that serves this list: an invalidation of any of them starts a new read generation. */
  endpointIds: readonly string[];
  /** What the cursors are bound to besides the stacks (Scope, applied Context, a parent id). A change starts over. */
  identity?: unknown;
};

export function useCursorPaging<S extends string>(stacks: readonly S[], { endpointIds, identity = null }: CursorPagingOptions): CursorPaging<S> {
  const epoch = useEndpointRefreshEpoch(endpointIds);
  const key = jsonHash([stacks, identity]);
  const [stored, dispatch] = useReducer(stepCursorPaging<S>, { key, stacks, epoch }, initialCursorPaging<S>);
  // Identity, roster and invalidation are synced while rendering, so no render pairs a new identity with old cursors.
  const state = stepCursorPaging(stored, { type: 'sync', key, stacks, epoch });
  if (state !== stored) dispatch({ type: 'sync', key, stacks, epoch });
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
    cursor, page, paged: anyPaged(state.stacks), readKey: `${state.key}:${read}`,
    denied: state.denied, cursorResetNotice: state.cursorResetNotice,
    next, prev, restart, retry, reportDenied, reportCursorInvalid,
  };
}

/**
 * What one protected cursor read shows. `loading` also covers a closed readiness gate: an accepted answer is withdrawn as
 * soon as the read is not ready. `denied` and `restarting` are reported to the pager and show nothing in the list.
 */
export type ProtectedCursorRead<T> =
  | { status: 'loading' }
  | { status: 'denied'; response: ApiResponse<T> }
  | { status: 'restarting' }
  | { status: 'error'; response: ApiResponse<T> }
  | { status: 'answered'; data: T; response: ApiResponse<T> };

export type ProtectedCursorReadOptions<T> = {
  /** The data an `empty` answer without data stands for. */
  empty: T;
  /** The failed answer's message that means the cursor is no longer accepted. Default `cursor_invalid`. */
  invalidCursorMessage?: string;
};

/** Classifies one read, pure. `refreshing` and a closed gate count as loading: a protected read never shows a kept answer. */
export function classifyProtectedCursorRead<T>(
  query: Pick<QueryState<T>, 'status' | 'response'>, { ready, paged }: { ready: boolean; paged: boolean },
  { empty, invalidCursorMessage = 'cursor_invalid' }: ProtectedCursorReadOptions<T>,
): ProtectedCursorRead<T> {
  const response = !ready || query.status === 'refreshing' ? undefined : query.response ?? undefined;
  if (!response) return { status: 'loading' };
  if (response.outcome === 'forbidden') return { status: 'denied', response };
  if (paged && response.outcome === 'error' && response.message === invalidCursorMessage) return { status: 'restarting' };
  const data = response.outcome === 'empty' ? (response.data ?? empty) : response.data;
  if (!isAnswered(response.outcome) || data === null || data === undefined) return { status: 'error', response };
  return { status: 'answered', data, response };
}

/**
 * One protected read of `spec` for the current paging generation. Mount it in a component keyed on `paging.readKey`; it
 * reports `forbidden` and an invalid cursor back to `paging` and returns what to show.
 */
export function useProtectedCursorRead<P, T>(
  spec: EndpointSpec<P, T>,
  params: P,
  paging: Pick<CursorPaging<string>, 'paged' | 'readKey' | 'reportDenied' | 'reportCursorInvalid'>,
  options: ProtectedCursorReadOptions<T>,
): ProtectedCursorRead<T> {
  const { ready, fetch } = useMenuFetch(spec);
  // The generation is part of the identity, so even a caller that does not remount never reuses another generation's answer.
  const query = usePlatformQuery(signal => fetch(params, signal), { pageInputs: [spec.id, paging.readKey, params], enabled: ready });
  const read = classifyProtectedCursorRead(query, { ready, paged: paging.paged }, options);
  const { reportDenied, reportCursorInvalid } = paging;
  const denied = read.status === 'denied';
  const restarting = read.status === 'restarting';
  useLayoutEffect(() => {
    if (denied) reportDenied();
  }, [denied, reportDenied]);
  useEffect(() => {
    if (restarting) reportCursorInvalid();
  }, [restarting, reportCursorInvalid]);
  return read;
}
