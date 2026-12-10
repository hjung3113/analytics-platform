// Which requests a worker's claim may take (#3521, ADR-0117 amendment 3). Pure and DB-free.
// A worker declares the engine profiles it runs in the optional `engineProfiles` field of the claim body. A request whose
// `engine_profile_ref` is set reaches only a worker that declares that profile; a worker that declares none takes only
// unprofiled requests, so it never consumes (and then fails) a request meant for another engine.

import { ENGINE_PROFILES_MAX, ENGINE_PROFILE_REF_MAX } from '@ap/contract-schemas';

import { unsafeText } from '../../../lib/text-safety.js';

// The limits are the published worker contract's (`validationClaimInputSchema`); `ENGINE_PROFILE_REF_MAX` is also the bound of
// the stored reference (`requestCreate`, suites), so the claim can name every profile a request can carry.
export { ENGINE_PROFILES_MAX, ENGINE_PROFILE_REF_MAX };

export type ClaimFilter =
  | { kind: 'unprofiled' }
  | { kind: 'profiles'; profiles: readonly string[] };

/** A refused field, in the worker routes' wire shape (array positions stay numbers). */
export interface ClaimFilterField {
  path: (string | number)[];
  code: string;
}

export type ClaimFilterParse = { ok: true; filter: ClaimFilter } | { ok: false; field: ClaimFilterField };

/**
 * The filter of a claim body. Only `engineProfiles` is read: any other field, and a body that is not an object, keep the
 * handling the claim had before the field existed (ignored). Entries are compared exactly as given (no trimming), like
 * the stored reference. The first problem is answered, with the worker field codes (`malformed`, `duplicate`,
 * `too_many`, `too_long`).
 */
export function parseClaimFilter(body: unknown): ClaimFilterParse {
  if (body === null || typeof body !== 'object' || Array.isArray(body) || !Object.hasOwn(body, 'engineProfiles')) {
    return { ok: true, filter: { kind: 'unprofiled' } };
  }
  const raw: unknown = (body as { engineProfiles: unknown }).engineProfiles;
  if (raw === undefined) return { ok: true, filter: { kind: 'unprofiled' } };
  const parsed = parseEngineProfiles(raw, { allowEmpty: false });
  return parsed.ok ? { ok: true, filter: { kind: 'profiles', profiles: parsed.profiles } } : parsed;
}

type EngineProfilesParse = Extract<ClaimFilterParse, { ok: false }> | { ok: true; profiles: string[] };

const CANONICAL_ENGINE_PROFILE_REF = /^[!-~]+(?: [!-~]+)*$/;
export const isCanonicalEngineProfileRef = (ref: string): boolean => CANONICAL_ENGINE_PROFILE_REF.test(ref);

/** Claim declarations and workspace catalogs share the same storage, length and exact uniqueness rules. */
export function parseEngineProfiles(raw: unknown, { allowEmpty, requireCanonical = false }: { allowEmpty: boolean; requireCanonical?: boolean }): EngineProfilesParse {
  const refuse = (path: (string | number)[], code: string): EngineProfilesParse => ({ ok: false, field: { path, code } });
  if (!Array.isArray(raw) || (!allowEmpty && raw.length === 0)) return refuse(['engineProfiles'], 'malformed');
  if (raw.length > ENGINE_PROFILES_MAX) return refuse(['engineProfiles'], 'too_many');
  const seen = new Set<string>();
  for (const [i, entry] of raw.entries()) {
    if (typeof entry !== 'string' || entry === '' || unsafeText(entry)) return refuse(['engineProfiles', i], 'malformed');
    if ([...entry].length > ENGINE_PROFILE_REF_MAX) return refuse(['engineProfiles', i], 'too_long');
    if (requireCanonical && !isCanonicalEngineProfileRef(entry)) return refuse(['engineProfiles', i], 'malformed');
    if (seen.has(entry)) return refuse(['engineProfiles', i], 'duplicate');
    seen.add(entry);
  }
  return { ok: true, profiles: [...seen] };
}
