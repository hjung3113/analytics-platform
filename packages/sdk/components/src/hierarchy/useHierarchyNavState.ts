import { useMemo } from 'react';
import { useHostPlatform, useScreenSessionGeneration } from '@ap/kernel/host';
import { HierarchyNavState } from './hierarchyState';

/** Mount above expanded/popover presentations to preserve their cache. Session changes replace it synchronously. */
export function useHierarchyNavState(menuId: string): HierarchyNavState {
  const { global } = useHostPlatform();
  const generation = useScreenSessionGeneration();
  const identity = JSON.stringify([menuId, generation, global.scopeId]);
  return useMemo(() => new HierarchyNavState(identity), [identity]);
}
