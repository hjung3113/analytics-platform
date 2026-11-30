import {
  type ListNotificationsResponse,
  type NotificationDto,
  listNotificationsResponseSchema,
  notificationDtoSchema,
} from '@ap/feature-shared';

import type { QueryClient } from '@tanstack/react-query';
import { refreshAdminForNotifications } from './admin-read-denial';
import { apiRequest } from './client';
import { apiPath } from './path';

export const notificationsQueryKey = ['notifications'] as const;

export interface FetchNotificationsOptions {
  unread?: boolean;
  limit?: number;
  cursor?: string;
  signal?: AbortSignal;
  client?: QueryClient;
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
  if (options.client && !options.signal?.aborted) refreshAdminForNotifications(options.client, response.data.items);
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

export async function fetchUnreadNotificationCount({ signal, client }: Pick<FetchNotificationsOptions, 'signal' | 'client'> = {}): Promise<number> {
  const response = await fetchNotifications({
    unread: true,
    limit: 1,
    ...(signal !== undefined ? { signal } : {}),
    ...(client !== undefined ? { client } : {}),
  });
  return response.unread_count;
}
