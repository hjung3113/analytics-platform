import type { GlobalContext, Pair } from '@ap/contracts';
import { createRecentPlaces } from '../context/recentScreens';
import { createTabDrafts } from '../query/draft-state';
import type { NavigationGuard } from './navigationGuard';
import { routeKey, type Place } from './tab-stamp';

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
export type EntryPlace = { readonly screen: string; readonly scopeId: string | null; readonly destination: PlaceDestination };
/** What an entry shows or will show: used by both asking (`loses`, `giveUp`) and ending (`arrive`). */
export type TabEntry =
  | { readonly kind: 'menu'; readonly tab: string; readonly main: EntryPlace; readonly sides: ReadonlyMap<Place, EntryPlace> }
  | { readonly kind: 'short'; readonly tab: string; readonly main: string | null; readonly sides: ReadonlyMap<Place, EntryPlace> }
  | { readonly kind: 'share'; readonly tab: string }
  | { readonly kind: 'none'; readonly tab: string };
/** A place of a live tab and the screen in it. */
export type WorkPlace = { readonly tab: string; readonly place: Place; readonly screen: string; readonly scopeId: string | null };
/** The saved view that holds kept work, and whether a reload would lose something once that view is gone. */
export type WorkHolder = { readonly viewId: string | null; readonly losesAlone: boolean };
/**
 * What a screen of the shown tab says of itself, while it is drawn: it has conditions that are not applied (told for the screen beside the first one),
 * a saved view is open in it, and the person can use its «저장된 뷰».
 */
export type TabNote = 'unapplied' | 'viewOpen' | 'viewControl';
type Work = WorkPlace & {
  readonly value: unknown;
  readonly unsaved: boolean;
  readonly mine: boolean;
  readonly loses?: WorkLoses;
  readonly drawn: boolean;
  readonly givenUp: boolean;
  readonly mount: object;
  readonly onMessage?: (message: unknown) => boolean | void;
  readonly holder?: () => WorkHolder;
  readonly lostHolder?: { readonly id: string; readonly version: number };
};
type DisplayEntry = WorkPlace & { readonly key: string; readonly value: unknown };

/** A screen by its menu and route params. Its page keys are its own: a drill is the same screen. */
export const screenName = (menuId: string, params: Record<string, string>) => routeKey({ menuId, params, query: '' });
const samePlace = (a: WorkPlace, b: WorkPlace) => a.tab === b.tab && a.place === b.place && a.screen === b.screen && a.scopeId === b.scopeId;
const sameScreen = (target: EntryPlace | null, at: WorkPlace): target is EntryPlace => target !== null && target.screen === at.screen && target.scopeId === at.scopeId;
const placeOf = (entry: Extract<TabEntry, { kind: 'menu' }>, place: Place): EntryPlace | null => (place === 'main' ? entry.main : entry.sides.get(place) ?? null);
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
  let shown: Extract<TabEntry, { kind: 'menu' }> | null = null;
  let release: (() => void) | null = null;
  let guardMode: 'none' | 'nav' | 'both' = 'none';
  let attached = false;
  const listeners = new Set<() => void>();
  const notes = new Set<string>();
  const tell = () => { for (const listener of Array.from(listeners)) listener(); };
  /** What this window heard last of each view in the store of the host, and which of them it deleted (#4854). */
  const views = { store: null as unknown, versions: new Map<string, number>(), deleted: new Set<string>() };
  const forgetViews = () => { views.versions.clear(); views.deleted.clear(); };

  /** A delete is provisional until the store confirms a newer copy of the holder. */
  const lostHolderOf = ({ holder, lostHolder }: Work): Work['lostHolder'] => {
    if (views.deleted.size === 0 && lostHolder === undefined) return undefined;
    const held = holder?.();
    if (!held?.losesAlone || held.viewId === null) return undefined;
    const id = held.viewId;
    const version = views.deleted.has(id) ? views.versions.get(id) : undefined;
    if (id === lostHolder?.id && (version === undefined || version <= lostHolder.version)) return lostHolder;
    return version === undefined ? undefined : { id, version };
  };
  const isUnsaved = (work: Work): boolean => work.unsaved || lostHolderOf(work) !== undefined;
  const keepsAcrossRenewal = (work: Work, lostHolder: Work['lostHolder']): boolean =>
    work.mine || lostHolder !== undefined;
  /** A reload would lose open hidden tabs; a history move that loses work asks for closed tabs too. What is drawn asks by itself. */
  const sync = () => {
    const open = attached && works.some(work => !work.drawn && !work.givenUp && !closed.has(work.tab) && isUnsaved(work));
    const any = open || (attached && works.some(work => !work.drawn && !work.givenUp && isUnsaved(work)));
    guardMode = open ? 'both' : any ? 'nav' : 'none';
    // One registration while any work asks: an open question is about its own destination, so it outlives a change in other work.
    if (any) release ??= guard.register(() => (guardMode === 'both' ? {} : { unload: false }), 'away');
    else { release?.(); release = null; }
    guard.recheck();
    tell();
  };
  /** Work whose screen or Scope `entry` leaves behind: removed on menu arrival. */
  const endedBy = (entry: TabEntry): readonly Work[] => {
    switch (entry.kind) {
      case 'none': return [];
      case 'share': return works.filter(({ tab }) => tab === entry.tab);
      case 'short': return works.filter(work => work.tab === entry.tab
        && (work.place === 'main' ? entry.main !== work.screen : !sameScreen(entry.sides.get(work.place) ?? null, work)));
      case 'menu': return works.filter(work => work.tab === entry.tab && !sameScreen(placeOf(entry, work.place), work));
    }
  };
  /** Work of the same screen and Scope whose destination would lose a costly part: asks, but stays in memory so surviving panels come back. */
  const hurtBy = (entry: TabEntry): readonly Work[] => {
    switch (entry.kind) {
      case 'none':
      case 'share': return [];
      case 'short': return works.filter(work => {
        if (work.tab !== entry.tab) return false;
        if (work.place === 'main') return entry.main === work.screen && work.loses?.(null) === true;
        const target = entry.sides.get(work.place) ?? null;
        return sameScreen(target, work) && work.loses?.(target.destination) === true;
      });
      case 'menu': return works.filter(work => {
        if (work.tab !== entry.tab) return false;
        const target = placeOf(entry, work.place);
        return sameScreen(target, work) && work.loses?.(target.destination) === true;
      });
    }
  };
  /** The one place that decides which kept work `entry` would end or hurt (for asking and giving up). */
  const wouldEnd = (entry: TabEntry): readonly Work[] => [...endedBy(entry), ...hurtBy(entry)];

  return {
    /** The committed generation. It runs before the layout effects of the screens it draws, where the guard may not be told yet; `attach` follows. */
    enter(generation: TabGeneration) {
      if (current?.user !== generation.user) works = [];
      else if (current.renewal !== generation.renewal) {
        works = works.flatMap(work => {
          const lostHolder = lostHolderOf(work);
          if (!keepsAcrossRenewal(work, lostHolder)) return [];
          return [work.drawn || lostHolder !== undefined
            ? { ...work, drawn: false, ...(lostHolder !== undefined && { lostHolder }) }
            : work];
        });
      }
      if (current?.renewal !== generation.renewal) forgetViews();
      if (current?.session !== generation.session) shown = null;
      current = generation;
      for (const session of seen.keys()) if (session !== generation.session) seen.delete(session);
    },
    /** The store the host reads saved views from. What another one deleted says nothing about its views. Runs with `enter`; the guard is told by `reconcile`. */
    serve(store: unknown) {
      if (views.store === store) return;
      views.store = store;
      forgetViews();
      works = works.map(work => work.lostHolder === undefined ? work : { ...work, lostHolder: undefined });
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
            if (shown?.tab === at.tab && !sameScreen(placeOf(shown, at.place), at)) return false;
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
            return isCurrent() || keepsAcrossRenewal(kept, lostHolderOf(kept)) ? kept.value : undefined;
          },
          /** `mount` draws the screen, or drew it last: its late answer still changes the work it left, and nothing once that work is gone or drawn again. Whether it was taken. */
          put(at: WorkPlace, mount: object, value: unknown, unsaved: boolean, drawn: boolean, loses?: WorkLoses, keepOnRenewal = unsaved): boolean {
            if (!isUserCurrent()) return false;
            if (drawn && !isCurrent()) return false;
            // The address moved on before the screen was taken down: what it showed is retired.
            if (drawn && shown?.tab === at.tab && !sameScreen(placeOf(shown, at.place), at)) return false;
            const kept = works.find(work => samePlace(work, at));
            if (!drawn && (kept?.mount !== mount || kept.drawn)) return false;
            const onMessage = kept?.mount === mount ? kept.onMessage : undefined;
            const holder = kept?.mount === mount ? kept.holder : undefined;
            const lostHolder = kept?.mount === mount ? kept.lostHolder : undefined;
            const givenUp = drawn ? false : kept?.givenUp ?? false;
            works = [...works.filter(work => work !== kept), { ...at, mount, value, unsaved, mine: unsaved || keepOnRenewal, ...(loses && { loses }), drawn, givenUp, ...(onMessage && { onMessage }), ...(holder && { holder }), lostHolder }];
            sync();
            return true;
          },
          /** The screen is taken down. Its work stays when the address shows another tab or no menu, and goes with a screen its own entry still names. */
          leave(at: WorkPlace, mount: object) {
            const kept = works.find(work => samePlace(work, at));
            if (!isCurrent() || kept?.mount !== mount) return;
            const stays = shown?.tab !== at.tab || !sameScreen(placeOf(shown, at.place), at);
            works = works.flatMap(work => (work !== kept ? [work] : stays ? [{ ...work, drawn: false }] : []));
            sync();
          },
          /** Attaches a receiver for a late save answer that lands while the tab is hidden or closed, and what says which view holds the work. Ends with the work itself. */
          attach(at: WorkPlace, onMessage: (message: unknown) => boolean | void, holder?: () => WorkHolder) {
            if (!isCurrent()) return;
            works = works.map(work => (samePlace(work, at) ? { ...work, onMessage, ...(holder && { holder }) } : work));
          },
          /** A delete of a view of `store` succeeded. `version`: of its receipt, below that of the view brought back. */
          viewDeleted(store: unknown, id: string, version: number) {
            if (!isCurrent() || views.store !== store || version < (views.versions.get(id) ?? version)) return;
            views.versions.set(id, version);
            views.deleted.add(id);
            sync();
          },
          /** An answer of `store` has the view at `version`: one above the delete is the view brought back. */
          viewRead(store: unknown, id: string, version: number) {
            if (!isCurrent() || views.store !== store || version <= (views.versions.get(id) ?? -Infinity)) return;
            views.versions.set(id, version);
            const clearedDeleted = views.deleted.delete(id);
            const restoredHolder = (work: Work) => work.lostHolder?.id === id && work.lostHolder.version < version;
            const clearedLost = works.some(restoredHolder);
            if (clearedLost) works = works.map(work => restoredHolder(work) ? { ...work, lostHolder: undefined } : work);
            if (clearedDeleted || clearedLost) sync();
          },
          /** Whether this window deleted that view and has not heard of it since. */
          isDeleted: (id: string): boolean => isCurrent() && views.deleted.has(id),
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
            && works.some(work => work.tab === shown?.tab && work.place === place && sameScreen(placeOf(shown, place), work) && isUnsaved(work))),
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
          shown = entry;
          const gone = endedBy(entry);
          works = works
            .filter(work => !gone.includes(work))
            .map(work => (work.tab === entry.tab && sameScreen(placeOf(entry, work.place), work) && work.givenUp
              ? { ...work, givenUp: false } : work));
          recents.keepSides(entry.tab, entry.sides);
          for (const [id, item] of displayMap) {
            if (item.tab === entry.tab && !sameScreen(placeOf(entry, item.place), item)) displayMap.delete(id);
          }
          for (const [mount, at] of displayOwners) {
            if (at.tab === entry.tab && !sameScreen(placeOf(entry, at.place), at)) displayOwners.delete(mount);
          }
          sync();
        },
        /** Whether arriving at `entry` would end or hurt unsaved work the person does not see (open or recently closed). Drawn work asks for itself (and a Scope change on a shown screen does not). */
        loses: (entry: TabEntry): boolean => isCurrent()
          && wouldEnd(entry).some(work => !work.drawn && !work.givenUp && isUnsaved(work)),
        /** Marks the work that `entry` would end as given up after an agreed question, so it does not ask again (including at reload). */
        giveUp(entry: TabEntry) {
          if (!isCurrent()) return;
          const targets = wouldEnd(entry);
          if (!targets.length) return;
          works = works.map(work => (targets.includes(work) ? { ...work, givenUp: true } : work));
          sync();
        },
        /** The tab was closed: what was seen in it does not come back with it. */
        close(tab: string) {
          recents.close(tab);
          for (const [id, item] of displayMap) {
            if (item.tab === tab) displayMap.delete(id);
          }
          for (const [mount, at] of displayOwners) {
            if (at.tab === tab) displayOwners.delete(mount);
          }
        },
        /** The person's tabs now. Work of a tab in neither list goes, unless it is drawn: the list can be a step behind the entry. */
        hold(tabs: { open: ReadonlySet<string>; closed: ReadonlySet<string> }) {
          if (!isCurrent()) return;
          closed = tabs.closed;
          works = works.filter(({ tab, drawn }) => drawn || tabs.open.has(tab) || tabs.closed.has(tab));
          for (const [id, item] of displayMap) {
            if (item.tab !== shown?.tab && !tabs.open.has(item.tab) && !tabs.closed.has(item.tab)) displayMap.delete(id);
          }
          for (const [mount, at] of displayOwners) {
            if (at.tab !== shown?.tab && !tabs.open.has(at.tab) && !tabs.closed.has(at.tab)) displayOwners.delete(mount);
          }
          sync();
        },
      };
    },
  };
}
export type TabMemory = ReturnType<ReturnType<typeof createTabMemory>['of']>;
export type TabWorkStore = TabMemory['work'];
