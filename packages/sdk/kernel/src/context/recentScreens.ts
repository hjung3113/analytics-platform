import { use, useSyncExternalStore } from 'react';
import { pageConditionKeys, RETURN_TO_KEY, type GlobalContext, type Pair, type Session } from '@ap/contracts';
import { useI18n } from '../i18n';
import { LentPanelPlatformContext } from '../platform/contexts';
import type { Place } from '../platform/tab-stamp';
import { useScreenMetadata } from '../platform/subscriptions';
import { activeConditionPreset } from '../query/condition-preset';
import { canonicalHistoryQuery } from '../query/query-history';
import type { MenuEntry } from '../registry/registry';
import { drillGap, drillLevelKeys } from './drillReset';
import { drillValueLabel, drillViewLabel } from './drillValueLabel';
import type { DrillTrailStep } from './drill';

/** The most rows of «최근 본 화면», with the shown screen. */
const MAX_RECENT_SCREENS = 10;

/** One screen of a menu as the person left it. `step`: the drill path and the view; `id`: those under `conditions`, so the same screen has one row. */
export type RecentScreen = { id: string; step: string; conditions: string; global: GlobalContext; page: readonly Pair[] };
/** Whose record it is and what is shown in its place. A record of another owner is never read. */
export type RecentOwner = { session: Session; place: string };

const NONE: readonly RecentScreen[] = [];
/** What the list offers: the shown screen, then the others. */
export const offeredScreens = (shown: RecentScreen, left: readonly RecentScreen[]) => [shown, ...left.filter(({ id }) => id !== shown.id)].slice(0, MAX_RECENT_SCREENS);
const sameOwner = (a: RecentOwner | null, b: RecentOwner) => a?.session === b.session && a.place === b.place;

/** What a person saw in one place (a live tab or its side screen), in memory only. `own` empties it for another owner. */
export function createRecentScreens() {
  let owner: RecentOwner | null = null;
  let rows = NONE;
  const keys = new Set<string>();
  const listeners = new Set<() => void>();
  const put = (next: readonly RecentScreen[]) => {
    if (next.length === 0) keys.clear();
    if (rows === next) return;
    rows = next;
    for (const listener of listeners) listener();
  };
  return {
    read: (by: RecentOwner) => (sameOwner(owner, by) ? rows : NONE),
    /** Whether a screen of this record had `key`, also one that has no row any more. */
    hadKey: (key: string) => keys.has(key),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    own(next: RecentOwner) {
      if (sameOwner(owner, next)) return;
      owner = next;
      put(NONE);
    },
    leave(by: RecentOwner, screen: RecentScreen) {
      if (!sameOwner(owner, by)) return;
      for (const [key] of screen.page) keys.add(key);
      put([screen, ...rows.filter(({ id }) => id !== screen.id)].slice(0, MAX_RECENT_SCREENS));
    },
    clear() { put(NONE); },
  };
}
export type RecentScreensStore = ReturnType<typeof createRecentScreens>;

/** One record per place of a live tab, kept while it is not shown. `platform/tab-memory.ts` says when one ends. */
export function createRecentPlaces() {
  const byTab = new Map<string, Map<Place, RecentScreensStore>>();
  return {
    of(place: Place, tab: string): RecentScreensStore {
      let places = byTab.get(tab);
      if (!places) { places = new Map(); byTab.set(tab, places); }
      let held = places.get(place);
      if (!held) { held = createRecentScreens(); places.set(place, held); }
      return held;
    },
    /** Drops every side place of `tab` absent from `keep`, clearing each dropped store so a mounted reader sees an empty list. */
    keepSides(tab: string, keep: ReadonlyMap<Place, unknown> | ReadonlySet<Place>) {
      const places = byTab.get(tab);
      if (!places) return;
      for (const [place, store] of places) {
        if (place === 'main' || keep.has(place)) continue;
        store.clear();
        places.delete(place);
      }
      if (places.size === 0) byTab.delete(tab);
    },
    /** Drops every place of `tab`, clearing each store so a mounted reader sees an empty list. */
    close(tab: string) {
      const places = byTab.get(tab);
      if (!places) return;
      for (const store of places.values()) store.clear();
      byTab.delete(tab);
    },
  };
}

type Menu = Pick<MenuEntry, 'drill' | 'pageConditions' | 'repeatedPageKeys' | 'conditionPreset' | 'conditionPresets'>;
const valuesOf = (page: readonly Pair[], keys: readonly string[]) => keys.map(key => page.filter(([name, value]) => name === key && value !== '').map(([, value]) => value));

/** The screen at `page`, or null where the menu has no drill or the path has a gap. The way back belongs to the tab, not to a screen in it. */
export function recentScreenOf(menu: Menu | null, global: GlobalContext, page: readonly Pair[]): RecentScreen | null {
  const drill = menu?.drill;
  if (!drill || drillGap(drill.levels, page)) return null;
  // The applied conditions as the query history compares them, and the preset in force, whose key is no condition of the page.
  const conditions = JSON.stringify([
    canonicalHistoryQuery({ global, page: [...page] }, menu.pageConditions?.categories.flatMap(pageConditionKeys) ?? [], menu.repeatedPageKeys),
    activeConditionPreset(menu, page, global.condition)?.id,
  ]);
  const step = JSON.stringify([valuesOf(page, drill.levels.flatMap(drillLevelKeys)), valuesOf(page, drill.viewKeys ?? [])]);
  return { id: JSON.stringify([conditions, step]), step, conditions, global, page: page.filter(([key]) => key !== RETURN_TO_KEY) };
}

/** The write that brings `screen` back over `page`. `accepts` tells the keys the menu still reads: a chart of the person's own may be gone. */
export function recentScreenPatch(screen: RecentScreen, page: readonly Pair[], accepts: (key: string) => boolean): Record<string, string[] | null> {
  const patch = Object.create(null) as Record<string, string[] | null>;
  for (const [key] of page) if (key !== RETURN_TO_KEY) patch[key] = null;
  for (const [key, value] of screen.page) if (accepts(key)) (patch[key] ??= []).push(value);
  return patch;
}

/** What a screen gives its list: the record of its place, the shown screen, and the row it can go back to. */
export type ScreenRecent = {
  store: RecentScreensStore; owner: RecentOwner; shown: RecentScreen | null;
  /** Whether the write that opens `screen` now would ask for a basis the menu refuses. */
  basisRejected: (screen: RecentScreen) => boolean;
  open: RecentScreens['open'];
};

/** `view`: the name `drill.viewLabel` gives it. `older`: seen under other conditions than the applied ones. `basisRejected`: its basis may not be used now. An `older` or `basisRejected` row does not open. */
export type RecentScreenRow = Pick<RecentScreen, 'id' | 'global' | 'page'> & { trail: DrillTrailStep[]; view?: string; current: boolean; older: boolean; basisRejected: boolean };
export type RecentScreens = {
  /** The shown screen first, then the ones the person left by a drill, a path step or another view, newest first. */
  screens: RecentScreenRow[];
  /** Goes back to a row in the same place as one Back step. The record is asked at the write: nothing for the shown screen, an older one, a refused basis, or a row that is gone. */
  open: (id: string, options?: { onWritten?: () => void }) => void;
};

/** Whether `useRecentScreens` has a row other than the shown screen, for the button that opens the list. It computes none. */
export function useHasRecentScreens(): boolean {
  const lent = use(LentPanelPlatformContext);
  const recent = useScreenMetadata(screen => (lent ? null : screen?.recent ?? null));
  const shown = recent?.shown?.id;
  return useSyncExternalStore((recent?.store ?? noStore).subscribe, () => recent != null && shown !== undefined && recent.store.read(recent.owner).some(({ id }) => id !== shown));
}

/** Whether the shown screen is one this place records, so that a list may fill here. Not in a board pane or a lent panel, nor for a menu without `drill` or a path with a gap. */
export function useKeepsRecentScreens(): boolean {
  const lent = use(LentPanelPlatformContext);
  return useScreenMetadata(screen => !lent && screen?.recent?.shown != null) === true;
}

const noStore = { subscribe: () => () => {}, read: () => NONE };

/** The screens of this menu the person saw in this place (a tab or its side screen). Empty for a menu without `drill`, in a board pane and in a lent panel. */
export function useRecentScreens(): RecentScreens {
  const lent = use(LentPanelPlatformContext);
  const recent = useScreenMetadata(screen => (lent ? null : screen?.recent ?? null));
  const drill = useScreenMetadata(screen => screen?.route?.menu.drill ?? null);
  const { lang } = useI18n();
  const left = useSyncExternalStore((recent?.store ?? noStore).subscribe, () => (recent ? recent.store.read(recent.owner) : NONE));
  const shown = recent?.shown;
  if (!recent || !shown) return { screens: [], open: () => {} };
  return {
    open: recent.open,
    screens: offeredScreens(shown, left).map((screen): RecentScreenRow => ({
      id: screen.id, global: screen.global, page: screen.page, current: screen === shown, older: screen.conditions !== shown.conditions,
      basisRejected: screen !== shown && recent.basisRejected(screen),
      view: drillViewLabel(drill ?? undefined, screen.page, lang),
      trail: (drill?.levels ?? []).flatMap(level => {
        const [value, basis] = valuesOf(screen.page, drillLevelKeys(level)).map(([first]) => first);
        return value === undefined ? [] : [{ key: level.key, label: level.label, value, ...drillValueLabel(level, value, lang), ...(basis === undefined ? {} : { basis }) }];
      }),
    })),
  };
}
