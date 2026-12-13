import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { dbOnClient } from '../../../db/client.js';
import { createCheckService } from '../../permissions/check-service.js';
import { createShareSnapshotService, unavailable } from '../service.js';

const actor = { actor_id: 'actor', workspace_id: 'workspace', role_level: 'user' as const };
const id = '0123456789abcdef';
const menuId = 'report';
const href = '/report?v=1';
const issuedAt = '2030-01-01T00:00:00.000Z';
const cutoff = '2030-01-02T00:00:00.000Z';
const liveUntil = '2030-02-01T00:00:00.000Z';

describe('share snapshot statement paths', () => {
  it.each(['unknown', 'foreign', 'revoked', 'expired', 'non-issuer'] as const)(
    'executes the same scoped statements for a %s snapshot',
    async scenario => {
      const trace: [sql: string, params: unknown[]][] = [];
      const query = vi.fn(async (statement: { text: string }, params: unknown[] = []) => {
        const sql = statement.text;
        trace.push([sql, params]);
        const expiresAt = scenario === 'expired' ? cutoff : liveUntil;
        const revokedAt = scenario === 'revoked' ? cutoff : null;
        if (sql.startsWith('select') && sql.includes('for update') && scenario !== 'unknown' && scenario !== 'foreign') {
          return { rows: [[id, actor.workspace_id, menuId, href, 'issuer', issuedAt, expiresAt, revokedAt]] };
        }
        if (sql.startsWith('select') && scenario === 'non-issuer') {
          return { rows: [[menuId, href, issuedAt, expiresAt]] };
        }
        return { rows: [] };
      });
      const db = dbOnClient({ query } as unknown as PoolClient);
      const checkService = createCheckService({ db });
      vi.spyOn(checkService, 'checkCapability').mockImplementation(async (_actor, capability, scope, options) => {
        expect(options?.tx).toBeDefined();
        trace.push(['permission', [capability, scope]]);
        return { allow: false, reason: 'no_grant', requestable: null };
      });
      const service = createShareSnapshotService({ db, checkService, now: () => Date.parse(cutoff) });

      expect(await service.open(actor, id)).toEqual(scenario === 'non-issuer'
        ? { ok: true, value: { menuId, href, issuedAt: Date.parse(issuedAt), expiresAt: Date.parse(liveUntil) } }
        : unavailable);
      const scopedId = (workspace: string, target: string) =>
        `"platform"."share_snapshots"."workspace_id" = ${workspace} and "platform"."share_snapshots"."id" = ${target}`;
      const live = '"platform"."share_snapshots"."revoked_at" is null and "platform"."share_snapshots"."expires_at" >';
      expect.soft(trace.splice(0)).toEqual([
        ['begin', []],
        [`delete from "platform"."share_snapshots" where ((${scopedId('$1', '$2')}) and "platform"."share_snapshots"."expires_at" <= $3)`,
          [actor.workspace_id, id, cutoff]],
        [`select "menu_id", "href", "issued_at", "expires_at" from "platform"."share_snapshots" where ((${scopedId('$1', '$2')}) and (${live} $3))`,
          [actor.workspace_id, id, cutoff]],
        ['commit', []],
      ]);

      expect(await service.revoke(actor, id)).toEqual(unavailable);
      expect(trace).toEqual([
        ['begin', []],
        ['permission', ['workspace.admin', { workspace_id: actor.workspace_id }]],
        [
          'update "platform"."share_snapshots" set "revoked_at" = $1 where '
          + `((${scopedId('$2', '$3')}) and (${live} $4) and ("platform"."share_snapshots"."issuer_id" = $5 or $6::boolean)) returning "menu_id"`,
          [cutoff, actor.workspace_id, id, cutoff, actor.actor_id, false],
        ],
        ['commit', []],
      ]);
    },
  );
});
