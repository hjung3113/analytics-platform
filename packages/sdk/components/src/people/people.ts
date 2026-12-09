import { useEffect, useState } from 'react';
import type { GroupMember, PeopleSearch } from '@ap/contracts';

/** Async people lookup injected by the host; the one definition lives in `@ap/contracts`. */
export type { PeopleSearch };

/**
 * Name with the affiliation that tells same-named people apart. When name and affiliation are both shared with
 * someone else in `among`, the user id is the last resort.
 */
export function personLabel(member: GroupMember, among: readonly GroupMember[] = []): string {
  const same = among.filter(other => other.userId !== member.userId && other.displayName === member.displayName && other.affiliation === member.affiliation);
  const base = member.affiliation ? `${member.displayName} (${member.affiliation})` : member.displayName;
  return same.length > 0 ? `${base} · ${member.userId}` : base;
}

export type PeopleSearchState = { status: 'idle' | 'loading' | 'error' | 'ready'; results: readonly GroupMember[]; retry: () => void };

/** Searches as the query changes; an older request is aborted so a slow answer never replaces a newer one. */
export function usePeopleSearch(search: PeopleSearch, query: string, { debounceMs = 0 } = {}): PeopleSearchState {
  const [state, setState] = useState<{ status: PeopleSearchState['status']; results: readonly GroupMember[] }>({ status: 'idle', results: [] });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === '') { setState({ status: 'idle', results: [] }); return; }
    const controller = new AbortController();
    setState(prev => ({ status: 'loading', results: prev.results }));
    const request = async () => {
      try {
        const results = await search(trimmed, controller.signal);
        if (!controller.signal.aborted) setState({ status: 'ready', results });
      } catch {
        if (!controller.signal.aborted) setState({ status: 'error', results: [] });
      }
    };
    const timer = debounceMs > 0 ? setTimeout(() => { void request(); }, debounceMs) : undefined;
    if (timer === undefined) void request();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [search, query, attempt, debounceMs]);
  return { ...state, retry: () => setAttempt(n => n + 1) };
}
