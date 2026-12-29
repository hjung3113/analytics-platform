import type { shareSnapshotResponseSchemas } from '@ap/contract-schemas';
import {
  isShareSnapshotInput,
  randomShareSnapshotId,
  SHARE_SNAPSHOT_ID_PATTERN,
  SHARE_SNAPSHOT_LIVE_LIMIT,
  SHARE_SNAPSHOT_TTL_MS,
  type ShareSnapshotInput,
} from '@ap/contract-schemas/share-snapshot-policy';
import type { output } from 'zod/v4';

import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/tx.js';
import { CORE_AUDIT_EVENTS, createAuditService } from '../core/audit/index.js';
import type { CheckService } from '../permissions/check-service.js';
import { holdsPlatformPermission, type PlatformActor } from '../platform-port/permissions.js';
import * as repository from './repository.js';

type Reply<Op extends keyof typeof shareSnapshotResponseSchemas> = Promise<output<(typeof shareSnapshotResponseSchemas)[Op]>>;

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
  const audit = createAuditService(CORE_AUDIT_EVENTS);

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

  async function issue(actor: PlatformActor, input: ShareSnapshotInput): Reply<'issue'> {
    if (!isShareSnapshotInput(input)) return { ok: false, reason: 'invalid' };
    const { menuId, href } = input;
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
      const cutoff = new Date(now());
      await repository.deleteExpiredById(tx, workspaceId, id, cutoff);
      const row = await repository.findLive(tx, workspaceId, id, cutoff);
      if (!row) return unavailable;
      const { menuId, href, issuedAt, expiresAt } = row;
      return { ok: true, value: { menuId, href, issuedAt: issuedAt.getTime(), expiresAt: expiresAt.getTime() } };
    });
  }

  async function revoke(actor: PlatformActor, id: string): Reply<'revoke'> {
    if (!SHARE_SNAPSHOT_ID_PATTERN.test(id)) return unavailable;
    const workspaceId = actor.workspace_id;
    return db.transaction(async (tx) => {
      const isAdmin = await holdsPlatformPermission(checkService, actor, 'console:access', { tx });
      const updated = await repository.revoke(tx, {
        workspaceId, id, actorId: actor.actor_id, isAdmin, cutoff: new Date(now()),
      });
      if (!updated) return unavailable;
      await record(tx, actor, 'revoked', id, updated.menuId);
      return { ok: true, value: null };
    });
  }

  return { issue, open, revoke };
}
