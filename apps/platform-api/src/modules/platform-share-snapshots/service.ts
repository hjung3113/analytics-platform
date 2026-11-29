import {
  isShareSnapshotHref,
  randomShareSnapshotId,
  SHARE_SNAPSHOT_ID_PATTERN,
  SHARE_SNAPSHOT_LIVE_LIMIT,
  SHARE_SNAPSHOT_TTL_MS,
  type ShareSnapshotInput,
  type ShareSnapshotStore,
} from '@ap/contract-schemas/share-snapshot-policy';
import { toUSVString } from 'node:util';

import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/tx.js';
import { createAuditService } from '../core/audit/index.js';
import type { CheckService } from '../permissions/check-service.js';
import { holdsPlatformPermission, type PlatformActor } from '../platform-port/permissions.js';
import * as repository from './repository.js';

type Reply<Op extends keyof ShareSnapshotStore> = ReturnType<ShareSnapshotStore[Op]>;

export const unavailable = { ok: false, reason: 'unavailable' } as const;

interface ShareSnapshotServiceDeps {
  db: Db;
  checkService: CheckService;
  now?: (() => number) | undefined;
}

function auditSubjectId(id: string): string {
  // The audit log requires a UUID subject. A 16-character base62 id encodes to exactly 16 ASCII bytes.
  const hex = Buffer.from(id, 'ascii').toString('hex');
  return hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}

export function createShareSnapshotService({ db, checkService, now = Date.now }: ShareSnapshotServiceDeps) {
  const audit = createAuditService();

  function record(tx: Tx, actor: PlatformActor, event: 'issued' | 'revoked', id: string, menuId: string) {
    return audit.record(tx, {
      workspace_id: actor.workspace_id,
      actor_id: actor.actor_id,
      event_type: `share_snapshot_${event}`,
      subject_type: 'share_snapshot',
      subject_id: auditSubjectId(id),
      summary: `Share snapshot ${event}`,
      detail: { snapshot_id: id, menu_id: menuId },
    });
  }

  async function issue(actor: PlatformActor, { menuId, href }: ShareSnapshotInput): Reply<'issue'> {
    if (!menuId.trim() || menuId.includes('\u0000') || toUSVString(menuId) !== menuId
        || !isShareSnapshotHref(href) || toUSVString(href) !== href) {
      return { ok: false, reason: 'invalid' };
    }

    const workspaceId = actor.workspace_id;
    return db.transaction(async (tx) => {
      await repository.lockIssuance(tx, workspaceId);
      const issuedAt = new Date(now());
      if (await repository.countLive(tx, workspaceId, actor.actor_id, issuedAt) >= SHARE_SNAPSHOT_LIVE_LIMIT) {
        return { ok: false, reason: 'conflict' };
      }
      await repository.deleteExpired(tx, workspaceId, issuedAt);
      const id = randomShareSnapshotId();
      const expiresAt = issuedAt.getTime() + SHARE_SNAPSHOT_TTL_MS;
      await repository.insert(tx, {
        id, workspaceId, menuId, href, issuerId: actor.actor_id,
        issuedAt, expiresAt: new Date(expiresAt),
      });
      await record(tx, actor, 'issued', id, menuId);
      return { ok: true, value: { id, expiresAt } };
    });
  }

  async function open(actor: PlatformActor, id: string): Reply<'open'> {
    if (!SHARE_SNAPSHOT_ID_PATTERN.test(id)) return unavailable;
    const workspaceId = actor.workspace_id;
    return db.transaction(async (tx) => {
      const row = await repository.lockSnapshot(tx, workspaceId, id);
      if (!row) return unavailable;
      if (row.expiresAt.getTime() <= now()) {
        await repository.remove(tx, workspaceId, id);
        return unavailable;
      }
      if (row.revokedAt !== null) return unavailable;
      const { menuId, href, issuedAt, expiresAt } = row;
      return { ok: true, value: { menuId, href, issuedAt: issuedAt.getTime(), expiresAt: expiresAt.getTime() } };
    });
  }

  async function revoke(actor: PlatformActor, id: string): Reply<'revoke'> {
    if (!SHARE_SNAPSHOT_ID_PATTERN.test(id)) return unavailable;
    const workspaceId = actor.workspace_id;
    return db.transaction(async (tx) => {
      const row = await repository.lockSnapshot(tx, workspaceId, id);
      if (!row || row.revokedAt !== null || row.expiresAt.getTime() <= now()) return unavailable;
      if (row.issuerId !== actor.actor_id &&
          !(await holdsPlatformPermission(checkService, actor, 'console:access', { tx }))) {
        return unavailable;
      }
      const revokedAt = now();
      if (row.expiresAt.getTime() <= revokedAt) return unavailable;
      await repository.revoke(tx, workspaceId, id, new Date(revokedAt));
      await record(tx, actor, 'revoked', id, row.menuId);
      return { ok: true, value: null };
    });
  }

  return { issue, open, revoke };
}
