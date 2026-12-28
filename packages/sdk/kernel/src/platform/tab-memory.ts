import type { GlobalContext, Pair } from '@ap/contracts';
import { createRecentPlaces } from '../context/recentScreens';
import { createTabDrafts } from '../query/draft-state';
import type { NavigationGuard } from './navigationGuard';
import { dropStoredSelections } from '../saved-view/selection-storage';
import type { OpenRecords } from '../saved-view/open-view';
import type { createViewSlotStore } from '../saved-view/table-slots';
import { routeKey, type Place } from './tab-stamp';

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
export type EntryPlace = { readonly screen: string; readonly scopeId: string | null; readonly destination: PlaceDestination };
/** What an entry shows or will show: used by both asking (`loses`, `giveUp`) and ending (`arrive`). */
export type TabEntry =
  | { readonly kind: 'menu'; readonly tab: string; readonly main: EntryPlace; readonly sides: ReadonlyMap<Place, EntryPlace> }
  | { readonly kind: 'short'; readonly tab: string; readonly main: string | null; readonly sides: ReadonlyMap<Place, EntryPlace> }
  | { readonly kind: 'share'; readonly tab: string }
  | { readonly kind: 'none'; readonly tab: string };
/** A place of a live tab and the screen in it. */
export type WorkPlace = { readonly tab: string; readonly place: Place; readonly screen: string; readonly scopeId: string | null };
type HeldTabs = { open: ReadonlySet<string>; closed: ReadonlySet<string> };
/** A tab by the key of its records and its id. */
type ListedTabs = ReadonlyMap<string, string>;
/** The saved view that holds kept work, and whether a reload would lose something once that view is gone. */
export type WorkHolder = { readonly viewId: string | null; readonly losesAlone: boolean };
/**
 * What a screen of the shown tab says of itself, while it is drawn: it has conditions that are not applied (told for the screen beside the first one),
 * a saved view is open in it, and the person can use its «저장된 뷰».
 */
export type TabNote = 'unapplied' | 'viewOpen' | 'viewControl';
type Work = WorkPlace & {
  readonly record: object;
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
type MainRecords = { userId: string; openRecords: OpenRecords; slots: ReturnType<typeof createViewSlotStore> };
const sameTabKey = (tab: string) => tab;

/** undefined: another tab or no menu; null: this tab's entry does not name the place (or its short address is unread). */
function targetAt(entry: TabEntry, at: RecordPlace): EntryPlace | string | null | undefined {
  if (entry.tab !== at.tab || entry.kind === 'none' || entry.kind === 'share') return undefined;
  return at.place === 'main' ? entry.main : entry.sides.get(at.place) ?? null;
}
const placeEnds = (entry: Extract<TabEntry, { kind: 'menu' }>, at: RecordPlace) => targetAt(entry, at) === null;
const screenEnds = (entry: Extract<TabEntry, { kind: 'menu' }>, at: WorkPlace) => {
  const target = targetAt(entry, at);
  return target !== undefined && !sameScreen(target, at);
};
/**
 * The tabs that are over, by key and id: listed before in this document, in neither list as it was reported last, and not the tab of the shown entry.
 * Asked when a list is reported and when an entry arrives, since either can come first. Nothing is over before both are known. A tab that was never
 * listed is not over: its list may still have to come.
 */
export function tabsOver(listed: ListedTabs, lists: HeldTabs | null, current: string | null): ListedTabs {
  if (lists === null || current === null) return new Map();
  return new Map([...listed].filter(([key]) => key !== current && !lists.open.has(key) && !lists.closed.has(key)));
}
const displayKey = (at: WorkPlace, key: string) => JSON.stringify([at.tab, at.place, at.screen, at.scopeId, key]);

/**
 * The one owner of what the Kernel remembers per live tab, in memory only (#4523): which tab, which generation, and when a record retires. `of` gives it
 * as one generation sees it. A read compares that generation at the call, so the first render of a new one already finds nothing.
 */
export function createTabMemory(guard: Pick<NavigationGuard, 'register' | 'recheck'>) {
  let current: TabGeneration | null = null;
  const seen = new Map<string, { drafts: ReturnType<typeof createTabDrafts>; recents: ReturnType<typeof createRecentPlaces>; display: Map<string, DisplayEntry>; displayOwners: Map<object, WorkPlace> }>();
  let works: readonly Work[] = [];
  /** The lists as the host reported them last, by the key of the records. */
  let lists: HeldTabs | null = null;
  /** The tab of the shown entry, whatever that shows. */
  let currentTab: string | null = null;
  let over: ListedTabs = new Map();
  /** Per person, the tabs ever listed in this document. */
  const listedTabs = new Map<string, Map<string, string>>();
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
  const retired = (at: WorkPlace) => over.has(at.tab) || shown !== null && screenEnds(shown, at);

  /** A reload would lose open hidden tabs; a history move that loses work asks for closed tabs too. What is drawn asks by itself. */
  const sync = () => {
    const hidden = attached ? works.filter(work => !work.drawn && !work.givenUp && isUnsaved(work)) : [];
    const open = hidden.some(work => !lists?.closed.has(work.tab));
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
      if (current?.renewal !== generation.renewal) { works = []; forgetViews(); }
      if (current?.session !== generation.session) { shown = null; lists = null; currentTab = null; over = new Map(); }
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
    of(generation: TabGeneration, main?: MainRecords) {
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
          drafts.drop(tab => ends({ tab, place: 'main' }));
        }
        recents.drop(ends);
        for (const [id, item] of displayMap) if (endsScreen(item)) displayMap.delete(id);
        for (const [mount, at] of displayOwners) if (endsScreen(at)) displayOwners.delete(mount);
        // Saved-view records and slots participate only in the first screen today. A menu entry always names that place.
        if (!main || !ids) return;
        main.openRecords.end(tab => ids.has(tab), closing === true);
        if (closing) return;
        main.slots.dropTabs(tab => ends({ tab, place: 'main' }));
        dropStoredSelections(main.userId, tab => ids.has(tab));
      }
      const listed = listedTabs.get(main?.userId ?? '') ?? new Map<string, string>();
      listedTabs.set(main?.userId ?? '', listed);
      /** The one end of a tab, for both events that can bring it. */
      function endTabs() {
        over = tabsOver(listed, lists, currentTab);
        if (over.size > 0) endPlaces(at => over.has(at.tab), { ids: new Set(over.values()) });
      }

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
            works = [...works.filter(work => work !== kept), { ...at, record: kept?.record ?? {}, mount, value, unsaved, ...(loses && { loses }), drawn, givenUp, ...(onMessage && { onMessage }), ...(holder && { holder }) }];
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
          /** Attaches a receiver for a late save answer that lands while the tab is hidden or closed, and what says which view holds the work. Ends with the work itself. */
          attach(at: WorkPlace, onMessage: (message: unknown) => boolean | void, holder?: () => WorkHolder) {
            if (!isCurrent()) return;
            if (!works.some(work => samePlace(work, at))) return;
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
          /** Capture the record at send time. It can have a new drawing by the time the answer arrives. */
          capture(at: WorkPlace) {
            const record = isCurrent() ? works.find(work => samePlace(work, at))?.record : undefined;
            if (!record) return null;
            const find = () => isCurrent() ? works.find(work => work.record === record) : undefined;
            return {
              live: () => find() !== undefined,
              send(message: unknown): boolean {
                const kept = find();
                if (!kept?.onMessage) return false;
                const taken = kept.onMessage(message) !== false;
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
              && works.some(work => work.place === place && sameScreen(targetAt(entry, work) ?? null, work) && isUnsaved(work));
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
         * keep it in memory. An entry of another tab, whatever it shows, ends the tabs that only the entry before it kept.
         */
        arrive(entry: TabEntry) {
          if (!isCurrent()) return;
          if (currentTab !== entry.tab) {
            currentTab = entry.tab;
            endTabs();
          }
          if (entry.kind !== 'menu') {
            shown = null;
            sync();
            return;
          }
          shown = entry;
          endPlaces(at => placeEnds(entry, at), { entry });
          works = works.map(work => work.givenUp && sameScreen(targetAt(entry, work) ?? null, work) ? { ...work, givenUp: false } : work);
          sync();
        },
        /** Whether arriving at `entry` would end or hurt unsaved work the person does not see (open or recently closed). Drawn work asks for itself (and a Scope change on a shown screen does not). */
        loses: (entry: TabEntry): boolean => isCurrent()
          && works.some(work => !work.drawn && !work.givenUp && isUnsaved(work) && wouldEnd(entry, work)),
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
        /** The person's lists as they are now. They can lag the shown entry, whose tab stays without being in them (`tabsOver`). */
        hold(next: HeldTabs, keyOf = sameTabKey) {
          if (!isCurrent()) return;
          for (const tab of [...next.open, ...next.closed]) listed.set(keyOf(tab), tab);
          lists = { open: new Set([...next.open].map(keyOf)), closed: new Set([...next.closed].map(keyOf)) };
          endTabs();
          sync();
        },
      };
    },
  };
}
export type TabMemory = ReturnType<ReturnType<typeof createTabMemory>['of']>;
export type TabWorkStore = TabMemory['work'];
