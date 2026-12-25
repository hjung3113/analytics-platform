import { LOGIN_ATTEMPT_KEY, randomUuidV4 } from '@ap/contracts';

/** One pending login per tab; never shared with other tabs or persisted across browser sessions. */
export const LOGIN_RETURN_KEY = 'platform:login-return:v1';
/** Revokes a record without `attempt` (see `LoginReturn`); a record with one needs no mark. */
const LOGIN_RETURN_SUPERSEDED_KEY = 'platform:login-return:superseded';
/** Ten minutes allows interactive login but prevents replay of old conditions on a later visit. */
export const LOGIN_RETURN_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * `attempt` also travels in `return_to`, so only the login that saved the record can restore it, whatever storage did in between (#3389).
 * Records of earlier builds have none and stay readable for one release; `LOGIN_RETURN_MAX_AGE_MS` ends the last of them ten minutes
 * after an update. Then remove the branch without `attempt`, `supersedeLoginReturn` and its key.
 */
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

/** Returns the attempt id that the login must bring back, or null when nothing was saved. */
export function saveLoginReturn(path: string, search: string, actorId?: string): string | null {
  try {
    const storage = window.sessionStorage;
    const attempt = randomUuidV4();
    storage.setItem(LOGIN_RETURN_KEY, JSON.stringify({ path, search, savedAt: Date.now(), actorId, attempt } satisfies LoginReturn));
    storage.removeItem(LOGIN_RETURN_SUPERSEDED_KEY);
    return attempt;
  } catch {
    supersedeLoginReturn();
    return null;
  }
}

/** A login without a saved return revokes the previous attempt. Authenticated bootstrap consumes the payload. */
export function supersedeLoginReturn(): void {
  try {
    const storage = window.sessionStorage;
    if (storage.getItem(LOGIN_RETURN_KEY) !== null) storage.setItem(LOGIN_RETURN_SUPERSEDED_KEY, '1');
  } catch {
    // If storage is full, deletion can still revoke the previous attempt. Storage can also be blocked outright.
    try { window.sessionStorage.removeItem(LOGIN_RETURN_KEY); } catch { /* Leave navigation available. */ }
  }
}

/** The attempt id the login brought back, and the query without it, byte for byte. */
function splitAttempt(search: string): { attempt: string | null; rest: string } {
  const attempt = new URLSearchParams(search).get(LOGIN_ATTEMPT_KEY);
  if (attempt === null) return { attempt, rest: search };
  const pairs = search.slice(1).split('&').filter(pair => !new URLSearchParams(pair).has(LOGIN_ATTEMPT_KEY));
  return { attempt, rest: pairs.length > 0 ? `?${pairs.join('&')}` : '' };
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
  try {
    const storage = window.sessionStorage;
    let raw: string | null = null;
    let superseded = false;
    try {
      raw = storage.getItem(LOGIN_RETURN_KEY);
      superseded = raw !== null && storage.getItem(LOGIN_RETURN_SUPERSEDED_KEY) !== null;
    } finally {
      // Delete before parsing, validation or history access; failed reads are one-time too.
      storage.removeItem(LOGIN_RETURN_KEY);
      if (raw !== null) storage.removeItem(LOGIN_RETURN_SUPERSEDED_KEY);
    }
    // A newer explicit address wins, even over an invalid pending record; it has already been consumed.
    if (rest !== '') return 'absent';
    // This login did save conditions, so a missing record is a loss the person should hear about.
    if (raw === null) return attempt === null ? 'absent' : 'rejected';
    const record: unknown = JSON.parse(raw);
    if (typeof record !== 'object' || record === null) return 'rejected';
    const { path, search, savedAt, actorId, attempt: savedBy } = record as Partial<LoginReturn>;
    // A login that saved nothing may not take the conditions of an earlier, unfinished one.
    if (attempt === null && (savedBy !== undefined || superseded)) return 'absent';
    if (attempt !== null && savedBy !== attempt) return 'rejected';
    if (typeof path !== 'string' || typeof search !== 'string' || typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return 'rejected';
    if (actorId !== undefined && (typeof actorId !== 'string' || actorId !== currentActor)) return 'rejected';
    const age = Date.now() - savedAt;
    if (path !== window.location.pathname || age < 0 || age >= LOGIN_RETURN_MAX_AGE_MS) return 'rejected';
    if ((search !== '' && !search.startsWith('?')) || path.includes('?') || path.includes('#') || search.includes('#') || !isSafeLoginReturn(path + search)) return 'rejected';
    window.history.replaceState(window.history.state, '', path + search);
    return 'restored';
  } catch {
    // Unreadable storage/data or unavailable history must surface the loss instead of silently shortening conditions.
    return 'rejected';
  }
}
