// #3763a: per-workspace VI-n issue numbers (trigger, concurrent creates, rollback without gap, multi-workspace backfill),
// nullable comment body_rich_content, and displayNo / stateVersion / allowedTransitions in reads.
// Requires migration 0151_validation_issue_number.sql.

import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { LEGAL_ISSUE_PAIRS, type AllowedTransition } from '../domain/validation-issue-states.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE);

const tag = `VN${randomUUID().slice(0, 8)}`;
const uuid = () => randomUUID();
const sha = 'a'.repeat(64);
const LOCK_OBSERVATION_MS = 3_000;
const LOCK_POLL_INTERVAL_MS = 20;
const tables = [
  'validation_issue_transition',
  'validation_issue_evidence_ref',
  'validation_issue_occurrence',
  'validation_issue_comment',
  'round_comment',
  'validation_issue_event',
  'validation_issue_number',
  'validation_issue',
];

interface Person {
  id: string;
  cookie: string;
  csrf: string;
}
interface Answer {
  outcome: string;
  data: unknown;
  version?: string | null;
}
interface ListRow {
  id: string;
  displayNo: number;
  state: string;
  assigneeActorId: string | null;
}
interface DetailData {
  id: string;
  displayNo: number;
  state: string;
  stateVersion: string;
  allowedTransitions: AllowedTransition[];
}

function loadBackfillStatements(): string[] {
  const dir = new URL('../../../../migrations/', import.meta.url);
  const file = readdirSync(dir).find((f) => f.endsWith('_validation_issue_number.sql'));
  if (!file) throw new Error('migration 0151_validation_issue_number.sql not found');
  const text = readFileSync(new URL(file, dir), 'utf8');
  const match = /-- BACKFILL_ISSUE_NUMBERS begin\n([\s\S]*?)-- BACKFILL_ISSUE_NUMBERS end/.exec(text);
  if (!match?.[1]) throw new Error('BACKFILL_ISSUE_NUMBERS markers not found in migration 0151');
  return match[1]
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
}

describe.skipIf(!runIntegration)('validation issue numbering & detail state reads (#3763a; migration 0151)', () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let viewer: Person;
  let writer: Person;
  let triagerOnly: Person;
  let triagerWithGate: Person;
  let vendorId: string;
  let modelId: string;
  let projectId: string;
  let roundId: string;
  const people: string[] = [];

  const query = (text: string, values: unknown[] = []) => migrate.pool.query(text, values);
  const cookie = (who: Person) => ({ cookie: `${SESSION_COOKIE_NAME}=${who.cookie}` });
  const headers = (who: Person, write = false) => ({
    ...cookie(who),
    ...(write ? { 'x-csrf-token': who.csrf } : {}),
  });

  async function person(roleLevel: 'admin' | 'developer' | 'user' = 'user'): Promise<Person> {
    const externalId = `${tag}-${people.length}`;
    const row = await insertActorRow(db, { workspaceId: WORKSPACE, externalId, roleLevel });
    people.push(row.id);
    const session = await loginAs(app, externalId);
    const who: Person = { id: row.id, cookie: session, csrf: '' };
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: cookie(who) });
    who.csrf = boot.json<{ csrfToken: string }>().csrfToken;
    return who;
  }

  async function grant(who: Person, capability: string) {
    await query(
      'insert into permission.permission_grants (workspace_id,actor_id,capability,granted_by_actor_id) values ($1,$2,$3,$4)',
      [WORKSPACE, who.id, capability, admin.id],
    );
  }

  async function read(endpoint: string, params: Record<string, unknown>, who: Person = viewer) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: headers(who),
      payload: { endpoint: `logLifecycle.${endpoint}`, context: {}, params },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer>();
  }

  async function act(
    action: string,
    input: Record<string, unknown>,
    who: Person = writer,
    expectedVersion?: string,
  ) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: headers(who, true),
      payload: {
        action: `logLifecycle.${action}`,
        context: {},
        input,
        idempotencyKey: uuid(),
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer>();
  }

  async function displayNoOf(issueId: string): Promise<number> {
    const { rows } = await db.pool.query<{ display_no: number }>(
      'select display_no from log_lifecycle.validation_issue_number where workspace_id = $1 and issue_id = $2',
      [WORKSPACE, issueId],
    );
    return defined(rows[0]).display_no;
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: db });
    await app.ready();

    admin = await person('admin');
    viewer = await person('user');
    writer = await person('developer');
    triagerOnly = await person('developer');
    triagerWithGate = await person('developer');
    await grant(writer, 'lifecycle.issue.contribute');
    await grant(triagerOnly, 'lifecycle.issue.triage');
    await grant(triagerWithGate, 'lifecycle.issue.triage');
    await grant(triagerWithGate, 'lifecycle.gate.decide');

    vendorId = String(
      defined(
        (
          await query(
            'insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$3,$2,$4,$4) returning id',
            [WORKSPACE, tag, tag.toLowerCase(), admin.id],
          )
        ).rows[0],
      ).id,
    );
    modelId = String(
      defined(
        (
          await query(
            'insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,created_by,updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id',
            [WORKSPACE, vendorId, tag, tag.toLowerCase(), admin.id],
          )
        ).rows[0],
      ).id,
    );
    projectId = String(
      defined(
        (
          await query(
            "insert into log_lifecycle.development_project (workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,'new',$3,$3,$3) returning id",
            [WORKSPACE, modelId, admin.id],
          )
        ).rows[0],
      ).id,
    );
    roundId = String(
      defined(
        (
          await query(
            "insert into log_lifecycle.validation_round (workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by,closed_by,closed_at) values ($1,$2,1,'registered','closed',$3,$4,$5,$5,$5,now()) returning id",
            [
              WORKSPACE,
              projectId,
              JSON.stringify({ files: [{ fileRef: 'synthetic.log', order: 1, sha256: sha }], sourceOwner: 'synthetic' }),
              sha,
              admin.id,
            ],
          )
        ).rows[0],
      ).id,
    );
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    const c = await migrate.pool.connect();
    try {
      await c.query('begin');
      for (const table of tables) {
        await c.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
      }
      for (const table of tables) {
        const where =
          table === 'round_comment'
            ? 'round_id in (select id from log_lifecycle.validation_round where project_id = $2)'
            : table === 'validation_issue' ||
                table === 'validation_issue_occurrence' ||
                table === 'validation_issue_transition'
              ? 'project_id = $2'
              : table === 'validation_issue_evidence_ref'
                ? 'occurrence_id in (select id from log_lifecycle.validation_issue_occurrence where project_id = $2)'
                : 'issue_id in (select id from log_lifecycle.validation_issue where project_id = $2)';
        await c.query(`delete from log_lifecycle.${table} where workspace_id = $1 and ${where}`, [
          WORKSPACE,
          projectId,
        ]);
      }
      for (const table of tables) {
        await c.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
      }
      await c.query('delete from log_lifecycle.validation_round where project_id = $1', [projectId]);
      await c.query('delete from log_lifecycle.development_project where id = $1', [projectId]);
      await c.query('delete from knowledge.equipment_model where id = $1', [modelId]);
      await c.query('delete from knowledge.vendor where id = $1', [vendorId]);
      for (const [table, column] of [
        ['permission.permission_grants', 'actor_id'],
        ['core.idempotency_keys', 'actor_id'],
        ['core.audit_log', 'actor_id'],
        ['core.sessions', 'actor_id'],
        ['core.actors', 'id'],
      ]) {
        await c.query(`delete from ${table} where ${column} = any($1)`, [people]);
      }
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
    await app?.close();
    await db?.close();
    await migrate.close();
  });

  it('numbers new issues consecutively and returns displayNo, stateVersion and viewer-filtered allowedTransitions', async () => {
    const first = await act('validationIssueRegister', {
      projectId,
      firstRoundId: roundId,
      title: 'Issue one',
      body: 'Body one',
    });
    const second = await act('validationIssueRegister', {
      projectId,
      firstRoundId: roundId,
      title: 'Issue two',
      body: 'Body two',
    });
    expect(first.outcome).toBe('ok');
    expect(second.outcome).toBe('ok');
    const firstId = (first.data as { id: string }).id;
    const secondId = (second.data as { id: string }).id;

    const list = (await read('validationIssues', { projectId })).data as { rows: ListRow[] };
    const row1 = defined(list.rows.find((r) => r.id === firstId));
    const row2 = defined(list.rows.find((r) => r.id === secondId));
    expect(row1.displayNo).toBeGreaterThanOrEqual(1);
    expect(row2.displayNo).toBe(row1.displayNo + 1);

    // Viewer without triage gets [] and stateVersion "0".
    const viewerDetail = (await read('validationIssueDetail', { issueId: firstId }, viewer)).data as DetailData;
    expect(viewerDetail).toMatchObject({
      id: firstId,
      displayNo: row1.displayNo,
      state: 'reported',
      stateVersion: '0',
      allowedTransitions: [],
    });

    // Triager on `reported` gets investigating (reason optional) and dismissed (reason required).
    const triagerReported = (await read('validationIssueDetail', { issueId: firstId }, triagerOnly))
      .data as DetailData;
    expect(triagerReported.allowedTransitions.map((t) => t.toState)).toEqual(['investigating', 'dismissed']);
    expect(triagerReported.allowedTransitions[0]?.requirements.reason).toBe('optional');
    expect(triagerReported.allowedTransitions[1]?.requirements.reason).toBe('required');

    // Move first issue to investigating (seq 1).
    const moved = await act(
      'validationIssueChangeState',
      { issueId: firstId, toState: 'investigating', assigneeActorId: triagerOnly.id },
      triagerOnly,
      '0',
    );
    expect(moved).toMatchObject({ outcome: 'ok', version: '1' });

    // Triage without Gate right omits `waived`; triage + Gate human includes `waived`.
    const withoutGate = (await read('validationIssueDetail', { issueId: firstId }, triagerOnly)).data as DetailData;
    expect(withoutGate.stateVersion).toBe('1');
    expect(withoutGate.allowedTransitions.map((t) => t.toState)).toEqual(
      LEGAL_ISSUE_PAIRS.investigating.filter((s) => s !== 'waived'),
    );

    const withGate = (await read('validationIssueDetail', { issueId: firstId }, triagerWithGate)).data as DetailData;
    expect(withGate.stateVersion).toBe('1');
    expect(withGate.allowedTransitions.map((t) => t.toState)).toEqual([...LEGAL_ISSUE_PAIRS.investigating]);
    const waived = defined(withGate.allowedTransitions.find((t) => t.toState === 'waived'));
    expect(waived.requirements.basisCommentId).toBe('required');

    // Terminal state returns [] even for triage + Gate human.
    const dismissed = await act(
      'validationIssueChangeState',
      { issueId: secondId, toState: 'dismissed', reason: 'Not a defect' },
      triagerWithGate,
      '0',
    );
    expect(dismissed).toMatchObject({ outcome: 'ok', version: '1' });
    const terminalDetail = (await read('validationIssueDetail', { issueId: secondId }, triagerWithGate))
      .data as DetailData;
    expect(terminalDetail).toMatchObject({
      displayNo: row2.displayNo,
      state: 'dismissed',
      stateVersion: '1',
      allowedTransitions: [],
    });
  });

  it('numbers direct inserts as platform_app (previous-backend path) without going through the service', async () => {
    const before = await act('validationIssueRegister', {
      projectId,
      firstRoundId: roundId,
      title: 'Before direct',
      body: 'Body',
    });
    const beforeNo = await displayNoOf((before.data as { id: string }).id);

    const directId = uuid();
    await db.pool.query(
      'insert into log_lifecycle.validation_issue (id, workspace_id, project_id, first_round_id, title, body, reporter_actor_id) values ($1,$2,$3,$4,$5,$6,$7)',
      [directId, WORKSPACE, projectId, roundId, 'Legacy backend insert', 'Body', writer.id],
    );
    expect(await displayNoOf(directId)).toBe(beforeNo + 1);
    const detail = (await read('validationIssueDetail', { issueId: directId })).data as DetailData;
    expect(detail.displayNo).toBe(beforeNo + 1);
  });

  it('assigns consecutive numbers under concurrent transactions and leaves no gap after a rollback', async () => {
    const baseline = await act('validationIssueRegister', {
      projectId,
      firstRoundId: roundId,
      title: 'Concurrency baseline',
      body: 'Body',
    });
    const baseNo = await displayNoOf((baseline.data as { id: string }).id);

    const c1 = await db.pool.connect();
    const c2 = await db.pool.connect();
    const id1 = uuid();
    const id2 = uuid();
    const rolledBackId = uuid();
    const afterRollbackId = uuid();
    let c1InTx = false;
    let c2InTx = false;
    let secondPending: Promise<unknown> | undefined;
    try {
      const pid1 = defined((await c1.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]).pid;
      const pid2 = defined((await c2.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]).pid;

      await c1.query('begin');
      c1InTx = true;
      await c1.query(
        'insert into log_lifecycle.validation_issue (id, workspace_id, project_id, first_round_id, title, body, reporter_actor_id) values ($1,$2,$3,$4,$5,$6,$7)',
        [id1, WORKSPACE, projectId, roundId, 'Concurrent 1', 'Body', writer.id],
      );

      // Second transaction inserts concurrently while c1 holds the counter row lock.
      await c2.query('begin');
      c2InTx = true;
      secondPending = c2.query(
        'insert into log_lifecycle.validation_issue (id, workspace_id, project_id, first_round_id, title, body, reporter_actor_id) values ($1,$2,$3,$4,$5,$6,$7)',
        [id2, WORKSPACE, projectId, roundId, 'Concurrent 2', 'Body', writer.id],
      );

      await vi.waitFor(
        async () => {
          const blocked = await migrate.pool.query<{ blocked: boolean }>(
            'select $1::int = any(pg_blocking_pids($2::int)) as blocked',
            [pid1, pid2],
          );
          expect(defined(blocked.rows[0]).blocked).toBe(true);
        },
        { timeout: LOCK_OBSERVATION_MS, interval: LOCK_POLL_INTERVAL_MS },
      );

      await c1.query('commit');
      c1InTx = false;
      await secondPending;
      secondPending = undefined;
      await c2.query('commit');
      c2InTx = false;

      const [no1, no2] = await Promise.all([displayNoOf(id1), displayNoOf(id2)]);
      expect([no1, no2].sort((a, b) => a - b)).toEqual([baseNo + 1, baseNo + 2]);

      // Rolled-back insert acquires baseNo + 3 in its tx, then rolls back -> next commit still gets baseNo + 3.
      await c1.query('begin');
      c1InTx = true;
      await c1.query(
        'insert into log_lifecycle.validation_issue (id, workspace_id, project_id, first_round_id, title, body, reporter_actor_id) values ($1,$2,$3,$4,$5,$6,$7)',
        [rolledBackId, WORKSPACE, projectId, roundId, 'Rolled back', 'Body', writer.id],
      );
      const pendingNo = defined(
        (
          await c1.query<{ display_no: number }>(
            'select display_no from log_lifecycle.validation_issue_number where issue_id = $1',
            [rolledBackId],
          )
        ).rows[0],
      ).display_no;
      expect(pendingNo).toBe(baseNo + 3);
      await c1.query('rollback');
      c1InTx = false;

      await c2.query(
        'insert into log_lifecycle.validation_issue (id, workspace_id, project_id, first_round_id, title, body, reporter_actor_id) values ($1,$2,$3,$4,$5,$6,$7)',
        [afterRollbackId, WORKSPACE, projectId, roundId, 'After rollback', 'Body', writer.id],
      );
      expect(await displayNoOf(afterRollbackId)).toBe(baseNo + 3);
    } finally {
      let c1Err: unknown;
      let c2Err: unknown;
      try {
        if (c1InTx) {
          try {
            await c1.query('rollback');
          } catch (err) {
            c1Err = err;
          }
        }
        await secondPending?.catch(() => undefined);
        if (c2InTx) {
          try {
            await c2.query('rollback');
          } catch (err) {
            c2Err = err;
          }
        }
      } finally {
        c1.release(c1Err instanceof Error ? c1Err : undefined);
        c2.release(c2Err instanceof Error ? c2Err : undefined);
      }
    }
  });

  it('backfills existing issues per workspace in (created_at, id) order and seeds counters', async () => {
    const backfillStatements = loadBackfillStatements();
    expect(backfillStatements).toHaveLength(2);

    const c = await migrate.pool.connect();
    try {
      await c.query('begin');

      const seedWorkspace = async (label: string) => {
        const wsId = uuid();
        const actorId = uuid();
        await c.query('insert into core.workspaces (id, name) values ($1, $2)', [wsId, `${tag}-${label}`]);
        await c.query(
          "insert into core.actors (id, workspace_id, external_id, email, display_name, role_level) values ($1,$2,$3,$4,$3,'developer')",
          [actorId, wsId, `${tag}-${label}`, `${tag}-${label}@example.test`],
        );
        const vId = String(
          defined(
            (
              await c.query(
                'insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$3,$2,$4,$4) returning id',
                [wsId, `${tag}-${label}`, `${tag}-${label}`.toLowerCase(), actorId],
              )
            ).rows[0],
          ).id,
        );
        const mId = String(
          defined(
            (
              await c.query(
                'insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,created_by,updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id',
                [wsId, vId, `${tag}-${label}`, `${tag}-${label}`.toLowerCase(), actorId],
              )
            ).rows[0],
          ).id,
        );
        const pId = String(
          defined(
            (
              await c.query(
                "insert into log_lifecycle.development_project (workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,'new',$3,$3,$3) returning id",
                [wsId, mId, actorId],
              )
            ).rows[0],
          ).id,
        );
        const rId = String(
          defined(
            (
              await c.query(
                "insert into log_lifecycle.validation_round (workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by,closed_by,closed_at) values ($1,$2,1,'registered','closed',$3,$4,$5,$5,$5,now()) returning id",
                [
                  wsId,
                  pId,
                  JSON.stringify({ files: [{ fileRef: 'synthetic.log', order: 1, sha256: sha }], sourceOwner: 'synthetic' }),
                  sha,
                  actorId,
                ],
              )
            ).rows[0],
          ).id,
        );
        return { wsId, actorId, pId, rId };
      };

      const wsA = await seedWorkspace('wsA');
      const wsB = await seedWorkspace('wsB');

      // a1 has the largest UUID but earliest created_at -> must get 1 (fails if ordered by id alone).
      // a2 and a3 share the exact same created_at -> tie-broken by id ascending (a2 -> 2, a3 -> 3).
      const a1 = 'ffffffff-ffff-4fff-8fff-fffffffffff1';
      const a2 = '00000000-0000-4000-8000-0000000000a2';
      const a3 = '00000000-0000-4000-8000-0000000000a3';
      const b1 = 'ffffffff-ffff-4fff-8fff-fffffffffff2';
      const b2 = '00000000-0000-4000-8000-0000000000b2';

      const insertRaw = (ws: { wsId: string; actorId: string; pId: string; rId: string }, id: string, at: string) =>
        c.query(
          'insert into log_lifecycle.validation_issue (id, workspace_id, project_id, first_round_id, title, body, reporter_actor_id, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz)',
          [id, ws.wsId, ws.pId, ws.rId, `Backfill ${id}`, 'Body', ws.actorId, at],
        );

      // Insert out of chronological order so physical row order differs from (created_at, id).
      await insertRaw(wsA, a3, '2026-01-02T00:00:00Z');
      await insertRaw(wsA, a1, '2026-01-01T00:00:00Z');
      await insertRaw(wsA, a2, '2026-01-02T00:00:00Z');
      await insertRaw(wsB, b2, '2026-01-03T00:00:00Z');
      await insertRaw(wsB, b1, '2026-01-01T00:00:00Z');

      // Reset number + counter tables inside this rolled-back tx, then run migration 0151's literal backfill SQL.
      await c.query('alter table log_lifecycle.validation_issue_number disable trigger validation_issue_number_append_only');
      await c.query('delete from log_lifecycle.validation_issue_number');
      await c.query('delete from log_lifecycle.validation_issue_counter');
      await c.query('alter table log_lifecycle.validation_issue_number enable trigger validation_issue_number_append_only');

      for (const stmt of backfillStatements) {
        await c.query(stmt);
      }

      const aNumbers = (
        await c.query<{ issue_id: string; display_no: number }>(
          'select issue_id, display_no from log_lifecycle.validation_issue_number where workspace_id = $1 order by display_no',
          [wsA.wsId],
        )
      ).rows;
      expect(aNumbers).toEqual([
        { issue_id: a1, display_no: 1 },
        { issue_id: a2, display_no: 2 },
        { issue_id: a3, display_no: 3 },
      ]);

      const bNumbers = (
        await c.query<{ issue_id: string; display_no: number }>(
          'select issue_id, display_no from log_lifecycle.validation_issue_number where workspace_id = $1 order by display_no',
          [wsB.wsId],
        )
      ).rows;
      expect(bNumbers).toEqual([
        { issue_id: b1, display_no: 1 },
        { issue_id: b2, display_no: 2 },
      ]);

      const counters = (
        await c.query<{ workspace_id: string; last_issue_no: number }>(
          'select workspace_id, last_issue_no from log_lifecycle.validation_issue_counter where workspace_id = any($1)',
          [[wsA.wsId, wsB.wsId]],
        )
      ).rows;
      expect(new Map(counters.map((r) => [r.workspace_id, r.last_issue_no]))).toEqual(
        new Map([
          [wsA.wsId, 3],
          [wsB.wsId, 2],
        ]),
      );

      // A new issue inserted after backfill continues at 4 in wsA.
      const a4 = uuid();
      await insertRaw(wsA, a4, '2026-01-04T00:00:00Z');
      const next = defined(
        (
          await c.query<{ display_no: number }>(
            'select display_no from log_lifecycle.validation_issue_number where issue_id = $1',
            [a4],
          )
        ).rows[0],
      ).display_no;
      expect(next).toBe(4);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  it('enforces append-only on validation_issue_number and narrow grants on validation_issue_counter', async () => {
    await expect(db.pool.query('update log_lifecycle.validation_issue_number set display_no = display_no')).rejects.toMatchObject({ code: '42501' });
    await expect(db.pool.query('delete from log_lifecycle.validation_issue_number')).rejects.toMatchObject({ code: '42501' });
    await expect(migrate.pool.query('update log_lifecycle.validation_issue_number set display_no = display_no')).rejects.toMatchObject({ code: '23514' });
    await expect(migrate.pool.query('delete from log_lifecycle.validation_issue_number')).rejects.toMatchObject({ code: '23514' });

    await expect(db.pool.query('delete from log_lifecycle.validation_issue_counter')).rejects.toMatchObject({ code: '42501' });
    await expect(db.pool.query('update log_lifecycle.validation_issue_counter set workspace_id = workspace_id')).rejects.toMatchObject({ code: '42501' });
  });

  it('keeps validation_issue_comment.body_rich_content nullable and writable as jsonb', async () => {
    const created = await act('validationIssueRegister', {
      projectId,
      firstRoundId: roundId,
      title: 'Comment rich column test',
      body: 'Body',
    });
    const issueId = (created.data as { id: string }).id;

    const plain = await act('validationIssueComment', { issueId, body: 'Plain comment' });
    const plainId = (plain.data as { id: string }).id;
    const plainRow = defined(
      (
        await db.pool.query<{ body_rich_content: unknown }>(
          'select body_rich_content from log_lifecycle.validation_issue_comment where id = $1',
          [plainId],
        )
      ).rows[0],
    );
    expect(plainRow.body_rich_content).toBeNull();

    const richId = uuid();
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Rich' }] }] };
    await db.pool.query(
      'insert into log_lifecycle.validation_issue_comment (id, workspace_id, issue_id, author_actor_id, body, body_rich_content) values ($1,$2,$3,$4,$5,$6::jsonb)',
      [richId, WORKSPACE, issueId, writer.id, 'Rich', JSON.stringify(doc)],
    );
    const richRow = defined(
      (
        await db.pool.query<{ body_rich_content: unknown }>(
          'select body_rich_content from log_lifecycle.validation_issue_comment where id = $1',
          [richId],
        )
      ).rows[0],
    );
    expect(richRow.body_rich_content).toEqual(doc);
  });
});
