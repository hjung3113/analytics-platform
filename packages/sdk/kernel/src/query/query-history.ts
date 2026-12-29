import { useLayoutEffect } from 'react';
import { buildQuery, compareHistoryText, compareQueryHistory, emptyGlobal, parseQuery, RETURN_TO_KEY, withoutReturnTo, type GlobalContext, type Pair, type QueryHistoryEntry, type QueryHistoryKey, type QueryHistoryStore, type Session } from '@ap/contracts';
import { useHostPlatform } from '../platform/hooks';
import { firstDrillProblem, hasDrillBasis } from '../context/drillReset';
import type { Derive } from '../stable-derivation';
import type { DraftStore, DraftInputs, DraftValues } from './draft-state';

/** `key` tells the stored rows apart, also two with one `id`, and stays with its row while the list is read again, checked or reordered. It says nothing of the condition. */
export type QueryHistoryRow = { key: string; id: string; lastAppliedAt: number; count: number } & (
  { status: 'ready'; candidate: { global: GlobalContext; page: Pair[] } } |
  { status: 'loading' | 'unavailable'; reason: 'checking' | 'invalid' | 'permission' }
);
export type QueryHistory = {
  entries: readonly QueryHistoryRow[];
  status: 'disabled' | 'loading' | 'ready' | 'unavailable';
  restore: (entry: QueryHistoryRow) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
  clear: () => Promise<void>;
  /** Opening the control validates the displayed selection union, once per logical screen. */
  open: () => void;
};
export function useQueryHistory(): QueryHistory { return useHostPlatform().queryHistory; }

// Store ports remain swappable; an app-local bus refreshes screens after accepted mutations. An accepted one changed the stored rows,
// so every list of its key reads them again, whichever visit or session sent it.
const changes = new WeakMap<QueryHistoryStore, Set<(key: QueryHistoryKey) => void>>();
export function historyChanged(port: QueryHistoryStore, key: QueryHistoryKey) { changes.get(port)?.forEach(listener => listener(key)); }
type Tag = { port: QueryHistoryStore | undefined; session: Session; revision: number; identity: string; scope: string; axes: DraftInputs['axes']; allowed: boolean };
type HistoryState = ReturnType<typeof createHistoryState>;
/** Who shows the list now. A visit has its own object, so one that comes back to the same Scope is another owner. */
export const historyOwner = (history: Pick<HistoryState, 'get'>) => history.get().tag;
/** Tells a refused save or removal beside the rows of the owner that sent it, and of no other. The rows and a read under way stay. */
export function historyFailed(history: Pick<HistoryState, 'get' | 'put'>, owner: Tag | null) {
  if (owner !== null && historyOwner(history) === owner) history.put({ ...history.get(), status: 'unavailable' });
}
type HeldEntry = QueryHistoryEntry & { key: string };
/** `raw` and `rows` are the last read that succeeded for `tag`; a row is `loading` until it is checked. `read` is the newest read of the list, or check of its rows, until it ends; an older one lands nowhere. */
type HistorySnapshot = { tag: Tag | null; status: QueryHistory['status']; raw: readonly HeldEntry[]; rows: readonly QueryHistoryRow[]; opened: boolean; read: { of: 'list' | 'rows' } | null };
/** Counts for every tab together: a list that shows another tab's rows must not take them for its own. */
let issued = 0;
export function createHistoryState() {
  let state: HistorySnapshot = { tag: null, status: 'disabled', raw: [], rows: [], opened: false, read: null };
  const listeners = new Set<() => void>();
  let owners = 0;
  let held = new Map<string, string>();
  return {
    active: () => owners > 0,
    retain() { owners++; return () => { owners--; if (!owners) state = { ...state, tag: null }; }; },
    get: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** Gives every entry the key it had in the last list, or a new one. A stored row is its id and its query together (Kernel §11.2). */
    hold(entries: readonly QueryHistoryEntry[]): HeldEntry[] {
      const next = new Map<string, string>();
      const list = entries.map(entry => {
        let row = JSON.stringify([entry.id, entry.query]);
        while (next.has(row)) row += '+'; // A damaged store may hold one row twice.
        const key = held.get(row) ?? String(++issued);
        next.set(row, key);
        return { ...entry, key };
      });
      held = next;
      return list;
    },
    put(next: HistorySnapshot) { state = next; listeners.forEach(listener => listener()); },
  };
}
function sameTag(a: Tag | null, b: Tag) {
  return a !== null && a.port === b.port && a.session === b.session && a.revision === b.revision && a.identity === b.identity && a.scope === b.scope && a.axes === b.axes && a.allowed === b.allowed;
}
export function canonicalHistoryQuery(values: DraftValues, pageKeys: readonly string[], repeated: readonly string[] = []): string {
  const normalized = parseQuery(buildQuery(values.global, withoutReturnTo(values.page).filter(([key]) => pageKeys.includes(key))), pageKeys, { repeated });
  // Keys are ordered; the values of one repeated key keep their order (a stable sort on the key alone).
  const page = normalized.page.sort(([ak], [bk]) => compareHistoryText(ak, bk));
  return buildQuery(normalized.global, page);
}
function historyEmpty(input: DraftInputs): boolean {
  if (input.invalid) return false;
  try {
    const parsed = parseQuery(input.url.includes('?') ? input.url.slice(input.url.indexOf('?')) : '', input.menu?.pageKeys, { repeated: input.menu?.repeatedPageKeys });
    return parsed.page.length === 0 && Object.keys(emptyGlobal).every(key => key === 'scopeId' || parsed.global[key as keyof GlobalContext] === null);
  } catch { return false; }
}
function candidate(input: DraftInputs, entry: QueryHistoryEntry, normalize: (values: DraftValues) => DraftValues): DraftValues | null {
  try {
    if (entry.schemaVersion !== 1) return null;
    const parsed = parseQuery(entry.query, input.menu?.pageKeys, { repeated: input.menu?.repeatedPageKeys });
    if (new URLSearchParams(entry.query).has(RETURN_TO_KEY) || parsed.extras.length || parsed.global.scopeId !== input.global.scopeId || (parsed.global.metricId !== null && parsed.global.metricVersion === null)) return null;
    // History is a complete applied condition, never an incomplete or silently materialized candidate.
    if (parsed.global.from === null || parsed.global.to === null) return null;
    const normalized = normalize(parsed);
    const drill = input.menu?.drill;
    if (hasDrillBasis(drill) && firstDrillProblem(drill, normalized.page, normalized.global, input.can)) return null;
    if (canonicalHistoryQuery(normalized, input.menu?.pageKeys ?? [], input.menu?.repeatedPageKeys) !== canonicalHistoryQuery(parsed, input.menu?.pageKeys ?? [], input.menu?.repeatedPageKeys)) return null;
    return normalized;
  } catch { return null; }
}
function base(entry: Pick<HeldEntry, 'key' | 'id' | 'lastAppliedAt' | 'count'>) { return { key: entry.key, id: entry.id, lastAppliedAt: entry.lastAppliedAt, count: entry.count }; }

const unchecked = (entries: readonly Pick<HeldEntry, 'key' | 'id' | 'lastAppliedAt' | 'count'>[]) => entries.map((entry): QueryHistoryRow => ({ ...base(entry), status: 'loading', reason: 'checking' }));

export function deriveScreenHistory(derive: Derive, input: DraftInputs, store: DraftStore, normalize: (values: DraftValues) => DraftValues, replace: (values: DraftValues) => void, snapshot: ReturnType<DraftStore['history']['get']>) {
  const history = store.history;
  const scopeKey = JSON.stringify(input.global.scopeId);
  const tag = derive<Tag>('query-history/tag', [input.history, input.session, input.revision, input.identity, scopeKey, input.axes, input.allowed], () => ({ port: input.history, session: input.session, revision: input.revision, identity: input.identity, scope: scopeKey, axes: input.axes, allowed: input.allowed }));
  const enabled = input.menu?.query?.mode === 'apply' && input.history !== undefined;
  const userId = input.session.user.id; const menuId = input.menu?.id ?? ''; const scopeId = input.global.scopeId;
  const key = derive('query-history/key', [userId, menuId, scopeId], (): QueryHistoryKey => ({ userId, menuId, scopeId }));
  // The history actions depend on the stable draft inputs (#824).
  const historyCurrent = derive('query-history/historyCurrent', [history, tag, input, store], () => () => history.active() && sameTag(history.get().tag, tag) && input.adapter.session() === input.session && input.currentRevision() === input.revision && store.get()?.identity === input.identity && store.get()?.session === input.session);
  const authorizedScope = derive('query-history/authorizedScope', [input, key], () => () => input.allowed && (!(input.menu?.requiresScope || key.scopeId !== null) || (input.scope.status === 'valid' && input.scope.scopeId === key.scopeId && input.scope.validatedFor === input.session)));
  const authorized = authorizedScope();
  // What a check finds holds for one answer about the Scope: it is dropped, and a check under way is aborted, when that answer ends.
  const checks = derive('query-history/checks', [tag, authorized], () => new Set<AbortController>());
  const validate = derive('query-history/validate', [input, normalize, authorizedScope, checks, historyCurrent, key], () => async (entries: readonly HeldEntry[]): Promise<QueryHistoryRow[] | null> => {
    if (!entries.length) return [];
    const candidates = entries.map(entry => candidate(input, entry, normalize));
    if (!authorizedScope()) return entries.map(entry => ({ ...base(entry), status: input.scope.status === 'validating' ? 'loading' : 'unavailable', reason: input.scope.status === 'validating' ? 'checking' : 'permission' }));
    const controller = new AbortController();
    checks.add(controller);
    try {
      let rooms = new Set<string>();
      if (key.scopeId !== null) {
        try {
          const result = await input.adapter.validateScope(key.scopeId, controller.signal);
          if (controller.signal.aborted) return null;
          if (result.status !== 'valid') return entries.map(entry => ({ ...base(entry), status: 'unavailable', reason: 'permission' }));
          rooms = new Set(result.grantedRooms);
        } catch { return controller.signal.aborted ? null : entries.map(entry => ({ ...base(entry), status: 'unavailable', reason: 'permission' })); }
      }
      if (controller.signal.aborted || !historyCurrent()) return null;
      const allowed = candidates.map(value => value !== null && (value.global.roomNames ?? []).every(room => rooms.has(room)));
      const ids = [...new Set(candidates.flatMap((value, index) => allowed[index] ? value?.global.selection ?? [] : []))];
      let resolved: Map<string, string> | null = new Map();
      if (ids.length) {
        try {
          if (key.scopeId === null) resolved = null;
          else {
            const result = await input.adapter.resolveSelection({ scopeId: key.scopeId, ids }, controller.signal);
            resolved = new Map(result.items.map(item => [item.id, item.status]));
          }
        } catch { resolved = null; }
      }
      if (controller.signal.aborted) return null;
      return entries.map((entry, index) => {
        const value = candidates[index];
        if (!value) return { ...base(entry), status: 'unavailable', reason: 'invalid' };
        if (!allowed[index] || !(value.global.selection ?? []).every(id => resolved?.get(id) === 'ok')) return { ...base(entry), status: 'unavailable', reason: 'permission' };
        return { ...base(entry), status: 'ready', candidate: value };
      });
    } finally { checks.delete(controller); }
  });
  const begin = derive('query-history/begin', [history, historyCurrent], () => (of: 'list' | 'rows') => {
    const read = { of }; const view = history.get();
    history.put({ ...view, status: of === 'list' ? 'loading' : view.status, read });
    return () => historyCurrent() && history.get().read === read;
  });
  const check = derive('query-history/check', [input, history, begin, validate], () => async () => {
    const newest = begin('rows');
    const { raw, opened } = history.get();
    // Revisit checks only the newest; opening checks every displayed entry in one batch.
    const rows = await validate(opened ? raw : raw.slice(0, 1));
    if (newest()) history.put({ ...history.get(), rows: rows ? [...rows, ...unchecked(raw.slice(rows.length))] : unchecked(raw), read: null });
  });
  const load = derive('query-history/load', [input, history, historyCurrent, begin, key], () => () => {
    const store = input.history;
    if (!store || !historyCurrent()) return;
    const newest = begin('list');
    void Promise.resolve().then(() => store.list(key)).then(entries => {
      if (!newest()) return;
      const raw = history.hold([...entries].sort(compareQueryHistory).slice(0, 10));
      const view = history.get();
      // A save or a removal that failed since this read began is still to be told.
      history.put({ ...view, status: view.status === 'unavailable' ? 'unavailable' : 'ready', raw, rows: unchecked(raw), read: null });
    }).catch(() => { if (newest()) history.put({ ...history.get(), status: 'unavailable', read: null }); });
  });
  function refresh() {
    if (!enabled) return;
    const view = history.get();
    if (sameTag(view.tag, tag)) {
      if (view.read === null && view.rows[0]?.status === 'loading' && input.scope.status !== 'validating' && (view.opened || historyEmpty(input))) void check();
      return;
    }
    history.put({ tag, status: enabled ? 'loading' : 'disabled', raw: [], rows: [], opened: false, read: null });
    if (enabled) load();
  }
  const forget = derive('query-history/forget', [history, tag, authorized], () => () => {
    const view = history.get();
    if (sameTag(view.tag, tag) && view.rows.some(row => row.status !== 'loading')) history.put({ ...view, rows: unchecked(view.rows) });
  });
  function listen() {
    const port = input.history;
    if (!port || !enabled) return;
    let listeners = changes.get(port);
    if (!listeners) { listeners = new Set(); changes.set(port, listeners); }
    const listener = (changed: QueryHistoryKey) => { if (JSON.stringify(changed) === JSON.stringify(key) && historyCurrent()) load(); };
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  const visible = sameTag(snapshot.tag, tag) ? snapshot : null;
  function initializeDraft() {
    const state = store.get(); const view = history.get();
    if (!enabled || !historyCurrent() || !state || state.historyInitialized || view.status !== 'ready' || view.rows[0]?.status === 'loading' || !authorizedScope()) return;
    // No screen reads this mark. A restored row below is announced by `replace`.
    store.settle({ ...state, historyInitialized: true });
    if (state.editRevision !== 0 || !historyEmpty(input) || !view.rows.length) return;
    const [row] = view.rows;
    if (row !== undefined && row.status === 'ready') replace(row.candidate);
  }
  const status = enabled ? visible?.status ?? 'loading' : 'disabled';
  // A masked row keeps one identity while its inputs are equal, so the render converges (#824).
  const rows = visible?.rows;
  // The rows of the last read stay while the list is read again, unchecked, so only the row that was removed leaves.
  const shown = authorized && visible?.read?.of !== 'list';
  const entries = derive('query-history/entries', [enabled, rows, shown], () => enabled ? (rows ?? []).map(row => row.status !== 'ready' || shown ? row : { ...base(row), status: 'loading' as const, reason: 'checking' as const }) : []);
  const queryHistory = derive('query-history/queryHistory', [status, entries, historyCurrent, enabled, history, load, authorizedScope, store, validate, replace, input.history, key], (): QueryHistory => ({
    status, entries,
    open() {
      if (!historyCurrent() || !enabled || history.get().opened) return;
      history.put({ ...history.get(), opened: true }); load();
    },
    async restore(row) {
      if (!historyCurrent() || !authorizedScope()) return false;
      // Only a row drawn now: a row held from before a read or an earlier check is not in the list any more. The row itself is checked below.
      const source = history.get(); const index = source.rows.indexOf(row);
      if (index < 0 || source.read?.of === 'list' || row.status === 'unavailable') return false;
      const entry = source.raw[index];
      if (entry === undefined) return false;
      const revision = store.get()?.editRevision;
      const addressGeneration = store.get()?.addressGeneration;
      const checked = await validate([entry]);
      if (!checked || !historyCurrent() || history.get().raw !== source.raw || history.get().read?.of === 'list' || store.get()?.editRevision !== revision || store.get()?.addressGeneration !== addressGeneration) return false;
      const [next] = checked;
      if (next === undefined || next.status !== 'ready') {
        if (next !== undefined) history.put({ ...history.get(), rows: history.get().rows.map((old, i) => i === index ? next : old) });
        return false;
      }
      replace(next.candidate); return true;
    },
    async remove(id) {
      if (!historyCurrent() || !input.history) return;
      const owner = historyOwner(history);
      try { await input.history.remove(key, id); historyChanged(input.history, key); } catch { historyFailed(history, owner); }
    },
    async clear() {
      if (!historyCurrent() || !input.history) return;
      const owner = historyOwner(history);
      try { await input.history.clear(key); historyChanged(input.history, key); } catch { historyFailed(history, owner); }
    },
  }));
  return { history, checks, queryHistory, forget, refresh, listen, initializeDraft };
}

export function useScreenHistoryEffects({ history, checks, forget, refresh, listen, initializeDraft }: ReturnType<typeof deriveScreenHistory>) {
  useLayoutEffect(() => history.retain(), [history]);
  useLayoutEffect(() => () => { checks.forEach(controller => controller.abort()); checks.clear(); }, [checks]);
  useLayoutEffect(forget, [forget]);
  useLayoutEffect(refresh);
  useLayoutEffect(listen);
  useLayoutEffect(initializeDraft);
}
