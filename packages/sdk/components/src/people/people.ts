import { shortId, type GroupMember, type PeopleSearch } from '@ap/contracts';
import { readablePersonText } from './readablePersonText';
import { useAsyncSearch } from './useAsyncSearch';

/** Async people lookup injected by the host; the one definition lives in `@ap/contracts`. */
export type { PeopleSearch };

function personBaseLabel(member: GroupMember): string {
  const name = readablePersonText(member.displayName, member.userId) || '—';
  const affiliation = readablePersonText(member.affiliation, member.userId);
  return (affiliation ? `${name} (${affiliation})` : name).replace(/\s+/gu, ' ');
}

/** Name and affiliation, with a short id and ordinal when needed to distinguish people in a list. */
export function personLabel(member: GroupMember, among: readonly GroupMember[] = []): string {
  if (!among.length) return personBaseLabel(member);
  return personLabels([member, ...among]).get(member.userId)!;
}

export function personLabels(members: readonly GroupMember[]): ReadonlyMap<string, string> {
  const people = new Map<string, { base: string; hint: string }>();
  const baseCounts = new Map<string, number>();
  for (const member of members) {
    if (people.has(member.userId)) continue;
    const base = personBaseLabel(member);
    people.set(member.userId, { base, hint: personIdHint(member) });
    baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
  }

  const labels = new Map<string, string>();
  const preferred = new Map<string, string>();
  const occupied = new Set(baseCounts.keys());
  for (const [id, { base, hint }] of people) {
    const label = hint && baseCounts.get(base)! > 1 ? `${base} · ${hint}` : base;
    preferred.set(id, label);
    occupied.add(label);
    if (baseCounts.get(base) === 1) labels.set(id, label);
  }

  const assigned = new Set(labels.values());
  const nextOrdinals = new Map<string, number>();
  // Assign by ID so selection order cannot change an ordinal within the same list.
  for (const id of [...preferred.keys()].sort()) {
    if (labels.has(id)) continue;
    const label = preferred.get(id)!;
    const isOtherBase = label !== people.get(id)!.base && baseCounts.has(label);
    if (!isOtherBase && !assigned.has(label)) {
      labels.set(id, label);
      assigned.add(label);
      continue;
    }
    let ordinal = nextOrdinals.get(label) ?? 2;
    while (occupied.has(`${label} (${ordinal})`)) ordinal++;
    const numbered = `${label} (${ordinal})`;
    nextOrdinals.set(label, ordinal + 1);
    occupied.add(numbered);
    labels.set(id, numbered);
  }
  return labels;
}

function personIdHint(member: GroupMember): string {
  const key = member.userId.trim();
  const prefix = shortId(key, { style: 'prefix' });
  return prefix === key ? '' : prefix;
}

export type PeopleSearchState = { status: 'idle' | 'loading' | 'error' | 'ready'; results: readonly GroupMember[]; retry: () => void };

/** Searches as the query changes; an older request is aborted so a slow answer never replaces a newer one. */
export function usePeopleSearch(search: PeopleSearch, query: string, { debounceMs = 0 } = {}): PeopleSearchState {
  return useAsyncSearch(search, query, { debounceMs });
}
