import type { GroupMember } from '../links/saved-view.js';
import { isUuid } from './uuid-shape.js';

const PERSON_NAME_UNAVAILABLE = '이름 확인 불가';
const PERSON_NAME_PENDING = '…';
const LABEL_SEPARATOR = ' · ';
const COLLIDED = Symbol('collided');

function labelComparisonKey(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 * Ensures choices belonging to different IDs in one list never share the same comparison key
 * (NFC, collapsed whitespace, trimmed) while leaving each choice's shown base text unchanged.
 *
 * Returns one final label per input entry in input order. By default `text` is both the label
 * and the visible text. Use `presentation` when the label and visible text differ or when several
 * presentations of one ID need the same label after a collision. For each `(id, text)` pair,
 * all of its visible texts participate and any collision replaces all of its labels with
 * the suffixed `text`. An equal key becomes a collision only when it belongs to different IDs.
 *
 * Callers must supply non-empty IDs containing no whitespace and no `·` (U+00B7) that stay
 * distinct under the comparison key. In each round over the whole list, every pair in a colliding
 * group that does not already carry its ID gets ` · <id>` appended at most once; the loop repeats
 * until no two different IDs share a key, bounded at `n` rounds.
 */
export function disambiguateLabels(
  entries: readonly {
    readonly id: string;
    readonly text: string;
    readonly presentation?: { readonly visibleText: string; readonly label: string };
  }[],
): string[] {
  if (entries.length === 0) return [];

  type PairItem = {
    readonly id: string;
    readonly text: string;
    keys: string[];
    suffixedLabel?: string;
  };

  const pairsById = new Map<string, Map<string, PairItem>>();
  const items: PairItem[] = [];
  const entryItems: { item: PairItem; label: string }[] = [];

  for (const entry of entries) {
    let byText = pairsById.get(entry.id);
    if (byText === undefined) {
      byText = new Map<string, PairItem>();
      pairsById.set(entry.id, byText);
    }
    let item = byText.get(entry.text);
    if (item === undefined) {
      item = {
        id: entry.id,
        text: entry.text,
        keys: [],
      };
      byText.set(entry.text, item);
      items.push(item);
    }
    item.keys.push(labelComparisonKey(entry.presentation?.visibleText ?? entry.text));
    entryItems.push({ item, label: entry.presentation?.label ?? entry.text });
  }

  const maxRounds = items.length;
  for (let round = 0; round < maxRounds; round += 1) {
    const keyOwner = new Map<string, string | typeof COLLIDED>();
    let hasCollision = false;
    for (const item of items) {
      for (const key of item.keys) {
        const owner = keyOwner.get(key);
        if (owner === undefined) {
          keyOwner.set(key, item.id);
        } else if (owner !== item.id) {
          keyOwner.set(key, COLLIDED);
          hasCollision = true;
        }
      }
    }
    if (!hasCollision) break;

    let changed = false;
    for (const item of items) {
      if (item.suffixedLabel !== undefined || !item.keys.some(key => keyOwner.get(key) === COLLIDED)) continue;
      item.suffixedLabel = `${item.text}${LABEL_SEPARATOR}${item.id}`;
      item.keys = [labelComparisonKey(item.suffixedLabel)];
      changed = true;
    }
    if (!changed) break;
  }

  return entryItems.map(({ item, label }) => item.suffixedLabel ?? label);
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

function loginIdComparisonKey(value: string | null | undefined): string | undefined {
  const loginId = personLoginId(value);
  return loginId === undefined ? undefined : loginId.toLowerCase();
}

/**
 * Reports whether two email addresses or login IDs name the same usable login ID.
 * Compares extracted login IDs case-insensitively with no NFC or whitespace folding,
 * matching the server's local-part rule. Unusable values never match.
 */
export function samePersonLoginId(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const keyA = loginIdComparisonKey(a);
  const keyB = loginIdComparisonKey(b);
  return keyA !== undefined && keyB !== undefined && keyA === keyB;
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
 * Input choice for {@link disambiguatePersonLabels}: either a person with display name/email
 * or a fixed-text choice (such as a system recipient) that participates in the same list pass.
 */
export type PersonLabelOption =
  | {
      readonly id: string;
      readonly text: string;
      readonly displayName?: never;
      readonly email?: never;
      readonly unavailableText?: never;
    }
  | {
      readonly id: string;
      readonly displayName?: string | null | undefined;
      readonly email?: string | null | undefined;
      readonly unavailableText?: string | undefined;
      readonly text?: never;
    };

function emailDisambiguatedLabel(
  name: string,
  loginId: string,
  email: string,
): string | null {
  const trimmedEmail = email.trim();
  if (!trimmedEmail) return null;
  return trimmedEmail === name || name === loginId ? trimmedEmail : `${name}${LABEL_SEPARATOR}${trimmedEmail}`;
}

/**
 * Builds distinct choice labels for a list of people (and any fixed-text choices in the same picker).
 *
 * By default each person displays `name · loginId` (or `name` when the login ID is unusable or equals
 * the name). A full email is included only when another account with a different ID shares both the
 * same name and the same usable login ID (per {@link samePersonLoginId}; when a person's name is only
 * the login-ID fallback, that fallback name is compared the same way). Every resulting choice then
 * goes through {@link disambiguateLabels} so different IDs never share a comparison key.
 *
 * Callers must supply non-empty IDs containing no whitespace and no `·` (U+00B7) that stay
 * distinct under the comparison key.
 */
export function disambiguatePersonLabels(
  entries: readonly PersonLabelOption[],
): string[] {
  if (entries.length === 0) return [];

  type PreparedFixed = {
    readonly kind: 'fixed';
    readonly id: string;
    readonly text: string;
  };
  type PreparedPerson = {
    readonly kind: 'person';
    readonly id: string;
    readonly name: string;
    readonly nameKey: string;
    readonly nameIsLoginFallback: boolean;
    readonly loginId: string | undefined;
    readonly loginKey: string | undefined;
    readonly email: string;
  };
  type LoginBucket = {
    readonly nameOwners: Map<string, string | typeof COLLIDED>;
    fallbackOwner: string | typeof COLLIDED | undefined;
  };

  const buckets = new Map<string, LoginBucket>();
  const prepared: Array<PreparedFixed | PreparedPerson> = [];

  for (const entry of entries) {
    if (entry.text !== undefined) {
      prepared.push({ kind: 'fixed', id: entry.id, text: entry.text });
      continue;
    }
    const explicit = readableDisplayName(entry.displayName, entry.id);
    const loginId = personLoginId(entry.email);
    const loginKey = loginIdComparisonKey(entry.email);
    const name = explicit ?? loginId ?? (entry.unavailableText ?? PERSON_NAME_UNAVAILABLE);
    const nameKey = labelComparisonKey(name);
    const nameIsLoginFallback = explicit === undefined && loginId !== undefined;
    const item: PreparedPerson = {
      kind: 'person',
      id: entry.id,
      name,
      nameKey,
      nameIsLoginFallback,
      loginId,
      loginKey,
      email: entry.email ?? '',
    };
    prepared.push(item);

    if (loginKey !== undefined) {
      let bucket = buckets.get(loginKey);
      if (bucket === undefined) {
        bucket = { nameOwners: new Map(), fallbackOwner: undefined };
        buckets.set(loginKey, bucket);
      }
      const existingNameOwner = bucket.nameOwners.get(nameKey);
      if (existingNameOwner === undefined) {
        bucket.nameOwners.set(nameKey, entry.id);
      } else if (existingNameOwner !== entry.id) {
        bucket.nameOwners.set(nameKey, COLLIDED);
      }
      if (nameIsLoginFallback) {
        if (bucket.fallbackOwner === undefined) {
          bucket.fallbackOwner = entry.id;
        } else if (bucket.fallbackOwner !== entry.id) {
          bucket.fallbackOwner = COLLIDED;
        }
      }
    }
  }

  const labelEntries = prepared.map((item) => {
    if (item.kind === 'fixed') {
      return { id: item.id, text: item.text };
    }
    const bucket = item.loginKey === undefined ? undefined : buckets.get(item.loginKey);
    const shouldExpandEmail =
      bucket !== undefined &&
      item.loginId !== undefined &&
      (bucket.nameOwners.get(item.nameKey) === COLLIDED ||
        (item.nameIsLoginFallback && bucket.fallbackOwner === COLLIDED));
    if (shouldExpandEmail && item.loginId !== undefined) {
      const expanded = emailDisambiguatedLabel(item.name, item.loginId, item.email);
      if (expanded !== null) {
        return { id: item.id, text: expanded };
      }
    }
    const base =
      item.loginId === undefined || item.loginId === item.name
        ? item.name
        : `${item.name}${LABEL_SEPARATOR}${item.loginId}`;
    return { id: item.id, text: base };
  });

  return disambiguateLabels(labelEntries);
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
 * Name with the affiliation that tells same-named people apart. Delegates to
 * {@link disambiguateLabels} over `among` plus `member` so different IDs never share a comparison key.
 */
export function personLabel(member: GroupMember, among: readonly GroupMember[] = []): string {
  const base = personBaseLabel(member);
  const entries = [
    ...among.map((other) => ({ id: other.userId, text: personBaseLabel(other) })),
    { id: member.userId, text: base },
  ];
  const labels = disambiguateLabels(entries);
  return labels[labels.length - 1] ?? base;
}
