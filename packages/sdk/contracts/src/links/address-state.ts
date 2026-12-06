import type { Result } from './result.js';
import { BASE62, BASE62_ID_LENGTH, SHARE_SNAPSHOT_ID_PATTERN, isShareSnapshotHref } from './share-snapshot-policy.js';
import { isWellFormedText } from '../well-formed-text.js';
import { sha256Hex } from '../values/sha256.js';

export const ADDRESS_STATE_KEY = 's';
/** How a host writes the main-screen address: `v1` keeps the full query in the URL, `state` stores it behind a short `s` address. */
export type AddressMode = 'v1' | 'state';
export const ADDRESS_STATE_ID_PATTERN = SHARE_SNAPSHOT_ID_PATTERN;
export const ADDRESS_STATE_TTL_MS = 400 * 24 * 60 * 60 * 1000;

/** Encode the SHA-256 digest as one unsigned big-endian integer, then take its first 16 base62 digits. */
export function addressStateId(href: string): string {
  let digest = BigInt('0x' + sha256Hex(new TextEncoder().encode(href)));
  const radix = BigInt(BASE62.length);
  let encoded = '';
  do {
    encoded = BASE62[Number(digest % radix)] + encoded;
    digest /= radix;
  } while (digest > 0n);
  return encoded.padStart(BASE62_ID_LENGTH, BASE62[0]).slice(0, BASE62_ID_LENGTH);
}

/** A stored address contains conditions, never another address state's reference. */
export function isAddressStateHref(href: unknown): href is string {
  return isShareSnapshotHref(href) && isWellFormedText(href)
    && new URLSearchParams(href.slice(href.indexOf('?') + 1)).getAll(ADDRESS_STATE_KEY).length === 0;
}

/** The Kernel resolves the destination and checks access through its Registry. */
export type AddressStateOpened = { href: string };
export type AddressStateOpenResult = { ok: true; value: AddressStateOpened } | { ok: false; reason: 'unavailable' };

/**
 * Session-bound content-addressed storage. Transport failures reject.
 * Honor the supplied AbortSignal on both operations. If it aborts, stop or settle the underlying request
 * and reject the operation. Reject an already aborted signal before starting any transport.
 */
export type AddressStateStore = {
  /** A caller may supply its predicted id. The store always recomputes and refuses a mismatch. */
  put(href: string, options?: { id?: string; signal?: AbortSignal }): Promise<Result<{ id: string }>>;
  open(id: string, signal?: AbortSignal): Promise<AddressStateOpenResult>;
};
