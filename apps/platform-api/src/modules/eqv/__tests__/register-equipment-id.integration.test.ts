// #3448 — integration test of eqv.registerEquipment equipment ID validation through real buildServer and Postgres (port 5439 throwaway DB).
import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { memoryStorage } from '../../../test-support/memory-storage.js';
import { grantCapability } from '../../../test-support/permissions-fixtures.js';
import { toCodeKey } from '../../log-knowledge/domain/code-key.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const TAG = `eqid${randomUUID().replace(/[^a-f]/g, '').slice(0, 6)}`;

interface Person {
  id: string;
  cookie: string;
  csrf: string;
}
interface Answer {
  outcome: string;
  data: unknown;
  fieldErrors?: { path: string[]; code: string }[];
}

const ACCEPTED_IDS = ['PM01', 'pm01Ab', 'A', 'ABCDEFGHIJ'] as const;
const REFUSED_IDS = ['ABCDEFGHIJK', '', 'PHOTO.0103', 'MEM-PHOTO', 'EQ_1', ' PM01', '설비1'] as const;
const DB_CHECK_REFUSED_IDS = ['eq-1', '', 'ABCDEFGHIJK', '설비1'] as const;
const DB_CHECK_VALID_ID = 'EQCHK1';

describe.skipIf(!runIntegration)('eqv.registerEquipment equipment ID rule (#3448)', () => {
  let app: FastifyInstance;
  let dbHandle: DbHandle;
  let migrate: DbHandle;
  const storage = memoryStorage();
  let admin: Person;
  let importer: Person;
  let vendorId: string;
  let modelId: string;
  const actorIds: string[] = [];
  const createdEquipmentIds: string[] = [];
  let n = 0;

  const sql = (text: string, params: unknown[] = []) => migrate.pool.query(text, params);
  const cookieHeader = (cookie: string) => ({ cookie: `${SESSION_COOKIE_NAME}=${cookie}` });
  const resetLimits = () => sql(`delete from core.rate_limits where key like any($1)`, [actorIds.map((id) => `${WORKSPACE_ID}:${id}%`)]);

  async function person(roleLevel: 'admin' | 'developer', ...capabilities: string[]): Promise<Person> {
    const externalId = `${TAG}-${roleLevel}-${n++}`;
    const { id } = await insertActorRow(dbHandle, { workspaceId: WORKSPACE_ID, externalId, roleLevel });
    actorIds.push(id);
    for (const capability of capabilities) await grantCapability(dbHandle, WORKSPACE_ID, id, capability, null, admin?.id ?? id);
    const cookie = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: cookieHeader(cookie) });
    return { id, cookie, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }

  async function register(equipmentId: string): Promise<Answer> {
    await resetLimits();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { 'content-type': 'application/json', ...cookieHeader(importer.cookie), 'x-csrf-token': importer.csrf },
      payload: JSON.stringify({
        action: 'eqv.registerEquipment',
        context: {},
        input: { equipmentId, label: 'Test Equipment', vendorId, modelId },
        idempotencyKey: randomUUID(),
      }),
    });
    expect(res.statusCode).toBe(200);
    return res.json<Answer>();
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle, storage });
    await app.ready();
    admin = await person('admin');
    importer = await person('developer', 'eqv.view', 'eqv.window.import');
    vendorId = (
      await sql(
        `insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id`,
        [WORKSPACE_ID, `${TAG}-v`, toCodeKey(`${TAG}-v`), admin.id],
      )
    ).rows[0].id as string;
    modelId = (
      await sql(
        `insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id`,
        [WORKSPACE_ID, vendorId, `${TAG}-m`, toCodeKey(`${TAG}-m`), admin.id],
      )
    ).rows[0].id as string;
  }, 90_000);

  beforeEach(resetLimits);

  afterAll(async () => {
    if (createdEquipmentIds.length > 0) {
      await sql('delete from eqv.equipment where workspace_id = $1 and equipment_id = any($2)', [WORKSPACE_ID, createdEquipmentIds]);
    }
    await sql('delete from knowledge.equipment_model where workspace_id = $1 and code = $2', [WORKSPACE_ID, `${TAG}-m`]);
    await sql('delete from knowledge.vendor where workspace_id = $1 and code = $2', [WORKSPACE_ID, `${TAG}-v`]);
    await sql('delete from core.idempotency_keys where actor_id = any($1)', [actorIds]);
    for (const [table, column] of [
      ['core.audit_log', 'actor_id'],
      ['permission.permission_grants', 'actor_id'],
      ['permission.permission_denies', 'actor_id'],
      ['core.sessions', 'actor_id'],
      ['core.actors', 'id'],
    ]) {
      await sql(`delete from ${table} where ${column} = any($1)`, [actorIds]);
    }
    await app?.close();
    await dbHandle?.close();
    await migrate?.close();
  });

  it.each(ACCEPTED_IDS)('accepts %j, inserts eqv.equipment and writes one audit row', async (equipmentId) => {
    const answer = await register(equipmentId);
    createdEquipmentIds.push(equipmentId);
    expect(answer).toMatchObject({ outcome: 'ok', data: { equipmentId } });
    const rows = (await sql('select equipment_id from eqv.equipment where workspace_id = $1 and equipment_id = $2', [WORKSPACE_ID, equipmentId])).rows;
    expect(rows).toHaveLength(1);
    const audit = (
      await sql(
        `select event_type, detail from core.audit_log where workspace_id = $1 and subject_type = 'eqv_equipment' and actor_id = $2 and detail->>'equipmentId' = $3`,
        [WORKSPACE_ID, importer.id, equipmentId],
      )
    ).rows;
    expect(audit).toHaveLength(1);
  });

  it.each(REFUSED_IDS)('refuses %j with equipmentId/invalid and writes no equipment or audit row', async (equipmentId) => {
    const answer = await register(equipmentId);
    expect(answer.outcome).toBe('invalid');
    expect(answer.fieldErrors).toEqual([{ path: ['equipmentId'], code: 'invalid' }]);
    const rows = (await sql('select equipment_id from eqv.equipment where workspace_id = $1 and equipment_id = $2', [WORKSPACE_ID, equipmentId])).rows;
    expect(rows).toHaveLength(0);
    const audit = (
      await sql(
        `select event_type from core.audit_log where workspace_id = $1 and subject_type = 'eqv_equipment' and actor_id = $2 and detail->>'equipmentId' = $3`,
        [WORKSPACE_ID, importer.id, equipmentId],
      )
    ).rows;
    expect(audit).toHaveLength(0);
  });

  describe('DB CHECK equipment_equipment_id_check on eqv.equipment (#3468)', () => {
    const directInsert = (equipmentId: string) =>
      sql('insert into eqv.equipment (workspace_id, equipment_id, label, model_id) values ($1, $2, $3, $4)', [WORKSPACE_ID, equipmentId, 'Direct SQL check', modelId]);

    it.each(DB_CHECK_REFUSED_IDS)('refuses direct SQL insert of %j with equipment_equipment_id_check', async (equipmentId) => {
      createdEquipmentIds.push(equipmentId);
      await expect(directInsert(equipmentId)).rejects.toMatchObject({ code: '23514', constraint: 'equipment_equipment_id_check' });
    });

    it('accepts direct SQL insert of a valid equipment_id', async () => {
      createdEquipmentIds.push(DB_CHECK_VALID_ID);
      await directInsert(DB_CHECK_VALID_ID);
      const rows = (await sql('select equipment_id from eqv.equipment where workspace_id = $1 and equipment_id = $2', [WORKSPACE_ID, DB_CHECK_VALID_ID])).rows;
      expect(rows).toEqual([{ equipment_id: DB_CHECK_VALID_ID }]);
    });
  });
});
