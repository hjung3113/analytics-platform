import type { Result } from './result.js';
import type { ShareSnapshotInput } from './share-snapshot-policy.js';

export {
  isShareSnapshotHref,
  isShareSnapshotInput,
  randomShareSnapshotId,
  SHARE_SNAPSHOT_HREF_MAX_BYTES,
  SHARE_SNAPSHOT_ID_PATTERN,
  SHARE_SNAPSHOT_LIVE_LIMIT,
  SHARE_SNAPSHOT_TTL_MS,
} from './share-snapshot-policy.js';
export type { ShareSnapshotInput } from './share-snapshot-policy.js';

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
