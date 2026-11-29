import { SHARE_SNAPSHOT_LIVE_LIMIT, SHARE_SNAPSHOT_TTL_MS } from '@ap/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createDb, type DbHandle } from '../../../db/client.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { uid } from '../../../test-support/ids.js';
import { createCheckService } from '../../permissions/check-service.js';
import { createShareSnapshotService } from '../service.js';

const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const workspaceId = process.env.WORKSPACE_ID ?? '';
const initialTime = Date.UTC(2030, 0, 1);
const input = { menuId: 'share-sample', href: '/share-sample?v=1&scopeId=private-condition' };
const unavailable = { ok: false, reason: 'unavailable' };

describe.skipIf(!appUrl || !migrateUrl || !workspaceId)('share snapshot persistence', () => {
  let appDb: DbHandle;
  let migrateDb: DbHandle;
  let service: ReturnType<typeof createShareSnapshotService>;
  let issuer: { actor_id: string; workspace_id: string; role_level: string };
  let clock = initialTime;

  beforeAll(async () => {
    appDb = createDb(appUrl);
    migrateDb = createDb(migrateUrl);
    const { id } = await insertActorRow(migrateDb, {
      workspaceId,
      roleLevel: 'user',
      externalId: uid('it-share-snapshot'),
    });
    issuer = { actor_id: id, workspace_id: workspaceId, role_level: 'user' };
    service = createShareSnapshotService({
      db: appDb.db,
      checkService: createCheckService({ db: appDb.db }),
      now: () => clock,
    });
  });

  beforeEach(() => { clock = initialTime; });

  afterAll(async () => {
    if (issuer) {
      await migrateDb.pool.query('delete from platform.share_snapshots where issuer_id = $1', [issuer.actor_id]);
      await migrateDb.pool.query('delete from core.audit_log where actor_id = $1', [issuer.actor_id]);
      await migrateDb.pool.query('delete from core.actors where id = $1', [issuer.actor_id]);
    }
    await appDb?.close();
    await migrateDb?.close();
  });

  async function issue() {
    const result = await service.issue(issuer, input);
    if (!result.ok) throw new Error(`issue failed: ${result.reason}`);
    return result.value;
  }

  it('deletes the row on open at the exact expiry and does not audit the open', async () => {
    const { id, expiresAt } = await issue();
    expect(expiresAt).toBe(initialTime + SHARE_SNAPSHOT_TTL_MS);
    expect(await service.open(issuer, id)).toEqual({
      ok: true, value: { ...input, issuedAt: initialTime, expiresAt },
    });

    clock = expiresAt;
    expect(await service.open(issuer, id)).toEqual(unavailable);
    expect((await appDb.pool.query('select id from platform.share_snapshots where id = $1', [id])).rowCount).toBe(0);
    const { rows } = await migrateDb.pool.query(
      "select event_type, detail from core.audit_log where actor_id = $1 and detail->>'snapshot_id' = $2",
      [issuer.actor_id, id],
    );
    expect(rows).toEqual([{ event_type: 'share_snapshot_issued', detail: { snapshot_id: id, menu_id: input.menuId } }]);
  });

  it('audits issue and revoke with identifiers only and refuses repeat revocation', async () => {
    const { id } = await issue();
    expect(await service.revoke(issuer, id)).toEqual({ ok: true, value: null });
    expect(await service.revoke(issuer, id)).toEqual(unavailable);
    expect(await service.open(issuer, id)).toEqual(unavailable);
    const { rows } = await migrateDb.pool.query(
      "select event_type, detail, subject_id from core.audit_log where actor_id = $1 and detail->>'snapshot_id' = $2",
      [issuer.actor_id, id],
    );
    expect(new Set(rows.map(row => row.subject_id)).size).toBe(1);
    expect(rows.map(({ event_type, detail }) => ({ event_type, detail }))).toEqual(expect.arrayContaining([
      { event_type: 'share_snapshot_issued', detail: { snapshot_id: id, menu_id: input.menuId } },
      { event_type: 'share_snapshot_revoked', detail: { snapshot_id: id, menu_id: input.menuId } },
    ]));
    expect(rows).toHaveLength(2);
  });

  it('serializes concurrent issues at the live cap and removes expired rows', async () => {
    const expiredId = 'expired000000000';
    const revokedId = 'revoked000000000';
    const start = new Date(clock);
    const finish = new Date(clock + SHARE_SNAPSHOT_TTL_MS);
    await appDb.pool.query(
      `insert into platform.share_snapshots (id, workspace_id, issuer_id, menu_id, href, issued_at, expires_at, revoked_at)
       select lpad(n::text, 16, 'T'), $1::uuid, $2::uuid, $3, $4, $5::timestamptz, $6::timestamptz, null::timestamptz
       from generate_series(1, $7::int) n
       union all select $8, $1, $2, $3, $4, $5, $5, null
       union all select $9, $1, $2, $3, $4, $5, $6, $5`,
      [workspaceId, issuer.actor_id, input.menuId, input.href, start, finish, SHARE_SNAPSHOT_LIVE_LIMIT - 1, expiredId, revokedId],
    );

    const results = await Promise.all([service.issue(issuer, input), service.issue(issuer, input)]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, reason: 'conflict' });
    expect((await appDb.pool.query('select id from platform.share_snapshots where id = $1', [expiredId])).rowCount).toBe(0);
  });
});
