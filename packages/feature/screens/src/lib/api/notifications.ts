import {
  type ListNotificationsResponse,
  type NotificationDto,
  listNotificationsResponseSchema,
  notificationDtoSchema,
} from '@ap/feature-shared';

import type { QueryClient, QueryMeta } from '@tanstack/react-query';
import { refreshAdminForNotifications } from './admin-read-denial';
import { apiRequest } from './client';
import { apiPath } from './path';

export const notificationsQueryKey = ['notifications'] as const;

/** The `meta` key of the hook the feature client gives every query under `notificationsQueryKey` (#3407). */
const NOTIFICATION_READ_HOOK = 'onNotificationRead';
type NotificationReadHook = (items: NotificationDto[]) => void;

export interface FetchNotificationsOptions {
  unread?: boolean;
  limit?: number;
  cursor?: string;
  signal?: AbortSignal;
  /** The query function context's `meta`: pass it through so the client's notification-read hook sees this response. */
  meta?: QueryMeta | undefined;
}

export async function fetchNotifications(
  options: FetchNotificationsOptions = {},
): Promise<ListNotificationsResponse> {
  const params = new URLSearchParams();
  if (options.unread !== undefined) params.set('unread', String(options.unread));
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  if (options.cursor !== undefined) params.set('cursor', options.cursor);
  const query = params.size > 0 ? `?${params.toString()}` : '';
  const response = await apiRequest(
    'GET',
    `/notifications${query}`,
    listNotificationsResponseSchema,
    { ...(options.signal !== undefined ? { signal: options.signal } : {}) },
  );
  const onRead = options.meta?.[NOTIFICATION_READ_HOOK] as NotificationReadHook | undefined;
  if (onRead && !options.signal?.aborted) onRead(response.data.items);
  return response.data;
}

export async function markNotificationRead(id: string, signal?: AbortSignal): Promise<NotificationDto> {
  const response = await apiRequest('POST', apiPath`/notifications/${id}/read`, notificationDtoSchema, signal ? { signal } : {});
  return response.data;
}

export async function archiveNotification(id: string): Promise<NotificationDto> {
  const response = await apiRequest('POST', apiPath`/notifications/${id}/archive`, notificationDtoSchema);
  return response.data;
}

/**
 * Feeds every notification response read under `notificationsQueryKey` into the workspace-admin recheck (#3407), whichever screen
 * or badge issued it: the client's query defaults give those queries a `meta` hook, and `fetchNotifications` calls it once per
 * response (each page of an infinite list), unless its read was cancelled. Per response, not per cached result: a refetch whose
 * later page fails keeps the old pages in the cache, and the revocation on its first page would otherwise be lost. Registered once
 * per feature client. The `meta` of notification queries is reserved for this hook: a query that sets its own `meta` (even `{}`)
 * replaces the default and its responses skip the recheck, so a notification query passes the context's `meta` through and adds none.
 */
export function registerNotificationAdminRecheck(client: QueryClient): void {
  const onRead: NotificationReadHook = (items) => refreshAdminForNotifications(client, items);
  client.setQueryDefaults(notificationsQueryKey, { meta: { [NOTIFICATION_READ_HOOK]: onRead } });
}
