import { LOGIN_ATTEMPT_KEY } from '@ap/contracts';

/** One pending login per tab; never shared with other tabs or persisted across browser sessions. */
export const LOGIN_RETURN_KEY = 'platform:login-return:v2';
/**
 * Where earlier builds keep a record without an attempt id. This build only reads and clears it: such a build ignores the key above, so
 * after a rollback it cannot restore a record that needs an id. Reading ends in the release after the one that introduced the id (contract
 * §6.4); then remove this key, the mark, `supersedeLegacyReturn` and `takeLegacy`.
 */
export const LEGACY_LOGIN_RETURN_KEY = 'platform:login-return:v1';
/** Revokes a legacy record, which cannot tell the login that saved it from a later one. */
const LEGACY_SUPERSEDED_KEY = 'platform:login-return:superseded';
/** Ten minutes allows interactive login but prevents replay of old conditions on a later visit. */
export const LOGIN_RETURN_MAX_AGE_MS = 10 * 60 * 1000;

/** `attempt` also travels in `return_to`, so only the login that saved the record can restore it, whatever storage did in between (#3389). */
type LoginReturn = { path: string; search: string; savedAt: number; actorId?: string; attempt?: string };

/** Mirrors platform-api/modules/auth/return-to.ts, except its transport length cap: local conditions can be longer. */
export function isSafeLoginReturn(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//') || /[\s\\]/u.test(value)) return false;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 31 || (code >= 127 && code <= 159)) return false;
  }
  try {
    const origin = window.location.origin;
    const resolved = new URL(value, origin);
    return resolved.origin === origin && !resolved.pathname.startsWith('//');
  } catch {
    // Malformed URLs cannot be replayed as an app address.
    return false;
  }
}

/** The attempt id in a query, and the query without it, byte for byte. */
export function splitAttempt(search: string): { attempt: string | null; rest: string } {
  const attempt = new URLSearchParams(search).get(LOGIN_ATTEMPT_KEY);
  if (attempt === null) return { attempt, rest: search };
  // The `?` keeps a pair whose own name starts with one from being read as the key.
  const pairs = search.slice(1).split('&').filter(pair => !new URLSearchParams(`?${pair}`).has(LOGIN_ATTEMPT_KEY));
  return { attempt, rest: pairs.length > 0 ? `?${pairs.join('&')}` : '' };
}

/** The address a login brings back for `path`. */
export const attemptAddress = (path: string, attempt: string): string => `${path}?${LOGIN_ATTEMPT_KEY}=${attempt}`;

/** Saves the conditions for the login that brings `attempt` back; false when storage refuses. */
export function saveLoginReturn(attempt: string, path: string, search: string, actorId?: string): boolean {
  supersedeLegacyReturn();
  try {
    window.sessionStorage.setItem(LOGIN_RETURN_KEY, JSON.stringify({ path, search, savedAt: Date.now(), actorId, attempt } satisfies LoginReturn));
    return true;
  } catch {
    return false;
  }
}

/** Every new login revokes a legacy record. A record with an id needs no revoking. */
export function supersedeLegacyReturn(): void {
  try {
    const storage = window.sessionStorage;
    if (storage.getItem(LEGACY_LOGIN_RETURN_KEY) !== null) storage.setItem(LEGACY_SUPERSEDED_KEY, '1');
  } catch {
    // If storage is full, deletion can still revoke the previous attempt. Storage can also be blocked outright.
    try { window.sessionStorage.removeItem(LEGACY_LOGIN_RETURN_KEY); } catch { /* Leave navigation available. */ }
  }
}

/** Reads a record once: it is deleted before parsing, validation or history access, and a failed read is one-time too. */
function take(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } finally {
    window.sessionStorage.removeItem(key);
  }
}

function takeLegacy(): string | null {
  const raw = take(LEGACY_LOGIN_RETURN_KEY);
  return raw !== null && take(LEGACY_SUPERSEDED_KEY) !== null ? null : raw;
}

function drop(...keys: string[]): void {
  for (const key of keys) {
    try { window.sessionStorage.removeItem(key); } catch { /* This boot does not use the record; its age limit still applies. */ }
  }
}

/** Called only after authenticated bootstrap, before the host mounts the router. Rejection gets an assembly notice. */
export function restoreLoginReturn(currentActor?: string): 'absent' | 'restored' | 'rejected' {
  const { attempt, rest } = splitAttempt(window.location.search);
  const outcome = consumeLoginReturn(attempt, rest, currentActor);
  if (attempt !== null && outcome !== 'restored') {
    // The id has done its work; it must not reach the router, a copied link or the next login.
    try { window.history.replaceState(window.history.state, '', window.location.pathname + rest + window.location.hash); } catch { /* Leave navigation available. */ }
  }
  return outcome;
}

function consumeLoginReturn(attempt: string | null, rest: string, currentActor?: string): 'absent' | 'restored' | 'rejected' {
  // Explicit conditions win over any pending record, so nothing is lost even when storage is blocked.
  if (rest !== '') {
    drop(LOGIN_RETURN_KEY, LEGACY_LOGIN_RETURN_KEY, LEGACY_SUPERSEDED_KEY);
    return 'absent';
  }
  drop(...(attempt === null ? [LOGIN_RETURN_KEY] : [LEGACY_LOGIN_RETURN_KEY, LEGACY_SUPERSEDED_KEY]));
  try {
    const raw = attempt === null ? takeLegacy() : take(LOGIN_RETURN_KEY);
    // A login that brings an id back did save conditions, so a missing record is a loss the person should hear about.
    if (raw === null) return attempt === null ? 'absent' : 'rejected';
    const record: unknown = JSON.parse(raw);
    if (typeof record !== 'object' || record === null) return 'rejected';
    const { path, search, savedAt, actorId, attempt: savedBy } = record as Partial<LoginReturn>;
    if (attempt !== null && savedBy !== attempt) return 'rejected';
    if (typeof path !== 'string' || typeof search !== 'string' || typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return 'rejected';
    if (actorId !== undefined && (typeof actorId !== 'string' || actorId !== currentActor)) return 'rejected';
    const age = Date.now() - savedAt;
    if (path !== window.location.pathname || age < 0 || age >= LOGIN_RETURN_MAX_AGE_MS) return 'rejected';
    if ((search !== '' && !search.startsWith('?')) || path.includes('?') || path.includes('#') || search.includes('#') || !isSafeLoginReturn(path + search)) return 'rejected';
    window.history.replaceState(window.history.state, '', path + splitAttempt(search).rest + window.location.hash);
    return 'restored';
  } catch {
    // Unreadable storage/data or unavailable history must surface the loss instead of silently shortening conditions.
    return 'rejected';
  }
}
