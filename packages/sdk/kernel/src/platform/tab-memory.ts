import type { GlobalContext, Pair } from '@ap/contracts';
import { createRecentPlaces } from '../context/recentScreens';
import { createTabDrafts } from '../query/draft-state';
import type { NavigationGuard } from './navigationGuard';
import { resolvePlace, routeKey, type Place } from './tab-stamp';

export type { Place };

/**
 * How long a payload lives. `session`: until another adapter, person or session snapshot. `renewal`: also until the same session is renewed, which may
 * allow less. A payload names one of the two and cleans up nothing itself.
 */
export type TabGeneration = { readonly session: string; readonly renewal: string };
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
  readonly loses?: WorkLoses;
  readonly drawn: boolean;
  readonly givenUp: boolean;
  readonly mount: object;
  readonly onMessage?: (message: unknown) => boolean | void;
  readonly holder?: () => WorkHolder;
};
type DisplayEntry = WorkPlace & { readonly key: string; readonly value: unknown };

/** A screen by its menu and route params. Its page keys are its own: a drill is the same screen. */
export const screenName = (menuId: string, params: Record<string, string>) => routeKey({ menuId, params, query: '' });
const samePlace = (a: WorkPlace, b: WorkPlace) => a.tab === b.tab && a.place === b.place && a.screen === b.screen && a.scopeId === b.scopeId;
const sameScreen = (target: EntryPlace | string | null, at: WorkPlace): target is EntryPlace => target !== null && typeof target !== 'string' && target.screen === at.screen && target.scopeId === at.scopeId;
type RecordPlace = Pick<WorkPlace, 'tab' | 'place'>;
const sameRecord = (a: RecordPlace, b: RecordPlace) => a.tab === b.tab && a.place === b.place;
const drawsFrom = (at: WorkPlace, holder: RecordPlace) => sameRecord(at.drawnAt ?? at, holder);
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
  /** What this window heard last of each view in the store of the host, and which of them it deleted (#4854). */
  const views = { store: null as unknown, versions: new Map<string, number>(), deleted: new Set<string>() };
  const forgetViews = () => { views.versions.clear(); views.deleted.clear(); };

  /** Read when it is asked, never written on the work: an undone delete leaves nothing to put back. */
  const isUnsaved = ({ unsaved, holder }: Work): boolean => {
    if (unsaved || views.deleted.size === 0) return unsaved;
    const held = holder?.();
    return held !== undefined && held.viewId !== null && held.losesAlone && views.deleted.has(held.viewId);
  };
  /** The shown entry owns its tab's answer; otherwise look in the open list before the closed list. */
  function heldBy(at: RecordPlace, entry: TabEntry | null = shown, only?: string) {
    if (entry && (only === undefined || only === entry.tab) && (entry.kind === 'menu' || entry.kind === 'short')) {
      if (sameRecord(at, { tab: entry.tab, place: 'main' })) {
        return { tab: entry.tab, place: 'main' as Place, open: tabs.panes !== undefined || !tabs.closed.has(entry.tab), target: entry.main, inEntry: true };
      }
      for (const [place, target] of entry.sides) {
        if (sameRecord(at, resolvePlace(entry.tab, place.slice(5), target))) {
          return { tab: entry.tab, place, open: target.home !== undefined || tabs.panes !== undefined || !tabs.closed.has(entry.tab), target, inEntry: true };
        }
      }
    }
    for (const list of [tabs.open, tabs.closed]) {
      for (const pane of tabs.panes ?? []) {
        if ((only !== undefined && pane.tab !== only) || pane.tab === entry?.tab || !list.has(pane.tab)) continue;
        const target = pane.screen;
        if (sameRecord(at, resolvePlace(pane.tab, pane.side, target))) {
          return { tab: pane.tab, place: resolvePlace(pane.tab, pane.side).place, open: list === tabs.open, target, inEntry: false };
        }
      }
      if ((only === undefined || only === at.tab) && at.tab !== entry?.tab && list.has(at.tab)) {
        return { tab: at.tab, place: at.place, open: list === tabs.open, target: null, inEntry: false };
      }
    }
    if (only === at.tab && entry === null) return { ...at, open: !tabs.closed.has(at.tab), target: null, inEntry: false };
    return null;
  }
  const stillDrawn = (entry: TabEntry, at: WorkPlace) => {
    const holder = heldBy(at, entry);
    return holder?.inEntry === true && drawsFrom(at, holder) && sameScreen(holder.target, at);
  };
  const entryTarget = (entry: TabEntry, at: RecordPlace) => {
    const holder = heldBy(at, entry);
    return holder?.inEntry ? holder.target : null;
  };
  const hits = (entry: TabEntry, at: RecordPlace) => {
    const holder = heldBy(at, entry);
    if (holder?.inEntry) return true;
    const previous = heldBy(at, null, entry.tab);
    return previous !== null && (previous.target === null || holder === null);
  };
  const changed = (entry: TabEntry, at: WorkPlace) => {
    const target = entryTarget(entry, at);
    return hits(entry, at) && (typeof target === 'string' ? target !== at.screen : !sameScreen(target, at));
  };

  /** A writer belongs to the drawing that entered, even when its record moves to another drawing. */
  const retired = (at: WorkPlace) => {
    if (!shown) return false;
    const holder = heldBy(at);
    return holder?.inEntry ? !drawsFrom(at, holder) || !sameScreen(holder.target, at) : !!at.drawnAt || changed(shown, at);
  };

  /** A reload would lose open hidden tabs; a history move that loses work asks for closed tabs too. What is drawn asks by itself. */
  const sync = () => {
    const open = attached && works.some(work => {
      if (work.givenUp || !isUnsaved(work)) return false;
      const holder = heldBy(work);
      return work.drawn ? holder?.inEntry === true && !sameRecord(holder, work) : holder?.open ?? true;
    });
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
      case 'share': return works.filter(work => hits(entry, work));
      case 'short':
      case 'menu': return works.filter(work => changed(entry, work));
    }
  };
  /** Work of the same screen and Scope whose destination would lose a costly part: asks, but stays in memory so surviving panels come back. */
  const hurtBy = (entry: TabEntry): readonly Work[] => works.filter(work => {
    const target = entryTarget(entry, work);
    if (typeof target === 'string') return target === work.screen && work.loses?.(null) === true;
    return sameScreen(target, work) && work.loses?.(target.destination) === true;
  });
  /** The one place that decides which kept work `entry` would end or hurt (for asking and giving up). */
  const wouldEnd = (entry: TabEntry): readonly Work[] => [...endedBy(entry), ...hurtBy(entry)];

  return {
    /** The committed generation. It runs before the layout effects of the screens it draws, where the guard may not be told yet; `attach` follows. */
    enter(generation: TabGeneration) {
      if (current?.renewal !== generation.renewal) { works = []; forgetViews(); }
      if (current?.session !== generation.session) { shown = null; tabs = { open: new Set(), closed: new Set() }; }
      current = generation;
      for (const session of seen.keys()) if (session !== generation.session) seen.delete(session);
    },
    /** The store the host reads saved views from. What another one deleted says nothing about its views. Runs with `enter`; the guard is told by `reconcile`. */
    serve(store: unknown) {
      if (views.store === store) return;
      views.store = store;
      forgetViews();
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
        /** What a person made in a screen. Lives for the `renewal`. */
        work: {
          read: (at: WorkPlace): unknown => (isCurrent() ? works.find(work => samePlace(work, at))?.value : undefined),
          /** `mount` draws the screen, or drew it last: its late answer still changes the work it left, and nothing once that work is gone or drawn again. Whether it was taken. */
          put(at: WorkPlace, mount: object, value: unknown, unsaved: boolean, drawn: boolean, loses?: WorkLoses): boolean {
            if (!isCurrent()) return false;
            // The address moved on before the screen was taken down: what it showed is retired.
            if (drawn && retired(at)) return false;
            const kept = works.find(work => samePlace(work, at));
            if (!drawn && (kept?.mount !== mount || kept.drawn)) return false;
            const onMessage = kept?.mount === mount ? kept.onMessage : undefined;
            const holder = kept?.mount === mount ? kept.holder : undefined;
            const givenUp = drawn ? false : kept?.givenUp ?? false;
            works = [...works.filter(work => work !== kept), { ...at, mount, value, unsaved, ...(loses && { loses }), drawn, givenUp, ...(onMessage && { onMessage }), ...(holder && { holder }) }];
            sync();
            return true;
          },
          /** The screen is taken down. Its work stays when the address shows another tab or no menu, and goes with a screen its own entry still names. */
          leave(at: WorkPlace, mount: object) {
            const kept = works.find(work => samePlace(work, at));
            if (!isCurrent() || kept?.mount !== mount) return;
            const stays = !shown || !stillDrawn(shown, at);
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
            if (views.deleted.delete(id)) sync();
          },
          /** Whether this window deleted that view and has not heard of it since. */
          isDeleted: (id: string): boolean => isCurrent() && views.deleted.has(id),
          /** Delivers a late save answer to kept work, whether its tab is hidden, closed, or drawn again after a return. */
          send(at: WorkPlace, message: unknown): boolean {
            if (!isCurrent()) return false;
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
              return holder?.inEntry && holder.place === place && typeof holder.target !== 'string' && sameScreen(holder.target, work) && isUnsaved(work);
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
          const removedPane = (at: RecordPlace) => {
            const previous = heldBy(at, before);
            return previous?.inEntry === true && previous.tab === entry.tab
              && previous.place !== 'main' && !sameRecord(previous, at) && !entry.sides.has(previous.place);
          };
          shown = entry;
          const gone = endedBy(entry);
          works = works
            .filter(work => !gone.includes(work))
            .map(work => (sameScreen(entryTarget(entry, work), work) && work.givenUp
              ? { ...work, givenUp: false } : work));
          if (tabs.panes) drafts.keep(at => !changed(entry, at));
          recents.keepSides(at => removedPane(at) || (hits(entry, at) && entryTarget(entry, at) === null));
          for (const [id, item] of displayMap) {
            if (removedPane(item) || changed(entry, item)) displayMap.delete(id);
          }
          for (const [mount, at] of displayOwners) {
            if (removedPane(at) || retired(at) && (heldBy(at)?.inEntry || changed(entry, at))) displayOwners.delete(mount);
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
          const closes = (at: RecordPlace) => {
            const holder = heldBy(at);
            return heldBy(at, null, tab) !== null && (!holder?.open || holder.tab === tab);
          };
          recents.close(closes);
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
          works = works.filter(work => work.drawn || heldBy(work, next.panes ? shown : null) !== null);
          if (hadPanes || next.panes) {
            drafts.keep(at => heldBy(at) !== null);
            recents.close(at => heldBy(at) === null);
          }
          for (const [id, item] of displayMap) {
            if (heldBy(item) === null) displayMap.delete(id);
          }
          for (const [mount, at] of displayOwners) {
            if (heldBy(at) === null) displayOwners.delete(mount);
          }
          sync();
        },
      };
    },
  };
}
export type TabMemory = ReturnType<ReturnType<typeof createTabMemory>['of']>;
export type TabWorkStore = TabMemory['work'];
