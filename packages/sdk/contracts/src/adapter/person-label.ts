import type { GroupMember } from '../links/saved-view.js';
import { isUuid } from './uuid-shape.js';

const PERSON_NAME_UNAVAILABLE = '이름 확인 불가';
const PERSON_NAME_PENDING = '…';
const LABEL_SEPARATOR = ' · ';
const COLLIDED = Symbol('collided');

export function labelComparisonKey(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** A UUID prefix long enough to distinguish it from the other IDs in a label collision. */
export function shortestUniqueIdSuffix(id: string, groupIds: readonly string[]): string {
  if (!isUuid(id)) return id;

  const peers = groupIds.filter(other => other !== id);
  let length = Math.min(8, id.length);
  while (length < id.length && peers.some(other => other.startsWith(id.slice(0, length)))) {
    length += 1;
  }
  return length < id.length ? `${id.slice(0, length)}…` : id;
}

/**
 * Uses a supplied alternate label only where distinct IDs share the same shown label.
 * Alternates must themselves distinguish the ID from every other label in the collection.
 */
export function preferDistinctLabels(
  entries: readonly { id: string; text: string; alternate?: string | undefined }[],
): string[] {
  const owners = (items: readonly { id: string; text: string }[]) => {
    const byLabel = new Map<string, string | typeof COLLIDED>();
    for (const { id, text } of items) {
      const key = labelComparisonKey(text);
      const owner = byLabel.get(key);
      byLabel.set(key, owner === undefined || owner === id ? id : COLLIDED);
    }
    return byLabel;
  };
  const base = owners(entries);
  const proposed = entries.map(({ id, text, alternate }) => {
    if (!alternate || base.get(labelComparisonKey(text)) !== COLLIDED) return { id, text };
    const other = base.get(labelComparisonKey(alternate));
    return { id, text: other === undefined || other === id ? alternate : text };
  });
  const final = owners(proposed);
  return proposed.map(({ text }, index) =>
    final.get(labelComparisonKey(text)) === COLLIDED ? entries[index]?.text ?? text : text,
  );
}

/** When a login already supplies the name, a confirmed full address is the entire name. */
export function personLabelAlternate(name: string, rest: string, value: string | undefined): { name: string; text: string } | undefined {
  const suffix = value?.trim();
  if (!suffix || isUuid(suffix) || suffix.toLowerCase() === name.toLowerCase()) return undefined;
  return samePersonLoginId(name, suffix) && !name.includes('@') && suffix.includes('@')
    ? { name: suffix, text: `${suffix}${rest}` }
    : { name, text: `${name}${rest}${LABEL_SEPARATOR}${suffix}` };
}

/**
 * Ensures choices belonging to different IDs in one list never share the same comparison key
 * (NFC, collapsed whitespace, trimmed) while leaving each choice's shown base text unchanged.
 *
 * Returns one final text per input entry in input order. Entries are evaluated as distinct
 * `(id, text)` pairs so multiple texts for the same ID (for example a retained label and a fresh
 * result) are preserved without dropping either by order; a collision occurs only when equal keys
 * belong to different IDs.
 *
 * Callers must supply non-empty IDs containing no whitespace and no `·` (U+00B7) that stay
 * distinct under the comparison key. By default, a colliding pair gets ` · <full id>` appended,
 * preserving the existing people-label behavior. With `suffix`, the callback receives the ID and
 * the sorted distinct IDs in that label collision. `shouldSuffix` may leave selected colliding
 * entries at their authored text; those texts still reserve their comparison keys while the other
 * entries receive suffixes. Candidate and numeric-counter labels are allocated in stable identity
 * order without changing the authored text bytes.
 */
export function disambiguateLabels(
  entries: readonly { readonly id: string; readonly text: string }[],
  options?: {
    readonly suffix?: ((id: string, groupIds: readonly string[]) => string) | undefined;
    readonly shouldSuffix?: ((entry: { readonly id: string; readonly text: string }) => boolean) | undefined;
  } | undefined,
): string[] {
  if (entries.length === 0) return [];

  if (options?.suffix !== undefined || options?.shouldSuffix !== undefined) {
    return disambiguateWithSuffix(entries, options);
  }

  type PairItem = {
    readonly id: string;
    text: string;
    key: string;
    extended: boolean;
  };

  const pairsById = new Map<string, Map<string, PairItem>>();
  const items: PairItem[] = [];
  const entryItems: PairItem[] = [];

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
        key: labelComparisonKey(entry.text),
        extended: false,
      };
      byText.set(entry.text, item);
      items.push(item);
    }
    entryItems.push(item);
  }

  const maxRounds = items.length;
  for (let round = 0; round < maxRounds; round += 1) {
    const keyOwner = new Map<string, string | typeof COLLIDED>();
    let hasCollision = false;
    for (const item of items) {
      const owner = keyOwner.get(item.key);
      if (owner === undefined) {
        keyOwner.set(item.key, item.id);
      } else if (owner !== item.id) {
        keyOwner.set(item.key, COLLIDED);
        hasCollision = true;
      }
    }
    if (!hasCollision) break;

    let changed = false;
    for (const item of items) {
      if (item.extended || keyOwner.get(item.key) !== COLLIDED) continue;
      item.text = `${item.text}${LABEL_SEPARATOR}${item.id}`;
      item.key = labelComparisonKey(item.text);
      item.extended = true;
      changed = true;
    }
    if (!changed) break;
  }

  return entryItems.map((item) => item.text);
}

type SuffixPairItem = {
  readonly id: string;
  readonly originalText: string;
  readonly key: string;
  shouldSuffix: boolean;
  text: string;
};

type LabelOwners = Map<string, string | typeof COLLIDED>;

function addLabelOwner(owners: LabelOwners, key: string, owner: string): void {
  const existingOwner = owners.get(key);
  if (existingOwner === undefined) owners.set(key, owner);
  else if (existingOwner !== owner) owners.set(key, COLLIDED);
}

function labelOwnedByAnother(owners: LabelOwners, key: string, owner: string): boolean {
  const existingOwner = owners.get(key);
  return existingOwner !== undefined && existingOwner !== owner;
}

function disambiguateWithSuffix(
  entries: readonly { readonly id: string; readonly text: string }[],
  options: {
    readonly suffix?: ((id: string, groupIds: readonly string[]) => string) | undefined;
    readonly shouldSuffix?: ((entry: { readonly id: string; readonly text: string }) => boolean) | undefined;
  },
): string[] {
  const pairsById = new Map<string, Map<string, SuffixPairItem>>();
  const items: SuffixPairItem[] = [];
  const entryItems: SuffixPairItem[] = [];

  for (const entry of entries) {
    let byText = pairsById.get(entry.id);
    if (byText === undefined) {
      byText = new Map<string, SuffixPairItem>();
      pairsById.set(entry.id, byText);
    }
    let item = byText.get(entry.text);
    if (item === undefined) {
      item = {
        id: entry.id,
        originalText: entry.text,
        text: entry.text,
        key: labelComparisonKey(entry.text),
        shouldSuffix: options.shouldSuffix?.(entry) ?? true,
      };
      byText.set(entry.text, item);
      items.push(item);
    } else if (options.shouldSuffix?.(entry) === true) {
      item.shouldSuffix = true;
    }
    entryItems.push(item);
  }

  const groups = new Map<string, SuffixPairItem[]>();
  for (const item of items) {
    const group = groups.get(item.key);
    if (group) group.push(item);
    else groups.set(item.key, [item]);
  }

  const suffix = options.suffix ?? ((id: string) => id);
  const candidates: Array<{ item: SuffixPairItem; text: string; key: string; owner: string }> = [];
  for (const group of groups.values()) {
    const groupIds = [...new Set(group.map(item => item.id))].sort();
    if (groupIds.length < 2) continue;
    for (const item of group) {
      if (!item.shouldSuffix) continue;
      const text = `${item.originalText}${LABEL_SEPARATOR}${suffix(item.id, groupIds)}`;
      // The same ID can appear in different rows with distinct authored titles.
      const owner = JSON.stringify([item.id, item.key]);
      candidates.push({ item, text, key: labelComparisonKey(text), owner });
    }
  }

  const compareText = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
  candidates.sort((left, right) =>
    compareText(left.key, right.key) ||
    compareText(left.item.id, right.item.id) ||
    compareText(left.item.originalText, right.item.originalText),
  );

  // Another row can carry a different authored title for the same ID.
  const authoredKeys = new Set(items.map(item => item.key));
  const candidateOwners: LabelOwners = new Map();
  for (const candidate of candidates) addLabelOwner(candidateOwners, candidate.key, candidate.owner);
  const assignedOwners: LabelOwners = new Map();
  for (const candidate of candidates) {
    let text = candidate.text;
    let key = candidate.key;
    let counter = 1;
    while (
      authoredKeys.has(key) ||
      labelOwnedByAnother(assignedOwners, key, candidate.owner) ||
      (counter > 1 && labelOwnedByAnother(candidateOwners, key, candidate.owner))
    ) {
      counter += 1;
      text = `${candidate.text}${LABEL_SEPARATOR}${counter}`;
      key = labelComparisonKey(text);
    }
    candidate.item.text = text;
    addLabelOwner(assignedOwners, key, candidate.owner);
  }

  return entryItems.map(item => item.text);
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

export function personChoice(member: GroupMember) {
  const name = personFallbackLabel({ id: member.userId, displayName: member.displayName });
  const affiliation = personFallbackLabel({
    id: member.userId,
    displayName: member.affiliation,
    unavailableText: '',
  });
  const rest = affiliation ? ` (${affiliation})` : '';
  return { id: member.userId, text: `${name}${rest}`, alternate: personLabelAlternate(name, rest, member.disambiguation)?.text };
}

/** Uses the visible search choices to distinguish people while preserving the exact member ID. */
export function personLabel(member: GroupMember, among: readonly GroupMember[] = []): string {
  const choice = personChoice(member);
  const entries = [...among.map(personChoice), choice];
  const labels = preferDistinctLabels(entries);
  const distinct = disambiguateLabels(entries.map(({ id, text }, index) => ({ id, text: labels[index] ?? text })));
  return distinct[distinct.length - 1] ?? choice.text;
}
