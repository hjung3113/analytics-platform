import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { useHostPlatformSelector } from '@ap/kernel/host';
import type { GlobalContext, Pair } from '@ap/contracts';
import type { PageFilterSummaryItem } from './PageFilterBar';
import { QueryBarStatusProvider } from './QueryBarStatus';
import { paneRouteKey } from './paneRouteKey';
import { PaneSelectionDragProvider } from '../chart/NextAnalysisBridge';

export type QueryBarExtension = {
  /** Pure arbitrary-candidate formatter; never captures current draft values. */
  historyPageSummary?: (global: GlobalContext, page: readonly Pair[]) => readonly PageFilterSummaryItem[];
  /** Query-history rows lead with the menu's declared drill steps (`menu.drill`, each level's `valueLabel`), before `historyPageSummary`. Default off. */
  historyDrill?: boolean;
  /** Omitted: the page adds no current summary (e.g. only query-history rows describe page values). */
  pageSummary?: readonly PageFilterSummaryItem[];
  /** Applied labels are separate: a draft label must never describe a result. */
  appliedPageSummary?: readonly PageFilterSummaryItem[];
  issues?: readonly { key: string; label: string; reason: string }[];
  /** The page applies from its own open surface (the page-condition layer): the bar's Apply stays in place but disabled, with this hint. */
  applyHint?: string;
};
export const QueryBarExtensionContext = createContext<QueryBarExtension | undefined>(undefined);
function createExtensions() {
  const entries = new Map<string, QueryBarExtension>();
  const listeners = new Set<() => void>();
  return {
    read: (key: string) => entries.get(key),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    put: (key: string, value: QueryBarExtension | undefined) => {
      if (value === undefined) entries.delete(key); else entries.set(key, value);
      listeners.forEach(listener => listener());
    },
  };
}
const PaneExtensions = createContext<ReturnType<typeof createExtensions> | null>(null);
/** One board sheet/session owns metadata shared by its separate body and bar providers. */
export function QueryBarExtensionsProvider({ children }: { children: ReactNode }) {
  const session = useHostPlatformSelector(platform => platform.session);
  const store = useMemo(createExtensions, [session]);
  return <PaneExtensions.Provider value={store}><QueryBarStatusProvider><PaneSelectionDragProvider>
    {children}
  </PaneSelectionDragProvider></QueryBarStatusProvider></PaneExtensions.Provider>;
}
export function usePublishQueryBarExtension(value: QueryBarExtension | undefined): void {
  const store = useContext(PaneExtensions);
  const { paneId, route } = useHostPlatformSelector(({ paneId, route }) => ({ paneId, route }), 'shallow');
  const key = paneRouteKey(paneId, route);
  const serialized = JSON.stringify(value);
  const formatter = value?.historyPageSummary;
  // A value snapshot avoids publishing a new object for unrelated query completion renders.
  const snapshot: QueryBarExtension | undefined = useMemo(() => serialized === undefined ? undefined : { ...JSON.parse(serialized) as QueryBarExtension, historyPageSummary: formatter }, [serialized, formatter]);
  useEffect(() => {
    if (!store || !paneId) return;
    store.put(key, snapshot);
    return () => store.put(key, undefined);
  }, [store, paneId, key, snapshot]);
}
const noop = () => () => {};
export function useQueryBarExtension(): QueryBarExtension | undefined {
  const local = useContext(QueryBarExtensionContext);
  const store = useContext(PaneExtensions);
  const { paneId, route } = useHostPlatformSelector(({ paneId, route }) => ({ paneId, route }), 'shallow');
  const key = paneRouteKey(paneId, route);
  const shared = useSyncExternalStore(store?.subscribe ?? noop, () => store?.read(key), () => undefined);
  return local ?? shared;
}
