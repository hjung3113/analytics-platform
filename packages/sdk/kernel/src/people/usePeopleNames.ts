import { createContext, createElement, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { PlatformAdapter } from '@ap/contracts';
import { useI18n } from '../i18n';
import { usePlatform } from '../platform/hooks';
import { lookupPeopleNames } from './lookupPeopleNames';

const NO_NAMES: ReadonlyMap<string, string> = new Map();
/** The key of an empty id set: nothing to ask. */
const NO_IDS = '[]';

type Answer = { adapter: PlatformAdapter; revision: number; userId: string; names: ReadonlyMap<string, string> };
/** Adds (a list) or withdraws (`null`) one caller's ids in the nearest scope. */
type Declare = (owner: string, ids: readonly string[] | null) => void;

const ScopeDeclare = createContext<Declare | null>(null);
const ScopeNames = createContext<ReadonlyMap<string, string>>(NO_NAMES);

/** One key per id set: sorted and without repeats, so order and duplicates never ask again. */
const idSetKey = (ids: Iterable<string>) => JSON.stringify([...new Set(ids)].sort());

/** The lookup itself, keyed by an id-set key and the session. */
function useNamesOf(key: string): ReadonlyMap<string, string> {
  const { adapter, revision, user } = usePlatform();
  const userId = user.id;
  const [answer, setAnswer] = useState<Answer>();
  useEffect(() => {
    const wanted = JSON.parse(key) as string[];
    if (wanted.length === 0) return;
    const controller = new AbortController();
    void lookupPeopleNames(adapter, wanted, controller.signal).then(names => {
      if (!controller.signal.aborted) setAnswer({ adapter, revision, userId, names });
    });
    return () => controller.abort();
  }, [adapter, revision, userId, key]);
  return answer?.adapter === adapter && answer.revision === revision && answer.userId === userId ? answer.names : NO_NAMES;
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
  const declare = useContext(ScopeDeclare);
  const scoped = useContext(ScopeNames);
  const owner = useId();
  const key = idSetKey(ids);
  useEffect(() => {
    if (!declare) return;
    declare(owner, JSON.parse(key) as string[]);
    return () => declare(owner, null);
  }, [declare, owner, key]);
  const own = useNamesOf(declare ? NO_IDS : key);
  return declare ? scoped : own;
}

type ScopeLookup = { want(ids: readonly string[]): void };

/**
 * The scope's lookup. Per session (adapter, revision, user) it keeps the names it has and asks only for ids it has not asked
 * yet, so a grown set asks for the new ids and a shrunk set asks nothing. The request starts after the render cascade in
 * flight (a microtask): React commits an update raised while committing (a portal host or a ref that mounts more callers)
 * first, so one request covers every caller the cascade mounted. A session change or unmount aborts what is in flight.
 */
function useScopeNames(key: string): ReadonlyMap<string, string> {
  const { adapter, revision, user } = usePlatform();
  const userId = user.id;
  const [answer, setAnswer] = useState<Answer>();
  const lookup = useRef<ScopeLookup | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const asked = new Set<string>();
    const names = new Map<string, string>();
    let wanted: readonly string[] = [];
    let queued = false;
    const ask = () => {
      queued = false;
      const missing = wanted.filter(id => !asked.has(id));
      if (controller.signal.aborted || missing.length === 0) return;
      for (const id of missing) asked.add(id);
      void lookupPeopleNames(adapter, missing, controller.signal).then(found => {
        if (controller.signal.aborted || found.size === 0) return;
        for (const [id, name] of found) names.set(id, name);
        setAnswer({ adapter, revision, userId, names: new Map(names) });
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
  return answer?.adapter === adapter && answer.revision === revision && answer.userId === userId ? answer.names : NO_NAMES;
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
  const names = useScopeNames(outer ? NO_IDS : key);
  if (outer) return children;
  return createElement(ScopeDeclare.Provider, { value: declare }, createElement(ScopeNames.Provider, { value: names }, children));
}

/** How many leading characters of an unnamed person's id the fallback label shows (the full id stays available to callers). */
const SHORT_ID_LENGTH = 8;

/**
 * A person's label for each of the given ids: the looked-up name (`usePeopleNames`, so inside a `PeopleNamesScope` it joins the
 * scope's one lookup), else «나» for the session user, else «사용자 <first 8 characters of the id>». Every screen that names
 * people uses this one rule, so one person reads the same on every screen.
 */
export function useActorLabels(ids: readonly string[]): (id: string) => string {
  const names = usePeopleNames(ids);
  const { user } = usePlatform();
  const { t } = useI18n();
  const me = user.id;
  return useCallback((id: string) => names.get(id) ?? (id === me ? t('personSelf') : t('personUnnamed', { id: id.slice(0, SHORT_ID_LENGTH) })), [names, me, t]);
}
