import { createContext, useCallback, useContext, useRef, useState, useSyncExternalStore } from 'react';
import { AppContext, type UsageNavTrail } from '../platform/contexts';

import type { SelectOutcome } from './useSavedViews';

type OpenMyMenuOptions = {
  /**
   * Returns focus to the sidebar row. `released`: the dialog this pick opened has just closed and let focus fall to the page body, so the
   * row may reclaim it from the body; otherwise only focus still on the row counts.
   */
  focusOrigin?: (released?: boolean) => void;
  onOutcome?: (outcome: SelectOutcome) => void;
};

export type MyMenuPick = OpenMyMenuOptions & {
  menuId: string;
  viewId: string;
  kind: 'arrival' | 'current';
  generation: () => boolean;
  isCurrent: () => boolean;
  take: () => string | null;
  accept?: () => void;
};

export function createMyMenuPick(request: Omit<MyMenuPick, 'take'>): MyMenuPick {
  let taken = false;
  return { ...request, take: () => {
    if (taken || !request.isCurrent()) return null;
    taken = true;
    return request.viewId;
  } };
}

export type OpenMyMenu = (menuId: string, viewId: string, href: string, options?: OpenMyMenuOptions) => void;
export const MyMenuPickContext = createContext<{ pick?: MyMenuPick; open: OpenMyMenu } | null>(null);

type PickCommit = (next: string, how: 'push', options: { focus: 'page'; myMenuPick: MyMenuPick }) => boolean;
type PickRoute = { menu: { id: string }; viaAlias?: boolean } | null | undefined;

/**
 * The main screen's sidebar pick: the one live pick, when a committed write keeps or drops it, and how a sidebar row opens a view.
 * `MainScreenProvider` calls the members at its write points; every rule about a pick lives here.
 */
export function useMyMenuPick({ isCurrentGeneration, canOpen, usageNav, isOnMenu }: {
  isCurrentGeneration: () => boolean;
  canOpen: (menuId: string) => boolean;
  usageNav: { current: UsageNavTrail };
  /** Whether the latest accepted address is still on this menu (no alias): a pick whose screen moved away never moves focus (#3249). */
  isOnMenu: (menuId: string) => boolean;
}) {
  // `active` is read by writes and async callbacks before React renders; `stored` is what the screen renders with.
  const active = useRef<MyMenuPick | undefined>(undefined);
  const [stored, setStored] = useState<MyMenuPick | undefined>(undefined);
  // Counts accepted same-menu picks, so the screen records one usage entry per pick.
  const [visit, setVisit] = useState(0);
  // A pick made before a sign-out or registry change never reaches the next generation's screen.
  const pick = stored?.generation === isCurrentGeneration ? stored : undefined;

  /** The host's own step of a write: a pick whose session or permission ended is refused, and the write with it. */
  const admits = useCallback((request: MyMenuPick | undefined) => {
    if (!request || (request.generation() && canOpen(request.menuId))) return true;
    usageNav.current.via = null;
    return false;
  }, [canOpen, usageNav]);

  /**
   * After an accepted write. A write that carries a pick makes it the live one. A write that only finishes or tidies the same address
   * (`keeps`: materialize, redirect or presentation-only replace, within the same Scope) keeps the live pick; any other write drops it.
   */
  const settle = useCallback((request: MyMenuPick | undefined, keeps: boolean) => {
    if (request || !keeps) active.current = request;
    setStored(active.current);
  }, []);

  /** Back/Forward ends any pick. */
  const drop = useCallback(() => {
    active.current = undefined;
    setStored(undefined);
  }, []);

  /**
   * The sidebar's open action, for the route on screen and the screen's commit. A pick on the menu on screen applies there; a pick
   * elsewhere navigates with the pick and the destination applies it.
   */
  const open = useCallback((route: PickRoute, commit: PickCommit, ...[menuId, viewId, href, options]: Parameters<OpenMyMenu>) => {
    if (!isCurrentGeneration() || !canOpen(menuId)) return;
    const focusOrigin = options?.focusOrigin;
    const sameMenu = route?.menu.id === menuId && !route.viaAlias;
    const request: MyMenuPick = createMyMenuPick({
      menuId, viewId, kind: sameMenu ? 'current' : 'arrival', generation: isCurrentGeneration,
      isCurrent: () => active.current === request && isCurrentGeneration() && canOpen(menuId),
      ...(sameMenu ? {
        focusOrigin: focusOrigin && (released => { if (isOnMenu(menuId)) focusOrigin(released); }),
        accept: () => {
          if (!isCurrentGeneration() || !canOpen(menuId)) return;
          usageNav.current.via = 'my-menus';
          setVisit(current => current + 1);
        },
      } : { onOutcome: options?.onOutcome }),
    });
    if (sameMenu) {
      active.current = request;
      setStored(request);
      return;
    }
    const prior = usageNav.current.via;
    usageNav.current.via = 'my-menus';
    if (!commit(href, 'push', { focus: 'page', myMenuPick: request })) usageNav.current.via = prior;
  }, [isCurrentGeneration, canOpen, usageNav, isOnMenu]);

  return { pick, visit, admits, settle, drop, open };
}

export function createSavedViewChanges() {
  let revision = 0;
  const listeners = new Set<() => void>();
  return {
    snapshot: () => revision,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish: () => { revision++; listeners.forEach(listener => listener()); },
  };
}

const zero = () => 0;
const noSubscribe = () => () => {};

/** Host-only sidebar connection to committed navigation and saved-view writes. */
export function useMyMenus(): {
  revision: number;
  open?: OpenMyMenu;
  selectionRequest?: { take: () => string | null; focusOrigin?: OpenMyMenuOptions['focusOrigin'] };
} {
  const changes = useContext(AppContext)?.internal.savedViewChanges;
  const navigation = useContext(MyMenuPickContext);
  const revision = useSyncExternalStore(changes?.subscribe ?? noSubscribe, changes?.snapshot ?? zero, zero);
  return { revision, open: navigation?.open, selectionRequest: navigation?.pick?.kind === 'current' ? navigation.pick : undefined };
}
