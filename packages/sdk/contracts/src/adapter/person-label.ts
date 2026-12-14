import { isUuid } from './uuid-shape.js';

export const PERSON_NAME_UNAVAILABLE = '이름 확인 불가';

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
  if (!text || isUuid(text)) return undefined;
  const key = id?.trim();
  if (key) {
    const echoesId = isUuid(key) ? text.toLowerCase() === key.toLowerCase() : text === key;
    if (echoesId) return undefined;
  }
  return text;
}

/**
 * Resolves a person's label without printing any piece of an internal UUID:
 * readable display name, else visible login ID, else «이름 확인 불가» (or caller-localized text).
 */
export function personFallbackLabel({
  id,
  displayName,
  email,
  unavailableText = PERSON_NAME_UNAVAILABLE,
}: {
  id?: string | null | undefined;
  displayName?: string | null | undefined;
  email?: string | null | undefined;
  unavailableText?: string | undefined;
}): string {
  return readableDisplayName(displayName, id) ?? personLoginId(email) ?? unavailableText;
}
