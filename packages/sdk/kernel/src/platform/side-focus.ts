import { cellOf, drawnPane, recordPlace, routeKey, sidePlace, type Place, type SideScreen } from './tab-stamp';

/**
 * The screen of `tab` that is to be shown, and what happens to the focus. `follows`: it stands in
 * the cell that had the focus. `focus`: `give` moves the focus to that screen, `keep` leaves it where it is.
 */
export type SideFocusRequest = { readonly tab: string; readonly place: Place; readonly follows: boolean; readonly focus: 'give' | 'keep' };
/** What the shell tells of its page. No value: the focus also changes without an event, so one kept here would be out of date when it is needed. */
export type SideFocusReader = {
  /** The pane that has the focus. `orWorking`: where nothing on the page has it, the one that was worked in. */
  focusedPane: (tab: string, orWorking: boolean) => string | null;
};
/** `first`: the address is of a menu, so the tab has its first screen. */
type Shown = { owner: string; tab: string; first: boolean; firstId?: string; firstRoute: string; sides: readonly SideScreen[] };

/**
 * The one request for the focus, beside the accepted address. It changes only when an address is accepted or somebody acts, never by a render: what is not
 * written here does not start or end it.
 */
export function createSideFocus() {
  let request: SideFocusRequest | null = null;
  /** Undefined until a shell listens, and as one is taken away that may be back in the same step; null once it has left. */
  let reader: SideFocusReader | null | undefined;
  let shown: Shown | undefined;
  const listeners = new Set<() => void>();
  const set = (next: SideFocusRequest | null) => {
    if (next === request) return;
    request = next;
    for (const listener of listeners) listener();
  };
  const placeOf = (first: string | undefined, pane: string) => recordPlace(first, pane === '' ? 'main' : sidePlace(pane));
  const roleOf = (entry: Shown, place: Place) => drawnPane(place, entry.firstId, id => entry.sides.some(side => side.id === id), entry.first);
  const sameScreen = (a: SideScreen, b: SideScreen) => a.id === b.id && routeKey(a.screen) === routeKey(b.screen);
  const routeAt = (entry: Shown, pane: string) => {
    if (pane === '') return entry.first ? entry.firstRoute : undefined;
    const side = entry.sides.find(({ id }) => id === pane);
    return side && routeKey(side.screen);
  };
  /**
   * The screen that stands now in the cell that has the focus. Another screen or menu than before is given it. One that stays keeps it, and is to be shown
   * where the screens beside it change, as their arrangement can have another tab in front of it. The page still has the screens of before.
   */
  const follower = (before: Shown, now: Shown): Pick<SideFocusRequest, 'place' | 'focus'> | undefined => {
    const at = reader?.focusedPane(now.tab, false) ?? null;
    const place = at === null ? undefined : placeOf(before.firstId, at);
    const role = place === undefined ? undefined : roleOf(now, place);
    if (place !== undefined && role !== undefined && role !== at) return { place, focus: 'give' };
    const from = reader?.focusedPane(now.tab, true);
    const left = from ? before.sides.find(({ id }) => cellOf(id) === cellOf(from)) : undefined;
    const next = left && now.sides.find(({ id }) => cellOf(id) === cellOf(left.id));
    if (left && next && !sameScreen(left, next)) return { place: sidePlace(next.id), focus: 'give' };
    if (before.firstId === now.firstId && before.sides.length === now.sides.length && now.sides.every(side => before.sides.some(one => sameScreen(one, side)))) return undefined;
    if (place === undefined || role === undefined || at === null || routeAt(before, at) !== routeAt(now, role)) return undefined;
    return { place, focus: 'keep' };
  };
  return {
    get: () => request,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** An address is accepted, before React draws it. `now` is missing where nobody's tabs count; `opened` is the side screen it opens; `history`: by Back or Forward. */
    accept(now: Shown | undefined, { opened, history }: { opened?: string; history: boolean }) {
      const before = shown;
      shown = now;
      if (!now) { set(null); return; }
      const next = opened !== undefined ? { place: placeOf(now.firstId, opened), focus: 'give' as const } : before?.owner === now.owner && before.tab === now.tab ? follower(before, now) : undefined;
      if (next) set(reader === null ? null : { tab: now.tab, follows: opened === undefined, ...next });
      // The browser's own buttons make no press on the page, so a step of the person is told here.
      else if (request && (history || before?.tab !== now.tab || before.owner !== now.owner || roleOf(now, request.place) === undefined)) set(null);
      return next && request;
    },
    /** Whose tabs count from now on. In a commit, so nobody is told: the tabs of the next person are others, and a request for the old ones is not acted on. */
    bind(now: Shown) {
      if (shown?.owner === now.owner) return;
      shown = now;
      request = null;
    },
    /** For a screen of the shown tab that is there already. */
    ask(pane: string) {
      if (!shown || reader === null) return;
      const place = placeOf(shown.firstId, pane);
      if (roleOf(shown, place) === pane) set({ tab: shown.tab, place, follows: false, focus: 'give' });
    },
    /** With `which`, only while that is the one. */
    end(which?: SideFocusRequest) { if (which === undefined || which === request) set(null); },
    /**
     * Until the function it gives is called. A shell that is hidden or goes away ends the request. React also takes the effects of a shell away and repeats
     * them inside one call (StrictMode): a microtask runs after that call, so by then the shell is back or it has left.
     */
    attach(next: SideFocusReader) {
      reader = next;
      return () => {
        if (reader !== next) return;
        reader = undefined;
        queueMicrotask(() => {
          if (reader !== undefined) return;
          reader = null;
          set(null);
        });
      };
    },
  };
}
export type SideFocus = ReturnType<typeof createSideFocus>;
