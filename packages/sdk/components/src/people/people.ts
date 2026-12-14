import { personLabel, type GroupMember, type PeopleSearch } from '@ap/contracts';
import { useAsyncSearch } from './useAsyncSearch';

/** Async people lookup injected by the host; the one definition lives in `@ap/contracts`. */
export type { PeopleSearch };
/** Same-name disambiguation rule; the one definition lives in `@ap/contracts`. */
export { personLabel };

export type PeopleSearchState = { status: 'idle' | 'loading' | 'error' | 'ready'; results: readonly GroupMember[]; retry: () => void };

/** Searches as the query changes; an older request is aborted so a slow answer never replaces a newer one. */
export function usePeopleSearch(search: PeopleSearch, query: string, { debounceMs = 0 } = {}): PeopleSearchState {
  return useAsyncSearch(search, query, { debounceMs });
}
