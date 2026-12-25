import type { Session } from '@ap/contracts';
import type { NavigationGuard } from './navigationGuard';

/** Whose work it is and where: the session as last renewed, the live tab by its screen key, and the screen in it. */
export type WorkPlace = { session: Session; revision: number; tab: string; screen: string };
type Work = WorkPlace & { value: unknown; drawn: boolean; unsaved: boolean };

/**
 * What a person made in a screen and its live tab keeps while another tab is shown (#4523), in memory only. A tab switch takes the screen down
 * and leaves its work; leaving the screen inside its tab ends it. A closed tab keeps it for as long as the tab can be opened again. A reload
 * would lose all of it, so work of an open tab that is not drawn asks then; a drawn screen asks by itself.
 */
export function createTabWork(guard: Pick<NavigationGuard, 'register'>) {
  const works = new Map<string, Work>();
  let closed: ReadonlySet<string> = new Set();
  let release: (() => void) | null = null;
  const keyOf = ({ tab, screen }: WorkPlace) => JSON.stringify([tab, screen]);
  const sameSession = (a: WorkPlace | undefined, b: WorkPlace): a is Work => a?.session === b.session && a.revision === b.revision;
  const sync = () => {
    const asks = [...works.values()].some(({ tab, drawn, unsaved }) => unsaved && !drawn && !closed.has(tab));
    if (asks) release ??= guard.register(() => ({}), 'away');
    else { release?.(); release = null; }
  };
  return {
    read: (place: WorkPlace): unknown => { const work = works.get(keyOf(place)); return sameSession(work, place) ? work.value : undefined; },
    put(place: WorkPlace, value: unknown, unsaved: boolean) {
      works.set(keyOf(place), { ...place, value, unsaved, drawn: true });
      sync();
    },
    /** The screen is taken down; `stays`: another tab is shown in its place. */
    leave(place: WorkPlace, stays: boolean) {
      const key = keyOf(place), work = works.get(key);
      if (!sameSession(work, place)) return;
      if (stays) works.set(key, { ...work, drawn: false }); else works.delete(key);
      sync();
    },
    /** The person's tabs now. Work of a tab that is neither open nor closed goes, unless it is drawn: the list can be a step behind the entry. */
    hold(tabs: { open: ReadonlySet<string>; closed: ReadonlySet<string> }) {
      closed = tabs.closed;
      for (const [key, { tab, drawn }] of works) if (!drawn && !tabs.open.has(tab) && !tabs.closed.has(tab)) works.delete(key);
      sync();
    },
    /** Another session, or this one renewed, which may allow less: nothing of the one before may be read, and it asks about nothing any more. */
    clear() {
      works.clear();
      closed = new Set();
      sync();
    },
  };
}
export type TabWorkStore = ReturnType<typeof createTabWork>;
