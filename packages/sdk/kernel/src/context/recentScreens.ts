import { use, useMemo, useSyncExternalStore } from 'react';
import { buildQuery, pageConditionKeys, RETURN_TO_KEY, type GlobalContext, type Pair, type Session } from '@ap/contracts';
import { useI18n } from '../i18n';
import { LentPanelPlatformContext } from '../platform/contexts';
import { useScreenMetadata } from '../platform/subscriptions';
import type { MenuEntry } from '../registry/registry';
import { drillGap, drillLevelKeys } from './drillReset';
import { drillValueLabel } from './drillValueLabel';
import type { DrillTrailStep } from './drill';

/** The most rows of «최근 본 화면», with the shown screen. */
const MAX_RECENT_SCREENS = 10;

/** One screen of a menu as the person left it. `id`: the conditions, the drill path and the view, so the same screen has one row. */
export type RecentScreen = { id: string; conditions: string; global: GlobalContext; page: readonly Pair[] };
/** Whose record it is and what is shown in its place. A record of another owner is never read. */
export type RecentOwner = { session: Session; place: string };

const NONE: readonly RecentScreen[] = [];
const sameOwner = (a: RecentOwner | null, b: RecentOwner) => a?.session === b.session && a.place === b.place;

/** What a person saw in one place (a live tab, its side screen, a board pane), in memory only. `own` empties it for another owner. */
export function createRecentScreens() {
  let owner: RecentOwner | null = null;
  let rows = NONE;
  const listeners = new Set<() => void>();
  const put = (next: readonly RecentScreen[]) => {
    if (rows === next) return;
    rows = next;
    for (const listener of listeners) listener();
  };
  return {
    read: (by: RecentOwner) => (sameOwner(owner, by) ? rows : NONE),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    own(next: RecentOwner) {
      if (sameOwner(owner, next)) return;
      owner = next;
      put(NONE);
    },
    leave(by: RecentOwner, screen: RecentScreen) {
      if (sameOwner(owner, by)) put([screen, ...rows.filter(({ id }) => id !== screen.id)].slice(0, MAX_RECENT_SCREENS));
    },
    clear() { put(NONE); },
  };
}
export type RecentScreensStore = ReturnType<typeof createRecentScreens>;

/** One record per place, kept while the place is not shown. `forget` empties one, and all of them without a key. */
export function createRecentPlaces() {
  const places = new Map<string, RecentScreensStore>();
  return {
    of(key: string): RecentScreensStore {
      const held = places.get(key) ?? createRecentScreens();
      places.set(key, held);
      return held;
    },
    forget(key?: string) {
      if (key !== undefined) places.get(key)?.clear();
      else for (const place of places.values()) place.clear();
    },
  };
}

type Menu = Pick<MenuEntry, 'drill' | 'pageConditions'>;
const valuesOf = (page: readonly Pair[], keys: readonly string[]) => keys.map(key => page.filter(([name, value]) => name === key && value !== '').map(([, value]) => value));

/** The screen at `page`, or null where the menu has no drill or the path has a gap. The way back belongs to the tab, not to a screen in it. */
export function recentScreenOf(menu: Menu | undefined, global: GlobalContext, page: readonly Pair[]): RecentScreen | null {
  const drill = menu?.drill;
  if (!drill || drillGap(drill.levels, page)) return null;
  const conditionKeys = new Set(menu.pageConditions?.categories.flatMap(pageConditionKeys));
  const conditions = buildQuery(global, page.filter(([key]) => conditionKeys.has(key)));
  const id = JSON.stringify([conditions, valuesOf(page, drill.levels.flatMap(drillLevelKeys)), valuesOf(page, drill.viewKeys ?? [])]);
  return { id, conditions, global, page: page.filter(([key]) => key !== RETURN_TO_KEY) };
}

/** The write that brings `screen` back over `page`. `accepts` tells the keys the menu still reads: a chart of the person's own may be gone. */
export function recentScreenPatch(screen: RecentScreen, page: readonly Pair[], accepts: (key: string) => boolean): Record<string, string[] | null> {
  const patch = Object.create(null) as Record<string, string[] | null>;
  for (const [key] of page) if (key !== RETURN_TO_KEY) patch[key] = null;
  for (const [key, value] of screen.page) if (accepts(key)) (patch[key] ??= []).push(value);
  return patch;
}

/** What a screen gives its list: the record of its place, the shown screen, and how to go back to a row. */
export type ScreenRecent = {
  store: RecentScreensStore; owner: RecentOwner; shown: RecentScreen | null;
  open: (screen: RecentScreen, options?: { onWritten?: () => void }) => void;
};

/** `older`: seen under other conditions than the applied ones, so it does not open. */
export type RecentScreenRow = Pick<RecentScreen, 'id' | 'global' | 'page'> & { trail: DrillTrailStep[]; current: boolean; older: boolean };
export type RecentScreens = {
  /** The shown screen first, then the ones the person left by a drill, a path step or another view, newest first. */
  screens: RecentScreenRow[];
  /** Goes back to a row in the same place as one Back step; nothing for the shown one, an older one or an unknown id. */
  open: (id: string, options?: { onWritten?: () => void }) => void;
};

const noStore = { subscribe: () => () => {}, read: () => NONE };

/** The screens of this menu the person saw in this place (tab, side screen or board pane). Empty for a menu without `drill` and in a lent panel. */
export function useRecentScreens(): RecentScreens {
  const lent = use(LentPanelPlatformContext);
  const recent = useScreenMetadata(screen => (lent ? null : screen?.recent ?? null));
  const drill = useScreenMetadata(screen => screen?.route?.menu.drill ?? null);
  const { lang } = useI18n();
  const store = recent?.store;
  const left = useSyncExternalStore((store ?? noStore).subscribe, () => (recent ? recent.store.read(recent.owner) : NONE));
  return useMemo(() => {
    const shown = recent?.shown;
    if (!recent || !shown) return { screens: [], open: () => {} };
    const all = [shown, ...left.filter(({ id }) => id !== shown.id)].slice(0, MAX_RECENT_SCREENS);
    const isOlder = ({ conditions }: RecentScreen) => conditions !== shown.conditions;
    return {
      screens: all.map((screen): RecentScreenRow => ({
        id: screen.id, global: screen.global, page: screen.page, current: screen === shown, older: isOlder(screen),
        trail: (drill?.levels ?? []).flatMap(level => {
          const [value, basis] = valuesOf(screen.page, drillLevelKeys(level)).map(([first]) => first);
          return value === undefined ? [] : [{ key: level.key, label: level.label, value, ...drillValueLabel(level, value, lang), ...(basis === undefined ? {} : { basis }) }];
        }),
      })),
      open: (id, options) => {
        const screen = all.find(one => one.id === id);
        if (screen && screen !== shown && !isOlder(screen)) recent.open(screen, options);
      },
    };
  }, [recent, left, drill, lang]);
}
