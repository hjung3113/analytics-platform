import type { GlobalContext, Pair, Result, SavedViewDeletionReceipt } from '@ap/contracts';
import { createRecentPlaces } from '../context/recentScreens';
import { createTabDrafts } from '../query/draft-state';
import type { NavigationGuard } from './navigationGuard';
import { dropStoredSelections } from '../saved-view/selection-storage';
import type { OpenRecords } from '../saved-view/open-view';
import type { createViewSlotStore } from '../saved-view/table-slots';
import { readPlaceKey, recordPlace, routeKey, type Place } from './tab-stamp';

export type { Place };

/**
 * How long a payload lives. `user`: until another adapter or person (kept work outlives a renewal for that owner).
 * `session`: until another adapter, person or session snapshot. `renewal`: also until the same session is renewed, which may
 * allow less. A payload names one of the three and cleans up nothing itself.
 */
export type TabGeneration = { readonly user: string; readonly session: string; readonly renewal: string };
/** The destination place's own normalised conditions and declared page pairs; `null` means not known yet (an unread short address). */
export type PlaceDestination = { readonly global: GlobalContext; readonly page: readonly Pair[] };
/** Whether arriving at `destination` of the same screen and Scope would lose a costly part of kept work (`null`: unread short address). */
export type WorkLoses = (destination: PlaceDestination | null) => boolean;
/** What a menu entry shows in one place (`main` or `side:<id>`). */
export type EntryPlace = { readonly screen: string; readonly scopeId: string | null; readonly destination: PlaceDestination };
/** What an entry shows or will show: used by both asking (`loses`, `giveUp`) and ending (`arrive`). */
export type TabEntry =
  | { readonly kind: 'menu'; readonly tab: string; readonly id?: string; readonly first?: string | undefined; readonly main: EntryPlace; readonly sides: ReadonlyMap<Place, EntryPlace> }
  | { readonly kind: 'short'; readonly tab: string; readonly first?: string | undefined; readonly main: string | null; readonly sides: ReadonlyMap<Place, EntryPlace> }
  | { readonly kind: 'share'; readonly tab: string }
  | { readonly kind: 'none'; readonly tab: string };
/** A place of a live tab and the screen in it. */
export type WorkPlace = { readonly tab: string; readonly place: Place; readonly screen: string; readonly scopeId: string | null };
/** Temporary mapping of new places to the places in one hidden tab, supplied only on the write's arrival. */
export type TabHandover = { tab: string; places: ReadonlyMap<Place, Place> };
type HeldTabs = { open: ReadonlySet<string>; closed: ReadonlySet<string> };
/** The workspace's current arrangement, with the state it would have without its saved view. */
export type WorkFacts<T = unknown> = {
  readonly made: 'costly' | 'easy' | null;
  readonly graph: unknown;
  readonly lifetime: object;
  readonly heldBy: string | null;
  readonly alone?: { readonly value: T; readonly unsaved: boolean; readonly loses?: WorkLoses; readonly facts: WorkFacts<T> };
};
type DeleteStatus = {
  kind: 'asked' | 'unsure' | 'gone';
  running: number;
  /** Once an answer was lost, the clock of the most recent completion. */
  ended?: number;
};
type DeleteResult = Result<Pick<SavedViewDeletionReceipt, 'version'> | null>;
/**
 * What a screen of the shown tab says of itself, while it is drawn: it has conditions that are not applied (told for the screen beside the first one),
 * a saved view is open in it, and the person can use its «저장된 뷰».
 */
export type TabNote = 'unapplied' | 'viewOpen' | 'viewControl';
type WorkReceiver = (message: unknown) => boolean | void;
type WorkDelivery = (receive: WorkReceiver) => boolean;
type Work = WorkPlace & {
  readonly record: object;
  readonly value: unknown;
  readonly unsaved: boolean;
  readonly loses?: WorkLoses | undefined;
  readonly drawn: boolean;
  readonly givenUp: boolean;
  readonly mount?: object;
  readonly pendingMessages?: WorkDelivery[];
  readonly onMessage?: WorkReceiver;
  readonly facts?: WorkFacts;
};
type DisplayEntry = WorkPlace & { readonly key: string; readonly value: unknown };

/** A screen by its menu and route params. Its page keys are its own: a drill is the same screen. */
export const screenName = (menuId: string, params: Record<string, string>) => routeKey({ menuId, params, query: '' });
const samePlace = (a: WorkPlace, b: WorkPlace) => a.tab === b.tab && a.place === b.place && a.screen === b.screen && a.scopeId === b.scopeId;
const sameScreen = (target: EntryPlace | string | null, at: WorkPlace): target is EntryPlace => target !== null && typeof target !== 'string' && target.screen === at.screen && target.scopeId === at.scopeId;
type RecordPlace = Pick<WorkPlace, 'tab' | 'place'>;
type MainRecords = { userId: string; openRecords: OpenRecords; slots: ReturnType<typeof createViewSlotStore> };
const sameTabKey = (tab: string) => tab;

/** undefined: another tab or no menu; null: this tab's entry does not name the place (or its short address is unread). */
function targetAt(entry: TabEntry, at: RecordPlace): EntryPlace | string | null | undefined {
  if (entry.tab !== at.tab || entry.kind === 'none' || entry.kind === 'share') return undefined;
  return at.place === recordPlace(entry.first) ? entry.main : entry.sides.get(at.place) ?? null;
}
const placeEnds = (entry: Extract<TabEntry, { kind: 'menu' }>, at: RecordPlace) => targetAt(entry, at) === null;
const screenEnds = (entry: Extract<TabEntry, { kind: 'menu' }>, at: WorkPlace) => {
  const target = targetAt(entry, at);
  return target !== undefined && !sameScreen(target, at);
};
const displayKey = (at: WorkPlace, key: string) => JSON.stringify([at.tab, at.place, at.screen, at.scopeId, key]);

/**
 * The one owner of what the Kernel remembers per live tab, in memory only (#4523): which tab, which generation, and when a record retires. `of` gives it
 * as one generation sees it. A read compares that generation at the call, so the first render of a new one already finds nothing.
 */
export function createTabMemory(guard: Pick<NavigationGuard, 'register' | 'recheck'>) {
  let current: TabGeneration | null = null;
  const seen = new Map<string, { drafts: ReturnType<typeof createTabDrafts>; recents: ReturnType<typeof createRecentPlaces>; display: Map<string, DisplayEntry>; displayOwners: Map<object, WorkPlace> }>();
  let works: readonly Work[] = [];
  let closed: ReadonlySet<string> = new Set();
  /** Per person, the tabs listed since the document was opened: the key of their records and their id. */
  const listedTabs = new Map<string, Map<string, string>>();
  let shown: Extract<TabEntry, { kind: 'menu' }> | null = null;
  let release: (() => void) | null = null;
  let guardMode: 'none' | 'nav' | 'both' = 'none';
  let attached = false;
  const listeners = new Set<() => void>();
  const notes = new Set<string>();
  const tell = () => { for (const listener of Array.from(listeners)) listener(); };
  const book = (store: unknown) => ({ store, clock: 0, versions: new Map<string, number>(), deletes: new Map<string, DeleteStatus>() });
  let views = book(null);
  const statusOf = (id: string | null | undefined) => id == null ? undefined : views.deletes.get(id)?.kind;
  const asksFor = (id: string | null | undefined) => {
    const status = statusOf(id);
    return status === 'gone' || status === 'unsure';
  };
  const isUnsaved = (work: Work): boolean => work.unsaved
    || (work.facts?.alone?.unsaved === true && asksFor(work.facts.heldBy));

  /** The arrangement available on the first returning render and committed by enter. */
  const renewed = (work: Work): Work | undefined => {
    const { facts } = work;
    const status = statusOf(facts?.heldBy);
    if (status === 'gone' && facts?.alone) {
      const { onMessage: _receiver, ...place } = work;
      return { ...place, ...facts.alone, loses: facts.alone.loses, mount: {}, drawn: false };
    }
    if (facts && facts.made === null
      && !((status === 'asked' || status === 'unsure') && facts.alone && facts.alone.facts.made !== null)) return undefined;
    return work.drawn ? { ...work, drawn: false } : work;
  };
  const retired = (at: WorkPlace) => shown !== null && screenEnds(shown, at);

  /** A reload would lose open hidden tabs; a history move that loses work asks for closed tabs too. What is drawn asks by itself. */
  const sync = () => {
    const hidden = attached ? works.filter(work => !work.drawn && !work.givenUp && isUnsaved(work)) : [];
    const open = hidden.some(work => !closed.has(work.tab));
    const any = hidden.length > 0;
    guardMode = open ? 'both' : any ? 'nav' : 'none';
    // One registration while any work asks: an open question is about its own destination, so it outlives a change in other work.
    if (any) release ??= guard.register(() => (guardMode === 'both' ? {} : { unload: false }), 'away');
    else { release?.(); release = null; }
    guard.recheck();
    tell();
  };
  /** Whether the destination ends the record or leaves it with fewer panels. */
  const wouldEnd = (entry: TabEntry, work: Work) => {
    if (entry.kind === 'share') return entry.tab === work.tab;
    const target = targetAt(entry, work);
    if (target === undefined) return false;
    if (entry.kind === 'menu' && screenEnds(entry, work)) return true;
    if (entry.kind === 'short' && (typeof target === 'string' ? target !== work.screen : !sameScreen(target, work))) return true;
    return work.loses?.(typeof target === 'string' ? null : target?.destination ?? null) === true;
  };

  return {
    /** The committed generation. It runs before the layout effects of the screens it draws, where the guard may not be told yet; `attach` follows. */
    enter(generation: TabGeneration) {
      if (current?.user !== generation.user) {
        works = [];
        closed = new Set();
        views = book(views.store);
      } else if (current.renewal !== generation.renewal) {
        works = works.flatMap(work => {
          const next = renewed(work);
          return next ? [next] : [];
        });
        for (const [id, deletion] of views.deletes) {
          if (deletion.kind === 'gone') views.deletes.delete(id);
          else deletion.kind = 'unsure';
        }
      }
      if (current?.session !== generation.session) shown = null;
      current = generation;
      for (const session of seen.keys()) if (session !== generation.session) seen.delete(session);
    },
    /** The store the host reads saved views from. What another one deleted says nothing about its views. Runs with `enter`; the guard is told by `reconcile`. */
    serve(store: unknown) {
      if (views.store === store) return;
      views = book(store);
    },
    /** Tells the guard, from a layout effect, what `serve` changed. */
    reconcile: () => { sync(); },
    /** Asks through the guard while the host is mounted. */
    attach() {
      attached = true;
      sync();
      return () => { attached = false; sync(); };
    },
    of(generation: TabGeneration, main?: MainRecords) {
      const isUserCurrent = () => current?.user === generation.user;
      const isCurrent = () => current?.renewal === generation.renewal;
      const isSessionCurrent = () => current?.session === generation.session;
      let payloads = seen.get(generation.session);
      if (!payloads) {
        payloads = { drafts: createTabDrafts(), recents: createRecentPlaces(), display: new Map(), displayOwners: new Map() };
        seen.set(generation.session, payloads);
      }
      const { drafts, recents, display: displayMap, displayOwners } = payloads;
      function endPlaces(
        ends: (at: RecordPlace) => boolean,
        { entry, closing, ids }: { entry?: Extract<TabEntry, { kind: 'menu' }>; closing?: boolean; ids?: ReadonlySet<string> } = {},
      ) {
        const endsScreen = (at: WorkPlace) => ends(at) || entry !== undefined && screenEnds(entry, at);
        if (!closing) {
          works = works.filter(work => !endsScreen(work));
          drafts.drop(key => { const [tab, place] = readPlaceKey(key); return ends({ tab, place }); });
        }
        recents.drop(ends);
        for (const [id, item] of displayMap) if (endsScreen(item)) displayMap.delete(id);
        for (const [mount, at] of displayOwners) if (endsScreen(at)) displayOwners.delete(mount);
        if (!main) return;
        const storedEnds = (tab: string, place: Place) => ids?.has(tab) === true
          || (entry !== undefined && tab === (entry.id ?? entry.tab) && ends({ tab: entry.tab, place }));
        main.openRecords.end(key => storedEnds(...readPlaceKey(key)), closing === true);
        if (closing) return;
        main.slots.dropTabs(key => { const [tab, place] = readPlaceKey(key); return ends({ tab, place }); }, entry !== undefined);
        dropStoredSelections(main.userId, storedEnds);
      }
      function handOver(entry: Extract<TabEntry, { kind: 'menu' }>, handover: TabHandover) {
        if (entry.tab === handover.tab) return;
        function destination(at: WorkPlace): Place | undefined {
          if (at.tab !== handover.tab) return;
          for (const [place, source] of handover.places) {
            if (source === at.place && sameScreen(entry.sides.get(place) ?? null, at)) return place;
          }
        }
        works = works.map(work => {
          const to = destination(work);
          if (!to) return work;
          const { mount: _mount, onMessage: _receiver, ...record } = work;
          return { ...record, tab: entry.tab, place: to, drawn: false, pendingMessages: record.pendingMessages ?? [] };
        });
        for (const [key, item] of [...displayMap]) {
          const to = destination(item);
          if (!to) continue;
          displayMap.delete(key);
          const moved = { ...item, tab: entry.tab, place: to };
          displayMap.set(displayKey(moved, moved.key), moved);
        }
        for (const [mount, at] of displayOwners) if (destination(at)) displayOwners.delete(mount);
        recents.drop(at => at.tab === handover.tab);
      }
      const listed = listedTabs.get(main?.userId ?? '') ?? new Map<string, string>();
      listedTabs.set(main?.userId ?? '', listed);

      return {
        /** Unapplied conditions. Lives for the `session`. */
        drafts,
        /** «최근 본 화면». Lives for the `session`. */
        recents,
        /** Presentation state an SDK piece leaves in its live tab (#4754). Lives for the `session`; never guards leaving and never shows in `unsaved`. */
        display: {
          read: (at: WorkPlace, key: string): unknown => (isSessionCurrent() ? displayMap.get(displayKey(at, key))?.value : undefined),
          enter(at: WorkPlace, mount: object) {
            if (seen.get(generation.session) !== payloads) return;
            displayOwners.set(mount, at);
          },
          put(at: WorkPlace, mount: object, key: string, value: unknown): boolean {
            if (!isSessionCurrent()) return false;
            const owned = displayOwners.get(mount);
            if (!owned || !samePlace(owned, at)) return false;
            // The address moved on before the screen was taken down: what it showed is retired.
            if (retired(at)) return false;
            const id = displayKey(at, key);
            if (value === undefined) displayMap.delete(id);
            else displayMap.set(id, { ...at, key, value });
            return true;
          },
          leave(at: WorkPlace, mount: object) {
            const owned = displayOwners.get(mount);
            if (owned && samePlace(owned, at)) displayOwners.delete(mount);
          },
        },
        /** What a person made in a screen. Lives for the `user` (adapter + person); outlives a renewal for that owner. */
        work: {
          read: (at: WorkPlace): unknown => {
            if (!isUserCurrent()) return undefined;
            const kept = works.find(work => samePlace(work, at));
            if (!kept) return undefined;
            return isCurrent() ? kept.value : renewed(kept)?.value;
          },
          /** `mount` draws the screen, or drew it last: its late answer still changes the work it left, and nothing once that work is gone or drawn again. Whether it was taken. */
          put(at: WorkPlace, mount: object, value: unknown, unsaved: boolean, drawn: boolean, loses?: WorkLoses, facts?: WorkFacts): boolean {
            if (!isUserCurrent()) return false;
            if (drawn && !isCurrent()) return false;
            // The address moved on before the screen was taken down: what it showed is retired.
            if (drawn && retired(at)) return false;
            const kept = works.find(work => samePlace(work, at));
            if (!drawn && (kept?.mount !== mount || kept.drawn)) return false;
            const onMessage = kept?.mount === mount ? kept.onMessage : undefined;
            const givenUp = drawn ? false : kept?.givenUp ?? false;
            works = [...works.filter(work => work !== kept), { ...at, record: kept?.record ?? {}, mount, value, unsaved, ...(loses && { loses }), drawn, givenUp, ...(onMessage && { onMessage }), ...(kept?.pendingMessages && { pendingMessages: kept.pendingMessages }), ...(facts && { facts }) }];
            sync();
            return true;
          },
          /** A drawing leaves; the place still owns the record until the address or its tab ends it. */
          leave(at: WorkPlace, mount: object) {
            const kept = works.find(work => samePlace(work, at));
            if (!isCurrent() || kept?.mount !== mount) return;
            works = works.map(work => work === kept ? { ...work, drawn: false } : work);
            sync();
          },
          /** Attaches the receiver of this arrangement while its body is mounted. */
          attach(at: WorkPlace, onMessage: WorkReceiver) {
            if (!isCurrent()) return;
            const kept = works.find(work => samePlace(work, at));
            if (!kept) return;
            const { pendingMessages, ...work } = kept;
            works = works.map(item => item === kept ? { ...work, onMessage } : item);
            for (const deliver of pendingMessages ?? []) {
              if (!isCurrent() || !works.some(item => item.record === kept.record && item.onMessage === onMessage)) break;
              if (deliver(onMessage)) sync();
            }
          },
          facts: (at: WorkPlace): WorkFacts | undefined => {
            if (!isUserCurrent()) return undefined;
            const work = works.find(candidate => samePlace(candidate, at));
            return work && (isCurrent() ? work.facts : renewed(work)?.facts);
          },
          /** Its answer ends this request alone. Returns whether to read the list again, or null when the answer says nothing any more. */
          startDelete(store: unknown, id: string): (result: DeleteResult) => boolean | null {
            if (!isCurrent() || views.store !== store) return () => null;
            const owner = views;
            const deletion = owner.deletes.get(id) ?? { kind: 'asked', running: 0 };
            deletion.running += 1;
            owner.deletes.set(id, deletion);
            return result => {
              if (owner !== views) return null;
              deletion.running -= 1;
              const version = result.ok ? (result.value?.version ?? Infinity) : undefined;
              const current = owner.deletes.get(id);
              if (current !== deletion) {
                // The view came back since. Only a receipt newer than it deletes it again.
                if (version === undefined || version === Infinity || version <= (owner.versions.get(id) ?? version)) return null;
                owner.versions.set(id, version);
                if (current) current.kind = 'gone';
                else owner.deletes.set(id, { kind: 'gone', running: 0 });
              } else if (version !== undefined && version >= (owner.versions.get(id) ?? version)) {
                owner.versions.set(id, version);
                deletion.kind = 'gone';
              } else if (deletion.kind !== 'gone') {
                if (deletion.ended !== undefined || (!result.ok && result.reason !== 'forbidden' && result.reason !== 'conflict')) {
                  deletion.ended = ++owner.clock;
                } else if (deletion.running === 0) {
                  owner.deletes.delete(id);
                }
              }
              const crossed = !isCurrent();
              if (result.ok || crossed || deletion.kind === 'unsure') sync();
              return crossed || (deletion.kind === 'unsure' && deletion.running === 0 && deletion.ended !== undefined);
            };
          },
          readStarted: (store: unknown): number | undefined =>
            isCurrent() && views.store === store ? ++views.clock : undefined,
          viewRead(store: unknown, id: string, version: number, askedAt?: number) {
            if (!isCurrent() || views.store !== store) return;
            const previous = views.versions.get(id);
            if (previous === undefined || version > previous) views.versions.set(id, version);
            const deletion = views.deletes.get(id);
            if (deletion && (deletion.kind === 'gone'
              ? previous !== undefined && version > previous
              : deletion.running === 0 && deletion.ended !== undefined && askedAt !== undefined && askedAt > deletion.ended)) {
              views.deletes.delete(id);
              sync();
            }
          },
          isDeleted: (id: string): boolean => isCurrent() && statusOf(id) === 'gone',
          asksFor: (id: string): boolean => isCurrent() && asksFor(id),
          /** Capture the record at send time. A moved record accepts delivery for its next drawing while it is between receivers. */
          capture(at: WorkPlace) {
            const record = isUserCurrent() ? works.find(work => samePlace(work, at))?.record : undefined;
            if (!record) return null;
            const find = () => isUserCurrent() ? works.find(work => work.record === record) : undefined;
            return {
              live: () => find() !== undefined,
              send(message: unknown, deliver?: (receive: () => boolean) => boolean): boolean {
                const kept = find();
                const take: WorkDelivery = receiver => {
                  const receive = () => receiver(message) !== false;
                  return deliver ? deliver(receive) : receive();
                };
                if (kept?.pendingMessages) {
                  kept.pendingMessages.push(take);
                  return true;
                }
                if (!kept?.onMessage) return false;
                const taken = take(kept.onMessage);
                if (taken) sync();
                return taken;
              },
            };
          },
        },
        /** What the shown tab holds that its address does not: `made` is what the person made in that place and a reload would lose. Another generation is another `of`, so `enter` tells nobody. */
        unsaved: {
          subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
          read(place: Place, what: TabNote | 'made'): boolean {
            if (what !== 'made') return notes.has(`${place} ${what}`);
            const entry = shown;
            return isCurrent() && entry !== null
              && works.some(work => work.place === recordPlace(entry.first, place) && sameScreen(targetAt(entry, work) ?? null, work) && isUnsaved(work));
          },
          note(place: Place, what: TabNote, on: boolean) {
            const key = `${place} ${what}`;
            if (notes.has(key) === on) return;
            if (on) notes.add(key); else notes.delete(key);
            tell();
          },
        },
        /**
         * The address shows `entry` now. Only a menu arrival ends work whose screen or Scope is gone; unread addresses, the board, and address-only changes
         * keep it in memory. Whole tabs end in `hold`.
         */
        arrive(entry: TabEntry, handover?: TabHandover) {
          if (!isCurrent()) return;
          if (entry.kind !== 'menu') {
            shown = null;
            sync();
            return;
          }
          shown = entry;
          if (handover) handOver(entry, handover);
          endPlaces(at => placeEnds(entry, at), { entry });
          works = works.map(work => work.givenUp && sameScreen(targetAt(entry, work) ?? null, work) ? { ...work, givenUp: false } : work);
          sync();
        },
        /** Whether arriving at `entry` would end or hurt unsaved work the person does not see (open or recently closed). Drawn work asks for itself (and a Scope change on a shown screen does not). */
        loses: (entry: TabEntry, from?: Place): boolean => isCurrent()
          && works.some(work => (from === undefined ? !work.drawn : work.place === from)
            && !work.givenUp && isUnsaved(work) && wouldEnd(entry, work)),
        /** Marks the work that `entry` would end as given up after an agreed question, so it does not ask again (including at reload). */
        giveUp(entry: TabEntry) {
          if (!isCurrent()) return;
          const targets = works.filter(work => wouldEnd(entry, work));
          if (!targets.length) return;
          works = works.map(work => (targets.includes(work) ? { ...work, givenUp: true } : work));
          sync();
        },
        /** Closing keeps the draft, selection and work available in the closed list. */
        close(tab: string, keyOf = sameTabKey) {
          if (isCurrent()) endPlaces(at => at.tab === keyOf(tab), { closing: true, ids: new Set([tab]) });
        },
        /**
         * The person's lists as they are now. A tab that was listed before and is in neither ends here, also while its board is the shown entry. The
         * lists can be a step behind a menu entry, so the tab that shows one stays, as does a tab that was never listed.
         */
        hold(next: HeldTabs, keyOf = sameTabKey) {
          if (!isCurrent()) return;
          for (const tab of [...next.open, ...next.closed]) listed.set(keyOf(tab), tab);
          const open = new Set([...next.open].map(keyOf));
          closed = new Set([...next.closed].map(keyOf));
          const over = new Map([...listed].filter(([key]) => key !== shown?.tab && !open.has(key) && !closed.has(key)));
          if (over.size > 0) endPlaces(at => over.has(at.tab), { ids: new Set(over.values()) });
          sync();
        },
      };
    },
  };
}
export type TabMemory = ReturnType<ReturnType<typeof createTabMemory>['of']>;
export type TabWorkStore = TabMemory['work'];
