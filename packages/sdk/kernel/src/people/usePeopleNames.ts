import { createContext, createElement, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { PlatformAdapter } from '@ap/contracts';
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

/** When a lookup starts once its effect runs. */
type Start = (ask: () => void) => void;
const AT_ONCE: Start = ask => ask();
/**
 * After the render cascade in flight: React commits an update raised while committing (a portal host or a ref that mounts
 * more callers) before a microtask queued later, so the scope asks once for every caller the cascade mounted.
 */
const AFTER_CASCADE: Start = ask => queueMicrotask(ask);

/** The lookup itself, keyed by an id-set key and the session. */
function useNamesOf(key: string, start: Start): ReadonlyMap<string, string> {
  const { adapter, revision, user } = usePlatform();
  const userId = user.id;
  const [answer, setAnswer] = useState<Answer>();
  useEffect(() => {
    const wanted = JSON.parse(key) as string[];
    if (wanted.length === 0) return;
    const controller = new AbortController();
    start(() => {
      if (controller.signal.aborted) return;
      void lookupPeopleNames(adapter, wanted, controller.signal).then(names => {
        if (!controller.signal.aborted) setAnswer({ adapter, revision, userId, names });
      });
    });
    return () => controller.abort();
  }, [adapter, revision, userId, key, start]);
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
  const own = useNamesOf(declare ? NO_IDS : key, AT_ONCE);
  return declare ? scoped : own;
}

/**
 * One people lookup for a screen: every `usePeopleNames` call below it adds its ids to one request (the union of the ids
 * its mounted callers hold), instead of one request per caller. The request starts after the render cascade that changed the
 * ids, so callers a portal or a later commit of the same cascade mounts join it. A scope inside another scope adds nothing
 * of its own: its callers join the outer one. Nothing is asked until a caller holds an id.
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
  const names = useNamesOf(outer ? NO_IDS : key, AFTER_CASCADE);
  if (outer) return children;
  return createElement(ScopeDeclare.Provider, { value: declare }, createElement(ScopeNames.Provider, { value: names }, children));
}
