import { cellOf, type SideScreen } from './tab-stamp';

/** A screen of `tab` that is to have the focus. `pane` is the id of a side screen, empty for the first one. `follows`: it came to the cell that had the focus. */
export type SideFocusRequest = { readonly tab: string; readonly pane: string; readonly follows: boolean };
/** What the shell tells of its page. No value: the focus also changes without an event, so one kept here would be out of date when it is needed. */
export type SideFocusReader = { focusedPane: (tab: string) => string | null };
/** `first`: the address is of a menu, so the tab has its first screen. */
type Shown = { owner: string; tab: string; first: boolean; sides: readonly SideScreen[] };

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
  const holds = ({ tab, first, sides }: Shown, now: SideFocusRequest) => now.tab === tab && (now.pane === '' ? first : sides.some(({ id }) => id === now.pane));
  /** The screen that stands now in the cell that has the focus, where another screen or menu stood before. The page still has the screens of before. */
  const follower = (before: Shown, now: Shown) => {
    const from = reader?.focusedPane(now.tab);
    if (!from) return undefined;
    const left = before.sides.find(({ id }) => cellOf(id) === cellOf(from));
    return left && now.sides.find(({ id, screen }) => cellOf(id) === cellOf(from) && (id !== left.id || screen.menuId !== left.screen.menuId))?.id;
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
      const pane = opened ?? (before?.owner === now.owner && before.tab === now.tab ? follower(before, now) : undefined);
      if (pane !== undefined) set(reader === null ? null : { tab: now.tab, pane, follows: opened === undefined });
      // The browser's own buttons make no press on the page, so a step of the person is told here.
      else if (request && (history || !holds(now, request))) set(null);
    },
    /** Whose tabs count from now on. In a commit, so nobody is told: the tabs of the next person are others, and a request for the old ones is not acted on. */
    bind(now: Shown) {
      if (shown?.owner === now.owner) return;
      shown = now;
      request = null;
    },
    /** For a screen of the shown tab that is there already. */
    ask(pane: string) {
      const next = shown && { tab: shown.tab, pane, follows: false };
      if (shown && next && reader !== null && holds(shown, next)) set(next);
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
