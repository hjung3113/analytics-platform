import { personFallbackLabel, type GroupMember, type PeopleSearch } from '@ap/contracts';
import { useAsyncSearch } from './useAsyncSearch';

/** Async people lookup injected by the host; the one definition lives in `@ap/contracts`. */
export type { PeopleSearch };

/**
 * Name with the affiliation that tells same-named people apart. When name and affiliation are both shared with
 * someone else in `among`, a non-UUID user id is the last resort.
 */
export function personLabel(member: GroupMember, among: readonly GroupMember[] = []): string {
  const name = personFallbackLabel({ id: member.userId, displayName: member.displayName });
  const affiliation = personFallbackLabel({ id: member.userId, displayName: member.affiliation, unavailableText: '' });
  const same = among.filter(other => other.userId !== member.userId
    && personFallbackLabel({ id: other.userId, displayName: other.displayName }) === name
    && personFallbackLabel({ id: other.userId, displayName: other.affiliation, unavailableText: '' }) === affiliation);
  const base = affiliation ? `${name} (${affiliation})` : name;
  const disambiguator = same.length > 0 ? personFallbackLabel({ displayName: member.userId, unavailableText: '' }) : '';
  return disambiguator ? `${base} · ${disambiguator}` : base;
}

export type PeopleSearchState = { status: 'idle' | 'loading' | 'error' | 'ready'; results: readonly GroupMember[]; retry: () => void };

/** Searches as the query changes; an older request is aborted so a slow answer never replaces a newer one. */
export function usePeopleSearch(search: PeopleSearch, query: string, { debounceMs = 0 } = {}): PeopleSearchState {
  return useAsyncSearch(search, query, { debounceMs });
}
