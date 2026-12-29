import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { SavedViewListItem } from '@ap/contracts';
import { useQueryEngine } from '../platform/platform';
import { useHostPlatformSelector } from '../platform/subscriptions';
import { customGroupItemId } from './expand-custom-groups';
import { customGroupListQueryKey, customGroupListQueryOptions, noteCustomGroupWrite, type GroupListResult } from './custom-group-list-cache';

export type CustomGroupList = {
  status: 'loading' | 'ready' | 'error';
  hasLoaded: boolean;
  items: readonly SavedViewListItem[];
  remember(entry: SavedViewListItem): void;
  refresh(): void;
};
const EMPTY_ITEMS: readonly SavedViewListItem[] = [];

function upsertGroupEntry(items: readonly SavedViewListItem[], entry: SavedViewListItem): readonly SavedViewListItem[] {
  return [...items.filter(item => customGroupItemId(item) !== customGroupItemId(entry)), entry];
}

function mergeGroupEntry(previous: GroupListResult | undefined, entry: SavedViewListItem): GroupListResult {
  return {
    ok: true,
    items: upsertGroupEntry(previous?.ok ? previous.items : EMPTY_ITEMS, entry),
  };
}

/** Host observer of the same saved-group request awaited by menu expansion. */
export function useCustomGroupList(scopeId: string | null, enabled: boolean): CustomGroupList {
  const { savedViewStore: store, session, scope } = useHostPlatformSelector(({ savedViewStore, session, scope }) => ({ savedViewStore, session, scope }), 'shallow');
  const { client, gen } = useQueryEngine();
  const userId = session.user.id;
  const requested = enabled && !!store && !!scopeId;
  // The screen's endpoint cannot join the shared read until its Scope gate opens.
  // A list for a different draft Scope can still load independently.
  const active = requested && !(scope.status === 'validating' && scope.scopeId === scopeId);
  const query = useQuery({
    ...customGroupListQueryOptions(client, gen, store, userId),
    enabled: active,
  }, client);
  const identity = useMemo(() => ({ gen, scopeId, store, session, active, live: false }), [gen, scopeId, store, session, active]);
  const [observed, setObserved] = useState({ identity, previous: query.data });
  if (observed.identity !== identity) setObserved({ identity, previous: query.data });
  const [shown, setShown] = useState<{ identity: typeof identity; items: readonly SavedViewListItem[]; hasLoaded: boolean }>({ identity, items: EMPTY_ITEMS, hasLoaded: false });
  const { refetch } = query;
  useEffect(() => {
    identity.live = true;
    // A Scope transition observes the user-wide key again, sharing any read already in flight.
    if (active) void refetch({ cancelRefetch: false });
    return () => { identity.live = false; };
  }, [identity, active, refetch]);
  const remember = useCallback((entry: SavedViewListItem) => {
    if (!identity.live || !active) return;
    noteCustomGroupWrite(client);
    setShown(prev => ({
      identity,
      items: upsertGroupEntry(prev.identity === identity ? prev.items : EMPTY_ITEMS, entry),
      hasLoaded: prev.identity === identity && prev.hasLoaded,
    }));
    const queryKey = customGroupListQueryKey(gen, userId);
    const current = client.getQueryData<GroupListResult>(queryKey);
    if (current?.ok && observed.previous !== current) {
      client.setQueryData<GroupListResult>(queryKey, previous => mergeGroupEntry(previous, entry));
      return;
    }
    void refetch({ cancelRefetch: false });
  }, [identity, active, client, gen, userId, observed.previous, refetch]);
  const refresh = useCallback(() => {
    if (!identity.live || !active) return;
    noteCustomGroupWrite(client);
    void refetch({ cancelRefetch: false });
  }, [identity, active, client, refetch]);
  const shownItems = shown.identity === identity ? shown.items : EMPTY_ITEMS;
  const shownLoaded = shown.identity === identity && shown.hasLoaded;
  let status: CustomGroupList['status'] = 'ready';
  let items = EMPTY_ITEMS;
  if (requested) {
    if (!active || observed.identity !== identity || !query.data || (observed.previous !== undefined && observed.previous === query.data)) {
      status = 'loading';
      items = shownItems;
    } else if (!query.data.ok) {
      status = 'error';
      items = shownItems;
    } else {
      items = query.data.items;
    }
  }
  const hasLoaded = (requested && status === 'ready') || shownLoaded;
  const nextShown = status === 'ready' ? items : shownItems;
  if (shown.identity !== identity || shown.items !== nextShown || shown.hasLoaded !== hasLoaded) {
    setShown({ identity, items: nextShown, hasLoaded });
  }
  return useMemo(() => ({ status, hasLoaded, items, remember, refresh }), [status, hasLoaded, items, remember, refresh]);
}
