import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { useContentQuery } from '../../../lib/query/use-read';

import type { CoverageThresholds, CoverageThresholdsPatch } from '@ap/feature-shared';

import { apiClient, captureApiSession } from '../../../lib/api/client';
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
export const workspaceSettingsMutationKey = ['workspace-settings', 'update'] as const;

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
  return useContentQuery({
    queryKey: workspaceSettingsQueryKey,
    queryFn: ({ signal }) => fetchWorkspaceSettings(signal),
    behavior: withdrawOnRefusal<WorkspaceSettings>(),
    retry: false,
  });
}

export function useUpdateWorkspaceSettings() {
  const queryClient = useQueryClient();
  const isMutating = useIsMutating({ mutationKey: workspaceSettingsMutationKey }) > 0;
  const mutation = useMutation<
    WorkspaceSettings,
    Error,
    UpdateWorkspaceSettings,
    { isSessionCurrent: () => boolean }
  >({
    mutationKey: workspaceSettingsMutationKey,
    networkMode: 'always',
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
    onError: (_error, _variables, context) => {
      if (context && !context.isSessionCurrent()) return;
      void queryClient.invalidateQueries({ queryKey: workspaceSettingsQueryKey, exact: true });
    },
  });
  const mutateAsync: typeof mutation.mutateAsync = (variables, options) => {
    if (queryClient.isMutating({ mutationKey: workspaceSettingsMutationKey }) > 0) {
      return Promise.reject(new Error('Workspace settings save already in flight'));
    }
    return mutation.mutateAsync(variables, options);
  };
  return {
    ...mutation,
    mutateAsync,
    isPending: mutation.isPending || isMutating,
  };
}
