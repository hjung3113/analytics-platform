import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { type ScopeState } from '@ap/kernel';
import { useHostPlatformSelector, useReadLiveScreenScope, type HostPlatform } from '@ap/kernel/host';

export type LiveScopeReader = () => Pick<HostPlatform, 'route' | 'scope'>;
export type CopySource = { url: string; isCurrentGeneration: HostPlatform['isCurrentGeneration']; readLiveScope?: LiveScopeReader };
export type RegisterCopySource = (paneId: string, source: CopySource) => () => void;
export type CopySources = {
  register: RegisterCopySource;
  get: (paneId: string) => CopySource | undefined;
  subscribe: (listener: () => void) => () => void;
  version: () => number;
};

/** Reuse the Kernel's verdict for a mounted screen, or the adapter's current verdict for a recent visit. */
export function scopeAllowsCopy(requiresScope: boolean, status: ScopeState['status']): boolean {
  return status === 'valid' || (status === 'none' && !requiresScope);
}

export function screenCopySource({ route, url, appliedUrl, screenMode, scope, scopeGeneration, global, session, isCurrentGeneration, canOpen, contractError }: HostPlatform): CopySource | null {
  if (!route || contractError || !canOpen(route.menu.id) || scopeGeneration !== isCurrentGeneration || scope.validatedFor !== session || scope.scopeId !== global.scopeId
    || !scopeAllowsCopy(route.menu.requiresScope, scope.status)) return null;
  return { url: screenMode === 'pane' ? url : appliedUrl, isCurrentGeneration: scopeGeneration };
}

/** A mounted screen's decision can only authorize the same address in the same session generation. */
export function matchesCopySource(decision: CopySource | null | undefined, expected: CopySource): boolean {
  return decision?.isCurrentGeneration === expected.isCurrentGeneration && decision.url === expected.url && expected.isCurrentGeneration();
}

/** Event-time source admission: verifies the cached identity and reads the source screen's live Scope ahead of React commit. */
export function liveScopeAllowsCopy(
  decision: CopySource | null | undefined,
  expected: CopySource & { canOpen: (menuId: string) => boolean; scopeId: string | null },
): boolean {
  if (!matchesCopySource(decision, expected) || !decision?.readLiveScope) return false;
  try {
    const { route, scope } = decision.readLiveScope();
    if (!route || !expected.canOpen(route.menu.id) || scope.scopeId !== expected.scopeId) return false;
    return scopeAllowsCopy(route.menu.requiresScope, scope.status);
  } catch {
    return false;
  }
}

const sameDecision = (a: CopySource | null, b: CopySource | null) =>
  a === b || (a !== null && b !== null && a.url === b.url && a.isCurrentGeneration === b.isCurrentGeneration);

/** Per-host store holding each mounted pane's verified copy-source decision, shared by the board and live tabs. */
export function createCopySources(): CopySources {
  const sources = new Map<string, CopySource>();
  const listeners = new Set<() => void>();
  let version = 0;
  const notify = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  return {
    register(paneId, source) {
      sources.set(paneId, source);
      notify();
      return () => {
        if (sources.get(paneId) === source) {
          sources.delete(paneId);
          notify();
        }
      };
    },
    get: paneId => sources.get(paneId),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    version: () => version,
  };
}

/** React hook owning a `CopySources` store and re-rendering the caller when any pane's decision changes. */
export function useCopySources(): CopySources {
  const [store] = useState(createCopySources);
  useSyncExternalStore(store.subscribe, store.version, store.version);
  return store;
}

/** Reports the mounted screen's copy-source decision to its host (`register`), even while its menu body is suspended. */
export function CopySourceReporter({ paneId, register }: { paneId: string; register: RegisterCopySource }) {
  const decision = useHostPlatformSelector(screenCopySource, sameDecision);
  const readLiveScope = useReadLiveScreenScope();
  const url = decision?.url;
  const isCurrentGeneration = decision?.isCurrentGeneration;
  useLayoutEffect(() => {
    if (url !== undefined && isCurrentGeneration !== undefined) return register(paneId, { url, isCurrentGeneration, readLiveScope });
  }, [paneId, register, url, isCurrentGeneration, readLiveScope]);
  return null;
}
