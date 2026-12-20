import { useCallback, useContext, useRef, useState, useSyncExternalStore } from 'react';
import { incompleteMetricPair, parseQuery, type MenuView } from '@ap/contracts';
import { AppContext, type UsageNavTrail } from '../platform/contexts';
import { useMainScreenMetadata } from '../platform/subscriptions';
import { useHostPlatform } from '../platform/hooks';
import { compareEquipmentSelection } from '../platform/equipment-selection-notice';
import { classifyMetricInit } from '../registry/metric-init';
import { siteBoundDropped } from './restore';
import { resolveSavedViewSupport } from './useSavedViewSupport';

import type { SelectOutcome } from './useSavedViews';

type OpenMyMenuOptions = {
  /** Returns focus to the sidebar row when the pick settles. */
  focusOrigin?: () => void;
  /** Replaces `focusOrigin` right after the discard dialog this pick opened has closed and let focus fall to the page body (#3249). */
  focusOriginAfterDialog?: () => void;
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
  /** Whether the latest accepted address is on this menu (no alias). Read after each accepted write or traversal. */
  isOnMenu: (menuId: string) => boolean;
}) {
  // `active` is read by writes and async callbacks before React renders; `stored` is what the screen renders with.
  const active = useRef<MyMenuPick | undefined>(undefined);
  const [stored, setStored] = useState<MyMenuPick | undefined>(undefined);
  const [listeners] = useState(() => new Set<() => void>());
  const subscribe = useCallback((listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [listeners]);
  const read = useCallback(() => active.current?.generation === isCurrentGeneration ? active.current : undefined, [isCurrentGeneration]);
  // Counts accepted same-menu picks, so the screen records one usage entry per pick.
  const [visit, setVisit] = useState(0);
  // The same-menu pick whose focus callbacks may still move focus. Its focus ends at the first accepted address off its menu and never
  // comes back, even when a later write returns to that menu before a deferred dialog close runs (#3249). A newer pick replaces it.
  const focusOwner = useRef<MyMenuPick | undefined>(undefined);
  const retireFocus = useCallback(() => {
    if (focusOwner.current && !isOnMenu(focusOwner.current.menuId)) focusOwner.current = undefined;
  }, [isOnMenu]);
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
    retireFocus();
    setStored(active.current);
  }, [retireFocus]);

  /** Back/Forward ends any pick. */
  const drop = useCallback(() => {
    active.current = undefined;
    retireFocus();
    setStored(undefined);
  }, [retireFocus]);

  /**
   * The sidebar's open action, for the route on screen and the screen's commit. A pick on the menu on screen applies there; a pick
   * elsewhere navigates with the pick and the destination applies it.
   */
  const open = useCallback((route: PickRoute, commit: PickCommit, ...[menuId, viewId, href, options]: Parameters<OpenMyMenu>) => {
    if (!isCurrentGeneration() || !canOpen(menuId)) return;
    const sameMenu = route?.menu.id === menuId && !route.viaAlias;
    // Focus callbacks run only while this pick still owns focus (see `focusOwner`).
    const ownFocus = ({ focusOrigin, focusOriginAfterDialog }: OpenMyMenuOptions = {}) => ({
      ...(focusOrigin ? { focusOrigin: () => { if (focusOwner.current === request) focusOrigin(); } } : {}),
      ...(focusOriginAfterDialog ? { focusOriginAfterDialog: () => { if (focusOwner.current === request) focusOriginAfterDialog(); } } : {}),
    });
    const request: MyMenuPick = createMyMenuPick({
      menuId, viewId, kind: sameMenu ? 'current' : 'arrival', generation: isCurrentGeneration,
      isCurrent: () => active.current === request && isCurrentGeneration() && canOpen(menuId),
      ...(sameMenu ? {
        ...ownFocus(options),
        accept: () => {
          if (!isCurrentGeneration() || !canOpen(menuId)) return;
          usageNav.current.via = 'my-menus';
          setVisit(current => current + 1);
        },
      } : { onOutcome: options?.onOutcome }),
    });
    if (sameMenu) {
      active.current = request;
      focusOwner.current = request;
      setStored(request);
      for (const listener of listeners) listener();
      return;
    }
    const prior = usageNav.current.via;
    usageNav.current.via = 'my-menus';
    if (!commit(href, 'push', { focus: 'page', myMenuPick: request })) usageNav.current.via = prior;
  }, [isCurrentGeneration, canOpen, usageNav, listeners]);

  return { pick, visit, read, subscribe, admits, settle, drop, open };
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

/** Forecast what the ordinary sidebar activation can apply. The native href only opens the menu. */
export function useMyMenuSelectionChange(view: MenuView, href: string) {
  const supports = useContext(AppContext)?.internal.savedViewSupports;
  const { adapter, registry, canOpen, session, scope, global, defaultRangeTo, platformScreen, contractError } = useHostPlatform();
  const menu = registry.menuById(view.menuId);
  const support = useSyncExternalStore(supports?.subscribe ?? noSubscribe, () => resolveSavedViewSupport(menu, supports));
  if (!menu.features.savedView || !canOpen(view.menuId) || (view.context.relativePeriod && defaultRangeTo === null)) return null;
  // The incomplete metric pair is checked after decoding, so the applied selection is still known.
  if (platformScreen === 'share' || (contractError !== null && contractError.code !== 'metric_pair_incomplete')) return null;
  const { global: arrival } = parseQuery(href.split('?')[1] ?? '');
  const { metricId, metricVersion } = arrival;
  if (metricId !== null && metricVersion === null) {
    // An ID-only metric can block the pinned menu before it can restore the view.
    if (incompleteMetricPair(menu, metricId, metricVersion)) return null;
    const metricInit = classifyMetricInit(adapter.publishedMetrics(), menu.initializesMetric === true, metricId, metricVersion);
    if (metricInit.phase === 'blocked') return null;
  }
  if (arrival.scopeId === scope.scopeId && arrival.scopeId !== null && scope.status !== 'valid') {
    // An authorized row can queue a pick during validation. Only the forecast uses the existing session grant.
    if (scope.status !== 'validating' || !session.scopes.some(grant => grant.id === arrival.scopeId)) return null;
  }
  if (support) {
    if (support.menuSchemaVersion !== view.menuSchemaVersion || !support.contextKeys.includes('selection')) return null;
  } else if (menu.savedViews !== 'screen' || menu.context.selection !== 'apply') return null;
  // Screen-owned support may only register after arrival, and the pick always rechecks the listed view with the store.
  const restored = siteBoundDropped(view, arrival.scopeId).includes('selection') ? null : view.context.selection ?? null;
  return compareEquipmentSelection(global.selection, restored);
}

/** Host-only sidebar connection to committed navigation and saved-view writes. */
export function useMyMenus(): {
  revision: number;
  open?: OpenMyMenu;
  selectionRequest?: Pick<MyMenuPick, 'take' | 'focusOrigin' | 'focusOriginAfterDialog'>;
} {
  const changes = useContext(AppContext)?.internal.savedViewChanges;
  const navigation = useMainScreenMetadata(main => main?.myMenus.open);
  const selection = useMainScreenMetadata(main => main?.myMenus.pick);
  const revision = useSyncExternalStore(changes?.subscribe ?? noSubscribe, changes?.snapshot ?? zero, zero);
  return { revision, open: navigation ?? undefined, selectionRequest: selection?.kind === 'current' ? selection : undefined };
}
