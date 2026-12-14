import { useContext, useId, useMemo, useState } from 'react';
import { isAnswered, type ApiResponse, type EndpointSpec } from '@ap/contracts';
import { useScreenRefusalPending } from '../platform/hierarchy-refresh';
import { jsonHash } from '../json-hash';
import { useHostPlatform, useQueryEngine } from '../platform/platform';
import { LentPanelQueryContext } from './lent-panel-context';
import { projectMenuContext, useEndpointWatchSnapshot, useIsolatedMenuRead, type QueryState } from './query';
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

type Intent<S extends string> = { step: number } & (
  | { type: 'next'; stack: S; cursor: string }
  | { type: 'prev'; stack: S }
  | { type: 'retry' }
);

type Event<S extends string, T> = Intent<S> | ({ step: number } & (
  | ({ type: 'bind' } & Binding<S>)
  | { type: 'denied'; response: ApiResponse<T> }
  | { type: 'cursorInvalid' }
));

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
  /** One name per independently paged list in the response. Changing the roster resets the list. */
  stacks: readonly S[];
  /** Pure render-time builder. Include every non-cursor condition even when all cursors are undefined. */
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
  // The read key carries the instance, so the revision alone keeps an earlier set's answer out.
  const snapshot = useEndpointWatchSnapshot([spec.id, ...alsoInvalidatedBy]);
  const [watch, setWatch] = useState({ snapshot, revision: 0 });
  const watchRevision = watch.snapshot === snapshot ? watch.revision : watch.revision + 1;
  if (watchRevision !== watch.revision) setWatch({ snapshot, revision: watchRevision });

  const projected = projectMenuContext(spec, platform, { lent });
  const access = jsonHash([gen, spec.id, projected, lent?.instanceId ?? null, stacks]);
  const firstCursor = Object.fromEntries(stacks.map(name => [name, undefined])) as Record<S, string | undefined>;
  const firstParams = params(firstCursor);
  const list = jsonHash([access, firstParams]);
  // Only render updates the paging state. React can replay a skipped intent, but the
  // intent queue cannot restore an earlier binding, step or denial.
  const [stored, setStored] = useState(() => initialCursorPaging<S, T>({ access, list, stacks }));
  const [intents, setIntents] = useState<readonly Intent<S>[]>([]);
  const binding = { type: 'bind', access, list, stacks, step: stored.step } as const;
  const bound = stepCursorPaging(stored, binding);
  const state = intents.reduce(stepCursorPaging<S, T>, bound);
  if (intents.length) setIntents([]);
  const { step, denial, notice } = state;
  const paged = anyPaged(state.stacks);
  const cursor = paged
    ? Object.fromEntries(stacks.map(name => [name, state.stacks[name].at(-1)])) as Record<S, string | undefined>
    : firstCursor;
  const page = Object.fromEntries(stacks.map(name => [name, state.stacks[name].length + 1])) as Record<S, number>;
  const enabled = denial === null;
  const query = useIsolatedMenuRead(spec, paged ? params(cursor) : firstParams, [instance, step, watchRevision], enabled);
  const enqueue = (intent: Intent<S>) => setIntents(pending => [...pending, intent]);
  const navigation = {
    cursor, page,
    next: (stack: S, value: string) => enqueue({ type: 'next', stack, cursor: value, step }),
    prev: (stack: S) => enqueue({ type: 'prev', stack, step }),
    retry: () => enqueue({ type: 'retry', step }),
  };

  const result = denial && query.requestReady
    ? { status: 'denied', response: denial } as const
    : classifyProtectedCursorRead(query, { ready: query.requestReady, paged, notice, empty, invalidCursorMessage });
  // A latched denial is one accepted answer, including across filter, watch and gate changes.
  const denialAcceptance = useMemo(() => ({ denial }), [denial]);
  const failed = result.status === 'error' ? result.response : null;
  const errorAcceptance = useMemo(() => ({ failed, step, watchRevision }), [failed, step, watchRevision]);
  const refusalPending = useScreenRefusalPending(result.status === 'denied' ? denial : failed,
    result.status === 'denied' ? denialAcceptance : errorAcceptance, spec.menuId);
  let updated = state;
  if (result.status === 'denied') updated = stepCursorPaging(state, { type: 'denied', response: result.response, step });
  if (result.status === 'cursorInvalid') updated = stepCursorPaging(state, { type: 'cursorInvalid', step });
  if (updated !== stored) setStored(updated);
  return { ...navigation, ...(refusalPending || result.status === 'cursorInvalid' ? { status: 'loading' } as const : result) };
}
