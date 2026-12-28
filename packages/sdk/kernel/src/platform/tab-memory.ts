import type { GlobalContext, Pair, Result, SavedViewDeletionReceipt } from '@ap/contracts';
import { createRecentPlaces } from '../context/recentScreens';
import { createTabDrafts } from '../query/draft-state';
import type { NavigationGuard } from './navigationGuard';
import { resolvePlace, routeKey, type Place } from './tab-stamp';

export type { Place };

/**
 * How long a payload lives. `user`: until another adapter or person (kept work outlives a renewal of the same session).
 * `session`: until another adapter, person or session snapshot. `renewal`: also until the same session is renewed, which may
 * allow less. A payload names one of the three and cleans up nothing itself.
 */
export type TabGeneration = { readonly user: string; readonly session: string; readonly renewal: string };
/** The destination place's own normalised conditions and declared page pairs; `null` means not known yet (an unread short address). */
export type PlaceDestination = { readonly global: GlobalContext; readonly page: readonly Pair[] };
/** Whether arriving at `destination` of the same screen and Scope would lose a costly part of kept work (`null`: unread short address). */
export type WorkLoses = (destination: PlaceDestination | null) => boolean;
/** What a menu entry shows in one place (`main` or `side:<id>`). */
export type EntryPlace = { readonly screen: string; readonly scopeId: string | null; readonly destination: PlaceDestination; readonly home?: { tab: string; side: string | null } };
/** What an entry shows or will show: used by both asking (`loses`, `giveUp`) and ending (`arrive`). */
export type TabEntry =
  | { readonly kind: 'menu'; readonly tab: string; readonly main: EntryPlace; readonly sides: ReadonlyMap<Place, EntryPlace> }
  | { readonly kind: 'short'; readonly tab: string; readonly main: string | null; readonly sides: ReadonlyMap<Place, EntryPlace> }
  | { readonly kind: 'share'; readonly tab: string }
  | { readonly kind: 'none'; readonly tab: string };
/** A place of a live tab and the screen in it. */
export type WorkPlace = { readonly tab: string; readonly place: Place; readonly screen: string; readonly scopeId: string | null; readonly drawnAt?: RecordPlace };
export type ListedPane = { readonly tab: string; readonly side: string | null; readonly screen: EntryPlace };
type HeldTabs = { open: ReadonlySet<string>; closed: ReadonlySet<string>; panes?: readonly ListedPane[] };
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
type Work = WorkPlace & {
  readonly value: unknown;
  readonly unsaved: boolean;
  readonly loses?: WorkLoses | undefined;
  readonly drawn: boolean;
  readonly givenUp: boolean;
  readonly mount: object;
  readonly onMessage?: (message: unknown) => boolean | void;
  readonly facts?: WorkFacts;
};
type DisplayEntry = WorkPlace & { readonly key: string; readonly value: unknown };

/** A screen by its menu and route params. Its page keys are its own: a drill is the same screen. */
export const screenName = (menuId: string, params: Record<string, string>) => routeKey({ menuId, params, query: '' });
const samePlace = (a: WorkPlace, b: WorkPlace) => a.tab === b.tab && a.place === b.place && a.screen === b.screen && a.scopeId === b.scopeId;
const sameScreen = (target: EntryPlace | string | null, at: WorkPlace): target is EntryPlace => target !== null && typeof target !== 'string' && target.screen === at.screen && target.scopeId === at.scopeId;
type RecordPlace = Pick<WorkPlace, 'tab' | 'place'>;
const sameRecord = (a: RecordPlace, b: RecordPlace) => a.tab === b.tab && a.place === b.place;
const drawsFrom = (at: RecordPlace | WorkPlace, holder: RecordPlace) => sameRecord(('drawnAt' in at ? at.drawnAt : undefined) ?? at, holder);
const displayKey = (at: WorkPlace, key: string) => JSON.stringify([at.tab, at.place, at.screen, at.scopeId, key]);

/**
 * The one owner of what the Kernel remembers per live tab, in memory only (#4523): which tab, which generation, and when a record retires. `of` gives it
 * as one generation sees it. A read compares that generation at the call, so the first render of a new one already finds nothing.
 */
export function createTabMemory(guard: Pick<NavigationGuard, 'register' | 'recheck'>) {
  let current: TabGeneration | null = null;
  const seen = new Map<string, { drafts: ReturnType<typeof createTabDrafts>; recents: ReturnType<typeof createRecentPlaces>; display: Map<string, DisplayEntry>; displayOwners: Map<object, WorkPlace> }>();
  let works: readonly Work[] = [];
  let tabs: HeldTabs = { open: new Set(), closed: new Set() };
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
  /** The entry is authoritative for its tab. A listed drawing only holds the screen and Scope it names. */
  function heldBy(at: RecordPlace | WorkPlace, entry: TabEntry | null = shown, only?: string) {
    const matches = (target: EntryPlace | string | null) => !('screen' in at)
      || (typeof target === 'string' ? target === at.screen : sameScreen(target, at));
    const answer = (tab: string, place: Place, open: boolean, target: EntryPlace | string | null, inEntry: boolean) => ({
      tab, place, open, target, inEntry, matches: matches(target), draws: drawsFrom(at, { tab, place }),
    });
    const eligible = (tab: string) => only === undefined || only === tab;
    if (entry && eligible(entry.tab) && (entry.kind === 'menu' || entry.kind === 'short')) {
      const open = tabs.panes !== undefined || !tabs.closed.has(entry.tab);
      if (sameRecord(at, { tab: entry.tab, place: 'main' })) return answer(entry.tab, 'main', open, entry.main, true);
      for (const [place, target] of entry.sides) {
        if (sameRecord(at, resolvePlace(entry.tab, place.slice(5), target))) {
          return answer(entry.tab, place, open || target.home !== undefined, target, true);
        }
      }
    }
    for (const list of [tabs.open, tabs.closed]) {
      let listed = false;
      for (const pane of tabs.panes ?? []) {
        if (!eligible(pane.tab) || pane.tab === entry?.tab || !list.has(pane.tab)) continue;
        if (!sameRecord(at, resolvePlace(pane.tab, pane.side, pane.screen))) continue;
        if (matches(pane.screen)) return answer(pane.tab, resolvePlace(pane.tab, pane.side).place, list === tabs.open, pane.screen, false);
        listed ||= pane.tab === at.tab;
      }
      if (!listed && (tabs.panes === undefined || at.place === 'main') && eligible(at.tab) && at.tab !== entry?.tab && list.has(at.tab)) {
        return answer(at.tab, at.place, list === tabs.open, null, false);
      }
    }
    if (tabs.panes === undefined && only === at.tab && entry === null) return answer(at.tab, at.place, !tabs.closed.has(at.tab), null, false);
    return null;
  }

  const keptBy = (at: WorkPlace, entry: TabEntry | null = shown) => {
    const holder = heldBy(at, entry);
    return holder !== null && (tabs.panes === undefined || holder.matches || holder.target === null);
  };

  /** Compare the destination once, using the former drawing only when the destination no longer names the record. */
  const compare = (entry: TabEntry, at: RecordPlace | WorkPlace, before = shown) => {
    const holder = heldBy(at, entry);
    const target = holder?.inEntry ? holder.target : null;
    const previous = holder?.inEntry ? null : heldBy(at, before, entry.tab);
    const removed = previous?.inEntry === true && previous.place !== 'main'
      && !sameRecord(previous, at) && entry.kind === 'menu' && !entry.sides.has(previous.place);
    const left = tabs.panes === undefined ? heldBy(at, null, entry.tab) : previous ?? heldBy(at, null, entry.tab);
    const affected = holder?.inEntry === true || (holder === null && left !== null);
    return { holder, target, removed, ended: affected && !(holder?.inEntry && holder.matches), absent: affected && target === null };
  };

  /** A writer belongs to the drawing that entered, even when its record moves to another drawing. */
  const retired = (at: WorkPlace, result = shown && compare(shown, at)) => {
    if (!result) return false;
    const { holder, ended } = result;
    return holder?.inEntry ? !holder.draws || !holder.matches : !!at.drawnAt || ended;
  };

  /** A reload would lose open hidden tabs; a history move that loses work asks for closed tabs too. What is drawn asks by itself. */
  const sync = () => {
    const open = attached && works.some(work => {
      if (work.givenUp || !isUnsaved(work)) return false;
      const holder = heldBy(work);
      return work.drawn ? holder?.inEntry === true && !sameRecord(holder, work) : holder?.open ?? true;
    });
    const any = open || (attached && works.some(work => (!work.drawn || work.drawnAt) && !work.givenUp && isUnsaved(work)));
    guardMode = open ? 'both' : any ? 'nav' : 'none';
    // One registration while any work asks: an open question is about its own destination, so it outlives a change in other work.
    if (any) release ??= guard.register(() => (guardMode === 'both' ? {} : { unload: false }), 'away');
    else { release?.(); release = null; }
    guard.recheck();
    tell();
  };
  /** Whether the destination ends the record or leaves it with fewer panels. */
  const wouldEnd = (entry: TabEntry, work: Work) => {
    if (entry.kind === 'none') return false;
    const { ended, target, holder } = compare(entry, work);
    if (ended) return true;
    if (!holder?.inEntry || !holder.matches) return false;
    return work.loses?.(typeof target === 'string' ? null : target?.destination ?? null) === true;
  };

  return {
    /** The committed generation. It runs before the layout effects of the screens it draws, where the guard may not be told yet; `attach` follows. */
    enter(generation: TabGeneration) {
      if (current?.user !== generation.user) {
        works = [];
        tabs = { open: new Set(), closed: new Set() };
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
    of(generation: TabGeneration) {
      const isUserCurrent = () => current?.user === generation.user;
      const isCurrent = () => current?.renewal === generation.renewal;
      const isSessionCurrent = () => current?.session === generation.session;
      let payloads = seen.get(generation.session);
      if (!payloads) {
        payloads = { drafts: createTabDrafts(), recents: createRecentPlaces(), display: new Map(), displayOwners: new Map() };
        seen.set(generation.session, payloads);
      }
      const { drafts, recents, display: displayMap, displayOwners } = payloads;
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
        /** What a person made in a screen. Lives for the `user` (adapter + person); outlives a renewal of the same session. */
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
            works = [...works.filter(work => work !== kept), { ...at, mount, value, unsaved, ...(loses && { loses }), drawn, givenUp, ...(onMessage && { onMessage }), ...(facts && { facts }) }];
            sync();
            return true;
          },
          /** The screen is taken down. Its work stays when the address shows another tab or no menu, and goes with a screen its own entry still names. */
          leave(at: WorkPlace, mount: object) {
            const kept = works.find(work => samePlace(work, at));
            if (!isCurrent() || kept?.mount !== mount) return;
            const holder = heldBy(at);
            const stays = !(holder?.inEntry && holder.draws && holder.matches)
              && (!at.drawnAt || tabs.panes === undefined || (holder !== null && (holder.matches || holder.target === null)));
            works = works.flatMap(work => (work !== kept ? [work] : stays ? [{ ...work, drawn: false }] : []));
            sync();
          },
          /** Attaches the receiver of this arrangement while its body is mounted. */
          attach(at: WorkPlace, onMessage: (message: unknown) => boolean | void) {
            if (!isCurrent()) return;
            works = works.map(work => samePlace(work, at) ? { ...work, onMessage } : work);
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
          /** Delivers a late save answer to kept work, whether its tab is hidden, closed, or drawn again after a return or renewal. */
          send(at: WorkPlace, message: unknown): boolean {
            if (!isUserCurrent()) return false;
            const kept = works.find(work => samePlace(work, at));
            if (!kept?.onMessage) return false;
            const taken = kept.onMessage(message) !== false;
            // The answer can have moved the work to another view without a `put`.
            if (taken) sync();
            return taken;
          },
        },
        /** What the shown tab holds that its address does not: `made` is what the person made in that place and a reload would lose. Another generation is another `of`, so `enter` tells nobody. */
        unsaved: {
          subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
          read: (place: Place, what: TabNote | 'made'): boolean => (what !== 'made' ? notes.has(`${place} ${what}`) : isCurrent() && shown !== null
            && works.some(work => {
              const holder = heldBy(work);
              return holder?.inEntry && holder.place === place && holder.matches && isUnsaved(work);
            })),
          note(place: Place, what: TabNote, on: boolean) {
            const key = `${place} ${what}`;
            if (notes.has(key) === on) return;
            if (on) notes.add(key); else notes.delete(key);
            tell();
          },
        },
        /** The address shows `entry` now. Only a menu arrival ends work whose screen or Scope is gone; unread addresses, the board, and address-only changes keep work in memory. */
        arrive(entry: TabEntry) {
          if (!isCurrent()) return;
          if (entry.kind !== 'menu') {
            shown = null;
            sync();
            return;
          }
          const before = shown;
          const arriving = (at: RecordPlace | WorkPlace) => compare(entry, at, before);
          shown = entry;
          works = works.flatMap(work => {
            const { ended, holder } = arriving(work);
            return ended ? [] : [holder?.inEntry && holder.matches && work.givenUp ? { ...work, givenUp: false } : work];
          });
          recents.drop(at => {
            const { removed, absent } = arriving(at);
            return removed || absent;
          });
          for (const [id, item] of displayMap) {
            const { removed, ended } = arriving(item);
            if (removed || ended) displayMap.delete(id);
          }
          for (const [mount, at] of displayOwners) {
            const result = arriving(at);
            if (result.removed || retired(at, result) && (result.holder?.inEntry || result.ended)) displayOwners.delete(mount);
          }
          sync();
        },
        /** Whether arriving at `entry` would end or hurt unsaved work the person does not see (open or recently closed). Drawn work asks for itself (and a Scope change on a shown screen does not). */
        loses: (entry: TabEntry): boolean => isCurrent()
          && works.some(work => (!work.drawn || work.drawnAt) && !work.givenUp && isUnsaved(work) && wouldEnd(entry, work)),
        /** Marks the work that `entry` would end as given up after an agreed question, so it does not ask again (including at reload). */
        giveUp(entry: TabEntry) {
          if (!isCurrent()) return;
          const targets = works.filter(work => wouldEnd(entry, work));
          if (!targets.length) return;
          works = works.map(work => (targets.includes(work) ? { ...work, givenUp: true } : work));
          sync();
        },
        /** The tab was closed: what was seen in it does not come back with it. */
        close(tab: string) {
          const closes = (at: RecordPlace) => {
            const holder = heldBy(at);
            const closing = heldBy(at, shown, tab) ?? heldBy(at, null, tab);
            return closing !== null && (!holder?.open || sameRecord(holder, closing));
          };
          recents.drop(closes);
          for (const [id, item] of displayMap) {
            if (closes(item)) displayMap.delete(id);
          }
          for (const [mount, at] of displayOwners) {
            if (closes(at)) displayOwners.delete(mount);
          }
        },
        /** The person's tabs now. Work of a tab in neither list goes, unless it is drawn: the list can be a step behind the entry. */
        hold(next: HeldTabs) {
          if (!isCurrent()) return;
          const hadPanes = tabs.panes !== undefined;
          tabs = next;
          works = works.filter(work => work.drawn || keptBy(work, next.panes ? shown : null));
          if (hadPanes || next.panes) recents.drop(at => heldBy(at) === null);
          for (const [id, item] of displayMap) {
            if (!keptBy(item)) displayMap.delete(id);
          }
          for (const [mount, at] of displayOwners) {
            if (!keptBy(at)) displayOwners.delete(mount);
          }
          sync();
        },
      };
    },
  };
}
export type TabMemory = ReturnType<ReturnType<typeof createTabMemory>['of']>;
export type TabWorkStore = TabMemory['work'];
