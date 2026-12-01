import {
  type ListNotificationsResponse,
  type NotificationDto,
  listNotificationsResponseSchema,
  notificationDtoSchema,
} from '@ap/feature-shared';

import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { refreshAdminForNotifications } from './admin-read-denial';
import { apiRequest } from './client';
import { apiPath } from './path';

export const notificationsQueryKey = ['notifications'] as const;

export interface FetchNotificationsOptions {
  unread?: boolean;
  limit?: number;
  cursor?: string;
  signal?: AbortSignal;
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
  return response.data;
}

export async function markNotificationRead(id: string): Promise<NotificationDto> {
  const response = await apiRequest('POST', apiPath`/notifications/${id}/read`, notificationDtoSchema);
  return response.data;
}

export async function archiveNotification(id: string): Promise<NotificationDto> {
  const response = await apiRequest('POST', apiPath`/notifications/${id}/archive`, notificationDtoSchema);
  return response.data;
}

type CachedNotifications = ListNotificationsResponse | InfiniteData<ListNotificationsResponse>;

function cachedNotificationItems(data: CachedNotifications): NotificationDto[] {
  return 'pages' in data ? data.pages.flatMap((page) => page.items) : data.items;
}

/**
 * Feeds every fetched read under `notificationsQueryKey` into the workspace-admin recheck (#3407), whichever screen or
 * badge issued it, so the «permission changed» signal does not depend on which panel read. Cache writes (`manual`) are
 * not reads and are skipped; a cancelled read never reaches `success`. Registered once per feature client.
 */
export function registerNotificationAdminRecheck(client: QueryClient): () => void {
  return client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return;
    if (event.query.queryKey[0] !== notificationsQueryKey[0]) return;
    const data = event.action.data as CachedNotifications | undefined;
    if (data !== undefined) refreshAdminForNotifications(client, cachedNotificationItems(data));
  });
}
