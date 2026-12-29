import { useCallback, useContext, useInsertionEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { onlineManager } from '@tanstack/react-query';
import type { ApiResponse } from '@ap/contracts';
import type { MenuEntry, Registry } from '../registry/registry';
import { AppContext, IsolatedReadContext, LentPanelPlatformContext } from './contexts';
import { useHostPlatform, useScopeValidationId } from './hooks';
import { useHostPlatformSelector } from './subscriptions';

export type HierarchyRefresh =
  | { reason: 'tab-return' }
  | { reason: 'reconnect' }
  | { reason: 'screen-refresh' | 'screen-refusal'; menuId: string };

export function createHierarchyRefresh() {
  const listeners = new Set<(event: HierarchyRefresh) => void>();
  const publish = (event: HierarchyRefresh) => listeners.forEach(listener => listener(event));
  return {
    subscribe(listener: (event: HierarchyRefresh) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish,
    accept(response: ApiResponse<unknown>, menuId: string | undefined): boolean {
      if (!menuId || !isHierarchyRefusal(response)) return false;
      const event = { reason: 'screen-refusal', menuId } as const;
      let told = false;
      for (const listener of listeners) {
        try {
          listener(event);
          told = true;
        } catch {
          // A sidebar subscriber cannot turn an accepted read into a transport failure.
        }
      }
      return told;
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

function isHierarchyRefusal(response: ApiResponse<unknown>): boolean {
  return response.outcome === 'forbidden'
    || (response.outcome === 'error' && (response.message === 'http_404' || response.message === 'not_found'));
}

/** Capture the read's hierarchy at dispatch. The sidebar admits its own listeners. */
export function useRefusalTarget(menuId: string | undefined) {
  const app = useContext(AppContext);
  const lent = useContext(LentPanelPlatformContext);
  const isolated = useContext(IsolatedReadContext);
  if (!app) throw new Error('Hierarchy refresh outside PlatformProvider');
  const { registry, isCurrentGeneration } = app.pub;
  const owner = menuId && !lent && !isolated && registry.has(menuId)
    ? hierarchyOwner(registry, registry.menuById(menuId))
    : undefined;
  return {
    menuId: owner?.id,
    isCurrentGeneration,
    channel: app.internal.hierarchyRefresh,
  };
}

/** A direct read can keep its result across Scope changes. Its refusal signal still belongs to the dispatched Scope. */
export function useRefusalScope() {
  const scopeId = useHostPlatformSelector(({ global }) => global.scopeId);
  const validationId = useScopeValidationId();
  const scope = useMemo(() => ({ scopeId, validationId }), [scopeId, validationId]);
  const committed = useRef(scope);
  useInsertionEffect(() => { committed.current = scope; }, [scope]);
  return () => committed.current === scope;
}

function useScreenHierarchy() {
  const { route, registry, canOpen, isCurrentGeneration } = useHostPlatform();
  const lent = useContext(LentPanelPlatformContext);
  const isolated = useContext(IsolatedReadContext);
  const menu = route?.menu;
  const owner = menu && !lent && !isolated && canOpen(menu.id) ? hierarchyOwner(registry, menu) : undefined;
  return { channel: useRefreshChannel(), menuId: owner && canOpen(owner.id) ? owner.id : undefined, isCurrentGeneration };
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
