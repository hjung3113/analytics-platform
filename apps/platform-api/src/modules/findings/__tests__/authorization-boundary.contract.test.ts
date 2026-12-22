import { randomUUID } from 'node:crypto';

import { CAPABILITY_META } from '@ap/feature-shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { referenceEntityLinkProviders } from '../../../composition/reference.js';
import { buildEntityLinkProviders } from '../../../entity-link-providers.js';
import type { HttpError } from '../../../lib/errors.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertDevActor } from '../../../test-support/actor-fixtures.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { uid } from '../../../test-support/ids.js';
import { grantCapability } from '../../../test-support/permissions-fixtures.js';
import { insertTaskRequestRow } from '../../../test-support/task-fixtures.js';
import { insertTaskRow } from '../../../test-support/task-fixtures.js';
import {
  cleanupVocClusterFixtures,
  insertVocClusterRow,
} from '../../../test-support/voc-cluster-fixtures.js';
import { insertVocDirectly } from '../../../test-support/voc-fixtures.js';
import { createAuditService } from '../../core/audit/audit-service.js';
import { createIdempotencyService } from '../../core/idempotency/idempotency-service.js';
import { type EntityLinksService, createEntityLinksService } from '../../entity-links/service.js';
import { createCheckService } from '../../permissions/check-service.js';
import {
  type TaskRequestsService,
  createTaskRequestsService,
} from '../../task-requests/service.js';
import { type TasksService, createTasksService } from '../../tasks/service.js';
import { type VocClustersService, createVocClustersService } from '../../voc-clusters/service.js';
import { type FindingsService, createFindingsService } from '../service.js';
import { insertFindingRow } from './_seed-helpers.js';
import { defined } from '../../../test-support/defined.js';
import { SHIPPED_AUDIT_EVENTS } from '../../../test-support/shipped-audit-events.js';
import { vocFollowUpReader } from '../../voc/follow-up-reader.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL);

if (!runIntegration) {
  console.warn(
    '[authorization-boundary] skipping integration suite — set DATABASE_URL and DATABASE_URL_MIGRATE to run.',
  );
}

type RoleLevel = 'admin' | 'developer' | 'user';
type Actor = { actor_id: string; workspace_id: string; role_level: RoleLevel };

describe.skipIf(!runIntegration)('Finding authorization consumer contract (#169)', () => {
  let dbHandle: DbHandle;
  let migrateHandle: DbHandle;
  let app: FastifyInstance;
  let findingsService: FindingsService;
  let expiringFindingsService: FindingsService;
  let entityLinksService: EntityLinksService;
  let vocClustersService: VocClustersService;
  let tasksService: TasksService;
  let taskRequestsService: TaskRequestsService;
  let applicationNow = new Date('2040-01-01T00:00:00.000Z');
  let reporterCookie = '';

  const workspaceId = randomUUID();
  const actorIds: Record<string, string> = {};
  const managedSystemIds: string[] = [];
  const findingIds: string[] = [];
  const taskIds: string[] = [];
  const taskRequestIds: string[] = [];
  const clusterIds: string[] = [];
  const vocIds: string[] = [];
  const grantIds: string[] = [];
  const ids = {
    activeMs: '',
    archivedMs: '',
    activeFinding: '',
    archivedFinding: '',
    activeTask: '',
    archivedTask: '',
    activeTaskRequest: '',
    archivedTaskRequest: '',
    activeCluster: '',
    activeVoc: '',
    activeEvidenceLink: '',
  };

  function actor(name: string, role_level: RoleLevel): Actor {
    const actor_id = actorIds[name];
    if (!actor_id) throw new Error(`missing fixture actor: ${name}`);
    return { actor_id, workspace_id: workspaceId, role_level };
  }

  async function insertManagedSystem(slug: string, archived = false): Promise<string> {
    const result = await migrateHandle.pool.query<{ id: string }>(
      `insert into core.managed_systems (workspace_id, slug, name, archived_at)
       values ($1, $2, $3, $4)
       returning id`,
      [workspaceId, slug, slug, archived ? new Date('2039-12-01T00:00:00.000Z') : null],
    );
    const id = result.rows[0]?.id;
    if (!id) throw new Error(`seed managed system failed: ${slug}`);
    managedSystemIds.push(id);
    return id;
  }

  async function grant(
    actorId: string,
    capability: 'finding.read' | 'finding.manage',
    managedSystemId: string,
    expiresAt: Date | null = null,
  ): Promise<void> {
    const result = await migrateHandle.pool.query<{ id: string }>(
      `insert into permission.permission_grants (
          workspace_id, actor_id, capability, managed_system_id, expires_at, granted_by_actor_id
        ) values ($1, $2, $3, $4, $5, $6)
        returning id`,
      [workspaceId, actorId, capability, managedSystemId, expiresAt, actorIds.admin],
    );
    const id = result.rows[0]?.id;
    if (!id) throw new Error(`seed grant failed: ${capability}`);
    grantIds.push(id);
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrateHandle = createDb(MIGRATE_URL);
    app = await buildServer({
      config: { ...loadConfig(), WORKSPACE_ID: workspaceId },
      dbHandle,
    });
    await app.ready();
    const auditService = createAuditService(SHIPPED_AUDIT_EVENTS);
    const idempotencyService = createIdempotencyService();
    const checkService = createCheckService({ db: dbHandle.db });
    const expiringCheckService = createCheckService({
      db: dbHandle.db,
      now: () => applicationNow,
    });

    entityLinksService = createEntityLinksService({
      db: dbHandle.db,
      auditService,
      checkService,
      providers: buildEntityLinkProviders({ providers: referenceEntityLinkProviders }),
      vocFollowUp: vocFollowUpReader,
    });
    findingsService = createFindingsService({
      db: dbHandle.db,
      auditService,
      checkService,
      idempotencyService,
      entityLinksService,
    });
    expiringFindingsService = createFindingsService({
      db: dbHandle.db,
      auditService,
      checkService: expiringCheckService,
      idempotencyService,
      entityLinksService,
    });
    vocClustersService = createVocClustersService({
      db: dbHandle.db,
      auditService,
      checkService,
      idempotencyService,
    });
    tasksService = createTasksService({
      db: dbHandle.db,
      auditService,
      checkService,
      idempotencyService,
      notify: async () => {},
      vocReadService: {
        // #378 read seam. Only reached by getTask after every permission
        // gate passes; this suite only asserts rejections, so the stub is
        // never consulted.
        resolveVocReference: async () => ({ visibility_state: 'hidden' }),
      },
    });
    taskRequestsService = createTaskRequestsService({
      db: dbHandle.db,
      auditService,
      checkService,
      idempotencyService,
      notify: async () => {},
    });

    await migrateHandle.pool.query('insert into core.workspaces (id, name) values ($1, $2)', [
      workspaceId,
      'Finding authorization consumer contract',
    ]);

    for (const [name, roleLevel] of [
      ['admin', 'admin'],
      ['scopedDeveloper', 'developer'],
      ['unscopedDeveloper', 'developer'],
      ['userWithGrant', 'user'],
      ['expiringDeveloper', 'developer'],
    ] as const) {
      actorIds[name] = (
        await insertActorRow(migrateHandle, {
          workspaceId,
          externalId: `authorization-boundary-${name}-${workspaceId}`,
          roleLevel,
        })
      ).id;
    }

    const reporter = await insertDevActor(
      dbHandle,
      workspaceId,
      uid('authorization-boundary-reporter'),
    );
    actorIds.reporterWithGrant = reporter.id;
    reporterCookie = await loginAs(app, reporter.externalId);

    ids.activeMs = await insertManagedSystem('authorization-boundary-active');
    ids.archivedMs = await insertManagedSystem('authorization-boundary-archived', true);

    for (const managedSystemId of [ids.activeMs, ids.archivedMs]) {
      await grant(defined(actorIds.scopedDeveloper), 'finding.read', managedSystemId);
      await grant(defined(actorIds.scopedDeveloper), 'finding.manage', managedSystemId);
      await grant(defined(actorIds.userWithGrant), 'finding.read', managedSystemId);
      await grant(defined(actorIds.userWithGrant), 'finding.manage', managedSystemId);
    }
    const grantedBy = actorIds.admin;
    if (!grantedBy) throw new Error('admin actor was not seeded');
    grantIds.push(
      await grantCapability(
        dbHandle,
        workspaceId,
        actorIds.reporterWithGrant,
        'voc.read',
        ids.activeMs,
        grantedBy,
      ),
    );
    grantIds.push(
      await grantCapability(
        dbHandle,
        workspaceId,
        actorIds.reporterWithGrant,
        'finding.read',
        ids.activeMs,
        grantedBy,
      ),
    );
    await grant(
      defined(actorIds.expiringDeveloper),
      'finding.read',
      ids.activeMs,
      new Date('2040-01-01T00:01:00.000Z'),
    );

    ids.activeFinding = (
      await insertFindingRow(migrateHandle, {
        workspaceId,
        primaryManagedSystemId: ids.activeMs,
        sourceId: randomUUID(),
        createdBy: defined(actorIds.admin),
      })
    ).id;
    ids.archivedFinding = (
      await insertFindingRow(migrateHandle, {
        workspaceId,
        primaryManagedSystemId: ids.archivedMs,
        sourceId: randomUUID(),
        createdBy: defined(actorIds.admin),
      })
    ).id;
    findingIds.push(ids.activeFinding, ids.archivedFinding);

    ids.activeTask = (
      await insertTaskRow(migrateHandle, {
        workspaceId,
        primaryManagedSystemId: ids.activeMs,
        createdBy: defined(actorIds.admin),
      })
    ).id;
    ids.archivedTask = (
      await insertTaskRow(migrateHandle, {
        workspaceId,
        primaryManagedSystemId: ids.archivedMs,
        createdBy: defined(actorIds.admin),
      })
    ).id;
    taskIds.push(ids.activeTask, ids.archivedTask);

    ids.activeTaskRequest = (
      await insertTaskRequestRow(migrateHandle, {
        workspaceId,
        sourceId: ids.activeFinding,
        primaryManagedSystemId: ids.activeMs,
        requesterActorId: defined(actorIds.admin),
      })
    ).id;
    ids.archivedTaskRequest = (
      await insertTaskRequestRow(migrateHandle, {
        workspaceId,
        sourceId: ids.archivedFinding,
        primaryManagedSystemId: ids.archivedMs,
        requesterActorId: defined(actorIds.admin),
      })
    ).id;
    taskRequestIds.push(ids.activeTaskRequest, ids.archivedTaskRequest);

    ids.activeCluster = (
      await insertVocClusterRow(migrateHandle, {
        workspaceId,
        primaryManagedSystemId: ids.activeMs,
        createdBy: defined(actorIds.admin),
      })
    ).id;
    clusterIds.push(ids.activeCluster);

    ids.activeVoc = (
      await insertVocDirectly(
        migrateHandle,
        workspaceId,
        ids.activeMs,
        defined(actorIds.reporterWithGrant),
        'Finding authorization boundary evidence VOC',
      )
    ).id;
    vocIds.push(ids.activeVoc);

    const links = await migrateHandle.pool.query<{
      id: string;
      relation_type: string;
    }>(
      `insert into core.entity_links (
          workspace_id, source_type, source_id, target_type, target_id,
          relation_type, visibility, status, managed_system_id, created_by
        ) values
          ($1, 'finding', $2, 'task', $3, 'requested_task', 'internal_only', 'active', $4, $5),
          ($1, 'finding', $6, 'task', $7, 'requested_task', 'internal_only', 'active', $8, $5),
          ($1, 'voc', $9, 'finding', $2, 'evidence_of', 'internal_only', 'active', $4, $5)
        returning id, relation_type`,
      [
        workspaceId,
        ids.activeFinding,
        ids.activeTask,
        ids.activeMs,
        actorIds.admin,
        ids.archivedFinding,
        ids.archivedTask,
        ids.archivedMs,
        ids.activeVoc,
      ],
    );
    ids.activeEvidenceLink =
      links.rows.find((row) => row.relation_type === 'evidence_of')?.id ?? '';
    if (!ids.activeEvidenceLink) throw new Error('missing evidence_of fixture link');
  });

  afterAll(async () => {
    if (migrateHandle) {
      await migrateHandle.pool.query('delete from core.entity_links where workspace_id = $1', [
        workspaceId,
      ]);
      await migrateHandle.pool.query('delete from task.tasks where id = any($1::uuid[])', [
        taskIds,
      ]);
      await migrateHandle.pool.query(
        'delete from task_request.task_requests where id = any($1::uuid[])',
        [taskRequestIds],
      );
      await cleanupVocClusterFixtures(migrateHandle, {
        workspaceId,
        actorIds: Object.values(actorIds),
        managedSystemIds,
        clusterIds,
        findingIds,
        vocIds,
        permissionGrantIds: grantIds,
        deleteWorkspace: true,
      });
    }
    await app?.close();
    await dbHandle?.close();
    await migrateHandle?.close();
  });

  it('projects new and duplicate link responses with the same visibility as listing for a manage-only User', async () => {
    const createdActor = await insertActorRow(migrateHandle, {
      workspaceId, externalId: `authorization-boundary-manage-only-${workspaceId}`, roleLevel: 'user',
    });
    actorIds.manageOnly = createdActor.id;
    await grant(createdActor.id, 'finding.manage', ids.activeMs);
    const voc = await insertVocDirectly(migrateHandle, workspaceId, ids.activeMs, createdActor.id, 'Synthetic private link source');
    vocIds.push(voc.id);
    const caller = actor('manageOnly', 'user');
    for (const status of [201, 200]) {
      const result = await entityLinksService.createLink({
        actor: caller, source: { type: 'voc', id: voc.id },
        target: { type: 'finding', id: ids.activeFinding }, relation_type: 'evidence_of',
      });
      expect(result.status).toBe(status);
      expect(result.link.visibility_state).toBe('hidden');
      expect(result.link).not.toHaveProperty('target_summary');
      expect(result.link).not.toHaveProperty('source_summary');
      expect(result.link).not.toHaveProperty('target_id');
      const list = await entityLinksService.listLinks({ actor: caller, endpoint: { type: 'voc', id: voc.id } });
      expect(list.find((entry) => entry.id === result.link.id)).toEqual(result.link);
    }
  });

  it.each([
    { owner_actor_id: null, owner_team_id: null },
    { status: 'draft' as const },
    { status: 'not_actionable' as const },
  ])('returns only mutation metadata to a User without Finding read for %j', async (input) => {
    const finding = await insertFindingRow(migrateHandle, {
      workspaceId, primaryManagedSystemId: ids.activeMs, sourceId: randomUUID(), createdBy: defined(actorIds.admin),
    });
    findingIds.push(finding.id);
    const args = {
      actor: actor('userWithGrant', 'user'), findingId: finding.id, input,
      idempotencyKey: randomUUID(), requestHash: randomUUID(),
    };
    const result = await findingsService.patchFinding(args);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ id: finding.id, updated_at: expect.any(String) });
    expect(await findingsService.patchFinding(args)).toEqual(result);
  });

  it('redacts a cached full Finding response after read permission is revoked', async () => {
    const finding = await insertFindingRow(migrateHandle, {
      workspaceId, primaryManagedSystemId: ids.activeMs, sourceId: randomUUID(), createdBy: defined(actorIds.admin),
    });
    findingIds.push(finding.id);
    const createdActor = await insertActorRow(migrateHandle, {
      workspaceId, externalId: `authorization-boundary-replay-${workspaceId}`, roleLevel: 'developer',
    });
    actorIds.replay = createdActor.id;
    await grant(createdActor.id, 'finding.manage', ids.activeMs);
    await grant(createdActor.id, 'finding.read', ids.activeMs);
    const args = { actor: actor('replay', 'developer'), findingId: finding.id,
      input: { status: 'not_actionable' as const }, idempotencyKey: randomUUID(), requestHash: randomUUID() };
    expect((await findingsService.patchFinding(args)).body).toHaveProperty('title');
    await migrateHandle.pool.query("delete from permission.permission_grants where actor_id = $1 and capability = 'finding.read'", [createdActor.id]);
    const replay = await findingsService.patchFinding(args);
    expect(replay.body).toEqual({ id: finding.id, updated_at: expect.any(String) });
    await migrateHandle.pool.query("delete from permission.permission_grants where actor_id = $1 and capability = 'finding.manage'", [createdActor.id]);
    await expect(findingsService.patchFinding(args)).rejects.toMatchObject({ code: 'permission.denied' });
  });

  it('keeps the Finding list gate aligned with the advertised screen role floor', async () => {
    const { screenRoleFloor } = CAPABILITY_META['finding.read'];
    expect(screenRoleFloor).toBe('developer');
    expect(CAPABILITY_META['finding.manage'].screenRoleFloor).toBe(screenRoleFloor);

    await expect(
      findingsService.listFindings({ actor: actor('userWithGrant', 'user') }),
    ).rejects.toMatchObject({
      code: 'permission.denied',
      detail: { reason: 'role_required', minimum_role: screenRoleFloor },
    });
    await expect(
      findingsService.listFindings({ actor: actor('scopedDeveloper', 'developer') }),
    ).resolves.toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id: ids.activeFinding })]),
    });
  });

  it('uses the real Finding single-read consumer and its injected application clock', async () => {
    await expect(
      findingsService.getFinding({
        actor: actor('userWithGrant', 'user'),
        findingId: ids.activeFinding,
      }),
    ).rejects.toMatchObject({
      code: 'permission.denied',
    } satisfies Partial<HttpError>);
    await expect(
      findingsService.getFinding({
        actor: actor('unscopedDeveloper', 'developer'),
        findingId: ids.activeFinding,
      }),
    ).rejects.toMatchObject({
      code: 'permission.denied',
    } satisfies Partial<HttpError>);
    await expect(
      findingsService.getFinding({
        actor: actor('scopedDeveloper', 'developer'),
        findingId: ids.activeFinding,
      }),
    ).resolves.toMatchObject({ id: ids.activeFinding });
    await expect(
      findingsService.getFinding({
        actor: actor('scopedDeveloper', 'developer'),
        findingId: ids.archivedFinding,
      }),
    ).resolves.toMatchObject({ id: ids.archivedFinding });

    applicationNow = new Date('2040-01-01T00:00:00.000Z');
    await expect(
      expiringFindingsService.getFinding({
        actor: actor('expiringDeveloper', 'developer'),
        findingId: ids.activeFinding,
      }),
    ).resolves.toMatchObject({ id: ids.activeFinding });
    applicationNow = new Date('2040-01-01T00:02:00.000Z');
    await expect(
      expiringFindingsService.getFinding({
        actor: actor('expiringDeveloper', 'developer'),
        findingId: ids.activeFinding,
      }),
    ).rejects.toMatchObject({
      code: 'permission.denied',
    } satisfies Partial<HttpError>);
  });

  it('keeps explicit-grant reporter visibility through Entity Links consumers', async () => {
    const targetQuery = `?target_type=finding&target_id=${ids.activeFinding}`;
    const reporterList = await app.inject({
      method: 'GET',
      url: `/entity-links${targetQuery}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${reporterCookie}` },
    });
    expect(reporterList.statusCode).toBe(200);
    expect(
      reporterList
        .json<{ items: Array<Record<string, unknown>> }>()
        .items.find((item) => item.id === ids.activeEvidenceLink),
    ).toMatchObject({
      source_type: 'voc',
      source_id: ids.activeVoc,
      target_type: 'finding',
      target_id: ids.activeFinding,
      relation_type: 'evidence_of',
      visibility_state: 'allowed',
    });
    await expect(
      entityLinksService.listLinks({
        actor: actor('unscopedDeveloper', 'developer'),
        endpoint: { type: 'finding', id: ids.activeFinding },
        side: 'target',
      }),
    ).rejects.toMatchObject({
      code: 'not_found.record',
    } satisfies Partial<HttpError>);
    await expect(
      entityLinksService.listLinks({
        actor: actor('scopedDeveloper', 'developer'),
        endpoint: { type: 'finding', id: ids.activeFinding },
      }),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source_id: ids.activeFinding,
          relation_type: 'requested_task',
        }),
      ]),
    );
    await expect(
      entityLinksService.listLinks({
        actor: actor('scopedDeveloper', 'developer'),
        endpoint: { type: 'finding', id: ids.archivedFinding },
      }),
    ).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ source_id: ids.archivedFinding })]),
    );
  });

  it('keeps VOC Cluster on its intentional role-gated list-scope consumer', async () => {
    await expect(
      vocClustersService.getCluster({
        actor: actor('userWithGrant', 'user'),
        clusterId: ids.activeCluster,
      }),
    ).rejects.toMatchObject({
      code: 'not_found.record',
    } satisfies Partial<HttpError>);
    await expect(
      vocClustersService.getCluster({
        actor: actor('unscopedDeveloper', 'developer'),
        clusterId: ids.activeCluster,
      }),
    ).rejects.toMatchObject({
      code: 'not_found.record',
    } satisfies Partial<HttpError>);
    await expect(
      vocClustersService.getCluster({
        actor: actor('scopedDeveloper', 'developer'),
        clusterId: ids.activeCluster,
      }),
    ).resolves.toMatchObject({ id: ids.activeCluster });
  });

  it('enforces role-gated Task point reads before delegated Finding manage decisions', async () => {
    await expect(
      tasksService.getTask({
        actor: actor('userWithGrant', 'user'),
        taskId: ids.activeTask,
      }),
    ).rejects.toMatchObject({
      code: 'permission.denied',
    } satisfies Partial<HttpError>);
    await expect(
      tasksService.getTask({
        actor: actor('unscopedDeveloper', 'developer'),
        taskId: ids.activeTask,
      }),
    ).rejects.toMatchObject({
      code: 'permission.denied',
    } satisfies Partial<HttpError>);
    await expect(
      tasksService.getTask({
        actor: actor('scopedDeveloper', 'developer'),
        taskId: ids.activeTask,
      }),
    ).resolves.toMatchObject({ id: ids.activeTask });
    await expect(
      tasksService.getTask({
        actor: actor('scopedDeveloper', 'developer'),
        taskId: ids.archivedTask,
      }),
    ).resolves.toMatchObject({ id: ids.archivedTask });
  });

  it('enforces Task Request consumer role gates and preserves archived point decisions', async () => {
    await expect(
      taskRequestsService.listTaskRequests({
        actor: actor('userWithGrant', 'user'),
      }),
    ).rejects.toMatchObject({
      code: 'permission.denied',
    } satisfies Partial<HttpError>);
    await expect(
      taskRequestsService.listTaskRequests({
        actor: actor('unscopedDeveloper', 'developer'),
      }),
    ).resolves.toMatchObject({ items: [], page: { has_more: false, total: 0 } });
    await expect(
      taskRequestsService.listTaskRequests({
        actor: actor('scopedDeveloper', 'developer'),
      }),
    ).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: ids.activeTaskRequest }),
        expect.objectContaining({ id: ids.archivedTaskRequest }),
      ]),
    });
  });

  it('locks the user-with-grant policy matrix for every Finding authorization consumer', async () => {
    const userWithGrant = actor('userWithGrant', 'user');
    const matrix = [
      [
        'entity-links',
        async () => {
          const targetQuery = `?target_type=finding&target_id=${ids.activeFinding}`;
          const reporterList = await app.inject({
            method: 'GET',
            url: `/entity-links${targetQuery}`,
            headers: { cookie: `${SESSION_COOKIE_NAME}=${reporterCookie}` },
          });
          expect(reporterList.statusCode).toBe(200);
          expect(
            reporterList
              .json<{ items: Array<Record<string, unknown>> }>()
              .items.find((item) => item.id === ids.activeEvidenceLink),
          ).toMatchObject({
            source_type: 'voc',
            source_id: ids.activeVoc,
            target_type: 'finding',
            target_id: ids.activeFinding,
            relation_type: 'evidence_of',
            visibility_state: 'allowed',
          });
        },
      ],
      [
        'voc-clusters',
        () =>
          expect(
            vocClustersService.getCluster({ actor: userWithGrant, clusterId: ids.activeCluster }),
          ).rejects.toMatchObject({ code: 'not_found.record' } satisfies Partial<HttpError>),
      ],
      [
        'tasks',
        () =>
          expect(
            tasksService.getTask({ actor: userWithGrant, taskId: ids.activeTask }),
          ).rejects.toMatchObject({ code: 'permission.denied' } satisfies Partial<HttpError>),
      ],
      [
        'task-requests',
        () =>
          expect(
            taskRequestsService.listTaskRequests({ actor: userWithGrant }),
          ).rejects.toMatchObject({ code: 'permission.denied' } satisfies Partial<HttpError>),
      ],
    ] as const;

    expect(matrix.map(([surface]) => surface)).toEqual([
      'entity-links',
      'voc-clusters',
      'tasks',
      'task-requests',
    ]);
    for (const [, exercise] of matrix) await exercise();
  });
});
