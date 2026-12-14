import type { GroupMember } from '../links/saved-view.js';
import { isUuid } from './uuid-shape.js';

const PERSON_NAME_UNAVAILABLE = '이름 확인 불가';
const PERSON_NAME_PENDING = '…';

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

/**
 * Name with the affiliation that tells same-named people apart. When name and affiliation are both shared with
 * someone else in `among`, the user id is the last resort.
 */
export function personLabel(member: GroupMember, among: readonly GroupMember[] = []): string {
  const name = personFallbackLabel({ id: member.userId, displayName: member.displayName });
  const affiliation = personFallbackLabel({ id: member.userId, displayName: member.affiliation, unavailableText: '' });
  const same = among.filter(other => other.userId !== member.userId
    && personFallbackLabel({ id: other.userId, displayName: other.displayName }) === name
    && personFallbackLabel({ id: other.userId, displayName: other.affiliation, unavailableText: '' }) === affiliation);
  const base = affiliation ? `${name} (${affiliation})` : name;
  return same.length > 0 ? `${base} · ${member.userId}` : base;
}
