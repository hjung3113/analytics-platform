import {
  type RecoveryHistoryQuery,
  type RecoveryListQuery,
  type RecoveryPresentationPatch,
  recoveryDetailSchema,
  recoveryHistoryQuerySchema,
  recoveryHistorySchema,
  recoveryListQuerySchema,
  recoveryListSchema,
  recoveryPresentationPatchSchema,
} from '@ap/feature-shared';
import { apiRequest } from './client';
import { apiPath, assertRequestedId, segment } from './path';

function serialize(query: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined) params.set(key, String(value));
  return params.toString();
}
export async function fetchRecoveryItems(query: RecoveryListQuery, signal?: AbortSignal) {
  return (
    await apiRequest(
      'GET',
      `/dashboard/recovery-items?${serialize(recoveryListQuerySchema.parse(query))}`,
      recoveryListSchema,
      { ...(signal ? { signal } : {}) },
    )
  ).data;
}
export async function fetchRecoveryDetail(id: string, signal?: AbortSignal) {
  return (
    await apiRequest(
      'GET',
      apiPath`/dashboard/recovery-items/${segment(id)}`,
      (input) => {
        const detail = recoveryDetailSchema.parse(input);
        assertRequestedId(detail.recovery_item_id, id, 'recovery_item_id');
        return detail;
      },
      { ...(signal ? { signal } : {}) },
    )
  ).data;
}
export async function fetchRecoveryHistory(query: RecoveryHistoryQuery, signal?: AbortSignal) {
  return (
    await apiRequest(
      'GET',
      `/dashboard/recovery-history?${serialize(recoveryHistoryQuerySchema.parse(query))}`,
      recoveryHistorySchema,
      { ...(signal ? { signal } : {}) },
    )
  ).data;
}
export async function patchRecoveryPresentation(
  id: string,
  body: RecoveryPresentationPatch,
  signal?: AbortSignal,
) {
  return (
    await apiRequest(
      'PATCH',
      apiPath`/dashboard/recovery-items/${segment(id)}/presentation`,
      recoveryDetailSchema,
      { body: recoveryPresentationPatchSchema.parse(body), ...(signal ? { signal } : {}) },
    )
  ).data;
}
