// useMe — shared react-query wrapper for /me and the authenticated route guards.
// Uses the same session read and five-minute cache as bridge-mounted consumers.

import { ME_QUERY_KEY, meBridgeQueryOptions, type MeResponse } from '../api/me';
import { useContentQuery } from '../query/use-read';
import type { QueryClient, UseQueryResult } from '@tanstack/react-query';

export type { MeResponse };

export { ME_QUERY_KEY };

export const meQueryOptions = meBridgeQueryOptions;

export function ensureMe(queryClient: QueryClient): Promise<MeResponse> {
  return queryClient.ensureQueryData({ ...meQueryOptions(), revalidateIfStale: true });
}

export function useMe(): UseQueryResult<MeResponse> {
  return useContentQuery<MeResponse>(meQueryOptions());
}
