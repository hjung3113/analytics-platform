import type { QueryClient } from '@tanstack/react-query';
import { useCheckQuery } from '../../../lib/query/use-read';

import { resolveActors } from '../../../lib/api/actors';
import { fetchEveryAnalyticsAreaPage } from '../../../lib/api/analytics-areas-all';
import { fetchManagedSystems } from '../../../lib/api/registry-reads';

export const AA_KEY = ['analytics-areas'] as const;

export function useManagedSystemsList(includeArchived: boolean) {
  return useCheckQuery({
    queryKey: ['managed-systems', { includeArchived }] as const,
    queryFn: ({ signal }) => fetchManagedSystems({ includeArchived, signal }),
    retry: false,
  });
}

export function useAnalyticsAreasList(
  managedSystemId: string | undefined,
  includeArchived: boolean,
) {
  return useCheckQuery({
    queryKey: [...AA_KEY, { managedSystemId, includeArchived }] as const,
    queryFn: ({ signal }) =>
      fetchEveryAnalyticsAreaPage({
        ...(managedSystemId ? { managedSystemId } : {}),
        includeArchived,
        signal,
      }),
    retry: false,
  });
}

export function useAnalyticsAreaTeams(teamIds: string[]) {
  return useCheckQuery({
    queryKey: ['actors-resolve', 'aa-teams', teamIds] as const,
    queryFn: ({ signal }) => resolveActors({ teamIds }, signal),
    enabled: teamIds.length > 0,
    retry: false,
  });
}

export async function invalidateAnalyticsAreas(qc: QueryClient): Promise<void> {
  await qc.invalidateQueries({ queryKey: AA_KEY });
}
