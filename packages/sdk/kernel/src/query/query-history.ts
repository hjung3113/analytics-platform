import { useLayoutEffect } from 'react';
import { buildQuery, compareHistoryText, compareQueryHistory, emptyGlobal, parseQuery, RETURN_TO_KEY, withoutReturnTo, type GlobalContext, type Pair, type QueryHistoryEntry, type QueryHistoryKey, type QueryHistoryStore, type Session } from '@ap/contracts';
import { useHostPlatform } from '../platform/hooks';
import { firstDrillProblem, hasDrillBasis } from '../context/drillReset';
import type { Derive } from '../stable-derivation';
import type { ScreenVisit } from '../platform/visit';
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
  /**
   * Opening reads the list again, or joins the read under way; a value is shown only after the check that began after that read answered.
   * Returns the function that ends this opening: its mark goes, and with it what its checks found. Only the current visit opens.
   * An accepted write makes every active list of its key read again, opened or not.
   */
  open: () => () => void;
};
export function useQueryHistory(): QueryHistory { return useHostPlatform().queryHistory; }

// Store ports remain swappable; an app-local bus refreshes screens after accepted mutations. An accepted one changed the stored rows,
// so every list of its key reads them again, whichever visit or session sent it. Each listener gets the read's token: the providers of
// one pane share one list state, so the first of them starts the read and the others find it under way.
const changes = new WeakMap<QueryHistoryStore, Set<(key: QueryHistoryKey, reading: object) => void>>();
export function historyChanged(port: QueryHistoryStore, key: QueryHistoryKey) { const reading = {}; changes.get(port)?.forEach(listener => listener(key, reading)); }
type Tag = { port: QueryHistoryStore | undefined; session: Session; revision: number; identity: string; scope: string; axes: DraftInputs['axes']; allowed: boolean };
type HeldEntry = QueryHistoryEntry & { key: string };
/**
 * Several providers of one pane share the stored rows, and nothing that was found about them: what a check found lies under the answer
 * about the Scope it was asked for, so no provider and no later answer can take it for its own. `end` aborts when the answer, or its provider, ends.
 * `tag` is the provider's, so the end of an opening takes what its answers found and no other provider's.
 */
type Answer = { tag: Tag; end: AbortController };
/** What the checks under one answer found for one list, by row key. A row that is not in it is still being checked. `opened` says whether they covered every row, or only the newest. */
type Check = { raw: readonly HeldEntry[]; opened: boolean; found: ReadonlyMap<string, QueryHistoryRow> };
/**
 * `raw` is what the newest read of the list that ended gave for `tag`: its rows, or nothing when it failed; `reading` is the read under way
 * until it ends. `refused` holds the visits whose save, removal or clear was refused since that read began, for a refused write leaves the rows.
 */
type HistorySnapshot = { tag: Tag | null; status: QueryHistory['status']; raw: readonly HeldEntry[]; reading: object | null; refused: ReadonlySet<ScreenVisit>; checks: ReadonlyMap<Answer, Check> };
/**
 * Whether the provider's control shows the list: `opening` is the present opening, or nothing. While one stands every row is checked, else only
 * the newest, for a revisit may restore it. `ended` says an opening ended here, after which the newest is not checked in advance once the draft
 * is initialized. Both end with the provider or its tag.
 */
type Shown = { opening: object | null; ended: boolean };
/** Counts for every tab together: a list that shows another tab's rows must not take them for its own. */
let issued = 0;
export function createHistoryState() {
  let state: HistorySnapshot = { tag: null, status: 'disabled', raw: [], reading: null, refused: new Set(), checks: new Map() };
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
  const answer = derive<Answer>('query-history/answer', [tag, input.scope], () => ({ tag, end: new AbortController() }));
  const shown = derive<Shown>('query-history/shown', [tag], () => ({ opening: null, ended: false }));
  // An action and a notice belong to the visit they came from (Kernel §5); a read of the list belongs to its key.
  const acting = derive('query-history/acting', [historyCurrent, input], () => () => historyCurrent() && input.visit.isCurrent());
  const refused = derive('query-history/refused', [acting, history, input], () => () => { if (acting()) history.put({ ...history.get(), refused: new Set(history.get().refused).add(input.visit) }); });
  const validate = derive('query-history/validate', [input, normalize, authorizedScope, historyCurrent, key], () => async (entries: readonly HeldEntry[], signal: AbortSignal): Promise<QueryHistoryRow[] | null> => {
    if (!entries.length) return [];
    const list = history.get().raw;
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
    // A check belongs to the list it began with: one whose list was replaced while the Scope was asked asks nothing about the equipment.
    if (signal.aborted || !historyCurrent() || history.get().raw !== list) return null;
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
  /** Keeps what a check found for my answer. A refusal stands until the list or the answer is new, whichever check ends last. */
  const settle = derive('query-history/settle', [history, answer], () => (raw: readonly HeldEntry[], rows: readonly QueryHistoryRow[]) => {
    const view = history.get(); const mine = view.checks.get(answer);
    if (mine?.raw !== raw) return;
    const found = new Map(mine.found);
    for (const row of rows) if (found.get(row.key)?.status !== 'unavailable') found.set(row.key, row);
    history.put({ ...view, checks: new Map(view.checks).set(answer, { ...mine, found }) });
  });
  const check = derive('query-history/check', [history, tag, answer, validate, settle, shown], () => () => {
    const view = history.get(); const { raw } = view; const opened = shown.opening !== null; const { signal } = answer.end;
    const mine = view.checks.get(answer);
    history.put({ ...view, checks: new Map(view.checks).set(answer, { raw, opened, found: mine?.raw === raw ? mine.found : new Map() }) });
    // Revisit checks only the newest; opening checks every displayed entry in one batch.
    void validate(opened ? raw : raw.slice(0, 1), signal).then(rows => { if (rows && !signal.aborted) settle(raw, rows); });
  });
  const load = derive('query-history/load', [input, history, historyCurrent, key], () => (reading: object = {}) => {
    const store = input.history;
    if (!store || !historyCurrent() || history.get().reading === reading) return;
    history.put({ ...history.get(), status: 'loading', reading, refused: new Set() });
    const newest = () => historyCurrent() && history.get().reading === reading;
    void Promise.resolve().then(() => store.list(key)).then(entries => {
      if (!newest()) return;
      history.put({ ...history.get(), status: 'ready', raw: history.hold([...entries].sort(compareQueryHistory).slice(0, 10)), reading: null });
    }).catch(() => {
      // A failed read leaves no rows: a removal or a clear that succeeded meanwhile does not say which row it took.
      if (newest()) history.put({ ...history.get(), status: 'unavailable', raw: [], reading: null });
    });
  });
  function refresh() {
    if (!enabled) return;
    const view = history.get();
    if (sameTag(view.tag, tag)) {
      const mine = view.checks.get(answer);
      const opened = shown.opening !== null;
      const due = mine?.raw !== view.raw || mine.opened !== opened;
      // Outside an opening only the newest row is checked, for a revisit may restore it, and after an ended opening only until the draft is initialized.
      const revisit = historyEmpty(input) && !(shown.ended && store.get()?.historyInitialized);
      if (view.reading === null && view.raw.length > 0 && due && input.scope.status !== 'validating' && (opened || revisit)) check();
      return;
    }
    history.put({ tag, status: enabled ? 'loading' : 'disabled', raw: [], reading: null, refused: new Set(), checks: new Map() });
    if (enabled) load();
  }
  function listen() {
    const port = input.history;
    if (!port || !enabled) return;
    let listeners = changes.get(port);
    if (!listeners) { listeners = new Set(); changes.set(port, listeners); }
    const listener = (changed: QueryHistoryKey, reading: object) => { if (JSON.stringify(changed) === JSON.stringify(key) && historyCurrent()) load(reading); };
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  const visible = sameTag(snapshot.tag, tag) ? snapshot : null;
  function initializeDraft() {
    const state = store.get(); const view = history.get(); const mine = view.checks.get(answer);
    const row = mine?.raw === view.raw ? mine.found.get(view.raw[0]?.key ?? '') : undefined;
    const unanswered = view.raw.length > 0 && historyEmpty(input) && row === undefined;
    if (!enabled || !historyCurrent() || !state || state.historyInitialized || view.status !== 'ready' || unanswered || !authorizedScope()) return;
    // No screen reads this mark. A restored row below is announced by `replace`.
    store.settle({ ...state, historyInitialized: true });
    if (state.editRevision !== 0 || !historyEmpty(input)) return;
    if (row !== undefined && row.status === 'ready') replace(row.candidate);
  }
  const told = visible?.refused.has(input.visit) ? 'unavailable' : visible?.status ?? 'loading';
  const status = enabled ? told : 'disabled';
  // A masked row keeps one identity while its inputs are equal, so the render converges (#824).
  const raw = visible?.raw; const mine = visible?.checks.get(answer);
  const found = visible?.reading === null && mine?.raw === raw ? mine?.found : undefined;
  const entries = derive('query-history/entries', [enabled, raw, found], () => enabled ? (raw ?? []).map(entry => found?.get(entry.key) ?? unchecked(entry)) : []);
  const queryHistory = derive('query-history/queryHistory', [status, entries, tag, shown, acting, refused, answer, enabled, history, load, authorizedScope, store, validate, settle, replace, input.history, key], (): QueryHistory => ({
    status, entries,
    open() {
      // Every opening reads the list again or joins the read under way, so nothing a check found about the earlier list is shown; the
      // new list has a new `raw`, and a check's result lies under its `raw`. Only a current visit opens: an `open` held from an earlier
      // visit sets no mark. The returned function ends this opening alone, also when a newer one began meanwhile: the mark goes, and with
      // it what the checks under this provider's answers found, so no row shows a value outside an opening.
      if (!enabled || !acting()) return () => {};
      const opening = {};
      shown.opening = opening;
      if (history.get().reading === null) load();
      return () => {
        if (shown.opening !== opening) return;
        shown.opening = null; shown.ended = true;
        const view = history.get();
        const checks = new Map([...view.checks].filter(([owner]) => owner.tag !== tag));
        if (checks.size !== view.checks.size) history.put({ ...view, checks });
      };
    },
    async restore(row) {
      const { signal } = answer.end; const { raw } = history.get();
      const entry = raw.find(held => held.key === row.key);
      const revision = store.get()?.editRevision; const addressGeneration = store.get()?.addressGeneration;
      const refusedNow = () => { const mine = history.get().checks.get(answer); return mine?.raw === raw && mine.found.get(row.key)?.status === 'unavailable'; };
      const may = () => acting() && authorizedScope() && !signal.aborted && history.get().reading === null && history.get().raw === raw && !refusedNow()
        && store.get()?.editRevision === revision && store.get()?.addressGeneration === addressGeneration;
      if (entry === undefined || row.status === 'unavailable' || !may()) return false;
      const next = (await validate([entry], signal))?.[0];
      // A refusal belongs to the row under this answer, so it reaches the list also when the person edited or moved meanwhile; only the
      // replacement needs the draft and the address that asked.
      if (next === undefined) return false;
      if (next.status !== 'ready') { settle(raw, [next]); return false; }
      if (!may()) return false;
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
    return () => {
      answer.end.abort();
      const view = history.get();
      if (!view.checks.has(answer)) return;
      const checks = new Map(view.checks);
      checks.delete(answer);
      history.put({ ...view, checks });
    };
  }, [answer, history]);
  useLayoutEffect(refresh);
  useLayoutEffect(listen);
  useLayoutEffect(initializeDraft);
}
