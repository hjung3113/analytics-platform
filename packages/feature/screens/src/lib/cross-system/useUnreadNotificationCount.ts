import { queryOptions } from '@tanstack/react-query';
import { useCheckQuery } from '../query/use-read';

import { fetchNotifications, notificationsQueryKey } from '../api/notifications';
import { shouldRefetchOnFocus } from '../query/query-client';

/** The badge reads the one-item response through the client's notification-read hook (#3407); observers select the count. */
export const unreadNotificationCountQueryOptions = queryOptions({
  queryKey: [...notificationsQueryKey, 'unread-count'] as const,
  queryFn: ({ signal, meta }) => fetchNotifications({ unread: true, limit: 1, signal, meta }),
  select: (response) => response.unread_count,
});

export function useUnreadNotificationCount(options: { enabled?: boolean } = {}) {
  const query = useCheckQuery({
    ...unreadNotificationCountQueryOptions,
    refetchInterval: 60_000,
    retry: false,
    // The actor's own unread rows, independent of any withdrawable permission, read on every page: a tab return reads it
    // again only after 30 seconds; the 60-second poll is unchanged (#2819).
    refetchOnWindowFocus: shouldRefetchOnFocus,
    enabled: options.enabled ?? true,
  });

  return { ...query, data: query.isError ? undefined : query.data };
}

export function formatUnreadBadge(unreadCount: number): string {
  return unreadCount > 99 ? '99+' : String(unreadCount);
}
