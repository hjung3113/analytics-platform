import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { SESSION_COOKIE_NAME, loginAs } from '../../../test-support/auth.js';
import { insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { defined } from '../../../test-support/defined.js';
import { findingTaskCommands } from '../../../test-support/finding-task-commands.js';
import { insertFindingRow } from '../../../test-support/findings-fixtures.js';
import { type Lock, whileLockHeld } from '../../../test-support/lock-wait.js';
import { grantCapability } from '../../../test-support/permissions-fixtures.js';
import { cleanupSeededWorkspace } from '../../../test-support/seeded-workspace.js';
import { insertTaskRequestRow, insertTaskRow } from '../../../test-support/task-fixtures.js';
import { insertVocDirectly } from '../../../test-support/voc-fixtures.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && process.env.WORKSPACE_ID);
const WORKSPACE_ID = randomUUID();
const PREFIX = `it-1174-detach-${WORKSPACE_ID}`;

describe.skipIf(!runIntegration)('detach and relink (#1174a)', () => {
  let handle: DbHandle;
  let migrate: DbHandle;
  let app: FastifyInstance;
  let admin: string;
  let developer: string;
  const cookies: Record<string, string> = {};

  const headers = (actor = 'admin') => ({ cookie: `${SESSION_COOKIE_NAME}=${cookies[actor]}` });
  const detach = (id: string, actor = 'admin') =>
    app.inject({
      method: 'PATCH',
      url: `/entity-links/${id}`,
      headers: headers(actor),
      payload: { reason: 'Remove execution/evidence' },
    });
  const link = (findingId: string, taskId: string, key: string = randomUUID()) =>
    app.inject({
      method: 'POST',
      url: `/findings/${findingId}/link-task`,
      headers: { ...headers(), 'idempotency-key': key },
      payload: { task_id: taskId },
    });
  async function executionNone(ms: string) {
    const response = await app.inject({
      method: 'GET',
      url: `/findings?managed_system_id=${ms}&execution=none`,
      headers: headers(),
    });
    expect(response.statusCode).toBe(200);
    return response.json<{ items: { id: string }[] }>().items.map((item) => item.id);
  }
  async function fixture(status: 'active' | 'draft' = 'active') {
    const ms = await insertMsDirectly(
      handle,
      WORKSPACE_ID,
      `${PREFIX}-${randomUUID()}`,
      'Detach MS',
    );
    const voc = await insertVocDirectly(handle, WORKSPACE_ID, ms, admin, 'Detach VOC');
    const finding = await insertFindingRow(migrate, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: ms,
      sourceId: voc.id,
      status,
      createdBy: admin,
    });
    const task = await insertTaskRow(migrate, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: ms,
      createdBy: admin,
    });
    return { ms, voc: voc.id, finding: finding.id, task: task.id };
  }
  async function seedLink(
    ms: string,
    sourceType: string,
    sourceId: string,
    targetType: string,
    targetId: string,
    relation: string,
  ) {
    const result = await migrate.pool.query<{ id: string }>(
      `insert into core.entity_links (workspace_id,source_type,source_id,target_type,target_id,relation_type,visibility,status,managed_system_id,created_by)
       values ($1,$2,$3,$4,$5,$6,'internal_only','active',$7,$8) returning id`,
      [WORKSPACE_ID, sourceType, sourceId, targetType, targetId, relation, ms, admin],
    );
    const row = result.rows[0];
    if (!row) throw new Error('seed link missing');
    return row.id;
  }
  async function activeTaskLinks(finding: string) {
    return (
      await handle.pool.query<{ id: string; target_id: string }>(
        `select id,target_id from core.entity_links_app where workspace_id=$1 and source_type='finding' and source_id=$2 and target_type='task' and relation_type='requested_task' and status='active'`,
        [WORKSPACE_ID, finding],
      )
    ).rows;
  }
  async function projection(finding: string) {
    const response = await app.inject({
      method: 'GET',
      url: `/findings/${finding}`,
      headers: headers(),
    });
    expect(response.statusCode).toBe(200);
    return response.json().linked_task_id;
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    handle = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    await migrate.pool.query('insert into core.workspaces (id,name) values ($1,$2)', [
      WORKSPACE_ID,
      PREFIX,
    ]);
    app = await buildServer({ config: { ...loadConfig(), WORKSPACE_ID }, dbHandle: handle });
    await app.ready();
    for (const role of ['admin', 'developer'] as const) {
      const actor = await insertActorRow(handle, {
        workspaceId: WORKSPACE_ID,
        externalId: `${PREFIX}-${role}`,
        roleLevel: role,
      });
      if (role === 'admin') admin = actor.id;
      else developer = actor.id;
      cookies[role] = await loginAs(app, `${PREFIX}-${role}`);
    }
  });
  beforeEach(async () => {
    await handle.pool.query('delete from permission.permission_grants where actor_id=$1', [
      developer,
    ]);
    await handle.pool.query(
      'delete from permission.permission_denies where actor_id=any($1::uuid[])',
      [[admin, developer]],
    );
    await handle.pool.query('delete from core.rate_limits where key=any($1::text[])', [
      [`${WORKSPACE_ID}:${admin}`, `${WORKSPACE_ID}:${developer}`],
    ]);
  });
  afterAll(async () => {
    await app.close();
    await cleanupSeededWorkspace(migrate, WORKSPACE_ID);
    await handle.close();
    await migrate.close();
  });

  it.each(['voc-finding', 'finding-task'] as const)(
    'requires target creation capability for %s detach',
    async (tuple) => {
      const f = await fixture();
      for (const capability of ['voc.read', 'finding.read']) {
        await grantCapability(handle, WORKSPACE_ID, developer, capability, f.ms, admin);
      }
      const id =
        tuple === 'voc-finding'
          ? await seedLink(f.ms, 'voc', f.voc, 'finding', f.finding, 'evidence_of')
          : await seedLink(f.ms, 'finding', f.finding, 'task', f.task, 'requested_task');
      const denied = await detach(id, 'developer');
      expect(denied.statusCode).toBe(404);
      expect(denied.json().code).toBe('not_found.record');
      expect(
        (await handle.pool.query('select status from core.entity_links_app where id=$1', [id]))
          .rows,
      ).toEqual([{ status: 'active' }]);
      expect(
        (
          await migrate.pool.query(
            "select id from core.audit_log where subject_id=$1 and event_type='entity_link.detached'",
            [id],
          )
        ).rows,
      ).toEqual([]);
      await grantCapability(handle, WORKSPACE_ID, developer, 'finding.manage', f.ms, admin);
      const allowed = await detach(id, 'developer');
      expect(allowed.statusCode).toBe(200);
      expect(allowed.json()).toMatchObject({ id, status: 'detached' });
      expect(
        (
          await migrate.pool.query(
            "select id from core.audit_log where subject_id=$1 and event_type='entity_link.detached'",
            [id],
          )
        ).rows,
      ).toHaveLength(1);
      expect((await detach(id, 'developer')).statusCode).toBe(409);
    },
  );

  it('keeps command-only tuples non-disclosing even for an Admin', async () => {
    const f = await fixture();
    const request = await insertTaskRequestRow(migrate, {
      workspaceId: WORKSPACE_ID,
      sourceType: 'voc',
      sourceId: f.voc,
      primaryManagedSystemId: f.ms,
      requesterActorId: admin,
    });
    const id = await seedLink(f.ms, 'voc', f.voc, 'task_request', request.id, 'requested_task');
    const response = await detach(id);
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('not_found.record');
    expect(
      (await handle.pool.query('select status from core.entity_links_app where id=$1', [id])).rows,
    ).toEqual([{ status: 'active' }]);
  });

  it.each(['same', 'different'] as const)(
    're-enters the execution queue after detach and relinks a %s Task with a fresh key',
    async (variant) => {
      const f = await fixture();
      expect((await link(f.finding, f.task)).statusCode).toBe(200);
      expect(await executionNone(f.ms)).not.toContain(f.finding);
      const initial = (await activeTaskLinks(f.finding))[0];
      if (!initial) throw new Error('initial Task link missing');
      expect((await detach(initial.id)).statusCode).toBe(200);
      expect(await projection(f.finding)).toBeNull();
      expect(await executionNone(f.ms)).toContain(f.finding);
      const next =
        variant === 'same'
          ? f.task
          : (
              await insertTaskRow(migrate, {
                workspaceId: WORKSPACE_ID,
                primaryManagedSystemId: f.ms,
                createdBy: admin,
              })
            ).id;
      const response = await link(f.finding, next);
      expect(response.statusCode).toBe(200);
      expect(response.json().linked_task_id).toBe(next);
      const active = await activeTaskLinks(f.finding);
      expect(active).toHaveLength(1);
      expect(active[0]?.target_id).toBe(next);
      expect(active[0]?.id).not.toBe(initial.id);
      expect(await executionNone(f.ms)).not.toContain(f.finding);
      expect((await link(f.finding, next)).statusCode).toBe(200);
      expect(await activeTaskLinks(f.finding)).toEqual(active);
      const other = await insertTaskRow(migrate, {
        workspaceId: WORKSPACE_ID,
        primaryManagedSystemId: f.ms,
        createdBy: admin,
      });
      const rejected = await link(f.finding, other.id);
      expect(rejected.statusCode).toBe(422);
      expect(rejected.json()).toMatchObject({
        code: 'validation.failed',
        detail: { fields: [{ path: ['linked_task_id'], code: 'already_linked' }] },
      });
    },
  );

  it.each(['same', 'different'] as const)(
    'repairs a stale non-null projection when linking a %s Task',
    async (variant) => {
      const f = await fixture();
      await migrate.pool.query('update finding.findings set linked_task_id=$1 where id=$2', [
        f.task,
        f.finding,
      ]);
      const next =
        variant === 'same'
          ? f.task
          : (
              await insertTaskRow(migrate, {
                workspaceId: WORKSPACE_ID,
                primaryManagedSystemId: f.ms,
                createdBy: admin,
              })
            ).id;
      const response = await link(f.finding, next);
      expect(response.statusCode).toBe(200);
      expect(response.json().linked_task_id).toBe(next);
      expect(await projection(f.finding)).toBe(next);
      expect((await activeTaskLinks(f.finding)).map((row) => row.target_id)).toEqual([next]);
    },
  );

  it.each(['draft', 'task-request'] as const)(
    'preserves execution=none exclusion for %s after Task detach',
    async (variant) => {
      const f = await fixture(variant === 'draft' ? 'draft' : 'active');
      if (variant === 'task-request') {
        const request = await insertTaskRequestRow(migrate, {
          workspaceId: WORKSPACE_ID,
          sourceId: f.finding,
          primaryManagedSystemId: f.ms,
          requesterActorId: admin,
        });
        await seedLink(f.ms, 'finding', f.finding, 'task_request', request.id, 'requested_task');
      }
      expect((await link(f.finding, f.task)).statusCode).toBe(200);
      const active = (await activeTaskLinks(f.finding))[0];
      if (!active) throw new Error('Task link missing');
      expect((await detach(active.id)).statusCode).toBe(200);
      expect(await projection(f.finding)).toBeNull();
      expect(await executionNone(f.ms)).not.toContain(f.finding);
    },
  );

  describe('several Tasks of one Finding (#4482)', () => {
    let tasks: ReturnType<typeof findingTaskCommands>;
    const actorIds: string[] = [];
    const recoveryLock: Lock = [
      "SELECT pg_advisory_xact_lock(hashtextextended('recovery-command:' || $1,0))",
      [WORKSPACE_ID],
    ];

    beforeAll(async () => {
      for (const name of ['requester', 'reviewer', 'converter']) {
        const externalId = `${PREFIX}-${name}`;
        const actor = await insertActorRow(handle, {
          workspaceId: WORKSPACE_ID,
          externalId,
          roleLevel: 'admin',
        });
        actorIds.push(actor.id);
        cookies[name] = await loginAs(app, externalId);
      }
      tasks = findingTaskCommands(app, {
        requester: defined(cookies.requester),
        reviewer: defined(cookies.reviewer),
        converter: defined(cookies.converter),
      });
    });
    beforeEach(async () => {
      await handle.pool.query('delete from core.rate_limits where key=any($1::text[])', [
        actorIds.map((id) => `${WORKSPACE_ID}:${id}`),
      ]);
    });

    /** The stored field, the answer of the Finding read, and the Task links, oldest first. */
    async function relation(finding: string) {
      const field = await handle.pool.query<{ linked_task_id: string | null }>(
        'select linked_task_id from finding.findings where id=$1',
        [finding],
      );
      const links = await handle.pool.query<{ target_id: string; status: string }>(
        `select target_id,status from core.entity_links_app where workspace_id=$1 and source_type='finding' and source_id=$2 and target_type='task' and relation_type='requested_task' order by created_at,id`,
        [WORKSPACE_ID, finding],
      );
      const targets = (active: boolean) =>
        links.rows.filter((l) => (l.status === 'active') === active).map((l) => l.target_id);
      return {
        field: defined(field.rows[0]).linked_task_id,
        answer: await projection(finding),
        active: targets(true),
        past: targets(false),
      };
    }
    async function detachTask(finding: string, task: string) {
      const row = (await activeTaskLinks(finding)).find((l) => l.target_id === task);
      const response = await detach(defined(row).id);
      expect(response.statusCode).toBe(200);
      return defined(row).id;
    }
    /** What a Task keeps about its origin: the request column and the active `converted_to` link. */
    async function provenance(task: string) {
      return (
        await handle.pool.query<{ request: string; converted_from: string }>(
          `select t.source_task_request_id as request, l.source_id as converted_from
             from task.tasks t join core.entity_links_app l on l.target_type='task' and l.target_id=t.id
              and l.source_type='task_request' and l.relation_type='converted_to' and l.status='active'
            where t.id=$1`,
          [task],
        )
      ).rows;
    }

    it('keeps the first of two Tasks converted one after the other', async () => {
      const f = await fixture();
      const first = await tasks.convertNew(f.finding);
      const second = await tasks.convertNew(f.finding);
      expect(await relation(f.finding)).toEqual({
        field: first,
        answer: first,
        active: [first, second],
        past: [],
      });
    });

    it('refuses to link either of two linked Tasks again', async () => {
      const f = await fixture();
      const linked = [await tasks.convertNew(f.finding), await tasks.convertNew(f.finding)];
      const before = await relation(f.finding);
      for (const task of linked) {
        const refused = await link(f.finding, task);
        expect(refused.statusCode).toBe(422);
        expect(refused.json().detail.fields).toEqual([
          { path: ['linked_task_id'], code: 'already_linked' },
        ]);
      }
      expect(await relation(f.finding)).toEqual(before);
    });

    it('keeps the Task whose conversion got the lock first when two run at the same time', async () => {
      const f = await fixture();
      const requests = [
        await tasks.approvedRequest(f.finding),
        await tasks.approvedRequest(f.finding),
      ] as const;
      const [first, second] = await whileLockHeld(handle.pool, recoveryLock, async (lock) => {
        const one = tasks.convert(requests[0]);
        await lock.waitForBlocked(1);
        const two = tasks.convert(requests[1]);
        await lock.waitForBlocked(2);
        await lock.release();
        return Promise.all([one, two]);
      });
      expect(await relation(f.finding)).toEqual({
        field: first,
        answer: first,
        active: [first, second],
        past: [],
      });
    });

    it('keeps the lock winner even when the other link has the older creation time', async () => {
      const f = await fixture();
      const early = await tasks.approvedRequest(f.finding);
      const winner = await tasks.approvedRequest(f.finding);
      let markBegun = () => {};
      let openGate = () => {};
      const begun = new Promise<void>((resolve) => (markBegun = resolve));
      const gate = new Promise<void>((resolve) => (openGate = resolve));
      const transaction = handle.db.transaction.bind(handle.db);
      // Holds one conversion between BEGIN, which sets its links' creation time, and its lock.
      const spy = vi.spyOn(handle.db, 'transaction').mockImplementationOnce((work, config) =>
        transaction(async (tx) => {
          markBegun();
          await gate;
          return work(tx);
        }, config),
      );
      const pending = tasks.convert(early);
      try {
        // A conversion that ends before its transaction fails here instead of leaving the test waiting.
        await Promise.race([
          begun,
          pending.then(() => Promise.reject(new Error('converted without a transaction'))),
        ]);
        const chosen = await tasks.convert(winner);
        openGate();
        const older = await pending;
        expect(await relation(f.finding)).toEqual({
          field: chosen,
          answer: chosen,
          active: [older, chosen],
          past: [],
        });
      } finally {
        openGate();
        await Promise.allSettled([pending]);
        spy.mockRestore();
      }
    });

    it('keeps the field when the other link is detached, clears it with the last one and relinks', async () => {
      const f = await fixture();
      const requests = [
        await tasks.approvedRequest(f.finding),
        await tasks.approvedRequest(f.finding),
      ] as const;
      const first = await tasks.convert(requests[0]);
      const second = await tasks.convert(requests[1]);
      const origins = async () => [await provenance(first), await provenance(second)];
      const expected = requests.map((id) => [{ request: id, converted_from: id }]);
      expect(await origins()).toEqual(expected);

      await detachTask(f.finding, second);
      expect(await relation(f.finding)).toEqual({
        field: first,
        answer: first,
        active: [first],
        past: [second],
      });
      expect(await origins()).toEqual(expected);

      await detachTask(f.finding, first);
      expect(await relation(f.finding)).toEqual({
        field: null,
        answer: null,
        active: [],
        past: [first, second],
      });
      expect(await origins()).toEqual(expected);

      expect((await link(f.finding, second)).json()).toMatchObject({ linked_task_id: second });
      expect(await relation(f.finding)).toEqual({
        field: second,
        answer: second,
        active: [second],
        past: [first, second],
      });
    });

    it('moves the field to the remaining Task when its own Task is detached', async () => {
      const f = await fixture();
      const first = await tasks.convertNew(f.finding);
      const second = await tasks.convertNew(f.finding);
      const moved = { field: second, answer: second, active: [second], past: [first] };
      const detached = await detachTask(f.finding, first);
      expect(await relation(f.finding)).toEqual(moved);

      // The detached Task is refused while another is active, and the active one is a no-op.
      expect((await link(f.finding, first)).statusCode).toBe(422);
      const unchanged = await link(f.finding, second);
      expect(unchanged.statusCode).toBe(200);
      expect(unchanged.json().linked_task_id).toBe(second);
      expect(await relation(f.finding)).toEqual(moved);

      const stored = await handle.pool.query(
        'select status,detached_by,detach_reason,detached_at from core.entity_links_app where id=$1',
        [detached],
      );
      expect(stored.rows).toEqual([
        {
          status: 'detached',
          detached_by: admin,
          detach_reason: 'Remove execution/evidence',
          detached_at: expect.any(Date),
        },
      ]);
      const listed = await app.inject({
        method: 'GET',
        url: `/entity-links?source_type=finding&source_id=${f.finding}`,
        headers: headers(),
      });
      const linkedTasks = listed
        .json<{ items: { target_type: string; target_id: string }[] }>()
        .items.filter((item) => item.target_type === 'task')
        .map((item) => item.target_id);
      expect(linkedTasks).toEqual([second]);

      await detachTask(f.finding, second);
      expect(await relation(f.finding)).toEqual({
        field: null,
        answer: null,
        active: [],
        past: [first, second],
      });
    });

    it('moves the field to the oldest remaining Task at each detach, then clears it', async () => {
      const f = await fixture();
      const a = await tasks.convertNew(f.finding);
      const b = await tasks.convertNew(f.finding);
      const c = await tasks.convertNew(f.finding);
      await detachTask(f.finding, a);
      expect(await relation(f.finding)).toEqual({ field: b, answer: b, active: [b, c], past: [a] });
      await detachTask(f.finding, b);
      expect(await relation(f.finding)).toEqual({ field: c, answer: c, active: [c], past: [a, b] });
      await detachTask(f.finding, c);
      expect(await relation(f.finding)).toEqual({
        field: null,
        answer: null,
        active: [],
        past: [a, b, c],
      });
    });

    it.each([
      { detached: 2, end: 'the remaining Task' },
      { detached: 3, end: 'null' },
    ])('ends on $end when $detached of three links are detached at the same time', async ({ detached }) => {
      const f = await fixture();
      const all = [
        await tasks.convertNew(f.finding),
        await tasks.convertNew(f.finding),
        await tasks.convertNew(f.finding),
      ];
      const going = (await activeTaskLinks(f.finding)).filter((l) =>
        all.slice(0, detached).includes(l.target_id),
      );
      const answers = await whileLockHeld(handle.pool, recoveryLock, async (lock) => {
        const pending = Promise.all(going.map((l) => detach(l.id)));
        await lock.waitForBlocked(detached);
        await lock.release();
        return pending;
      });
      expect(answers.map((a) => a.statusCode)).toEqual(going.map(() => 200));
      expect(await relation(f.finding)).toMatchObject({
        field: all[detached] ?? null,
        answer: all[detached] ?? null,
        active: all.slice(detached),
      });
    });

    /** Inserted rows: `count` linked Tasks, oldest first, and a field the commands would not choose. */
    async function inserted(count: number, field: (linked: string[], unlinked: string) => string) {
      const f = await fixture();
      const linked: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const task = await insertTaskRow(migrate, {
          workspaceId: WORKSPACE_ID,
          primaryManagedSystemId: f.ms,
          createdBy: admin,
        });
        await seedLink(f.ms, 'finding', f.finding, 'task', task.id, 'requested_task');
        linked.push(task.id);
      }
      await migrate.pool.query('update finding.findings set linked_task_id=$1 where id=$2', [
        field(linked, f.task),
        f.finding,
      ]);
      return { finding: f.finding, linked };
    }
    async function updatedAt(finding: string) {
      return (
        await handle.pool.query('select updated_at::text from finding.findings where id=$1', [
          finding,
        ])
      ).rows;
    }

    it('keeps a field whose Task is still linked, even when another link is older', async () => {
      const { finding, linked } = await inserted(3, (all) => defined(all[1]));
      const before = await updatedAt(finding);
      await detachTask(finding, defined(linked[2]));
      expect(await relation(finding)).toMatchObject({
        field: linked[1],
        answer: linked[1],
        active: linked.slice(0, 2),
      });
      expect(await updatedAt(finding)).toEqual(before);
    });

    it('corrects an already wrong field at the next detach, by link id when the times are equal', async () => {
      const { finding, linked } = await inserted(3, (_all, unlinked) => unlinked);
      await migrate.pool.query(
        'update core.entity_links set created_at=now() where source_id=$1 and target_id=any($2::uuid[])',
        [finding, linked.slice(1)],
      );
      await detachTask(finding, defined(linked[0]));
      const [lowest] = (await activeTaskLinks(finding)).sort((x, y) => (x.id < y.id ? -1 : 1));
      const expected = defined(lowest).target_id;
      expect(await relation(finding)).toMatchObject({ field: expected, answer: expected });
    });

    it('corrects an already wrong field when the only linked Task is linked again', async () => {
      const { finding, linked } = await inserted(1, (_all, unlinked) => unlinked);
      const task = defined(linked[0]);
      const links = await activeTaskLinks(finding);
      const key = randomUUID();
      const corrected = await link(finding, task, key);
      expect(corrected.statusCode).toBe(200);
      expect(corrected.json().linked_task_id).toBe(task);
      expect(await relation(finding)).toMatchObject({ field: task, answer: task });
      const after = await updatedAt(finding);
      // Neither a replay nor a new key writes again.
      expect((await link(finding, task, key)).json()).toEqual(corrected.json());
      expect((await link(finding, task)).json()).toEqual(corrected.json());
      expect(await updatedAt(finding)).toEqual(after);
      expect(await activeTaskLinks(finding)).toEqual(links);
    });

    it('sets the field without a Task link when the request link was detached before conversion', async () => {
      const f = await fixture();
      const request = await tasks.approvedRequest(f.finding);
      const requestLink = await handle.pool.query<{ id: string }>(
        `select id from core.entity_links_app where source_type='finding' and source_id=$1 and target_type='task_request' and target_id=$2`,
        [f.finding, request],
      );
      expect((await detach(defined(requestLink.rows[0]).id)).statusCode).toBe(200);
      const task = await tasks.convert(request);
      expect(await relation(f.finding)).toEqual({ field: task, answer: task, active: [], past: [] });
      expect(await provenance(task)).toEqual([{ request, converted_from: request }]);
      // The queue reads links, so it offers a Finding whose answer names a Task.
      expect(await executionNone(f.ms)).toContain(f.finding);
    });

    it('changes neither field nor links when the Managed System is archived, and refuses to archive a Finding', async () => {
      const f = await fixture();
      const first = await tasks.convertNew(f.finding);
      const second = await tasks.convertNew(f.finding);
      const before = await relation(f.finding);
      const refused = await app.inject({
        method: 'PATCH',
        url: `/findings/${f.finding}`,
        headers: { ...headers(), 'idempotency-key': randomUUID() },
        payload: { status: 'archived', reason: 'Synthetic reason' },
      });
      expect(refused.statusCode).toBe(422);
      expect(refused.json().detail.fields).toEqual([
        { path: ['status'], code: 'unsupported_target' },
      ]);
      const archived = await app.inject({
        method: 'POST',
        url: `/managed-systems/${f.ms}/archive`,
        headers: { ...headers(), 'idempotency-key': randomUUID() },
        payload: { reason: 'Synthetic reason' },
      });
      expect(archived.statusCode).toBe(200);
      expect(await relation(f.finding)).toEqual(before);
      await detachTask(f.finding, second);
      await detachTask(f.finding, first);
      expect(await relation(f.finding)).toMatchObject({ field: null, answer: null, active: [] });
      expect((await link(f.finding, first)).statusCode).toBe(200);
    });
  });
});
