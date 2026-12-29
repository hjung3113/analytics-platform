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
type HeldEntry = QueryHistoryEntry & { key: string };
/**
 * Several providers of one pane share the stored rows, and nothing that was found about them: what a check found lies under the answer
 * about the Scope it was asked for, so no provider and no later answer can take it for its own. `end` aborts when the answer, or its provider, ends.
 */
type Answer = { end: AbortController };
/** What one answer found for one list; `rows` is null while it is under way. */
type Check = { raw: readonly HeldEntry[]; opened: boolean; signal: AbortSignal; rows: readonly QueryHistoryRow[] | null };
/** `raw` is the last read of the list that succeeded for `tag`; `reading` the newest one until it ends. `opened` holds the tags of the providers that show the list. */
type HistorySnapshot = { tag: Tag | null; status: QueryHistory['status']; raw: readonly HeldEntry[]; opened: ReadonlySet<Tag>; reading: object | null; checks: ReadonlyMap<Answer, Check> };
/** Counts for every tab together: a list that shows another tab's rows must not take them for its own. */
let issued = 0;
export function createHistoryState() {
  let state: HistorySnapshot = { tag: null, status: 'disabled', raw: [], opened: new Set(), reading: null, checks: new Map() };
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

const unchecked = (entry: HeldEntry): QueryHistoryRow => ({ ...base(entry), status: 'loading', reason: 'checking' });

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
  const answer = derive<Answer>('query-history/answer', [tag, input.scope], () => ({ end: new AbortController() }));
  // An action and a notice belong to the visit they came from (Kernel §5); a read of the list belongs to its key.
  const acting = derive('query-history/acting', [historyCurrent, input], () => () => historyCurrent() && input.visit.isCurrent());
  const refused = derive('query-history/refused', [acting, history], () => () => { if (acting()) history.put({ ...history.get(), status: 'unavailable' }); });
  const validate = derive('query-history/validate', [input, normalize, authorizedScope, historyCurrent, key], () => async (entries: readonly HeldEntry[], signal: AbortSignal): Promise<QueryHistoryRow[] | null> => {
    if (!entries.length) return [];
    const candidates = entries.map(entry => candidate(input, entry, normalize));
    if (!authorizedScope()) return entries.map(entry => ({ ...base(entry), status: input.scope.status === 'validating' ? 'loading' : 'unavailable', reason: input.scope.status === 'validating' ? 'checking' : 'permission' }));
    let rooms = new Set<string>();
    if (key.scopeId !== null) {
      try {
        const result = await input.adapter.validateScope(key.scopeId, signal);
        if (signal.aborted) return null;
        if (result.status !== 'valid') return entries.map(entry => ({ ...base(entry), status: 'unavailable', reason: 'permission' }));
        rooms = new Set(result.grantedRooms);
      } catch { return signal.aborted ? null : entries.map(entry => ({ ...base(entry), status: 'unavailable', reason: 'permission' })); }
    }
    if (signal.aborted || !historyCurrent()) return null;
    const allowed = candidates.map(value => value !== null && (value.global.roomNames ?? []).every(room => rooms.has(room)));
    const ids = [...new Set(candidates.flatMap((value, index) => allowed[index] ? value?.global.selection ?? [] : []))];
    let resolved: Map<string, string> | null = new Map();
    if (ids.length) {
      try {
        if (key.scopeId === null) resolved = null;
        else {
          const result = await input.adapter.resolveSelection({ scopeId: key.scopeId, ids }, signal);
          resolved = new Map(result.items.map(item => [item.id, item.status]));
        }
      } catch { resolved = null; }
    }
    if (signal.aborted) return null;
    return entries.map((entry, index) => {
      const value = candidates[index];
      if (!value) return { ...base(entry), status: 'unavailable', reason: 'invalid' };
      if (!allowed[index] || !(value.global.selection ?? []).every(id => resolved?.get(id) === 'ok')) return { ...base(entry), status: 'unavailable', reason: 'permission' };
      return { ...base(entry), status: 'ready', candidate: value };
    });
  });
  const check = derive('query-history/check', [history, tag, answer, validate], () => () => {
    const { raw, opened: openers } = history.get(); const opened = openers.has(tag); const { signal } = answer.end;
    const write = (rows: Check['rows']) => {
      const now = history.get();
      history.put({ ...now, checks: new Map([...now.checks].filter(([other]) => !other.end.signal.aborted)).set(answer, { raw, opened, signal, rows }) });
    };
    write(null);
    // Revisit checks only the newest; opening checks every displayed entry in one batch.
    void validate(opened ? raw : raw.slice(0, 1), signal).then(rows => {
      const mine = history.get().checks.get(answer);
      if (rows && !signal.aborted && mine?.raw === raw && mine.opened === opened) write(rows);
    });
  });
  const load = derive('query-history/load', [input, history, historyCurrent, key], () => () => {
    const store = input.history;
    if (!store || !historyCurrent()) return;
    const reading = {};
    history.put({ ...history.get(), status: 'loading', reading });
    const newest = () => historyCurrent() && history.get().reading === reading;
    void Promise.resolve().then(() => store.list(key)).then(entries => {
      if (!newest()) return;
      const view = history.get();
      // A save or a removal that failed since this read began is still to be told.
      history.put({ ...view, status: view.status === 'unavailable' ? 'unavailable' : 'ready', raw: history.hold([...entries].sort(compareQueryHistory).slice(0, 10)), reading: null });
    }).catch(() => { if (newest()) history.put({ ...history.get(), status: 'unavailable', reading: null }); });
  });
  function refresh() {
    if (!enabled) return;
    const view = history.get();
    if (sameTag(view.tag, tag)) {
      const mine = view.checks.get(answer);
      const due = mine?.raw !== view.raw || mine.opened !== view.opened.has(tag) || mine.signal !== answer.end.signal;
      if (view.reading === null && view.raw.length > 0 && due && input.scope.status !== 'validating' && (view.opened.has(tag) || historyEmpty(input))) check();
      return;
    }
    history.put({ tag, status: enabled ? 'loading' : 'disabled', raw: [], opened: new Set(), reading: null, checks: new Map() });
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
    const state = store.get(); const view = history.get(); const mine = view.checks.get(answer);
    const row = mine?.raw === view.raw ? mine.rows?.[0] : undefined;
    const unanswered = view.raw.length > 0 && historyEmpty(input) && row === undefined;
    if (!enabled || !historyCurrent() || !state || state.historyInitialized || view.status !== 'ready' || unanswered || !authorizedScope()) return;
    // No screen reads this mark. A restored row below is announced by `replace`.
    store.settle({ ...state, historyInitialized: true });
    if (state.editRevision !== 0 || !historyEmpty(input)) return;
    if (row !== undefined && row.status === 'ready') replace(row.candidate);
  }
  const status = enabled ? visible?.status ?? 'loading' : 'disabled';
  // A masked row keeps one identity while its inputs are equal, so the render converges (#824).
  const raw = visible?.raw; const mine = visible?.checks.get(answer);
  const found = visible?.reading === null && mine?.raw === raw ? mine?.rows : undefined;
  const entries = derive('query-history/entries', [enabled, raw, found], () => enabled ? (raw ?? []).map((entry, index) => found?.[index] ?? unchecked(entry)) : []);
  const queryHistory = derive('query-history/queryHistory', [status, entries, tag, acting, refused, answer, enabled, history, load, authorizedScope, store, validate, replace, input.history, key], (): QueryHistory => ({
    status, entries,
    open() {
      // A read under way is joined; one that failed is tried again when the control is opened again.
      const view = history.get();
      if (!acting() || !enabled || (view.opened.has(tag) && view.status !== 'unavailable')) return;
      history.put({ ...view, opened: new Set(view.opened).add(tag) });
      if (view.reading === null) load();
    },
    async restore(row) {
      const { signal } = answer.end; const { raw } = history.get();
      const entry = raw.find(held => held.key === row.key);
      const revision = store.get()?.editRevision; const addressGeneration = store.get()?.addressGeneration;
      const may = () => acting() && authorizedScope() && !signal.aborted && history.get().reading === null && history.get().raw === raw
        && store.get()?.editRevision === revision && store.get()?.addressGeneration === addressGeneration;
      if (entry === undefined || row.status === 'unavailable' || !may()) return false;
      const next = (await validate([entry], signal))?.[0];
      if (next === undefined || !may()) return false;
      if (next.status !== 'ready') {
        const view = history.get(); const mine = view.checks.get(answer);
        if (mine?.raw === raw && mine.rows) {
          const rows = raw.map((held, i) => held === entry ? next : mine.rows?.[i] ?? unchecked(held));
          history.put({ ...view, checks: new Map(view.checks).set(answer, { ...mine, rows }) });
        }
        return false;
      }
      replace(next.candidate); return true;
    },
    async remove(id) {
      if (!acting() || !input.history) return;
      try { await input.history.remove(key, id); historyChanged(input.history, key); } catch { refused(); }
    },
    async clear() {
      if (!acting() || !input.history) return;
      try { await input.history.clear(key); historyChanged(input.history, key); } catch { refused(); }
    },
  }));
  return { history, answer, refused, queryHistory, refresh, listen, initializeDraft };
}

export function useScreenHistoryEffects({ history, answer, refresh, listen, initializeDraft }: ReturnType<typeof deriveScreenHistory>) {
  useLayoutEffect(() => history.retain(), [history]);
  useLayoutEffect(() => {
    // Strict Mode and a hidden screen that is shown again run this effect anew for an answer that still stands.
    if (answer.end.signal.aborted) answer.end = new AbortController();
    return () => { answer.end.abort(); };
  }, [answer]);
  useLayoutEffect(refresh);
  useLayoutEffect(listen);
  useLayoutEffect(initializeDraft);
}
