import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { onlineManager } from '@tanstack/react-query';
import type { ApiResponse } from '@ap/contracts';
import type { MenuEntry, Registry } from '../registry/registry';
import { AppContext, IsolatedReadContext, LentPanelPlatformContext } from './contexts';
import { useHostPlatform } from './hooks';

export type HierarchyRefresh =
  | { reason: 'tab-return' }
  | { reason: 'reconnect' }
  | { reason: 'screen-refresh' | 'screen-refusal'; menuId: string };

export function createHierarchyRefresh() {
  const listeners = new Set<(event: HierarchyRefresh) => void>();
  const markers = new WeakMap<object, object>();
  const reported = new WeakSet<object>();
  const publish = (event: HierarchyRefresh) => listeners.forEach(listener => listener(event));
  return {
    subscribe(listener: (event: HierarchyRefresh) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish,
    refusalMarker(answer: object) {
      const existing = markers.get(answer);
      if (existing) return existing;
      // The marker stays valid across observers without owning the accepted answer.
      const marker = Object.freeze({});
      markers.set(answer, marker);
      return marker;
    },
    refuse(menuId: string, marker: object) {
      if (reported.has(marker)) return;
      reported.add(marker);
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
  const isolated = useContext(IsolatedReadContext);
  const menu = route?.menu;
  const owner = menu && !lent && !isolated && canOpen(menu.id) ? hierarchyOwner(registry, menu) : undefined;
  const menuId = owner && canOpen(owner.id) && (requestRoute === undefined || requestRoute === screenReadRoute(route))
    && (!endpointMenuId || (registry.has(endpointMenuId) && hierarchyOwner(registry, registry.menuById(endpointMenuId)) === owner))
    ? owner.id : undefined;
  return { channel: useRefreshChannel(), menuId, isCurrentGeneration };
}

/** Hold an eligible refusal's notice until its committed answer has invalidated the sidebar snapshot. */
export function useScreenRefusalPending(response: ApiResponse<unknown> | null, answer: object | null, endpointMenuId?: string, requestRoute?: string | null) {
  const { channel, menuId, isCurrentGeneration } = useScreenHierarchy(endpointMenuId, requestRoute);
  const [published, setPublished] = useState<object | null>(null);
  // The HTTP read adapter represents a missing resource as an error envelope.
  const refused = response?.outcome === 'forbidden'
    || (response?.outcome === 'error' && (response.message === 'http_404' || response.message === 'not_found'));
  const marker = menuId && answer && refused ? channel.refusalMarker(answer) : null;
  const pending = marker !== null && published !== marker;
  useLayoutEffect(() => {
    if (!pending || !menuId || !marker) return;
    let committed = true;
    const publish = () => {
      if (!committed || !isCurrentGeneration()) return false;
      // Release the notice after the sidebar subscriber has withheld its snapshot.
      channel.refuse(menuId, marker);
      setPublished(marker);
      return true;
    };
    // On visibility reactivation, the Provider's layout setup can follow the reader's.
    if (!publish()) queueMicrotask(publish);
    return () => { committed = false; };
  }, [channel, menuId, isCurrentGeneration, marker, pending]);
  return pending;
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
