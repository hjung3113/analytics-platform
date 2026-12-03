import { useCallback, useEffect, useLayoutEffect, useReducer } from 'react';
import { isAnswered, type ApiResponse, type EndpointSpec } from '@ap/contracts';
import { useEndpointEpochReader, useEndpointRefreshEpoch, useIsolatedMenuRead, type QueryState } from './query';

/**
 * Previous/next paging over opaque server cursors for a protected list (#3549, contract §17). Domain-blind: the menu names
 * its cursor stacks (one per independently paged list in the same response), its filters and its copy.
 *
 * - Every effective step on an open list (next, previous, restart, retry, an invalidation of `endpointIds`) starts a new
 *   read generation. The caller keys its read component on `readKey`, so a page is never shown from an earlier answer,
 *   also while the new read is paused offline. Reports of an earlier generation are ignored, also when they arrive in the
 *   same batch as the invalidation that replaced it.
 * - `forbidden` is fail-closed: the list stays closed, with the forbidden response in `denial`, until `retry` reads the
 *   selected page again. A `restart` while closed clears the cursors and keeps the list closed (no new read), so the retry
 *   reads page 1 of the new filters.
 * - An invalid cursor (`cursor_invalid`, the platform API's code for an expired, tampered or foreign cursor) while any stack
 *   is past page 1 restarts every stack once and sets `cursorResetNotice`. The notice stays through a same-page retry
 *   and after the answer, until the next navigation, restart or denial.
 * - A change of `identity` (a stable string of what the cursors are bound to: Scope, applied Context, a parent id) or of
 *   the stack roster starts over: page 1 of every stack, open, no notice. Navigation issued for an earlier identity, or
 *   for a stack the roster no longer has, is ignored.
 */
type State<S extends string> = {
  key: string;
  epoch: number;
  stacks: Readonly<Record<S, readonly string[]>>;
  read: number;
  /** The forbidden response that closed the list; `null` while open. */
  denial: ApiResponse<unknown> | null;
  cursorResetNotice: boolean;
};

type Event<S extends string> =
  | { type: 'sync'; key: string; stacks: readonly S[]; epoch: number }
  | { type: 'next'; key: string; stack: S; cursor: string }
  | { type: 'prev'; key: string; stack: S }
  | { type: 'restart'; key: string }
  | { type: 'denied'; read: number; response: ApiResponse<unknown> }
  | { type: 'cursorInvalid'; read: number }
  | { type: 'retry'; key: string };

const emptyStacks = <S extends string>(names: readonly S[]) =>
  Object.fromEntries(names.map(name => [name, []])) as unknown as Record<S, readonly string[]>;

export function initialCursorPaging<S extends string>({ key, stacks, epoch }: { key: string; stacks: readonly S[]; epoch: number }, read = 0): State<S> {
  return { key, epoch, stacks: emptyStacks(stacks), read, denial: null, cursorResetNotice: false };
}

const cleared = <S extends string>(stacks: Readonly<Record<S, readonly string[]>>) => emptyStacks(Object.keys(stacks) as S[]);
const anyPaged = <S extends string>(stacks: Readonly<Record<S, readonly string[]>>) =>
  (Object.values(stacks) as readonly string[][]).some(stack => stack.length > 0);
const hasStack = <S extends string>(stacks: Readonly<Record<S, readonly string[]>>, stack: S) => Object.hasOwn(stacks, stack);

/** The paging state machine, pure. Reports carry the read generation they answered; navigation carries the list key it was issued for. */
export function stepCursorPaging<S extends string>(state: State<S>, event: Event<S>): State<S> {
  switch (event.type) {
    case 'sync':
      if (event.key !== state.key) return initialCursorPaging(event, state.read + 1);
      // An invalidation is a new read of an open list; a closed list stays closed until retry.
      if (event.epoch === state.epoch) return state;
      return state.denial ? { ...state, epoch: event.epoch } : { ...state, epoch: event.epoch, read: state.read + 1 };
    case 'denied':
      return event.read === state.read && !state.denial ? { ...state, denial: event.response, cursorResetNotice: false } : state;
    case 'retry':
      return event.key === state.key ? { ...state, denial: null, read: state.read + 1 } : state;
    case 'restart':
      if (event.key !== state.key) return state;
      // Closed: nothing is mounted; keep it closed and drop the cursors so the retry reads page 1 of the new filters.
      if (state.denial) return anyPaged(state.stacks) ? { ...state, stacks: cleared(state.stacks) } : state;
      return { ...state, stacks: cleared(state.stacks), cursorResetNotice: false, read: state.read + 1 };
    case 'next':
      if (event.key !== state.key || state.denial || !hasStack(state.stacks, event.stack)) return state;
      return { ...state, stacks: { ...state.stacks, [event.stack]: [...state.stacks[event.stack], event.cursor] }, cursorResetNotice: false, read: state.read + 1 };
    case 'prev':
      if (event.key !== state.key || state.denial || !hasStack(state.stacks, event.stack) || state.stacks[event.stack].length === 0) return state;
      return { ...state, stacks: { ...state.stacks, [event.stack]: state.stacks[event.stack].slice(0, -1) }, cursorResetNotice: false, read: state.read + 1 };
    case 'cursorInvalid':
      // Only past page 1: on page 1 an invalid cursor is the page's own error.
      if (state.denial || event.read !== state.read || !anyPaged(state.stacks)) return state;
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
  /** The list is closed by a `forbidden` answer. */
  denied: boolean;
  /** That `forbidden` response (correlation ID, recovery target) for the closed state; `null` while open. */
  denial: ApiResponse<unknown> | null;
  cursorResetNotice: boolean;
  next: (stack: S, cursor: string) => void;
  prev: (stack: S) => void;
  /** Back to page 1 of every stack, for a changed filter or sort within the same identity. */
  restart: () => void;
  /** Read the selected page again; the only way out of `denied` within the same identity. */
  retry: () => void;
  /** For `useProtectedCursorRead`: report this generation's `forbidden` or invalid-cursor answer. */
  reportDenied: (response: ApiResponse<unknown>) => void;
  reportCursorInvalid: () => void;
};

export type CursorPagingOptions = {
  /** Every endpoint that serves this list: an invalidation of any of them starts a new read generation. */
  endpointIds: readonly string[];
  /**
   * What the cursors are bound to besides the stacks, as one stable string (e.g. the Scope id, a hash of the applied
   * Context, a parent id). A change starts over at page 1, open. Default: nothing.
   */
  identity?: string;
};

export function useCursorPaging<S extends string>(stacks: readonly S[], { endpointIds, identity = '' }: CursorPagingOptions): CursorPaging<S> {
  const epoch = useEndpointRefreshEpoch(endpointIds);
  const liveEpoch = useEndpointEpochReader(endpointIds);
  const key = JSON.stringify([stacks, identity]);
  const [stored, dispatch] = useReducer(stepCursorPaging<S>, { key, stacks, epoch }, initialCursorPaging<S>);
  // Identity, roster and invalidation are synced while rendering, so no render pairs a new identity with old cursors.
  const state = stepCursorPaging(stored, { type: 'sync', key, stacks, epoch });
  if (state !== stored) dispatch({ type: 'sync', key, stacks, epoch });
  const { read } = state;
  const next = useCallback((stack: S, cursor: string) => dispatch({ type: 'next', key, stack, cursor }), [key]);
  const prev = useCallback((stack: S) => dispatch({ type: 'prev', key, stack }), [key]);
  const restart = useCallback(() => dispatch({ type: 'restart', key }), [key]);
  const retry = useCallback(() => dispatch({ type: 'retry', key }), [key]);
  // A report made after an invalidation, before this hook rendered it, still belongs to the replaced generation.
  const reportDenied = useCallback((response: ApiResponse<unknown>) => {
    if (liveEpoch() === epoch) dispatch({ type: 'denied', read, response });
  }, [liveEpoch, epoch, read]);
  const reportCursorInvalid = useCallback(() => {
    if (liveEpoch() === epoch) dispatch({ type: 'cursorInvalid', read });
  }, [liveEpoch, epoch, read]);
  const names = Object.keys(state.stacks) as S[];
  const cursor = Object.fromEntries(names.map(name => [name, state.stacks[name].at(-1)])) as Record<S, string | undefined>;
  const page = Object.fromEntries(names.map(name => [name, state.stacks[name].length + 1])) as Record<S, number>;
  return {
    cursor, page, paged: anyPaged(state.stacks), readKey: `${state.key}:${read}`,
    denied: state.denial !== null, denial: state.denial, cursorResetNotice: state.cursorResetNotice,
    next, prev, restart, retry, reportDenied, reportCursorInvalid,
  };
}

/**
 * What one protected cursor read shows. `loading` also covers a closed request gate: an accepted answer is withdrawn as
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
 * One protected read of `spec` for the current paging generation, through the screen's own request gate (as
 * `useMenuQuery`). Mount it in a component keyed on `paging.readKey`; it reports `forbidden` (with its response) and an
 * invalid cursor back to `paging` and returns what to show.
 */
export function useProtectedCursorRead<P, T>(
  spec: EndpointSpec<P, T>,
  params: P,
  paging: Pick<CursorPaging<string>, 'paged' | 'readKey' | 'reportDenied' | 'reportCursorInvalid'>,
  options: ProtectedCursorReadOptions<T>,
): ProtectedCursorRead<T> {
  // The generation is part of the identity, so even a caller that does not remount never reuses another generation's answer.
  const query = useIsolatedMenuRead(spec, params, paging.readKey);
  const read = classifyProtectedCursorRead(query, { ready: query.requestReady, paged: paging.paged }, options);
  const { reportDenied, reportCursorInvalid } = paging;
  const denial = read.status === 'denied' ? read.response : null;
  const restarting = read.status === 'restarting';
  useLayoutEffect(() => {
    if (denial) reportDenied(denial);
  }, [denial, reportDenied]);
  useEffect(() => {
    if (restarting) reportCursorInvalid();
  }, [restarting, reportCursorInvalid]);
  return read;
}
