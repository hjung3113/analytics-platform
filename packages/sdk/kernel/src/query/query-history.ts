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

// Store ports remain swappable; an app-local bus refreshes screens after accepted mutations.
const changes = new WeakMap<QueryHistoryStore, Set<(key: QueryHistoryKey) => void>>();
export function historyChanged(port: QueryHistoryStore, key: QueryHistoryKey) { changes.get(port)?.forEach(listener => listener(key)); }
type Tag = { port: QueryHistoryStore | undefined; session: Session; revision: number; identity: string; scope: string; axes: DraftInputs['axes']; allowed: boolean };
type HeldEntry = QueryHistoryEntry & { key: string };
/** `raw` and `rows` are the last read that succeeded for `tag`. `read` is the newest read until its rows are checked; an older one lands nowhere. */
type HistorySnapshot = { tag: Tag | null; status: QueryHistory['status']; raw: readonly HeldEntry[]; rows: readonly QueryHistoryRow[]; opened: boolean; read: object | null };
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

export function deriveScreenHistory(derive: Derive, input: DraftInputs, store: DraftStore, normalize: (values: DraftValues) => DraftValues, replace: (values: DraftValues) => void, snapshot: ReturnType<DraftStore['history']['get']>) {
  const history = store.history;
  const scopeKey = JSON.stringify(input.global.scopeId);
  const tag = derive<Tag>('query-history/tag', [input.history, input.session, input.revision, input.identity, scopeKey, input.axes, input.allowed], () => ({ port: input.history, session: input.session, revision: input.revision, identity: input.identity, scope: scopeKey, axes: input.axes, allowed: input.allowed }));
  const checks = derive('query-history/checks', [tag], () => new Set<AbortController>());
  const enabled = input.menu?.query?.mode === 'apply' && input.history !== undefined;
  const userId = input.session.user.id; const menuId = input.menu?.id ?? ''; const scopeId = input.global.scopeId;
  const key = derive('query-history/key', [userId, menuId, scopeId], (): QueryHistoryKey => ({ userId, menuId, scopeId }));
  // The history actions depend on the stable draft inputs (#824).
  const historyCurrent = derive('query-history/historyCurrent', [history, tag, input, store], () => () => history.active() && sameTag(history.get().tag, tag) && input.adapter.session() === input.session && input.currentRevision() === input.revision && store.get()?.identity === input.identity && store.get()?.session === input.session);
  const authorizedScope = derive('query-history/authorizedScope', [input, key], () => () => input.allowed && (!(input.menu?.requiresScope || key.scopeId !== null) || (input.scope.status === 'valid' && input.scope.scopeId === key.scopeId && input.scope.validatedFor === input.session)));
  const validate = derive('query-history/validate', [input, normalize, authorizedScope, checks, historyCurrent, key], () => async (entries: readonly HeldEntry[]): Promise<QueryHistoryRow[]> => {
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
          if (result.status !== 'valid') return entries.map(entry => ({ ...base(entry), status: 'unavailable', reason: 'permission' }));
          rooms = new Set(result.grantedRooms);
        } catch { return entries.map(entry => ({ ...base(entry), status: 'unavailable', reason: 'permission' })); }
      }
      if (controller.signal.aborted || !historyCurrent()) return entries.map(entry => ({ ...base(entry), status: 'unavailable', reason: 'permission' }));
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
      return entries.map((entry, index) => {
        const value = candidates[index];
        if (!value) return { ...base(entry), status: 'unavailable', reason: 'invalid' };
        if (!allowed[index] || !(value.global.selection ?? []).every(id => resolved?.get(id) === 'ok')) return { ...base(entry), status: 'unavailable', reason: 'permission' };
        return { ...base(entry), status: 'ready', candidate: value };
      });
    } finally { checks.delete(controller); }
  });
  // A failure is told beside the rows: they stay as the last read left them, and a read under way still lands.
  const fail = derive('query-history/fail', [historyCurrent, history], () => () => { if (historyCurrent()) history.put({ ...history.get(), status: 'unavailable' }); });
  const load = derive('query-history/load', [input, history, historyCurrent, validate, fail, key], () => () => {
    const store = input.history;
    if (!store || !historyCurrent()) return;
    const read = {};
    const newest = () => historyCurrent() && history.get().read === read;
    history.put({ ...history.get(), status: 'loading', read });
    void Promise.resolve().then(() => store.list(key)).then(async entries => {
      if (!newest()) return;
      const raw = history.hold([...entries].sort(compareQueryHistory).slice(0, 10));
      const checking: QueryHistoryRow[] = raw.map(entry => ({ ...base(entry), status: 'loading', reason: 'checking' }));
      const view = history.get();
      // A save or a removal that failed since this read began is still to be told.
      history.put({ ...view, status: view.status === 'unavailable' ? 'unavailable' : 'ready', raw, rows: checking });
      // Revisit checks only the newest; opening checks every displayed entry in one batch.
      const rows = await validate(view.opened ? raw : historyEmpty(input) ? raw.slice(0, 1) : []);
      if (newest()) history.put({ ...history.get(), rows: [...rows, ...checking.slice(rows.length)], read: null });
    }).catch(() => { if (newest()) history.put({ ...history.get(), status: 'unavailable', read: null }); });
  });
  function refresh() {
    if (!enabled) return;
    const view = history.get();
    if (sameTag(view.tag, tag)) {
      if (view.status === 'ready' && view.read === null && view.rows[0]?.status === 'loading' && authorizedScope() && (view.opened || historyEmpty(input))) load();
      return;
    }
    history.put({ tag, status: enabled ? 'loading' : 'disabled', raw: [], rows: [], opened: false, read: null });
    if (enabled) load();
  }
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
  const authorized = authorizedScope();
  const rows = visible?.rows;
  // The rows of the last read stay while the list is read again, unchecked, so only the row that was removed leaves.
  const shown = authorized && visible?.read === null;
  const entries = derive('query-history/entries', [enabled, rows, shown], () => enabled ? (rows ?? []).map(row => row.status !== 'ready' || shown ? row : { ...base(row), status: 'loading' as const, reason: 'checking' as const }) : []);
  const queryHistory = derive('query-history/queryHistory', [status, entries, historyCurrent, enabled, history, load, authorizedScope, store, validate, replace, input.history, key, fail], (): QueryHistory => ({
    status, entries,
    open() {
      if (!historyCurrent() || !enabled || history.get().opened) return;
      history.put({ ...history.get(), opened: true }); load();
    },
    async restore(row) {
      if (!historyCurrent() || !authorizedScope()) return false;
      const source = history.get(); const index = source.rows.indexOf(row);
      if (index < 0 || row.status !== 'ready') return false;
      const entry = source.raw[index];
      if (entry === undefined) return false;
      const revision = store.get()?.editRevision;
      const addressGeneration = store.get()?.addressGeneration;
      const checked = await validate([entry]);
      if (!historyCurrent() || history.get() !== source || store.get()?.editRevision !== revision || store.get()?.addressGeneration !== addressGeneration) return false;
      const [next] = checked;
      if (next === undefined || next.status !== 'ready') {
        if (next !== undefined) history.put({ ...source, rows: source.rows.map((old, i) => i === index ? next : old) });
        return false;
      }
      replace(next.candidate); return true;
    },
    async remove(id) {
      if (!historyCurrent() || !input.history) return;
      try { await input.history.remove(key, id); if (historyCurrent()) historyChanged(input.history, key); } catch { fail(); }
    },
    async clear() {
      if (!historyCurrent() || !input.history) return;
      try { await input.history.clear(key); if (historyCurrent()) historyChanged(input.history, key); } catch { fail(); }
    },
  }));
  return { history, checks, queryHistory, refresh, listen, initializeDraft };
}

export function useScreenHistoryEffects({ history, checks, refresh, listen, initializeDraft }: ReturnType<typeof deriveScreenHistory>) {
  useLayoutEffect(() => history.retain(), [history]);
  useLayoutEffect(() => () => { checks.forEach(controller => controller.abort()); checks.clear(); }, [checks]);
  useLayoutEffect(refresh);
  useLayoutEffect(listen);
  useLayoutEffect(initializeDraft);
}
