import { buildQuery, type GlobalContext, type Pair } from '@ap/contracts';
import { createRecentPlaces } from '../context/recentScreens';
import { createTabDrafts } from '../query/draft-state';
import type { NavigationGuard } from './navigationGuard';
import { routeKey } from './tab-stamp';

/**
 * How long a payload lives. `session`: until another adapter, person or session snapshot. `renewal`: also until the same session is renewed, which may
 * allow less. A payload names one of the two and cleans up nothing itself.
 */
export type TabGeneration = { readonly session: string; readonly renewal: string };
/** The parts of a place's address that can close kept work when an entry of its tab differs in them. */
export type PlaceAddress = { readonly conditions: string; readonly page: string };
export const EMPTY_ADDRESS: PlaceAddress = { conditions: '', page: '[]' };
/** Canonical conditions and declared page pairs for one place, shared by registration (`useTabWork`) and entries (`MainScreenProvider`). */
export function placeAddress(global: GlobalContext, page: readonly Pair[], menu: { readonly pageKeys: readonly string[] } | null): PlaceAddress {
  const keys = new Set(menu?.pageKeys ?? []);
  const declared = [...page.filter(([key]) => keys.has(key))].sort(([a], [b]) => a.localeCompare(b));
  return { conditions: buildQuery(global), page: JSON.stringify(declared) };
}
/** What a menu entry shows in one place (`main` or `side`). */
export type EntryPlace = { readonly screen: string; readonly scopeId: string | null; readonly address: PlaceAddress };
/** Which address changes of the same screen would lose a costly part of kept work. */
export type LostOn = { readonly conditions?: boolean; readonly page?: boolean };
/** What an entry shows or will show: used by both asking (`loses`, `giveUp`) and ending (`arrive`). */
export type TabEntry =
  | { readonly kind: 'menu'; readonly tab: string; readonly main: EntryPlace; readonly side: EntryPlace | null }
  | { readonly kind: 'short'; readonly tab: string; readonly main: string | null; readonly side: EntryPlace | null }
  | { readonly kind: 'share'; readonly tab: string }
  | { readonly kind: 'none'; readonly tab: string };
/** A place of a live tab and the screen in it. */
export type WorkPlace = { readonly tab: string; readonly place: 'main' | 'side'; readonly screen: string; readonly scopeId: string | null };
type Work = WorkPlace & {
  readonly value: unknown;
  readonly unsaved: boolean;
  readonly address: PlaceAddress;
  readonly lostOn: LostOn;
  readonly drawn: boolean;
  readonly givenUp: boolean;
  readonly mount: object;
  readonly onMessage?: (message: unknown) => void;
};

/** A screen by its menu and route params. Its page keys are its own: a drill is the same screen. */
export const screenName = (menuId: string, params: Record<string, string>) => routeKey({ menuId, params, query: '' });
const samePlace = (a: WorkPlace, b: WorkPlace) => a.tab === b.tab && a.place === b.place && a.screen === b.screen && a.scopeId === b.scopeId;
const sameScreen = (target: EntryPlace | null, at: WorkPlace): target is EntryPlace => target !== null && target.screen === at.screen && target.scopeId === at.scopeId;
const addressDiffers = (work: Work, next: PlaceAddress) =>
  (work.lostOn.conditions === true && work.address.conditions !== next.conditions)
  || (work.lostOn.page === true && work.address.page !== next.page);

/**
 * The one owner of what the Kernel remembers per live tab, in memory only (#4523): which tab, which generation, and when a record retires. `of` gives it
 * as one generation sees it. A read compares that generation at the call, so the first render of a new one already finds nothing.
 */
export function createTabMemory(guard: Pick<NavigationGuard, 'register'>) {
  let current: TabGeneration | null = null;
  const seen = new Map<string, { drafts: ReturnType<typeof createTabDrafts>; recents: ReturnType<typeof createRecentPlaces> }>();
  let works: readonly Work[] = [];
  let closed: ReadonlySet<string> = new Set();
  let shown: Extract<TabEntry, { kind: 'menu' }> | null = null;
  let release: (() => void) | null = null;
  let attached = false;

  /** A reload would lose the work of every open tab that was not given up. What is drawn asks by itself. */
  const sync = () => {
    if (attached && works.some(({ tab, drawn, unsaved, givenUp }) => unsaved && !drawn && !givenUp && !closed.has(tab))) release ??= guard.register(() => ({}), 'away');
    else { release?.(); release = null; }
  };
  /** Work whose screen or Scope `entry` leaves behind: removed on menu arrival. */
  const endedBy = (entry: TabEntry): readonly Work[] => {
    switch (entry.kind) {
      case 'none': return [];
      case 'share': return works.filter(({ tab }) => tab === entry.tab);
      case 'short': return works.filter(work => work.tab === entry.tab
        && (work.place === 'main' ? entry.main !== work.screen : !sameScreen(entry.side, work)));
      case 'menu': return works.filter(work => work.tab === entry.tab && !sameScreen(entry[work.place], work));
    }
  };
  /** Work of the same screen and Scope whose address differs in a part that loses a costly entry: asks, but stays in memory so surviving panels come back. */
  const hurtBy = (entry: TabEntry): readonly Work[] => {
    switch (entry.kind) {
      case 'none':
      case 'share': return [];
      case 'short': return works.filter(work => work.tab === entry.tab && (work.place === 'main'
        ? entry.main === work.screen && (work.lostOn.conditions === true || work.lostOn.page === true)
        : sameScreen(entry.side, work) && addressDiffers(work, entry.side.address)));
      case 'menu': return works.filter(work => {
        if (work.tab !== entry.tab) return false;
        const target = entry[work.place];
        return sameScreen(target, work) && addressDiffers(work, target.address);
      });
    }
  };
  /** The one place that decides which kept work `entry` would end or hurt (for asking and giving up). */
  const wouldEnd = (entry: TabEntry): readonly Work[] => [...endedBy(entry), ...hurtBy(entry)];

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
          put(at: WorkPlace, mount: object, value: unknown, unsaved: boolean, drawn: boolean, options?: { address?: PlaceAddress; lostOn?: LostOn }): boolean {
            if (!isCurrent()) return false;
            // The address moved on before the screen was taken down: what it showed is retired.
            if (drawn && shown?.tab === at.tab && !sameScreen(shown[at.place], at)) return false;
            const kept = works.find(work => samePlace(work, at));
            if (!drawn && (kept?.mount !== mount || kept.drawn)) return false;
            const onMessage = kept?.mount === mount ? kept.onMessage : undefined;
            const givenUp = drawn ? false : kept?.givenUp ?? false;
            const address = drawn ? (options?.address ?? EMPTY_ADDRESS) : (kept?.address ?? options?.address ?? EMPTY_ADDRESS);
            const lostOn = options?.lostOn ?? (drawn ? {} : kept?.lostOn ?? {});
            works = [...works.filter(work => work !== kept), { ...at, mount, value, unsaved, address, lostOn, drawn, givenUp, ...(onMessage && { onMessage }) }];
            sync();
            return true;
          },
          /** The screen is taken down. Its work stays when the address shows another tab or no menu, and goes with a screen its own entry still names. */
          leave(at: WorkPlace, mount: object) {
            const kept = works.find(work => samePlace(work, at));
            if (!isCurrent() || kept?.mount !== mount) return;
            const stays = shown?.tab !== at.tab || !sameScreen(shown[at.place], at);
            works = works.flatMap(work => (work !== kept ? [work] : stays ? [{ ...work, drawn: false }] : []));
            sync();
          },
          /** Attaches a receiver for a late save answer that lands while the tab is hidden or closed. Ends with the work itself. */
          attach(at: WorkPlace, onMessage: (message: unknown) => void) {
            if (!isCurrent()) return;
            works = works.map(work => (samePlace(work, at) ? { ...work, onMessage } : work));
          },
          /** Delivers a late save answer to kept work while its tab is hidden or closed. */
          send(at: WorkPlace, message: unknown): boolean {
            if (!isCurrent()) return false;
            const kept = works.find(work => samePlace(work, at));
            if (!kept || kept.drawn || !kept.onMessage) return false;
            kept.onMessage(message);
            return true;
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
            .map(work => (work.tab === entry.tab && sameScreen(entry[work.place], work) && work.givenUp
              ? { ...work, givenUp: false } : work));
          if (entry.side === null) recents.forget('side', entry.tab);
          sync();
        },
        /** Whether arriving at `entry` would end or hurt unsaved work the person does not see. A closed tab never asks; drawn work asks for itself (and a Scope change on a shown screen does not). */
        loses: (entry: TabEntry): boolean => isCurrent() && !closed.has(entry.tab)
          && wouldEnd(entry).some(({ drawn, unsaved, givenUp }) => unsaved && !drawn && !givenUp),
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
