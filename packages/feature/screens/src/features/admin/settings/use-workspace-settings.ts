import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { CoverageThresholds, CoverageThresholdsPatch } from '@ap/feature-shared';

import { apiClient, captureApiSession } from '../../../lib/api/client';
import { ApiError, ApiParseError } from '../../../lib/api/types';
import { withdrawOnRefusal } from '../../../lib/query/refused-read';

export type PermissionSelfApproval = 'allowed' | 'forbidden';

export interface WorkspaceSettings {
  voc_cluster_suggestions_enabled: boolean;
  coverage_thresholds: CoverageThresholds;
  permission_self_approval: PermissionSelfApproval;
  survey_anonymity_threshold: number;
}

// The Coverage PATCH is a partial per-metric map where each metric carries one
// or both cutoffs; the server merges under the singleton lock and returns the
// full resolved settings.
export type UpdateWorkspaceSettings = Partial<Omit<WorkspaceSettings, 'coverage_thresholds'>> & {
  coverage_thresholds?: CoverageThresholdsPatch;
};

export const workspaceSettingsQueryKey = ['workspace-settings'] as const;

async function fetchWorkspaceSettings(signal?: AbortSignal): Promise<WorkspaceSettings> {
  const response = await apiClient<WorkspaceSettings>('GET', '/workspace/settings', {
    ...(signal !== undefined ? { signal } : {}),
  });
  return response.data;
}

async function patchWorkspaceSettings(body: UpdateWorkspaceSettings): Promise<WorkspaceSettings> {
  const response = await apiClient<WorkspaceSettings>('PATCH', '/workspace/settings', { body });
  return response.data;
}

export function useWorkspaceSettings() {
  return useQuery({
    queryKey: workspaceSettingsQueryKey,
    queryFn: ({ signal }) => fetchWorkspaceSettings(signal),
    behavior: withdrawOnRefusal<WorkspaceSettings>(),
    retry: false,
  });
}

function isUnknownWriteResult(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  if (error instanceof ApiParseError) return true;
  return error.status === 408 || error.status === 502 || error.status === 504;
}

export function useUpdateWorkspaceSettings() {
  const queryClient = useQueryClient();
  return useMutation<
    WorkspaceSettings,
    Error,
    UpdateWorkspaceSettings,
    { isSessionCurrent: () => boolean }
  >({
    mutationFn: patchWorkspaceSettings,
    onMutate: async () => {
      const isSessionCurrent = captureApiSession();
      await queryClient.cancelQueries({ queryKey: workspaceSettingsQueryKey, exact: true });
      return { isSessionCurrent };
    },
    onSuccess: async (_settings, _variables, context) => {
      if (context && !context.isSessionCurrent()) return;
      // The settings query alone owns the server snapshot: never write the PATCH
      // response into the cache. Cancel any in-flight read, discard cached
      // settings for this one key so no stale values stay on screen, and start a
      // fresh read under the current session.
      await queryClient.cancelQueries({ queryKey: workspaceSettingsQueryKey, exact: true });
      if (queryClient.getQueryData(workspaceSettingsQueryKey) !== undefined) {
        void queryClient.resetQueries({ queryKey: workspaceSettingsQueryKey, exact: true });
      } else {
        void queryClient.invalidateQueries({ queryKey: workspaceSettingsQueryKey, exact: true });
      }
      // FO ADR-0067 56-C: bands apply to every scope at once, so saving
      // invalidates the whole dashboard-summary family, not just one scope.
      void queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (error, _variables, context) => {
      if (context && !context.isSessionCurrent()) return;
      if (
        (error instanceof ApiError && error.code === 'validation.failed') ||
        isUnknownWriteResult(error)
      ) {
        void queryClient.invalidateQueries({ queryKey: workspaceSettingsQueryKey, exact: true });
      }
    },
  });
}
