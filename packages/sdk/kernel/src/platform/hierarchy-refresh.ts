import { useCallback, useContext, useLayoutEffect, useRef } from 'react';
import { onlineManager } from '@tanstack/react-query';
import type { ApiResponse } from '@ap/contracts';
import type { MenuEntry, Registry } from '../registry/registry';
import { AppContext, LentPanelPlatformContext } from './contexts';
import { useHostPlatform } from './hooks';

export type HierarchyRefresh =
  | { reason: 'tab-return' }
  | { reason: 'reconnect' }
  | { reason: 'screen-refresh' | 'screen-refusal'; menuId: string };

export function createHierarchyRefresh() {
  const listeners = new Set<(event: HierarchyRefresh) => void>();
  const reported = new WeakSet<object>();
  const publish = (event: HierarchyRefresh) => listeners.forEach(listener => listener(event));
  return {
    subscribe(listener: (event: HierarchyRefresh) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish,
    refuse(menuId: string, answer: object) {
      if (reported.has(answer)) return;
      reported.add(answer);
      publish({ reason: 'screen-refusal', menuId });
    },
  };
}

export function hierarchyOwner(registry: Registry, menu: MenuEntry): MenuEntry | undefined {
  if (menu.navTree) return menu;
  if (!menu.navHidden || !menu.parent) return;
  const parent = registry.menuById(menu.parent);
  return parent.navTree ? parent : undefined;
}

function useRefreshChannel() {
  const app = useContext(AppContext);
  if (!app) throw new Error('Hierarchy refresh outside PlatformProvider');
  return app.internal.hierarchyRefresh;
}

export function useHierarchyRefreshSubscription() {
  return useRefreshChannel().subscribe;
}

export function hierarchyReadOnline() {
  return onlineManager.isOnline();
}

export function screenReadRoute(route: ReturnType<typeof useHostPlatform>['route']): string | null {
  return route ? JSON.stringify([route.menu.id, route.params]) : null;
}

function useScreenHierarchy(endpointMenuId?: string, requestRoute?: string | null) {
  const { route, registry, canOpen, isCurrentGeneration } = useHostPlatform();
  const lent = useContext(LentPanelPlatformContext);
  const menu = route?.menu;
  const owner = menu && !lent && canOpen(menu.id) ? hierarchyOwner(registry, menu) : undefined;
  const menuId = owner && canOpen(owner.id) && (requestRoute === undefined || requestRoute === screenReadRoute(route))
    && (!endpointMenuId || (registry.has(endpointMenuId) && hierarchyOwner(registry, registry.menuById(endpointMenuId)) === owner))
    ? owner.id : undefined;
  return { channel: useRefreshChannel(), menuId, isCurrentGeneration };
}

export function useAcceptedScreenRefusal(response: ApiResponse<unknown> | null, answer: object | null, endpointMenuId?: string, requestRoute?: string | null) {
  const { channel, menuId, isCurrentGeneration } = useScreenHierarchy(endpointMenuId, requestRoute);
  useLayoutEffect(() => {
    if (!menuId || !answer || !isCurrentGeneration()) return;
    // The HTTP read adapter represents a missing resource as an error envelope.
    if (response?.outcome === 'forbidden' || (response?.outcome === 'error' && (response.message === 'http_404' || response.message === 'not_found'))) {
      channel.refuse(menuId, answer);
    }
  }, [channel, menuId, isCurrentGeneration, response, answer]);
}

/** Bind an existing read retry to a screen's explicit refresh control. */
export function useScreenReadRetry(retry: () => void, enabled = true): () => void {
  const { channel, menuId, isCurrentGeneration } = useScreenHierarchy();
  const committed = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    committed.current = () => {
      if (!enabled || !isCurrentGeneration()) return;
      if (menuId) channel.publish({ reason: 'screen-refresh', menuId });
      retry();
    };
    return () => { committed.current = null; };
  }, [channel, menuId, isCurrentGeneration, retry, enabled]);
  return useCallback(() => committed.current?.(), []);
}
