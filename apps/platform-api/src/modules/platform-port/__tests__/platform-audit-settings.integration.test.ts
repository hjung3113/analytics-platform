// #4039: `auditTrail` releases before/after values of judged settings fields, and nothing else
// (platform ADR-0069 decision 6). Needs migration 0180. Each test reads by its own actor's external_id.

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { COVERAGE_METRIC_IDS } from '@ap/feature-shared';
import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { insertTeamDirectly } from '../../../test-support/core-fixtures.js';
import { uid } from '../../../test-support/ids.js';
import { platformAuditEvents } from '../../core/audit/platform-audit-projection.js';
import type { UpdateAnalyticsAreaBody } from '../../analytics-areas/analytics-area-service.js';
import type { UpdateManagedSystemBody } from '../../managed-systems/managed-system-service.js';
import type { UpdateWorkspaceSettingsBody } from '../../workspace-settings/service.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const PREFIX = uid('it-audit-settings');

// Every editable settings field carries a release judgement. `satisfies` fails typecheck when an
// update body gains a field, and the exact `changes` below fail when SQL and judgement disagree.
type Judgement = 'released' | 'withheld';
const SYSTEM_FIELDS = {
  expected_updated_at: 'withheld', // concurrency precondition, never stored in audit changes
  name: 'released',
  external_key: 'withheld', // free text: can hold a connection string
  default_owner_actor_id: 'released',
  default_owner_team_id: 'released',
  default_reviewer_actor_id: 'released',
  default_reviewer_team_id: 'released',
  voc_create_mode: 'released',
} satisfies Record<keyof UpdateManagedSystemBody, Judgement>;
const AREA_FIELDS = {
  name: 'released',
  owner_team_id: 'released',
} satisfies Record<keyof UpdateAnalyticsAreaBody, Judgement>;
const WORKSPACE_FIELDS = {
  voc_cluster_suggestions_enabled: 'released',
  coverage_thresholds: 'released',
  permission_self_approval: 'released',
  survey_anonymity_threshold: 'released',
} satisfies Record<keyof UpdateWorkspaceSettingsBody, Judgement>;

type Item = { id: string; changes?: Record<string, [string | null, string | null]> };

const released = (fields: Record<string, Judgement>) =>
  Object.keys(fields)
    .filter((key) => fields[key] === 'released')
    .sort();

describe.skipIf(!runIntegration)('platform audit settings changes (#4039)', () => {
  let dbHandle: DbHandle;
  let migrateHandle: DbHandle;
  let app: FastifyInstance;
  let adminCookie = '';
  const actorIds: string[] = [];
  const teamIds: string[] = [];
  let n = 0;

  async function newActor(displayName?: string, login?: string) {
    const externalId = `${PREFIX}-${n++}`;
    const { id } = await insertActorRow(dbHandle, {
      workspaceId: WORKSPACE_ID,
      externalId,
      email: `${login ?? externalId}@example.com`,
      displayName: displayName ?? externalId,
      roleLevel: 'user',
    });
    actorIds.push(id);
    return { id, externalId };
  }

  async function newTeam(name: string) {
    const id = await insertTeamDirectly(migrateHandle, WORKSPACE_ID, name);
    teamIds.push(id);
    return id;
  }

  async function seed(
    writerId: string,
    eventType: string,
    subjectType: string,
    detail: Record<string, unknown>,
  ) {
    const res = await migrateHandle.pool.query<{ id: string }>(
      `insert into core.audit_log
         (id, workspace_id, actor_id, event_type, subject_type, subject_id, summary, detail)
       values (gen_random_uuid(), $1, $2, $3, $4, $5, 'secret summary', $6::jsonb) returning id`,
      [
        WORKSPACE_ID,
        writerId,
        eventType,
        subjectType,
        randomUUID(),
        JSON.stringify({ reason: 'secret reason', ...detail }),
      ],
    );
    return res.rows[0]?.id as string;
  }

  async function search(actorExternalId: string, extra: Record<string, unknown> = {}) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/platform/audit-trail/search',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
      payload: { actor: actorExternalId, pageSize: 100, ...extra },
    });
    expect(res.statusCode).toBe(200);
    const items = res.json<{ data: { items: Item[] } | null }>().data?.items ?? [];
    return { items, byId: new Map(items.map((i) => [i.id, i])), body: res.body };
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrateHandle = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle });
    await app.ready();
    const externalId = `${PREFIX}-admin`;
    const { id } = await insertActorRow(dbHandle, {
      workspaceId: WORKSPACE_ID,
      externalId,
      email: `${externalId}@example.com`,
      displayName: 'Audit settings admin',
      roleLevel: 'admin',
    });
    actorIds.push(id);
    adminCookie = await loginAs(app, externalId);
  });

  afterAll(async () => {
    await migrateHandle.pool.query('delete from core.audit_log where actor_id = any($1)', [
      actorIds,
    ]);
    await migrateHandle.pool.query('delete from core.sessions where actor_id = any($1)', [actorIds]);
    await migrateHandle.pool.query('delete from core.teams where id = any($1)', [teamIds]);
    await migrateHandle.pool.query('delete from core.actors where id = any($1)', [actorIds]);
    await app.close();
    await dbHandle.close();
    await migrateHandle.close();
  });

  it('releases exactly the judged fields of the three settings events', async () => {
    const writer = await newActor();
    const pair = (from: string | null, to: string | null) => ({ from, to });
    const change = (fields: Record<string, Judgement>) => ({
      ...Object.fromEntries(Object.keys(fields).map((k) => [k, pair(`old ${k}`, `new ${k}`)])),
      secret_field: pair('secret old', 'secret new'),
    });
    const system = await seed(writer.id, 'managed_system_updated', 'managed_system', {
      changes: change(SYSTEM_FIELDS),
    });
    const area = await seed(writer.id, 'analytics_area_updated', 'analytics_area', {
      changes: change(AREA_FIELDS),
    });
    const thresholds = Object.fromEntries(
      COVERAGE_METRIC_IDS.map((id) => [
        id,
        {
          from: { good_min_percent: 80, warn_min_percent: 50 },
          to: { good_min_percent: 90, warn_min_percent: 50 },
        },
      ]),
    );
    const workspace = await seed(writer.id, 'workspace_settings_updated', 'workspace', {
      changes: {
        voc_cluster_suggestions_enabled: { from: false, to: true },
        permission_self_approval: { from: 'allowed', to: 'forbidden' },
        survey_anonymity_threshold: { from: 5, to: 10 },
        coverage_thresholds: thresholds,
        secret_field: pair('secret old', 'secret new'),
      },
    });

    const { byId, body } = await search(writer.externalId);

    const fieldValues = (fields: Record<string, Judgement>) =>
      Object.fromEntries(released(fields).map((k) => [k, [`old ${k}`, `new ${k}`]]));
    expect(byId.get(system)?.changes).toEqual(fieldValues(SYSTEM_FIELDS));
    expect(byId.get(area)?.changes).toEqual(fieldValues(AREA_FIELDS));
    // Only the value that moved; one entry per metric.
    expect(byId.get(workspace)?.changes).toEqual({
      voc_cluster_suggestions_enabled: ['false', 'true'],
      permission_self_approval: ['allowed', 'forbidden'],
      survey_anonymity_threshold: ['5', '10'],
      ...Object.fromEntries(
        COVERAGE_METRIC_IDS.map((id) => [
          `coverage_thresholds.${id}.good_min_percent`,
          ['80', '90'],
        ]),
      ),
    });
    expect(
      [
        ...new Set(
          Object.keys(byId.get(workspace)?.changes ?? {}).map((k) => k.split('.')[0] as string),
        ),
      ].sort(),
    ).toEqual(released(WORKSPACE_FIELDS));
    expect(body).not.toMatch(/secret|external_key|summary|detail|reason/);
  });

  it('gives no values for any other event, a mismatched subject, a non-scalar or a sensitive row', async () => {
    const writer = await newActor();
    const changes = { name: { from: 'secret old', to: 'secret new' } };
    await seed(writer.id, 'managed_system_registered', 'managed_system', { name: 'secret', changes });
    await seed(writer.id, 'managed_system_archived', 'managed_system', { changes });
    await seed(writer.id, 'analytics_area_registered', 'analytics_area', { changes });
    await seed(writer.id, 'voc_triage_committed', 'voc', { changes });
    await seed(writer.id, 'managed_system_updated', 'analytics_area', { changes });
    await seed(writer.id, 'managed_system_updated', 'managed_system', {
      changes: {
        name: { from: { secret: 'x' }, to: 'secret new' },
        voc_create_mode: { to: 'secret only' },
      },
    });
    await seed(writer.id, 'managed_system_updated', 'managed_system', {
      changes: { external_key: { from: 'secret old', to: 'secret new' } },
    });
    const sensitive = await seed(writer.id, 'managed_system_updated', 'managed_system', {
      sensitive: true,
      changes,
    });

    const { items, byId, body } = await search(writer.externalId);

    expect(items).toHaveLength(7);
    expect(byId.has(sensitive)).toBe(false);
    for (const item of items) expect(item).not.toHaveProperty('changes');
    expect(body).not.toMatch(/secret/);
  });

  it('names actors and teams of this workspace when labels are asked for', async () => {
    const writer = await newActor();
    const ann = await newActor(`${PREFIX} Ann`);
    const twinA = await newActor(`${PREFIX} Twin`, `${PREFIX}.first`);
    const twinB = await newActor(`${PREFIX} Twin`, `${PREFIX}.second`);
    const teamA = await newTeam(`${PREFIX} Ops`);
    const unknown = randomUUID();
    const foreignWorkspace = randomUUID();
    await migrateHandle.pool.query('insert into core.workspaces (id, name) values ($1, $2)', [
      foreignWorkspace,
      `${PREFIX} elsewhere`,
    ]);
    const foreignTeam = await insertTeamDirectly(
      migrateHandle,
      foreignWorkspace,
      `${PREFIX} secret team`,
    );
    try {
      const id = await seed(writer.id, 'managed_system_updated', 'managed_system', {
        changes: {
          default_owner_actor_id: { from: null, to: ann.id },
          default_reviewer_actor_id: { from: twinA.id, to: twinB.id },
          default_owner_team_id: { from: teamA, to: unknown },
          default_reviewer_team_id: { from: foreignTeam, to: null },
          // A name that looks like an id is text, not an id.
          name: { from: ann.id, to: 'Renamed' },
        },
      });

      const labelled = await search(writer.externalId, { includeLabels: true });
      expect(labelled.byId.get(id)?.changes).toEqual({
        default_owner_actor_id: [null, `${PREFIX} Ann`],
        default_reviewer_actor_id: [
          `${PREFIX} Twin · ${PREFIX}.first`,
          `${PREFIX} Twin · ${PREFIX}.second`,
        ],
        default_owner_team_id: [`${PREFIX} Ops`, unknown],
        default_reviewer_team_id: [foreignTeam, null],
        name: [ann.id, 'Renamed'],
      });

      const plain = await search(writer.externalId);
      expect(plain.byId.get(id)?.changes?.default_owner_actor_id).toEqual([null, ann.id]);
    } finally {
      await migrateHandle.pool.query('delete from core.teams where id = $1', [foreignTeam]);
      await migrateHandle.pool.query('delete from core.workspaces where id = $1', [
        foreignWorkspace,
      ]);
    }
  });
  it('uses full email for case-insensitively colliding login IDs even when only one twin is in the change', async () => {
    const writer = await newActor();
    const twin = await newActor(`${PREFIX} Robin`, `${PREFIX}.Robin`);
    await newActor(`${PREFIX} Robin`, `${PREFIX}.robin`);
    const unique = await newActor(`${PREFIX} Alex`);
    const id = await seed(writer.id, 'managed_system_updated', 'managed_system', {
      changes: { default_owner_actor_id: { from: twin.id, to: unique.id } },
    });
    const labelled = await search(writer.externalId, { includeLabels: true });
    expect(labelled.byId.get(id)?.changes?.default_owner_actor_id).toEqual([
      `${PREFIX} Robin · ${PREFIX}.Robin@example.com`,
      `${PREFIX} Alex`,
    ]);
    expect(labelled.body).not.toContain(`${PREFIX}.robin@example.com`);
    expect(labelled.body).not.toContain(`${unique.externalId}@example.com`);
  });

  it('judges a shared name and its addresses from one read while addresses change', async () => {
    const writer = await newActor();
    const first = await newActor(`${PREFIX} Sam`, `${PREFIX}.sam-a`);
    const second = await newActor(`${PREFIX} Sam`, `${PREFIX}.sam-b`);
    await seed(writer.id, 'managed_system_updated', 'managed_system', {
      changes: { default_owner_actor_id: { from: first.id, to: second.id } },
    });
    // Both addresses change right after the first actor read returns. The old pair of one and the
    // new login of the other would match, although the two never shared a login at any moment.
    let changed = false;
    const change = async () => {
      if (changed) return;
      changed = true;
      for (const [id, email] of [
        [first.id, `${PREFIX}.sam-new@example.com`],
        [second.id, `${PREFIX}.sam-a@example.net`],
      ]) {
        await migrateHandle.pool.query('update core.actors set email = $2 where id = $1', [
          id,
          email,
        ]);
      }
    };
    const changingAfterRead = <T extends object>(target: T): T =>
      new Proxy(target, {
        get(object, key) {
          const value = Reflect.get(object, key, object);
          if (typeof value !== 'function') return value;
          if (key === 'then') {
            return (resolve: (rows: unknown) => unknown, reject: (error: unknown) => unknown) =>
              value
                .call(object, async (rows: unknown) => {
                  await change();
                  return rows;
                })
                .then(resolve, reject);
          }
          return (...args: unknown[]) => changingAfterRead(value.apply(object, args) as object);
        },
      });
    const tx = new Proxy(dbHandle.db, {
      get(db, key) {
        const value = Reflect.get(db, key, db);
        if (key === 'select') {
          return (...args: unknown[]) => changingAfterRead(value.apply(db, args) as object);
        }
        return typeof value === 'function' ? value.bind(db) : value;
      },
    });

    const { rows } = await platformAuditEvents(tx, {
      workspaceId: WORKSPACE_ID,
      includeLabels: true,
      actor: writer.externalId,
      actionByEventType: { managed_system_updated: 'update' },
      sort: { field: 'at', desc: true },
      limit: 25,
      offset: 0n,
    });

    expect(changed).toBe(true);
    expect(rows[0]?.changes?.default_owner_actor_id).toEqual([
      `${PREFIX} Sam · ${PREFIX}.sam-a`,
      `${PREFIX} Sam · ${PREFIX}.sam-b`,
    ]);
  });

  it('ignores a same-named actor in another workspace', async () => {
    const writer = await newActor();
    const local = await newActor(`${PREFIX} Jules`);
    const workspaceId = randomUUID();
    await migrateHandle.pool.query('insert into core.workspaces (id, name) values ($1, $2)', [
      workspaceId,
      `${PREFIX} Jules workspace`,
    ]);
    try {
      await insertActorRow(migrateHandle, {
        workspaceId,
        externalId: `${PREFIX}-jules-elsewhere`,
        email: `${PREFIX}.jules.elsewhere@example.com`,
        displayName: `${PREFIX} Jules`,
        roleLevel: 'user',
      });
      const id = await seed(writer.id, 'managed_system_updated', 'managed_system', {
        changes: { default_owner_actor_id: { from: null, to: local.id } },
      });
      const labelled = await search(writer.externalId, { includeLabels: true });
      expect(labelled.byId.get(id)?.changes?.default_owner_actor_id).toEqual([null, `${PREFIX} Jules`]);
    } finally {
      await migrateHandle.pool.query('delete from core.actors where workspace_id = $1', [workspaceId]);
      await migrateHandle.pool.query('delete from core.workspaces where id = $1', [workspaceId]);
    }
  });
});
