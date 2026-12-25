import { createRecentPlaces } from '../context/recentScreens';
import { createTabDrafts } from '../query/draft-state';
import { routeKey } from './tab-stamp';

/**
 * Whose memory it is, from the longest life to the shortest. `owner`: the adapter and the person. `session`: also the session snapshot. `renewal`: also the
 * same session renewed, which may allow less. `store`: counts the saved view stores the host gave, and only the records are of one.
 */
export type TabGeneration = { readonly owner: string; readonly session: string; readonly renewal: string; readonly store?: number };
/** What an entry shows: its live tab by screen key, the screen in each place of it, and the Scope the address names. */
export type ShownEntry = { readonly tab: string; readonly main: string; readonly side: string | null; readonly scopeId: string | null };
/** A place of a live tab and the screen in it. */
export type TabPlace = { readonly tab: string; readonly place: 'main' | 'side'; readonly screen: string };
/** What a screen keeps in its place. Only this says when it is over; the rest is the screen's own. An ended one can be read until another takes its place. */
export type TabRecord = { ended: boolean; readonly scopeId: string | null };
type HeldRecord = TabPlace & { readonly record: TabRecord };

/** A screen by its menu and route params. Its page keys are its own: a drill is the same screen. */
export const screenName = (menuId: string, params: Record<string, string>) => routeKey({ menuId, params, query: '' });

/**
 * The one owner of what the Kernel remembers per live tab, in memory only (#4523): which tab, which generation, and when a record ends. `of` gives it as
 * one generation sees it, so the first render of a new session already finds nothing of the last one.
 */
export function createTabMemory() {
  let current: TabGeneration | null = null;
  const seen = new Map<string, { drafts: ReturnType<typeof createTabDrafts>; recents: ReturnType<typeof createRecentPlaces> }>();
  let held: readonly HeldRecord[] = [];
  let shownTab: string | null = null;

  /** Ends the records `over` names and takes them out of their place. */
  const free = (over: (at: HeldRecord) => boolean) => {
    held = held.filter(at => {
      if (!over(at)) return true;
      at.record.ended = true;
      return false;
    });
  };

  return {
    /** The committed generation. It runs before the effects of the screens it draws. */
    enter(generation: TabGeneration) {
      if (current?.owner !== generation.owner || current.store !== generation.store) free(() => true);
      else if (current.renewal !== generation.renewal) for (const { record } of held) record.ended = true;
      current = generation;
      for (const session of seen.keys()) if (session !== generation.session) seen.delete(session);
    },
    of(generation: TabGeneration) {
      const isCurrentStore = () => current?.store === generation.store;
      const isCurrent = () => current?.renewal === generation.renewal && isCurrentStore();
      let payloads = seen.get(generation.session);
      if (!payloads) {
        payloads = { drafts: createTabDrafts(), recents: createRecentPlaces() };
        seen.set(generation.session, payloads);
      }
      const { drafts, recents } = payloads;
      return {
        /** Unapplied conditions. They live for the `session`. */
        drafts,
        /** «최근 본 화면». They live for the `session`. */
        recents,
        /** Which of the host's saved view stores it is; above 0 another one was there before in this document. */
        store: generation.store ?? 0,
        /** Whether that store is still the host's, never true again once another one took its place. */
        isCurrentStore,
        /** One record per place, live until the address, the tab list or the generation ends it, or another takes its place. */
        records: {
          read: ({ tab, place, screen }: TabPlace): TabRecord | null =>
            (isCurrent() ? held.find(at => at.tab === tab && at.place === place && at.screen === screen)?.record ?? null : null),
          put({ tab, place, screen }: TabPlace, record: TabRecord | null) {
            if (!isCurrent()) return;
            free(at => at.tab === tab && at.place === place && at.screen === screen && at.record !== record);
            if (record && !held.some(at => at.record === record)) held = [...held, { tab, place, screen, record }];
          },
        },
        /**
         * The address shows `entry` now; null where it names no menu, such as the board or one that is still being read, which ends nothing. `tab`: the live
         * tab the address belongs to, also while it cannot be read; null where none is shown, as on the board.
         */
        arrive(entry: ShownEntry | null, tab: string | null = entry?.tab ?? null) {
          if (!isCurrent()) return;
          shownTab = tab;
          if (!entry) return;
          free(at => at.tab === entry.tab && at.screen !== entry[at.place]);
          for (const { tab, record } of held) if (tab === entry.tab && record.scopeId !== entry.scopeId) record.ended = true;
          if (entry.side === null) recents.forget('side', entry.tab);
        },
        /** The tab was closed: what was seen in it does not come back with it. Its records stay while it can be opened again. */
        close(tab: string) {
          recents.forget('main', tab);
          recents.forget('side', tab);
        },
        /** The person's tabs now, open and closed. A tab in neither list takes its records along, unless it is shown: the list can be a step behind the address. */
        hold(tabs: { open: ReadonlySet<string>; closed: ReadonlySet<string> }) {
          if (isCurrent()) free(({ tab }) => tab !== shownTab && !tabs.open.has(tab) && !tabs.closed.has(tab));
        },
      };
    },
  };
}
export type TabMemory = ReturnType<ReturnType<typeof createTabMemory>['of']>;
