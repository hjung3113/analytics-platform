import { useCallback, useContext, useRef, useState, useSyncExternalStore } from 'react';
import { incompleteMetricPair, parseQuery, type MainUsageVia, type MenuView } from '@ap/contracts';
import { AppContext } from '../platform/contexts';
import { useHostPlatformSelector, useMainScreenMetadata } from '../platform/subscriptions';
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
  taken: () => boolean;
  ended: () => boolean;
  end: () => void;
  subscribe: (listener: () => void) => () => void;
  accept?: () => void;
};

export function createMyMenuPick(request: Omit<MyMenuPick, 'take' | 'taken' | 'ended' | 'end' | 'subscribe'>): MyMenuPick {
  let taken = false;
  let done = false;
  const listeners = new Set<() => void>();
  return {
    ...request,
    take: () => {
      if (taken || !request.isCurrent()) return null;
      taken = true;
      return request.viewId;
    },
    taken: () => taken,
    ended: () => done,
    end: () => {
      if (done) return;
      done = true;
      for (const listener of listeners) listener();
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type OpenMyMenu = (menuId: string, viewId: string, href: string, options?: OpenMyMenuOptions) => void;

type PickCommit = (next: string, how: 'push', options: { focus: 'page'; myMenuPick: MyMenuPick; via: 'my-menus' }) => boolean;
type PickRoute = { menu: { id: string }; viaAlias?: boolean } | null | undefined;

/**
 * The main screen's sidebar pick: the one live pick, when a committed write keeps or drops it, and how a sidebar row opens a view.
 * `MainScreenProvider` calls the members at its write points; every rule about a pick lives here.
 */
export function useMyMenuPick({ isCurrentGeneration, canOpen, publishVia, isOnMenu }: {
  isCurrentGeneration: () => boolean;
  canOpen: (menuId: string) => boolean;
  publishVia: (via: MainUsageVia | null) => void;
  /** Whether the latest accepted address is on this menu (no alias). Read after each accepted write or traversal. */
  isOnMenu: (menuId: string) => boolean;
}) {
  const active = useRef<readonly [MyMenuPick | undefined, number]>([undefined, 0]);
  const withoutPick = useRef<readonly [undefined, number]>([undefined, 0]);
  const setPick = useCallback((pick: MyMenuPick | undefined) => {
    const previous = active.current[0];
    if (previous === pick) return;
    active.current = pick ? [pick, active.current[1]] : withoutPick.current;
    previous?.end();
  }, []);
  const [listeners] = useState(() => new Set<() => void>());
  const subscribe = useCallback((listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [listeners]);
  const read = useCallback(() => active.current[0]?.generation === isCurrentGeneration ? active.current : withoutPick.current, [isCurrentGeneration]);
  // The same-menu pick whose focus callbacks may still move focus. Its focus ends at the first accepted address off its menu and never
  // comes back, even when a later write returns to that menu before a deferred dialog close runs (#3249). A newer pick replaces it.
  const focusOwner = useRef<MyMenuPick | undefined>(undefined);
  const retireFocus = useCallback(() => {
    if (focusOwner.current && !isOnMenu(focusOwner.current.menuId)) focusOwner.current = undefined;
  }, [isOnMenu]);

  /** The host's own step of a write: a pick whose session or permission ended is refused, and the write with it. */
  const admits = useCallback((request: MyMenuPick | undefined) => {
    return !request || (request.generation() && canOpen(request.menuId));
  }, [canOpen]);

  /**
   * After an accepted write. A write that carries a pick makes it the live one. A write that only finishes or tidies the same address
   * (`keeps`: materialize, redirect or presentation-only replace, within the same Scope) keeps the live pick; any other write drops it.
   */
  const settle = useCallback((request: MyMenuPick | undefined, keeps: boolean) => {
    if (request || !keeps) setPick(request);
    retireFocus();
  }, [retireFocus, setPick]);

  /** Back/Forward ends any pick. */
  const drop = useCallback(() => {
    setPick(undefined);
    retireFocus();
  }, [retireFocus, setPick]);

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
      isCurrent: () => active.current[0] === request && isCurrentGeneration() && canOpen(menuId),
      ...(sameMenu ? {
        ...ownFocus(options),
        accept: () => {
          if (!isCurrentGeneration() || !canOpen(menuId)) return;
          publishVia('my-menus');
          const revision = active.current[1] + 1;
          withoutPick.current = [undefined, revision];
          active.current = active.current[0] ? [active.current[0], revision] : withoutPick.current;
          for (const listener of listeners) listener();
        },
      } : { onOutcome: options?.onOutcome }),
    });
    if (sameMenu) {
      setPick(request);
      focusOwner.current = request;
      for (const listener of listeners) listener();
      return;
    }
    commit(href, 'push', { focus: 'page', myMenuPick: request, via: 'my-menus' });
  }, [isCurrentGeneration, canOpen, publishVia, listeners, setPick]);

  return { read, subscribe, admits, settle, drop, open };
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
  const { adapter, registry, canOpen, session, scope, selection, defaultRangeTo, platformScreen, contractError } = useHostPlatformSelector(
    ({ adapter, registry, canOpen, session, scope, global, defaultRangeTo, platformScreen, contractError }) =>
      ({ adapter, registry, canOpen, session, scope, selection: global.selection, defaultRangeTo, platformScreen, contractError }), 'shallow');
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
  return compareEquipmentSelection(selection, restored);
}

/** Host-only sidebar connection to committed navigation and saved-view writes. */
export function useMyMenus(): {
  revision: number;
  open?: OpenMyMenu;
  selectionRequest?: Pick<MyMenuPick, 'viewId' | 'take' | 'focusOrigin' | 'focusOriginAfterDialog'>;
} {
  const changes = useContext(AppContext)?.internal.savedViewChanges;
  const navigation = useMainScreenMetadata(main => main?.myMenus.open);
  const selection = useMainScreenMetadata(main => main?.myMenus.pick);
  const revision = useSyncExternalStore(changes?.subscribe ?? noSubscribe, changes?.snapshot ?? zero, zero);
  return { revision, open: navigation ?? undefined, selectionRequest: selection?.kind === 'current' ? selection : undefined };
}
