import { createContext, createElement, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { personFallbackLabel, type PlatformAdapter } from '@ap/contracts';
import { useI18n } from '../i18n';
import { useHostPlatformSelector } from '../platform/subscriptions';
import { lookupPeopleNames } from './lookupPeopleNames';

const NO_NAMES: ReadonlyMap<string, string> = new Map();
const NO_SETTLED: ReadonlySet<string> = new Set();
/** The key of an empty id set: nothing to ask. */
const NO_IDS = '[]';

type PeopleState = { names: ReadonlyMap<string, string>; settled: ReadonlySet<string> };
type Answer = PeopleState & { adapter: PlatformAdapter; revision: number; userId: string };
type StandaloneAnswer = Answer & { token: number };
/** Adds (a list) or withdraws (`null`) one caller's ids in the nearest scope. */
type Declare = (owner: string, ids: readonly string[] | null) => void;

const EMPTY_STATE: PeopleState = { names: NO_NAMES, settled: NO_SETTLED };
const ScopeDeclare = createContext<Declare | null>(null);
const ScopeNames = createContext<ReadonlyMap<string, string>>(NO_NAMES);
const ScopeSettled = createContext<ReadonlySet<string>>(NO_SETTLED);

/** One key per id set: sorted and without repeats, so order and duplicates never ask again. */
const idSetKey = (ids: Iterable<string>) => JSON.stringify([...new Set(ids)].sort());

/** The lookup itself, keyed by an id-set key and the session. */
function useNamesOf(key: string): PeopleState {
  const { adapter, revision, userId } = useHostPlatformSelector(
    ({ adapter, revision, user }) => ({ adapter, revision, userId: user.id }), 'shallow');
  const [request, setRequest] = useState(() => ({ adapter, revision, userId, key, token: 1 }));
  let current = request;
  if (request.adapter !== adapter || request.revision !== revision || request.userId !== userId || request.key !== key) {
    current = { adapter, revision, userId, key, token: request.token + 1 };
    setRequest(current);
  }
  const { token } = current;
  const [answer, setAnswer] = useState<StandaloneAnswer>();
  useEffect(() => {
    const wanted = JSON.parse(key) as string[];
    if (wanted.length === 0) return;
    const controller = new AbortController();
    void lookupPeopleNames(adapter, wanted, controller.signal).then(names => {
      if (!controller.signal.aborted) setAnswer({ adapter, revision, userId, token, names, settled: new Set(wanted) });
    });
    return () => controller.abort();
  }, [adapter, revision, userId, key, token]);
  if (answer?.adapter !== adapter || answer.revision !== revision || answer.userId !== userId) return EMPTY_STATE;
  return { names: answer.names, settled: answer.token === token ? answer.settled : NO_SETTLED };
}

function usePeopleState(ids: readonly string[]): PeopleState {
  const declare = useContext(ScopeDeclare);
  const scopedNames = useContext(ScopeNames);
  const scopedSettled = useContext(ScopeSettled);
  const owner = useId();
  const key = idSetKey(ids);
  useEffect(() => {
    if (!declare) return;
    declare(owner, JSON.parse(key) as string[]);
    return () => declare(owner, null);
  }, [declare, owner, key]);
  const own = useNamesOf(declare ? NO_IDS : key);
  return declare ? { names: scopedNames, settled: scopedSettled } : own;
}

/**
 * Display names of the given user ids, read through `adapter.lookupPeople`. The map is empty until the answer arrives and
 * holds only the names the directory returned; callers fall back to their own label for any other id. The same id set, in
 * any order or with repeats, is asked for once; a change of ids, session (adapter, revision or user) or unmount aborts the request in flight, and a
 * late answer is ignored. While a changed id set loads, the previous answer of the same session stays.
 *
 * Inside a `PeopleNamesScope` the call asks nothing itself: it adds its ids to the scope's one lookup and returns the
 * scope's map, so every caller of the scope shows one person the same way.
 */
export function usePeopleNames(ids: readonly string[]): ReadonlyMap<string, string> {
  return usePeopleState(ids).names;
}

type ScopeLookup = { want(ids: readonly string[]): void };

/**
 * The scope's lookup. Per session (adapter, revision, user) it keeps the names it has and asks only for ids it has not asked
 * yet, so a grown set asks for the new ids and a shrunk set asks nothing. The request starts after the render cascade in
 * flight (a microtask): React commits an update raised while committing (a portal host or a ref that mounts more callers)
 * first, so one request covers every caller the cascade mounted. A session change or unmount aborts what is in flight.
 */
function useScopeNames(key: string): PeopleState {
  const { adapter, revision, userId } = useHostPlatformSelector(
    ({ adapter, revision, user }) => ({ adapter, revision, userId: user.id }), 'shallow');
  const [answer, setAnswer] = useState<Answer>();
  const lookup = useRef<ScopeLookup | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const asked = new Set<string>();
    const settled = new Set<string>();
    const names = new Map<string, string>();
    let currentNames: ReadonlyMap<string, string> = NO_NAMES;
    let wanted: readonly string[] = [];
    let queued = false;
    const ask = () => {
      queued = false;
      const missing = wanted.filter(id => !asked.has(id));
      if (controller.signal.aborted || missing.length === 0) return;
      for (const id of missing) asked.add(id);
      void lookupPeopleNames(adapter, missing, controller.signal).then(found => {
        if (controller.signal.aborted) return;
        if (found.size > 0) {
          for (const [id, name] of found) names.set(id, name);
          currentNames = new Map(names);
        }
        for (const id of missing) settled.add(id);
        setAnswer({ adapter, revision, userId, names: currentNames, settled: new Set(settled) });
      });
    };
    lookup.current = { want: ids => {
      wanted = ids;
      if (queued) return;
      queued = true;
      queueMicrotask(ask);
    } };
    return () => { controller.abort(); lookup.current = null; };
  }, [adapter, revision, userId]);
  useEffect(() => { lookup.current?.want(JSON.parse(key) as string[]); }, [adapter, revision, userId, key]);
  return answer?.adapter === adapter && answer.revision === revision && answer.userId === userId
    ? { names: answer.names, settled: answer.settled }
    : EMPTY_STATE;
}

/**
 * One people lookup for a screen: every `usePeopleNames` call below it adds its ids to one request (the union of the ids
 * its mounted callers hold), instead of one request per caller. It asks only for ids it has not asked in this session, after
 * the render cascade that changed them (see `useScopeNames`). A scope inside another scope adds nothing of its own: its
 * callers join the outer one. Nothing is asked until a caller holds an id.
 */
export function PeopleNamesScope({ children }: { children: ReactNode }) {
  const outer = useContext(ScopeDeclare);
  const owners = useRef(new Map<string, readonly string[]>());
  const [key, setKey] = useState(NO_IDS);
  const declare = useCallback<Declare>((owner, ids) => {
    if (ids) owners.current.set(owner, ids);
    else owners.current.delete(owner);
    setKey(idSetKey([...owners.current.values()].flat()));
  }, []);
  const { names, settled } = useScopeNames(outer ? NO_IDS : key);
  if (outer) return children;
  return createElement(
    ScopeDeclare.Provider,
    { value: declare },
    createElement(ScopeNames.Provider, { value: names }, createElement(ScopeSettled.Provider, { value: settled }, children)),
  );
}

/**
 * A person's label for each of the given ids: the looked-up name (`usePeopleNames`, so inside a `PeopleNamesScope` it joins the
 * scope's one lookup), else «나» for the session user, else «…» while that id's lookup is pending, else «이름 확인 불가».
 * Every screen that names people uses this one rule, so one person reads the same on every screen.
 */
export function useActorLabels(ids: readonly string[]): (id: string) => string {
  const { names, settled } = usePeopleState(ids);
  const key = idSetKey(ids);
  const wanted = useMemo(() => new Set(JSON.parse(key) as string[]), [key]);
  const me = useHostPlatformSelector(platform => platform.user.id);
  const { t } = useI18n();
  return useCallback(
    (id: string) => {
      const resolved = names.get(id);
      if (id === me) return personFallbackLabel({ id, displayName: resolved, unavailableText: t('personSelf') });
      const pending = wanted.has(id) && !settled.has(id);
      return personFallbackLabel({ id, displayName: resolved, pending, unavailableText: t('personUnnamed') });
    },
    [names, settled, wanted, me, t],
  );
}
