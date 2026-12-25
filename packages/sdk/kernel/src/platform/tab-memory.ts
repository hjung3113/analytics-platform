import { createRecentPlaces } from '../context/recentScreens';
import { createTabDrafts } from '../query/draft-state';
import type { NavigationGuard } from './navigationGuard';
import { routeKey } from './tab-stamp';

/**
 * How long a payload lives. `session`: until another adapter, person or session snapshot. `renewal`: also until the same session is renewed, which may
 * allow less. A payload names one of the two and cleans up nothing itself.
 */
export type TabGeneration = { readonly session: string; readonly renewal: string };
/** What an entry shows: its live tab by screen key, and the screen in each place of it. */
export type ShownEntry = { readonly tab: string; readonly main: string; readonly side: string | null };
/** A place of a live tab and the screen in it. */
export type WorkPlace = { readonly tab: string; readonly place: 'main' | 'side'; readonly screen: string };
type Work = WorkPlace & { readonly value: unknown; readonly unsaved: boolean; readonly drawn: boolean; readonly mount: object };

/** A screen by its menu and route params. Its page keys are its own: a drill is the same screen. */
export const screenName = (menuId: string, params: Record<string, string>) => routeKey({ menuId, params, query: '' });
const samePlace = (a: WorkPlace, b: WorkPlace) => a.tab === b.tab && a.place === b.place && a.screen === b.screen;

/**
 * The one owner of what the Kernel remembers per live tab, in memory only (#4523): which tab, which generation, and when a record retires. `of` gives it
 * as one generation sees it. A read compares that generation at the call, so the first render of a new one already finds nothing.
 */
export function createTabMemory(guard: Pick<NavigationGuard, 'register'>) {
  let current: TabGeneration | null = null;
  const seen = new Map<string, { drafts: ReturnType<typeof createTabDrafts>; recents: ReturnType<typeof createRecentPlaces> }>();
  let works: readonly Work[] = [];
  let closed: ReadonlySet<string> = new Set();
  let shown: ShownEntry | null = null;
  let release: (() => void) | null = null;
  let attached = false;

  /** A reload would lose the work of every open tab. What is drawn asks by itself. */
  const sync = () => {
    if (attached && works.some(({ tab, drawn, unsaved }) => unsaved && !drawn && !closed.has(tab))) release ??= guard.register(() => ({}), 'away');
    else { release?.(); release = null; }
  };
  const retired = (entry: ShownEntry) => works.filter(({ tab, place, screen }) => tab === entry.tab && entry[place] !== screen);

  return {
    /** The committed generation. It runs before the layout effects of the screens it draws, where the guard may not be told yet; `attach` follows. */
    enter(generation: TabGeneration) {
      if (current?.renewal !== generation.renewal) works = [];
      if (current?.session !== generation.session) shown = null;
      current = generation;
      for (const session of seen.keys()) if (session !== generation.session) seen.delete(session);
    },
    /** Asks through the guard while the host is mounted. */
    attach() {
      attached = true;
      sync();
      return () => { attached = false; sync(); };
    },
    of(generation: TabGeneration) {
      const isCurrent = () => current?.renewal === generation.renewal;
      let payloads = seen.get(generation.session);
      if (!payloads) {
        payloads = { drafts: createTabDrafts(), recents: createRecentPlaces() };
        seen.set(generation.session, payloads);
      }
      const { drafts, recents } = payloads;
      return {
        /** Unapplied conditions. Lives for the `session`. */
        drafts,
        /** «최근 본 화면». Lives for the `session`. */
        recents,
        /** What a person made in a screen. Lives for the `renewal`. */
        work: {
          read: (at: WorkPlace): unknown => (isCurrent() ? works.find(work => samePlace(work, at))?.value : undefined),
          /** `mount` draws the screen, or drew it last: its late answer still changes the work it left, and nothing once that work is gone or drawn again. Whether it was taken. */
          put(at: WorkPlace, mount: object, value: unknown, unsaved: boolean, drawn: boolean): boolean {
            if (!isCurrent()) return false;
            // The address moved on before the screen was taken down: what it showed is retired.
            if (drawn && shown?.tab === at.tab && shown[at.place] !== at.screen) return false;
            const kept = works.find(work => samePlace(work, at));
            if (!drawn && (kept?.mount !== mount || kept.drawn)) return false;
            works = [...works.filter(work => work !== kept), { ...at, mount, value, unsaved, drawn }];
            sync();
            return true;
          },
          /** The screen is taken down. Its work stays when the address shows another tab or no menu, and goes with a screen its own entry still names. */
          leave(at: WorkPlace, mount: object) {
            const kept = works.find(work => samePlace(work, at));
            if (!isCurrent() || kept?.mount !== mount) return;
            const stays = shown?.tab !== at.tab || shown[at.place] !== at.screen;
            works = works.flatMap(work => (work !== kept ? [work] : stays ? [{ ...work, drawn: false }] : []));
            sync();
          },
        },
        /** The address shows `entry` now; null where it names no menu, which retires nothing. */
        arrive(entry: ShownEntry | null) {
          if (!isCurrent()) return;
          shown = entry;
          if (!entry) return;
          const gone = retired(entry);
          if (gone.length) works = works.filter(work => !gone.includes(work));
          if (entry.side === null) recents.forget('side', entry.tab);
          sync();
        },
        /** Whether arriving at `entry` would end unsaved work the person does not see. A closed tab was given up already. */
        loses: (entry: ShownEntry): boolean => isCurrent() && !closed.has(entry.tab) && retired(entry).some(({ drawn, unsaved }) => unsaved && !drawn),
        /** The tab was closed: what was seen in it does not come back with it. */
        close(tab: string) {
          recents.forget('main', tab);
          recents.forget('side', tab);
        },
        /** The person's tabs now. Work of a tab in neither list goes, unless it is drawn: the list can be a step behind the entry. */
        hold(tabs: { open: ReadonlySet<string>; closed: ReadonlySet<string> }) {
          if (!isCurrent()) return;
          closed = tabs.closed;
          works = works.filter(({ tab, drawn }) => drawn || tabs.open.has(tab) || tabs.closed.has(tab));
          sync();
        },
      };
    },
  };
}
export type TabMemory = ReturnType<ReturnType<typeof createTabMemory>['of']>;
export type TabWorkStore = TabMemory['work'];
