import { isRecord } from '../guards.js';
import { isWellFormedText } from '../well-formed-text.js';
import { isAppRelativePath } from './app-relative-path.js';

/** Reversible storage defaults: 30 days, 64 KiB of UTF-8 href and 10,000 live snapshots per issuer. */
export const SHARE_SNAPSHOT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SHARE_SNAPSHOT_HREF_MAX_BYTES = 64 * 1024;
export const SHARE_SNAPSHOT_LIVE_LIMIT = 10_000;
export const BASE62_ID_LENGTH = 16;
/** Opaque, randomly issued 16-character base62 id. */
export const SHARE_SNAPSHOT_ID_PATTERN = new RegExp(`^[0-9A-Za-z]{${BASE62_ID_LENGTH}}$`);
export const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const UNBIASED_BYTE_LIMIT = 256 - (256 % BASE62.length);

/** Web Crypto rejection sampling keeps every base62 digit equally likely. */
export function randomShareSnapshotId(): string {
  const crypto = globalThis.crypto;
  if (!crypto?.getRandomValues) throw new Error('Web Crypto is required to issue a share snapshot');
  const bytes = new Uint8Array(BASE62_ID_LENGTH);
  let id = '';
  while (id.length < BASE62_ID_LENGTH) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < UNBIASED_BYTE_LIMIT) id += BASE62[byte % BASE62.length];
      if (id.length === BASE62_ID_LENGTH) return id;
    }
  }
  return id;
}

export type ShareSnapshotInput = { menuId: string; href: string };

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

/** Shape and text that storage can round-trip without changing the menu id or href. */
export function isShareSnapshotInput(value: unknown): value is ShareSnapshotInput {
  if (!isRecord(value)) return false;
  const { menuId, href } = value;
  return typeof menuId === 'string' && menuId.trim().length > 0 && isWellFormedText(menuId)
    && isShareSnapshotHref(href) && isWellFormedText(href);
}
