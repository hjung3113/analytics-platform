import type { QueryClient, QueryKey } from '@tanstack/react-query';

import { isPermissionDenied } from './types';

/**
 * Runs a list read whose cache other screens share as a plain array. A permission denial empties the cached rows
 * before the error reaches the query: TanStack Query keeps `data` on error, so without this the rows read while the
 * caller still had access would stay on screen, and a later ordinary failure would keep them too. Only the next
 * successful read fills the cache again.
 */
export async function readEmptyingOnDenial<T>(
  client: QueryClient,
  queryKey: QueryKey,
  empty: T,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    
    if (isPermissionDenied(error)) client.setQueryData<T>(queryKey, empty);
    throw error;
  }
}
