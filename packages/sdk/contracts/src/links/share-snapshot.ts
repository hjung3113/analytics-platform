import type { Result } from './result.js';
import { isAppRelativePath } from './url.js';

/** Reversible storage defaults: 30 days, 64 KiB of UTF-8 href and 10,000 live snapshots per issuer. */
export const SHARE_SNAPSHOT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SHARE_SNAPSHOT_HREF_MAX_BYTES = 64 * 1024;
export const SHARE_SNAPSHOT_LIVE_LIMIT = 10_000;
const ID_LENGTH = 16;
/** Opaque, randomly issued 16-character base62 id. */
export const SHARE_SNAPSHOT_ID_PATTERN = new RegExp(`^[0-9A-Za-z]{${ID_LENGTH}}$`);
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const UNBIASED_BYTE_LIMIT = 256 - (256 % BASE62.length);

/** Web Crypto rejection sampling keeps every base62 digit equally likely. */
export function randomShareSnapshotId(): string {
  const crypto = globalThis.crypto;
  if (!crypto?.getRandomValues) throw new Error('Web Crypto is required to issue a share snapshot');
  const bytes = new Uint8Array(ID_LENGTH);
  let id = '';
  while (id.length < ID_LENGTH) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < UNBIASED_BYTE_LIMIT) id += BASE62[byte % BASE62.length];
      if (id.length === ID_LENGTH) return id;
    }
  }
  return id;
}

export type ShareSnapshotInput = { menuId: string; href: string };
/** Store times are epoch milliseconds. */
export type ShareSnapshotIssued = { id: string; expiresAt: number };
export type ShareSnapshotOpened = ShareSnapshotInput & { issuedAt: number; expiresAt: number };
/** Unknown, expired, revoked and foreign-workspace ids reveal no id, conditions or reason detail. */
export type ShareSnapshotOpenFailure = { ok: false; reason: 'unavailable' };
export type ShareSnapshotOpenResult = { ok: true; value: ShareSnapshotOpened } | ShareSnapshotOpenFailure;

/**
 * The store enforces the session, workspace, liveness and href shape; only the issuer or a workspace
 * admin (`console:access`) can revoke. The kernel checks the href's registry target and menu access
 * before committing it. The data boundary checks Scope and data permissions when the menu queries again.
 */
export type ShareSnapshotStore = {
  issue(input: ShareSnapshotInput): Promise<Result<ShareSnapshotIssued>>;
  /** Transport failures reject. Domain refusals use the same unavailable result. */
  open(id: string, signal?: AbortSignal): Promise<ShareSnapshotOpenResult>;
  revoke(id: string): Promise<Result<null>>;
};

/** Shape only. The registry, permissions and interpretation of query keys belong to the kernel. */
export function isShareSnapshotHref(href: unknown): href is string {
  if (typeof href !== 'string' || href.length > SHARE_SNAPSHOT_HREF_MAX_BYTES || /[#\u0000-\u001F\u007F]/.test(href)
    || new TextEncoder().encode(href).length > SHARE_SNAPSHOT_HREF_MAX_BYTES) return false;
  const queryStart = href.indexOf('?');
  if (queryStart === -1) return false;
  const pathname = href.slice(0, queryStart);
  if (!isAppRelativePath(pathname) || new URL(href, 'http://app.invalid').pathname !== pathname) return false;
  const versions = new URLSearchParams(href.slice(queryStart + 1)).getAll('v');
  return versions.length === 1 && versions[0] === '1';
}
