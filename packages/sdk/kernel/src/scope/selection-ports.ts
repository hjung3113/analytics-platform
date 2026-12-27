import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { parseDateTime, type AxisOption, type AxisOptionsInput, type Condition, type EquipmentFacts, type EquipmentSummary, type IdSet, type MembershipPeriod, type SelectionResolution } from '@ap/contracts';
import type { RequestState } from '../query/query';
import { useHostPlatform, useQueryEngine, useScopeValidationId, useSelectionPortCache } from '../platform/platform';
import { idlePage, type PortFailure, type PortPageState, type PortStatus } from './selection-port-cache';
import { equipmentFactsQueryKey, equipmentFactsQueryOptions } from './equipment-facts-cache';
import { useQuery } from '@tanstack/react-query';

export type { PortFailure, PortStatus } from './selection-port-cache';
export type PortContext = { scopeId: string; roomNames: IdSet; lineNames: IdSet; prcGroups: IdSet; condition: Condition | null; membershipBasis: 'asOf' | null; period: MembershipPeriod | null };
export type AxisOptionsParams = { axisId: string; query?: string; parents?: AxisOptionsInput['parents']; pageSize?: number; enabled?: boolean; context?: PortContext };
export type EquipmentSearchParams = { query?: string; pageSize?: number; enabled?: boolean; context?: PortContext };
export type PortPageResult<T> = PortPageState<T> & { retry: () => void; loadMore: () => void };
export type ResolvedSelectionParams = { enabled?: boolean; scopeId?: string };
export type ResolvedSelectionResult = { status: PortStatus; byId: ReadonlyMap<string, 'ok' | 'forbidden' | 'not_found'>; summaries: ReadonlyMap<string, EquipmentSummary>; error: PortFailure | null; retry: () => void };
export type SelectionConfirmStatus = 'ok' | 'checking' | 'unconfirmed' | 'failed';
/** `retryable`: only on `failed`, when asking again can change the answer. */
export type SelectionConfirmation = { readonly status: SelectionConfirmStatus; readonly confirmed: ReadonlySet<string>; readonly retryable?: boolean };
export type ConfirmedSelectionsResult = {
  readonly confirm: (ids: readonly string[]) => SelectionConfirmation;
  readonly results: readonly SelectionConfirmation[];
  readonly retry: () => void;
};

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return [...new Set(value)].sort();
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical((value as Record<string, unknown>)[k])]));
  return value;
}
const noop = () => {};

/** Complete current facts, shared within a session generation and Scope; unrelated Context does not refetch. */
export function useEquipmentFacts(scopeId: string): RequestState<EquipmentFacts> {
  const platform = useHostPlatform();
  const { client, gen } = useQueryEngine();
  const readiness = gate(platform, scopeId);
  const query = useQuery({ ...equipmentFactsQueryOptions(client, gen, platform.adapter, scopeId), enabled: readiness === null }, client);
  const key = equipmentFactsQueryKey(gen, scopeId);
  const retry = useCallback(() => { void client.resetQueries({ queryKey: key, exact: true }); }, [client, key]);
  if (readiness !== null) return { status: readiness === 'idle' ? 'loading' : 'error', data: null, retry: noop };
  if (query.data === undefined) return { status: 'loading', data: null, retry };
  return query.data.ok ? { status: 'done', data: query.data.data, retry } : { status: 'error', data: null, retry };
}
const denied: PortFailure = { code: 'scope_forbidden', message: 'Override Scope must match the validated screen Scope', retryable: false };
const invalid: PortFailure = { code: 'invalid_input', message: 'Invalid metadata request context', retryable: false };
const validIds = (value: unknown) => value === null || (Array.isArray(value) && value.every(v => typeof v === 'string' && v.trim()));
function contextError(context: PortContext, axes: ReturnType<typeof useHostPlatform>['equipmentAxes'], options = false): PortFailure | null {
  if (![context.roomNames, context.lineNames, context.prcGroups].every(validIds) || ![null, 'asOf'].includes(context.membershipBasis)) return invalid;
  if (context.condition !== null) {
    if (typeof context.condition !== 'object' || Array.isArray(context.condition) || !Object.keys(context.condition).length) return invalid;
    for (const [id, values] of Object.entries(context.condition)) {
      const axis = axes.find(axis => axis.id === id);
      if (!axis || !Array.isArray(values) || !values.length || !validIds(values)) return invalid;
      if (context.membershipBasis === 'asOf' && !axis.membershipHistory) return { code: 'membership_basis_unsupported', message: 'Axis has no membership history', retryable: false };
    }
  }
  if (context.period !== null) {
    try { if (parseDateTime(context.period.from, 'from') >= parseDateTime(context.period.to, 'to')) throw new Error(); }
    catch { return { code: 'invalid_period', message: 'Invalid wall-clock period', retryable: false }; }
  }
  if (!options && context.membershipBasis === 'asOf' && context.condition === null && context.prcGroups === null) return invalid;
  return null;
}
function effective(platform: ReturnType<typeof useHostPlatform>, override?: PortContext): PortContext {
  const g = platform.global;
  return override ?? { scopeId: g.scopeId ?? '', roomNames: g.roomNames, lineNames: g.lineNames, prcGroups: g.prcGroups, condition: g.condition, membershipBasis: g.membershipBasis, period: g.from && g.to ? { from: g.from, to: g.to } : null };
}
function gate(platform: ReturnType<typeof useHostPlatform>, scopeId: string, enabled = true): 'idle' | PortFailure | null {
  if (!enabled) return 'idle';
  if (scopeId && scopeId !== platform.global.scopeId) return denied;
  if (!scopeId || platform.contractError || platform.scope.status !== 'valid' || platform.scope.scopeId !== scopeId || platform.scope.validatedFor !== platform.session) return 'idle';
  return null;
}
type PortPageRequest<T> = {
  readonly key: string;
  readonly enabled: boolean;
  readonly error: PortFailure | null;
  readonly send: (cursor: string | null, signal: AbortSignal) => Promise<{ items: T[]; nextCursor: string | null; total?: number }>;
  readonly itemId: (item: T) => string;
};
const EMPTY_PORT_STATES: readonly PortPageState<never>[] = [];
const EMPTY_CONFIRMED: ReadonlySet<string> = new Set();
const OK_EMPTY: SelectionConfirmation = { status: 'ok', confirmed: EMPTY_CONFIRMED };
const CHECKING_EMPTY: SelectionConfirmation = { status: 'checking', confirmed: EMPTY_CONFIRMED };
const UNCONFIRMED_EMPTY: SelectionConfirmation = { status: 'unconfirmed', confirmed: EMPTY_CONFIRMED };
const FAILED_EMPTY: SelectionConfirmation = { status: 'failed', confirmed: EMPTY_CONFIRMED };
const FAILED_RETRYABLE: SelectionConfirmation = { ...FAILED_EMPTY, retryable: true };
/** A list holds up to `CUSTOM_GROUP_FIXED_MAX` IDs and is asked for several times a render, so its key is made once per array. */
const listKeyCache = new WeakMap<readonly string[], string>();
/** The same for the same IDs in any order; empty for no ID. */
function listKeyOf(ids: readonly string[]): string {
  if (!ids.length) return '';
  const known = listKeyCache.get(ids);
  if (known !== undefined) return known;
  const key = JSON.stringify([...new Set(ids)].sort());
  listKeyCache.set(ids, key);
  return key;
}

const portKey = (port: string, input: unknown) => JSON.stringify([port, canonical(input)]);
/** What this session may see can change while a person is in another Scope, so an answer lasts one validation of the Scope and is shared inside it. */
const resolveKey = (input: { readonly scopeId: string; readonly ids: readonly string[] }, validation: number | null) => JSON.stringify(['resolve', canonical(input), validation]);

function usePortPages<T>(requests: readonly PortPageRequest<T>[]) {
  const { paneId } = useHostPlatform();
  const cache = useSelectionPortCache();
  const owner = paneId === null ? 'main' : `pane:${paneId}`;
  const sig = useMemo(() => JSON.stringify(requests.map(r => [r.key, r.enabled, r.error ? [r.error.code, r.error.message, r.error.retryable] : null])), [requests]);
  // Parsing the canonical key gives effects stable closures without render-time ref writes.
  const work = useMemo(() => ({
    items: requests.map(r => ({ ...r, errorState: r.error ? ({ ...idlePage, status: 'error' as const, error: r.error }) : null })),
    last: null as readonly PortPageState<T>[] | null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `send` and `itemId` are fresh closures each render; the canonical `sig` identifies the work
  }), [cache, owner, sig]);
  // Lives as long as the owner, not the work: a request both the old and the new work name keeps its subscription and is not sent again.
  const held = useMemo(() => {
    const entries = new Map<string, () => void>();
    let listener: (() => void) | null = null, current: object | null = null;
    return {
      isCurrent: (of: object) => current === of,
      subscribe(next: () => void) {
        listener = next;
        return () => { listener = null; current = null; entries.forEach(release => release()); entries.clear(); };
      },
      /** Asks for what `next` names, then lets go of what it no longer names. */
      take(next: { readonly items: readonly PortPageRequest<T>[] }) {
        current = next;
        const wanted = next.items.filter(({ enabled, error }) => enabled && !error), keys = new Set(wanted.map(({ key }) => key));
        for (const { key, send, itemId } of wanted) {
          const entry = cache.ensure(owner, key, send, itemId);
          if (!entries.has(key)) entries.set(key, entry.subscribe(() => listener?.()));
          entry.start();
        }
        for (const [key, release] of entries) if (!keys.has(key)) { entries.delete(key); release(); }
      },
    };
  }, [cache, owner]);
  const snapshot = useCallback((): readonly PortPageState<T>[] => {
    if (!work.items.length) return EMPTY_PORT_STATES;
    const next = work.items.map(item =>
      item.errorState ?? (item.enabled ? cache.read<T>(owner, item.key)?.snapshot() ?? idlePage : idlePage),
    );
    if (work.last && work.last.length === next.length && work.last.every((state, index) => state === next[index])) {
      return work.last;
    }
    work.last = next;
    return next;
  }, [cache, owner, work]);
  const states = useSyncExternalStore(held.subscribe, snapshot, snapshot);
  useEffect(() => { held.take(work); }, [held, work]);
  const retry = useCallback(() => {
    if (!held.isCurrent(work)) return;
    for (const item of work.items) {
      if (item.enabled && !item.error) cache.read<T>(owner, item.key)?.retry();
    }
  }, [cache, held, owner, work]);
  const loadMore = useCallback(() => {
    if (!held.isCurrent(work)) return;
    for (const item of work.items) {
      if (item.enabled && !item.error) cache.read<T>(owner, item.key)?.loadMore();
    }
  }, [cache, held, owner, work]);
  return { states, retry, loadMore };
}

function usePortPage<T>(key: string, enabled: boolean, error: PortFailure | null, send: (cursor: string | null, signal: AbortSignal) => Promise<{ items: T[]; nextCursor: string | null; total?: number }>, itemId: (item: T) => string): PortPageResult<T> {
  const { states, retry, loadMore } = usePortPages<T>([{ key, enabled, error, send, itemId }]);
  return { ...(states[0] ?? idlePage), retry, loadMore };
}

/** Reads preserved global values from the nearest screen; a complete override never merges with that screen. */
export function useAxisOptions(params: AxisOptionsParams): PortPageResult<AxisOption> {
  const platform = useHostPlatform();
  const context = effective(platform, params.context);
  const readiness = gate(platform, context.scopeId, params.enabled);
  let error = readiness !== 'idle' ? readiness ?? contextError(context, platform.equipmentAxes, true) : null;
  const axis = platform.equipmentAxes.find(a => a.id === params.axisId);
  const globalOption = params.axisId === 'lineNames' || params.axisId === 'prcGroups';
  if (readiness === null && !axis && !globalOption) error = { code: 'unknown_axis', message: 'Unsupported axis', retryable: false };
  const input: AxisOptionsInput = { scopeId: context.scopeId, axisId: params.axisId, query: params.query ?? '', parents: params.parents ?? {}, membershipBasis: context.membershipBasis, period: context.membershipBasis === 'asOf' ? context.period : null, limit: params.pageSize ?? 50 };
  // Options have no Condition/PRC pairing requirement; eligibility concerns target and supplied parents.
  if (readiness === null && context.membershipBasis === 'asOf' && [params.axisId, ...Object.keys(params.parents ?? {})].some(id => id !== 'prcGroups' && !platform.equipmentAxes.find(a => a.id === id)?.membershipHistory)) error = { code: 'membership_basis_unsupported', message: 'Axis has no membership history', retryable: false };
  const ready = readiness !== 'idle' && (readiness !== null || !(context.membershipBasis === 'asOf' && !context.period));
  return usePortPage(portKey('options', input), ready, ready ? error : null, (cursor, signal) => platform.adapter.listAxisOptions({ ...input, cursor }, signal), item => item.id);
}
export function useEquipmentSearch(params: EquipmentSearchParams = {}): PortPageResult<EquipmentSummary> {
  const platform = useHostPlatform();
  const context = effective(platform, params.context);
  const readiness = gate(platform, context.scopeId, params.enabled);
  const error = readiness !== 'idle' ? readiness ?? contextError(context, platform.equipmentAxes) : null;
  const input = { ...context, period: context.membershipBasis === 'asOf' ? context.period : null, query: params.query ?? '', limit: params.pageSize ?? 50 };
  const ready = readiness !== 'idle' && (readiness !== null || !(context.membershipBasis === 'asOf' && !context.period));
  return usePortPage(portKey('search', input), ready, ready ? error : null, (cursor, signal) => platform.adapter.searchEquipment({ ...input, cursor }, signal), item => item.equipmentId);
}
export function useResolvedSelection(ids: readonly string[], params: ResolvedSelectionParams = {}): ResolvedSelectionResult {
  const platform = useHostPlatform();
  const input = { scopeId: params.scopeId ?? platform.global.scopeId ?? '', ids: [...new Set(ids)] };
  const readiness = gate(platform, input.scopeId, params.enabled);
  const error = readiness !== 'idle' ? readiness ?? (ids.some(id => typeof id !== 'string' || !id.trim()) ? invalid : null) : null;
  const result = usePortPage<SelectionResolution>(resolveKey(input, useScopeValidationId()), readiness !== 'idle', error, async (_cursor, signal) => ({ ...await platform.adapter.resolveSelection(input, signal), nextCursor: null }), item => item.id);
  const byId = new Map<string, 'ok' | 'forbidden' | 'not_found'>();
  const summaries = new Map<string, EquipmentSummary>();
  const items = new Map(result.items.map(item => [item.id, item]));
  for (const id of input.ids) {
    const item = items.get(id);
    if (item) { byId.set(id, item.status); if (item.status === 'ok') summaries.set(id, item.summary); }
  }
  return { status: result.status, byId, summaries, error: result.error, retry: result.retry };
}

/** Confirms any number of held equipment ID lists on the shared resolveSelection cache and gate (#4746). */
export function useConfirmedSelections(lists: readonly (readonly string[])[], params: ResolvedSelectionParams = {}): ConfirmedSelectionsResult {
  const platform = useHostPlatform();
  const scopeId = params.scopeId ?? platform.global.scopeId ?? '';
  const hasScope = scopeId.length > 0;
  const readiness = gate(platform, scopeId, params.enabled);
  const validation = useScopeValidationId();
  const { adapter } = platform;
  const count = lists.length;
  // A list key is JSON, so it holds no raw line break.
  const listsSig = useMemo(() => lists.map(listKeyOf).join('\n'), [lists]);
  const distinct = useMemo(() => [...new Set(listsSig.split('\n'))].filter(listKey => listKey !== '').map(listKey => {
    const input = { scopeId, ids: JSON.parse(listKey) as string[] };
    return { listKey, input, key: resolveKey(input, validation) };
  }), [listsSig, scopeId, validation]);
  const requests = useMemo(() => distinct.map(({ input, key }): PortPageRequest<SelectionResolution> => ({
    key,
    enabled: hasScope && readiness !== 'idle',
    error: readiness === 'idle' ? null : readiness ?? (input.ids.some(id => typeof id !== 'string' || !id.trim()) ? invalid : null),
    send: async (_cursor, signal) => ({ ...await adapter.resolveSelection(input, signal), nextCursor: null }),
    itemId: item => item.id,
  })), [distinct, hasScope, readiness, adapter]);
  const { states, retry } = usePortPages<SelectionResolution>(requests);
  const waitingScope = hasScope && readiness === 'idle';
  return useMemo(() => {
    const fallback = hasScope ? CHECKING_EMPTY : UNCONFIRMED_EMPTY;
    const byListKey = new Map(distinct.map(({ listKey, input: { ids } }, index): [string, SelectionConfirmation] => {
      const state = states[index] ?? idlePage;
      if (!hasScope || waitingScope) return [listKey, fallback];
      if (state.status === 'error') return [listKey, state.error?.retryable ? FAILED_RETRYABLE : FAILED_EMPTY];
      if (state.status !== 'ready') return [listKey, CHECKING_EMPTY];
      const ok = new Set(state.items.flatMap(item => item.status === 'ok' ? [item.id] : []));
      const confirmed = new Set(ids.filter(id => ok.has(id)));
      return [listKey, { status: confirmed.size === ids.length ? 'ok' : 'unconfirmed', confirmed }];
    }));
    const byKey = (listKey: string) => listKey === '' ? OK_EMPTY : byListKey.get(listKey) ?? fallback;
    return { confirm: (ids: readonly string[]) => byKey(listKeyOf(ids)), results: count ? listsSig.split('\n').map(byKey) : [], retry };
  }, [states, distinct, listsSig, count, hasScope, waitingScope, retry]);
}
