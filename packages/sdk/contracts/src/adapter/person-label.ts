import type { GroupMember } from '../links/saved-view.js';
import { isUuid } from './uuid-shape.js';

const PERSON_NAME_UNAVAILABLE = '이름 확인 불가';
const PERSON_NAME_PENDING = '…';
const LABEL_SEPARATOR = ' · ';

function labelComparisonKey(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 * Ensures no two choices in one list share the same comparison key (NFC, collapsed whitespace, trimmed)
 * while leaving each choice's shown base text unchanged.
 *
 * Duplicate IDs are deduplicated first (the last entry for an ID wins). Callers must supply non-empty
 * IDs containing no whitespace and no `·` (U+00B7). In each round over the whole list, every choice in an
 * equal group that does not already carry its ID gets ` · <id>` appended at most once; the loop repeats
 * until no two keys match, bounded at `n` rounds.
 */
export function disambiguateLabels(
  entries: readonly { readonly id: string; readonly text: string }[],
): Map<string, string> {
  const unique = new Map<string, string>();
  for (const entry of entries) {
    unique.set(entry.id, entry.text);
  }
  const items = Array.from(unique, ([id, text]) => ({
    id,
    text,
    key: labelComparisonKey(text),
    extended: false,
  }));

  const maxRounds = items.length;
  for (let round = 0; round < maxRounds; round += 1) {
    const counts = new Map<string, number>();
    for (const item of items) {
      counts.set(item.key, (counts.get(item.key) ?? 0) + 1);
    }

    let changed = false;
    for (const item of items) {
      if (item.extended || (counts.get(item.key) ?? 0) <= 1) continue;
      item.text = `${item.text}${LABEL_SEPARATOR}${item.id}`;
      item.key = labelComparisonKey(item.text);
      item.extended = true;
      changed = true;
    }
    if (!changed) break;
  }

  const labels = new Map<string, string>();
  for (const item of items) {
    labels.set(item.id, item.text);
  }
  return labels;
}

/**
 * Extracts the viewer-facing login ID from an actor's email address when available.
 * Rejects blank strings and UUID-shaped local parts so internal user UUIDs never leak.
 */
export function personLoginId(email: string | null | undefined): string | undefined {
  if (typeof email !== 'string') return undefined;
  const trimmed = email.trim();
  if (!trimmed) return undefined;
  const at = trimmed.indexOf('@');
  const local = (at >= 0 ? trimmed.slice(0, at) : trimmed).trim();
  if (!local || isUuid(local)) return undefined;
  return local;
}

function readableDisplayName(value: string | null | undefined, id?: string | null): string | undefined {
  const text = value?.trim();
  if (!text || isUuid(text) || text === id?.trim()) return undefined;
  return text;
}

/**
 * Resolves a person's label without printing any piece of an internal UUID:
 * readable display name, else visible login ID, else «…» while pending or «이름 확인 불가» (or caller-localized text).
 */
export function personFallbackLabel({
  id,
  displayName,
  email,
  pending = false,
  unavailableText = PERSON_NAME_UNAVAILABLE,
}: {
  id?: string | null | undefined;
  displayName?: string | null | undefined;
  email?: string | null | undefined;
  pending?: boolean | undefined;
  unavailableText?: string | undefined;
}): string {
  return readableDisplayName(displayName, id) ?? personLoginId(email) ?? (pending ? PERSON_NAME_PENDING : unavailableText);
}

function personBaseLabel(member: GroupMember): string {
  const name = personFallbackLabel({ id: member.userId, displayName: member.displayName });
  const affiliation = personFallbackLabel({
    id: member.userId,
    displayName: member.affiliation,
    unavailableText: '',
  });
  return affiliation ? `${name} (${affiliation})` : name;
}

/**
 * Name with the affiliation that tells same-named people apart. When the resulting text matches
 * another entry in `among`, the user id is appended via {@link disambiguateLabels}.
 */
export function personLabel(member: GroupMember, among: readonly GroupMember[] = []): string {
  const base = personBaseLabel(member);
  const key = labelComparisonKey(base);
  // Every extended label contains `·`, so a key without `·` can only collide with another member's base text.
  if (!key.includes('·')) {
    for (const other of among) {
      if (other.userId === member.userId) continue;
      const otherBase = personBaseLabel(other);
      // Printable ASCII and precomposed Hangul with single spaces are already in labelComparisonKey form.
      if (
        otherBase === key ||
        ((/[^\x20-\x7E\uAC00-\uD7A3]/.test(otherBase) || otherBase.includes('  ')) &&
          labelComparisonKey(otherBase) === key)
      ) {
        return `${base}${LABEL_SEPARATOR}${member.userId}`;
      }
    }
    return base;
  }
  const entries = [
    ...among.map(other => ({ id: other.userId, text: personBaseLabel(other) })),
    { id: member.userId, text: base },
  ];
  return disambiguateLabels(entries).get(member.userId) ?? base;
}
