import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import type { HierarchySource } from '@ap/contracts';
import { useHierarchyNavState } from '@ap/components';
import { useEndpointRefreshEpoch, useI18n, type MenuEntry, type PlatformMenuEntry } from '@ap/kernel';
import { hierarchyOwner, hierarchyReadOnline, useHierarchyRefreshSubscription, useHostPlatformSelector, useScreenSessionGeneration } from '@ap/kernel/host';
import { cn } from '@ap/ui';
import { ShellBoundary } from './ShellBoundary';

const HierarchyNav = lazy(() => import('./SidebarHierarchyNav'));

export const SIDEBAR_GROUP_TITLE = 'mx-2 mb-1 t-nav-group text-text-muted';

/** Called only with a visible declaring menu. Refuse access before mounting its Source component. */
export function SidebarHierarchy({ menu }: { menu: MenuEntry }) {
  const admitted = useHostPlatformSelector(platform => platform.canOpen(menu.id));
  const generation = useScreenSessionGeneration();
  if (!menu.navTree || !admitted) return null;
  const Source = menu.navTree.Source;
  const declaration = menu.navTree;
  // Menu code: a throwing Source shows a retry line in this menu's section only, never breaking the sidebar or the screen (#1876).
  return <ShellBoundary><Source key={JSON.stringify([menu.id, generation])}>{source => <HierarchySection menu={menu} declaration={declaration} source={source} />}</Source></ShellBoundary>;
}

function HierarchySection({ menu, declaration, source }: { menu: MenuEntry; declaration: NonNullable<PlatformMenuEntry['navTree']>; source: HierarchySource }) {
  const currentNodeId = useHostPlatformSelector(({ route, pageParam, registry }) =>
    route && hierarchyOwner(registry, route.menu) === menu
      ? declaration.currentNodeId?.({ menuId: route.menu.id, params: route.params, page: pageParam }) ?? null
      : null);
  const { tx } = useI18n();
  const state = useHierarchyNavState(menu.id, { canRead: hierarchyReadOnline });
  const subscribe = useHierarchyRefreshSubscription();
  useLayoutEffect(() => subscribe(event => {
    if ('menuId' in event && event.menuId !== menu.id) return;
    state.refresh(event.reason === 'tab-return' ? 'tab-return' : event.reason === 'screen-refusal' ? 'refusal' : 'retain');
  }), [subscribe, state, menu.id]);
  const epoch = useEndpointRefreshEpoch(declaration.refreshOn ?? []);
  const watched = useRef({ state, epoch });
  useLayoutEffect(() => {
    if (watched.current.state === state && watched.current.epoch !== epoch) state.refresh('retain');
    watched.current = { state, epoch };
  }, [state, epoch]);
  const label = tx(declaration.label);
  const EmptySearchAction = declaration.EmptySearchAction;
  // A stale nav chunk shows a retry inside the section, keeping its title (#1876).
  return <div role="group" aria-label={label}><p className={cn(SIDEBAR_GROUP_TITLE, 'mt-3.5')}>{label}</p>
    <ShellBoundary><Suspense fallback={<div className="h-8" aria-busy="true" />}><HierarchyNav menuId={menu.id} label={label} source={source} state={state} mode={declaration.mode} levelIcon={declaration.levelIcon} currentNodeId={currentNodeId} emptySearchAction={EmptySearchAction ? <EmptySearchAction /> : undefined} /></Suspense></ShellBoundary>
  </div>;
}
