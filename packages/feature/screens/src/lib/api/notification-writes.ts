import { type NotificationDto, notificationDtoSchema } from '@ap/feature-shared';

import { apiRequest } from './client';
import { apiPath } from './path';

export async function markNotificationRead(id: string, signal?: AbortSignal): Promise<NotificationDto> {
  const response = await apiRequest('POST', apiPath`/notifications/${id}/read`, notificationDtoSchema, signal ? { signal } : {});
  return response.data;
}

export async function archiveNotification(id: string): Promise<NotificationDto> {
  const response = await apiRequest('POST', apiPath`/notifications/${id}/archive`, notificationDtoSchema);
  return response.data;
}
