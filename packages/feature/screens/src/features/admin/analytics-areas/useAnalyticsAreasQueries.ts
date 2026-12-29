import { type QueryClient, useQuery } from '@tanstack/react-query';

import { resolveActors } from '../../../lib/api/actors';
import { fetchEveryAnalyticsAreaPage } from '../../../lib/api/analytics-areas-all';
import { withdrawOnRefusal } from '../../../lib/query/refused-read';
import { fetchManagedSystems } from '../../../lib/api/registry-reads';

export const AA_KEY = ['analytics-areas'] as const;

export function useManagedSystemsList(includeArchived: boolean) {
  return useQuery({
    queryKey: ['managed-systems', { includeArchived }] as const,
    queryFn: ({ signal }) => fetchManagedSystems({ includeArchived, signal }),
    behavior: withdrawOnRefusal<Awaited<ReturnType<typeof fetchManagedSystems>>>(),
    retry: false,
  });
}

export function useAnalyticsAreasList(
  managedSystemId: string | undefined,
  includeArchived: boolean,
) {
  return useQuery({
    queryKey: [...AA_KEY, { managedSystemId, includeArchived }] as const,
    queryFn: ({ signal }) =>
      fetchEveryAnalyticsAreaPage({
        ...(managedSystemId ? { managedSystemId } : {}),
        includeArchived,
        signal,
      }),
    behavior: withdrawOnRefusal<Awaited<ReturnType<typeof fetchEveryAnalyticsAreaPage>>>(),
    retry: false,
  });
}

export function useAnalyticsAreaTeams(teamIds: string[]) {
  return useQuery({
    queryKey: ['actors-resolve', 'aa-teams', teamIds] as const,
    queryFn: ({ signal }) => resolveActors({ teamIds }, signal),
    enabled: teamIds.length > 0,
    retry: false,
  });
}

export async function invalidateAnalyticsAreas(qc: QueryClient): Promise<void> {
  await qc.invalidateQueries({ queryKey: AA_KEY });
}
