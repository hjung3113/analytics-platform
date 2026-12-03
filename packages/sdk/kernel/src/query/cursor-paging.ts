import { useContext, useId, useReducer } from 'react';
import { isAnswered, type ApiResponse, type EndpointSpec } from '@ap/contracts';
import { jsonHash } from '../json-hash';
import { useHostPlatform, useQueryEngine } from '../platform/platform';
import { LentPanelQueryContext } from './lent-panel-context';
import { projectMenuContext, useEndpointRefreshEpoch, useIsolatedMenuRead, type QueryState } from './query';
import type { QueryMissing } from './query-draft';

type Stacks<S extends string> = Readonly<Record<S, readonly string[]>>;
type Binding<S extends string> = { access: string; list: string; stacks: readonly S[] };
type State<S extends string, T> = {
  access: string;
  list: string;
  stacks: Stacks<S>;
  step: number;
  denial: ApiResponse<T> | null;
  notice: boolean;
};

type Event<S extends string, T> = { step: number } & (
  | ({ type: 'bind' } & Binding<S>)
  | { type: 'next'; stack: S; cursor: string }
  | { type: 'prev'; stack: S }
  | { type: 'denied'; response: ApiResponse<T> }
  | { type: 'cursorInvalid' }
  | { type: 'retry' }
);

const emptyStacks = <S extends string>(names: readonly S[]) =>
  Object.fromEntries(names.map(name => [name, [] as readonly string[]])) as Stacks<S>;

export function initialCursorPaging<S extends string, T>({ access, list, stacks }: Binding<S>, step = 0): State<S, T> {
  return { access, list, stacks: emptyStacks(stacks), step, denial: null, notice: false };
}

const cleared = <S extends string>(stacks: Stacks<S>) => emptyStacks(Object.keys(stacks) as S[]);
const anyPaged = <S extends string>(stacks: Stacks<S>) => Object.values<readonly string[]>(stacks).some(stack => stack.length > 0);

export function stepCursorPaging<S extends string, T>(state: State<S, T>, event: Event<S, T>): State<S, T> {
  if (event.step !== state.step) return state;
  const step = state.step + 1;
  switch (event.type) {
    case 'bind':
      if (event.access !== state.access) return initialCursorPaging(event, step);
      if (event.list === state.list) return state;
      return { ...state, list: event.list, stacks: cleared(state.stacks), step, notice: false };
    case 'denied':
      return state.denial ? state : { ...state, denial: event.response, notice: false };
    case 'retry':
      return { ...state, denial: null, step };
    case 'next':
      if (state.denial || !Object.hasOwn(state.stacks, event.stack)) return state;
      return {
        ...state, step, notice: false,
        stacks: { ...state.stacks, [event.stack]: [...state.stacks[event.stack], event.cursor] },
      };
    case 'prev':
      if (state.denial || !Object.hasOwn(state.stacks, event.stack) || state.stacks[event.stack].length === 0) return state;
      return {
        ...state, step, notice: false,
        stacks: { ...state.stacks, [event.stack]: state.stacks[event.stack].slice(0, -1) },
      };
    case 'cursorInvalid':
      if (state.denial || !anyPaged(state.stacks)) return state;
      return { ...state, stacks: cleared(state.stacks), step, notice: true };
  }
}

export type ProtectedCursorListOptions<S extends string, P, T> = {
  /** One name per independently paged list in the response. A fixed declaration. */
  stacks: readonly S[];
  /** Builds the request from the current cursors. Called in render; every other input is the menu's own state. */
  params: (cursor: Readonly<Record<S, string | undefined>>) => P;
  /** The data an `empty` answer without data stands for. */
  empty: T;
  /** Other endpoints whose invalidation also re-reads this list. `spec.id` is always watched. */
  alsoInvalidatedBy?: readonly string[];
  /** Default `cursor_invalid`. */
  invalidCursorMessage?: string;
};

export type ProtectedCursorList<S extends string, T> = {
  cursor: Readonly<Record<S, string | undefined>>;
  page: Readonly<Record<S, number>>;
  next: (stack: S, cursor: string) => void;
  prev: (stack: S) => void;
  /** Reads the selected page again; the only way out of `denied` for the same access. */
  retry: () => void;
} & (
  | { status: 'idle'; missing: readonly QueryMissing[] }
  | { status: 'loading' }
  | { status: 'denied'; response: ApiResponse<T> }
  | { status: 'error'; response: ApiResponse<T> }
  | { status: 'answered'; data: T; response: ApiResponse<T>; cursorReset: boolean }
);

export function classifyProtectedCursorRead<T>(
  query: Pick<QueryState<T>, 'status' | 'response' | 'missing'>,
  { ready, paged, notice, empty, invalidCursorMessage = 'cursor_invalid' }: {
    ready: boolean; paged: boolean; notice: boolean; empty: T; invalidCursorMessage?: string;
  },
) {
  if (query.status === 'idle') return { status: 'idle', missing: query.missing } as const;
  const response = !ready || query.status === 'refreshing' ? null : query.response;
  if (!response) return { status: 'loading' } as const;
  if (response.outcome === 'forbidden') return { status: 'denied', response } as const;
  if (paged && response.outcome === 'error' && response.message === invalidCursorMessage) return { status: 'cursorInvalid' } as const;
  const data = response.outcome === 'empty' ? (response.data ?? empty) : response.data;
  if (!isAnswered(response.outcome) || data === null || data === undefined) return { status: 'error', response } as const;
  return { status: 'answered', data, response, cursorReset: notice } as const;
}

/** Reads and pages one protected endpoint through the screen's request gate (contract §17). */
export function useProtectedCursorList<S extends string, P, T>(
  spec: EndpointSpec<P, T>, options: ProtectedCursorListOptions<S, P, T>,
): ProtectedCursorList<S, T> {
  const { stacks, params, empty, invalidCursorMessage, alsoInvalidatedBy = [] } = options;
  const platform = useHostPlatform();
  const { gen } = useQueryEngine();
  const lent = useContext(LentPanelQueryContext);
  const instance = useId();
  const epoch = useEndpointRefreshEpoch([spec.id, ...alsoInvalidatedBy]);

  const projected = projectMenuContext(spec, platform, { lent });
  const access = jsonHash([gen, spec.id, projected, lent?.instanceId ?? null, stacks]);
  const firstCursor = Object.fromEntries(stacks.map(name => [name, undefined])) as Record<S, string | undefined>;
  const firstParams = params(firstCursor);
  const list = jsonHash([access, firstParams]);
  const [stored, dispatch] = useReducer(stepCursorPaging<S, T>, { access, list, stacks }, initialCursorPaging<S, T>);
  const binding = { type: 'bind', access, list, stacks, step: stored.step } as const;
  // Build the key and the request from the reset stacks in this render, before React applies the dispatch.
  const state = stepCursorPaging(stored, binding);
  if (state !== stored) dispatch(binding);
  const { step, denial, notice } = state;
  const paged = anyPaged(state.stacks);
  const cursor = paged
    ? Object.fromEntries(stacks.map(name => [name, state.stacks[name].at(-1)])) as Record<S, string | undefined>
    : firstCursor;
  const page = Object.fromEntries(stacks.map(name => [name, state.stacks[name].length + 1])) as Record<S, number>;
  const enabled = denial === null;
  const query = useIsolatedMenuRead(spec, paged ? params(cursor) : firstParams, [instance, step, epoch], enabled);
  const navigation = {
    cursor, page,
    next: (stack: S, value: string) => dispatch({ type: 'next', stack, cursor: value, step }),
    prev: (stack: S) => dispatch({ type: 'prev', stack, step }),
    retry: () => dispatch({ type: 'retry', step }),
  };

  if (denial && query.requestReady) return { ...navigation, status: 'denied', response: denial };
  const result = classifyProtectedCursorRead(query, { ready: query.requestReady, paged, notice, empty, invalidCursorMessage });
  if (result.status === 'denied') dispatch({ type: 'denied', response: result.response, step });
  if (result.status === 'cursorInvalid') {
    dispatch({ type: 'cursorInvalid', step });
    return { ...navigation, status: 'loading' };
  }
  return { ...navigation, ...result };
}
