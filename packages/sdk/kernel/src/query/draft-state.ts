import { decodePageConditions, PageConditionError } from './page-conditions';
import { hasRequiredContextAlternative, TARGET_CONTEXT_KEYS } from './condition-preset';
import { useInsertionEffect, useLayoutEffect } from 'react';
import { buildQuery, calendarPeriod, CUSTOM_GROUP_AXIS, emptyGlobal, incompleteMetricPair, missingRequiredContext, pageConditionKeys, parseQuery, sameGlobal, shift, type ContextKey, type EquipmentAxisDescriptor, type GlobalContext, type Pair, type PlatformAdapter, type Session } from '@ap/contracts';
import { createHistoryState, deriveScreenHistory, useScreenHistoryEffects, canonicalHistoryQuery, historyChanged } from './query-history';
import { queryHistoryId, type QueryHistoryStore, type QueryHistoryKey, type QueryHistoryEntry } from '@ap/contracts';
import { classifyMetricInit } from '../registry/metric-init';
import { menuAnalysisSelections } from '../registry/analysis-selections';
import { CONTEXT_LABELS } from '../context/contextLabels';
import { CUSTOM_GROUP_LABELS, type MenuEntry } from '../registry/registry';
import { dropResetKeys } from '../context/paneContext';
import { firstDrillProblem, hasDrillBasis } from '../context/drillReset';
import { parseAnalysisSelection } from '../context/analysisSelectionCodec';
import type { QueryDraft, QueryMissing } from './query-draft';
import type { ScopeState } from '../platform/platform';
import type { HostPlatform } from '../platform/types';
import { QUERY_TARGET_LABEL } from '../i18n';
import { shallowEqual } from '../stable';
import type { Place } from '../platform/tab-stamp';
import type { nextDerivation } from '../stable-derivation';

export type DraftValues = QueryDraft['draft'];
type Values = DraftValues;
type RecordEvent = { port: QueryHistoryStore; key: QueryHistoryKey; entry: QueryHistoryEntry };
type Snapshot = { identity: string; record?: DraftInputs['record']; session: Session; address: string; addressGeneration: number; appliedRevision?: number; draft: Values; editRevision: number; historyInitialized: boolean; pageBasis?: GlobalContext; lastRestoreRevision?: number; pending: { drawing: symbol; target: string; dispatching: boolean; editRevision: number; record?: RecordEvent } | null };
export function createDraftStore() {
  let snapshot: Snapshot | null = null;
  const listeners = new Set<() => void>();
  let owner: symbol | undefined;
  const owns = (drawing: symbol) => owner === undefined || owner === drawing;
  return {
    // Remember the last committed drawing even after it unmounts. Its retained writers still work
    // until another drawing commits, and cleanup can never release a successor's ownership.
    register(drawing: symbol) { owner = drawing; },
    owns,
    history: createHistoryState(),
    get: () => snapshot,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    put: (drawing: symbol, next: Snapshot) => { if (owns(drawing) && snapshot !== next) { snapshot = next; listeners.forEach(fn => fn()); } },
    /** Writes without a notice. Only for a state whose readers already draw the same content. */
    settle: (drawing: symbol, next: Snapshot) => { if (owns(drawing)) snapshot = next; },
    clear: () => { snapshot = null; },
  };
}
export type DraftStore = ReturnType<typeof createDraftStore>;
export type DraftView = Pick<DraftStore, 'get' | 'subscribe'> & {
  history: Pick<DraftStore['history'], 'get' | 'subscribe'>;
};

/**
 * One draft store per live tab (ADR-0190), so unapplied conditions and history rows never cross tabs. `of` is the tab's own store, for a
 * screen's writers; a `view` follows whichever tab `current` names, for the one screen subscription that outlives a tab switch.
 */
export function createTabDrafts() {
  const stores = new Map<string, DraftStore>();
  const drafts = new Set<() => void>();
  const histories = new Set<() => void>();
  const of = (tab: string, place: Place = 'main'): DraftStore => {
    const key = JSON.stringify([tab, place]);
    let store = stores.get(key);
    if (!store) {
      store = createDraftStore();
      stores.set(key, store);
      store.subscribe(() => { for (const listener of drafts) listener(); });
      store.history.subscribe(() => { for (const listener of histories) listener(); });
    }
    return store;
  };
  const listen = (set: Set<() => void>, listener: () => void) => { set.add(listener); return () => { set.delete(listener); }; };
  const view = (current: () => string): DraftView => ({
    get: () => of(current()).get(),
    subscribe: listener => listen(drafts, listener),
    history: {
      get: () => of(current()).history.get(),
      subscribe: listener => listen(histories, listener),
    },
  });
  return { of, view, keep(holds: (at: { tab: string; place: Place; screen: string; scopeId: string | null }) => boolean | 'reset') {
    for (const [key, store] of stores) {
      const state = store.get();
      if (!state?.record) continue;
      const [tab, place] = JSON.parse(key) as [string, Place];
      const keep = holds({ tab, place, ...state.record });
      if (keep === 'reset') store.clear();
      else if (!keep) stores.delete(key);
    }
  } };
}

export type DraftInputs = {
  hiddenKeys: readonly string[];
  history?: QueryHistoryStore; revision: number; currentRevision: () => number; allowed: boolean;
  record?: { screen: string; scopeId: string | null }; adopt?: Snapshot | null;
  store?: DraftStore; menu: MenuEntry | null; identity: string; session: Session; url: string;
  global: GlobalContext; page: Pair[]; extras: Pair[]; defaultRangeTo: string | null; scope: ScopeState;
  extraContextReset?: Pick<MenuEntry, 'contextResetKeys'>;
  adapter: PlatformAdapter; axes: readonly EquipmentAxisDescriptor[]; can: HostPlatform['can']; invalid: boolean; badDrillFormat: boolean;
  commit: (next: string, how: 'push') => boolean;
  setGlobal: QueryDraft['setDraftGlobal']; setPage: QueryDraft['setDraftPage'];
};
export function defaultQueryPeriod(menu: MenuEntry | null, anchor: string | null) {
  if (menu?.context.time !== 'apply' || anchor === null) return null;
  return menu.defaultPeriodHours === undefined ? calendarPeriod(anchor, 'yesterday') : { from: shift(anchor, -menu.defaultPeriodHours), to: anchor };
}

function defaults(input: DraftInputs): Values {
  return { global: { ...emptyGlobal, scopeId: input.global.scopeId, ...defaultQueryPeriod(input.menu, input.defaultRangeTo) }, page: [] };
}
function initial(input: DraftInputs): Values {
  const period = input.global.from === null && input.global.to === null && !input.invalid ? defaultQueryPeriod(input.menu, input.defaultRangeTo) : null;
  return { global: period ? { ...input.global, ...period } : input.global, page: input.page };
}
export function draftConditions({ global, page, menu }: Pick<DraftInputs, 'global' | 'page' | 'menu'>) {
  return canonicalHistoryQuery({ global, page }, menu?.pageKeys ?? [], menu?.repeatedPageKeys);
}

function reconcile(state: Snapshot | null, input: DraftInputs, drawing: symbol): Snapshot {
  if (!state || state.identity !== input.identity || state.session !== input.session) return { identity: input.identity, record: input.record, session: input.session, address: input.url, addressGeneration: (state?.addressGeneration ?? -1) + 1, draft: initial(input), editRevision: 0, historyInitialized: false, pageBasis: undefined, pending: null };
  const adopts = state === input.adopt;
  if (state.pending && state.pending.drawing !== drawing) state = { ...state, pending: null };
  if (state.pending && state.pending.target === input.url) {
    if (state.address === input.url) return state;
    const restoredAfterClick = (state.lastRestoreRevision ?? -1) > state.pending.editRevision;
    return { ...state, record: input.record, address: input.url, addressGeneration: state.addressGeneration + 1, appliedRevision: state.addressGeneration + 1, pageBasis: restoredAfterClick ? state.pageBasis : input.global };
  }
  if (state.address === input.url) return state;
  // A new drawing can take an equivalent address with different spelling once.
  if (adopts) return { ...state, record: input.record, address: input.url, pending: null };
  return { ...state, record: input.record, address: input.url, addressGeneration: state.addressGeneration + 1, draft: initial(input), editRevision: 0, historyInitialized: false, pageBasis: undefined, lastRestoreRevision: undefined, pending: null };
}
const alternativeLabels = {
  ko: new Intl.ListFormat('ko', { type: 'disjunction' }),
  en: new Intl.ListFormat('en', { type: 'disjunction' }),
};

function requiredAlternativeLabel(keys: readonly ContextKey[]) {
  if (keys.every(key => TARGET_CONTEXT_KEYS.some(target => target === key))) return QUERY_TARGET_LABEL;
  return {
    ko: alternativeLabels.ko.format(keys.map(key => CONTEXT_LABELS[key].ko)),
    en: alternativeLabels.en.format(keys.map(key => CONTEXT_LABELS[key].en)),
  };
}

export function queryMissingRequired(menu: MenuEntry | null, global: GlobalContext, page: Pair[]): QueryMissing[] {
  const required = menu?.query?.mode === 'apply' ? menu.query.required : undefined;
  const anyContext = required?.anyContext;
  const channels = required?.page?.length && menu ? menuAnalysisSelections(menu) : undefined;
  return [
    ...missingRequiredContext(required?.context ?? [], global).map(key => ({ key, label: CONTEXT_LABELS[key] })),
    ...(anyContext && !hasRequiredContextAlternative(anyContext, menu, page, global)
      ? [{ key: 'required.anyContext', label: requiredAlternativeLabel(anyContext) }]
      : []),
    ...(required?.page ?? []).filter(({ key }) => {
      const channel = channels?.get(key);
      if (!channel) return !page.some(([k, value]) => k === key && value !== '');
      return parseAnalysisSelection(channel.shape, page.filter(([k]) => k === key).map(([, value]) => value)) === null;
    }).map(item => ({ ...item })),
  ];
}
function queryMissing(menu: MenuEntry | null, global: GlobalContext, page: Pair[]): QueryMissing[] {
  return [
    ...queryMissingRequired(menu, global, page),
    ...(global.membershipBasis === 'asOf' && global.condition?.[CUSTOM_GROUP_AXIS]?.length
      ? [{ key: 'customGroupMembershipBasis', label: CUSTOM_GROUP_LABELS.many }]
      : []),
  ];
}
export function appliedQueryPolicy(menu: MenuEntry | null, global: GlobalContext, page: Pair[], invalid: boolean) {
  const missing = queryMissing(menu, global, page);
  const invalidConditions = decodePageConditions(menu ?? {}, page).issues.length > 0;
  // Malformed declared conditions are refused in every query mode (kernel §6.4: reject, never repair); the other checks are Apply-only.
  const applyBlocked = menu?.query?.mode === 'apply' && (invalid || missingRequiredContext(['time'], global).length > 0 || missing.length > 0);
  return { idle: applyBlocked || invalidConditions, missing };
}

function scopeValid(input: DraftInputs, global: GlobalContext) {
  return !input.menu?.requiresScope || (input.scope.status === 'valid' && input.scope.scopeId === global.scopeId && input.scope.validatedFor === input.session);
}

function historyAcknowledgement(input: DraftInputs): 'record' | 'waiting' | 'discard' {
  if (!input.allowed || (input.badDrillFormat && hasDrillBasis(input.menu?.drill))
    || appliedQueryPolicy(input.menu, input.global, input.page, input.invalid).idle) return 'discard';
  if (scopeValid(input, input.global)) return 'record';
  return input.scope.status === 'validating' && input.scope.scopeId === input.global.scopeId
    && input.scope.validatedFor === input.session ? 'waiting' : 'discard';
}

/** Round-trip through the codec, checking the fields the serializer deliberately omits for incomplete pairs. */
function normalize(input: DraftInputs, values: Values, retained?: Values): Values {
  let g = values.global;
  if ((g.from === null) !== (g.to === null)) throw new RangeError('partial_period');
  if (g.metricVersion !== null && g.metricId === null) throw new RangeError('metric_pair');
  const metric = classifyMetricInit(input.adapter.publishedMetrics(), input.menu?.initializesMetric === true, g.metricId, g.metricVersion);
  if (metric.phase === 'blocked') throw new RangeError(metric.reason);
  if (metric.phase === 'confirm') g = { ...g, metricVersion: metric.metricVersion };
  const pairError = incompleteMetricPair(input.menu, g.metricId, g.metricVersion);
  if (pairError) throw pairError;
  const conditions = decodePageConditions(input.menu ?? {}, values.page);
  const retainedIssues = retained ? decodePageConditions(input.menu ?? {}, retained.page).issues : [];
  // Recovery can edit one category while another malformed category stays verbatim. It cannot introduce a new issue or modify an invalid category into another invalid value.
  const newIssues = conditions.issues.filter(issue => {
    if (!retained || !retainedIssues.some(previous => previous.categoryId === issue.categoryId && previous.key === issue.key && previous.reason === issue.reason)) return true;
    const category = input.menu?.pageConditions?.categories.find(item => item.id === issue.categoryId);
    if (!category) return true;
    const keys = pageConditionKeys(category);
    return JSON.stringify(values.page.filter(([key]) => keys.includes(key))) !== JSON.stringify(retained.page.filter(([key]) => keys.includes(key)));
  });
  if (newIssues.length) throw new PageConditionError(newIssues);
  const parsed = parseQuery(buildQuery(g, values.page), input.menu?.pageKeys, { repeated: input.menu?.repeatedPageKeys });
  for (const axisId of Object.keys(parsed.global.condition ?? {})) {
    if (axisId === CUSTOM_GROUP_AXIS) continue;
    const axis = input.axes.find(a => a.id === axisId);
    if (!axis) throw new RangeError('invalid_condition');
    if (parsed.global.membershipBasis === 'asOf' && !axis.membershipHistory) throw new RangeError('membership_basis_unsupported');
  }
  if (g.membershipBasis !== null && parsed.global.membershipBasis === null) throw new RangeError('membership_basis_pair');
  return { global: parsed.global, page: parsed.page.filter(([, value]) => value !== '') };
}
/** Same pairs: keys in any order, but the values of one key in the same order. */
function samePage(a: readonly Pair[], b: readonly Pair[]): boolean {
  const keys = [...new Set([...a, ...b].map(([key]) => key))];
  return keys.every(key => JSON.stringify(a.filter(([k]) => k === key).map(([, v]) => v)) === JSON.stringify(b.filter(([k]) => k === key).map(([, v]) => v)));
}
/** `applied` is the entry draft: the applied values plus the seeded default period, which is not a change (#913). */
function dirtyFields(applied: Values, draft: Values): string[] {
  const normalized = (g: GlobalContext) => parseQuery(buildQuery(g)).global;
  const a = normalized(applied.global); const b = normalized(draft.global);
  const changed = (Object.keys(emptyGlobal) as (keyof GlobalContext)[]).filter(key => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
  const keys = [...new Set([...applied.page, ...draft.page].map(([key]) => key))];
  const valuesOf = (page: Pair[], key: string) => JSON.stringify(page.filter(([k, v]) => k === key && v !== '').map(([, v]) => v));
  return [...changed, ...keys.filter(key => valuesOf(applied.page, key) !== valuesOf(draft.page, key))];
}
export function deriveScreenDraft({ derive, retain }: ReturnType<typeof nextDerivation>, rawInput: DraftInputs, local: DraftStore, drawing: symbol, active: { current: boolean }, snapshot: ReturnType<DraftStore['get']>, historySnapshot: ReturnType<DraftStore['history']['get']>) {
  // The screen state rebuilds this object every render; one identity per distinct content keeps `queryDraft` and `queryHistory` stable (#824).
  const input = retain('draftInput', rawInput, shallowEqual);
  const store = input.store ?? local;
  const mode = input.menu?.query?.mode ?? 'live';
  // What this render draws. Once written down it reconciles to itself, so reading it back keeps the identity of `queryDraft`.
  const drawn = derive('draft-state/drawn', [snapshot, input, drawing], () => reconcile(snapshot, input, drawing));
  function reconcileAddress() {
    if (mode !== 'apply' || !store.owns(drawing)) return;
    // A store that still holds the state this render started from gets what was drawn, so no reader has anything new to hear.
    // A store that moved on since may reconcile to something else, and a cleared `pending` changes `canApply` and `applying`: both are announced.
    const held = store.get();
    const next = held === snapshot ? drawn : reconcile(held, input, drawing);
    const write = held === snapshot ? store.settle : store.put;
    const { pending } = next;
    if (pending?.target !== input.url) { write(drawing, next); return; }
    const acknowledgement = pending.record ? historyAcknowledgement(input) : 'discard';
    if (acknowledgement === 'waiting') write(drawing, next); else store.put(drawing, { ...next, pending: null });
    if (pending.record && acknowledgement === 'record') {
      const event = pending.record;
      void Promise.resolve().then(async () => {
        if (input.adapter.session() !== input.session) return;
        await event.port.record(event.key, event.entry);
        historyChanged(event.port, event.key);
      }).catch(() => {
        const view = store.history.get();
        if (store.owns(drawing) && view.tag?.session === input.session && view.tag.revision === input.revision && view.tag.identity === input.identity && view.tag.port === event.port) store.history.put({ ...view, status: 'unavailable', rows: [] });
      });
    }
  }
  const replace = derive('draft-state/replace', [store, input, drawing], () => (values: Values) => {
    if (!store.owns(drawing)) return;
    const previous = reconcile(store.get(), input, drawing);
    const next = normalize(input, values);
    store.put(drawing, { ...previous, draft: next, pageBasis: next.global, lastRestoreRevision: previous.editRevision + 1, editRevision: previous.editRevision + 1, historyInitialized: true });
  });
  const normalizeFor = derive('draft-state/normalizeFor', [input], () => (values: Values) => normalize(input, values));
  const historyState = deriveScreenHistory(derive, input, store, drawing, normalizeFor, replace, historySnapshot);
  const queryDraft = derive('draft-state/queryDraft', [input, store, drawing, drawn, active], (): QueryDraft => draftApi(input, store, drawing, drawn, active));
  return { store, drawing, historyState, queryHistory: historyState.queryHistory, queryDraft, reconcileAddress };
}
export function useScreenDraftEffects({ store, drawing, historyState, reconcileAddress }: ReturnType<typeof deriveScreenDraft>, active: { current: boolean }) {
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, [active]);
  useInsertionEffect(() => { store.register(drawing); }, [store, drawing]);
  useLayoutEffect(reconcileAddress);
  useScreenHistoryEffects(historyState);
}
function draftApi(input: DraftInputs, store: DraftStore, drawing: symbol, state: Snapshot, active: { current: boolean }): QueryDraft {
  const mode = input.menu?.query?.mode ?? 'live';
  if (mode === 'live') return { mode, draft: { global: input.global, page: input.page }, dirty: [], setDraftGlobal: input.setGlobal, setDraftPage: input.setPage, apply() {}, revert() {}, reset() {}, missing: [], canApply: true, applying: false };
  const current = () => reconcile(store.get(), input, drawing);
  const candidate = (values: Values, retained?: Values) => {
    const next = normalize(input, values, retained);
    return { ...next, page: dropResetKeys(input.menu, next.page, current().pageBasis ?? input.global, next.global) };
  };
  const drill = input.menu?.drill;
  const validDrill = ({ global, page }: Values) => !hasDrillBasis(drill) || firstDrillProblem(drill, page, global, input.can) === null;
  let final = state.draft; let valid = !input.invalid;
  try { final = candidate(state.draft); } catch { valid = false; }
  const missing = queryMissing(input.menu, final.global, final.page);
  const canApply = valid && missing.length === 0 && missingRequiredContext(['time'], final.global).length === 0 && scopeValid(input, final.global) && validDrill(final) && state.pending === null;
  const edit = (values: Values) => {
    const previous = current();
    const next = candidate(values, previous.draft);
    store.put(drawing, { ...previous, draft: next, editRevision: previous.editRevision + 1 });
  };
  return {
    mode, draft: state.draft, appliedRevision: state.appliedRevision, dirty: dirtyFields(initial(input), state.draft), missing, canApply, applying: state.pending?.dispatching === true,
    setDraftGlobal(patch) {
      if (!store.owns(drawing)) return;
      if ('scopeId' in patch && patch.scopeId !== input.global.scopeId) { input.setGlobal({ scopeId: patch.scopeId }); return; }
      edit({ ...current().draft, global: { ...current().draft.global, ...patch } });
    },
    setDraftPage(patch) {
      if (!store.owns(drawing)) return;
      for (const [key, value] of Object.entries(patch)) {
        if (!input.menu?.pageKeys.includes(key)) throw new RangeError(`Undeclared page key ${key}`);
        if (value !== null && typeof value !== 'string' && value.filter(item => item !== '').length > 1 && !input.menu.repeatedPageKeys?.includes(key)) throw new RangeError(`setDraftPage: "${key}" is not a repeated page key`);
      }
      const values = current().draft;
      edit({ ...values, page: [...values.page.filter(([key]) => !Object.hasOwn(patch, key)), ...Object.entries(patch).flatMap(([key, value]): Pair[] => (value === null ? [] : (typeof value === 'string' ? [value] : value).filter(item => item !== '').map(item => [key, item])))] });
    },
    apply() {
      if (!store.owns(drawing)) return;
      const previous = current();
      if (!active.current || previous.pending || input.invalid) return;
      let next: Values;
      try { next = candidate(previous.draft); } catch { return; }
      if (queryMissing(input.menu, next.global, next.page).length || missingRequiredContext(['time'], next.global).length || !scopeValid(input, next.global) || !validDrill(next)) return;
      if (sameGlobal(input.global, next.global) && samePage(input.page, next.page)) return;
      // Providers echo visible pairs before hidden pairs; acknowledge that order without changing repeated values.
      const { hiddenKeys } = input;
      const page = [...next.page.filter(([key]) => !hiddenKeys.includes(key)), ...next.page.filter(([key]) => hiddenKeys.includes(key))];
      const extras = dropResetKeys(input.extraContextReset, input.extras, input.global, next.global);
      const target = input.url.split('?')[0] + buildQuery(next.global, page, extras);
      const query = canonicalHistoryQuery(next, input.menu?.pageKeys ?? [], input.menu?.repeatedPageKeys);
      const record: RecordEvent | undefined = input.history && input.menu ? { port: input.history, key: { userId: input.session.user.id, menuId: input.menu.id, scopeId: next.global.scopeId }, entry: { id: queryHistoryId(query), query, schemaVersion: 1, lastAppliedAt: Date.now(), count: 1 } } : undefined;
      const pending = { drawing, target, dispatching: true, editRevision: previous.editRevision + 1, record };
      store.put(drawing, { ...previous, draft: next, pending, editRevision: previous.editRevision + 1 });
      if (!store.owns(drawing)) return;
      try { if (!input.commit(target, 'push')) store.put(drawing, { ...previous, draft: next, pending: null }); }
      catch (error) { store.put(drawing, { ...previous, pending: null }); throw error; }
      // Address acknowledgement may be arbitrarily delayed. Dispatch itself finishes this turn; keep the
      // proposal only for duplicate suppression and recognizing its echo, not as a request spinner.
      queueMicrotask(() => {
        const latest = store.get();
        if (latest?.pending === pending) store.put(drawing, { ...latest, pending: { ...pending, dispatching: false } });
      });
    },
    revert() { if (!store.owns(drawing)) return; const previous = current(); store.put(drawing, { ...previous, draft: initial(input), pageBasis: undefined, editRevision: previous.editRevision + 1 }); },
    reset() { if (!store.owns(drawing)) return; const previous = current(); store.put(drawing, { ...previous, draft: defaults(input), pageBasis: undefined, editRevision: previous.editRevision + 1 }); },
  };
}
